// IPTViewer desktop app: starts the internal stream server and opens the app window.
import { app, BrowserWindow, ipcMain, nativeTheme, shell, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

app.setName('IPTViewer');
// IPTVIEWER_DATA (for testing) moves everything, browser storage and window position included, to that folder.
app.setPath('userData', process.env.IPTVIEWER_DATA || path.join(app.getPath('appData'), 'IPTViewer'));
// Keep Chromium's own cache/storage out of the app's data folder (avoids Cache vs cache clashes).
app.setPath('sessionData', path.join(app.getPath('userData'), 'browser'));
process.env.IPTVIEWER_DATA ||= app.getPath('userData');

// Live TV should start playing without a click, and use the GPU for H.265 where available.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport');

const boundsFile = path.join(app.getPath('userData'), 'window.json');
const logFile = path.join(app.getPath('userData'), 'logs', 'main.log');
let win = null;
let server = null;
let updater = null; // lib/updater.js, loaded with the server
let pendingUpdate = null; // { file, args, env } to run as the app quits ("Restart to update")
// The portable exe sets PORTABLE_EXECUTABLE_FILE. IPTVIEWER_UPDATED_FROM: the older portable exe this one replaces.
const portableExe = process.env.PORTABLE_EXECUTABLE_FILE || null;
const updatedFrom = process.env.IPTVIEWER_UPDATED_FROM || null;
delete process.env.IPTVIEWER_UPDATED_FROM;

// A dropped provider connection must never take the whole app down with an
// error dialog: log it to %APPDATA%\IPTViewer\logs\main.log and carry on.
function logError(kind, err) {
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1024 * 1024) fs.renameSync(logFile, `${logFile}.old`);
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${kind}: ${err?.stack || err}\n`);
  } catch {
    /* logging must never throw */
  }
  console.error(kind, err);
}
process.on('uncaughtException', (err) => logError('uncaughtException', err));
process.on('unhandledRejection', (err) => logError('unhandledRejection', err));

function loadBounds() {
  try {
    return JSON.parse(fs.readFileSync(boundsFile, 'utf8'));
  } catch {
    return null;
  }
}

/** The theme chosen in Settings, read early so the window opens in the right colour. */
function startTheme() {
  try {
    const t = JSON.parse(fs.readFileSync(path.join(process.env.IPTVIEWER_DATA, 'prefs.json'), 'utf8'))?.ui?.theme;
    return ['dark', 'light', 'system'].includes(t) ? t : 'dark';
  } catch {
    return 'dark';
  }
}

// The window has no Windows title bar: the app draws its own top strip with the
// minimize / maximize / close buttons, and calls these.
const fromAppWindow = (event) => !!win && !win.isDestroyed() && event.sender === win.webContents;
const windowState = () => ({ maximized: win.isMaximized(), fullscreen: win.isFullScreen() });
ipcMain.handle('window:minimize', (event) => {
  if (fromAppWindow(event)) win.minimize();
});
ipcMain.handle('window:maximize', (event) => {
  if (!fromAppWindow(event)) return;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
});
ipcMain.handle('window:close', (event) => {
  if (fromAppWindow(event)) win.close();
});
ipcMain.handle('window:state', (event) => (fromAppWindow(event) ? windowState() : null));

// "Restart to update": close, run the downloaded update, which starts the app again.
ipcMain.handle('update:install', (event) => {
  if (!fromAppWindow(event) || !updater) return false;
  const plan = updater.plan({ restart: true });
  if (!plan) return false;
  pendingUpdate = plan;
  setTimeout(() => app.quit(), 150); // let the answer reach the page first
  return true;
});

function runUpdate(plan) {
  try {
    // IPTVIEWER_UPDATE_DRYRUN (tests): write down what would run instead of running it.
    if (process.env.IPTVIEWER_UPDATE_DRYRUN) {
      fs.writeFileSync(process.env.IPTVIEWER_UPDATE_DRYRUN, JSON.stringify(plan));
      return;
    }
    spawn(plan.file, plan.args, { detached: true, stdio: 'ignore', env: { ...process.env, ...plan.env } }).unref();
  } catch (err) {
    logError('update', err);
  }
}

function saveBounds() {
  if (!win) return;
  try {
    const b = win.getNormalBounds();
    fs.writeFileSync(boundsFile, JSON.stringify({ ...b, maximized: win.isMaximized(), fullscreen: win.isFullScreen() }));
  } catch {
    /* not critical */
  }
}

async function createWindow() {
  server = await import('./server.js');
  const { url } = await server.start({ preferredPort: 8732 });
  updater = await import('./lib/updater.js');
  updater.init({ version: app.getVersion(), mode: !app.isPackaged ? 'source' : portableExe ? 'portable' : 'installed', exe: portableExe });
  if (updatedFrom) updater.removeOld(updatedFrom).catch((err) => logError('update', err));
  const saved = loadBounds();
  nativeTheme.themeSource = startTheme();
  // Built-in web browser + ad blocker + Twitch sign-in (loaded after the server so they share its settings).
  const web = await import('./web-main.js');
  web.setupWeb({ window: () => win, port: Number(new URL(url).port), logError });

  win = new BrowserWindow({
    width: saved?.width || 1440,
    height: saved?.height || 860,
    x: saved?.x,
    y: saved?.y,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: 'IPTViewer',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#000000' : '#ffffff',
    frame: false, // the app's own top strip replaces the Windows title bar
    icon: path.join(here, 'public', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      webviewTag: true, // the Web section; every <webview> is locked down in web-main.js
    },
  });
  web.attachToWindow(win);
  // Tell the page when the window is maximized or full screen (it swaps the maximize icon and hides the strip).
  const sendState = () => setTimeout(() => {
    if (win && !win.isDestroyed()) win.webContents.send('window:state', windowState());
  }, 50);
  for (const ev of ['maximize', 'unmaximize', 'restore', 'enter-full-screen', 'leave-full-screen', 'enter-html-full-screen', 'leave-html-full-screen']) win.on(ev, sendState);
  win.removeMenu();
  if (saved?.maximized) win.maximize();
  if (saved?.fullscreen) win.setFullScreen(true);
  win.once('ready-to-show', () => win.show());

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = input.key.toLowerCase();
    if (input.key === 'F11') {
      win.setFullScreen(!win.isFullScreen());
      event.preventDefault();
    } else if (input.control && input.shift && key === 'i') {
      win.webContents.toggleDevTools();
      event.preventDefault();
    } else if ((input.control && key === 'r') || input.key === 'F5') {
      win.webContents.reload();
      event.preventDefault();
    }
  });

  // Never navigate the app window away; open real web links in the browser.
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//i.test(target)) shell.openExternal(target);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, target) => {
    if (!target.startsWith(url)) event.preventDefault();
  });

  // If the page itself crashes (e.g. a GPU/decoder fault), log it and reload instead of leaving a blank window.
  let lastCrash = 0;
  win.webContents.on('render-process-gone', (_e, details) => {
    logError('render-process-gone', `${details.reason} (exit ${details.exitCode})`);
    if (details.reason === 'clean-exit' || !win) return;
    const now = Date.now();
    if (now - lastCrash < 10_000) return; // crashing in a loop: don't hammer it
    lastCrash = now;
    setTimeout(() => win?.loadURL(url).catch((err) => logError('reload', err)), 500);
  });

  win.on('close', saveBounds);
  win.on('closed', () => {
    win = null;
  });
  await win.loadURL(url);
}

/** One copy at a time. Just after an update the old copy may still be closing: wait for it a little. */
async function singleInstance() {
  if (app.requestSingleInstanceLock()) return true;
  for (let i = 0; updatedFrom && i < 30; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (app.requestSingleInstanceLock()) return true;
  }
  return false;
}

singleInstance().then((first) => {
  if (!first) {
    app.quit();
    return;
  }
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
      // The microphone, only for Watch together's voice chat in the app's own window (never a camera).
      if (permission === 'media') {
        const types = details?.mediaTypes || [];
        return callback(!!win && wc === win.webContents && types.length > 0 && types.every((t) => t === 'audio'));
      }
      callback(['fullscreen', 'clipboard-sanitized-write'].includes(permission));
    });
    return createWindow();
  }).catch((err) => {
    console.error(err);
    app.quit();
  });

  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => server?.shutdown());
  // An update that is ready runs as the app closes: right away after "Restart to update", or, for an
  // installed copy with automatic updates on, whenever the app is closed.
  app.on('quit', () => {
    const plan = pendingUpdate || updater?.planOnQuit();
    if (plan) runUpdate(plan);
  });
});
