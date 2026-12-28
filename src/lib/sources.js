// Adding, editing, refreshing and removing playlists (Xtream Codes accounts or M3U).
import fsp from 'node:fs/promises';
import { getConfig, saveConfig, getSource, newId, userAgent, playlistFile } from './store.js';
import { fetchText, HttpError, hostOf } from './http.js';
import { Xtream, normalizeServer, parseGetPhpUrl, accountInfo } from './xtream.js';
import * as catalog from './catalog.js';
import * as epg from './epg.js';

const cleanUrl = (u) => {
  const s = String(u || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) throw new HttpError(400, 'URLs must start with http:// or https://');
  return s;
};

export function publicSource(s) {
  return {
    id: s.id,
    type: s.type,
    name: s.name,
    host: s.type === 'xtream' ? hostOf(s.server) : s.file ? null : hostOf(s.url),
    server: s.type === 'xtream' ? s.server : undefined,
    username: s.type === 'xtream' ? s.username : undefined,
    file: s.file ? s.filename || 'playlist.m3u' : undefined,
    epgUrl: s.epgUrl || '',
    account: s.account || null,
  };
}

async function xtreamSource({ name, server, username, password, epgUrl }) {
  if (!username || !password) throw new HttpError(400, 'Enter your username and password');
  const src = { id: newId(), type: 'xtream', server: normalizeServer(server), username: String(username).trim(), password: String(password) };
  const login = await new Xtream(src, userAgent()).login();
  return { ...src, name: name?.trim() || hostOf(src.server), epgUrl: cleanUrl(epgUrl), account: accountInfo(login) };
}

export async function addSource(body) {
  const type = body?.type;
  let src;
  let m3uText = null;

  if (type === 'xtream') {
    src = await xtreamSource(body);
  } else if (type === 'm3u') {
    const url = cleanUrl(body.url);
    if (!url) throw new HttpError(400, 'Enter the playlist URL');
    // An Xtream "get.php" link gives a much better experience via the API (movies, series, guide).
    const xt = parseGetPhpUrl(url);
    if (xt) {
      try {
        src = await xtreamSource({ ...xt, name: body.name, epgUrl: body.epgUrl });
      } catch (err) {
        if (err.status === 401 || err.status === 403) throw err;
      }
    }
    if (!src) {
      m3uText = await fetchText(url, { ua: userAgent(), maxTime: 300000 });
      src = { id: newId(), type: 'm3u', name: body.name?.trim() || hostOf(url), url, epgUrl: cleanUrl(body.epgUrl) };
    }
  } else if (type === 'm3u-file') {
    if (!body.content) throw new HttpError(400, 'Choose a playlist file');
    m3uText = String(body.content);
    const filename = String(body.filename || 'playlist.m3u').slice(0, 120);
    src = { id: newId(), type: 'm3u', file: true, filename, name: body.name?.trim() || filename.replace(/\.m3u8?$/i, ''), epgUrl: cleanUrl(body.epgUrl) };
  } else {
    throw new HttpError(400, 'Unknown playlist type');
  }

  if (m3uText != null) {
    catalog.parseCatalog(m3uText); // validate before saving anything
    if (src.file) await fsp.writeFile(playlistFile(src.id), m3uText);
    await catalog.m3uCatalog(src, { text: m3uText });
  }

  const cfg = getConfig();
  cfg.sources.push(src);
  // extra: show its channels next to the playlist in use instead of switching to it.
  if (body.extra && cfg.settings.activeSource && getSource(cfg.settings.activeSource)) {
    cfg.settings.extraSources = [...(cfg.settings.extraSources || []), src.id];
  } else cfg.settings.activeSource = src.id;
  saveConfig();
  return src;
}

export function updateSource(id, body) {
  const src = getSource(id);
  if (!src) throw new HttpError(404, 'Playlist not found');
  if (typeof body.name === 'string' && body.name.trim()) src.name = body.name.trim().slice(0, 80);
  if (typeof body.epgUrl === 'string' && body.epgUrl.trim() !== (src.epgUrl || '')) {
    src.epgUrl = cleanUrl(body.epgUrl);
    epg.forget(id);
  }
  saveConfig();
  return src;
}

export async function removeSource(id) {
  const cfg = getConfig();
  const i = cfg.sources.findIndex((s) => s.id === id);
  if (i < 0) throw new HttpError(404, 'Playlist not found');
  cfg.sources.splice(i, 1);
  cfg.settings.extraSources = (cfg.settings.extraSources || []).filter((x) => x !== id);
  if (cfg.settings.activeSource === id) {
    cfg.settings.activeSource = cfg.sources[0]?.id || null;
    cfg.settings.extraSources = cfg.settings.extraSources.filter((x) => x !== cfg.settings.activeSource);
  }
  saveConfig();
  await catalog.forget(id);
  await epg.forget(id);
  await fsp.rm(playlistFile(id), { force: true });
}

export async function refreshSource(id) {
  const src = getSource(id);
  if (!src) throw new HttpError(404, 'Playlist not found');
  if (src.type === 'xtream') {
    src.account = accountInfo(await new Xtream(src, userAgent()).login());
    saveConfig();
  }
  await catalog.forget(id);
  await epg.forget(id);
  await catalog.getLive(src, { force: true });
  epg.ensure(src, { force: true });
  return src;
}
