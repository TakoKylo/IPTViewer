// YouTube: YouTube's own TV app (youtube.com/tv), the one smart TVs and streaming boxes run, made for a remote:
//   arrows move, OK picks, Back (Esc or Backspace) goes back; Back on YouTube's home screen offers to leave.
//   The menu / home key (or F10) opens the side menu. Sign in with a code on your phone (yt.be/activate),
//   or watch signed out.
// It runs in its own browser session ("persist:youtube"; "youtube-private" in private mode, deleted when
// private mode ends), locked down like the Web section's, and stays open while you use the rest of the app.
import { h, $ } from '../util.js';

const TV_URL = 'https://www.youtube.com/tv';
const PARTITION = 'persist:youtube';
const PRIVATE_PARTITION = 'youtube-private';
// Keys the page gets when they reach the app instead (it didn't have the keyboard yet).
const PASS = { ArrowUp: 'Up', ArrowDown: 'Down', ArrowRight: 'Right', Enter: 'Enter', Escape: 'Escape', Backspace: 'Backspace', ' ': 'Space' };

let shell = null;

function createShell(app) {
  const root = $('#yt');
  let wv = null;
  let ready = false;
  let visible = false;
  let partition = null;
  const status = h('div', { class: 'yt-status' });

  function say(text, retry) {
    status.replaceChildren(
      text ? h('div', { text }) : h('div', { class: 'spinner' }),
      retry ? h('button', { type: 'button', class: 'btn', text: 'Try again', onclick: () => load() }) : null);
    status.classList.remove('hidden');
  }

  /** The page, in the session that fits private mode (a new one when that changed). */
  function ensure() {
    const want = app.private ? PRIVATE_PARTITION : PARTITION;
    if (wv && partition === want) return;
    wv?.remove();
    ready = false;
    partition = want;
    say('');
    wv = document.createElement('webview');
    wv.setAttribute('partition', want);
    wv.setAttribute('src', TV_URL);
    wv.addEventListener('dom-ready', () => {
      ready = true;
      wv.setAudioMuted(!visible);
    });
    // A page arrived (even after a failed first try): it's showing.
    wv.addEventListener('did-navigate', (e) => {
      if (!(e.httpResponseCode >= 400)) status.classList.add('hidden');
    });
    wv.addEventListener('did-stop-loading', () => {
      if (!status.querySelector('button')) status.classList.add('hidden');
      if (visible && document.activeElement !== wv && !app.railOpen && !app.layers.length) wv.focus();
    });
    wv.addEventListener('did-fail-load', (e) => {
      if (e.isMainFrame && e.errorCode !== -3) say(`YouTube didn't load (${e.errorDescription || e.errorCode}). Check your internet connection.`, true);
    });
    // YouTube's own "Exit" (Back on its first screen): back to the side menu. The page closed itself, and
    // with that it is gone: a fresh one opens on YouTube's start screen.
    wv.addEventListener('close', () => {
      if (visible) leave();
      const old = wv;
      wv = null;
      ready = false;
      partition = null;
      old.remove();
      if (visible) ensure();
    });
    root.replaceChildren(wv, status);
  }

  function load() {
    status.querySelector('button') && say('');
    if (ready) wv.loadURL(TV_URL).catch(() => {});
    else wv?.setAttribute('src', TV_URL);
  }

  function leave() {
    if (wv && document.activeElement === wv) wv.blur();
    app.focusRail();
  }

  function pause() {
    if (!ready) return;
    wv.executeJavaScript("document.querySelectorAll('video, audio').forEach((m) => { try { m.pause(); } catch {} })").catch(() => {});
  }

  // Private mode on / off: private and normal watching never share a page.
  app.on('private', () => {
    if (!wv) return;
    pause();
    wv.remove();
    wv = null;
    ready = false;
    partition = null;
    if (visible) ensure();
  });
  // "Remove ads in YouTube" switched: the page starts again, so the change applies.
  app.on('youtube-adfree', () => {
    if (wv) load();
  });
  app.on('web-clear', () => {
    if (!wv || !visible) return;
    load();
  });

  return {
    show() {
      visible = true;
      root.classList.remove('hidden');
      ensure();
      if (ready) wv.setAudioMuted(false);
      if (!app.railOpen && !app.layers.length) setTimeout(() => visible && wv?.focus(), 0);
    },
    hide() {
      visible = false;
      pause();
      if (ready) wv.setAudioMuted(true);
      if (wv && document.activeElement === wv) wv.blur();
      root.classList.add('hidden');
    },
    focus() {
      if (visible) wv?.focus();
    },
    /** Keys that reached the app while YouTube is shown: the page gets them (and the keyboard). */
    onKey(e) {
      if (!wv) return false;
      if (e.key === 'ArrowLeft') {
        app.focusRail();
        return true;
      }
      const code = PASS[e.key];
      if (!code) return false;
      wv.focus();
      if (ready) {
        wv.sendInputEvent({ type: 'keyDown', keyCode: code });
        wv.sendInputEvent({ type: 'keyUp', keyCode: code });
      }
      return true;
    },
    /** Keys the desktop side sends from inside the page. */
    onNative(d) {
      if (d.key === 'menu') leave();
      else if (d.key === 'browser-backward' && ready) {
        wv.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
        wv.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
      }
    },
  };
}

export function youtubeView(app) {
  return {
    id: 'youtube',

    mount(el) {
      if (!app.native) {
        el.append(h('div', { class: 'center-msg' },
          h('h2', { text: 'YouTube is part of the desktop app' }),
          h('div', { class: 'muted', text: 'Open IPTViewer from its desktop shortcut to watch YouTube.' })));
        return;
      }
      shell ||= createShell(app);
      shell.show();
    },

    unmount() {
      shell?.hide();
    },

    focus() {
      shell?.focus();
    },

    onNative(d) {
      shell?.onNative(d);
    },

    onKey(e) {
      return shell ? shell.onKey(e) : false;
    },
  };
}
