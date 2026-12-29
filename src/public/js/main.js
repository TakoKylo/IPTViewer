// App shell: menu rail, views, layers (overlays), key handling and the video stage.
import { api } from './api.js';
import { h, $, icon, isTextInput, fmtTime, logoBox, setLogo, isTV } from './util.js';
import { Player } from './player.js';
import { prefs, loadPrefs, flush } from './prefs.js';
import * as epg from './epgcache.js';
import { createTV } from './tv.js';
import { createActions } from './actions.js';
import { createTwitch } from './twitch.js';
import { createChat } from './chat.js';
import { liveView } from './views/live.js';
import { guideView } from './views/guide.js';
import { webView } from './views/web.js';
import { youtubeView } from './views/youtube.js';
import { settingsView } from './views/settings.js';
import { togetherView } from './views/together.js';
import { createTogether } from './together.js';
import { createStats } from './stats.js';
import { createUpdates } from './updates.js';

const body = document.body;
const video = $('#video');

const MENU = [
  { id: 'live', label: 'Live TV', icon: 'tv' },
  { id: 'guide', label: 'TV Guide', icon: 'guide' },
  { id: 'youtube', label: 'YouTube', icon: 'youtube' },
  { id: 'web', label: 'Web', icon: 'globe' },
  { id: 'together', label: 'Watch together', icon: 'users' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
];
const VIEWS = {
  live: liveView,
  guide: guideView,
  web: webView,
  youtube: youtubeView,
  together: togetherView,
  settings: settingsView,
};
const TWITCH_GROUP = { id: '__twitch', name: 'Livestreams' }; // Twitch channels
// Stands in for a playlist when there is none: Live TV then has just the Livestreams.
const LIVESTREAMS_ONLY = Object.freeze({ id: 'livestreams', type: 'livestreams', name: 'Livestreams' });
const BRAND_SVG = '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="9" width="40" height="27" rx="6"/><path d="M17 42h14"/><path d="M21 17.5v10l8.5-5z" fill="currentColor"/></svg>';
const THEMES = ['dark', 'light', 'system'];
const lightQuery = window.matchMedia('(prefers-color-scheme: light)');

const listeners = new Map();

/**
 * An extra playlist's channels, ready to go next to the active playlist's: ids become
 * "x:<playlist>:<id>" (the server knows them by that). Groups go by their first name
 * ("Animation;Kids" is "Animation"); a playlist with only one group gets one named after it.
 */
function extraChannels(s, d) {
  const pre = `x:${s.id}:`;
  const nameOf = new Map(d.categories.map((c) => [c.id, String(c.name).split(';')[0].trim() || c.name]));
  const names = [...new Set(d.items.map((it) => nameOf.get(it.cat) || 'Uncategorized'))];
  const catId = (name) => `${pre}g:${name}`;
  return {
    categories: names.map((n) => ({ id: catId(n), name: names.length > 1 ? `${s.name} · ${n}` : s.name })),
    items: d.items.map((it) => ({ ...it, id: pre + it.id, cat: catId(nameOf.get(it.cat) || 'Uncategorized'), xsrc: s.id })),
  };
}

/** The active playlist's channels followed by the extra playlists', numbered on from its last channel. */
function withExtras(main, xs) {
  if (!xs.length) return main;
  let num = main.items.reduce((m, it) => Math.max(m, Number(it.num) || 0), 0);
  const items = [...main.items];
  const categories = [...main.categories];
  for (const x of xs) {
    categories.push(...x.categories);
    for (const it of x.items) {
      it.num = ++num;
      items.push(it);
    }
  }
  return { ...main, items, categories };
}

export const app = {
  state: null,
  source: null,
  /** Other playlists whose channels show in Live TV too, in groups of their own (Settings → Playlists). */
  extras: [],
  data: {},
  pending: {},
  view: null,
  viewId: null,
  layers: [],
  liveGroup: null,
  railOpen: false,
  railCursor: 0,
  /** The side menu was opened with Back, so on a TV Back again leaves the app. */
  railByBack: false,
  player: new Player(video),
  tv: null,
  actions: null,
  twitch: null,
  chat: null,
  /** Desktop bridge (web browser, Twitch sign-in); missing when the UI runs in a normal browser. */
  native: window.native || null,
  /** Private mode: nothing watched or browsed is saved. Lasts until switched off or the app closes. */
  private: false,
  /** Theme choice: 'dark' (jet black), 'light' (white) or 'system' (follows Windows). */
  theme: 'dark',
  /** An IPTV playlist is set up (without one, Live TV has just the Livestreams). */
  get hasPlaylist() {
    return !!app.source && app.source.type !== LIVESTREAMS_ONLY.type;
  },

  on(name, fn) {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(fn);
    return () => listeners.get(name)?.delete(fn);
  },
  emit(name, arg) {
    for (const fn of listeners.get(name) || []) {
      try {
        fn(arg);
      } catch (err) {
        console.error(err);
      }
    }
  },

  async reloadState() {
    app.state = await api.state();
    app.syncPlayer();
    const id = app.state.settings.activeSource;
    const next = app.state.sources.find((s) => s.id === id) || app.state.sources[0] || LIVESTREAMS_ONLY;
    const changed = next?.id !== app.source?.id;
    app.source = next;
    const extras = (app.state.settings.extraSources || [])
      .filter((x) => x !== next.id)
      .map((x) => app.state.sources.find((s) => s.id === x))
      .filter(Boolean);
    const extrasChanged = extras.map((s) => `${s.id}:${s.name}`).join() !== app.extras.map((s) => `${s.id}:${s.name}`).join();
    app.extras = extras;
    if (changed) {
      app.tv.reset();
      app.data = {};
      app.liveGroup = next ? prefs.last(next.id).group || null : null;
      epg.setSource(next?.id || null);
    } else if (extrasChanged) {
      app.data = {}; // Live TV and the guide load the channels again when they open
    }
    return changed;
  },

  /** The playlist a channel comes from (an extra playlist's, or the one in use). */
  sourceOf(it) {
    return (it?.xsrc && app.extras.find((s) => s.id === it.xsrc)) || app.source;
  },

  /** The channel can replay past programmes (Xtream Codes catch-up). */
  canCatchup(it) {
    return !!it?.arch && !it.tw && app.sourceOf(it)?.type === 'xtream';
  },

  /** What the player opens a channel with: the stream slot of the playlist in use, the type of the channel's own. */
  playSource(it) {
    return { id: app.source.id, type: app.sourceOf(it).type };
  },

  /** Compatibility mode (ffmpeg) is available unless it is missing or switched off. */
  syncPlayer() {
    app.player.compatAvailable = !!(app.state?.ffmpeg && app.state.settings.compat !== 'off');
  },

  /** Hidden / reordered groups changed: rebuild lists and tell the views. */
  groupsChanged() {
    if (app.data.live) app.data.live.lists = new Map();
    app.emit('groups');
  },

  /** Forget the loaded channel list (after a playlist refresh). */
  invalidate() {
    app.data = {};
    epg.reset();
  },

  async catalog(kind) {
    const src = app.source;
    if (!src) throw new Error('No playlist selected');
    if (app.data[kind]) return app.data[kind];
    const extras = src.type === LIVESTREAMS_ONLY.type ? [] : app.extras;
    const extrasKey = extras.map((s) => s.id).join();
    const key = `${src.id}:${kind}:${extrasKey}`;
    // An extra playlist that fails to load is left out; the rest still show.
    const loadExtra = (s) => api.channels(s.id).then((d) => extraChannels(s, d)).catch((err) => {
      app.toast(`"${s.name}" could not be loaded: ${err.message}`, { error: true });
      return null;
    });
    // No playlist: an empty one, so Live TV shows just the Livestreams.
    app.pending[key] ||= Promise.all([
      src.type === LIVESTREAMS_ONLY.type ? Promise.resolve({ items: [], categories: [] }) : api.channels(src.id),
      ...extras.map(loadExtra),
    ])
      .then(([main, ...xs]) => withExtras(main, xs.filter(Boolean)))
      .then((d) => {
        const counts = new Map();
        for (const it of d.items) counts.set(it.cat, (counts.get(it.cat) || 0) + 1);
        const obj = {
          ...d,
          byId: new Map(d.items.map((it) => [it.id, it])),
          catNames: new Map(d.categories.map((c) => [c.id, c.name])),
          counts,
          lists: new Map(),
        };
        if (app.source?.id === src.id && app.extras.map((s) => s.id).join() === extrasKey) app.data[kind] = obj;
        return obj;
      })
      // Give the Twitch list a moment so the last channel can be resumed if it was a Twitch one
      // (longer without a playlist: then the Livestreams are all there is).
      .then((obj) => Promise.race([app.twitch.ready, new Promise((r) => setTimeout(r, src.type === LIVESTREAMS_ONLY.type ? 20000 : 4000))]).then(() => obj))
      .finally(() => delete app.pending[key]);
    return app.pending[key];
  },

  /** A channel by id: the playlist's, or a Twitch channel ("tw:name"). */
  itemById(id) {
    return app.data.live?.byId.get(id) || app.twitch.byId.get(id) || null;
  },

  /** Number of channels in a group (the Twitch group included). */
  groupCount(id) {
    return id === TWITCH_GROUP.id ? app.twitch.items.length : app.data.live?.counts.get(id) || 0;
  },

  /** The playlist's groups plus "Livestreams" (first by default) when there are Twitch channels. */
  allCategories() {
    const d = app.data.live;
    if (!d) return [];
    return app.twitch.items.length ? [TWITCH_GROUP, ...d.categories] : d.categories;
  },

  /** Visible groups in the user's order (Settings → Manage groups). */
  visibleCategories() {
    const d = app.data.live;
    if (!d) return [];
    const src = app.source.id;
    const hidden = new Set(prefs.hiddenGroups(src));
    const order = new Map(prefs.groupOrder(src).map((id, i) => [id, i]));
    return app.allCategories()
      .map((c, i) => ({ c, k: order.has(c.id) ? order.get(c.id) : c.id === TWITCH_GROUP.id ? -1 : 1e6 + i }))
      .filter(({ c }) => app.groupCount(c.id) && !hidden.has(c.id))
      .sort((a, b) => a.k - b.k)
      .map(({ c }) => c);
  },

  liveGroups() {
    const d = app.data.live;
    if (!d) return [];
    const src = app.source.id;
    return [
      ...(d.items.length ? [{ id: '__all', name: 'All channels', icon: 'grid', count: app.liveList('__all').length }] : []),
      { id: '__fav', name: 'Favorites', icon: 'star', count: prefs.favs(src).filter((id) => app.itemById(id)).length },
      { id: '__recent', name: 'Recently watched', icon: 'history', count: prefs.recent(src).filter((id) => app.itemById(id)).length },
      ...app.visibleCategories().map((c) => ({ id: c.id, name: c.name, count: app.groupCount(c.id), icon: c.id === TWITCH_GROUP.id ? 'twitch' : null })),
    ];
  },

  liveList(groupId) {
    const d = app.data.live;
    if (!d) return [];
    const src = app.source.id;
    if (groupId === '__fav') return prefs.favs(src).map((id) => app.itemById(id)).filter(Boolean);
    if (groupId === '__recent') return prefs.recent(src).map((id) => app.itemById(id)).filter(Boolean);
    if (groupId === TWITCH_GROUP.id) return app.twitch.list();
    if (!groupId || groupId === '__all' || !d.catNames.has(groupId)) {
      if (!d.lists.has('__all')) {
        const hidden = new Set(prefs.hiddenGroups(src));
        d.lists.set('__all', hidden.size ? d.items.filter((it) => !hidden.has(it.cat)) : d.items);
      }
      return d.lists.get('__all');
    }
    if (!d.lists.has(groupId)) d.lists.set(groupId, d.items.filter((it) => it.cat === groupId));
    return d.lists.get(groupId);
  },

  showView(id, opts = {}) {
    if (!app.source && !['settings', 'web', 'youtube', 'together'].includes(id)) id = 'settings';
    const wasInRail = app.railOpen;
    app.closeRail();
    if (app.viewId === id && !opts.force) {
      if (wasInRail) app.leaveRail();
      else app.view?.focus?.();
      return;
    }
    while (app.layers.length) app.popLayer(app.layers.at(-1), { give: false });
    app.view?.unmount?.();
    $('#view').replaceChildren();
    // Settings keeps the channel playing in a small corner player, Watch together shows it;
    // the Web section frees the provider connection.
    if (!['live', 'guide', 'settings', 'together'].includes(id)) app.tv.stop();
    if (id === 'live' || id === 'guide' || id === 'together') app.watchView = id;
    app.viewId = id;
    body.dataset.view = id;
    app.view = VIEWS[id](app);
    app.view.mount($('#view'), { ...opts, byKeys: wasInRail });
    for (const el of document.querySelectorAll('.rail-item')) el.classList.toggle('active', el.dataset.id === id);
    app.layoutStage();
    renderStatus({ state: app.player.state, message: app.player.message });
  },

  // ----- layers (overlays that take the keyboard while open)
  /** [under]: below what is open already, which keeps the keyboard. */
  pushLayer(layer, { under = false } = {}) {
    const [lowest] = app.layers;
    const page = document.activeElement;
    if (under && lowest) {
      layer.took = lowest.took;
      lowest.took = null;
    } else if (app.railOpen) layer.took = railFrom;
    // Typing on a website goes on when a reminder comes. (Back closes it all the same.)
    else layer.took = app.viewId === 'web' && isWebsite(page) ? page : takeKeys();
    app.closeRail();
    if (under) app.layers.unshift(layer);
    else app.layers.push(layer);
    if (layer.el) $('#layers').append(layer.el);
  },
  /** [give] false: the section closes too, so it doesn't need the keys back. */
  popLayer(layer, { give = true } = {}) {
    const i = app.layers.indexOf(layer);
    if (i < 0) return;
    app.layers.splice(i, 1);
    layer.el?.remove();
    layer.onClose?.();
    const above = app.layers[i];
    if (above) above.took = above.took?.isConnected ? above.took : layer.took;
    else if (give) giveKeys(layer.took);
  },

  // ----- rail (the side menu)
  focusRail({ byBack = false } = {}) {
    if (app.layers.length || app.railOpen) return;
    app.railOpen = true;
    app.railByBack = byBack;
    app.railCursor = Math.max(0, MENU.findIndex((m) => m.id === app.viewId));
    body.classList.add('rail-open');
    body.classList.toggle('rail-by-back', byBack);
    railFrom = takeKeys();
    renderRailCursor();
  },
  closeRail() {
    app.railOpen = false;
    body.classList.remove('rail-open', 'rail-by-back');
  },
  /** Closes the side menu, and goes on where the keys were before. */
  leaveRail() {
    app.closeRail();
    giveKeys(railFrom);
    app.view?.focus?.();
  },
  /** ☰: opens the side menu from anywhere, over whatever is open. Again: closes it. */
  sideMenu() {
    if (app.railOpen) {
      app.leaveRail();
      return;
    }
    while (app.layers.length) app.popLayer(app.layers.at(-1));
    app.view?.leaveFullscreen?.();
    app.focusRail();
  },

  // ----- video stage
  layoutStage() {
    const stage = $('#stage');
    // In Settings the channel keeps playing in a small player in the bottom-right corner,
    // unless it is already in the floating picture-in-picture window.
    const inSettings = app.viewId === 'settings' && !!app.tv.current && !app.tv.watching;
    const mini = inSettings && !document.pictureInPictureElement;
    body.classList.toggle('mini-player', mini);
    stage.title = mini ? `Back to ${{ guide: 'the TV Guide', together: 'Watch together' }[app.watchView] || 'Live TV'}` : '';
    if (body.classList.contains('mode-watch')) {
      stage.classList.remove('hidden');
      return;
    }
    if (inSettings) {
      if (!mini) {
        stage.classList.add('hidden');
        return;
      }
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const w = Math.round(Math.min(30 * rem, Math.max(15 * rem, innerWidth * 0.19)));
      const hgt = Math.round((w * 9) / 16);
      const gap = Math.round(1.2 * rem);
      body.style.setProperty('--mini-h', `${hgt}px`);
      Object.assign(stage.style, { left: `${innerWidth - w - gap}px`, top: `${innerHeight - hgt - gap}px`, width: `${w}px`, height: `${hgt}px` });
      stage.classList.remove('hidden');
      return;
    }
    const slot = document.querySelector('#view .preview-slot');
    // Watch together shows its own message in the empty slot until a picture plays.
    if (!slot || (app.viewId === 'together' && !app.tv.current)) {
      stage.classList.add('hidden');
      return;
    }
    if (slotObserved !== slot) {
      slotObserver.disconnect();
      slotObserver.observe(slot);
      slotObserved = slot;
    }
    const r = slot.getBoundingClientRect();
    Object.assign(stage.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    stage.classList.remove('hidden');
  },

  toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen().catch(() => {});
  },

  toggleMute() {
    video.muted = !video.muted;
    showVolume();
  },

  volume(delta) {
    video.muted = false;
    video.volume = Math.round(Math.min(1, Math.max(0, video.volume + delta)) * 100) / 100;
    showVolume();
  },

  // ----- feedback
  toast(text, { error = false, ms = 2600 } = {}) {
    const el = h('div', { class: `toast${error ? ' error' : ''}`, text });
    $('#toasts').append(el);
    setTimeout(() => el.remove(), ms);
    while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove();
  },

  /** Modal confirm dialog. Resolves true/false. */
  confirm({ title, text, ok = 'OK', cancel = 'Cancel', danger = false }) {
    return new Promise((resolve) => {
      let focus = danger ? 0 : 1; // one press too many mustn't remove anything
      const buttons = [
        h('button', { class: 'btn', text: cancel, onclick: () => done(false) }),
        h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, text: ok, onclick: () => done(true) }),
      ];
      const paint = () => buttons.forEach((b, i) => b.classList.toggle('focus', i === focus));
      const layer = {
        el: h('div', { class: 'layer dialog-wrap' },
          h('div', { class: 'dialog' }, h('h3', { text: title }), text ? h('p', { text }) : null, h('div', { class: 'actions' }, buttons))),
        onKey(e) {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            focus = e.key === 'ArrowLeft' ? 0 : 1;
            paint();
          } else if (e.key === 'Enter') done(focus === 1);
          else if (['Escape', 'Backspace', 'GoBack'].includes(e.key)) done(false);
          return true;
        },
      };
      let settled = false;
      function done(v) {
        if (settled) return;
        settled = true;
        app.popLayer(layer);
        resolve(v);
      }
      layer.onClose = () => done(false);
      paint();
      app.pushLayer(layer);
    });
  },

  async openExternal({ id, title }) {
    try {
      app.tv.stop();
      await api.external({ source: app.source.id, id, title });
      app.toast('Opening in VLC…');
    } catch (err) {
      app.toast(err.message, { error: true });
    }
  },

  setPrivate(on, { quiet = false } = {}) {
    on = !!on;
    if (on === app.private) return;
    app.private = on;
    api.privateMode = on;
    body.classList.toggle('private', on);
    app.tv.previous = null; // "previous channel" never crosses between private and normal watching
    app.emit('private', on);
    if (!quiet) {
      app.toast(on ? 'Private mode on: nothing you watch or browse is saved' : 'Private mode off. Private browsing data was deleted.', { ms: 3500 });
    }
  },

  togglePrivate() {
    app.setPrivate(!app.private);
  },

  setTheme(pref) {
    if (!THEMES.includes(pref)) pref = 'dark';
    app.theme = pref;
    prefs.setUi('theme', pref);
    try {
      localStorage.setItem('iptviewer-theme', pref); // read by theme-boot.js before the first paint
    } catch { /* ignore */ }
    applyTheme();
    app.emit('theme', pref);
  },

  /**
   * Clear history. watch: recently watched, last channel and previous channel.
   * web: the Web section's open page, back/forward history and cached files.
   * cookies: also website cookies, logins and site data.
   */
  async clearHistory({ watch = false, web = false, cookies = false } = {}) {
    if (watch) {
      await prefs.clearWatchHistory();
      app.tv.previous = null;
      app.groupsChanged();
    }
    if (web || cookies) {
      app.emit('web-clear');
      await app.native?.call('web:clear', cookies ? 'all' : 'history');
    }
  },

  /** Open a page in the Web section. */
  openWeb(url) {
    if (app.viewId === 'web') app.view.navigate?.(url);
    else app.showView('web', { url });
  },

  async copyLink({ id }) {
    if (!app.source) return;
    try {
      const { url } = await api.directUrl(app.source.id, id);
      await navigator.clipboard.writeText(url);
      app.toast(id.startsWith('tw:') ? 'Channel link copied' : 'Stream link copied. Paste it into any player.');
    } catch (err) {
      app.toast(err.message || 'Could not copy the link', { error: true });
    }
  },
};

app.tv = createTV(app);
app.actions = createActions(app);
app.twitch = createTwitch(app);
app.chat = createChat(app);
app.stats = createStats(app);
app.together = createTogether(app);
app.updates = createUpdates(app);
// A dot on Watch together in the side menu while you're in a room.
app.on('together', () => {
  document.querySelector('.rail-item[data-id="together"]')?.classList.toggle('in-room', app.together.inRoom);
});

// Keys pressed inside a web page (or YouTube) that belong to the app (Esc, Ctrl+L, Ctrl+Shift+N, menu), and buttons
// that aren't keys to the page: the mouse's back / forward, and some of a remote's (web-main.js).
app.native?.on('web:key', (d) => {
  if (d.key === 'private') app.togglePrivate();
  else if (d.key === 'menu') app.sideMenu();
  else if (d.press) press(d.press);
  else if ((app.viewId === 'web' || app.viewId === 'youtube') && !app.layers.length && !app.railOpen) app.view?.onNative?.(d);
  else if (['back', 'browser-backward', 'Escape'].includes(d.key)) press('GoBack'); // for what is open over it
});

// Volume indicator (instead of a toast for every key press).
let volTimer = null;
function showVolume() {
  const el = $('#volume');
  const pct = video.muted ? 0 : Math.round(video.volume * 100);
  el.replaceChildren(
    h('span', { html: icon(video.muted || !pct ? 'mute' : 'volume') }),
    h('span', { class: 'vol-track' }, h('b', { style: { width: `${pct}%` } })),
    h('span', { class: 'vol-num', text: video.muted ? 'Muted' : `${pct}` }));
  el.classList.add('show');
  clearTimeout(volTimer);
  volTimer = setTimeout(() => el.classList.remove('show'), 1600);
}

// ------------------------------------------------------------------ rail

function renderRail() {
  const rail = $('#rail');
  rail.replaceChildren(h('div', { class: 'rail-brand', html: BRAND_SVG }));
  for (const m of MENU) {
    rail.append(h('div', {
      class: 'rail-item',
      'data-id': m.id,
      html: `${icon(m.icon)}<span>${m.label}</span>`,
      onclick: () => app.showView(m.id),
    }));
  }
  if (isTV) rail.append(h('div', { class: 'rail-hint', text: 'Back again to leave the app' }));
}

/** Put the chosen theme on <html> and tell the window (title bar, web pages) which one it is. */
function applyTheme() {
  const light = app.theme === 'light' || (app.theme === 'system' && lightQuery.matches);
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  app.native?.call('app:theme', app.theme).catch(() => {});
}
lightQuery.addEventListener('change', () => {
  if (app.theme === 'system') applyTheme();
});

let railFrom = null; // what had the focus when the side menu opened

const isWebsite = (el) => !!el?.matches('webview, web-page');

/**
 * For the side menu or a pop-up that opens. Something that kept the focus would still show as highlighted, and a text
 * box or a website would get the keys instead. Returns what had them.
 */
function takeKeys() {
  const el = document.activeElement;
  if (!el || el === body) return null;
  el.blur();
  return el;
}

/** And when it closes: they go back to what had them, or whatever else the section highlights. */
function giveKeys(el) {
  if (el && el === document.activeElement) return; // it kept them
  app.givingKeys = true; // (nobody asked for the on-screen keyboard, see tv-shell.js)
  // Whether a website gets them again is up to the section it is in.
  if (el?.isConnected && !isWebsite(el)) el.focus({ preventScroll: true });
  else if (!app.layers.length) app.view?.focus?.();
  app.givingKeys = false;
}

function renderRailCursor() {
  document.querySelectorAll('.rail-item').forEach((el, i) => el.classList.toggle('cursor', i === app.railCursor));
}

const railCtl = {
  onKey(e) {
    switch (e.key) {
      case 'ArrowUp':
        app.railCursor = Math.max(0, app.railCursor - 1);
        renderRailCursor();
        return true;
      case 'ArrowDown':
        app.railCursor = Math.min(MENU.length - 1, app.railCursor + 1);
        renderRailCursor();
        return true;
      case 'Enter':
      case 'ArrowRight':
        app.showView(MENU[app.railCursor].id);
        return true;
      case 'Escape':
      case 'Backspace':
      case 'GoBack':
        app.leaveRail();
        return true;
      default:
        return e.key === 'ArrowLeft';
    }
  },
};

// ------------------------------------------------------------------ stage

let slotObserved = null;
const slotObserver = new ResizeObserver(() => app.layoutStage());
window.addEventListener('resize', () => app.layoutStage());

function renderStatus({ state, message }) {
  const el = $('#stage-status');
  el.className = '';
  const stop = (fn) => (e) => {
    e.stopPropagation();
    fn();
  };
  if (state === 'loading' || state === 'buffering') {
    el.replaceChildren(...[h('div', { class: 'spinner' }), message ? h('div', { class: 'msg', text: message }) : null].filter(Boolean));
  } else if (state === 'paused') {
    el.className = 'paused';
    el.replaceChildren(h('span', { class: 'big-icon', html: icon('pause') }));
  } else if (state === 'ended') {
    el.className = 'error';
    const it = app.tv.current;
    el.replaceChildren(
      h('div', { class: 'msg', text: 'The programme has finished.' }),
      h('div', { class: 'actions' },
        it ? h('button', { class: 'btn small primary', html: `${icon('play')} Watch live`, onclick: stop(() => app.tv.goLive()) }) : null,
        it && app.tv.prog ? h('button', { class: 'btn small', html: `${icon('restart')} Watch again`, onclick: stop(() => app.tv.playCatchup(it, app.tv.prog, 0)) }) : null),
    );
  } else if (state === 'playing' && app.player.cur?.audioOnly && !video.videoWidth) {
    const it = app.tv.current;
    const box = logoBox('logo-box radio-logo');
    if (it) setLogo(box, it.logo, it.name);
    el.className = 'radio';
    el.replaceChildren(box, h('div', { class: 'msg', text: isTV || app.player.compatAvailable || app.player.info.compat ? 'Audio only' : 'Audio only: no picture. If this is a TV channel, it may need ffmpeg (see Settings).' }));
  } else if (state === 'error') {
    el.className = 'error';
    const item = app.player.cur?.item || app.tv.current;
    const target = item && !item.room ? { id: item.id, title: item.name } : null;
    el.replaceChildren(
      h('span', { class: 'err-icon', html: icon('alert') }),
      h('div', { class: 'msg', text: message || 'Playback failed.' }),
      h('div', { class: 'actions' },
        h('button', { class: 'btn small primary', html: `${icon('refresh')} Retry`, onclick: stop(() => (app.player.cur ? app.player.retry() : app.tv.current && app.tv.play(app.tv.current))) }),
        target && app.state?.vlc ? h('button', { class: 'btn small', html: `${icon('external')} Open in VLC`, onclick: stop(() => app.openExternal(target)) }) : null,
        target && !isTV ? h('button', { class: 'btn small', html: `${icon('copy')} Copy link`, onclick: stop(() => app.copyLink(target)) }) : null),
    );
  } else if (state === 'idle' && app.viewId === 'live') {
    el.replaceChildren(h('div', { class: 'idle-hint', text: 'Select a channel to start watching' }));
  } else {
    el.replaceChildren();
  }
}

app.player.addEventListener('state', (e) => renderStatus(e.detail));
app.on('player-render', () => renderStatus({ state: app.player.state, message: app.player.message }));

let mutedByPolicy = false;
app.player.addEventListener('muted-autoplay', () => {
  mutedByPolicy = true;
  app.toast('Press any key to turn the sound on');
});

// Corner player in Settings: the channel name and two buttons show when the pointer is over it.
const miniTitle = h('span', { class: 'mini-title ellipsis' });
const miniButton = (name, title, fn) => h('button', {
  class: 'mini-btn',
  tabindex: '-1',
  title,
  'aria-label': title,
  html: icon(name),
  onmousedown: (e) => e.preventDefault(), // keep the keyboard focus in Settings
  onclick: (e) => {
    e.stopPropagation();
    fn();
  },
});
const miniBar = h('div', { class: 'mini-bar' },
  miniTitle,
  miniButton('pip', 'Pop out into a floating window', () => app.tv.togglePip()),
  miniButton('close', 'Stop watching', () => app.tv.stop()));
miniBar.addEventListener('dblclick', (e) => e.stopPropagation());
$('#stage').append(miniBar);
app.on('channel', (item) => {
  miniTitle.textContent = item?.name || '';
  app.layoutStage(); // shows or hides the corner player
});
// The floating window replaces the corner player while it is open.
video.addEventListener('enterpictureinpicture', () => app.layoutStage());
video.addEventListener('leavepictureinpicture', () => app.layoutStage());

let miniLeftAt = 0;
$('#stage').addEventListener('click', () => {
  if (body.classList.contains('mini-player')) {
    miniLeftAt = Date.now();
    app.showView(app.watchView || 'live');
  } else if (app.tv.watching) app.tv.banner(3500);
  else if (app.tv.current) app.tv.enterWatch();
});
$('#stage').addEventListener('dblclick', () => {
  if (Date.now() - miniLeftAt < 800) return; // the first click already left Settings
  app.toggleFullscreen();
});
$('#stage').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (app.tv.current) app.actions.channelMenu(app.tv.current);
});
// Mouse wheel over full-screen video changes the volume.
$('#stage').addEventListener('wheel', (e) => {
  if (!app.tv.watching) return;
  e.preventDefault();
  app.volume(e.deltaY < 0 ? 0.05 : -0.05);
}, { passive: false });

video.volume = prefs.ui('volume', 1);
video.addEventListener('volumechange', () => {
  if (mutedByPolicy) return;
  prefs.setUi('volume', video.volume);
  prefs.setUi('muted', video.muted);
});

// ------------------------------------------------------------------ input

function wake() {
  if (mutedByPolicy) {
    mutedByPolicy = false;
    video.muted = prefs.ui('muted', false);
  }
}

// Mouse activity shows the pointer and on-screen controls; they hide again after 3s or on any key.
// "with-mouse" stays until the next key: only then things open under the pointer, like the side menu. (It may
// rest there while somebody uses a remote.)
let mouseTimer = null;
let mouseAt = '';
window.addEventListener('mousemove', (e) => {
  const at = `${e.screenX},${e.screenY}`;
  if (at === mouseAt) return; // the page moved under it, not the mouse
  mouseAt = at;
  const wasActive = body.classList.contains('mouse-active');
  body.classList.add('mouse-active', 'with-mouse');
  clearTimeout(mouseTimer);
  mouseTimer = setTimeout(() => body.classList.remove('mouse-active'), 3000);
  wake();
  if (!wasActive) app.layers.at(-1)?.onMouseMove?.();
});
window.addEventListener('mousedown', (e) => {
  wake();
  if (app.railOpen && !e.target.closest('#rail')) app.closeRail(); // the keys go to what was clicked
});
// The same for a click on a website, which only the website itself hears of.
window.addEventListener('blur', () => {
  if (app.railOpen && document.activeElement?.matches('webview')) app.closeRail();
});

const currentTarget = () => app.layers.at(-1) || (app.railOpen ? railCtl : app.view);
const synth = (key) => ({ key, synthetic: true, repeat: false, target: document.activeElement, preventDefault() {}, stopPropagation() {} });

/** Other names of the same buttons: a remote's Back and Home on a PC, and the ☰ (≣) key. */
const ALIAS = { BrowserBack: 'GoBack', BrowserHome: 'SideMenu', ContextMenu: 'SideMenu', F10: 'SideMenu' };
/** Keys that go on while they are held. Any other key counts once, however long it is held: OK, Back, a number… */
const REPEATS = /^(Arrow|Page|Channel|MediaFast|MediaRew|Tab$|[-+=_[\],.]$)/;

/** Runs while the last step of the highlight isn't on the screen yet. */
let undrawn = 0;
function stepped() {
  const done = () => {
    clearTimeout(undrawn);
    undrawn = 0;
  };
  clearTimeout(undrawn);
  undrawn = setTimeout(done, 500); // nothing is drawn while the window can't be seen
  requestAnimationFrame(() => setTimeout(done));
}

/**
 * In a text box ← and → move the text cursor. When it can't go further (or for a remote's arrows, which don't move
 * it at all, see tv-shell.js) they go on to what is beside the box, like on any other control.
 */
export function movesTextCursor(e, box = document.activeElement) {
  if (!isTextInput(box) || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return false;
  if (isTV && !e.isTrusted) return false;
  const end = e.key === 'ArrowLeft' ? 0 : box.value?.length;
  return e.repeat || e.shiftKey || box.selectionStart !== end || box.selectionEnd !== end;
}

function dispatch(target, e) {
  if (movesTextCursor(e)) return false;
  let handled = false;
  try {
    handled = !!target?.onKey?.(e);
  } catch (err) {
    console.error(err);
  }
  if (!handled && (e.key === '?' || e.key === 'F1') && !isTextInput(document.activeElement)) {
    app.actions.help();
    return true;
  }
  // Unhandled "back"/"left" in a view opens the main menu, like a TV app.
  if (!handled && target === app.view && ['ArrowLeft', 'Escape', 'Backspace', 'GoBack'].includes(e.key)
    && !(e.key === 'Backspace' && isTextInput(document.activeElement))) {
    app.focusRail({ byBack: e.key !== 'ArrowLeft' });
    handled = true;
  }
  return handled;
}

/** A button that didn't come as a key of the page. */
function press(key) {
  wake();
  if (key === 'SideMenu') app.sideMenu();
  else dispatch(currentTarget(), synth(key));
}

// OK/Enter supports long-press (hold ~0.6s) for favorites, like a remote.
let enter = null;
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
    e.preventDefault();
    if (!e.repeat) app.togglePrivate();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey || e.key === 'F11' || e.key === 'F12') return;
  if (e.key === 'F1') e.preventDefault();
  wake();
  body.classList.remove('mouse-active', 'with-mouse');
  const alias = ALIAS[e.key];
  // Held a moment too long, OK would press the same button again and again, or answer the question it just opened.
  if (e.repeat && !REPEATS.test(e.key) && (alias || !isTextInput(document.activeElement) || ['Enter', 'Escape', 'GoBack'].includes(e.key))) {
    e.preventDefault();
    return;
  }
  // A held arrow sends more steps than a slow TV can draw. They must not queue up, or the highlight runs on for
  // seconds after the button was let go.
  if (e.repeat && undrawn && !isTextInput(document.activeElement)) {
    e.preventDefault();
    return;
  }
  if (alias) {
    e.preventDefault();
    press(alias);
    return;
  }
  const target = currentTarget();
  if (e.key === 'Enter' && target?.longPress && !isTextInput(document.activeElement)) {
    e.preventDefault();
    if (enter) return;
    const state = { long: false };
    state.timer = setTimeout(() => {
      state.long = true;
      dispatch(currentTarget(), synth('EnterLong'));
    }, 600);
    enter = state;
    return;
  }
  if (e.key === 'Tab' && target !== app.view) e.preventDefault();
  if (dispatch(target, e)) e.preventDefault();
  stepped();
});
document.addEventListener('keyup', (e) => {
  if (e.key !== 'Enter' || !enter) return;
  clearTimeout(enter.timer);
  const wasLong = enter.long;
  enter = null;
  if (!wasLong) dispatch(currentTarget(), synth('Enter'));
});
window.addEventListener('blur', () => {
  if (enter) clearTimeout(enter.timer);
  enter = null;
});
window.addEventListener('beforeunload', () => flush());

// ------------------------------------------------------------------ title bar

// The window has no Windows title bar. Instead the top strip of the app moves the window
// (drag it, double-click to maximize) and holds the minimize / maximize / close buttons.
const WIN_GLYPHS = {
  minimize: '<path d="M0 5.5h10"/>',
  maximize: '<rect x="0.5" y="0.5" width="9" height="9"/>',
  restore: '<rect x="0.5" y="2.5" width="7" height="7"/><path d="M2.5 2.5v-2h7v7h-2"/>',
  close: '<path d="M0.5 0.5l9 9M9.5 0.5l-9 9"/>',
};
const winGlyph = (name) => `<svg viewBox="0 0 10 10" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true">${WIN_GLYPHS[name]}</svg>`;

function setupTitlebar() {
  const button = (id, title, call) => h('button', {
    type: 'button',
    class: `win-btn ${id}`,
    tabindex: '-1',
    title,
    'aria-label': title,
    html: winGlyph(id),
    onmousedown: (e) => e.preventDefault(), // keep the keyboard focus where it was
    onclick: () => app.native.call(call).catch(() => {}),
  });
  const max = button('maximize', 'Maximize', 'window:maximize');
  // A new version: "Restart to update" (or "Update available", which opens Settings → About).
  const upd = h('button', {
    type: 'button',
    class: 'win-update hidden',
    tabindex: '-1',
    onmousedown: (e) => e.preventDefault(),
    onclick: () => {
      if (app.updates.state?.status === 'ready') app.updates.install();
      else app.showView('settings', { section: 'about' });
    },
  });
  app.on('update', (s) => {
    const ready = s.status === 'ready' && !!app.native;
    const show = ready || (s.status === 'available' && !!s.latest && (!s.auto || !s.latest.file || !!s.error));
    upd.classList.toggle('hidden', !show);
    body.classList.toggle('has-update', show);
    if (!show) return;
    upd.innerHTML = icon(ready ? 'restart' : 'download');
    upd.append(h('span', { text: ready ? 'Restart to update' : 'Update available' }));
    upd.title = ready ? `Install IPTViewer ${s.latest?.version} and start it again` : `IPTViewer ${s.latest?.version} is out`;
    body.style.setProperty('--upd-w', `${upd.offsetWidth}px`);
  });
  body.prepend(h('div', { id: 'titlebar' },
    upd,
    h('div', { class: 'win-controls' },
      button('minimize', 'Minimize', 'window:minimize'),
      max,
      button('close', 'Close', 'window:close'))));
  body.classList.add('has-titlebar');
  const apply = (s) => {
    if (!s) return;
    body.classList.toggle('win-fs', !!s.fullscreen);
    max.innerHTML = winGlyph(s.maximized ? 'restore' : 'maximize');
    max.title = s.maximized ? 'Restore down' : 'Maximize';
    max.setAttribute('aria-label', max.title);
  };
  app.native.on('window:state', apply);
  app.native.call('window:state').then(apply).catch(() => {});
}
if (app.native && !isTV) setupTitlebar();

// ------------------------------------------------------------------ clock & boot

const clockTime = h('span');
$('#clock').replaceChildren(h('span', { class: 'private-badge', title: 'Private mode is on', html: `${icon('incognito')}<span>Private</span>` }), clockTime);
function tick() {
  clockTime.textContent = fmtTime(Date.now());
}
setInterval(tick, 5000);
tick();

async function boot() {
  renderRail();
  await loadPrefs();
  app.theme = THEMES.includes(prefs.ui('theme')) ? prefs.ui('theme') : 'dark';
  applyTheme();
  try {
    localStorage.setItem('iptviewer-theme', app.theme);
  } catch { /* ignore */ }
  if (prefs.ui('startPrivate', false)) app.setPrivate(true);
  video.volume = prefs.ui('volume', 1);
  video.muted = prefs.ui('muted', false);
  app.tv.applyAspect(prefs.ui('aspect', 'contain'));
  try {
    await app.reloadState();
  } catch (err) {
    $('#view').replaceChildren(h('div', { class: 'center-msg' }, h('h2', { text: 'IPTViewer could not start' }), h('div', { text: err.message })));
    body.classList.remove('booting');
    return;
  }
  app.twitch.start();
  app.updates.start();
  app.showView(app.source ? 'live' : 'settings', { boot: true });
  setTimeout(() => body.classList.remove('booting'), 250);
}

boot();
