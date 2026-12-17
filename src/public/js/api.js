// Thin client for the app's internal API.

async function req(method, path, body) {
  const opts = { method };
  if (body !== undefined) {
    opts.headers = { 'Content-Type': 'application/json' };
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
  return data;
}

const enc = encodeURIComponent;
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null && v !== '')).toString();
const modeQs = ({ compat, hevc }) => ({ mode: compat ? 'compat' : null, hevc: hevc ? 1 : null });

export const api = {
  /** Private mode: Twitch plays without your account, VLC does not list it as recent. */
  privateMode: false,

  state: () => req('GET', '/api/state'),
  prefs: () => req('GET', '/api/prefs'),
  savePrefs: (data) => req('PUT', '/api/prefs', data),

  addSource: (body) => req('POST', '/api/sources', body),
  updateSource: (id, body) => req('PATCH', `/api/sources/${id}`, body),
  removeSource: (id) => req('DELETE', `/api/sources/${id}`),
  refreshSource: (id) => req('POST', `/api/sources/${id}/refresh`, {}),
  saveSettings: (body) => req('POST', '/api/settings', body),

  channels: (src) => req('GET', `/api/channels/${src}`),

  epg: (src, ids, from, to) => req('GET', `/api/epg/${src}?ids=${ids.map(enc).join(',')}&from=${Math.round(from)}&to=${Math.round(to)}`),
  epgStatus: (src) => req('GET', `/api/epg/${src}/status`),
  epgRefresh: (src) => req('POST', `/api/epg/${src}/refresh`, {}),

  openLive: (src, id, fmt, o = {}) => req('GET', `/api/open/${src}/${enc(id)}?${qs({ fmt, ...modeQs(o), private: api.privateMode ? 1 : null })}`),
  openCatchup: (src, id, start, end, o = {}) => req('GET', `/api/catchup/${src}/${enc(id)}?${qs({ start: Math.round(start), end: Math.round(end), ...modeQs(o) })}`),
  archive: (src, id) => req('GET', `/api/archive/${src}/${enc(id)}`),
  search: (src, q) => req('GET', `/api/search/${src}?q=${enc(q)}`),
  directUrl: (src, id) => req('GET', `/api/url/${src}/${enc(id)}`),
  external: (body) => req('POST', '/api/external', { ...body, private: api.privateMode }),

  twitch: () => req('GET', '/api/twitch'),

  sportsMatch: (o) => req('GET', `/api/sports/match?${qs(o)}`),
  sportsGames: () => req('GET', '/api/sports/games'),
  sportsGame: (league, id) => req('GET', `/api/sports/game/${encodeURIComponent(league)}/${encodeURIComponent(id)}`),
  twitchChannels: (body) => req('POST', '/api/twitch/channels', body),

  relay: () => req('GET', '/api/relay'),
  saveRelay: (body) => req('POST', '/api/relay', body),
  relayIce: () => req('GET', '/api/relay/ice'),
  update: () => req('GET', '/api/update'),
  checkUpdate: () => req('POST', '/api/update/check', {}),
  downloadUpdate: () => req('POST', '/api/update/download', {}),
  autoUpdate: (on) => req('POST', '/api/update/auto', { on }),
  twitchSettings: (body) => req('POST', '/api/twitch/settings', body),
};
