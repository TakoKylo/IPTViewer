// Pop-up menus and dialogs: channel options, programme details, catch-up list,
// reminders, group manager and the shortcut help.
import { openMenu } from './menu.js';
import { prefs } from './prefs.js';
import { api } from './api.js';
import * as epg from './epgcache.js';
import { h, icon, fmtTime, fmtDay, fmtMinutes, isTV } from './util.js';
import { KEYS } from './keys.js';

export function createActions(app) {
  const src = () => app.source.id;
  const hasCatchup = (it) => app.canCatchup(it);
  const tv = () => app.tv;

  function replayCurrent(item) {
    const t = tv();
    if (t.current?.id !== item.id) return;
    if (t.mode === 'catchup') t.playCatchup(item, t.prog, app.player.position());
    else t.play(item);
  }

  /** Options for a Twitch channel. */
  function twitchMenu(item, { list = null, favMove = false } = {}) {
    const t = tv();
    const tw = item.tw;
    const fav = prefs.isFav(src(), item.id);
    const playing = t.current?.id === item.id;
    const items = [];
    if (tw.live) {
      items.push({
        label: playing ? 'Watch full screen' : 'Watch',
        icon: 'play',
        action: () => {
          if (!playing) t.play(item, list);
          t.enterWatch();
        },
      });
    } else items.push({ label: 'Offline right now', icon: 'play', disabled: true });
    items.push({ label: fav ? 'Remove from Favorites' : 'Add to Favorites', icon: fav ? 'starOutline' : 'star', action: () => t.toggleFav(item) });
    if (favMove && fav) items.push({ label: 'Move in Favorites', sub: 'Use ↑ ↓, then OK', icon: 'move', action: () => app.emit('fav-move', item) });
    if (playing && tw.live) {
      items.push({ label: app.chat.open ? 'Hide chat' : 'Show chat', sub: `Read-only chat beside the video${isTV ? '' : ' (T)'}`, icon: 'chat', action: () => { if (!t.watching) t.enterWatch(); t.toggleChat(); } });
      if (app.player.levels().length > 1) items.push({ label: 'Quality', sub: qualityLabel(), icon: 'quality', action: () => qualityMenu() });
    }
    if (app.native) items.push({ label: 'Open on twitch.tv', sub: 'In the Web section: chat, rewind, follow', icon: 'globe', action: () => app.openWeb(`https://www.twitch.tv/${tw.login}`) });
    if (!isTV) items.push({ label: 'Copy channel link', icon: 'copy', action: () => app.copyLink(item) });
    items.push(...watchItems(item));
    if (tw.top) {
      items.push({
        label: 'Add to Livestreams',
        sub: 'Keep it in your list, live or not',
        icon: 'plus',
        action: async () => {
          try {
            await app.twitch.add(tw.login);
            app.toast(`Added ${item.name} to Livestreams`);
          } catch (err) {
            app.toast(err.message, { error: true });
          }
        },
      });
    }
    if (tw.added) {
      items.push({
        label: 'Remove from Livestreams',
        sub: tw.followed ? 'It stays in the list while you follow it' : null,
        icon: 'trash',
        action: async () => {
          try {
            await app.twitch.remove(tw.login);
            app.toast(`Removed ${item.name}`);
          } catch (err) {
            app.toast(err.message, { error: true });
          }
        },
      });
    }
    if (app.state.vlc && tw.live) items.push({ label: 'Open in VLC', icon: 'external', action: () => app.openExternal({ id: item.id, title: item.name }) });
    openMenu(app, {
      title: item.name,
      subtitle: tw.live ? [tw.top ? 'Top live on Twitch' : '', tw.game, tw.title].filter(Boolean).join(' · ') : 'Twitch · offline',
      side: true,
      items,
    });
  }

  /** On the TV, things the PC has buttons and keys for in full screen: they are in the menu of the channel that plays. */
  function watchItems(item) {
    const t = tv();
    if (!isTV || !t.watching || t.current?.id !== item.id) return [];
    const { player } = app;
    return [
      ...(app.together?.inRoom ? talkItems() : []),
      { label: player.paused ? 'Resume' : 'Pause', icon: player.paused ? 'play' : 'pause', disabled: !player.paused && !player.cur?.ok, action: () => t.togglePause() },
      t.mode === 'catchup' && { label: 'Back to live TV', icon: 'tv', action: () => t.goLive() },
      t.previous && { label: 'Previous channel', sub: t.previous.name, icon: 'prev', action: () => t.lastChannel() },
      { label: 'Picture size', sub: t.aspectLabel, icon: 'aspect', action: () => t.cycleAspect() },
      { label: 'Sleep timer', sub: t.sleepAt ? `Stops in ${fmtMinutes(t.sleepAt - Date.now())}` : 'Off', icon: 'moon', action: () => sleepMenu() },
      app.native.info.pip && { label: 'Picture-in-picture', sub: 'Keep watching in a corner of the TV', icon: 'pip', action: () => t.togglePip() },
      { label: 'TV Guide', icon: 'guide', action: () => { t.exitWatch(); app.showView('guide'); } },
    ].filter(Boolean);
  }

  function sleepMenu() {
    const t = tv();
    openMenu(app, {
      title: 'Sleep timer',
      subtitle: 'Stops playing after',
      side: true,
      items: [
        ...t.sleepSteps.map((m) => ({ label: fmtMinutes(m * 60e3), icon: 'moon', action: () => t.setSleep(m) })),
        { label: 'Off', icon: 'close', action: () => t.setSleep() },
      ],
    });
  }

  function qualityLabel() {
    const lv = app.player.level;
    if (lv === 'auto' || lv == null) return 'Automatic';
    return app.player.levels().find((l) => l.index === lv)?.label || 'Fixed';
  }

  /** Pick the stream quality (HLS streams with several qualities, e.g. Twitch). */
  function qualityMenu() {
    const levels = app.player.levels();
    if (levels.length < 2) return app.toast('This channel has only one quality.');
    const cur = app.player.level;
    const choose = (value, height, label) => {
      app.player.setLevel(value);
      prefs.setUi('quality', height);
      app.toast(`Quality: ${label}`);
    };
    openMenu(app, {
      title: 'Quality',
      subtitle: 'Your choice is remembered for other channels',
      side: true,
      items: [
        { label: 'Automatic', sub: 'Adjusts to your connection', icon: cur === 'auto' ? 'check' : 'blank', action: () => choose('auto', 'auto', 'Automatic') },
        ...levels.map((l) => ({ label: l.label, icon: cur === l.index ? 'check' : 'blank', right: l.bitrate ? `${(l.bitrate / 1e6).toFixed(1)} Mb/s` : '', action: () => choose(l.index, l.height, l.label) })),
      ],
    });
  }

  /** In a Watch together room: reactions, chat and microphone. */
  function talkItems() {
    const w = app.together;
    return [
      { label: 'React', sub: 'Everyone sees it over the picture', icon: 'smile', action: () => w.reactMenu() },
      ...(isTV ? [{ label: 'Write a message', sub: 'In the room\'s chat', icon: 'send', action: () => { w.togglePanel(true); w.focusInput(); } }] : []),
      { label: w.panelShown ? 'Hide people and chat' : 'Show people and chat', icon: 'chat', action: () => w.togglePanel(!w.panelShown) },
      { label: w.micOn ? 'Mute my microphone' : 'Talk (microphone on)', icon: w.micOn ? 'micOff' : 'mic', action: () => w.toggleMic() },
    ];
  }

  /** Hold OK on a friend's picture (Watch together). */
  function roomMenu(item) {
    const w = app.together;
    const t = tv();
    const n = item.room.now;
    openMenu(app, {
      title: item.name,
      subtitle: `Shared by ${item.room.by}${n?.title ? ` · ${n.title}` : ''}`,
      side: true,
      items: [
        { label: 'Change channel', sub: `Plays on ${item.room.by}'s app for everyone`, icon: 'list', action: () => w.picker() },
        ...talkItems(),
        { label: 'Watch together page', sub: 'Room code, people and settings', icon: 'users', action: () => { t.exitWatch(); app.showView('together'); } },
        { label: 'Stop watching', sub: 'You stay in the room', icon: 'close', action: () => t.stop() },
        { label: 'Leave the room', icon: 'leave', action: () => w.leave() },
      ],
    });
  }

  /** Options for a channel (hold OK / right-click). */
  function channelMenu(item, opts = {}) {
    if (item.room) return roomMenu(item);
    if (item.tw) return twitchMenu(item, opts);
    const { list = null, favMove = false } = opts;
    const t = tv();
    const fav = prefs.isFav(src(), item.id);
    const { now } = epg.nowNext(epg.get(item.id));
    const mode = prefs.mode(src(), item.id);
    const playing = t.current?.id === item.id && t.mode === 'live';
    const items = [
      {
        label: playing ? 'Watch full screen' : 'Watch',
        icon: 'play',
        action: () => {
          if (!playing) t.play(item, list);
          t.enterWatch();
        },
      },
      { label: fav ? 'Remove from Favorites' : 'Add to Favorites', icon: fav ? 'starOutline' : 'star', action: () => t.toggleFav(item) },
    ];
    if (favMove && fav) items.push({ label: 'Move in Favorites', sub: 'Use ↑ ↓, then OK', icon: 'move', action: () => app.emit('fav-move', item) });
    if (hasCatchup(item)) {
      if (now) items.push({ label: 'Start over', sub: now[2], icon: 'restart', action: () => t.startOver(item) });
      items.push({ label: 'Catch-up', sub: `Programmes from the last ${item.arch} day${item.arch > 1 ? 's' : ''}`, icon: 'history', action: () => catchupMenu(item) });
    }
    if (app.state.ffmpeg && app.state.settings.compat !== 'off') {
      const on = mode === 'compat';
      items.push({
        label: on ? 'Stop converting this channel' : 'Always convert this channel',
        sub: on ? 'Play it directly again' : 'Fixes missing sound or picture (uses more CPU)',
        icon: 'convert',
        action: () => {
          prefs.setMode(src(), item.id, on ? null : 'compat');
          app.toast(on ? `"${item.name}" will play directly` : `"${item.name}" will be converted with ffmpeg`);
          replayCurrent(item);
        },
      });
    }
    if (t.current?.id === item.id && app.player.levels().length > 1) items.push({ label: 'Quality', sub: qualityLabel(), icon: 'quality', action: () => qualityMenu() });
    const game = app.stats.gameFor(item);
    if (isTV && app.stats.open && playing) {
      items.push({ label: 'Next page of game stats', sub: 'After the last page they close', icon: 'stats', action: () => app.stats.toggle() });
    } else if (isTV && game && playing) {
      items.push({ label: 'Show game stats', sub: `${game.leagueName}: ${game.name}`, icon: 'stats', action: () => { if (!t.watching) t.enterWatch(); app.stats.toggle(); } });
    }
    items.push({
      label: isTV ? 'Pick a game for the stats' : 'Game stats',
      sub: game ? `${game.leagueName}: ${game.name}` : 'Pick the game this channel is showing',
      icon: 'stats',
      action: () => app.stats.menu(item),
    });
    if (!isTV) items.push({ label: 'Copy stream link', icon: 'copy', action: () => app.copyLink(item) });
    items.push(...watchItems(item));
    if (app.state.vlc) items.push({ label: 'Open in VLC', icon: 'external', action: () => app.openExternal({ id: item.id, title: item.name }) });
    openMenu(app, {
      title: item.name,
      subtitle: now ? `Now: ${now[2]}` : `Channel ${item.num ?? ''}`.trim(),
      side: true,
      items,
    });
  }

  /** Details for a programme in the guide, with what you can do with it. */
  function programmeMenu(item, prog) {
    const t = tv();
    const now = Date.now();
    const live = prog[0] <= now && prog[1] > now;
    const future = prog[0] > now;
    const replayable = hasCatchup(item) && prog[0] >= now - item.arch * 86400e3 && !future;
    const items = [];
    if (live) {
      items.push({ label: 'Watch live', icon: 'play', action: () => { t.play(item); t.enterWatch(); } });
      if (replayable) items.push({ label: 'Start over', sub: 'Watch from the beginning', icon: 'restart', action: () => t.playCatchup(item, prog, 0) });
    } else if (future) {
      const r = { src: src(), id: item.id, start: prog[0], end: prog[1], title: prog[2], name: item.name };
      const set = prefs.hasReminder(r.src, r.id, r.start);
      items.push({
        label: set ? 'Cancel reminder' : 'Remind me',
        sub: set ? null : 'You\'ll get a pop-up when it starts',
        icon: 'bell',
        action: () => {
          const on = prefs.toggleReminder(r);
          app.toast(on ? `Reminder set for ${fmtDay(r.start)} ${fmtTime(r.start)}` : 'Reminder cancelled');
          app.emit('reminders');
        },
      });
      items.push({ label: 'Watch this channel now', icon: 'play', action: () => t.play(item) });
    } else {
      if (replayable) items.push({ label: 'Watch from the start', sub: 'Catch-up', icon: 'history', action: () => t.playCatchup(item, prog, 0) });
      else items.push({ label: hasCatchup(item) ? 'Too old to replay' : 'This channel has no catch-up', icon: 'history', disabled: true });
      items.push({ label: 'Watch this channel live', icon: 'play', action: () => t.play(item) });
    }
    openMenu(app, {
      title: prog[2],
      subtitle: `${item.name} · ${fmtDay(prog[0])} ${fmtTime(prog[0])} – ${fmtTime(prog[1])} · ${fmtMinutes(prog[1] - prog[0])}`,
      text: prog[3] || '',
      wide: true,
      items,
    });
  }

  /** Past programmes of a channel that can be replayed. */
  function catchupMenu(item) {
    if (item?.room) return;
    if (!hasCatchup(item)) return app.toast('This channel has no catch-up.');
    const t = tv();
    const items = api.archive(src(), item.id).then(({ list }) => {
      const out = [];
      let day = null;
      const now = Date.now();
      for (const p of list) {
        const d = fmtDay(p[0]);
        if (d !== day) {
          day = d;
          out.push({ header: true, label: d });
        }
        const onNow = p[1] > now;
        out.push({
          label: p[2],
          sub: `${fmtTime(p[0])} – ${fmtTime(p[1])}${onNow ? ' · on now, start over' : ''}`,
          icon: onNow ? 'restart' : 'history',
          right: fmtMinutes(p[1] - p[0]),
          action: () => t.playCatchup(item, p, 0),
        });
      }
      return out;
    });
    openMenu(app, { title: `Catch-up: ${item.name}`, subtitle: `Last ${item.arch} day${item.arch > 1 ? 's' : ''}`, wide: true, items, empty: 'No programmes available to replay.' });
  }

  // ---------------------------------------------------------------- reminders

  function checkReminders() {
    const now = Date.now();
    for (const r of [...prefs.reminders()]) {
      if (r.start + 15 * 60e3 < now) {
        prefs.removeReminder(r);
        continue;
      }
      if (r.start - 60e3 > now || r.src !== app.source?.id || !app.data.live) continue;
      prefs.removeReminder(r);
      app.emit('reminders');
      const item = app.itemById(r.id);
      openMenu(app, {
        title: r.title,
        subtitle: `${r.start > now ? 'Starting soon' : 'Starting now'} on ${r.name} · ${fmtTime(r.start)}`,
        items: [
          {
            label: 'Watch now',
            icon: 'play',
            disabled: !item,
            action: () => {
              if (['web', 'youtube'].includes(app.viewId)) app.showView('live'); // channels don't play there
              tv().play(item);
              tv().enterWatch();
            },
          },
          { label: 'Dismiss', icon: 'back' },
        ],
        timeout: 90000,
      });
    }
  }
  setInterval(checkReminders, 15000);

  // ---------------------------------------------------------------- help

  function help() {
    const items = [];
    for (const [section, keys] of KEYS) {
      items.push({ header: true, label: section });
      for (const [k, d] of keys) items.push({ label: d, right: k, static: true });
    }
    openMenu(app, { title: isTV ? 'Remote and keyboard' : 'Keyboard & remote shortcuts', wide: true, items });
  }

  // ---------------------------------------------------------------- privacy

  /** Choose what to clear: what you watched, what you browsed, or everything. */
  function clearHistoryMenu() {
    const run = async (what, text) => {
      try {
        await app.clearHistory(what);
        app.toast(text);
      } catch (err) {
        app.toast(err.message || 'Could not clear the history', { error: true });
      }
    };
    const items = [{
      label: 'Clear watch history',
      sub: 'Recently watched channels, the last channel and the previous channel',
      icon: 'history',
      action: () => run({ watch: true }, 'Watch history cleared'),
    }];
    if (app.native) {
      items.push({
        label: 'Clear web history',
        sub: 'The open page, back / forward and cached files. You stay signed in to websites.',
        icon: 'globe',
        action: () => run({ web: true }, 'Web history cleared'),
      }, {
        label: 'Clear everything',
        sub: 'Both of the above, plus website cookies and logins',
        icon: 'trash',
        danger: true,
        action: async () => {
          const ok = await app.confirm({
            title: 'Clear everything?',
            text: 'This clears what you watched and browsed, and signs you out of websites in the Web section. Favorites, bookmarks, reminders and settings stay.',
            ok: 'Clear',
            danger: true,
          });
          if (ok) run({ watch: true, web: true, cookies: true }, 'History cleared');
        },
      });
    }
    openMenu(app, { title: 'Clear history', subtitle: 'Favorites, bookmarks, reminders and settings are kept', items });
  }

  // ---------------------------------------------------------------- groups

  /** Show/hide and reorder the playlist's groups. */
  function manageGroups() {
    const d = app.data.live;
    if (!d) return app.toast('Open Live TV first so the channel list is loaded.');
    const s = src();
    const hidden = new Set(prefs.hiddenGroups(s));
    const order = new Map(prefs.groupOrder(s).map((id, i) => [id, i]));
    const cats = app.allCategories();
    let groups = cats
      .filter((c) => app.groupCount(c.id))
      .map((c, i) => ({ ...c, key: order.has(c.id) ? order.get(c.id) : c.id === '__twitch' ? -1 : 1e6 + i }))
      .sort((a, b) => a.key - b.key);
    const orig = new Map(cats.map((c, i) => [c.id, i]));
    let cursor = 0;
    let moving = false;
    const list = h('div', { class: 'menu-list groups-list' });
    const counter = h('span');
    const top = h('div', { class: 'menu-tools' },
      h('button', { class: 'btn small', text: 'Show all', onclick: () => { hidden.clear(); paint(); } }),
      h('button', { class: 'btn small', text: 'Hide all', onclick: () => { groups.forEach((g) => hidden.add(g.id)); paint(); } }),
      h('button', { class: 'btn small', text: 'Original order', onclick: () => { groups.sort((a, b) => orig.get(a.id) - orig.get(b.id)); paint(); } }),
      counter);
    const box = h('div', { class: 'menu wide' },
      h('div', { class: 'menu-title', text: 'Manage groups' }),
      h('div', { class: 'menu-sub', text: isTV ? 'OK shows or hides a group · hold OK to move it · Back saves' : 'OK shows or hides a group · hold OK (or drag ⇅) to move it · Esc saves' }),
      top, list);
    const el = h('div', { class: 'layer menu-wrap' }, box);

    function row(g, i) {
      const n = h('div', { class: `menu-item group-item${hidden.has(g.id) ? ' off' : ''}${i === cursor ? ' focus' : ''}${moving && i === cursor ? ' moving' : ''}` },
        h('span', { class: 'mi-icon', html: icon(hidden.has(g.id) ? 'eyeOff' : 'eye') }),
        h('span', { class: 'mi-main' }, h('span', { class: 'mi-label', text: g.name })),
        h('span', { class: 'mi-right', text: String(app.groupCount(g.id)) }),
        h('span', { class: 'mi-move', html: icon('move'), title: 'Drag to move' }));
      n.addEventListener('click', (e) => {
        cursor = i;
        if (e.target.closest('.mi-move')) return;
        toggle();
      });
      n.draggable = true;
      n.addEventListener('dragstart', (e) => {
        cursor = i;
        e.dataTransfer.effectAllowed = 'move';
      });
      n.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (i !== cursor) {
          const [g2] = groups.splice(cursor, 1);
          groups.splice(i, 0, g2);
          cursor = i;
          paint();
        }
      });
      return n;
    }

    function paint() {
      list.replaceChildren(...groups.map(row));
      counter.textContent = `${groups.length - groups.filter((g) => hidden.has(g.id)).length} of ${groups.length} shown`;
      list.children[cursor]?.scrollIntoView({ block: 'nearest' });
    }

    function toggle() {
      const g = groups[cursor];
      if (!g) return;
      if (hidden.has(g.id)) hidden.delete(g.id);
      else hidden.add(g.id);
      paint();
    }

    function move(dir) {
      const n = Math.max(0, Math.min(groups.length - 1, cursor + dir));
      if (moving && n !== cursor) {
        const [g] = groups.splice(cursor, 1);
        groups.splice(n, 0, g);
      }
      cursor = n;
      paint();
    }

    const layer = {
      el,
      longPress: true,
      onKey(e) {
        switch (e.key) {
          case 'ArrowUp': move(-1); break;
          case 'ArrowDown': move(1); break;
          case 'PageUp': case 'ChannelUp': move(-10); break;
          case 'PageDown': case 'ChannelDown': move(10); break;
          case 'Enter':
            if (moving) moving = false;
            else toggle();
            paint();
            break;
          case 'EnterLong':
            moving = !moving;
            paint();
            break;
          case 'Escape': case 'Backspace': case 'GoBack':
            if (moving) {
              moving = false;
              paint();
            } else app.popLayer(layer);
            break;
          default:
        }
        return true;
      },
      onClose() {
        prefs.setHiddenGroups(s, [...hidden]);
        prefs.setGroupOrder(s, groups.map((g) => g.id));
        app.groupsChanged();
        app.toast('Groups saved');
      },
    };
    el.addEventListener('click', (e) => {
      if (e.target === el) app.popLayer(layer);
    });
    app.pushLayer(layer);
    paint();
  }

  return { channelMenu, programmeMenu, catchupMenu, qualityMenu, help, manageGroups, checkReminders, clearHistoryMenu };
}
