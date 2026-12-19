// Internal HTTP server: serves the UI and the JSON/stream API on 127.0.0.1.
// It is started by the desktop app (electron-main.js); `node src/server.js`
// also runs it on its own, which is handy for debugging.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { getConfig, saveConfig, getSource, settings, userAgent, paths, DEFAULT_UA } from './lib/store.js';
import { HttpError } from './lib/http.js';
import * as sources from './lib/sources.js';
import * as catalog from './lib/catalog.js';
import * as epg from './lib/epg.js';
import * as stream from './lib/stream.js';
import { findFfmpeg, checkFfmpeg, killAll } from './lib/transcode.js';
import * as twitch from './lib/twitch.js';
import * as sports from './lib/sports.js';
import * as relay from './lib/relay.js';
import * as updater from './lib/updater.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(here, 'public');
const ROOT = path.resolve(here, '..');
const VENDOR = {
  'hls.js': path.join(ROOT, 'node_modules', 'hls.js', 'dist', 'hls.min.js'),
  'mpegts.js': path.join(ROOT, 'node_modules', 'mpegts.js', 'dist', 'mpegts.js'),
};
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2',
};
const PREFS_FILE = path.join(paths.root, 'prefs.json');

let port = 0;

// ---------------------------------------------------------------- helpers

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

async function readJson(req, limit = 200 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'Upload is too large');
    chunks.push(c);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

function serveFile(res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
}

function requireSource(id) {
  const s = getSource(id);
  if (!s) throw new HttpError(404, 'Playlist not found');
  return s;
}

// Without an IPTV playlist, Livestreams still play: they use this slot instead of a playlist's.
const LIVESTREAMS = 'livestreams';
const slotFor = (id, tw) => (tw && id === LIVESTREAMS ? { id: LIVESTREAMS, type: LIVESTREAMS } : requireSource(id));

/** Only our own window may use the API (blocks other local pages / DNS rebinding). */
function allowed(req) {
  const host = String(req.headers.host || '').toLowerCase();
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return false;
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'DELETE') {
    if (!String(req.headers['content-type'] || '').includes('application/json')) return false;
  }
  return true;
}

export function findVlc() {
  const c = process.platform === 'win32'
    ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramW6432]
      .filter(Boolean).map((p) => path.join(p, 'VideoLAN', 'VLC', 'vlc.exe'))
    : process.platform === 'darwin'
      ? ['/Applications/VLC.app/Contents/MacOS/VLC']
      : ['/usr/bin/vlc', '/usr/local/bin/vlc', '/snap/bin/vlc'];
  return c.find((p) => fs.existsSync(p)) || null;
}

// ---------------------------------------------------------------- routes

const routes = [];
const route = (method, pattern, handler) => {
  const re = new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`);
  routes.push({ method, re, handler });
};

const ffmpeg = () => findFfmpeg(settings().ffmpegPath);

route('GET', '/api/state', async () => {
  const ff = ffmpeg();
  return {
    sources: getConfig().sources.map(sources.publicSource),
    settings: settings(),
    defaultUserAgent: DEFAULT_UA,
    vlc: !!findVlc(),
    ffmpeg: ff ? { version: ff.version, path: ff.path, h264: !!ff.h264 } : null,
    dataDir: paths.root,
    version: updater.status().version,
  };
});

// Updates from GitHub Releases (see lib/updater.js). Installing is done by the desktop app (update:install).
route('GET', '/api/update', async () => updater.status());
route('POST', '/api/update/check', async () => updater.check().catch(() => updater.status()));
route('POST', '/api/update/download', async () => updater.download());
route('POST', '/api/update/auto', async ({ req }) => updater.setAuto(!!(await readJson(req)).on));

route('GET', '/api/prefs', async () => {
  try {
    return JSON.parse(await fsp.readFile(PREFS_FILE, 'utf8'));
  } catch {
    return {};
  }
});

route('PUT', '/api/prefs', async ({ req }) => {
  const body = await readJson(req, 10 * 1024 * 1024);
  const tmp = `${PREFS_FILE}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(body));
  await fsp.rename(tmp, PREFS_FILE).catch(() => fsp.writeFile(PREFS_FILE, JSON.stringify(body)));
  return { ok: true };
});

route('POST', '/api/sources', async ({ req }) => {
  const src = await sources.addSource(await readJson(req));
  epg.ensure(src);
  return { source: sources.publicSource(src) };
});

route('PATCH', '/api/sources/:id', async ({ req, p }) => ({ source: sources.publicSource(sources.updateSource(p.id, await readJson(req))) }));

route('DELETE', '/api/sources/:id', async ({ p }) => {
  stream.releaseLive(p.id);
  await sources.removeSource(p.id);
  return { ok: true };
});

route('POST', '/api/sources/:id/refresh', async ({ p }) => ({ source: sources.publicSource(await sources.refreshSource(p.id)) }));

route('POST', '/api/settings', async ({ req }) => {
  const b = await readJson(req);
  const s = settings();
  if (b.activeSource !== undefined) {
    if (b.activeSource && !getSource(b.activeSource)) throw new HttpError(404, 'Playlist not found');
    s.activeSource = b.activeSource;
  }
  if (b.liveFormat === 'ts' || b.liveFormat === 'm3u8') s.liveFormat = b.liveFormat;
  if (typeof b.userAgent === 'string') s.userAgent = b.userAgent.trim() || DEFAULT_UA;
  if (['auto', 'always', 'off'].includes(b.compat)) s.compat = b.compat;
  if (b.web && typeof b.web === 'object') {
    if (typeof b.web.adblock === 'boolean') s.web.adblock = b.web.adblock;
    if (typeof b.web.youtube === 'boolean') s.web.youtube = b.web.youtube;
    if (Array.isArray(b.web.allow)) {
      s.web.allow = [...new Set(b.web.allow.map((x) => String(x).trim().toLowerCase()).filter((x) => /^[a-z0-9.-]{1,253}$/.test(x)))].slice(0, 500);
    }
  }
  if (typeof b.ffmpegPath === 'string') {
    const f = b.ffmpegPath.trim().replace(/^"|"$/g, '');
    if (f && !checkFfmpeg(f)) throw new HttpError(400, 'No working ffmpeg was found at that path');
    s.ffmpegPath = f;
  }
  saveConfig();
  return { settings: s };
});

route('GET', '/api/channels/:id', async ({ p, q }) => {
  const src = requireSource(p.id);
  const data = await catalog.getLive(src, { force: q.get('force') === '1' });
  epg.ensure(src);
  return { categories: data.categories, items: data.items, updated: data.updated };
});

route('GET', '/api/epg/:id/status', async ({ p }) => epg.status(requireSource(p.id).id));

route('POST', '/api/epg/:id/refresh', async ({ p }) => {
  const src = requireSource(p.id);
  await epg.forget(src.id);
  epg.ensure(src, { force: true });
  return epg.status(src.id);
});

route('GET', '/api/epg/:id', async ({ p, q }) => {
  const src = requireSource(p.id);
  const ids = (q.get('ids') || '').split(',').filter(Boolean).slice(0, 400);
  const from = Number(q.get('from')) || Date.now() - 3 * 3600e3;
  const to = Number(q.get('to')) || Date.now() + 24 * 3600e3;
  const live = await catalog.getLive(src);
  epg.ensure(src);
  const index = catalog.indexOf(live);
  const items = ids.map((id) => index.get(id)).filter(Boolean);
  const data = epg.query(src.id, items, from, to);
  const st = epg.status(src.id);
  // Xtream fallback for a single channel when the XMLTV guide has nothing for it.
  if (src.type === 'xtream' && items.length === 1 && !data[items[0].id].length && st.status !== 'loading') {
    data[items[0].id] = (await epg.shortEpg(src, items[0].id)).filter((x) => x[1] > from && x[0] < to);
  }
  return { status: st.status, data };
});

function openOpts(q) {
  const mode = q.get('mode') === 'compat' ? 'compat' : 'direct';
  return { mode, hevc: q.get('hevc') === '1', ffmpeg: mode === 'compat' ? ffmpeg() : null };
}

const twitchLogin = (id) => (id.startsWith(twitch.PREFIX) ? id.slice(twitch.PREFIX.length) : null);

route('GET', '/api/open/:id/:item', async ({ p, q }) => {
  const id = decodeURIComponent(p.item);
  const tw = twitchLogin(id);
  const src = slotFor(p.id, tw);
  // Twitch channels share the playlist's slot, so switching to one frees the provider connection.
  if (tw) return stream.openLive(src.id, await twitch.playlist(tw, { anonymous: q.get('private') === '1' }), twitch.UA, { mode: 'direct' });
  const fmt = q.get('fmt') === 'm3u8' ? 'm3u8' : 'ts';
  const { url, ua } = await catalog.resolveStream(src, id, { fmt });
  return stream.openLive(src.id, url, ua, openOpts(q));
});

// Catch-up: replay a past programme (or restart the current one) from the provider's archive.
route('GET', '/api/catchup/:id/:item', async ({ p, q }) => {
  const src = requireSource(p.id);
  const start = Number(q.get('start'));
  const end = Number(q.get('end'));
  if (!(start > 0) || !(end > start) || end - start > 24 * 3600e3 || start > Date.now()) throw new HttpError(400, 'Invalid programme time');
  const { url, ua } = await catalog.resolveCatchup(src, decodeURIComponent(p.item), start, end);
  return stream.openLive(src.id, url, ua, openOpts(q));
});

async function channelOf(src, id) {
  const live = await catalog.getLive(src);
  const item = catalog.indexOf(live).get(id);
  if (!item) throw new HttpError(404, 'Channel not found');
  return { live, item };
}

route('GET', '/api/archive/:id/:item', async ({ p }) => {
  const src = requireSource(p.id);
  const { item } = await channelOf(src, decodeURIComponent(p.item));
  if (!item.arch) return { days: 0, list: [] };
  return { days: item.arch, list: await epg.archive(src, item) };
});

route('GET', '/api/search/:id', async ({ p, q }) => {
  const src = requireSource(p.id);
  const live = await catalog.getLive(src);
  const now = Date.now();
  return { status: epg.status(src.id).status, results: epg.search(src.id, live.items, String(q.get('q') || '').slice(0, 100), now, now + 30 * 3600e3) };
});

route('GET', '/api/parked/:token', async ({ res, p }) => {
  if (!stream.consumeParked(p.token, res)) throw new HttpError(410, 'Stream expired, please retry');
});

route('GET', '/api/proxy', async ({ req, res, q }) => {
  const url = q.get('url') || '';
  if (!/^https?:\/\//i.test(url)) throw new HttpError(400, 'Bad url');
  await stream.proxy(req, res, url, q.get('ua') || userAgent());
});

route('GET', '/api/url/:id/:item', async ({ p }) => {
  const id = decodeURIComponent(p.item);
  const tw = twitchLogin(id);
  const src = slotFor(p.id, tw);
  if (tw) return { url: `https://www.twitch.tv/${tw}` };
  const { url } = await catalog.resolveStream(src, id, { fmt: settings().liveFormat });
  return { url };
});

route('POST', '/api/external', async ({ req }) => {
  const b = await readJson(req);
  const vlc = findVlc();
  if (!vlc) throw new HttpError(404, 'VLC is not installed');
  const tw = twitchLogin(String(b.id));
  const src = slotFor(b.source, tw);
  const priv = b.private === true;
  const { url, ua } = tw ? { url: await twitch.playlist(tw, { anonymous: priv }), ua: twitch.UA } : await catalog.resolveStream(src, String(b.id), { fmt: settings().liveFormat });
  stream.releaseLive(src.id);
  const args = [url, `--http-user-agent=${ua}`];
  if (priv) args.push('--no-qt-recentplay'); // private mode: keep it out of VLC's "recent media"
  if (b.title) args.push(`--meta-title=${String(b.title).slice(0, 200)}`);
  spawn(vlc, args, { detached: true, stdio: 'ignore' }).unref();
  return { ok: true };
});

// Twitch channels (live status, added channels, followed channels).
route('GET', '/api/twitch', async () => twitch.list());

route('POST', '/api/twitch/channels', async ({ req }) => {
  const b = await readJson(req);
  if (b.add) await twitch.addChannel(b.add);
  if (b.remove) twitch.removeChannel(b.remove);
  return twitch.list();
});

route('POST', '/api/twitch/settings', async ({ req }) => {
  const b = await readJson(req);
  if (typeof b.follows === 'boolean') twitch.setFollows(b.follows);
  if (typeof b.top === 'boolean' || typeof b.topLang === 'string') twitch.setTop(b);
  return twitch.list();
});

// Game stats for sports channels (scores, team stats, box scores, plays).
route('GET', '/api/sports/games', async () => ({ games: await sports.allGames() }));
route('GET', '/api/sports/match', async ({ q }) => ({
  game: await sports.match({ channel: q.get('channel') || '', group: q.get('group') || '', title: q.get('title') || '', desc: q.get('desc') || '' }),
}));
route('GET', '/api/sports/game/:league/:id', async ({ p }) => sports.game(decodeURIComponent(p.league), p.id));

// Watch together relay (TURN) for networks that block direct connections.
route('GET', '/api/relay', async () => relay.status());
route('POST', '/api/relay', async ({ req }) => relay.save(await readJson(req)));
route('GET', '/api/relay/ice', async () => ({ iceServers: await relay.iceServers() }));

// ---------------------------------------------------------------- server

async function handle(req, res) {
  if (!allowed(req)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    return res.end('Forbidden');
  }
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname;

  if (pathname.startsWith('/api/')) {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(pathname);
      if (!m) continue;
      try {
        const out = await r.handler({ req, res, p: m.groups || {}, q: url.searchParams });
        if (out !== undefined && !res.headersSent) sendJson(res, 200, out);
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        if (!(err instanceof HttpError)) console.error(err);
        if (!res.headersSent) sendJson(res, status >= 400 && status < 600 ? status : 500, { error: err.message || 'Something went wrong' });
        else res.destroy();
      }
      return;
    }
    return sendJson(res, 404, { error: 'Not found' });
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    return res.end();
  }
  if (pathname.startsWith('/vendor/')) {
    const file = VENDOR[pathname.slice(8)];
    if (file) return serveFile(res, file);
  }
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) {
    res.writeHead(403);
    return res.end();
  }
  serveFile(res, file);
}

/** Stops background work (ffmpeg processes) before the app exits. */
export function shutdown() {
  killAll();
}

/** Starts the server on 127.0.0.1 and resolves with its base URL. */
export function start({ preferredPort = 8732 } = {}) {
  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  server.keepAliveTimeout = 65000;
  return new Promise((resolve, reject) => {
    let attempt = preferredPort;
    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE' && attempt < preferredPort + 20) server.listen(++attempt, '127.0.0.1');
      else reject(err);
    });
    server.on('listening', () => {
      port = server.address().port;
      resolve({ server, url: `http://127.0.0.1:${port}/` });
    });
    server.listen(attempt, '127.0.0.1');
  });
}

// Standalone mode: `node src/server.js`
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  start({ preferredPort: Number(process.env.PORT) || 8732 }).then(({ url }) => {
    console.log(`IPTViewer server running at ${url}`);
    console.log(`Data folder: ${paths.root}`);
  });
}
