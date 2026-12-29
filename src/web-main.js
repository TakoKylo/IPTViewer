// Main-process side of the built-in web browser (a <webview> in the app window),
// of the YouTube section (YouTube's TV app, in a <webview> too) and of the Twitch sign-in window.
//
// The browser runs in its own session ("persist:web"; "web-private", kept in memory
// only, in private mode), walled off from the app:
// no access to the app's preload, no Node, sandboxed, and it can never reach the
// app's internal server. Ads and trackers are blocked with Ghostery's engine
// (EasyList, EasyPrivacy and uBlock Origin lists), refreshed weekly.
import { BrowserWindow, Menu, clipboard, ipcMain, nativeTheme, net, session, shell, webContents } from 'electron';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { ElectronBlocker } from '@ghostery/adblocker-electron';
import { paths, settings } from './lib/store.js';
import * as twitch from './lib/twitch.js';

export const WEB_PARTITION = 'persist:web';
export const PRIVATE_PARTITION = 'web-private'; // no "persist:": never written to disk
// The YouTube section: its own sessions, walled off like the web browser's, but presenting themselves as a TV,
// and without the ad blocker (it stops YouTube's TV app from showing any videos).
export const TV_PARTITION = 'persist:youtube';
export const TV_PRIVATE_PARTITION = 'youtube-private';
export const TV_URL = 'https://www.youtube.com/tv';
// YouTube serves its TV app (youtube.com/tv) to TVs only. This is how a Samsung smart TV's browser (Tizen,
// built on Chromium like this app) introduces itself, so YouTube also sends video this engine plays.
// (As a Cobalt TV it sends formats only TV chips play; as a Chromecast it only waits to be cast to.)
const TV_UA = 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36';
const LOGIN_PARTITION = 'persist:twitch-login';
const ENGINE_FILE = path.join(paths.cache, 'adblock-engine.bin');
const ENGINE_MAX_AGE = 7 * 86400e3;
const PRELOAD_PATH = createRequire(import.meta.url).resolve('@ghostery/adblocker-electron-preload');
// The YouTube section's own preload: takes the ads out of what YouTube sends (Settings → Web, "Remove ads in YouTube").
const YT_PRELOAD_PATH = fileURLToPath(new URL('./yt-preload.cjs', import.meta.url));
// Ad servers the YouTube section never needs (with ads removed it shouldn't ask them anything anyway).
const YT_AD_URL = /^https?:\/\/(?:[^/]+\.)?(?:doubleclick\.net|googlesyndication\.com|googleadservices\.com)\/|^https?:\/\/(?:www\.|m\.)?youtube\.com\/(?:pagead\/|api\/stats\/ads|get_midroll_)/;

const blocked = new Map(); // guest webContents id -> requests blocked on the current page
const webSessions = new Set(); // the sessions web pages may use
const tvSessions = new Set(); // of those, the YouTube section's
const adblock = { engine: null, ready: false, loading: false, error: null, updated: 0 };
let allowCache = { list: null, set: new Set() };
let getWin = () => null;
let appPort = 0;
let log = console.error;

/** Electron's default user agent mentions Electron and the app; some sites refuse those. */
const cleanUA = (ua) => ua.replace(/\s(?:iptviewer|IPTViewer)\/\S+/g, '').replace(/\sElectron\/\S+/g, '');

function webSettings() {
  const w = settings().web || {};
  if (allowCache.list !== w.allow) allowCache = { list: w.allow, set: new Set(w.allow || []) };
  return { on: w.adblock !== false, allow: allowCache.set, youtube: w.youtube !== false };
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** Blocking is off for a site if the user allowed it (or any parent domain of it). */
function siteAllowed(url) {
  const { allow } = webSettings();
  if (!allow.size) return false;
  let h = hostOf(url);
  while (h) {
    if (allow.has(h)) return true;
    const i = h.indexOf('.');
    if (i < 0) break;
    h = h.slice(i + 1);
  }
  return false;
}

function pageUrlOf(details) {
  if (details.resourceType === 'mainFrame') return details.url;
  try {
    return webContents.fromId(details.webContentsId)?.getURL() || '';
  } catch {
    return '';
  }
}

const blockingFor = (details) => {
  const { on } = webSettings();
  return on && adblock.engine && !siteAllowed(pageUrlOf(details));
};

/** The app's own server (127.0.0.1:port) is off limits to websites. */
function isAppServer(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^\[|\]$/g, '');
    return ['127.0.0.1', 'localhost', '::1', '0.0.0.0'].includes(host) && Number(u.port) === appPort;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- ad blocker

async function loadEngine({ force = false } = {}) {
  if (adblock.loading) return;
  adblock.loading = true;
  try {
    let age = Infinity;
    if (!adblock.engine) {
      try {
        const st = await fsp.stat(ENGINE_FILE);
        adblock.engine = ElectronBlocker.deserialize(new Uint8Array(await fsp.readFile(ENGINE_FILE)));
        adblock.updated = st.mtimeMs;
        adblock.ready = true;
        age = Date.now() - st.mtimeMs;
      } catch {
        adblock.engine = null; // missing or from an older version: download a fresh one
      }
    } else age = Date.now() - adblock.updated;
    if (force || !adblock.engine || age > ENGINE_MAX_AGE) {
      const fresh = await ElectronBlocker.fromPrebuiltAdsAndTracking((url) => net.fetch(url));
      adblock.engine = fresh;
      adblock.ready = true;
      adblock.updated = Date.now();
      adblock.error = null;
      await fsp.writeFile(ENGINE_FILE, fresh.serialize()).catch((err) => log('adblock cache', err));
    }
  } catch (err) {
    adblock.error = err?.message || String(err);
    log('adblock', err);
  } finally {
    adblock.loading = false;
  }
}

function setupWebSession(partition, { tv = false } = {}) {
  const ses = session.fromPartition(partition);
  webSessions.add(ses);
  if (tv) tvSessions.add(ses);
  ses.setUserAgent(tv ? TV_UA : cleanUA(ses.getUserAgent()));

  // Websites get full screen and clipboard writes; no camera, mic, location, notifications, USB…
  const OK = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock']);
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(OK.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => OK.has(permission));
  ses.setDevicePermissionHandler(() => false);

  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, cb) => {
    if (isAppServer(details.url)) return cb({ cancel: true });
    if (tv) return cb(webSettings().youtube && YT_AD_URL.test(details.url) ? { cancel: true } : {});
    if (!blockingFor(details)) return cb({});
    try {
      adblock.engine.onBeforeRequest(details, (result) => {
        if ((result.cancel || result.redirectURL) && details.webContentsId) {
          blocked.set(details.webContentsId, (blocked.get(details.webContentsId) || 0) + 1);
        }
        cb(result);
      });
    } catch (err) {
      log('adblock request', err);
      cb({});
    }
  });
  ses.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (details, cb) => {
    if (tv || !blockingFor(details)) return cb({});
    try {
      adblock.engine.onHeadersReceived(details, cb);
    } catch {
      cb({});
    }
  });

  // Cosmetic filtering (hides ad boxes) runs through Ghostery's preload in the web browser's sessions only.
  if (!tv) ses.registerPreloadScript({ type: 'frame', filePath: PRELOAD_PATH });
  else ses.registerPreloadScript({ type: 'frame', filePath: YT_PRELOAD_PATH });
  return ses;
}

function setupCosmeticFilters() {
  ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', (event, url, msg) => {
    if (!webSessions.has(event.sender.session) || tvSessions.has(event.sender.session) || !webSettings().on || !adblock.engine || siteAllowed(event.sender.getURL())) return undefined;
    return adblock.engine.onInjectCosmeticFilters(event, url, msg);
  });
  ipcMain.handle('@ghostery/adblocker/is-mutation-observer-enabled', (event) => (
    webSessions.has(event.sender.session) && !!adblock.engine?.config.enableMutationObserver));
}

/** Delete everything a web session holds: cookies, logins, site data and cache. */
async function wipeSession(ses) {
  await ses.clearData();
  await ses.clearStorageData();
  await ses.clearCache();
  await ses.clearAuthCache();
  await ses.clearHostResolverCache();
}

// ---------------------------------------------------------------- guest pages (<webview>)

function sendToApp(channel, data) {
  const w = getWin();
  if (w && !w.isDestroyed()) w.webContents.send(channel, data);
}

const MENU_KEYS = new Set(['ContextMenu', 'BrowserHome', 'F10']);
/** Buttons of a remote that Windows doesn't hand on as keys. */
const COMMANDS = { 'media-channel-up': 'ChannelUp', 'media-channel-down': 'ChannelDown', 'media-fast-forward': 'MediaFastForward', 'media-rewind': 'MediaRewind' };

function setupGuest(wc) {
  wc.setWindowOpenHandler(({ url }) => {
    // Links that open a new tab or window open in the same view instead.
    if (/^https?:\/\//i.test(url)) wc.loadURL(url).catch(() => {});
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    if (!/^(https?:|about:blank)/i.test(url)) e.preventDefault();
  });
  wc.on('will-redirect', (e, url) => {
    if (!/^https?:/i.test(url)) e.preventDefault();
  });
  wc.on('did-start-navigation', (details, url, isInPlace, isMainFrame) => {
    const main = details?.isMainFrame ?? isMainFrame;
    const same = details?.isSameDocument ?? isInPlace;
    if (main && !same) blocked.set(wc.id, 0);
  });
  wc.on('destroyed', () => blocked.delete(wc.id));
  let pageFullScreen = false; // a video on the page is full screen: Esc leaves that first
  wc.on('enter-html-full-screen', () => { pageFullScreen = true; });
  wc.on('leave-html-full-screen', () => { pageFullScreen = false; });

  const tv = tvSessions.has(wc.session);
  const down = new Map(); // keys that were pressed on this page, and when they were last heard of
  wc.on('before-input-event', (event, input) => {
    // A press belongs to where it began: holding OK on "YouTube" in the side menu mustn't go on to pick a video here.
    // (If the page lost the keyboard in between, it never heard that a key went up again: old ones don't count.)
    const button = input.code || input.key;
    const known = down.has(button) && (input.type === 'keyUp' || Date.now() - down.get(button) < 1500);
    if ((input.type === 'keyUp' || input.isAutoRepeat) && !known) {
      event.preventDefault();
      return;
    }
    if (input.type === 'keyUp') down.delete(button);
    else down.set(button, Date.now());
    if (input.type !== 'keyDown') return;
    const key = input.key;
    const lower = key.toLowerCase();
    const w = getWin();
    // The menu / home keys and F10 open the app's side menu.
    if (MENU_KEYS.has(key)) {
      event.preventDefault();
      if (!input.isAutoRepeat) sendToApp('web:key', { key: 'menu' });
      return;
    }
    if (tv) {
      // YouTube's TV app takes the remote's keys itself (Esc and Backspace are its Back).
      // Ctrl+Shift+N is still private mode.
      if (key === 'BrowserBack') {
        event.preventDefault();
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
        wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
      } else if (key === 'F11') {
        event.preventDefault();
        w?.setFullScreen(!w.isFullScreen());
      } else if (key === 'F5' || (input.control && lower === 'r')) {
        event.preventDefault();
        wc.loadURL(TV_URL).catch(() => {});
      } else if (input.control && input.shift && lower === 'n') {
        event.preventDefault();
        if (!input.isAutoRepeat) sendToApp('web:key', { key: 'private' });
      } else if (input.control && input.shift && lower === 'i') {
        event.preventDefault();
        wc.openDevTools({ mode: 'detach' });
      }
      return;
    }
    if (key === 'Escape' && !pageFullScreen) {
      event.preventDefault();
      sendToApp('web:key', { key: 'Escape' });
    } else if (key === 'BrowserBack') { // a remote's Back. (The mouse's isn't a key, see attachToWindow.)
      event.preventDefault();
      if (!input.isAutoRepeat) sendToApp('web:key', { key: 'back' });
    } else if (key === 'F11') {
      event.preventDefault();
      w?.setFullScreen(!w.isFullScreen());
    } else if (key === 'F5' || (input.control && lower === 'r')) {
      event.preventDefault();
      wc.reload();
    } else if (input.alt && key === 'ArrowLeft') {
      event.preventDefault();
      if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    } else if (input.alt && key === 'ArrowRight') {
      event.preventDefault();
      if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    } else if (key === 'F6' || (input.control && lower === 'l') || (input.alt && lower === 'd')) {
      event.preventDefault();
      sendToApp('web:key', { key: 'address' });
    } else if (input.control && input.shift && lower === 'n') {
      event.preventDefault();
      if (!input.isAutoRepeat) sendToApp('web:key', { key: 'private' });
    } else if (input.control && input.shift && lower === 'i') {
      event.preventDefault();
      wc.openDevTools({ mode: 'detach' });
    }
  });

  // A small right-click menu (Electron has none by default).
  wc.on('context-menu', (_e, p) => {
    if (tv) {
      Menu.buildFromTemplate([{ label: 'Back to YouTube\'s home screen', click: () => wc.loadURL(TV_URL).catch(() => {}) }]).popup({ window: getWin() || undefined });
      return;
    }
    const nav = wc.navigationHistory;
    const t = [
      { label: 'Back', enabled: nav.canGoBack(), click: () => nav.goBack() },
      { label: 'Forward', enabled: nav.canGoForward(), click: () => nav.goForward() },
      { label: 'Reload', click: () => wc.reload() },
    ];
    const edit = [];
    if (p.isEditable) {
      edit.push({ label: 'Cut', role: 'cut', enabled: p.editFlags.canCut }, { label: 'Copy', role: 'copy', enabled: p.editFlags.canCopy },
        { label: 'Paste', role: 'paste', enabled: p.editFlags.canPaste }, { label: 'Select all', role: 'selectAll' });
    } else if (p.selectionText) edit.push({ label: 'Copy', role: 'copy' });
    if (p.linkURL && /^https?:/i.test(p.linkURL)) {
      edit.push({ label: 'Open link', click: () => wc.loadURL(p.linkURL).catch(() => {}) },
        { label: 'Open link in your browser', click: () => shell.openExternal(p.linkURL) },
        { label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) });
    }
    if (p.mediaType === 'image' && /^https?:/i.test(p.srcURL)) edit.push({ label: 'Copy image address', click: () => clipboard.writeText(p.srcURL) });
    const menu = Menu.buildFromTemplate(edit.length ? [...edit, { type: 'separator' }, ...t] : t);
    menu.popup({ window: getWin() || undefined });
  });
}

/** Locks down every <webview> the app window creates. */
export function attachToWindow(win) {
  win.webContents.on('will-attach-webview', (event, prefs, params) => {
    delete prefs.preload;
    delete prefs.preloadURL;
    prefs.nodeIntegration = false;
    prefs.nodeIntegrationInSubFrames = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    prefs.webSecurity = true;
    prefs.allowRunningInsecureContent = false;
    const tv = params.partition === TV_PARTITION || params.partition === TV_PRIVATE_PARTITION;
    if (params.partition !== WEB_PARTITION && params.partition !== PRIVATE_PARTITION && !tv) event.preventDefault();
    if (params.src && !/^(https?:|about:blank)/i.test(params.src)) event.preventDefault();
    if (tv && params.src && !params.src.startsWith(TV_URL)) event.preventDefault(); // the YouTube section only opens YouTube
  });
  win.webContents.on('did-attach-webview', (_e, wc) => {
    if (!webSessions.has(wc.session)) {
      log('webview', new Error('webview attached with the wrong session; closing it'));
      wc.close();
      return;
    }
    setupGuest(wc);
  });
  // Mouse back / forward buttons, and some of a remote's.
  win.on('app-command', (_e, cmd) => {
    if (cmd === 'browser-backward' || cmd === 'browser-forward') sendToApp('web:key', { key: cmd });
    else if (COMMANDS[cmd]) sendToApp('web:key', { press: COMMANDS[cmd] });
  });
}

// ---------------------------------------------------------------- Twitch sign-in window

async function twitchSignIn(parent) {
  const ses = session.fromPartition(LOGIN_PARTITION);
  ses.setUserAgent(cleanUA(ses.getUserAgent()));
  ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  const isTwitch = (c) => /(^|\.)twitch\.tv$/i.test(String(c.domain || '').replace(/^\./, ''));
  const existing = (await ses.cookies.get({ name: 'auth-token' })).find(isTwitch);
  if (existing?.value) return existing.value; // still signed in from last time

  return new Promise((resolve) => {
    const w = new BrowserWindow({
      parent: parent || undefined,
      modal: !!parent,
      width: 520,
      height: 800,
      title: 'Sign in to Twitch',
      autoHideMenuBar: true,
      backgroundColor: '#0e0e10',
      webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    w.removeMenu();
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      ses.cookies.off('changed', onCookie);
      if (!w.isDestroyed()) w.close();
      resolve(value);
    };
    const onCookie = (_e, cookie, _cause, removed) => {
      if (!removed && cookie.name === 'auth-token' && cookie.value && isTwitch(cookie)) finish(cookie.value);
    };
    ses.cookies.on('changed', onCookie);
    w.on('closed', () => finish(null));
    w.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https:\/\/([\w-]+\.)*twitch\.tv\//i.test(url)) w.loadURL(url);
      else if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    w.webContents.on('will-navigate', (e, url) => {
      if (!/^https:\/\//i.test(url)) e.preventDefault();
    });
    w.loadURL('https://www.twitch.tv/login').catch((err) => log('twitch login', err));
  });
}

// ---------------------------------------------------------------- IPC for the app window

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    const w = getWin();
    if (!w || event.sender !== w.webContents) throw new Error('Not allowed');
    return fn(...args);
  });
}

/** Call once after the app is ready. */
export function setupWeb({ window: winGetter, port, logError }) {
  getWin = winGetter;
  appPort = port;
  log = logError || log;
  const ses = setupWebSession(WEB_PARTITION);
  const privateSes = setupWebSession(PRIVATE_PARTITION);
  const tvSes = setupWebSession(TV_PARTITION, { tv: true });
  const tvPrivateSes = setupWebSession(TV_PRIVATE_PARTITION, { tv: true });
  setupCosmeticFilters();
  // ← had nowhere to go in YouTube.
  ipcMain.on('yt:left', (event) => {
    if (tvSessions.has(event.sender.session)) sendToApp('web:key', { key: 'left' });
  });
  // The YouTube preload asks, as the page starts, whether to remove the ads.
  ipcMain.on('yt:adfree', (event) => {
    event.returnValue = tvSessions.has(event.sender.session) && webSettings().youtube;
  });
  loadEngine();
  setInterval(() => loadEngine(), 12 * 3600e3).unref?.();

  handle('web:stats', (id) => ({
    blocked: blocked.get(Number(id)) || 0,
    adblock: { ready: adblock.ready, loading: adblock.loading, error: adblock.error, updated: adblock.updated },
  }));
  handle('web:update-filters', async () => {
    await loadEngine({ force: true });
    return { ready: adblock.ready, error: adblock.error, updated: adblock.updated };
  });
  // private: the private-mode session. history: pages and cached files, keeping cookies and logins.
  // all: everything, cookies and logins included.
  handle('web:clear', async (what) => {
    if (what === 'private') {
      await wipeSession(privateSes);
      await wipeSession(tvPrivateSes);
      return true;
    }
    if (what === 'all') {
      await wipeSession(ses);
      await wipeSession(tvSes); // YouTube's sign-in too
    } else if (what === 'history') {
      for (const s of [ses, tvSes]) {
        await s.clearData({ dataTypes: ['cache', 'serviceWorkers', 'backgroundFetch', 'downloads'] });
        await s.clearCache();
        await s.clearHostResolverCache();
      }
    } else throw new Error('Unknown data to clear');
    await wipeSession(privateSes);
    await wipeSession(tvPrivateSes);
    await session.defaultSession.clearCache(); // the app's own cached images (channel logos)
    return true;
  });
  // The app's theme: Windows title bar, scrollbars and web pages' light/dark preference follow it.
  handle('app:theme', (theme) => {
    nativeTheme.themeSource = ['dark', 'light', 'system'].includes(theme) ? theme : 'dark';
    getWin()?.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#000000' : '#ffffff');
    return true;
  });
  handle('twitch:signin', async () => {
    const token = await twitchSignIn(getWin());
    if (!token) return { ok: false };
    try {
      return { ok: true, auth: await twitch.signIn(token) };
    } catch (err) {
      await session.fromPartition(LOGIN_PARTITION).clearStorageData().catch(() => {});
      return { ok: false, error: err.message };
    }
  });
  handle('twitch:signout', async () => {
    await twitch.signOut();
    await session.fromPartition(LOGIN_PARTITION).clearStorageData().catch(() => {});
    return true;
  });
  return ses;
}
