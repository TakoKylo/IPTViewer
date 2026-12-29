// Web: a built-in browser with an ad blocker. Works with the mouse as usual,
// and with the keyboard / remote through an on-screen pointer:
//   arrows move the pointer (pages scroll at the top / bottom edge), OK clicks,
//   Back goes back a page, Esc goes up to the address bar, hold OK for options.
// The page stays open while you use the rest of the app.
// In private mode pages open in a separate in-memory session, deleted when private mode ends.
import { h, $, icon, isTV } from '../util.js';
import { prefs } from '../prefs.js';
import { openMenu } from '../menu.js';
import { api } from '../api.js';

const DEFAULT_BOOKMARKS = [
  { url: 'https://www.youtube.com/', title: 'YouTube' },
  { url: 'https://www.twitch.tv/', title: 'Twitch' },
  { url: 'https://www.google.com/', title: 'Google' },
];
const SEARCH = 'https://www.google.com/search?q=';
const PARTITION = 'persist:web';
const PRIVATE_PARTITION = 'web-private';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** What the user typed -> a URL (web address, or a search). */
export function toUrl(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  if (/^https?:\/\//i.test(t)) return t;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/\S*)?$/i.test(t)) return `http://${t}`;
  if (!/\s/.test(t) && /^[\w-]+(\.[\w-]+)+(:\d+)?([/?#]\S*)?$/.test(t)) return `https://${t}`;
  return SEARCH + encodeURIComponent(t);
}

let shell = null; // created once, kept for the whole session

function createShell(app) {
  const root = $('#web');
  const native = app.native;

  // ---------------------------------------------------------------- DOM
  const bbtn = (name, title, fn) => h('button', { class: 'wb-btn', title, html: icon(name), onclick: () => fn() });
  const backBtn = bbtn('left', 'Back (Backspace)', () => goBack());
  const fwdBtn = bbtn('right', 'Forward', () => goForward());
  const reloadBtn = bbtn('refresh', 'Reload (F5)', () => reload());
  const homeBtn = bbtn('home', 'Start page', () => showStart(true));
  const address = h('input', { type: 'text', class: 'web-input', spellcheck: 'false', placeholder: 'Search Google or type a web address' });
  const lock = h('span', { class: 'web-lock', html: icon('search') });
  const addressBox = h('label', { class: 'web-address' }, lock, address);
  const shieldCount = h('span', { class: 'shield-count' });
  const shieldBtn = h('button', { class: 'wb-btn shield', title: 'Ad blocker', onclick: () => adblockMenu() }, h('span', { html: icon('shield') }), shieldCount);
  const starBtn = bbtn('starOutline', 'Bookmark this page', () => toggleBookmark());
  const bar = [backBtn, fwdBtn, reloadBtn, homeBtn, address, shieldBtn, starBtn];
  const toolbar = h('div', { class: 'web-bar' }, backBtn, fwdBtn, reloadBtn, homeBtn, addressBox, shieldBtn, starBtn);

  const tiles = h('div', { class: 'web-tiles' });
  const startTitle = h('h1', { text: 'Web' });
  const startLead = h('p', { class: 'lead' });
  const start = h('div', { class: 'web-start' },
    h('div', { class: 'web-start-inner' },
      startTitle,
      startLead,
      tiles,
      h('p', { class: 'dim web-keys', text: isTV
        ? 'Arrows move the pointer and scroll at the edges, OK clicks, Back goes back a page, hold OK for options.'
        : 'With the keyboard or remote: arrows move the pointer, OK clicks, Back goes back, Esc goes to the address bar, hold OK for options.' })));
  const cursor = h('div', { class: 'web-cursor hidden' });
  const hint = h('div', { class: 'web-hint hidden' });
  const againBtn = h('button', { class: 'btn', html: `${icon('refresh')} Try again`, onclick: () => reload() });
  const errorBox = h('div', { class: 'web-error hidden' });
  const sink = h('div', { class: 'web-sink', tabindex: '-1' });
  const page = h('div', { class: 'web-body' }, start, errorBox, cursor, hint);
  root.replaceChildren(toolbar, page, sink);

  // ---------------------------------------------------------------- state
  let wv = null;
  let ready = false;
  let started = false; // a page has been opened
  let startShown = true;
  let zone = 'start';
  let barIndex = 4;
  let tileIndex = 0;
  let px = 0;
  let py = 0;
  let speed = 0;
  let lastMove = 0;
  let typingFromPointer = false;
  let clicking = false; // a pointer click is in progress (it focuses the page by itself)
  let pollTimer = null;
  let hintTimer = null;
  let pageTitle = '';
  let favicon = '';
  let visible = false;
  let blockedNow = 0;
  let adblockInfo = null;
  let failed = ''; // the address that could not be opened, while the page says so

  const bookmarks = () => prefs.ui('bookmarks', DEFAULT_BOOKMARKS);
  const currentUrl = () => failed || (ready && started ? wv.getURL() : '');

  function showHint(text, ms = 3500) {
    hint.textContent = text;
    hint.classList.remove('hidden');
    clearTimeout(hintTimer);
    if (ms) hintTimer = setTimeout(() => hint.classList.add('hidden'), ms);
  }

  // ---------------------------------------------------------------- focus zones
  function paint() {
    bar.forEach((b, i) => b.classList.toggle('focus', zone === 'bar' && i === barIndex && b !== address));
    addressBox.classList.toggle('focus', zone === 'bar' && barIndex === 4);
    [...tiles.children].forEach((t, i) => t.classList.toggle('focus', zone === 'start' && i === tileIndex));
    cursor.classList.toggle('hidden', zone !== 'page' || startShown || !!failed);
    errorBox.classList.toggle('hidden', startShown || !failed);
    againBtn.classList.toggle('focus', zone === 'page' && !!failed);
    root.classList.toggle('typing', zone === 'native');
    root.dataset.zone = zone;
  }

  function setZone(z) {
    zone = z;
    if (z !== 'native' && wv && document.activeElement === wv) {
      wv.blur();
      sink.focus({ preventScroll: true });
    }
    if (z === 'page') {
      const r = page.getBoundingClientRect();
      if (!px && !py) {
        px = r.width / 2;
        py = r.height / 3;
      }
      placeCursor();
    }
    if (z === 'start') tiles.children[tileIndex]?.scrollIntoView({ block: 'nearest' });
    paint();
  }

  function placeCursor() {
    cursor.style.transform = `translate(${Math.round(px)}px, ${Math.round(py)}px)`;
  }

  // ---------------------------------------------------------------- start page
  function renderTiles() {
    const list = bookmarks();
    tiles.replaceChildren(...list.map((b, i) => {
      const fav = h('span', { class: 'web-fav' }, h('i', { text: (b.title || hostOf(b.url) || '?').trim()[0]?.toUpperCase() || '?' }));
      if (b.icon && /^https:\/\//i.test(b.icon)) {
        const img = h('img', { src: b.icon, alt: '', referrerpolicy: 'no-referrer' });
        img.addEventListener('load', () => fav.classList.add('has-img'));
        img.addEventListener('error', () => img.remove());
        fav.prepend(img);
      }
      const t = h('div', { class: 'web-tile', title: b.url },
        fav,
        h('span', { class: 'web-tile-name ellipsis', text: b.title || hostOf(b.url) }),
        h('span', { class: 'web-tile-host ellipsis', text: hostOf(b.url).replace(/^www\./, '') }));
      t.addEventListener('click', () => {
        tileIndex = i;
        navigate(b.url);
      });
      t.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        tileIndex = i;
        tileMenu(i);
      });
      return t;
    }));
    tileIndex = clamp(tileIndex, 0, Math.max(0, list.length - 1));
    paint();
  }

  function showStart(on) {
    startShown = on;
    start.classList.toggle('hidden', !on);
    if (wv) wv.classList.toggle('behind', on);
    if (on) {
      pauseMedia();
      address.value = '';
      renderTiles();
      setZone('start');
    }
    syncButtons();
  }

  function tileMenu(i) {
    const b = bookmarks()[i];
    if (!b) return;
    openMenu(app, {
      title: b.title || hostOf(b.url),
      subtitle: b.url,
      side: true,
      items: [
        { label: 'Open', icon: 'play', action: () => navigate(b.url) },
        { label: 'Move left', icon: 'left', disabled: i === 0, action: () => moveBookmark(i, -1) },
        { label: 'Move right', icon: 'right', disabled: i === bookmarks().length - 1, action: () => moveBookmark(i, 1) },
        { label: 'Remove', icon: 'trash', danger: true, action: () => { prefs.setUi('bookmarks', bookmarks().filter((_, j) => j !== i)); renderTiles(); } },
      ],
    });
  }

  function moveBookmark(i, dir) {
    const list = [...bookmarks()];
    const [b] = list.splice(i, 1);
    list.splice(i + dir, 0, b);
    prefs.setUi('bookmarks', list);
    tileIndex = i + dir;
    renderTiles();
  }

  function tileColumns() {
    const kids = [...tiles.children];
    if (!kids.length) return 1;
    const top = kids[0].offsetTop;
    const n = kids.findIndex((k) => k.offsetTop !== top);
    return n < 0 ? kids.length : n;
  }

  // ---------------------------------------------------------------- the page (<webview>)
  /** Says that the page could not be opened, and why, with a button to try again. '' takes it away. */
  function showError(url, why) {
    failed = url;
    if (url) {
      errorBox.replaceChildren(
        h('span', { class: 'err-icon', html: icon('alert') }),
        h('h2', { text: 'This page could not be opened' }),
        h('p', { class: 'muted', text: `${hostOf(url) || url}: ${why}` }),
        h('div', { class: 'actions' }, againBtn));
      if (zone === 'native') setZone('page'); // the keyboard has nothing to do on the page any more
    }
    paint();
  }

  function ensureWebview(url) {
    if (wv) return;
    wv = document.createElement('webview');
    wv.setAttribute('partition', app.private ? PRIVATE_PARTITION : PARTITION);
    wv.setAttribute('allowpopups', '');
    wv.setAttribute('src', url);
    wv.addEventListener('dom-ready', () => {
      ready = true;
      syncButtons();
    });
    wv.addEventListener('did-start-loading', () => {
      reloadBtn.classList.add('spin');
    });
    wv.addEventListener('did-stop-loading', () => {
      reloadBtn.classList.remove('spin');
      syncButtons();
    });
    wv.addEventListener('did-navigate', (e) => {
      showError('');
      favicon = '';
      if (document.activeElement !== address) address.value = e.url;
      syncButtons();
    });
    wv.addEventListener('did-navigate-in-page', (e) => {
      if (e.isMainFrame && document.activeElement !== address) address.value = e.url;
      syncButtons();
    });
    wv.addEventListener('page-title-updated', (e) => {
      pageTitle = e.title;
    });
    wv.addEventListener('page-favicon-updated', (e) => {
      favicon = (e.favicons || []).find((f) => /^https:\/\//i.test(f)) || '';
    });
    wv.addEventListener('did-fail-load', (e) => {
      if (!e.isMainFrame || e.errorCode === -3) return; // -3: cancelled (e.g. a new navigation)
      showError(e.validatedURL || address.value, e.errorDescription || `error ${e.errorCode}`);
    });
    // A video started on the page: TV playback was already stopped when you opened Web.
    wv.addEventListener('enter-html-full-screen', () => document.body.classList.add('web-fs'));
    wv.addEventListener('leave-html-full-screen', () => document.body.classList.remove('web-fs'));
    wv.addEventListener('focus', () => {
      if (!clicking && zone !== 'native') {
        typingFromPointer = false;
        zone = 'native';
        paint();
      }
    });
    page.prepend(wv);
  }

  /** Close the open page and its back/forward history, back to the start page. */
  function closePage() {
    if (!wv) return;
    const old = wv;
    wv = null;
    ready = false;
    started = false;
    pageTitle = '';
    favicon = '';
    blockedNow = 0;
    document.body.classList.remove('web-fs');
    if (document.activeElement === old) sink.focus({ preventScroll: true });
    old.remove();
    hint.classList.add('hidden');
    showError('');
    showStart(true);
  }

  function syncPrivate() {
    root.classList.toggle('private', app.private);
    lock.innerHTML = icon(app.private ? 'incognito' : 'search');
    address.placeholder = app.private ? 'Private: search Google or type a web address' : 'Search Google or type a web address';
    startTitle.textContent = app.private ? 'Private browsing' : 'Web';
    startLead.textContent = app.private
      ? 'Pages you visit, cookies and logins are deleted when private mode ends. Ads and trackers are blocked.'
      : 'Ads and trackers are blocked. Pick a site, or press ↑ to type an address.';
  }

  // Switching private mode closes the open page: private and normal browsing never share a page.
  app.on('private', () => {
    closePage();
    syncPrivate();
    native?.call('web:clear', 'private').catch(() => {});
  });
  app.on('web-clear', () => closePage());

  function syncButtons() {
    const can = ready && started && !startShown;
    backBtn.disabled = !(can && wv.canGoBack());
    fwdBtn.disabled = !(can && wv.canGoForward());
    reloadBtn.disabled = !can;
    const url = currentUrl();
    const marked = !startShown && !!url && bookmarks().some((b) => b.url === url);
    starBtn.innerHTML = icon(marked ? 'star' : 'starOutline');
    starBtn.classList.toggle('on', marked);
    starBtn.disabled = startShown || !url;
    syncShield();
  }

  function syncShield() {
    const w = app.state?.settings?.web || {};
    const host = hostOf(currentUrl());
    const off = w.adblock === false || (host && (w.allow || []).some((a) => host === a || host.endsWith(`.${a}`)));
    shieldBtn.classList.toggle('off', !!off);
    shieldCount.textContent = !off && blockedNow && !startShown ? String(blockedNow) : '';
    shieldBtn.title = w.adblock === false ? 'Ad blocker is off' : off ? 'Ad blocker is off for this site' : `Ad blocker: ${blockedNow} blocked on this page`;
  }

  function navigate(input) {
    const url = toUrl(input);
    if (!url) return;
    started = true;
    showStart(false);
    showError('');
    address.value = url;
    if (!wv) ensureWebview(url);
    else wv.loadURL(url).catch(() => {});
    if (ready) wv.setAudioMuted(false);
    setZone('page');
    if (!prefs.ui('webPointerHint')) {
      prefs.setUi('webPointerHint', true);
      showHint(isTV ? 'Arrows move the pointer, OK clicks, hold OK for the address bar and more' : 'Keyboard / remote: arrows move the pointer, OK clicks, Esc for the address bar', 6000);
    }
  }

  function goBack() {
    if (startShown && started) {
      showStart(false);
      setZone('page');
      return;
    }
    if (ready && wv.canGoBack()) wv.goBack();
  }

  function goForward() {
    if (ready && wv.canGoForward()) wv.goForward();
  }

  function reload() {
    const url = failed;
    showError('');
    if (ready) wv.reload();
    else if (url) wv.loadURL(url).catch(() => {}); // the first page there was
  }

  function pauseMedia() {
    if (!ready) return;
    wv.executeJavaScript("document.querySelectorAll('video, audio').forEach((m) => { try { m.pause(); } catch {} })").catch(() => {});
  }

  function toggleBookmark() {
    const url = currentUrl();
    if (!url) return;
    const list = bookmarks();
    if (list.some((b) => b.url === url)) {
      prefs.setUi('bookmarks', list.filter((b) => b.url !== url));
      app.toast('Bookmark removed');
    } else {
      prefs.setUi('bookmarks', [...list, { url, title: (pageTitle || hostOf(url)).slice(0, 80), icon: favicon }]);
      app.toast('Added to the start page');
    }
    syncButtons();
  }

  // ---------------------------------------------------------------- ad blocker
  async function saveWeb(patch) {
    const w = { ...(app.state.settings.web || {}), ...patch };
    const r = await api.saveSettings({ web: w });
    app.state.settings = r.settings;
    syncShield();
  }

  function adblockMenu() {
    const w = app.state.settings.web || {};
    const host = hostOf(currentUrl());
    const allowed = host && (w.allow || []).some((a) => host === a || host.endsWith(`.${a}`));
    const items = [];
    if (w.adblock === false) {
      items.push({ label: 'Turn the ad blocker on', icon: 'shield', action: async () => { await saveWeb({ adblock: true }); reload(); } });
    } else if (host && !startShown) {
      items.push({
        label: allowed ? `Block ads on ${host.replace(/^www\./, '')}` : `Allow ads on ${host.replace(/^www\./, '')}`,
        sub: allowed ? 'The ad blocker is off for this site' : 'If this site does not work properly with the ad blocker',
        icon: allowed ? 'shield' : 'shieldOff',
        action: async () => {
          const base = host.replace(/^www\./, '');
          const allow = allowed ? (w.allow || []).filter((a) => !(host === a || host.endsWith(`.${a}`))) : [...(w.allow || []), base];
          await saveWeb({ allow });
          app.toast(allowed ? 'Ad blocker on for this site' : 'Ad blocker off for this site');
          reload();
        },
      });
    }
    items.push({ label: 'Ad blocker settings', icon: 'settings', action: () => app.showView('settings', { section: 'web' }) });
    const info = adblockInfo;
    openMenu(app, {
      title: 'Ad blocker',
      subtitle: w.adblock === false ? 'Off' : allowed ? 'Off for this site' : info?.ready ? `${blockedNow} ads and trackers blocked on this page` : info?.error ? `Filter lists could not be loaded: ${info.error}` : 'Loading filter lists…',
      side: true,
      items,
    });
  }

  async function poll() {
    if (!visible || !native) return;
    try {
      const id = ready ? wv.getWebContentsId() : 0;
      const r = await native.call('web:stats', id);
      blockedNow = r.blocked;
      adblockInfo = r.adblock;
      syncShield();
    } catch {
      /* window closing */
    }
  }

  // ---------------------------------------------------------------- pointer (keyboard / remote)
  /** Scroll like a mouse wheel at the pointer (big jumps are sent as several wheel steps). */
  function wheel(dy) {
    if (!ready || !dy) return;
    const steps = Math.ceil(Math.abs(dy) / 150);
    for (let i = 0; i < steps; i++) {
      wv.sendInputEvent({ type: 'mouseWheel', x: Math.round(px), y: Math.round(py), deltaX: 0, deltaY: -dy / steps, canScroll: true });
    }
  }

  function movePointer(dx, dy, repeat) {
    const now = performance.now();
    speed = repeat || now - lastMove < 160 ? Math.min(speed + 5, 48) : 16;
    lastMove = now;
    const r = page.getBoundingClientRect();
    const nx = px + dx * speed;
    const ny = py + dy * speed;
    // Pushing past the top or bottom edge scrolls the page instead.
    if (dy && (ny < 6 || ny > r.height - 6)) wheel(dy * Math.max(80, speed * 6));
    px = clamp(nx, 2, r.width - 3);
    py = clamp(ny, 2, r.height - 3);
    placeCursor();
    if (ready) wv.sendInputEvent({ type: 'mouseMove', x: Math.round(px), y: Math.round(py) });
  }

  const KEY_CODES = { ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', ' ': 'Space', ChannelUp: 'PageUp', ChannelDown: 'PageDown' };

  /** The page should have the keyboard but a key reached the app: hand it on to the page. */
  function forwardKey(e) {
    if (!ready || e.key === 'Unidentified' || /^(Shift|Control|Alt|Meta|AltGraph|CapsLock)$/.test(e.key)) return;
    const modifiers = [e.shiftKey && 'shift', e.ctrlKey && 'control', e.altKey && 'alt', e.metaKey && 'meta'].filter(Boolean);
    const keyCode = KEY_CODES[e.key] || e.key;
    if (document.activeElement !== wv) wv.focus();
    wv.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) wv.sendInputEvent({ type: 'char', keyCode: e.key, modifiers });
    wv.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  }

  async function click() {
    if (!ready || clicking) return;
    const x = Math.round(px);
    const y = Math.round(py);
    clicking = true;
    cursor.classList.add('press');
    setTimeout(() => cursor.classList.remove('press'), 160);
    wv.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    wv.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    // The click gives the page the keyboard. Keep it there only for a text box (until Esc);
    // otherwise take it back so the arrows keep moving the pointer.
    setTimeout(async () => {
      let editable = false;
      try {
        editable = wv.isTyping ? await wv.isTyping() : await wv.executeJavaScript('(() => { const a = document.activeElement; return !!a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)); })()');
      } catch {
        editable = false;
      }
      clicking = false;
      if (!visible || zone !== 'page' || app.railOpen || app.layers.length) return; // something else has the keys by now
      if (editable) {
        typingFromPointer = true;
        zone = 'native';
        paint();
        if (document.activeElement !== wv) wv.focus();
        if (!isTV) showHint('Typing on the page. Press Esc when you are done.', 0);
      } else if (document.activeElement === wv) {
        wv.blur();
        sink.focus({ preventScroll: true });
      }
    }, 150);
  }

  function pageMenu() {
    const url = currentUrl();
    const marked = bookmarks().some((b) => b.url === url);
    const zoom = ready ? wv.getZoomFactor() : 1;
    openMenu(app, {
      title: pageTitle || hostOf(url) || 'Web',
      subtitle: url,
      side: true,
      items: [
        ...(isTV ? [{ label: 'Type an address', icon: 'search', action: () => address.focus() }] : []),
        { label: 'Back', icon: 'left', disabled: !(ready && wv.canGoBack()), action: () => goBack() },
        { label: 'Forward', icon: 'right', disabled: !(ready && wv.canGoForward()), action: () => goForward() },
        { label: 'Reload', icon: 'refresh', action: () => reload() },
        { label: 'Start page', icon: 'home', action: () => showStart(true) },
        { label: marked ? 'Remove bookmark' : 'Bookmark this page', icon: marked ? 'star' : 'starOutline', disabled: !url, action: () => toggleBookmark() },
        { label: 'Bigger text', sub: `Zoom ${Math.round(zoom * 100)}%`, icon: 'plus', keepOpen: false, action: () => wv.setZoomFactor(clamp(zoom + 0.25, 0.5, 3)) },
        { label: 'Smaller text', icon: 'minus', action: () => wv.setZoomFactor(clamp(zoom - 0.25, 0.5, 3)) },
        { label: 'Ad blocker…', icon: 'shield', action: () => adblockMenu() },
        ...(isTV ? [] : [{ label: 'Open in your browser', icon: 'external', disabled: !/^https?:/i.test(url), action: () => window.open(url) }]),
      ],
    });
  }

  // ---------------------------------------------------------------- keys
  address.addEventListener('focus', () => {
    zone = 'bar';
    barIndex = 4;
    paint();
    address.select();
  });
  address.addEventListener('blur', () => {
    if (!startShown && started && address.value !== currentUrl()) address.value = currentUrl();
    paint();
  });
  sink.addEventListener('keydown', () => {}); // focus target so keys reach the app, not the page

  /** Along the bar to the next button that can be pressed. False: there is none. */
  function alongBar(step) {
    let i = barIndex + step;
    while (bar[i]?.disabled) i += step;
    if (!bar[i]) return false;
    barIndex = i;
    paint();
    return true;
  }

  function onKey(e) {
    const k = e.key;
    if (document.activeElement === address) {
      if (k === 'ArrowLeft' || k === 'ArrowRight') { // the text cursor can't go further
        const moved = alongBar(k === 'ArrowLeft' ? -1 : 1);
        if (moved) {
          address.blur();
          sink.focus({ preventScroll: true });
        }
        return moved || k === 'ArrowRight';
      }
      if (k === 'Enter') {
        const v = address.value;
        address.blur();
        navigate(v);
        return true;
      }
      if (k === 'Escape') {
        address.value = startShown ? '' : currentUrl();
        address.blur();
        sink.focus({ preventScroll: true });
        setZone('bar');
        return true;
      }
      if (k === 'ArrowDown') {
        address.blur();
        sink.focus({ preventScroll: true });
        setZone(startShown ? 'start' : 'page');
        return true;
      }
      return false;
    }
    if (zone === 'native') {
      if (k === 'Escape' || k === 'GoBack') onNative({ key: 'Escape' });
      else forwardKey(e);
      return true;
    }
    const typeToAddress = k.length === 1 && /[\p{L}\p{N}]/u.test(k) && zone !== 'page';
    if (typeToAddress) {
      address.focus();
      address.value = k;
      return true;
    }

    if (zone === 'bar') {
      switch (k) {
        case 'ArrowLeft':
          return alongBar(-1); // nothing to the left: the side menu
        case 'ArrowRight': alongBar(1); return true;
        case 'ArrowDown': setZone(startShown ? 'start' : 'page'); return true;
        case 'ArrowUp': return true;
        case 'Enter':
          if (bar[barIndex] === address) address.focus();
          else if (!bar[barIndex].disabled) bar[barIndex].click();
          return true;
        case 'Backspace':
          if (!startShown && ready && wv.canGoBack()) {
            goBack();
            return true;
          }
          return false;
        default: return false; // Esc → main menu
      }
    }

    if (zone === 'start') {
      const n = tiles.childElementCount;
      const cols = tileColumns();
      switch (k) {
        case 'ArrowLeft':
          if (tileIndex % cols === 0) return false;
          tileIndex--;
          break;
        case 'ArrowRight': tileIndex = Math.min(n - 1, tileIndex + 1); break;
        case 'ArrowUp':
          if (tileIndex < cols) {
            barIndex = 4;
            setZone('bar');
            return true;
          }
          tileIndex -= cols;
          break;
        case 'ArrowDown': if (tileIndex + cols < n) tileIndex += cols; break;
        case 'Enter': if (bookmarks()[tileIndex]) navigate(bookmarks()[tileIndex].url); return true;
        case 'EnterLong': tileMenu(tileIndex); return true;
        case 'Escape': case 'Backspace':
          if (started) {
            showStart(false);
            setZone('page');
            return true;
          }
          return false;
        default: return false;
      }
      setZone('start');
      return true;
    }

    // zone 'page', which could not be opened: there is only the button to try again
    if (failed) {
      if (k === 'ArrowLeft') return false; // the side menu
      if (k === 'ArrowUp') setZone('bar');
      if (k === 'Enter') reload();
      if (['ArrowUp', 'ArrowDown', 'ArrowRight', 'Enter'].includes(k)) return true;
    }

    // zone 'page': the on-screen pointer
    if (['Escape', 'Backspace', 'GoBack'].includes(k) && document.body.classList.contains('web-fs')) {
      leaveFullscreen();
      return true;
    }
    switch (k) {
      case 'ArrowLeft':
        if (px <= 2 && !e.repeat) return false; // at the left edge, once more: the side menu
        movePointer(-1, 0, e.repeat);
        return true;
      case 'ArrowRight': movePointer(1, 0, e.repeat); return true;
      case 'ArrowUp': movePointer(0, -1, e.repeat); return true;
      case 'ArrowDown': movePointer(0, 1, e.repeat); return true;
      case 'PageUp': case 'ChannelUp': wheel(-page.clientHeight * 0.8); return true;
      case 'PageDown': case 'ChannelDown': case ' ': wheel(page.clientHeight * 0.8); return true;
      case 'Enter': click(); return true;
      case 'EnterLong': pageMenu(); return true;
      case 'Backspace': case 'GoBack':
        if (ready && wv.canGoBack()) goBack();
        else setZone('bar');
        return true;
      case 'Escape': setZone('bar'); return true;
      default: return false;
    }
  }

  /** A video on the page fills the screen: back to the page. */
  function leaveFullscreen() {
    if (!document.body.classList.contains('web-fs')) return;
    if (isTV) native.send('page:unfull');
    else wv?.executeJavaScript('document.exitFullscreen()').catch(() => {});
  }

  /** Keys pressed while the page itself had the keyboard (sent by the desktop side). */
  function onNative(d) {
    if (d.key === 'back') { // a remote's
      if (document.body.classList.contains('web-fs')) leaveFullscreen();
      else if (typingFromPointer || clicking) onNative({ key: 'Escape' });
      else goBack();
    } else if (d.key === 'Escape') {
      hint.classList.add('hidden');
      setZone(typingFromPointer ? 'page' : 'bar');
      typingFromPointer = false;
    } else if (d.key === 'address') {
      address.focus();
    } else if (d.key === 'browser-backward') goBack();
    else if (d.key === 'browser-forward') goForward();
  }

  renderTiles();
  syncPrivate();

  return {
    onKey,
    onNative,
    navigate,
    show(opts = {}) {
      visible = true;
      root.classList.remove('hidden');
      if (ready) wv.setAudioMuted(false);
      if (opts.url) navigate(opts.url);
      else if (startShown) setZone('start');
      else setZone('page');
      syncButtons();
      clearInterval(pollTimer);
      pollTimer = setInterval(poll, 1500);
      poll();
    },
    hide() {
      visible = false;
      clearInterval(pollTimer);
      pauseMedia();
      if (ready) wv.setAudioMuted(true);
      if (wv && document.activeElement === wv) wv.blur();
      document.body.classList.remove('web-fs');
      root.classList.add('hidden');
    },
    focus() {
      if (zone === 'native') setZone(startShown ? 'start' : 'page');
      else paint();
    },
    leaveFullscreen,
  };
}

export function webView(app) {
  return {
    id: 'web',
    longPress: true,

    mount(el, opts = {}) {
      if (!app.native) {
        el.append(h('div', { class: 'center-msg' },
          h('h2', { text: 'Web is part of the desktop app' }),
          h('div', { class: 'muted', text: 'Open IPTViewer from its desktop shortcut to browse the web with the built-in ad blocker.' })));
        return;
      }
      shell ||= createShell(app);
      shell.show(opts);
    },

    unmount() {
      shell?.hide();
    },

    focus() {
      shell?.focus();
    },

    navigate(url) {
      shell?.navigate(url);
    },

    onNative(d) {
      shell?.onNative(d);
    },

    leaveFullscreen() {
      shell?.leaveFullscreen();
    },

    onKey(e) {
      return shell ? shell.onKey(e) : false;
    },
  };
}
