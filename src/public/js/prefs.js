// Favorites, recently watched channels, last channel, per-channel playback
// mode, hidden/reordered groups, reminders and UI preferences.
// Stored by the app (prefs.json in the data folder), mostly per playlist.
import { api } from './api.js';

let data = {};
let timer = null;
const favSets = new Map();

export async function loadPrefs() {
  try {
    data = (await api.prefs()) || {};
  } catch {
    data = {};
  }
}

function save() {
  clearTimeout(timer);
  timer = setTimeout(flush, 400);
}

export function flush() {
  clearTimeout(timer);
  return api.savePrefs(data).catch(() => {});
}

function bucket(src) {
  if (!data.sources) data.sources = {};
  const b = (data.sources[src] ||= { fav: [], recent: [], last: null });
  b.modes ||= {};
  b.hidden ||= [];
  b.order ||= [];
  return b;
}

export const prefs = {
  ui(key, def) {
    return data.ui?.[key] ?? def;
  },
  setUi(key, value) {
    (data.ui ||= {})[key] = value;
    save();
  },

  // ----- favorites
  favs(src) {
    return bucket(src).fav;
  },
  isFav(src, id) {
    let set = favSets.get(src);
    if (!set) favSets.set(src, (set = new Set(prefs.favs(src))));
    return set.has(id);
  },
  toggleFav(src, id) {
    const list = bucket(src).fav;
    const i = list.indexOf(id);
    if (i >= 0) list.splice(i, 1);
    else list.push(id);
    favSets.delete(src);
    save();
    return i < 0;
  },
  /** Move a favorite to a new position in the list. */
  moveFav(src, id, to) {
    const list = bucket(src).fav;
    const i = list.indexOf(id);
    if (i < 0) return;
    list.splice(i, 1);
    list.splice(Math.max(0, Math.min(to, list.length)), 0, id);
    save();
  },

  // ----- recents & last channel
  recent(src) {
    return bucket(src).recent;
  },
  pushRecent(src, id) {
    const b = bucket(src);
    b.recent = [id, ...b.recent.filter((x) => x !== id)].slice(0, 40);
    save();
  },
  last(src) {
    return bucket(src).last || {};
  },
  setLast(src, patch) {
    const b = bucket(src);
    b.last = { ...(b.last || {}), ...patch };
    save();
  },

  /** Forget what was watched: recently watched and the last channel, for every playlist. Saved right away. */
  clearWatchHistory() {
    for (const b of Object.values(data.sources || {})) {
      b.recent = [];
      b.last = null;
    }
    return flush();
  },

  // ----- per-channel playback mode: 'compat' (needs ffmpeg) or 'audio' (radio)
  mode(src, id) {
    return bucket(src).modes[id] || null;
  },
  setMode(src, id, mode) {
    const m = bucket(src).modes;
    if (mode) m[id] = mode;
    else delete m[id];
    save();
  },

  // ----- groups
  hiddenGroups(src) {
    return bucket(src).hidden;
  },
  setHiddenGroups(src, ids) {
    bucket(src).hidden = [...new Set(ids)];
    save();
  },
  groupOrder(src) {
    return bucket(src).order;
  },
  setGroupOrder(src, ids) {
    bucket(src).order = [...ids];
    save();
  },

  // ----- reminders: [{ src, id, start, end, title, name }]
  reminders() {
    return (data.reminders ||= []);
  },
  hasReminder(src, id, start) {
    return prefs.reminders().some((r) => r.src === src && r.id === id && r.start === start);
  },
  toggleReminder(r) {
    const list = prefs.reminders();
    const i = list.findIndex((x) => x.src === r.src && x.id === r.id && x.start === r.start);
    if (i >= 0) list.splice(i, 1);
    else list.push(r);
    list.sort((a, b) => a.start - b.start);
    save();
    return i < 0;
  },
  removeReminder(r) {
    data.reminders = prefs.reminders().filter((x) => x !== r);
    save();
  },
};
