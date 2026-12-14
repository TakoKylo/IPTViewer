// Client-side TV guide cache. Views ask for the channels they are showing;
// requests are batched and listeners are told when new data arrives.
import { api } from './api.js';

const PAST = 6 * 3600e3;
const FUTURE = 30 * 3600e3;
const MAX_AGE = 20 * 60e3;

let src = null;
const cache = new Map();
const queue = new Set();
const triedSingle = new Set();
const listeners = new Set();
let timer = null;
let busy = false;
let retry = null;

export function setSource(id) {
  if (id === src) return;
  src = id;
  for (const [k, v] of cache) if (!v.external) cache.delete(k);
  queue.clear();
  triedSingle.clear();
}

export function reset() {
  for (const [k, v] of cache) if (!v.external) cache.delete(k);
  triedSingle.clear();
  emit();
}

export const get = (id) => cache.get(id)?.list || null;

// Twitch channels have no guide: their "programme" is the stream title, put here by twitch.js.
const external = (id) => typeof id === 'string' && id.startsWith('tw:');

/** Set a channel's programmes directly (not from the provider's guide). */
export function put(id, list) {
  cache.set(id, { list, t: Date.now(), external: true });
}

export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  for (const fn of listeners) fn();
}

export function want(ids) {
  for (const id of ids) {
    if (external(id)) continue;
    const c = cache.get(id);
    if (!c || Date.now() - c.t > MAX_AGE) queue.add(id);
  }
  if (queue.size && !timer && !busy) timer = setTimeout(flush, 60);
}

async function flush() {
  timer = null;
  if (!src || !queue.size) return;
  busy = true;
  const ids = [...queue].slice(0, 150);
  ids.forEach((id) => queue.delete(id));
  const s = src;
  const now = Date.now();
  try {
    const r = await api.epg(s, ids, now - PAST, now + FUTURE);
    if (s === src) {
      const loading = r.status === 'loading';
      for (const id of ids) {
        const list = r.data?.[id] || [];
        if (list.length || !loading) cache.set(id, { list, t: Date.now() });
      }
      emit();
      if (loading && !retry) {
        retry = setTimeout(() => {
          retry = null;
          emit();
        }, 4000);
      }
    }
  } catch {
    /* network hiccup: try again on next render */
  } finally {
    busy = false;
    if (queue.size) timer = setTimeout(flush, 30);
  }
}

/** For a single channel (info panel / banner): also tries the provider's per-channel guide. */
export async function one(id) {
  const c = cache.get(id);
  if (external(id)) return c?.list || [];
  if (c && (c.list.length || triedSingle.has(id)) && Date.now() - c.t < MAX_AGE) return c.list;
  if (!src) return [];
  triedSingle.add(id);
  const s = src;
  const now = Date.now();
  try {
    const r = await api.epg(s, [id], now - PAST, now + FUTURE);
    if (s !== src) return [];
    const list = r.data?.[id] || [];
    if (list.length || r.status !== 'loading') {
      cache.set(id, { list, t: Date.now() });
      emit();
    } else triedSingle.delete(id);
    return list;
  } catch {
    triedSingle.delete(id);
    return [];
  }
}

/** { now, next, later[] } at time t. Programmes are [start, end, title, desc]. */
export function nowNext(list, t = Date.now()) {
  if (!list?.length) return {};
  const i = list.findIndex((p) => p[1] > t);
  if (i < 0) return {};
  const now = list[i][0] <= t ? list[i] : null;
  const j = now ? i + 1 : i;
  return { now, next: list[j] || null, later: list.slice(j + 1, j + 4) };
}

export const pct = (p, t = Date.now()) => (p ? Math.min(100, Math.max(0, ((t - p[0]) / (p[1] - p[0])) * 100)) : 0);
