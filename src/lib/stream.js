// Stream proxy. Browsers can't play most IPTV streams directly (no CORS headers,
// player-only user agents), so all video goes through this local proxy.
import crypto from 'node:crypto';
import { pipeline } from 'node:stream';
import { request, HttpError, describeStatus } from './http.js';
import { userAgent } from './store.js';
import { openCompat } from './transcode.js';

export { describeStatus };

const parked = new Map(); // token -> live stream opened by a probe, waiting for the player
const primed = new Map(); // upstream url -> already-fetched HLS playlist
const liveConns = new Map(); // sourceId -> Set<{ abort() }>

export function proxyPath(url, ua) {
  let p = `/api/proxy?url=${encodeURIComponent(url)}`;
  if (ua && ua !== userAgent()) p += `&ua=${encodeURIComponent(ua)}`;
  return p;
}

function absolute(u, base) {
  try {
    const href = new URL(u, base).href;
    return /^https?:/i.test(href) ? href : null;
  } catch {
    return null;
  }
}

export function rewritePlaylist(text, base, ua) {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/g, (m, u) => {
          const a = absolute(u, base);
          return a ? `URI="${proxyPath(a, ua)}"` : m;
        });
      }
      const a = absolute(t, base);
      return a ? proxyPath(a, ua) : line;
    })
    .join('\n');
}

function sendPlaylist(res, text) {
  res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' });
  res.end(text);
}

function guessType(url) {
  const ext = (url.split(/[?#]/)[0].match(/\.(\w+)$/)?.[1] || '').toLowerCase();
  return {
    ts: 'video/mp2t', mp4: 'video/mp4', m4v: 'video/mp4', mkv: 'video/x-matroska', webm: 'video/webm',
    m3u8: 'application/vnd.apple.mpegurl', aac: 'audio/aac', mp3: 'audio/mpeg', key: 'application/octet-stream',
  }[ext] || 'application/octet-stream';
}

const looksLikePlaylist = (ct, url) => ct.includes('mpegurl') || /\.m3u8?$/i.test(url.split(/[?#]/)[0]);

/** Reads at least `min` bytes (or until the end), then pauses the stream. */
function readHead(stream, min, ms, timeoutError) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (err, ended = false) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stream.off('data', onData);
      stream.off('end', onEnd);
      stream.off('error', onError);
      stream.off('close', onClose);
      if (err) reject(err);
      else resolve({ head: Buffer.concat(chunks), ended });
    };
    const onData = (c) => {
      chunks.push(c);
      size += c.length;
      if (size >= min) {
        stream.pause();
        finish(null);
      }
    };
    const onEnd = () => finish(null, true);
    const onError = (err) => finish(err instanceof HttpError ? err : new HttpError(502, 'The stream connection dropped'));
    const onClose = () => finish(stream.readableEnded ? null : new HttpError(502, 'The stream connection dropped'), true);
    const timer = setTimeout(() => finish(timeoutError), ms);
    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onError);
    stream.on('close', onClose);
  });
}

/** Generic pass-through proxy with Range support and HLS playlist rewriting. */
export async function proxy(req, res, url, ua) {
  const hit = primed.get(url);
  if (hit) {
    primed.delete(url);
    if (hit.expires > Date.now()) return sendPlaylist(res, hit.text);
  }

  const ctrl = new AbortController();
  res.on('close', () => ctrl.abort());
  const headers = {};
  if (req.headers.range) headers.Range = req.headers.range;

  let up;
  try {
    up = await request(url, { ua, headers, signal: ctrl.signal, timeout: 20000 });
  } catch (err) {
    if (!ctrl.signal.aborted && !res.headersSent) {
      res.writeHead(err.status && err.status < 600 ? err.status : 502, { 'Content-Type': 'text/plain' });
      res.end(err.message);
    }
    return;
  }

  const finalUrl = up.url || url;
  const ct = String(up.headers['content-type'] || '').toLowerCase();
  if (up.ok && looksLikePlaylist(ct, finalUrl)) {
    let body;
    try {
      body = await up.text();
    } catch {
      return res.destroy();
    }
    if (body.trimStart().startsWith('#EXTM3U')) return sendPlaylist(res, rewritePlaylist(body, finalUrl, ua));
    res.writeHead(up.status, { 'Content-Type': ct || 'text/plain', 'Cache-Control': 'no-store' });
    return res.end(body);
  }

  const h = { 'Content-Type': up.headers['content-type'] || guessType(finalUrl), 'Cache-Control': 'no-store' };
  for (const k of ['content-range', 'accept-ranges']) {
    if (up.headers[k]) h[k] = up.headers[k];
  }
  const len = up.headers['content-length'];
  if (len && !up.headers['content-encoding']) h['Content-Length'] = len;
  res.writeHead(up.status, h);
  pipeline(up.body, res, () => up.destroy());
}

function track(sourceId, handle) {
  let set = liveConns.get(sourceId);
  if (!set) liveConns.set(sourceId, (set = new Set()));
  set.add(handle);
  return () => set.delete(handle);
}

/** Abort every live connection for this source (providers often allow only one). */
export function releaseLive(sourceId) {
  for (const c of liveConns.get(sourceId) || []) {
    try {
      c.abort();
    } catch {
      /* already closed */
    }
  }
  liveConns.delete(sourceId);
}

function syncOffset(buf) {
  for (let i = 0; i < Math.min(188, buf.length); i++) {
    if (buf[i] === 0x47 && (i + 188 >= buf.length || buf[i + 188] === 0x47)) return i;
  }
  return 0;
}

function park(entry) {
  const token = crypto.randomBytes(9).toString('hex');
  entry.timer = setTimeout(() => {
    if (parked.delete(token)) {
      entry.abort();
      entry.release();
    }
  }, 20000);
  parked.set(token, entry);
  return `/api/parked/${token}`;
}

/**
 * Opens a live channel, sniffs what the provider actually sends and returns
 * { type: 'hls' | 'ts' | 'flv', url } for the browser player. For TS/FLV the
 * already-open connection is handed over to the player, so we only ever hold
 * one upstream connection per channel.
 *
 * mode 'compat' runs the stream through ffmpeg instead (audio converted to
 * AAC, video converted to H.264 only when the original can't be played).
 */
export async function openLive(sourceId, url, ua, { mode = 'direct', hevc = false, ffmpeg = null } = {}) {
  releaseLive(sourceId);

  if (mode === 'compat') {
    const handle = { abort: () => {} };
    const release = track(sourceId, handle);
    try {
      const c = await openCompat(ffmpeg, url, ua, { hevc, handle });
      const u = park({ stream: c.stream, head: c.head, abort: c.abort, type: 'ts', release });
      return { type: 'ts', url: u, compat: c.info };
    } catch (err) {
      handle.abort();
      release();
      throw err;
    }
  }

  const ctrl = new AbortController();
  const release = track(sourceId, ctrl);

  let up;
  try {
    up = await request(url, { ua, signal: ctrl.signal, timeout: 15000 });
  } catch (err) {
    release();
    throw err;
  }
  if (!up.ok) {
    ctrl.abort();
    release();
    throw new HttpError(502, describeStatus(up.status));
  }

  let head;
  let ended;
  try {
    ({ head, ended } = await readHead(up.body, 1024, 12000, new HttpError(504, 'The channel did not send any video. It may be offline.')));
  } catch (err) {
    ctrl.abort();
    release();
    throw err;
  }

  const finalUrl = up.url || url;
  const start = head.subarray(0, 32).toString('utf8').replace(/^﻿/, '').trimStart();

  if (start.startsWith('#EXTM3U')) {
    let text = head.toString('utf8');
    try {
      if (!ended) {
        const rest = [];
        let total = head.length;
        for await (const c of up.body) {
          rest.push(c);
          total += c.length;
          if (total > 8 * 1024 * 1024) break;
        }
        text = Buffer.concat([head, ...rest]).toString('utf8');
      }
    } catch {
      /* use what we have */
    } finally {
      ctrl.abort();
      release();
    }
    primed.set(url, { text: rewritePlaylist(text, finalUrl, ua), expires: Date.now() + 10000 });
    setTimeout(() => primed.delete(url), 15000);
    return { type: 'hls', url: proxyPath(url, ua) };
  }

  if (!head.length) {
    ctrl.abort();
    release();
    throw new HttpError(502, 'The channel sent no data. It may be offline.');
  }

  let type = 'ts';
  if (head.subarray(0, 3).toString('latin1') === 'FLV') type = 'flv';
  else head = head.subarray(syncOffset(head));

  return { type, url: park({ stream: up.body, head, abort: () => ctrl.abort(), type, release }) };
}

export function consumeParked(token, res) {
  const p = parked.get(token);
  if (!p) return false;
  parked.delete(token);
  clearTimeout(p.timer);
  const close = () => {
    p.abort();
    p.release();
  };
  res.writeHead(200, { 'Content-Type': p.type === 'flv' ? 'video/x-flv' : 'video/mp2t', 'Cache-Control': 'no-store' });
  res.write(p.head);
  res.on('close', close);
  pipeline(p.stream, res, close);
  return true;
}
