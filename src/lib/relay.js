// A TURN relay for Watch together, for networks that block direct connections between apps
// (strict / symmetric NAT). Two kinds:
//  - Cloudflare Realtime TURN: the key (Turn Token ID + API token) stays here, in config.json
//    outside "settings"; the interface only ever gets logins that expire after a day.
//  - any other TURN server: address, username and password, given to the interface as they are.
// The relay only carries what the apps already encrypt end to end (WebRTC), so it can't see the picture.
import { getConfig, saveConfig } from './store.js';
import { request, HttpError } from './http.js';

const CF = 'https://rtc.live.cloudflare.com/v1/turn/keys';
const TTL = 24 * 3600; // seconds a minted login lasts
let cache = null; // { keyId, until, iceServers }

const conf = () => getConfig().relay || null;

/** What the interface may know about the relay (never the Cloudflare token or a password). */
export function status() {
  const r = conf();
  if (!r) return { kind: null };
  if (r.kind === 'cloudflare') return { kind: 'cloudflare', keyId: `${r.keyId.slice(0, 6)}…` };
  return { kind: 'custom', urls: r.urls, username: r.username };
}

const turnUrl = (u) => /^turns?:[^\s]{3,200}$/i.test(u);

async function cloudflare(keyId, token) {
  let res;
  try {
    res = await request(`${CF}/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`, {
      method: 'POST',
      ua: 'IPTViewer',
      body: JSON.stringify({ ttl: TTL }),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      timeout: 15000,
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new HttpError(502, 'Cloudflare could not be reached. Check your internet connection.');
  }
  let json = null;
  try {
    json = JSON.parse(await res.text());
  } catch {
    json = null;
  }
  if (res.status === 401 || res.status === 403) throw new HttpError(400, 'Cloudflare refused the key. Check the Turn Token ID and the API token.');
  if (res.status === 404) throw new HttpError(400, 'Cloudflare does not know that Turn Token ID. Check it.');
  if (!res.ok) throw new HttpError(502, `Cloudflare answered with HTTP ${res.status}`);
  let servers = json?.iceServers;
  if (servers && !Array.isArray(servers)) servers = [servers];
  servers = (servers || [])
    .filter((s) => s && s.urls)
    // Browsers can't use port 53 (Cloudflare lists it for other clients): drop those addresses.
    .map((s) => ({ ...s, urls: [].concat(s.urls).filter((u) => typeof u === 'string' && !/:53(\?|$)/.test(u)) }))
    .filter((s) => s.urls.length);
  if (!servers.some((s) => s.urls.some(turnUrl) && s.username && s.credential)) throw new HttpError(502, 'Cloudflare did not hand out a relay login.');
  return servers;
}

/** ICE servers for the relay (empty when none is set up). */
export async function iceServers() {
  const r = conf();
  if (!r) return [];
  if (r.kind === 'custom') return [{ urls: r.urls, username: r.username, credential: r.credential }];
  if (cache && cache.keyId === r.keyId && cache.until > Date.now() + 3600e3) return cache.iceServers;
  const servers = await cloudflare(r.keyId, r.token);
  cache = { keyId: r.keyId, until: Date.now() + TTL * 1000, iceServers: servers };
  return servers;
}

/** Set up, change or remove (kind: null) the relay. A Cloudflare key is tried before it is kept. */
export async function save(b = {}) {
  if (!b.kind) {
    getConfig().relay = null;
    cache = null;
  } else if (b.kind === 'cloudflare') {
    const keyId = String(b.keyId || '').trim();
    const token = String(b.token || '').trim();
    if (!/^[\w-]{8,100}$/.test(keyId)) throw new HttpError(400, 'Paste the Turn Token ID from Cloudflare.');
    if (!/^[\w.~+/=-]{8,400}$/.test(token)) throw new HttpError(400, 'Paste the API token from Cloudflare.');
    const servers = await cloudflare(keyId, token);
    getConfig().relay = { kind: 'cloudflare', keyId, token };
    cache = { keyId, until: Date.now() + TTL * 1000, iceServers: servers };
  } else if (b.kind === 'custom') {
    const urls = String(b.urls || '').split(/[\s,]+/).filter(Boolean);
    if (!urls.length || urls.length > 6 || !urls.every(turnUrl)) throw new HttpError(400, 'Relay addresses start with turn: or turns:, like turn:relay.example.com:3478');
    const username = String(b.username || '').trim().slice(0, 200);
    const credential = String(b.credential || '').slice(0, 300);
    if (!username || !credential) throw new HttpError(400, 'Fill in the relay\'s username and password.');
    getConfig().relay = { kind: 'custom', urls, username, credential };
    cache = null;
  } else {
    throw new HttpError(400, 'Unknown kind of relay.');
  }
  saveConfig();
  return status();
}
