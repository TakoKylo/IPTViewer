// Live TV: groups | channels | preview + programme info.
import { h, icon, logoBox, setLogo, fmtTime, fmtDay, fmtMinutes, debounce, matcher, isTV } from '../util.js';
import { VGrid } from '../vgrid.js';
import { prefs } from '../prefs.js';
import { api } from '../api.js';
import * as epg from '../epgcache.js';
import { twLine, twStats, viewers, langName } from '../twitch.js';

const FAV_EMPTY = `No favorites yet. Hold OK${isTV ? '' : ' (Enter)'} on a channel${isTV ? '' : ', or right-click it,'} and choose "Add to Favorites".`;

export function liveView(app) {
  const tv = app.tv;
  let root;
  let gGrid;
  let cGrid;
  let infoEl;
  let titleEl;
  let searchInput;
  let groupInput; // filters the group list
  let gQuery = '';
  let groups = [];
  let list = []; // channels, or search results (may contain { _header } rows)
  let progs = []; // search results: programme matched for list[i], or null
  let groupId = null;
  let zone = 'channels';
  let query = '';
  let searchSeq = 0;
  let moving = null; // favorite being moved
  let defaultGroup = false; // the group was picked by the app (not by you): it may switch to Livestreams once they load
  let tick = null;
  const offs = [];

  const src = () => app.source.id;
  const isHeader = (i) => !!list[i]?._header;
  /** A group's channels; Livestreams gets headers between your channels and Twitch's top list. */
  const groupList = (id) => {
    const items = app.liveList(id);
    if (id !== '__twitch') return items;
    const top = items.filter((it) => it.tw?.top);
    if (!top.length) return items;
    const own = items.filter((it) => !it.tw?.top);
    const lang = app.twitch.topLang ? ` · ${langName(app.twitch.topLang)}` : '';
    return [...(own.length ? [{ _header: 'Your channels' }, ...own] : []), { _header: `Top ${top.length} live on Twitch${lang}` }, ...top];
  };
  /** The groups, filtered by the group search. */
  // No playlist yet: the last row of the groups leads to Settings to add one.
  const ADD = { id: '__add', name: 'Add an IPTV playlist', icon: 'plus', count: '' };
  const visibleGroups = () => {
    const all = app.liveGroups();
    if (!app.hasPlaylist) all.push(ADD);
    if (!gQuery) return all;
    const match = matcher(gQuery);
    return all.filter((g) => match(g.name));
  };
  const noGroups = () => (gQuery ? `No groups match "${gQuery}"` : '');
  /** The list without header rows (for zapping and menus). */
  const channelsOnly = () => list.filter((x) => !x._header);
  const catchup = (it) => app.canCatchup(it);

  function setZone(z) {
    zone = z;
    gGrid?.setFocused(z === 'groups');
    cGrid?.setFocused(z === 'channels');
  }
  /** An empty list has nothing to highlight: the keys go to the groups, or stay in the search box. */
  function leaveEmpty() {
    if (zone !== 'channels' || list.length) return;
    if (query) searchInput.focus();
    else setZone('groups');
  }

  // ---------------------------------------------------------------- rows

  function createGroupRow() {
    const n = h('div', { class: 'row grp-row' });
    n._icon = h('span', { class: 'grp-icon' });
    n._name = h('span', { class: 'grp-name ellipsis' });
    n._count = h('span', { class: 'grp-count' });
    n.append(n._icon, n._name, n._count);
    return n;
  }

  function renderGroup(i, n) {
    const g = groups[i];
    n._icon.innerHTML = g.icon ? icon(g.icon) : '';
    n._icon.style.display = g.icon ? '' : 'none';
    n._name.textContent = g.name;
    n._count.textContent = g.count;
    n.classList.toggle('selected', g.id === groupId && !query);
    n.classList.toggle('add-row', g.id === ADD.id);
  }

  function createChannelRow() {
    const n = h('div', { class: 'row ch-row' });
    n._num = h('span', { class: 'ch-num' });
    n._logo = logoBox();
    n._name = h('span', { class: 'ch-name ellipsis' });
    n._t = h('span', { class: 't ellipsis' });
    n._fill = h('b');
    n._bar = h('span', { class: 'bar' }, n._fill);
    n._flags = h('span', { class: 'ch-flags' });
    n.append(n._num, n._logo, h('span', { class: 'ch-main' }, n._name, h('span', { class: 'ch-now' }, n._t, n._bar)), n._flags);
    return n;
  }

  function renderChannel(i, n) {
    const it = list[i];
    if (!it) return;
    n.classList.toggle('list-hdr', !!it._header);
    if (it._header) {
      n._name.textContent = it._header;
      return;
    }
    n.classList.toggle('moving', it.id === moving);
    n._num.textContent = it.num ?? '';
    setLogo(n._logo, it.logo, it.name);
    n._name.textContent = it.name;
    n.classList.toggle('offline', !!it.tw && !it.tw.live);
    if (it.tw) {
      n._t.textContent = twLine(it);
      n._bar.style.visibility = 'hidden';
      const playing = tv.current?.id === it.id;
      n._flags.innerHTML = (playing ? '<span class="eq"><i></i><i></i><i></i></span>' : '')
        + (it.tw.live ? `<span class="live-pill">${viewers(it.tw.viewers)}</span>` : '')
        + (prefs.isFav(src(), it.id) ? `<span class="fav-star">${icon('star')}</span>` : '');
      return;
    }
    const match = progs[i];
    let p;
    if (match) {
      p = match;
      const live = p[0] <= Date.now() && p[1] > Date.now();
      n._t.textContent = `${live ? 'Now' : `${fmtDay(p[0]) === 'Today' ? '' : `${fmtDay(p[0])} `}${fmtTime(p[0])}`} · ${p[2]}`;
      if (!live) p = null;
    } else {
      const progsOf = epg.get(it.id);
      if (!progsOf) epg.want([it.id]);
      p = epg.nowNext(progsOf).now;
      n._t.textContent = p ? p[2] : '';
    }
    n._bar.style.visibility = p ? '' : 'hidden';
    n._fill.style.width = `${epg.pct(p)}%`;
    const playing = tv.current?.id === it.id;
    const fav = prefs.isFav(src(), it.id);
    n._flags.innerHTML = (playing ? '<span class="eq"><i></i><i></i><i></i></span>' : '')
      + (catchup(it) ? `<span class="cu-flag" title="Catch-up">${icon('history')}</span>` : '')
      + (fav ? `<span class="fav-star">${icon('star')}</span>` : '');
  }

  // ---------------------------------------------------------------- info panel

  function showInfo(i) {
    if (!infoEl) return;
    const it = list[i];
    if (!it || it._header) {
      infoEl.replaceChildren();
      return;
    }
    if (it.tw) {
      showTwitch(it);
      return;
    }
    const progsOf = epg.get(it.id);
    if (!progsOf || !progsOf.length) fetchOne(it.id);
    const box = logoBox();
    setLogo(box, it.logo, it.name);
    const head = h('div', { class: 'prog-chan' }, box, h('span', { class: 'ellipsis', text: `${it.num ?? ''}  ${it.name}` }),
      catchup(it) ? h('span', { class: 'badge soft', title: 'Hold OK for catch-up and start over', html: `${icon('history')} Catch-up` }) : null);
    const match = progs[i];
    if (match && match[0] > Date.now()) {
      infoEl.replaceChildren(...[head,
        h('div', { class: 'prog-title', text: match[2] }),
        h('div', { class: 'prog-time' }, h('span', { class: 'badge soft', text: fmtDay(match[0]) }), h('span', { text: `${fmtTime(match[0])} – ${fmtTime(match[1])}` }), h('span', { class: 'dim', text: fmtMinutes(match[1] - match[0]) })),
        match[3] ? h('div', { class: 'prog-desc', text: match[3] }) : null,
        h('div', { class: 'dim', text: 'Press OK to set a reminder or watch the channel.' })].filter(Boolean));
      return;
    }
    const { now, next, later } = epg.nowNext(progsOf);
    if (!now && !next) {
      infoEl.replaceChildren(head, h('div', { class: 'prog-title muted', text: progsOf ? 'No programme information' : 'Loading guide…' }));
      return;
    }
    const kids = [head];
    if (now) {
      kids.push(
        h('div', { class: 'prog-title', text: now[2] }),
        h('div', { class: 'prog-time' },
          h('span', { class: 'badge', text: 'Now' }),
          h('span', { text: `${fmtTime(now[0])} – ${fmtTime(now[1])}` }),
          h('span', { class: 'bar' }, h('b', { style: { width: `${epg.pct(now)}%` } })),
          h('span', { class: 'dim', text: `${fmtMinutes(now[1] - Date.now())} left` })),
      );
      if (now[3]) kids.push(h('div', { class: 'prog-desc', text: now[3] }));
    }
    const upcoming = [next, ...(later || [])].filter(Boolean).slice(0, now ? 3 : 4);
    if (upcoming.length) {
      kids.push(h('div', { class: 'upnext' }, upcoming.map((p) => h('div', { class: 'upnext-row' },
        h('b', { text: fmtTime(p[0]) }),
        h('span', { class: 'ellipsis', text: p[2] }),
        prefs.hasReminder(src(), it.id, p[0]) ? h('span', { class: 'bell', html: icon('bell') }) : null))));
    }
    infoEl.replaceChildren(...kids);
  }

  function showTwitch(it) {
    const t = it.tw;
    const box = logoBox();
    setLogo(box, it.logo, it.name);
    const head = h('div', { class: 'prog-chan' }, box, h('span', { class: 'ellipsis', text: it.name }),
      h('span', { class: `badge${t.live ? '' : ' soft'}`, text: t.live ? 'Live on Twitch' : 'Offline' }));
    if (!t.live) {
      infoEl.replaceChildren(head,
        h('div', { class: 'prog-title muted', text: t.missing ? 'This channel was not found on Twitch.' : `${it.name} is offline right now.` }),
        h('div', { class: 'dim', text: 'It moves to the top of Livestreams when it goes live.' }));
      return;
    }
    infoEl.replaceChildren(...[head,
      h('div', { class: 'prog-title', text: t.title || it.name }),
      h('div', { class: 'prog-time' }, t.game ? h('span', { class: 'badge soft', text: t.game }) : null, h('span', { class: 'dim', text: twStats(it) })),
      h('div', { class: 'dim', text: isTV ? 'OK to watch · hold OK for chat, quality and more' : 'OK to watch · in full screen, T shows the chat · hold OK for options' })].filter(Boolean));
  }

  // Ask for a single channel's guide only once the cursor settles (avoids a request per keypress).
  const fetchOne = debounce((id) => {
    if (list[cGrid?.cursor]?.id === id) epg.one(id);
  }, 350);

  // ---------------------------------------------------------------- data

  function setList(next, nextProgs, opts) {
    list = next;
    progs = nextProgs || [];
    cGrid.setCount(list.length, opts);
    if (isHeader(cGrid.cursor)) cGrid.setCursor(cGrid.cursor + 1, { silent: true });
    leaveEmpty();
  }

  function selectGroup(i, { cursorTo = null } = {}) {
    const g = groups[i];
    if (!g) return;
    groupId = g.id;
    app.liveGroup = g.id;
    query = '';
    moving = null;
    if (searchInput) searchInput.value = '';
    const next = groupList(g.id);
    titleEl.textContent = g.name;
    let idx = cursorTo ? next.findIndex((x) => x.id === cursorTo) : -1;
    if (idx < 0 && tv.current) idx = next.findIndex((x) => x.id === tv.current.id);
    const empty = g.id === '__fav' ? FAV_EMPTY : g.id === '__recent' ? 'Channels you watch will show up here.' : g.id === '__twitch' ? 'No livestreams yet. Add Twitch channels in Settings → Livestreams.'
      : g.id === ADD.id ? 'Have an IPTV subscription? Press OK to add your playlist in Settings. Livestreams keep working without one.' : 'No channels in this group';
    setList(next, null, { cursor: Math.max(0, idx), center: true, empty });
    gGrid.refresh();
    showInfo(cGrid.cursor);
  }

  const previewGroup = debounce(() => {
    if (zone === 'groups') selectGroup(gGrid.cursor);
  }, 160);

  /** Channel names first, then programmes in the guide (now and the next 30 hours). */
  function runSearch() {
    query = searchInput.value.trim();
    moving = null;
    if (!query) {
      const i = groups.findIndex((g) => g.id === groupId);
      selectGroup(Math.max(0, i));
      return;
    }
    const match = matcher(query);
    const channels = [...app.liveList('__all'), ...app.twitch.list()].filter((it) => match(it.name));
    titleEl.textContent = `Results for "${query}"`;
    setList(channels, null, { empty: 'Searching the guide…' });
    gGrid.refresh();
    showInfo(cGrid.cursor);
    searchGuide(query, channels);
  }

  const searchGuide = debounce(async (q, channels) => {
    const seq = ++searchSeq;
    let results = [];
    try {
      if (q.length >= 3 && app.hasPlaylist) results = (await api.search(src(), q)).results || [];
    } catch {
      results = [];
    }
    if (seq !== searchSeq || q !== query || !app.data.live) return;
    const visible = app.liveList('__all');
    const ok = new Set(visible.map((x) => x.id));
    const rows = results.filter((r) => ok.has(r.id)).slice(0, 60);
    const next = [...channels];
    const nextProgs = channels.map(() => null);
    if (rows.length) {
      next.push({ _header: `On TV: ${rows.length} programme${rows.length > 1 ? 's' : ''}` });
      nextProgs.push(null);
      for (const r of rows) {
        next.push(app.data.live.byId.get(r.id));
        nextProgs.push(r.p);
      }
    }
    const cursor = cGrid.cursor;
    setList(next, nextProgs, { cursor, empty: 'Nothing matches your search' });
    showInfo(cGrid.cursor);
  }, 250);

  function refreshGroups() {
    groups = visibleGroups();
    gGrid.setCount(groups.length, { cursor: Math.max(0, Math.min(gGrid.cursor, groups.length - 1)), empty: noGroups() });
  }

  /** Group search: narrows the group list as you type (the channel list stays as it is). */
  function runGroupSearch() {
    gQuery = groupInput.value.trim();
    groups = visibleGroups();
    const i = groups.findIndex((g) => g.id === groupId);
    gGrid.setCount(groups.length, { cursor: Math.max(0, i), empty: noGroups() });
  }

  function clearGroupSearch() {
    if (!gQuery && !groupInput.value) return false;
    groupInput.value = '';
    runGroupSearch();
    return true;
  }

  async function load(opts) {
    const loading = h('div', { class: 'center-msg' }, h('div', { class: 'spinner' }), h('div', { text: 'Loading channels…' }));
    root.append(loading);
    try {
      await app.catalog('live');
    } catch (err) {
      loading.replaceChildren(
        h('h2', { text: 'Could not load channels' }),
        h('div', { text: err.message }),
        h('button', { class: 'btn primary', text: 'Try again', onclick: () => app.showView('live', { force: true }) }),
      );
      return;
    }
    if (!root.isConnected) return;
    loading.remove();
    groups = visibleGroups();
    const last = prefs.last(src());
    let gi = groups.findIndex((g) => g.id === (app.liveGroup || last.group));
    if (gi < 0) {
      gi = Math.max(0, groups.findIndex((g) => g.id === (app.hasPlaylist ? '__all' : '__twitch')));
      defaultGroup = !app.hasPlaylist;
    }
    gGrid.setCount(groups.length, { cursor: gi, center: true });
    selectGroup(gi, { cursorTo: tv.current?.id || last.channel });
    setZone('channels');
    leaveEmpty();
    const resumed = tv.resume();
    if (opts?.boot && resumed && prefs.ui('startup', 'browse') === 'fullscreen') tv.enterWatch();
  }

  function addPlaylist() {
    app.showView('settings');
  }

  function activate(i, dbl = false) {
    const it = list[i];
    if (!it || it._header) return;
    if (it.tw && !it.tw.live) {
      app.toast(`${it.name} is offline right now`);
      return;
    }
    const p = progs[i];
    if (p && p[0] > Date.now()) {
      app.actions.programmeMenu(it, p);
      return;
    }
    if (tv.current?.id === it.id && tv.mode === 'live') tv.enterWatch();
    else {
      tv.play(it, query ? app.liveList('__all') : channelsOnly());
      if (dbl) tv.enterWatch();
    }
  }

  function menu(i) {
    const it = list[i];
    if (!it || it._header) return;
    app.actions.channelMenu(it, { list: query ? app.liveList('__all') : channelsOnly(), favMove: groupId === '__fav' && !query });
  }

  function moveFav(dir) {
    const i = list.findIndex((x) => x.id === moving);
    if (i < 0) {
      moving = null;
      return;
    }
    const to = Math.max(0, Math.min(list.length - 1, i + dir));
    prefs.moveFav(src(), moving, to);
    list = app.liveList('__fav');
    cGrid.setCount(list.length, { cursor: to, empty: FAV_EMPTY });
  }

  // ---------------------------------------------------------------- view API

  return {
    id: 'live',
    longPress: true,

    mount(el, opts) {
      searchInput = h('input', { type: 'text', placeholder: 'Search channels', spellcheck: 'false' });
      searchInput.addEventListener('input', debounce(runSearch, 150));
      searchInput.addEventListener('focus', () => setZone('search'));
      searchInput.addEventListener('blur', () => {
        if (zone === 'search') setZone('channels');
      });
      groupInput = h('input', { type: 'text', placeholder: 'Search groups', spellcheck: 'false', 'aria-label': 'Search groups' });
      groupInput.addEventListener('input', debounce(runGroupSearch, 120));
      groupInput.addEventListener('focus', () => setZone('gsearch'));
      groupInput.addEventListener('blur', () => {
        if (zone === 'gsearch') setZone('groups');
      });
      const gEl = h('div');
      const cEl = h('div');
      infoEl = h('div', { class: 'prog-info' });
      titleEl = h('h2', { class: 'ellipsis grow' });
      root = h('div', { class: 'live' },
        h('section', { class: 'panel groups' },
          h('div', { class: 'panel-head' }, h('span', { class: 'panel-label', text: 'Groups' }), h('label', { class: 'search-box', html: icon('search') }, groupInput)),
          gEl),
        h('section', { class: 'panel channels' },
          h('div', { class: 'panel-head' }, titleEl, h('label', { class: 'search-box', html: icon('search') }, searchInput)),
          cEl),
        h('section', { class: 'info' }, h('div', { class: 'preview-slot' }), infoEl));
      el.append(root);

      gGrid = new VGrid({
        el: gEl,
        itemHeight: 3.1,
        create: createGroupRow,
        render: renderGroup,
        onClick: (i) => {
          groupInput.blur();
          defaultGroup = false;
          if (groups[i]?.id === ADD.id) return addPlaylist();
          setZone('groups');
          gGrid.setCursor(i);
          selectGroup(i);
        },
      });
      cGrid = new VGrid({
        el: cEl,
        itemHeight: 4.4,
        create: createChannelRow,
        render: renderChannel,
        onCursor: (i) => showInfo(i),
        onClick: (i, e, dbl) => {
          searchInput.blur();
          setZone('channels');
          cGrid.setCursor(i);
          activate(i, dbl);
        },
        onContext: (i) => menu(i),
      });

      offs.push(
        epg.onChange(() => {
          cGrid.refresh();
          showInfo(cGrid.cursor);
        }),
        app.on('channel', () => {
          cGrid.refresh();
          refreshGroups();
        }),
        app.on('jump', (item) => {
          if (query) {
            searchInput.value = '';
            runSearch();
          }
          let idx = list.findIndex((x) => x.id === item.id);
          if (idx < 0) {
            selectGroup(Math.max(0, groups.findIndex((g) => g.id === (item.tw ? '__twitch' : '__all'))), { cursorTo: item.id });
            idx = list.findIndex((x) => x.id === item.id);
          }
          if (idx >= 0) cGrid.setCursor(idx, { center: true });
          setZone('channels');
        }),
        app.on('favs', () => {
          refreshGroups();
          if (groupId === '__fav' && !query) {
            list = app.liveList('__fav');
            cGrid.setCount(list.length, { cursor: cGrid.cursor, empty: FAV_EMPTY });
            leaveEmpty();
          } else cGrid.refresh();
        }),
        app.on('groups', () => {
          refreshGroups();
          const i = groups.findIndex((g) => g.id === groupId);
          gGrid.setCursor(Math.max(0, i), { silent: true });
          selectGroup(Math.max(0, i));
        }),
        app.on('reminders', () => showInfo(cGrid.cursor)),
        // Twitch live status refreshed: keep the cursor on the same channel.
        app.on('twitch', () => {
          if (!app.data.live || groupId === null) return; // still loading: load() picks the group
          refreshGroups();
          // No playlist, and the Livestreams only arrived now: show them.
          if (defaultGroup && !query && groupId !== '__twitch' && groups.some((g) => g.id === '__twitch')) {
            defaultGroup = false;
            const i = groups.findIndex((g) => g.id === '__twitch');
            gGrid.setCursor(i, { silent: true });
            selectGroup(i);
            setZone('channels');
            return;
          }
          if (groupId === '__twitch' && !query) {
            const keep = list[cGrid.cursor]?.id;
            list = groupList('__twitch');
            const idx = list.findIndex((x) => x.id === keep);
            cGrid.setCount(list.length, { cursor: idx >= 0 ? idx : Math.min(cGrid.cursor, list.length - 1), empty: 'No livestreams yet. Add Twitch channels in Settings → Livestreams.' });
            if (isHeader(cGrid.cursor)) cGrid.setCursor(cGrid.cursor + 1, { silent: true });
            if (defaultGroup && list.length) {
              defaultGroup = false;
              setZone('channels');
            } else leaveEmpty();
          } else if (!groups.some((g) => g.id === groupId)) {
            selectGroup(0);
          } else cGrid.refresh();
          showInfo(cGrid.cursor);
        }),
        app.on('fav-move', (item) => {
          if (groupId !== '__fav' || query) return;
          moving = item.id;
          const i = list.findIndex((x) => x.id === item.id);
          setZone('channels');
          cGrid.setCursor(Math.max(0, i));
          cGrid.refresh();
          app.toast('Move it with ↑ ↓, then press OK');
        }),
        app.on('watch-exit', () => {
          if (!tv.current || query) return;
          const idx = list.findIndex((x) => x.id === tv.current.id);
          if (idx >= 0) cGrid.setCursor(idx, { center: true });
          setZone('channels');
          refreshGroups();
        }),
      );
      tick = setInterval(() => {
        cGrid.refresh();
        showInfo(cGrid.cursor);
      }, 30000);
      load(opts);
    },

    unmount() {
      clearInterval(tick);
      offs.forEach((off) => off());
      gGrid?.destroy();
      cGrid?.destroy();
    },

    focus() {
      setZone(zone === 'search' ? 'channels' : zone === 'gsearch' ? 'groups' : zone);
      leaveEmpty();
    },

    onKey(e) {
      const k = e.key;
      if (document.activeElement === searchInput) zone = 'search';
      if (document.activeElement === groupInput) zone = 'gsearch';
      if (zone === 'gsearch') {
        if (k === 'Escape' || k === 'GoBack' || k === 'ArrowLeft') {
          const typed = (k !== 'ArrowLeft' || !groups.length) && clearGroupSearch();
          groupInput.blur();
          setZone('groups');
          return (typed && k !== 'ArrowLeft') || k === 'Escape'; // nothing to clear: a remote's Back opens the side menu, like ←
        }
        if (k === 'ArrowDown') {
          if (!groups.length) return true;
          groupInput.blur();
          setZone('groups');
          return true;
        }
        if (k === 'Enter') {
          // Open the group under the cursor (the first match, after typing).
          if (!groups.length) return true;
          groupInput.blur();
          selectGroup(gGrid.cursor);
          setZone(list.length ? 'channels' : 'groups');
          return true;
        }
        return false;
      }
      if (zone === 'search') {
        if (k === 'Escape' || k === 'GoBack') {
          const typed = !!searchInput.value;
          searchInput.value = '';
          searchInput.blur();
          if (typed) runSearch();
          setZone('channels');
          return typed || k === 'Escape';
        }
        if (k === 'ArrowLeft') {
          searchInput.blur();
          setZone('groups');
          return true;
        }
        if (k === 'ArrowDown' || k === 'Enter') {
          if (!list.length) return true;
          searchInput.blur();
          setZone('channels');
          return true;
        }
        return false;
      }
      if (!app.data.live) return k !== 'ArrowLeft' && k !== 'Escape';
      if (moving) {
        if (k === 'ArrowUp' || k === 'ArrowDown') moveFav(k === 'ArrowUp' ? -1 : 1);
        else if (['Enter', 'EnterLong', 'Escape', 'Backspace', 'GoBack', 'ArrowLeft', 'ArrowRight'].includes(k)) {
          moving = null;
          cGrid.refresh();
          app.toast('Favorites order saved');
        }
        return true;
      }
      if (/^\d$/.test(k)) {
        tv.digit(k);
        return true;
      }
      if ((k === 'Enter' || k === 'EnterLong') && tv.numberPending) {
        tv.commitNumber();
        return true;
      }
      if (zone === 'groups' && (k === '/' || (k.length === 1 && /\p{L}/u.test(k)))) {
        groupInput.focus();
        setZone('gsearch');
        if (k !== '/') {
          groupInput.value = k;
          runGroupSearch();
        }
        return true;
      }
      if (k === '/' || (k.length === 1 && /\p{L}/u.test(k))) {
        searchInput.focus();
        setZone('search');
        if (k !== '/') {
          searchInput.value = k;
          runSearch();
        }
        return true;
      }

      if (zone === 'groups') {
        defaultGroup = false;
        switch (k) {
          case 'ArrowUp':
            if (gGrid.move(0, -1)) previewGroup();
            else {
              groupInput.focus();
              setZone('gsearch');
            }
            return true;
          case 'ArrowDown': gGrid.move(0, 1); previewGroup(); return true;
          case 'PageUp': case 'ChannelUp': gGrid.page(-1); previewGroup(); return true;
          case 'PageDown': case 'ChannelDown': gGrid.page(1); previewGroup(); return true;
          case 'Enter': case 'ArrowRight':
            if (groups[gGrid.cursor]?.id === ADD.id) {
              if (k === 'Enter') addPlaylist();
              return true;
            }
            if (groups[gGrid.cursor]?.id !== groupId || query) selectGroup(gGrid.cursor);
            if (list.length) setZone('channels'); // else there is nothing to go to
            return true;
          case 'EnterLong':
            if (groups[gGrid.cursor]?.id === '__recent') app.actions.clearHistoryMenu();
            else app.actions.manageGroups();
            return true;
          case 'Escape': case 'Backspace': case 'GoBack': return clearGroupSearch(); // then the side menu
          default: return false;
        }
      }

      const step = (dy) => {
        const moved = cGrid.move(0, dy);
        if (moved && isHeader(cGrid.cursor) && !cGrid.move(0, dy)) cGrid.move(0, -dy);
        return moved;
      };
      switch (k) {
        case 'ArrowUp':
          // Above the first channel is the search box (with a keyboard you just type).
          if (!step(-1) && (query || isTV)) {
            searchInput.focus();
            setZone('search');
          }
          return true;
        case 'ArrowDown': step(1); return true;
        case 'PageUp': case 'ChannelUp': cGrid.page(-1); return true;
        case 'PageDown': case 'ChannelDown': cGrid.page(1); return true;
        case 'Home': cGrid.setCursor(0); return true;
        case 'End': cGrid.setCursor(list.length - 1); return true;
        case 'Enter': activate(cGrid.cursor); return true;
        case 'EnterLong': menu(cGrid.cursor); return true;
        case 'ColorF2Yellow': if (list[cGrid.cursor]?.id) tv.toggleFav(list[cGrid.cursor]); return true; // a coloured button
        case 'ArrowLeft': setZone('groups'); return true;
        case 'ArrowRight': if (tv.current) tv.enterWatch(); return true;
        case 'Escape': case 'Backspace': case 'GoBack': // out of the search, then the side menu
          if (!query) return false;
          searchInput.value = '';
          runSearch();
          return true;
        default: return false;
      }
    },
  };
}
