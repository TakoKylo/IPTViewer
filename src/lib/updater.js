// Updates from the project's GitHub Releases page (https://github.com/TakoKylo/IPTViewer/releases).
// Every few hours the app asks GitHub for the newest release. When it is newer than this copy:
//  - installed copy: the new Setup exe is downloaded to %LOCALAPPDATA%\IPTViewer-updater and run
//    quietly when the app closes (or right away, on "Restart to update"), then the app starts again;
//  - portable copy: the new Portable exe is downloaded next to this one; "Restart to update" starts it,
//    and it deletes the old exe once that has closed;
//  - the TV app: the new apk is downloaded, and "Restart to update" hands it to the TV's installer;
//  - run from the source code (npm start): it only says that a new version exists.
// Each download is checked against the size and SHA-256 that GitHub lists for the file.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { request, HttpError } from './http.js';
import { settings, saveConfig } from './store.js';

export const REPO = 'TakoKylo/IPTViewer';
export const RELEASES_URL = `https://github.com/${REPO}/releases`;
// IPTVIEWER_UPDATE_FEED (tests) points the check at another copy of GitHub's "latest release" answer.
const FEED = process.env.IPTVIEWER_UPDATE_FEED || `https://api.github.com/repos/${REPO}/releases/latest`;
const EVERY = 6 * 3600e3; // how often to look for a new version
const FIRST = 15e3; // first look, a little after the app starts

let env = { version: readVersion(), mode: 'source', exe: null };
let release = null; // the newest release, when it is newer than this copy
let file = null; // the downloaded update, checked and ready to run
let timer = null;
let running = null; // the check or download in progress
const state = { status: 'idle', checkedAt: 0, progress: 0, error: null };

function readVersion() {
  try {
    return JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
  } catch {
    return '0.0.0';
  }
}

/** 1 when version a is newer than b, -1 when older, 0 when the same (major.minor.patch). */
export function compare(a, b) {
  const parts = (v) => String(v).replace(/^v/i, '').split(/[.+-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) ? 1 : -1;
  return 0;
}

const auto = () => settings().autoUpdate !== false;

/** What the interface shows. */
export function status() {
  return {
    version: env.version,
    mode: env.mode,
    auto: auto(),
    ...state,
    latest: release ? { version: release.version, name: release.name, notes: release.notes, url: release.url, date: release.date, file: !!release.asset } : null,
    releasesUrl: RELEASES_URL,
  };
}

/**
 * Called once by the desktop app (and the TV app). mode: 'installed' | 'portable' | 'source' | 'tv';
 * exe: the Portable exe (portable copies only).
 */
export function init({ version, mode, exe = null }) {
  env = { version: version || env.version, mode, exe };
  release = null;
  file = null;
  Object.assign(state, { status: 'idle', checkedAt: 0, progress: 0, error: null });
  clearTimeout(timer);
  const loop = async () => {
    await check().catch(() => {});
    timer = setTimeout(loop, EVERY);
    timer.unref?.();
  };
  timer = setTimeout(loop, Number(process.env.IPTVIEWER_UPDATE_FIRST) || FIRST);
  timer.unref?.();
}

export function setAuto(on) {
  settings().autoUpdate = !!on;
  saveConfig();
  if (on && state.status === 'available') download().catch(() => {});
  return status();
}

const ua = () => `IPTViewer/${env.version}`;

/** The download that suits this copy of the app. */
function pickAsset(assets) {
  const re = env.mode === 'portable' ? /^IPTViewer-Portable-[\w.-]+\.exe$/i
    : env.mode === 'tv' ? /^IPTViewer-TV-[\w.-]+\.apk$/i
    : /^IPTViewer-Setup-[\w.-]+\.exe$/i;
  const a = (assets || []).find((x) => re.test(x?.name || ''));
  if (!a?.browser_download_url) return null;
  const digest = /^sha256:([a-f0-9]{64})$/i.exec(a.digest || '')?.[1]?.toLowerCase() || null;
  return { name: path.basename(a.name), url: a.browser_download_url, size: Number(a.size) || 0, sha256: digest };
}

/** Ask GitHub for the newest release. */
export function check() {
  if (running) return running.then(status, status);
  running = (async () => {
    state.status = 'checking';
    state.error = null;
    try {
      let res;
      try {
        res = await request(FEED, { ua: ua(), headers: { Accept: 'application/vnd.github+json' }, timeout: 15000, signal: AbortSignal.timeout(30000) });
      } catch {
        throw new HttpError(502, 'GitHub could not be reached. Check your internet connection.');
      }
      const text = await res.text().catch(() => '');
      if (res.status === 404) {
        // No release published yet.
        release = null;
        state.status = 'latest';
        return;
      }
      if (res.status === 403 || res.status === 429) throw new HttpError(503, 'GitHub is busy. IPTViewer will try again later.');
      if (!res.ok) throw new HttpError(502, `GitHub answered with HTTP ${res.status}`);
      let r;
      try {
        r = JSON.parse(text);
      } catch {
        throw new HttpError(502, 'GitHub sent something unexpected.');
      }
      const version = String(r.tag_name || '').replace(/^v/i, '');
      if (!/^\d+\.\d+\.\d+/.test(version) || r.draft || r.prerelease || compare(version, env.version) <= 0) {
        release = null;
        file = null;
        state.status = 'latest';
        return;
      }
      const asset = env.mode === 'source' ? null : pickAsset(r.assets);
      const same = release?.version === version && release?.asset?.url === asset?.url;
      release = {
        version,
        name: String(r.name || `IPTViewer ${version}`).slice(0, 120),
        notes: String(r.body || '').slice(0, 4000),
        url: /^https:\/\/github\.com\//.test(r.html_url || '') ? r.html_url : RELEASES_URL,
        date: Date.parse(r.published_at) || 0,
        asset,
      };
      if (same && file) {
        state.status = 'ready';
        return;
      }
      file = null;
      // Downloaded before (portable copies keep it next to the app): use it if it is complete.
      if (asset && await verified(target(asset), asset)) {
        file = target(asset);
        state.status = 'ready';
        return;
      }
      state.status = 'available';
    } catch (err) {
      state.status = 'error';
      state.error = err.message;
      throw err;
    } finally {
      state.checkedAt = Date.now();
      running = null;
    }
  })();
  // Downloading by itself, when that is switched on.
  return running.then(() => {
    if (state.status === 'available' && auto() && release?.asset) download().catch(() => {});
    return status();
  });
}

/** Where the update is saved. */
function folder() {
  if (process.env.IPTVIEWER_UPDATE_DIR) return process.env.IPTVIEWER_UPDATE_DIR;
  if (env.mode === 'portable' && env.exe) return path.dirname(env.exe);
  return path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'IPTViewer-updater');
}
const target = (asset) => path.join(folder(), asset.name);

async function sha256(f) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(f)) hash.update(chunk);
  return hash.digest('hex');
}

async function verified(f, asset) {
  try {
    const st = await fsp.stat(f);
    if (!st.isFile() || (asset.size && st.size !== asset.size)) return false;
    return !asset.sha256 || (await sha256(f)) === asset.sha256;
  } catch {
    return false;
  }
}

/** Download the update (once, in the background). */
export function download() {
  if (running) return running.then(() => (state.status === 'available' ? download() : status()));
  if (state.status === 'ready') return Promise.resolve(status());
  if (!release?.asset) return Promise.reject(new HttpError(400, env.mode === 'source' ? 'Update the source code with git pull.' : 'There is no update to download.'));
  const asset = release.asset;
  running = (async () => {
    state.status = 'downloading';
    state.progress = 0;
    state.error = null;
    const dir = folder();
    const final = target(asset);
    const part = `${final}.part`;
    try {
      await fsp.mkdir(dir, { recursive: true });
      // Old installers from earlier updates (only in the app's own update folder, never a portable copy's).
      if (env.mode !== 'portable') {
        const old = env.mode === 'tv' ? /^IPTViewer-TV-.*\.apk(\.part)?$/i : /^IPTViewer-Setup-.*\.exe(\.part)?$/i;
        for (const f of await fsp.readdir(dir).catch(() => [])) {
          if (old.test(f) && f !== asset.name) await fsp.rm(path.join(dir, f), { force: true }).catch(() => {});
        }
      }
      let res;
      try {
        res = await request(asset.url, { ua: ua(), headers: { Accept: 'application/octet-stream' }, timeout: 30000 });
      } catch {
        throw new HttpError(502, 'GitHub could not be reached. Check your internet connection.');
      }
      if (!res.ok) {
        res.destroy();
        throw new HttpError(502, `GitHub answered with HTTP ${res.status}`);
      }
      const total = asset.size || Number(res.headers['content-length']) || 0;
      const hash = crypto.createHash('sha256');
      let got = 0;
      await new Promise((resolve, reject) => {
        let stall = null;
        const fail = (err) => {
          clearTimeout(stall);
          res.destroy();
          out.destroy();
          reject(err);
        };
        const kick = () => {
          clearTimeout(stall);
          stall = setTimeout(() => fail(new HttpError(504, 'The download stopped. IPTViewer will try again later.')), 60e3);
        };
        let out;
        try {
          out = fs.createWriteStream(part);
        } catch (err) {
          return reject(err);
        }
        out.on('error', (err) => fail(new HttpError(500, `Could not save the update in ${dir}: ${err.code || err.message}`)));
        out.on('finish', () => {
          clearTimeout(stall);
          resolve();
        });
        res.body.on('data', (c) => {
          got += c.length;
          hash.update(c);
          state.progress = total ? Math.min(1, got / total) : 0;
          kick();
        });
        res.body.on('error', () => fail(new HttpError(504, 'The download was interrupted.')));
        res.body.on('close', () => {
          if (!res.body.readableEnded) fail(new HttpError(504, 'The download was interrupted.'));
        });
        kick();
        res.body.pipe(out);
      });
      if (asset.size && got !== asset.size) throw new HttpError(502, 'The download was incomplete. IPTViewer will try again later.');
      if (asset.sha256 && hash.digest('hex') !== asset.sha256) throw new HttpError(502, 'The download was damaged. IPTViewer will try again later.');
      await fsp.rm(final, { force: true });
      await fsp.rename(part, final);
      if (release?.asset !== asset) return; // a newer release turned up meanwhile
      file = final;
      state.status = 'ready';
      state.progress = 1;
    } catch (err) {
      await fsp.rm(part, { force: true }).catch(() => {});
      state.status = release ? 'available' : 'error';
      state.error = err.message;
      throw err;
    } finally {
      running = null;
    }
  })();
  return running.then(status);
}

/**
 * How to run the downloaded update: { file, args, env }, or null when none is ready.
 * restart: start the app again afterwards (the installer does that itself with --force-run).
 */
export function plan({ restart }) {
  if (state.status !== 'ready' || !file) return null;
  if (env.mode === 'installed') return { file, args: ['--updated', '/S', ...(restart ? ['--force-run'] : [])], env: {} };
  if (env.mode === 'portable' && restart) return { file, args: [], env: { IPTVIEWER_UPDATED_FROM: env.exe || '' } };
  if (env.mode === 'tv' && restart) return { file, args: [], env: {} };
  return null;
}

/** When the app closes with an update ready: install it then (installed copies, automatic updates on). */
export function planOnQuit() {
  return auto() && env.mode === 'installed' ? plan({ restart: false }) : null;
}

/**
 * A portable copy that replaced an older one: delete the old exe once it has closed. Only an
 * IPTViewer-Portable-*.exe in the same folder as this one, never this exe itself.
 */
export async function removeOld(old) {
  if (!old || !env.exe) return false;
  const a = path.resolve(old);
  if (!/^IPTViewer-Portable-[\w.-]+\.exe$/i.test(path.basename(a))) return false;
  if (path.dirname(a).toLowerCase() !== path.dirname(path.resolve(env.exe)).toLowerCase()) return false;
  if (a.toLowerCase() === path.resolve(env.exe).toLowerCase()) return false;
  for (let i = 0; i < 40; i++) {
    try {
      await fsp.rm(a, { force: true });
      return !fs.existsSync(a);
    } catch {
      await new Promise((r) => setTimeout(r, 1500)); // still running: wait for it to close
    }
  }
  return false;
}
