// Upstream HTTP client built on node:http/https (not fetch). Node's fetch
// (undici) can crash the whole app with an internal assertion when an IPTV
// server closes a live stream while reading is paused, so everything that
// talks to providers goes through this module instead.
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return 'the server';
  }
}

export function describeStatus(status) {
  if (status === 401 || status === 403) {
    return `The provider refused this stream (HTTP ${status}). Your subscription may have expired, or too many devices are connected.`;
  }
  if (status === 404) return 'Stream not found (HTTP 404). The channel may be offline.';
  if (status === 429 || status === 458 || status === 509) return `Too many connections (HTTP ${status}). Close other players using this subscription and try again.`;
  if (status >= 500) return `The provider's server had an error (HTTP ${status}). Try again in a moment.`;
  return `The stream could not be opened (HTTP ${status}).`;
}

const agents = {
  'http:': new http.Agent({ keepAlive: true, maxSockets: 24 }),
  'https:': new https.Agent({ keepAlive: true, maxSockets: 24 }),
};
const noop = () => {};

function toHttpError(err, url) {
  if (err instanceof HttpError) return err;
  const host = hostOf(url);
  const code = err?.code || err?.cause?.code;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new HttpError(502, `Server not found: ${host}`);
  if (code === 'ECONNREFUSED') return new HttpError(502, `${host} refused the connection`);
  if (code === 'ECONNRESET' || code === 'EPIPE') return new HttpError(502, `${host} closed the connection`);
  if (code === 'ETIMEDOUT') return new HttpError(504, `Timed out waiting for ${host}`);
  if (code && /CERT|SSL|TLS/i.test(code)) return new HttpError(502, `SSL certificate problem with ${host}`);
  if (err?.name === 'AbortError' || code === 'ABORT_ERR') return new HttpError(499, 'Request cancelled');
  return new HttpError(502, `Could not reach ${host}${err?.message ? ` (${err.message})` : ''}`);
}

function decoded(res) {
  const enc = String(res.headers['content-encoding'] || '').toLowerCase();
  const z = enc === 'gzip' || enc === 'x-gzip' ? zlib.createGunzip()
    : enc === 'deflate' ? zlib.createInflate()
      : enc === 'br' ? zlib.createBrotliDecompress() : null;
  if (!z) return res;
  z.on('error', noop);
  res.on('error', (err) => z.destroy(err));
  return res.pipe(z);
}

/**
 * GET (or POST, with `method` and `body`) a URL, following redirects. `timeout` only covers connecting and the
 * response headers, so long-running streams are not cut off; abort `signal`
 * to cancel at any time. Resolves with
 *   { status, ok, url, headers, body (Node Readable), text(), destroy() }.
 */
export function request(url, { ua, headers = {}, signal, timeout = 20000, maxRedirects = 6, method = 'GET', body = null } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let current = null; // the in-flight ClientRequest
    let response = null;

    const fail = (err, at) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      current?.destroy();
      reject(toHttpError(err, at));
    };
    const onAbort = () => {
      const reason = signal.reason instanceof HttpError ? signal.reason : Object.assign(new Error('aborted'), { name: 'AbortError' });
      if (!settled) return fail(reason, url);
      response?.destroy();
    };
    const timer = setTimeout(() => fail(new HttpError(504, `Timed out waiting for ${hostOf(url)}`), url), timeout);
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const go = (target, hops, verb = method, payload = body) => {
      let u;
      try {
        u = new URL(target);
      } catch {
        return fail(new HttpError(400, 'Invalid URL'), target);
      }
      const lib = u.protocol === 'https:' ? https : u.protocol === 'http:' ? http : null;
      if (!lib) return fail(new HttpError(400, `Unsupported address: ${u.protocol}`), target);
      const hdrs = { ...(ua ? { 'User-Agent': ua } : {}), Accept: '*/*', Connection: 'keep-alive', ...headers };
      if (payload != null) hdrs['Content-Length'] = Buffer.byteLength(payload);
      const req = lib.request(u, { method: verb, agent: agents[u.protocol], headers: hdrs });
      current = req;
      req.on('error', (err) => fail(err, target));
      req.on('response', (res) => {
        res.on('error', noop); // late socket errors must never become uncaught exceptions
        const loc = res.headers.location;
        if (res.statusCode >= 300 && res.statusCode < 400 && loc) {
          res.destroy();
          if (hops >= maxRedirects) return fail(new HttpError(508, `Too many redirects from ${hostOf(url)}`), target);
          let next;
          try {
            next = new URL(loc, target).href;
          } catch {
            return fail(new HttpError(502, `Bad redirect from ${hostOf(target)}`), target);
          }
          return go(next, hops + 1, 'GET', null); // redirects are followed as GET, like browsers do
        }
        if (settled) return res.destroy();
        settled = true;
        clearTimeout(timer);
        response = res;
        res.on('close', () => signal?.removeEventListener('abort', onAbort));
        const body = decoded(res);
        const status = res.statusCode;
        resolve({
          status,
          ok: status >= 200 && status < 300,
          url: target,
          headers: res.headers,
          body,
          destroy: () => res.destroy(),
          text: () => readAll(body).then((b) => b.toString('utf8')),
        });
      });
      req.end(payload ?? undefined);
    };
    go(url, 0);
  });
}

function readAll(stream, limit = 512 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    stream.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        stream.destroy();
        reject(new HttpError(413, 'Response is too large'));
        return;
      }
      chunks.push(c);
    });
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
    stream.on('close', () => {
      if (!stream.readableEnded) reject(new HttpError(504, 'Download was interrupted'));
    });
  });
}

export async function fetchText(url, { ua, timeout = 30000, maxTime = 180000 } = {}) {
  const res = await request(url, { ua, timeout, signal: AbortSignal.timeout(maxTime) });
  if (!res.ok) {
    res.destroy();
    throw new HttpError(502, `${hostOf(url)} answered with HTTP ${res.status}`);
  }
  try {
    return await res.text();
  } catch {
    throw new HttpError(504, `Download from ${hostOf(url)} was interrupted`);
  }
}

export async function fetchJson(url, opts) {
  const text = await fetchText(url, opts);
  try {
    return JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new HttpError(502, `${hostOf(url)} did not return valid data`);
  }
}
