// Channel list over full-screen video (the TV-app "press OK" list): browse
// and switch channels without leaving full screen. ← opens the groups.
import { h, icon, logoBox, setLogo, debounce } from './util.js';
import { VGrid } from './vgrid.js';
import { prefs } from './prefs.js';
import * as epg from './epgcache.js';
import { twLine, viewers } from './twitch.js';

export function openChannelOverlay(app, { groups: startInGroups = false } = {}) {
  const tv = app.tv;
  let groups = app.liveGroups();
  let gid = groups.some((g) => g.id === app.liveGroup) ? app.liveGroup : (groups.find((g) => g.id === '__all') || groups.find((g) => g.count))?.id || '__all';
  let list = app.liveList(gid);
  let zone = startInGroups ? 'groups' : 'channels';
  let idle = null;
  let closed = false;
  const offs = [];

  const gEl = h('div');
  const cEl = h('div');
  const title = h('div', { class: 'cho-title ellipsis' });
  const panel = h('div', { class: 'cho-panel' },
    h('div', { class: 'cho-groups' }, h('div', { class: 'cho-head', text: 'Groups' }), gEl),
    h('div', { class: 'cho-channels' }, h('div', { class: 'cho-head' }, title), cEl));
  const el = h('div', { class: 'layer ch-overlay' }, panel);
  el.addEventListener('click', (e) => {
    if (e.target === el) close();
  });
  el.addEventListener('mousemove', bump);
  el.addEventListener('wheel', bump, { passive: true });

  function bump() {
    clearTimeout(idle);
    idle = setTimeout(close, 12000);
  }

  function setZone(z) {
    zone = z;
    panel.classList.toggle('show-groups', z === 'groups');
    gGrid.setFocused(z === 'groups');
    cGrid.setFocused(z === 'channels');
    requestAnimationFrame(() => {
      gGrid.layout();
      cGrid.layout();
    });
  }

  function createRow() {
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

  function renderRow(i, n) {
    const it = list[i];
    if (!it) return;
    n._num.textContent = it.num ?? '';
    setLogo(n._logo, it.logo, it.name);
    n._name.textContent = it.name;
    n.classList.toggle('offline', !!it.tw && !it.tw.live);
    let pill = '';
    if (it.tw) {
      n._t.textContent = twLine(it);
      n._bar.style.visibility = 'hidden';
      if (it.tw.live) pill = `<span class="live-pill">${viewers(it.tw.viewers)}</span>`;
    } else {
      const progs = epg.get(it.id);
      if (!progs) epg.want([it.id]);
      const { now } = epg.nowNext(progs);
      n._t.textContent = now ? now[2] : '';
      n._bar.style.visibility = now ? '' : 'hidden';
      n._fill.style.width = `${epg.pct(now)}%`;
    }
    n._flags.innerHTML = (tv.current?.id === it.id ? '<span class="eq"><i></i><i></i><i></i></span>' : '') + pill
      + (prefs.isFav(app.source.id, it.id) ? `<span class="fav-star">${icon('star')}</span>` : '');
  }

  function createGroup() {
    const n = h('div', { class: 'row grp-row' });
    n._name = h('span', { class: 'grp-name ellipsis' });
    n._count = h('span', { class: 'grp-count' });
    n.append(n._name, n._count);
    return n;
  }

  function renderGroup(i, n) {
    const g = groups[i];
    n._name.textContent = g.name;
    n._count.textContent = g.count;
    n.classList.toggle('selected', g.id === gid);
  }

  function showGroup(id, { cursorTo } = {}) {
    gid = id;
    list = app.liveList(id);
    title.textContent = groups.find((g) => g.id === id)?.name || '';
    let idx = list.findIndex((x) => x.id === (cursorTo || tv.current?.id));
    if (idx < 0) idx = 0;
    cGrid.setCount(list.length, { cursor: idx, center: true, empty: 'No channels in this group' });
    gGrid.refresh();
  }

  const preview = debounce(() => {
    if (!closed && zone === 'groups' && groups[gGrid.cursor]) showGroup(groups[gGrid.cursor].id);
  }, 180);

  function play(i) {
    const it = list[i];
    if (!it) return;
    if (it.tw && !it.tw.live) {
      app.toast(`${it.name} is offline right now`);
      return;
    }
    app.liveGroup = gid;
    if (tv.current?.id === it.id && tv.mode === 'live') close();
    else tv.play(it, list);
  }

  function close() {
    if (closed) return;
    app.popLayer(layer);
  }

  const layer = {
    el,
    longPress: true,
    onKey(e) {
      bump();
      const k = e.key;
      if (/^\d$/.test(k)) {
        tv.digit(k);
        return true;
      }
      if ((k === 'Enter' || k === 'EnterLong') && tv.numberPending) {
        tv.commitNumber();
        return true;
      }
      if (zone === 'groups') {
        switch (k) {
          case 'ArrowUp': gGrid.move(0, -1); preview(); return true;
          case 'ArrowDown': gGrid.move(0, 1); preview(); return true;
          case 'PageUp': case 'ChannelUp': gGrid.page(-1); preview(); return true;
          case 'PageDown': case 'ChannelDown': gGrid.page(1); preview(); return true;
          case 'Enter': case 'ArrowRight':
            if (groups[gGrid.cursor]?.id !== gid) showGroup(groups[gGrid.cursor].id);
            if (list.length) setZone('channels'); // else there is nothing to go to
            return true;
          case 'ArrowLeft': case 'Escape': case 'Backspace': case 'GoBack': close(); return true;
          default: return true;
        }
      }
      switch (k) {
        case 'ArrowUp': cGrid.move(0, -1); return true;
        case 'ArrowDown': cGrid.move(0, 1); return true;
        case 'PageUp': case 'ChannelUp': cGrid.page(-1); return true;
        case 'PageDown': case 'ChannelDown': cGrid.page(1); return true;
        case 'Home': cGrid.setCursor(0); return true;
        case 'End': cGrid.setCursor(list.length - 1); return true;
        case 'Enter': play(cGrid.cursor); return true;
        case 'EnterLong': if (list[cGrid.cursor]) app.actions.channelMenu(list[cGrid.cursor]); return true;
        case 'ArrowLeft': setZone('groups'); return true;
        case 'ArrowRight': case 'Escape': case 'Backspace': case 'GoBack': close(); return true;
        default: return true;
      }
    },
    onClose() {
      closed = true;
      clearTimeout(idle);
      offs.forEach((off) => off());
      gGrid.destroy();
      cGrid.destroy();
    },
  };

  app.pushLayer(layer);
  const gGrid = new VGrid({
    el: gEl,
    itemHeight: 3,
    create: createGroup,
    render: renderGroup,
    onClick: (i) => {
      gGrid.setCursor(i);
      showGroup(groups[i].id);
      setZone('channels');
    },
  });
  const cGrid = new VGrid({
    el: cEl,
    itemHeight: 4.2,
    create: createRow,
    render: renderRow,
    onClick: (i) => {
      cGrid.setCursor(i);
      setZone('channels');
      play(i);
    },
    onContext: (i) => list[i] && app.actions.channelMenu(list[i]),
  });
  gGrid.setCount(groups.length, { cursor: Math.max(0, groups.findIndex((g) => g.id === gid)), center: true });
  showGroup(gid);
  setZone(zone);
  offs.push(
    app.on('channel', () => cGrid.refresh()),
    app.on('twitch', () => {
      if (gid !== '__twitch') return cGrid.refresh();
      const keep = list[cGrid.cursor]?.id;
      list = app.liveList(gid);
      const idx = list.findIndex((x) => x.id === keep);
      cGrid.setCount(list.length, { cursor: Math.max(0, idx) });
    }),
    app.on('favs', () => {
      groups = app.liveGroups();
      gGrid.setCount(groups.length, { cursor: gGrid.cursor });
      cGrid.refresh();
    }),
    epg.onChange(() => cGrid.refresh()),
  );
  bump();
  return { close };
}
