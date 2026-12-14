// TV guide (EPG): streams large XMLTV files (optionally gzipped) and keeps only
// programmes for channels in the playlist, within a few days around "now".
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { request, HttpError } from './http.js';
import { readCache, writeCache, removeCache, userAgent } from './store.js';
import { Xtream } from './xtream.js';
import * as catalog from './catalog.js';

const TTL = 12 * 3600 * 1000;
const PAST = 6 * 3600 * 1000;
const FUTURE = 3 * 24 * 3600 * 1000;
const DESC_MAX = 600;

const state = new Map();
const shortCache = new Map();

function entry(id) {
  let e = state.get(id);
  if (!e) {
    e = { status: 'idle', error: null, updated: 0, count: 0, channels: new Map(), names: new Map(), resolved: new Map(), promise: null };
    state.set(id, e);
  }
  return e;
}

export function normName(n) {
  return String(n || '')
    .toLowerCase()
    .replace(/^[a-z]{2,4}\s*(?:[:|]|\s-)\s*/, '')
    .replace(/[[(][^\])]*[\])]/g, ' ')
    .replace(/\b(fhd|uhd|hd|sd|4k|8k|hevc|h\.?26[45]|1080[pi]?|720p?|50fps|60fps|backup|raw)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '');
}

export async function forget(sourceId) {
  state.delete(sourceId);
  for (const k of shortCache.keys()) if (k.startsWith(`${sourceId}:`)) shortCache.delete(k);
  await removeCache(`epg-${sourceId}`);
}

export function status(sourceId) {
  const e = entry(sourceId);
  return { status: e.status, error: e.error, updated: e.updated, channels: e.channels.size, programmes: e.count };
}

async function guideUrls(source) {
  const raw = source.epgUrl
    || (source.type === 'xtream' ? new Xtream(source, '').xmltvUrl() : await catalog.epgHint(source))
    || '';
  return String(raw).split(/[,\s]+/).filter((u) => /^https?:\/\//i.test(u));
}

/** Starts (or reuses) a background guide load. Resolves when done; never rejects. */
export function ensure(source, { force = false } = {}) {
  const e = entry(source.id);
  if (e.promise) return e.promise;
  if (!force && (e.status === 'ready' || e.status === 'none') && Date.now() - e.updated < TTL) return Promise.resolve();
  if (!force && e.status === 'error' && Date.now() - e.updated < 10 * 60 * 1000) return Promise.resolve();

  e.promise = (async () => {
    try {
      if (!force && !e.channels.size) {
        const disk = await readCache(`epg-${source.id}.json`);
        if (disk && Date.now() - disk.updated < TTL) return apply(e, disk);
      }
      const urls = await guideUrls(source);
      if (!urls.length) {
        Object.assign(e, { status: 'none', updated: Date.now(), error: null });
        return;
      }
      e.status = 'loading';
      e.error = null;
      const live = await catalog.getLive(source);
      const out = { channels: {}, names: {} };
      let lastErr = null;
      for (const url of urls) {
        try {
          await loadXmltv(url, live.items, out);
        } catch (err) {
          lastErr = err;
          console.warn(`[epg] ${err.message}`);
        }
      }
      if (!Object.keys(out.channels).length && lastErr) throw lastErr;
      for (const list of Object.values(out.channels)) {
        list.sort((a, b) => a[0] - b[0]);
        for (let i = list.length - 1; i > 0; i--) if (list[i][0] === list[i - 1][0]) list.splice(i, 1);
      }
      const disk = { updated: Date.now(), channels: out.channels, names: out.names };
      await writeCache(`epg-${source.id}.json`, disk);
      apply(e, disk);
      console.log(`[epg] ${source.name}: ${e.channels.size} channels, ${e.count} programmes`);
    } catch (err) {
      e.error = err.message;
      e.status = e.channels.size ? 'ready' : 'error';
      e.updated = Date.now();
      console.warn(`[epg] ${source.name}: ${err.message}`);
    } finally {
      e.promise = null;
    }
  })();
  return e.promise;
}

function apply(e, disk) {
  e.channels = new Map(Object.entries(disk.channels));
  e.names = new Map(Object.entries(disk.names || {}));
  e.resolved = new Map();
  e.updated = disk.updated;
  e.count = 0;
  for (const l of e.channels.values()) e.count += l.length;
  e.status = 'ready';
  e.error = null;
}

const RE_BLOCK = /<(channel|programme)\b([^>]*)>([\s\S]*?)<\/\1>/g;
const RE_ID = /\bid=(["'])(.*?)\1/;
const RE_START = /\bstart=(["'])(.*?)\1/;
const RE_STOP = /\bstop=(["'])(.*?)\1/;
const RE_CHANNEL = /\bchannel=(["'])(.*?)\1/;
const RE_NAME = /<display-name\b[^>]*>([\s\S]*?)<\/display-name>/g;
const RE_TITLE = /<title\b[^>]*>([\s\S]*?)<\/title>/;
const RE_DESC = /<desc\b[^>]*>([\s\S]*?)<\/desc>/;
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function text(s) {
  if (!s) return '';
  s = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  if (s.includes('&')) {
    s = s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, v) => {
      if (v[0] !== '#') return ENT[v] ?? m;
      const code = v[1] === 'x' || v[1] === 'X' ? parseInt(v.slice(2), 16) : parseInt(v.slice(1), 10);
      try {
        return String.fromCodePoint(code);
      } catch {
        return '';
      }
    });
  }
  return s.trim();
}

function xmltvTime(s) {
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?(?:\s*([+-])(\d\d):?(\d\d))?/.exec(String(s).trim());
  if (!m) return NaN;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  const off = m[7] ? (m[7] === '-' ? -1 : 1) * (+m[8] * 60 + +m[9]) : 0;
  return t - off * 60000;
}

async function loadXmltv(url, items, out) {
  const res = await request(url, { ua: userAgent(), timeout: 60000, signal: AbortSignal.timeout(15 * 60 * 1000) });
  if (!res.ok) {
    res.destroy();
    throw new HttpError(502, `Guide download failed (HTTP ${res.status})`);
  }

  const it = res.body[Symbol.asyncIterator]();
  const first = await it.next();
  async function* raw() {
    if (!first.done) yield first.value;
    for (;;) {
      const r = await it.next();
      if (r.done) return;
      yield r.value;
    }
  }
  let input = Readable.from(raw());
  if (!first.done && first.value[0] === 0x1f && first.value[1] === 0x8b) {
    const gz = zlib.createGunzip();
    input.on('error', (err) => gz.destroy(err));
    input = input.pipe(gz);
  }

  const from = Date.now() - PAST;
  const to = Date.now() + FUTURE;
  const channelIds = new Set();
  const names = new Map();
  let wanted = null;

  // Decide which guide channels we need once all <channel> entries are known.
  const finalize = () => {
    wanted = new Set();
    for (const it of items) {
      const k = it.epg ? it.epg.toLowerCase() : '';
      if (k && channelIds.has(k)) wanted.add(k);
      else {
        const byName = names.get(normName(it.name));
        if (byName) wanted.add(byName);
        else if (k) wanted.add(k);
      }
    }
    for (const [n, id] of names) if (wanted.has(id) && !out.names[n]) out.names[n] = id;
  };

  const handle = (tag, attrs, body) => {
    if (tag === 'channel') {
      const id = text(RE_ID.exec(attrs)?.[2]).toLowerCase();
      if (!id) return;
      channelIds.add(id);
      for (const m of body.matchAll(RE_NAME)) {
        const n = normName(text(m[1]));
        if (n && !names.has(n)) names.set(n, id);
      }
      return;
    }
    if (!wanted) finalize();
    const ch = text(RE_CHANNEL.exec(attrs)?.[2]).toLowerCase();
    if (!wanted.has(ch)) return;
    const s = xmltvTime(RE_START.exec(attrs)?.[2]);
    const e = xmltvTime(RE_STOP.exec(attrs)?.[2]);
    if (!(s < to) || !(e > from) || !(e > s)) return;
    const title = text(RE_TITLE.exec(body)?.[1]) || 'Untitled';
    let desc = text(RE_DESC.exec(body)?.[1]);
    if (desc.length > DESC_MAX) desc = `${desc.slice(0, DESC_MAX - 1)}…`;
    (out.channels[ch] ||= []).push([s, e, title, desc]);
  };

  const decoder = new StringDecoder('utf8');
  let buf = '';
  const drain = () => {
    RE_BLOCK.lastIndex = 0;
    let m;
    let last = 0;
    while ((m = RE_BLOCK.exec(buf))) {
      handle(m[1], m[2], m[3]);
      last = RE_BLOCK.lastIndex;
    }
    buf = buf.slice(last);
    if (buf.length > 8e6) buf = buf.slice(buf.lastIndexOf('<')); // guard against malformed input
  };

  for await (const chunk of input) {
    buf += decoder.write(chunk);
    if (buf.length > 512 * 1024) drain();
  }
  buf += decoder.end();
  drain();
  if (!wanted) finalize();
}

function slice(list, from, to) {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid][1] <= from) lo = mid + 1;
    else hi = mid;
  }
  const res = [];
  for (let i = lo; i < list.length && list[i][0] < to; i++) res.push(list[i]);
  return res;
}

function resolveKey(e, item) {
  if (e.resolved.has(item.id)) return e.resolved.get(item.id);
  let k = item.epg ? item.epg.toLowerCase() : null;
  if (!k || !e.channels.has(k)) k = e.names.get(normName(item.name)) || null;
  e.resolved.set(item.id, k);
  return k;
}

export function query(sourceId, items, from, to) {
  const e = entry(sourceId);
  const res = {};
  for (const it of items) {
    const key = resolveKey(e, it);
    const list = key && e.channels.get(key);
    res[it.id] = list ? slice(list, from, to) : [];
  }
  return res;
}

const b64 = (s) => {
  try {
    return Buffer.from(String(s || ''), 'base64').toString('utf8').trim();
  } catch {
    return '';
  }
};

/** Per-channel fallback for Xtream providers without a usable XMLTV guide. */
export async function shortEpg(source, streamId) {
  const key = `${source.id}:${streamId}`;
  const hit = shortCache.get(key);
  if (hit && Date.now() - hit.t < 15 * 60 * 1000) return hit.list;
  const x = new Xtream(source, userAgent());
  let list = [];
  try {
    const d = await x.call('get_short_epg', { stream_id: streamId, limit: 8 });
    list = (Array.isArray(d?.epg_listings) ? d.epg_listings : [])
      .map((p) => [Number(p.start_timestamp) * 1000, Number(p.stop_timestamp) * 1000, b64(p.title) || 'Untitled', b64(p.description).slice(0, DESC_MAX)])
      .filter((p) => p[0] && p[1] > p[0])
      .sort((a, b) => a[0] - b[0]);
  } catch {
    list = [];
  }
  shortCache.set(key, { t: Date.now(), list });
  if (shortCache.size > 2000) shortCache.delete(shortCache.keys().next().value);
  return list;
}

/**
 * Past programmes that can be replayed (catch-up), newest first. Uses the
 * provider's full per-channel table, falling back to the XMLTV guide.
 */
export async function archive(source, item) {
  const now = Date.now();
  const from = now - (item.arch || 0) * 86400e3;
  let list = [];
  try {
    const d = await new Xtream(source, userAgent()).call('get_simple_data_table', { stream_id: item.id });
    const rows = Array.isArray(d?.epg_listings) ? d.epg_listings : [];
    const flagged = rows.some((p) => p && 'has_archive' in p);
    for (const p of rows) {
      const s = Number(p.start_timestamp) * 1000;
      const e = Number(p.stop_timestamp) * 1000;
      if (!(e > s) || s >= now || s < from) continue;
      if (flagged && Number(p.has_archive) !== 1 && e <= now) continue;
      list.push([s, e, b64(p.title) || 'Untitled', b64(p.description).slice(0, DESC_MAX)]);
    }
  } catch {
    list = [];
  }
  if (!list.length) {
    list = (query(source.id, [item], from, now)[item.id] || []).filter((p) => p[0] < now && p[0] >= from);
  }
  const seen = new Set();
  return list
    .sort((a, b) => b[0] - a[0])
    .filter((p) => !seen.has(p[0]) && seen.add(p[0]))
    .slice(0, 500);
}

const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** Programmes whose title matches every word of q, airing between from and to. */
export function search(sourceId, items, q, from, to, limit = 80) {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const e = entry(sourceId);
  const out = [];
  for (const it of items) {
    const key = resolveKey(e, it);
    const list = key && e.channels.get(key);
    if (!list) continue;
    for (const p of slice(list, from, to)) {
      const t = fold(p[2]);
      if (words.every((w) => t.includes(w))) out.push({ id: it.id, p });
    }
  }
  out.sort((a, b) => a.p[0] - b.p[0]);
  return out.slice(0, limit);
}
