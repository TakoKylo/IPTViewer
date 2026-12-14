// Loads and caches the live channel list for each source,
// and resolves the real upstream URL of a channel.
import fsp from 'node:fs/promises';
import { readCache, writeCache, removeCache, userAgent, playlistFile } from './store.js';
import { fetchText, HttpError } from './http.js';
import { parseM3U, buildM3UCatalog } from './m3u.js';
import { Xtream, buildLive, serverClock } from './xtream.js';

const TTL = 12 * 3600 * 1000;
const VERSION = 2; // bump when the cached channel format changes (2: catch-up info)
const mem = new Map(); // sourceId -> { m3u } | { live }
const inflight = new Map();
const indexes = new WeakMap();

const slot = (id) => mem.get(id) || mem.set(id, {}).get(id);

function once(key, fn) {
  if (inflight.has(key)) return inflight.get(key);
  const p = fn().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export async function forget(sourceId) {
  mem.delete(sourceId);
  await removeCache(`cat-${sourceId}`);
}

export function indexOf(live) {
  let m = indexes.get(live);
  if (!m) {
    m = new Map(live.items.map((it) => [it.id, it]));
    indexes.set(live, m);
  }
  return m;
}

/** Disk-cached loader that falls back to stale data if the provider is unreachable. */
async function cached(name, force, load, ttl = TTL) {
  const hit = force ? null : await readCache(name);
  if (hit && hit.v === VERSION && Date.now() - hit.updated < ttl) return hit;
  try {
    const data = await load();
    data.updated = Date.now();
    data.v = VERSION;
    await writeCache(name, data);
    return data;
  } catch (err) {
    const stale = hit || (await readCache(name));
    if (stale) {
      console.warn(`[catalog] ${err.message}. Using cached copy from ${new Date(stale.updated).toLocaleString()}`);
      return stale;
    }
    throw err;
  }
}

export function parseCatalog(text) {
  const parsed = parseM3U(text);
  if (!parsed.entries.length) throw new HttpError(422, 'No channels found. This does not look like an M3U playlist.');
  const c = buildM3UCatalog(parsed);
  if (!c.live.items.length) throw new HttpError(422, 'This playlist has no live channels (only movies or series).');
  return c;
}

export async function m3uCatalog(source, { force = false, text = null } = {}) {
  const s = slot(source.id);
  if (s.m3u && !force && !text && s.m3u.v === VERSION && (source.file || Date.now() - s.m3u.updated < TTL)) return s.m3u;
  return once(`${source.id}:m3u`, async () => {
    const data = await cached(
      `cat-${source.id}.json`,
      force || text != null,
      async () => {
        const body = text
          ?? (source.file
            ? await fsp.readFile(playlistFile(source.id), 'utf8')
            : await fetchText(source.url, { ua: userAgent(), maxTime: 300000 }));
        return parseCatalog(body);
      },
      source.file ? Infinity : TTL,
    );
    s.m3u = data;
    return data;
  });
}

/** Returns { categories, items, updated } of live channels. */
export async function getLive(source, { force = false } = {}) {
  if (source.type === 'm3u') {
    const c = await m3uCatalog(source, { force });
    if (!c.live.updated) Object.defineProperty(c.live, 'updated', { value: c.updated, enumerable: true });
    return c.live;
  }
  const s = slot(source.id);
  if (s.live && !force && s.live.v === VERSION && Date.now() - s.live.updated < TTL) return s.live;
  return once(`${source.id}:live`, async () => {
    const data = await cached(`cat-${source.id}-live.json`, force, () => buildLive(new Xtream(source, userAgent())));
    s.live = data;
    return data;
  });
}

export async function epgHint(source) {
  if (source.type !== 'm3u') return null;
  return (await m3uCatalog(source)).epgUrl || null;
}

/** Returns { url, ua } for a channel. fmt = ts | m3u8 (Xtream only). */
export async function resolveStream(source, id, { fmt } = {}) {
  const ua = userAgent();
  if (source.type === 'xtream') {
    if (!/^[\w.-]+$/.test(id)) throw new HttpError(400, 'Invalid channel id');
    return { url: new Xtream(source, ua).streamUrl('live', id, fmt === 'm3u8' ? 'm3u8' : 'ts'), ua };
  }
  const c = await m3uCatalog(source);
  const url = c.urls[id];
  if (!url) throw new HttpError(404, 'This channel is no longer in the playlist. Try refreshing it in Settings.');
  return { url, ua: c.uas?.[id] || ua };
}

const clocks = new Map();

async function clockOf(source) {
  if (source.account?.clock) return source.account.clock;
  if (!clocks.has(source.id)) clocks.set(source.id, serverClock(await new Xtream(source, userAgent()).login()));
  return clocks.get(source.id);
}

/** Returns { url, ua } for a past programme (Xtream catch-up / timeshift). */
export async function resolveCatchup(source, id, start, end) {
  if (source.type !== 'xtream') throw new HttpError(400, 'Catch-up is only available for Xtream Codes playlists');
  if (!/^[\w.-]+$/.test(id)) throw new HttpError(400, 'Invalid channel id');
  const ua = userAgent();
  const minutes = Math.max(1, Math.ceil((end - start) / 60000));
  return { url: new Xtream(source, ua).timeshiftUrl(id, start, minutes, await clockOf(source)), ua };
}
