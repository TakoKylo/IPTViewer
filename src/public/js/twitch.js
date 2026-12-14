// Twitch channels in the channel list: a "Twitch" group with live status,
// refreshed every minute. The stream title stands in for the TV guide.
import { api } from './api.js';
import * as epg from './epgcache.js';
import { fmtMinutes } from './util.js';

const REFRESH = 60e3;

export const isTwitch = (it) => !!it?.tw;

export function viewers(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}K`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
  return String(n);
}

/** One line for channel lists: "Game · title" when live. */
export function twLine(it) {
  const t = it.tw;
  if (t.missing) return 'Channel not found on Twitch';
  if (!t.live) return 'Offline';
  return [t.game, t.title].filter(Boolean).join(' · ');
}

/** Languages for the top live channels (codes Twitch uses), with English names. */
const LANG_CODES = ['EN', 'ES', 'DE', 'FR', 'PT', 'RU', 'JA', 'KO', 'IT', 'PL', 'TR', 'ZH', 'AR', 'CS', 'DA', 'NL', 'FI', 'EL', 'HU', 'ID', 'NO', 'SV', 'TH', 'UK', 'VI', 'BG', 'CA', 'HI', 'RO', 'SK', 'TL', 'ASL', 'OTHER'];
export function langName(code) {
  if (!code) return 'All languages';
  if (code === 'ASL') return 'Sign language';
  if (code === 'OTHER') return 'Other languages';
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code.toLowerCase()) || code;
  } catch {
    return code;
  }
}
export const TOP_LANGS = LANG_CODES.filter((c) => c !== 'ASL' && c !== 'OTHER').sort((a, b) => langName(a).localeCompare(langName(b))).concat(['ASL', 'OTHER']);

/** "12.3K viewers · live for 2h 5m" */
export function twStats(it) {
  const t = it.tw;
  if (!t.live) return '';
  return `${viewers(t.viewers)} viewer${t.viewers === 1 ? '' : 's'}${t.since ? ` · live for ${fmtMinutes(Date.now() - t.since)}` : ''}`;
}

export function createTwitch(app) {
  let timer = null;
  let readyResolve;
  const tw = {
    items: [],
    byId: new Map(),
    auth: null,
    follows: true,
    channels: [],
    error: null,
    followsError: null,
    top: true,
    topLang: '',
    topError: null,
    loaded: false,
    ready: new Promise((r) => { readyResolve = r; }),

    /** Channels sorted live first (most viewers first), then offline. */
    list() {
      return tw.items;
    },

    async refresh() {
      try {
        apply(await api.twitch());
      } catch (err) {
        tw.error = err.message;
      } finally {
        tw.loaded = true;
        readyResolve();
      }
    },

    async add(name) {
      apply(await api.twitchChannels({ add: name }));
    },

    async remove(login) {
      apply(await api.twitchChannels({ remove: login }));
    },

    async setFollows(on) {
      apply(await api.twitchSettings({ follows: on }));
    },

    /** The top live channels on Twitch under your own: on / off and language ('' = all). */
    async setTop(opts) {
      apply(await api.twitchSettings(opts));
    },

    start() {
      clearInterval(timer);
      tw.refresh();
      timer = setInterval(() => {
        if (tw.items.length || tw.auth) tw.refresh();
      }, REFRESH);
    },
  };

  function apply(r) {
    tw.auth = r.auth || null;
    tw.follows = r.follows !== false;
    tw.channels = r.channels || [];
    tw.error = r.error || null;
    tw.followsError = r.followsError || null;
    tw.top = r.top !== false;
    tw.topLang = r.topLang || '';
    tw.topError = r.topError || null;
    tw.items = r.items || [];
    tw.byId = new Map(tw.items.map((it) => [it.id, it]));
    // The stream title acts as the "programme" (open-ended while live).
    const now = Date.now();
    for (const it of tw.items) {
      const t = it.tw;
      epg.put(it.id, t.live ? [[t.since || now - 60e3, now + 4 * 3600e3, t.title || it.name, [t.game, twStats(it)].filter(Boolean).join(' · ')]] : []);
    }
    // Keep the playing channel's info current (title / game changes).
    if (app.tv.current?.tw) {
      const fresh = tw.byId.get(app.tv.current.id);
      if (fresh) Object.assign(app.tv.current.tw, fresh.tw);
    }
    app.emit('twitch');
  }

  return tw;
}
