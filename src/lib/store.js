// Persistent settings, playlist sources and on-disk caches.
// Everything lives in the user's app-data folder (not the project folder),
// so IPTV credentials never end up in the repo or a synced folder.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const root = process.env.IPTVIEWER_DATA
  || path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'IPTViewer');

export const paths = {
  root,
  config: path.join(root, 'config.json'),
  cache: path.join(root, 'cache'),
  playlists: path.join(root, 'playlists'),
};
for (const dir of [paths.cache, paths.playlists]) fs.mkdirSync(dir, { recursive: true });

// Many IPTV providers reject browser user agents, so default to a common player UA.
export const DEFAULT_UA = 'VLC/3.0.21 LibVLC/3.0.21';

// compat: when to run channels through ffmpeg ('auto' = only channels that need it).
// twitch: channels added by hand, and whether to include followed channels.
// web: the built-in browser's ad blocker, and sites it is switched off for.
// extraSources: other playlists whose channels Live TV shows next to the active one's.
const defaultSettings = () => ({
  activeSource: null, extraSources: [], liveFormat: 'ts', userAgent: DEFAULT_UA, compat: 'auto', ffmpegPath: '',
  twitch: { channels: [], follows: true },
  web: { adblock: true, allow: [], youtube: true },
  autoUpdate: true, // download updates by themselves (see updater.js)
});

let config = loadConfig();

function loadConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(paths.config, 'utf8'));
    const d = defaultSettings();
    const st = { ...d, ...(raw.settings || {}) };
    st.twitch = { ...d.twitch, ...(st.twitch || {}) };
    st.web = { ...d.web, ...(st.web || {}) };
    return {
      sources: Array.isArray(raw.sources) ? raw.sources : [],
      settings: st,
      // Kept outside "settings" so it is never sent to the interface.
      twitchAuth: raw.twitchAuth && typeof raw.twitchAuth.token === 'string' ? raw.twitchAuth : null,
      // Watch together relay (TURN). Also kept out of "settings": it can hold a Cloudflare API token.
      relay: raw.relay && typeof raw.relay.kind === 'string' ? raw.relay : null,
    };
  } catch {
    return { sources: [], settings: defaultSettings(), twitchAuth: null, relay: null };
  }
}

export const getConfig = () => config;
export const settings = () => config.settings;
export const userAgent = () => config.settings.userAgent || DEFAULT_UA;
export const getSource = (id) => config.sources.find((s) => s.id === id) || null;
export const newId = () => crypto.randomBytes(5).toString('hex');
export const playlistFile = (id) => path.join(paths.playlists, `${id}.m3u`);

export function saveConfig() {
  writeAtomicSync(paths.config, JSON.stringify(config, null, 2));
}

function writeAtomicSync(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.writeFileSync(file, text);
    fs.rmSync(tmp, { force: true });
  }
}

export async function readCache(name) {
  try {
    return JSON.parse(await fsp.readFile(path.join(paths.cache, name), 'utf8'));
  } catch {
    return null;
  }
}

export async function writeCache(name, data) {
  const file = path.join(paths.cache, name);
  const tmp = `${file}.${process.pid}.tmp`;
  const text = JSON.stringify(data);
  await fsp.writeFile(tmp, text);
  try {
    await fsp.rename(tmp, file);
  } catch {
    await fsp.writeFile(file, text);
    await fsp.rm(tmp, { force: true });
  }
}

export async function removeCache(prefix) {
  for (const f of await fsp.readdir(paths.cache)) {
    if (f.startsWith(prefix)) await fsp.rm(path.join(paths.cache, f), { force: true });
  }
}
