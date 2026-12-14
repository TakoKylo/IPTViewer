// Twitch channels as live "channels": who is live, stream playlists, and the
// optional sign-in (followed channels, and no ads with Turbo / subscriptions).
// Uses the same public endpoints as Twitch's own website.
import { request, HttpError } from './http.js';
import { getConfig, saveConfig, settings } from './store.js';

const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'; // Twitch website's public client id
export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
export const PREFIX = 'tw:';
const LOGIN_RE = /^[a-z0-9_]{1,25}$/;
const STATUS_TTL = 45e3;
const FOLLOWS_TTL = 3 * 60e3;
const MAX_CHANNELS = 300;
const TOP_TTL = 2 * 60e3;
const TOP_COUNT = 100;
const TOP_SPARE = 25; // fetched past 100, to fill in for top channels that are already in the user's list
const MAX_ALIASES = 15; // Twitch refuses more root fields in one request
// Broadcast languages Twitch knows (for the "top live channels" list).
export const TOP_LANGS = ['EN', 'ES', 'DE', 'FR', 'PT', 'RU', 'JA', 'KO', 'IT', 'PL', 'TR', 'ZH', 'AR', 'CS', 'DA', 'NL', 'FI', 'EL', 'HU', 'ID', 'NO', 'SV', 'TH', 'UK', 'VI', 'BG', 'CA', 'HI', 'RO', 'SK', 'TL', 'ASL', 'OTHER'];

const USER_FIELDS = 'id login displayName profileImageURL(width: 150) stream { title viewersCount createdAt game { displayName } }';

const statusCache = new Map(); // login -> { t, user | null }
let follows = { t: 0, logins: [], error: null };
let top = { t: 0, lang: null, users: [], error: null };

function cfg() {
  const s = settings();
  if (!s.twitch || typeof s.twitch !== 'object') s.twitch = {};
  if (!Array.isArray(s.twitch.channels)) s.twitch.channels = [];
  if (typeof s.twitch.follows !== 'boolean') s.twitch.follows = true;
  if (typeof s.twitch.top !== 'boolean') s.twitch.top = true;
  if (!TOP_LANGS.includes(s.twitch.topLang)) s.twitch.topLang = '';
  return s.twitch;
}

const auth = () => getConfig().twitchAuth || null;
export const publicAuth = () => (auth() ? { login: auth().login, displayName: auth().displayName } : null);

/** "https://www.twitch.tv/Some_Name", "twitch.tv/some_name", "@some_name" -> "some_name" */
export function normalizeLogin(input) {
  let s = String(input || '').trim();
  const m = s.match(/twitch\.tv\/(?:popout\/)?([A-Za-z0-9_]{1,25})/i);
  if (m) s = m[1];
  s = s.replace(/^@/, '').toLowerCase();
  return LOGIN_RE.test(s) ? s : null;
}

async function gql(query, variables = {}, { signedIn = false } = {}) {
  const headers = { 'Client-ID': CLIENT_ID, 'Content-Type': 'application/json' };
  const a = signedIn ? auth() : null;
  if (a) headers.Authorization = `OAuth ${a.token}`;
  const res = await request('https://gql.twitch.tv/gql', {
    method: 'POST', body: JSON.stringify({ query, variables }), ua: UA, headers, timeout: 15000, signal: AbortSignal.timeout(20000),
  });
  let json;
  try {
    json = JSON.parse(await res.text());
  } catch {
    throw new HttpError(502, `Twitch did not answer properly (HTTP ${res.status})`);
  }
  if (res.status === 401) throw new HttpError(401, 'Your Twitch sign-in has expired. Sign in again in Settings.');
  if (!res.ok) throw new HttpError(502, `Twitch answered with HTTP ${res.status}`);
  if (json.errors?.length && !json.data) throw new HttpError(502, `Twitch: ${json.errors[0].message}`);
  return json.data || {};
}

/** Live status and profile for up to a few hundred logins (cached for 45 s). */
async function lookup(logins, maxAge = STATUS_TTL) {
  const now = Date.now();
  const need = [...new Set(logins)].filter((l) => !(statusCache.get(l)?.t > now - maxAge));
  for (let i = 0; i < need.length; i += 100) {
    const batch = need.slice(i, i + 100);
    const data = await gql(`query($l: [String!]) { users(logins: $l) { ${USER_FIELDS} } }`, { l: batch });
    const found = new Map((data.users || []).filter(Boolean).map((u) => [u.login, u]));
    for (const l of batch) statusCache.set(l, { t: now, user: found.get(l) || null });
  }
  return new Map(logins.map((l) => [l, statusCache.get(l)?.user || null]));
}

/** Channels the signed-in user follows (cached for a few minutes). */
async function followedLogins() {
  const a = auth();
  if (!a || !cfg().follows) return [];
  if (follows.t > Date.now() - FOLLOWS_TTL && follows.user === a.login) return follows.logins;
  const logins = [];
  let after = null;
  try {
    for (let page = 0; page < 5; page++) {
      const data = await gql(
        `query($after: Cursor) { currentUser { follows(first: 100, after: $after) { edges { cursor node { ${USER_FIELDS} } } pageInfo { hasNextPage } } } }`,
        { after }, { signedIn: true });
      const f = data.currentUser?.follows;
      if (!data.currentUser) throw new HttpError(401, 'Twitch did not accept your sign-in. Sign in again in Settings.');
      for (const e of f?.edges || []) {
        if (!e?.node?.login) continue;
        logins.push(e.node.login);
        statusCache.set(e.node.login, { t: Date.now(), user: e.node });
      }
      after = f?.edges?.at(-1)?.cursor;
      if (!f?.pageInfo?.hasNextPage || !after) break;
    }
    follows = { t: Date.now(), user: a.login, logins, error: null };
  } catch (err) {
    follows = { t: Date.now(), user: a.login, logins: follows.user === a.login ? follows.logins : [], error: err.message };
  }
  return follows.logins;
}

// ---------------------------------------------------------------- top live channels
//
// Twitch's website API returns at most 30 streams per list and refuses to page further
// without a browser check. So the list is asked for per broadcast language (up to 15
// lists per request) and merged. A language whose 30 all made the cut may have more:
// those are asked for again per popular game.

const STREAM_NODE = 'edges { node { title viewersCount createdAt game { displayName } broadcaster { id login displayName profileImageURL(width: 150) } } }';
const streamsField = (lang) => `streams(first: 30, options: {sort: VIEWER_COUNT${lang ? `, broadcasterLanguages: [${lang}]` : ''}}) { ${STREAM_NODE} }`;

/** Runs many aliased root fields, MAX_ALIASES per request, in parallel. */
async function many(fields) {
  const out = {};
  const batches = [];
  for (let i = 0; i < fields.length; i += MAX_ALIASES) batches.push(fields.slice(i, i + MAX_ALIASES));
  await Promise.all(batches.map(async (b) => {
    const data = await gql(`query { ${b.map((f) => `${f.key}: ${f.field}`).join('\n')} }`);
    for (const f of b) out[f.key] = data[f.key];
  }));
  return out;
}

async function fetchTop(lang) {
  const found = new Map(); // login -> stream node
  const add = (edges) => {
    for (const e of edges || []) {
      const n = e?.node;
      const login = n?.broadcaster?.login;
      if (login && !found.has(login)) found.set(login, n);
    }
  };
  const cut = () => {
    const v = [...found.values()].map((n) => n.viewersCount || 0).sort((a, b) => b - a);
    return v.length >= TOP_COUNT + TOP_SPARE ? v[TOP_COUNT + TOP_SPARE - 1] : 0;
  };
  const fields = [{ key: 'all', field: streamsField(lang) }];
  if (!lang) for (const l of TOP_LANGS) fields.push({ key: `l_${l}`, field: streamsField(l) });
  const first = await many(fields);
  for (const v of Object.values(first)) add(v?.edges);
  const threshold = cut();
  const deep = Object.entries(first)
    // (Twitch sometimes leaves one or two out of a full list of 30)
    .filter(([k, v]) => (lang || k !== 'all') && v?.edges?.length >= 25 && (v.edges.at(-1)?.node?.viewersCount || 0) > threshold)
    .map(([k]) => (k === 'all' ? lang : k.slice(2)))
    .slice(0, 3);
  if (deep.length) {
    const g = await gql('query { games(first: 15, options: {sort: VIEWER_COUNT}) { edges { node { id } } } }');
    const ids = (g.games?.edges || []).map((e) => e?.node?.id).filter((id) => /^\d+$/.test(String(id)));
    const more = [];
    for (const l of deep) {
      ids.forEach((id, i) => more.push({ key: `g_${l}_${i}`, field: `game(id: "${id}") { streams(first: 30, options: {sort: VIEWER_COUNT, broadcasterLanguages: [${l}]}) { ${STREAM_NODE} } }` }));
    }
    const r = await many(more);
    for (const v of Object.values(r)) add(v?.streams?.edges);
  }
  const now = Date.now();
  return [...found.values()]
    .sort((a, b) => (b.viewersCount || 0) - (a.viewersCount || 0))
    .slice(0, TOP_COUNT + TOP_SPARE)
    .map((n) => {
      const b = n.broadcaster;
      const user = { id: b.id, login: b.login, displayName: b.displayName, profileImageURL: b.profileImageURL, stream: { title: n.title, viewersCount: n.viewersCount, createdAt: n.createdAt, game: n.game } };
      statusCache.set(b.login, { t: now, user }); // so playing one doesn't need another lookup
      return user;
    });
}

/** The most-watched live channels right now (cached for 2 minutes). */
async function topUsers(lang) {
  if (top.lang === lang && Date.now() - top.t < TOP_TTL) {
    if (!top.users.length && top.error) throw new HttpError(502, top.error);
    return top.users;
  }
  try {
    top = { t: Date.now(), lang, users: await fetchTop(lang), error: null };
  } catch (err) {
    top = { t: Date.now() - TOP_TTL + 30e3, lang, users: top.lang === lang ? top.users : [], error: err.message }; // retry in 30 s
    if (!top.users.length) throw err;
  }
  return top.users;
}

function toItem(login, u, flags) {
  const s = u?.stream;
  return {
    id: PREFIX + login,
    name: u?.displayName || login,
    logo: u?.profileImageURL || '',
    cat: '__twitch',
    tw: {
      login,
      live: !!s,
      title: s?.title || '',
      game: s?.game?.displayName || '',
      viewers: s?.viewersCount || 0,
      since: s?.createdAt ? Date.parse(s.createdAt) : 0,
      missing: !u,
      ...flags,
    },
  };
}

/** Everything the app shows: added + followed channels with live status. */
export async function list() {
  const c = cfg();
  const added = c.channels.filter((l) => LOGIN_RE.test(l));
  let error = null;
  let followed = [];
  try {
    followed = await followedLogins();
  } catch (err) {
    error = err.message;
  }
  const all = [...new Set([...added, ...followed])];
  let users = new Map();
  try {
    users = await lookup(all);
  } catch (err) {
    error = err.message;
    users = new Map(all.map((l) => [l, statusCache.get(l)?.user || null]));
  }
  const addedSet = new Set(added);
  const followedSet = new Set(followed);
  const items = all.map((l) => toItem(l, users.get(l), { added: addedSet.has(l), followed: followedSet.has(l) }));
  items.sort((a, b) => (b.tw.live - a.tw.live) || (b.tw.viewers - a.tw.viewers) || a.name.localeCompare(b.name));
  // The top live channels come after the user's own (without the ones already there).
  let topError = null;
  if (c.top) {
    let list = [];
    try {
      list = await topUsers(c.topLang);
    } catch (err) {
      topError = err.message;
    }
    const own = new Set(all);
    let n = 0;
    for (const u of list) {
      if (n >= TOP_COUNT) break;
      if (own.has(u.login)) continue;
      items.push(toItem(u.login, u, { top: true }));
      n++;
    }
  }
  return {
    auth: publicAuth(),
    follows: c.follows,
    channels: added,
    followsError: auth() && c.follows ? follows.error : null,
    top: c.top,
    topLang: c.topLang,
    topError,
    error,
    items,
  };
}

export async function addChannel(input) {
  const login = normalizeLogin(input);
  if (!login) throw new HttpError(400, 'Enter a Twitch channel name or link, for example twitch.tv/name');
  const c = cfg();
  if (c.channels.includes(login)) return login;
  if (c.channels.length >= MAX_CHANNELS) throw new HttpError(400, 'That is the maximum number of Twitch channels');
  const u = (await lookup([login], 0)).get(login);
  if (!u) throw new HttpError(404, `There is no Twitch channel called "${login}"`);
  c.channels.push(login);
  saveConfig();
  return login;
}

export function removeChannel(input) {
  const login = normalizeLogin(input);
  const c = cfg();
  c.channels = c.channels.filter((l) => l !== login);
  saveConfig();
}

export function setTop({ top: on, topLang } = {}) {
  const c = cfg();
  if (typeof on === 'boolean') c.top = on;
  if (typeof topLang === 'string') c.topLang = TOP_LANGS.includes(topLang) ? topLang : '';
  saveConfig();
}

export function setFollows(on) {
  cfg().follows = !!on;
  follows.t = 0;
  saveConfig();
}

/** The HLS playlist for a live channel (the signed-in account is used when there is one). */
/** The stream's playlist URL. anonymous: watch without the signed-in account (private mode). */
export async function playlist(login, { anonymous = false } = {}) {
  login = normalizeLogin(login);
  if (!login) throw new HttpError(400, 'Invalid Twitch channel');
  const u = (await lookup([login], 15e3)).get(login);
  if (!u) throw new HttpError(404, 'This Twitch channel no longer exists.');
  if (!u.stream) throw new HttpError(404, `${u.displayName || login} is offline right now.`);
  const q = 'query($c: String!) { streamPlaybackAccessToken(channelName: $c, params: { platform: "web", playerBackend: "mediaplayer", playerType: "site" }) { value signature } }';
  let tok = null;
  try {
    tok = (await gql(q, { c: login }, { signedIn: !anonymous })).streamPlaybackAccessToken;
  } catch (err) {
    if (anonymous || !auth()) throw err;
    tok = (await gql(q, { c: login })).streamPlaybackAccessToken; // sign-in broken: watch without it
  }
  if (!tok?.value) throw new HttpError(502, 'Twitch did not return a stream for this channel.');
  try {
    const v = JSON.parse(tok.value);
    if (v.authorization?.forbidden) throw new HttpError(403, `Twitch does not allow this stream here${v.authorization.reason ? ` (${v.authorization.reason})` : ''}.`);
  } catch (err) {
    if (err instanceof HttpError) throw err;
  }
  const params = new URLSearchParams({
    sig: tok.signature,
    token: tok.value,
    allow_source: 'true',
    allow_audio_only: 'true',
    playlist_include_framerate: 'true',
    supported_codecs: 'avc1',
    player: 'twitchweb',
    p: String(Math.floor(Math.random() * 9e6) + 1e6),
  });
  return `https://usher.ttvnw.net/api/channel/hls/${login}.m3u8?${params}`;
}

/** Store a sign-in token from the Twitch login window (validated first). */
export async function signIn(token) {
  if (!/^[a-z0-9]{20,64}$/i.test(String(token || ''))) throw new HttpError(400, 'Twitch did not complete the sign-in.');
  const res = await request('https://id.twitch.tv/oauth2/validate', { ua: UA, headers: { Authorization: `OAuth ${token}` }, timeout: 15000 });
  const text = await res.text().catch(() => '');
  if (!res.ok) throw new HttpError(401, 'Twitch did not accept the sign-in. Please try again.');
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    throw new HttpError(502, 'Twitch did not answer properly.');
  }
  let displayName = v.login;
  try {
    displayName = (await lookup([v.login], 0)).get(v.login)?.displayName || v.login;
  } catch {
    /* name is cosmetic */
  }
  getConfig().twitchAuth = { token, login: v.login, userId: v.user_id, displayName };
  follows = { t: 0, logins: [], error: null };
  saveConfig();
  return publicAuth();
}

/** Forget the sign-in (and ask Twitch to end that session). */
export async function signOut() {
  const a = auth();
  getConfig().twitchAuth = null;
  follows = { t: 0, logins: [], error: null };
  saveConfig();
  if (!a?.token) return;
  try {
    const body = new URLSearchParams({ client_id: CLIENT_ID, token: a.token }).toString();
    const res = await request('https://id.twitch.tv/oauth2/revoke', {
      method: 'POST', body, ua: UA, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000,
    });
    res.destroy();
  } catch {
    /* best effort */
  }
}
