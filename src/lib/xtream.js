// Xtream Codes API client (player_api.php): login, live channels and stream URLs.
import { fetchJson, HttpError } from './http.js';

export function normalizeServer(input) {
  let s = String(input || '').trim();
  if (!s) throw new HttpError(400, 'Enter the server address');
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  let u;
  try {
    u = new URL(s);
  } catch {
    throw new HttpError(400, 'That server address is not valid');
  }
  const p = u.pathname.replace(/\/(player_api|get|xmltv|panel_api)\.php$/i, '').replace(/\/+$/, '');
  return `${u.protocol}//${u.host}${p}`;
}

/** Recognise an Xtream-generated M3U link: http://host/get.php?username=..&password=.. */
export function parseGetPhpUrl(url) {
  try {
    const u = new URL(url);
    if (!/\/get\.php$/i.test(u.pathname)) return null;
    const username = u.searchParams.get('username');
    const password = u.searchParams.get('password');
    if (!username || !password) return null;
    return { server: normalizeServer(`${u.protocol}//${u.host}${u.pathname}`), username, password };
  } catch {
    return null;
  }
}

export class Xtream {
  constructor({ server, username, password }, ua) {
    this.base = server;
    this.username = username;
    this.password = password;
    this.ua = ua;
  }

  apiUrl(action, params = {}) {
    const q = new URLSearchParams({ username: this.username, password: this.password });
    if (action) q.set('action', action);
    for (const [k, v] of Object.entries(params)) q.set(k, String(v));
    return `${this.base}/player_api.php?${q}`;
  }

  call(action, params) {
    return fetchJson(this.apiUrl(action, params), { ua: this.ua, timeout: 30000, maxTime: 300000 });
  }

  async login() {
    const d = await this.call(null);
    if (!d || typeof d !== 'object' || !d.user_info) {
      throw new HttpError(502, 'This does not look like an Xtream Codes server');
    }
    if (Number(d.user_info.auth) !== 1) throw new HttpError(401, 'Login failed. Check the username and password.');
    const status = d.user_info.status;
    if (status && status !== 'Active') throw new HttpError(403, `Account status: ${status}`);
    return d;
  }

  streamUrl(kind, id, ext) {
    const u = encodeURIComponent(this.username);
    const p = encodeURIComponent(this.password);
    return `${this.base}/${kind}/${u}/${p}/${id}.${ext}`;
  }

  /** Catch-up URL. Xtream expects the start time in the server's own time zone. */
  timeshiftUrl(id, startMs, minutes, clock) {
    const u = encodeURIComponent(this.username);
    const p = encodeURIComponent(this.password);
    return `${this.base}/timeshift/${u}/${p}/${minutes}/${serverTime(startMs, clock)}/${id}.ts`;
  }

  xmltvUrl() {
    const q = new URLSearchParams({ username: this.username, password: this.password });
    return `${this.base}/xmltv.php?${q}`;
  }
}

const pad = (n) => String(n).padStart(2, '0');

/** Formats a time as YYYY-MM-DD:HH-MM in the provider's time zone. */
export function serverTime(ms, { tz, offset } = {}) {
  if (tz) {
    try {
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
      return `${parts.year}-${parts.month}-${parts.day}:${parts.hour}-${parts.minute}`;
    } catch {
      /* unknown zone name: fall back to the measured offset */
    }
  }
  const d = new Date(ms + (offset || 0));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}:${pad(d.getUTCHours())}-${pad(d.getUTCMinutes())}`;
}

/** The provider's clock: IANA zone name and/or offset from UTC in ms. */
export function serverClock(login) {
  const s = login.server_info || {};
  let offset = 0;
  const local = Date.parse(String(s.time_now || '').replace(' ', 'T') + 'Z');
  const ts = Number(s.timestamp_now) * 1000;
  if (local && ts) offset = Math.round((local - ts) / 900000) * 900000;
  let tz = typeof s.timezone === 'string' && s.timezone.includes('/') ? s.timezone : null;
  if (tz) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
    } catch {
      tz = null;
    }
  }
  return { tz, offset };
}

export function accountInfo(login) {
  const u = login.user_info || {};
  return {
    clock: serverClock(login),
    status: u.status || null,
    expires: u.exp_date && Number(u.exp_date) ? Number(u.exp_date) * 1000 : null,
    maxConnections: Number(u.max_connections) || null,
    activeConnections: Number(u.active_cons) || 0,
    trial: String(u.is_trial) === '1',
    formats: Array.isArray(u.allowed_output_formats) ? u.allowed_output_formats : [],
    checked: Date.now(),
  };
}

const arr = (v) => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : []);


function normalize(cats, streams, map) {
  const categories = arr(cats).map((c) => ({ id: String(c.category_id), name: String(c.category_name || 'Unnamed') }));
  const known = new Set(categories.map((c) => c.id));
  const items = [];
  let orphan = false;
  for (const s of arr(streams)) {
    const item = map(s);
    if (!item) continue;
    if (!known.has(item.cat)) {
      item.cat = '__none';
      orphan = true;
    }
    items.push(item);
  }
  if (orphan) categories.push({ id: '__none', name: 'Uncategorized' });
  return { categories, items };
}

export async function buildLive(x) {
  const [cats, streams] = await Promise.all([x.call('get_live_categories'), x.call('get_live_streams')]);
  let n = 0;
  return normalize(cats, streams, (s) => {
    n++;
    return {
      id: String(s.stream_id),
      num: Number(s.num) || n,
      name: String(s.name || '').trim() || `Channel ${n}`,
      logo: s.stream_icon || '',
      cat: String(s.category_id ?? ''),
      epg: s.epg_channel_id || '',
      ...(Number(s.tv_archive) === 1 && Number(s.tv_archive_duration) > 0 ? { arch: Number(s.tv_archive_duration) } : {}),
    };
  });
}
