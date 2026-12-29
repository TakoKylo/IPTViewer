// Live TV controller: tuning, channel zapping, full-screen "watch" mode (info
// banner, channel list overlay, mouse control bar), catch-up playback,
// picture size, picture-in-picture, sleep timer and typed channel numbers.
import { h, $, fmtTime, fmtDuration, fmtMinutes, fmtDay, logoBox, setLogo, icon, isTV } from './util.js';
import { prefs } from './prefs.js';
import * as epg from './epgcache.js';
import { openChannelOverlay } from './overlay.js';
import { twStats } from './twitch.js';

const ASPECTS = [['contain', 'Fit'], ['cover', 'Fill (crop edges)'], ['fill', 'Stretch']];
const SLEEP_STEPS = [15, 30, 60, 90, 120];

function resLabel(hgt) {
  if (!hgt) return null;
  if (hgt >= 2000) return '4K';
  if (hgt >= 1000) return '1080p';
  if (hgt >= 700) return '720p';
  return `${hgt}p`;
}

export function createTV(app) {
  const body = document.body;
  const osd = $('#osd');
  const numEl = $('#numentry');
  const video = $('#video');
  const player = app.player;
  let bannerTimer = null;
  let numBuf = '';
  let numTimer = null;
  let expanded = false;
  let seekTarget = null;
  let seekTimer = null;
  let sleepAt = 0;
  let sleepTimer = null;
  let sleepWarn = null;
  let overlay = null;

  // ---------------------------------------------------------------- mouse control bar

  const btn = (name, title, fn) => h('button', {
    class: 'wb-btn',
    title,
    html: icon(name),
    onclick: (e) => {
      e.stopPropagation();
      fn();
    },
  });
  const pauseBtn = btn('pause', 'Pause (Space)', () => tv.togglePause());
  const muteBtn = btn('volume', 'Mute (M)', () => app.toggleMute());
  const volRange = h('input', { type: 'range', min: '0', max: '100', class: 'wb-vol', title: 'Volume (+ / −)' });
  volRange.addEventListener('input', () => {
    video.muted = false;
    video.volume = Number(volRange.value) / 100;
  });
  volRange.addEventListener('click', (e) => e.stopPropagation());
  const liveBtn = h('button', { class: 'wb-btn text', text: 'Go live', title: 'Back to live TV (L)', onclick: (e) => { e.stopPropagation(); tv.goLive(); } });
  const chatBtn = btn('chat', 'Chat (T)', () => tv.toggleChat());
  // The button just opens / closes; the pages have their own tabs for the mouse.
  const statsBtn = btn('stats', 'Game stats (T)', () => (app.stats.open ? app.stats.close() : app.stats.toggle()));
  const qualityBtn = btn('quality', 'Quality (Q)', () => app.actions.qualityMenu());
  const roomBtn = btn('users', 'Watch together: people and chat (T)', () => app.together?.togglePanel());
  const reactBtn = btn('smile', 'React (E)', () => app.together?.reactMenu());
  const bar = h('div', { class: 'watch-bar' },
    h('button', { class: 'wb-btn text', html: `${icon('back')}<span>Back</span>`, title: 'Leave full screen (Esc)', onclick: (e) => { e.stopPropagation(); tv.exitWatch(); } }),
    h('div', { class: 'wb-spacer' }),
    liveBtn,
    btn('list', 'Channel list (OK)', () => tv.showList()),
    btn('prev', 'Previous channel (↓)', () => tv.zap(-1)),
    pauseBtn,
    btn('next', 'Next channel (↑)', () => tv.zap(1)),
    h('div', { class: 'wb-sep' }),
    muteBtn,
    volRange,
    h('div', { class: 'wb-sep' }),
    roomBtn,
    reactBtn,
    chatBtn,
    statsBtn,
    qualityBtn,
    btn('aspect', 'Picture size (Z)', () => tv.cycleAspect()),
    btn('pip', 'Picture-in-picture (P)', () => tv.togglePip()),
    btn('moon', 'Sleep timer (S)', () => tv.cycleSleep()),
    btn('fullscreen', 'Full screen (F11)', () => app.toggleFullscreen()));
  bar.addEventListener('click', (e) => e.stopPropagation());
  bar.addEventListener('dblclick', (e) => e.stopPropagation());
  body.append(bar);

  function syncBar() {
    pauseBtn.innerHTML = icon(player.paused ? 'play' : 'pause');
    pauseBtn.title = player.paused ? 'Resume (Space)' : 'Pause (Space)';
    muteBtn.innerHTML = icon(video.muted || video.volume === 0 ? 'mute' : 'volume');
    volRange.value = String(Math.round((video.muted ? 0 : video.volume) * 100));
    liveBtn.style.display = tv.mode === 'catchup' ? '' : 'none';
    const inRoom = !!app.together?.inRoom;
    roomBtn.style.display = inRoom ? '' : 'none';
    roomBtn.classList.toggle('on', !!app.together?.panelShown);
    reactBtn.style.display = inRoom ? '' : 'none';
    chatBtn.style.display = tv.current?.tw ? '' : 'none';
    chatBtn.classList.toggle('on', app.chat?.open);
    statsBtn.style.display = tv.current && !tv.current.tw && !tv.current.room ? '' : 'none';
    statsBtn.classList.toggle('on', !!app.stats?.open);
    qualityBtn.style.display = player.levels().length > 1 ? '' : 'none';
  }
  video.addEventListener('volumechange', syncBar);

  // ---------------------------------------------------------------- banner

  function tags(it) {
    const out = [];
    const res = resLabel(video.videoHeight);
    if (res) out.push(res);
    if (player.info.fps) out.push(`${player.info.fps} fps`);
    const lv = player.level;
    if (lv != null && player.levels().length > 1) out.push(lv === 'auto' ? 'Auto quality' : 'Fixed quality');
    if (app.private) out.push('Private');
    const c = player.info.compat;
    if (c) out.push(c.videoMode === 'encode' ? `Converted (${c.video})` : 'Converted audio');
    if (player.cur?.audioOnly) out.push('Radio');
    if (app.canCatchup(it)) out.push(`Catch-up ${it.arch}d`);
    if (sleepAt) out.push(`Sleep ${fmtMinutes(sleepAt - Date.now())}`);
    return out.map((t) => h('span', { class: t === 'Private' ? 'tag private' : 'tag', text: t }));
  }

  function renderBanner() {
    const it = tv.current;
    if (!it) return;
    const box = logoBox('logo-box');
    setLogo(box, it.logo, it.name);
    const fav = !it.room && app.source && prefs.isFav(app.source.id, it.id);
    const name = h('div', { class: 'osd-name' },
      h('span', { class: 'ellipsis', text: it.name }),
      fav ? h('span', { class: 'fav-star', html: icon('star') }) : null,
      player.paused ? h('span', { class: 'badge soft', text: 'Paused' }) : null,
      h('span', { class: 'osd-tags' }, tags(it)));
    const main = h('div', { class: 'osd-main' }, name);
    const add = (...kids) => main.append(...kids.filter(Boolean));

    if (it.room) {
      const n = it.room.now;
      add(
        h('div', { class: 'osd-now' },
          h('span', { class: 'badge together', html: `${icon('users')}Together` }),
          h('span', { class: 'ellipsis', text: n?.catchup || n?.title || it.name })),
        h('div', { class: 'osd-next ellipsis', text: [`Shared by ${it.room.by}`, n?.game, n?.paused ? 'Paused' : ''].filter(Boolean).join(' · ') }),
        h('div', { class: 'osd-hint', text: isTV ? '↑ ↓ change channel · OK pick a channel · Hold OK for people, chat and reactions' : '↑ ↓ change channel · OK pick a channel · T people and chat · E react · / type' }));
    } else if (it.tw) {
      const t = it.tw;
      add(
        h('div', { class: 'osd-now' },
          t.live ? h('span', { class: 'badge', text: 'Live' }) : h('span', { class: 'badge soft', text: 'Offline' }),
          h('span', { class: 'ellipsis', text: t.live ? t.title || it.name : 'This channel is offline right now' })),
        t.live ? h('div', { class: 'osd-next ellipsis', text: [t.game, twStats(it)].filter(Boolean).join(' · ') }) : null,
        h('div', { class: 'osd-hint', text: isTV ? 'OK channel list · ↑ ↓ change channel · Hold OK for chat, quality and more' : `OK channel list · ↑ ↓ change channel · T ${app.together?.inRoom ? 'room' : 'chat'}${player.levels().length > 1 ? ' · Q quality' : ''} · Hold OK for options` }));
    } else if (tv.mode === 'catchup' && tv.prog) {
      const p = tv.prog;
      const dur = p[1] - p[0];
      const pos = seekTarget ?? player.position();
      const track = h('div', { class: 'osd-track' }, h('b', { style: { width: `${Math.min(100, (pos / dur) * 100)}%` } }));
      track.addEventListener('click', (e) => {
        e.stopPropagation();
        const r = track.getBoundingClientRect();
        tv.seekTo(((e.clientX - r.left) / r.width) * dur);
      });
      add(
        h('div', { class: 'osd-now' },
          h('span', { class: 'badge catchup', html: `${icon('history')}Catch-up` }),
          h('span', { class: 'ellipsis', text: p[2] }),
          h('span', { class: 'muted', text: `${fmtDay(p[0])} ${fmtTime(p[0])} – ${fmtTime(p[1])}` })),
        h('div', { class: 'osd-progress' },
          h('span', { class: 'osd-pos', text: fmtDuration(pos / 1000) }),
          track,
          h('span', { class: 'osd-pos', text: fmtDuration(dur / 1000) })),
        expanded && p[3] ? h('div', { class: 'osd-desc', text: p[3] }) : null,
        h('div', { class: 'osd-hint', text: isTV ? '← → −/+ 1 min · OK pause · Hold OK for options, back to live' : '← → −/+ 1 min · PgUp/PgDn −/+ 10 min · OK pause · L back to live · Esc leave full screen' }));
    } else {
      const { now, next, later } = epg.nowNext(epg.get(it.id));
      add(
        now
          ? h('div', { class: 'osd-now' },
            h('span', { class: 'badge', text: 'Now' }),
            h('span', { class: 'ellipsis', text: now[2] }),
            h('span', { class: 'muted', text: `${fmtTime(now[0])} – ${fmtTime(now[1])}` }),
            h('span', { class: 'bar' }, h('b', { style: { width: `${epg.pct(now)}%` } })),
            h('span', { class: 'dim', text: `${fmtMinutes(now[1] - Date.now())} left` }))
          : h('div', { class: 'osd-now muted', text: 'No programme information' }),
        next ? h('div', { class: 'osd-next ellipsis', text: `Next  ${fmtTime(next[0])}  ${next[2]}` }) : null);
      const game = app.stats?.gameFor(it);
      if (game) {
        const score = game.state === 'pre' ? `${fmtDay(game.start) === 'Today' ? '' : `${fmtDay(game.start)} `}${fmtTime(game.start)}` : game.teams.map((t) => `${t.abbr} ${t.score}`).join(' – ');
        add(h('div', { class: 'osd-game' }, h('span', { html: icon('stats') }), h('span', { class: 'ellipsis', text: `${game.leagueName} · ${game.name} · ${score}${game.state === 'in' ? ` · ${game.detail}` : ''}` })));
      }
      if (expanded) {
        if (now?.[3]) add(h('div', { class: 'osd-desc', text: now[3] }));
        for (const p of (later || []).slice(0, 3)) add(h('div', { class: 'osd-next ellipsis', text: `${fmtTime(p[0])}  ${p[2]}` }));
      }
      const canRestart = app.canCatchup(it) && now;
      const tHint = app.together?.inRoom ? ' · T room · E react' : game ? ' · T game stats' : '';
      add(h('div', { class: 'osd-hint', text: isTV ? `OK channel list · ↑ ↓ change channel · → more info · Hold OK for ${canRestart ? 'start over, catch-up and more' : 'options'}` : `OK channel list · ↑ ↓ change channel · → more info${tHint}${canRestart ? ' · R start over · C catch-up' : ''} · Hold OK for options` }));
    }
    osd.classList.toggle('expanded', expanded);
    osd.replaceChildren(
      h('div', { class: 'osd-num', text: it.num ?? '' }),
      box,
      main,
      h('div', { class: 'osd-clock', text: fmtTime(Date.now()) }),
    );
  }

  // ---------------------------------------------------------------- watch layer (keys in full screen)

  const watchLayer = {
    longPress: true,
    onKey(e) {
      const k = e.key;
      if (app.together?.typing) return false; // typing a room message
      const room = tv.current?.room;
      if (app.together?.inRoom) {
        switch (k) {
          case 't': case 'T': app.together.togglePanel(); return true;
          case 'e': case 'E': app.together.reactMenu(); return true;
          case '/': app.together.focusInput(); return true;
          default:
        }
      }
      if (room) {
        switch (k) {
          case 'ArrowLeft': tv.showList(); return true;
          case 'f': case 'F': case 'r': case 'R': case 'c': case 'C': case 'q': case 'Q': case 'l': case 'L':
            app.toast(`This is ${room.by}'s picture: those keys work on your own channels.`);
            return true;
          default:
        }
      }
      if (/^\d$/.test(k)) {
        tv.digit(k);
        return true;
      }
      if ((k === 'Enter' || k === 'EnterLong') && numBuf) {
        tv.commitNumber();
        return true;
      }
      const catchup = tv.mode === 'catchup';
      // A remote can't reach the buttons on the picture: OK does what the first one does.
      if (k === 'Enter' && player.state === 'error') {
        player.retry();
        return true;
      }
      if (k === 'Enter' && player.state === 'ended') {
        tv.goLive();
        return true;
      }
      switch (k) {
        case 'ArrowUp': case 'ChannelUp': case 'MediaTrackNext': tv.zap(1); return true;
        case 'ArrowDown': case 'ChannelDown': case 'MediaTrackPrevious': tv.zap(-1); return true;
        case 'MediaFastForward': case 'MediaRewind': if (catchup) tv.seekBy(k === 'MediaRewind' ? -60e3 : 60e3); return true;
        case 'PageUp': if (catchup) tv.seekBy(10 * 60e3); else tv.zap(1); return true;
        case 'PageDown': if (catchup) tv.seekBy(-10 * 60e3); else tv.zap(-1); return true;
        case 'Enter':
          if (catchup) tv.togglePause();
          else tv.showList();
          return true;
        case 'ArrowLeft':
          if (catchup) tv.seekBy(-60e3);
          else tv.showList({ groups: true });
          return true;
        case 'ArrowRight': case 'i': case 'I': case 'Info':
          if (catchup && k === 'ArrowRight') tv.seekBy(60e3);
          else tv.info();
          return true;
        case 'Escape': case 'GoBack': tv.exitWatch(); return true;
        case 'Backspace': tv.lastChannel(); return true;
        case 'EnterLong': if (tv.current) app.actions.channelMenu(tv.current); return true;
        case 'f': case 'F': case 'ColorF2Yellow': tv.toggleFav(); return true;
        case 'g': case 'G': tv.exitWatch(); app.showView('guide'); return true;
        case 'm': case 'M': case 'AudioVolumeMute': app.toggleMute(); return true;
        case '+': case '=': app.volume(0.05); return true;
        case '-': case '_': app.volume(-0.05); return true;
        case ' ': case 'k': case 'K': case 'MediaPlayPause': case 'MediaPlay': case 'MediaPause': tv.togglePause(); return true;
        case 'MediaStop': tv.stop(); return true;
        case 'z': case 'Z': tv.cycleAspect(); return true;
        case 'p': case 'P': tv.togglePip(); return true;
        case 's': case 'S': tv.cycleSleep(); return true;
        case 'r': case 'R': tv.startOver(); return true;
        case 'c': case 'C': if (tv.current) app.actions.catchupMenu(tv.current); return true;
        case 'l': case 'L': if (catchup) tv.goLive(); return true;
        case 't': case 'T': if (tv.current?.tw) tv.toggleChat(); else app.stats.toggle(); return true;
        case 'q': case 'Q': app.actions.qualityMenu(); return true;
        default: return false;
      }
    },
    onMouseMove() {
      tv.banner(3500);
    },
    onClose() {
      tv.exitWatch();
    },
  };

  // ---------------------------------------------------------------- media keys / OS media overlay

  if ('mediaSession' in navigator) {
    const ms = navigator.mediaSession;
    const on = (action, fn) => {
      try {
        ms.setActionHandler(action, fn);
      } catch {
        /* unsupported action */
      }
    };
    on('nexttrack', () => tv.zap(1));
    on('previoustrack', () => tv.zap(-1));
    on('play', () => player.paused && tv.togglePause());
    on('pause', () => !player.paused && tv.togglePause());
    on('stop', () => tv.stop());
  }

  function mediaMeta() {
    if (!('mediaSession' in navigator) || !tv.current) return;
    const it = tv.current;
    const prog = it.room ? null : tv.mode === 'catchup' ? tv.prog : epg.nowNext(epg.get(it.id)).now;
    try {
      if (it.room) {
        navigator.mediaSession.metadata = new MediaMetadata({ title: it.room.now?.title || it.name, artist: `${it.name} · ${it.room.by}`, album: 'Watch together', artwork: it.logo ? [{ src: it.logo }] : [] });
        return;
      }
      navigator.mediaSession.metadata = new MediaMetadata({
        title: it.tw ? it.tw.title || it.name : prog ? prog[2] : it.name,
        artist: it.name,
        album: it.tw ? 'Livestreams' : tv.mode === 'catchup' ? 'Catch-up' : 'Live TV',
        artwork: it.logo && /^https?:/i.test(it.logo) ? [{ src: it.logo }] : [],
      });
    } catch {
      /* ignore */
    }
  }

  // ---------------------------------------------------------------- player events

  player.addEventListener('state', () => {
    syncBar();
    if (tv.watching && osd.classList.contains('show')) renderBanner();
  });
  player.addEventListener('info', () => {
    syncBar();
    if (tv.watching && osd.classList.contains('show')) renderBanner();
  });
  // Remember channels that needed compatibility mode (or are radio) so they open right next time.
  // In private mode that is only remembered until the app closes.
  const privateModes = new Map();
  function learnMode(id, mode) {
    if (app.private) privateModes.set(`${app.source.id}:${id}`, mode);
    else prefs.setMode(app.source.id, id, mode);
  }
  player.addEventListener('compat', (e) => {
    const { item, info, reason } = e.detail;
    if (!app.source || reason === 'start' || item.room) return;
    learnMode(item.id, reason === 'novideo' && info.videoMode === 'none' ? 'audio' : 'compat');
    if (reason === 'codec' || info.videoMode === 'encode') app.toast(app.private ? 'This channel needed converting to play.' : 'This channel needed converting to play. It will open this way from now on.');
  });
  player.addEventListener('audio-only', (e) => {
    if (app.source && !e.detail.item.room) learnMode(e.detail.item.id, 'audio');
    app.emit('player-render');
  });
  setInterval(() => {
    if (tv.watching && osd.classList.contains('show') && tv.mode === 'catchup') renderBanner();
  }, 1000);
  // A game was found for the channel (banner line, T hint), or the stats panel opened / closed.
  app.on('stats-game', ({ item }) => {
    if (tv.current === item && tv.watching && osd.classList.contains('show')) renderBanner();
    syncBar();
  });
  app.on('stats-toggle', () => syncBar());

  function modeOpts(item) {
    if (item.tw) return { startCompat: false, audioOnly: false };
    const m = prefs.mode(app.source.id, item.id) || privateModes.get(`${app.source.id}:${item.id}`);
    return { startCompat: app.state.settings.compat === 'always' || m === 'compat', audioOnly: m === 'audio' };
  }

  // ---------------------------------------------------------------- controller

  const tv = {
    current: null,
    previous: null,
    list: [],
    watching: false,
    mode: 'live',
    prog: null,

    play(item, list) {
      if (item?.room) return playRoom(item);
      if (!item || !app.source) return;
      if (tv.current && tv.current.id !== item.id && !tv.current.room) tv.previous = tv.current;
      tv.current = item;
      tv.mode = 'live';
      tv.prog = null;
      clearSeek();
      if (list?.length) tv.list = list;
      if (!app.private) {
        const src = app.source.id;
        prefs.pushRecent(src, item.id);
        prefs.setLast(src, { channel: item.id, group: app.liveGroup });
      }
      player.quality = prefs.ui('quality', 'auto');
      player.playLive({ source: app.playSource(item), item, fmt: app.state.settings.liveFormat, ...modeOpts(item) });
      epg.one(item.id).then(() => {
        mediaMeta();
        if (tv.current === item && tv.watching) app.stats.sync();
        if (tv.watching && osd.classList.contains('show')) renderBanner();
      });
      mediaMeta();
      if (tv.watching) tv.banner();
      app.chat.sync();
      syncBar();
      app.emit('channel', item);
    },

    /** Replay a programme from the archive. offset = ms from the programme start. */
    playCatchup(item, prog, offset = 0) {
      if (!item || !prog || !app.source || item.room) return;
      if (tv.current && tv.current.id !== item.id && !tv.current.room) tv.previous = tv.current;
      tv.current = item;
      tv.mode = 'catchup';
      tv.prog = prog;
      clearSeek();
      player.playCatchup({ source: app.playSource(item), item, prog, offset, ...modeOpts(item) });
      mediaMeta();
      app.emit('channel', item);
      if (!tv.watching) tv.enterWatch();
      tv.banner(6000);
    },

    /** Restart the programme that is on now (channels with catch-up). */
    startOver(item = tv.current) {
      if (!item) return;
      if (item.room) return app.toast('A friend\'s picture cannot start over.');
      if (item.tw) return app.toast('Livestreams cannot start over here. Open the channel on twitch.tv (hold OK) to rewind.');
      if (!app.canCatchup(item)) return app.toast('This channel has no catch-up, so it cannot start over.');
      const { now } = epg.nowNext(epg.get(item.id));
      if (!now) return app.toast('No programme information for this channel.');
      tv.playCatchup(item, now, 0);
    },

    goLive() {
      if (tv.current) tv.play(tv.current);
    },

    stop() {
      if (tv.watching) tv.exitWatch();
      if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
      if (tv.current) player.stop();
      tv.current = null;
      tv.mode = 'live';
      tv.prog = null;
      clearSeek();
      app.emit('channel', null);
    },

    reset() {
      tv.stop();
      tv.previous = null;
      tv.list = [];
    },

    /** Re-tune the last watched channel (on launch or when coming back to Live TV). */
    resume() {
      if (tv.current || !app.data.live || !app.source) return false;
      const last = prefs.last(app.source.id);
      const item = last.channel && app.itemById(last.channel);
      if (!item || (item.tw && !item.tw.live)) return false; // Twitch channel went offline
      tv.play(item, app.liveList(last.group || '__all'));
      return true;
    },

    zap(dir) {
      if (tv.current?.room) return app.together.zap(dir);
      const list = tv.list.length ? tv.list : app.liveList('__all');
      if (!list.length) return;
      const i = list.findIndex((x) => x.id === tv.current?.id);
      // Offline Twitch channels can't play: skip over them.
      let next = null;
      for (let n = 1; n <= list.length; n++) {
        const cand = i < 0 ? list[(n - 1) % list.length] : list[(i + dir * n + list.length * n) % list.length];
        if (!cand.tw || cand.tw.live) {
          next = cand;
          break;
        }
      }
      if (next) tv.play(next, list);
    },

    lastChannel() {
      if (tv.previous) tv.play(tv.previous);
    },

    enterWatch() {
      if (!tv.current || tv.watching) return;
      tv.watching = true;
      body.classList.add('mode-watch');
      app.pushLayer(watchLayer, { under: true }); // a pop-up that is open stays over the picture
      app.together?.sync();
      app.chat.sync();
      app.stats.sync();
      app.layoutStage();
      syncBar();
      tv.banner();
    },

    exitWatch() {
      if (!tv.watching) return;
      tv.watching = false;
      overlay?.close();
      body.classList.remove('mode-watch');
      osd.classList.remove('show');
      app.together?.sync();
      app.chat.sync();
      app.popLayer(watchLayer);
      app.layoutStage();
      app.emit('watch-exit');
    },

    showList(opts) {
      if (!tv.watching) return;
      osd.classList.remove('show');
      if (tv.current?.room) return app.together.picker();
      overlay = openChannelOverlay(app, opts);
    },

    banner(ms = 5000) {
      if (!tv.watching || !tv.current) return;
      renderBanner();
      osd.classList.add('show');
      clearTimeout(bannerTimer);
      bannerTimer = setTimeout(() => {
        osd.classList.remove('show');
        expanded = false;
      }, ms);
    },

    /** The shared picture's channel / programme changed (Watch together). */
    refreshBanner() {
      mediaMeta();
      syncBar();
      if (tv.watching && osd.classList.contains('show')) renderBanner();
    },

    syncBar() {
      syncBar();
    },

    /** → / i: show the banner, press again for the description and what's on later. */
    info() {
      if (osd.classList.contains('show')) expanded = !expanded;
      tv.banner(expanded ? 12000 : 6000);
    },

    /** Twitch chat beside the video (remembered). */
    toggleChat() {
      if (!tv.current?.tw) return app.toast('Chat is available on livestreams.');
      if (!tv.current.tw.live) return app.toast('The channel is offline.');
      const on = !app.chat.open;
      prefs.setUi('chat', on);
      if (on && app.together?.panelShown) app.together.togglePanel(false); // one side panel at a time
      app.chat.sync();
      syncBar();
      if (tv.watching) tv.banner(3000);
    },

    toggleFav(item = tv.current) {
      if (!item) return;
      if (item.room) return app.toast(`This is ${item.room.by}'s picture, so it can't be a favorite.`);
      const on = prefs.toggleFav(app.source.id, item.id);
      // A channel from Twitch's top list joins your Livestreams too, so the favorite stays when it drops out of the top.
      if (on && item.tw?.top) {
        app.twitch.add(item.tw.login).catch(() => {});
        app.toast(`Added "${item.name}" to Favorites and to your Livestreams`);
      } else app.toast(on ? `Added "${item.name}" to Favorites` : `Removed "${item.name}" from Favorites`);
      app.emit('favs');
      if (tv.watching) tv.banner();
    },

    togglePause() {
      if (!player.active) return;
      player.togglePause();
      syncBar();
      if (tv.watching) tv.banner(player.paused ? 600000 : 3000);
      else app.toast(player.paused ? 'Paused' : 'Playing');
    },

    seekBy(delta) {
      if (tv.mode !== 'catchup' || !tv.prog) return;
      const dur = tv.prog[1] - tv.prog[0];
      seekTarget = Math.max(0, Math.min(dur - 60e3, (seekTarget ?? player.position()) + delta));
      tv.banner(5000);
      clearTimeout(seekTimer);
      seekTimer = setTimeout(() => {
        const t = seekTarget;
        seekTarget = null;
        if (t != null) player.seek(t);
      }, 900);
    },

    seekTo(offset) {
      clearSeek();
      player.seek(offset);
      tv.banner(4000);
    },

    cycleAspect() {
      const cur = prefs.ui('aspect', 'contain');
      const i = (ASPECTS.findIndex((a) => a[0] === cur) + 1) % ASPECTS.length;
      tv.applyAspect(ASPECTS[i][0]);
      prefs.setUi('aspect', ASPECTS[i][0]);
      app.toast(`Picture: ${ASPECTS[i][1]}`);
    },

    applyAspect(value) {
      video.style.objectFit = ASPECTS.some((a) => a[0] === value) ? value : 'contain';
    },

    async togglePip() {
      try {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else if (tv.current) {
          if (!video.videoWidth) return app.toast('There is no picture to show in a floating window.');
          await video.requestPictureInPicture();
          if (tv.watching) tv.exitWatch();
        }
      } catch (err) {
        console.warn('PiP failed', err?.name, err?.message);
        app.toast('Picture-in-picture is not available right now.', { error: true });
      }
    },

    cycleSleep() {
      const left = sleepAt ? (sleepAt - Date.now()) / 60e3 : 0;
      tv.setSleep(SLEEP_STEPS.find((m) => m > left + 1));
    },

    /** Stop playing after this many minutes (none: never). */
    setSleep(next) {
      clearTimeout(sleepTimer);
      clearTimeout(sleepWarn);
      if (!next || !tv.current) {
        sleepAt = 0;
        app.toast('Sleep timer off');
      } else {
        sleepAt = Date.now() + next * 60e3;
        sleepWarn = setTimeout(() => app.toast(`Playback stops in 1 minute (sleep timer). ${isTV ? 'Hold OK' : 'Press S'} to add time.`, { ms: 8000 }), (next - 1) * 60e3);
        sleepTimer = setTimeout(() => {
          sleepAt = 0;
          tv.stop();
          app.toast('Sleep timer: playback stopped');
        }, next * 60e3);
        app.toast(`Sleep timer: ${fmtMinutes(next * 60e3)}`);
      }
      if (tv.watching) tv.banner();
    },

    sleepSteps: SLEEP_STEPS,

    get aspectLabel() {
      return ASPECTS.find((a) => a[0] === prefs.ui('aspect', 'contain'))?.[1] || ASPECTS[0][1];
    },

    get sleepAt() {
      return sleepAt;
    },

    get numberPending() {
      return !!numBuf;
    },

    digit(d) {
      numBuf = (numBuf + d).slice(0, 5);
      numEl.textContent = numBuf;
      numEl.classList.add('show');
      clearTimeout(numTimer);
      numTimer = setTimeout(() => tv.commitNumber(), 1500);
    },

    commitNumber() {
      clearTimeout(numTimer);
      const n = Number(numBuf);
      numBuf = '';
      numEl.classList.remove('show');
      const all = app.liveList('__all');
      const item = all.find((x) => x.num === n);
      if (!item) return app.toast(`Channel ${n} not found`);
      tv.play(item, all);
      app.emit('jump', item);
    },
  };

  /** A friend's picture in a Watch together room (a WebRTC stream, not a channel of ours). */
  function playRoom(item) {
    if (tv.current && !tv.current.room) tv.previous = tv.current;
    tv.current = item;
    tv.mode = 'live';
    tv.prog = null;
    clearSeek();
    player.playStream({ item, stream: item.room.stream });
    mediaMeta();
    if (tv.watching) tv.banner();
    app.chat.sync();
    syncBar();
    app.emit('channel', item);
  }

  function clearSeek() {
    clearTimeout(seekTimer);
    seekTarget = null;
  }

  tv.applyAspect(prefs.ui('aspect', 'contain'));
  return tv;
}
