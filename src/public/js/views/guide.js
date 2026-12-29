// TV Guide: a timeline grid of channels x programmes with a live preview.
import { h, icon, logoBox, setLogo, fmtTime, fmtDay, fmtMinutes, isTV, waitMsg } from '../util.js';
import { prefs } from '../prefs.js';
import { VGrid } from '../vgrid.js';
import * as epg from '../epgcache.js';
import { twStats } from '../twitch.js';

const SLOT = 30 * 60e3;
const SPAN_MIN = 150; // minutes visible across the grid
const floor30 = (t) => Math.floor(t / SLOT) * SLOT;

function progAt(progs, t) {
  if (!progs) return null;
  for (const p of progs) {
    if (p[0] <= t && p[1] > t) return p;
    if (p[0] > t) break;
  }
  return null;
}

export function guideView(app) {
  const tv = app.tv;
  let root;
  let grid;
  let timesEl;
  let cornerEl;
  let nowLine;
  let infoEl;
  let groupNameEl;
  let pxPerMin = 6;
  let groups = [];
  let gi = 0;
  let list = [];
  let onGroups = false; // TV: the remote is on the group buttons, above the first channel
  let waiting = null; // the message in the grid until the channels are there
  let viewStart = floor30(Date.now());
  let focusTime = Date.now();
  let ro = null;
  let tick = null;
  const offs = [];

  const viewEnd = () => viewStart + SPAN_MIN * 60e3;
  const minStart = () => floor30(Date.now() - 6 * 3600e3);
  const replayable = (it, p) => app.canCatchup(it) && p[0] <= Date.now() && p[0] >= Date.now() - it.arch * 86400e3;
  const maxStart = () => floor30(Date.now() + 26 * 3600e3);

  // ---------------------------------------------------------------- rendering

  function createRow() {
    const n = h('div', { class: 'g-row' });
    n._num = h('span', { class: 'ch-num' });
    n._logo = logoBox();
    n._name = h('span', { class: 'ch-name ellipsis' });
    n._track = h('div', { class: 'g-track' });
    n.append(h('div', { class: 'g-ch' }, n._num, n._logo, n._name), n._track);
    return n;
  }

  function renderRow(i, n) {
    const it = list[i];
    if (!it) return;
    n._num.textContent = it.num ?? '';
    setLogo(n._logo, it.logo, it.name);
    n._name.textContent = it.name;
    n.classList.toggle('playing', tv.current?.id === it.id);

    const progs = epg.get(it.id);
    if (!progs) epg.want([it.id]);
    const vs = viewStart;
    const ve = viewEnd();
    const now = Date.now();
    const focused = i === grid.cursor;
    const fp = focused ? progAt(progs, focusTime) : null;
    const x = (t) => ((Math.max(vs, Math.min(t, ve)) - vs) / 60000) * pxPerMin;
    const cells = [];
    for (const p of progs || []) {
      if (p[1] <= vs) continue;
      if (p[0] >= ve) break;
      const l = x(p[0]);
      const w = Math.max(p === fp ? 6 : 0, x(p[1]) - l - 4); // (what is highlighted always shows)
      if (w < 2) continue;
      let cls = 'g-cell';
      if (p[0] <= now && p[1] > now) cls += ' now';
      else if (p[1] <= now) cls += ' past';
      if (p === fp) cls += ' focus';
      const cu = p[1] <= now && replayable(it, p);
      const bell = p[0] > now && prefs.hasReminder(app.source.id, it.id, p[0]);
      if (cu) cls += ' replay';
      const sub = it.tw ? [it.tw.game, twStats(it)].filter(Boolean).join(' · ') : `${fmtTime(p[0])} – ${fmtTime(p[1])}`;
      const cell = h('div', { class: cls, style: { left: `${l + 2}px`, width: `${w}px` } },
        h('div', { class: 't' }, cu && w > 40 ? h('span', { class: 'g-ic', html: icon('history') }) : null, bell && w > 40 ? h('span', { class: 'g-ic bell', html: icon('bell') }) : null, p[2]),
        w > 110 ? h('div', { class: 's', text: sub }) : null);
      cell.dataset.start = p[0];
      cells.push(cell);
    }
    if (!cells.length) {
      cells.push(h('div', { class: `g-cell empty${focused ? ' focus' : ''}`, style: { left: '2px', right: '2px' } },
        h('div', { class: 't', text: it.tw ? (it.tw.live ? 'Live' : 'Offline') : progs ? 'No programme information' : 'Loading…' })));
    } else if (focused && !fp) {
      // Nothing is known about the highlighted time: then the gap is highlighted.
      const l = Math.max(0, ...progs.filter((p) => p[1] <= focusTime).map((p) => x(p[1])));
      const r = Math.min(x(ve), ...progs.filter((p) => p[0] > focusTime).map((p) => x(p[0])));
      const w = Math.max(6, r - l - 4);
      cells.push(h('div', { class: 'g-cell empty focus', style: { left: `${l + 2}px`, width: `${w}px` } },
        h('div', { class: 't', text: w > 110 ? 'No programme information' : '' })));
    }
    n._track.replaceChildren(...cells);
  }

  function renderTimes() {
    if (!timesEl) return;
    const spans = [];
    for (let t = viewStart; t < viewEnd(); t += SLOT) {
      spans.push(h('span', { style: { left: `${((t - viewStart) / 60000) * pxPerMin}px`, width: `${(SLOT / 60000) * pxPerMin}px` }, text: fmtTime(t) }));
    }
    timesEl.replaceChildren(...spans);
    renderDay();
    const x = ((Date.now() - viewStart) / 60000) * pxPerMin;
    nowLine.style.display = x >= 0 && x <= timesEl.clientWidth ? '' : 'none';
    nowLine.style.left = `${cornerEl.offsetWidth + x}px`;
  }

  function renderDay() {
    cornerEl.textContent = fmtDay(Math.max(viewStart, focusTime));
  }

  function rescale() {
    const w = timesEl.clientWidth;
    if (!w) return;
    pxPerMin = w / SPAN_MIN;
    renderTimes();
    grid.refresh();
  }

  function updateInfo() {
    if (!infoEl) return;
    const it = list[grid.cursor];
    groupNameEl.textContent = groups[gi]?.name || '';
    const box = infoEl.querySelector('.guide-detail') || infoEl.appendChild(h('div', { class: 'guide-detail', style: { display: 'flex', flexDirection: 'column', gap: '0.55rem', minHeight: 0 } }));
    if (!it) {
      box.replaceChildren(h('div', { class: 'prog-title muted', text: list.length ? '' : 'No channels in this group' }));
      return;
    }
    const p = progAt(epg.get(it.id), focusTime);
    const now = Date.now();
    if (it.tw) {
      const logoT = logoBox();
      setLogo(logoT, it.logo, it.name);
      box.replaceChildren(...[h('div', { class: 'prog-chan' }, logoT, h('span', { class: 'ellipsis', text: it.name }), h('span', { class: `badge${it.tw.live ? '' : ' soft'}`, text: it.tw.live ? 'Live on Twitch' : 'Offline' })),
        h('div', { class: `prog-title${it.tw.live ? '' : ' muted'}`, text: it.tw.live ? it.tw.title || it.name : 'Offline right now' }),
        it.tw.live ? h('div', { class: 'dim', text: [it.tw.game, twStats(it)].filter(Boolean).join(' · ') }) : null].filter(Boolean));
      return;
    }
    const logo = logoBox();
    setLogo(logo, it.logo, it.name);
    const kids = [h('div', { class: 'prog-chan' }, logo, h('span', { class: 'ellipsis', text: `${it.num ?? ''}  ${it.name}` }))];
    if (p) {
      const live = p[0] <= now && p[1] > now;
      const hint = live ? (app.canCatchup(it) ? `OK: watch · ${isTV ? 'hold OK: start over, catch-up and more' : 'I: details & start over'}` : 'OK: watch')
        : p[0] > now ? (prefs.hasReminder(app.source.id, it.id, p[0]) ? 'Reminder set · OK: details' : 'OK: details & reminder')
          : replayable(it, p) ? 'OK: watch from the start (catch-up)' : 'OK: details';
      kids.push(
        h('div', { class: 'prog-title', text: p[2] }),
        h('div', { class: 'prog-time' },
          live ? h('span', { class: 'badge', text: 'Live' }) : h('span', { class: 'badge soft', text: fmtDay(p[0]) }),
          h('span', { text: `${fmtTime(p[0])} – ${fmtTime(p[1])}` }),
          h('span', { class: 'dim', text: fmtMinutes(p[1] - p[0]) }),
          live ? h('span', { class: 'bar' }, h('b', { style: { width: `${epg.pct(p)}%` } })) : null),
      );
      if (p[3]) kids.push(h('div', { class: 'prog-desc', text: p[3] }));
      kids.push(h('div', { class: 'dim', text: hint }));
    } else {
      kids.push(h('div', { class: 'prog-title muted', text: 'No programme information' }));
    }
    box.replaceChildren(...kids);
  }

  function redraw() {
    renderTimes();
    grid.refresh();
    updateInfo();
  }

  // ---------------------------------------------------------------- navigation

  function setGroup(i, cursorTo) {
    gi = i;
    const g = groups[i];
    if (!g) return;
    app.liveGroup = g.id;
    list = app.liveList(g.id);
    let idx = cursorTo ? list.findIndex((x) => x.id === cursorTo) : -1;
    if (idx < 0) idx = 0;
    grid.setCount(list.length, { cursor: idx, center: true, empty: 'No channels in this group' });
    updateInfo();
  }

  /** The next group with channels in it, after the last one the first again (unless [wrap] is off). False: there is none. */
  function changeGroup(dir, { wrap = true } = {}) {
    for (let n = 1; n <= groups.length; n++) {
      const i = gi + dir * n;
      if (!wrap && !groups[i]) return false;
      const at = (i + groups.length * 2) % groups.length;
      if (groups[at].count) {
        setGroup(at);
        return true;
      }
    }
    return false;
  }

  function focusGroups(on) {
    onGroups = on;
    root.classList.toggle('on-groups', on);
    grid.setFocused(!on);
  }

  /**
   * Move to the previous/next programme in the focused row. Returns false at the left edge, where the side menu opens:
   * that is what is on now, or on channels with catch-up the oldest programme that can be replayed.
   */
  function moveH(dir) {
    const it = list[grid.cursor];
    const progs = (it && epg.get(it.id)) || [];
    const cur = progAt(progs, focusTime);
    const from = viewStart;
    if (dir > 0) {
      const target = progs.find((p) => (cur ? p[0] >= cur[1] : p[0] > focusTime));
      if (!target && progs.length) return true; // the last one that is known
      const t = target ? target[0] : floor30(focusTime) + SLOT;
      if (t > maxStart() + SPAN_MIN * 60e3) return true;
      focusTime = t;
      if (focusTime >= viewEnd() - SLOT) viewStart = Math.min(maxStart(), floor30(focusTime) - SLOT);
    } else {
      const now = Date.now();
      let target = null;
      const ref = cur ? cur[0] : focusTime;
      for (let j = progs.length - 1; j >= 0; j--) {
        if (progs[j][1] <= ref) {
          target = progs[j];
          break;
        }
      }
      if (target) {
        if (target[1] <= minStart() || (target[1] <= now && !replayable(it, target))) return false;
        focusTime = Math.max(target[0], minStart());
      } else if (!progs.length && focusTime > now) {
        focusTime = Math.max(now, floor30(focusTime) - SLOT);
      } else {
        return false;
      }
      if (focusTime < viewStart) viewStart = Math.max(minStart(), floor30(focusTime));
    }
    if (viewStart !== from) {
      redraw();
    } else {
      renderDay();
      grid.refreshItem(grid.cursor);
      updateInfo();
    }
    return true;
  }

  /** OK on a programme: watch it live, replay it (catch-up), or show details / reminder. */
  function play(i) {
    const it = list[i];
    if (!it) return;
    if (it.tw) {
      if (!it.tw.live) app.toast(`${it.name} is offline right now`);
      else if (tv.current?.id === it.id) tv.enterWatch();
      else tv.play(it, list);
      return;
    }
    const p = progAt(epg.get(it.id), focusTime);
    const now = Date.now();
    if (p && p[1] <= now) {
      if (replayable(it, p)) tv.playCatchup(it, p, 0);
      else app.actions.programmeMenu(it, p);
      return;
    }
    if (p && p[0] > now) {
      app.actions.programmeMenu(it, p);
      return;
    }
    if (tv.current?.id === it.id && tv.mode === 'live') tv.enterWatch();
    else tv.play(it, list);
  }

  function details(i) {
    const it = list[i];
    const p = it && progAt(epg.get(it.id), focusTime);
    if (p) app.actions.programmeMenu(it, p);
    else if (it) app.actions.channelMenu(it, { list });
  }

  function goNow() {
    viewStart = floor30(Date.now());
    focusTime = Date.now();
    redraw();
  }

  async function load() {
    waiting = waitMsg('Loading channels…');
    grid.el.append(waiting.el);
    try {
      await app.catalog('live');
    } catch (err) {
      waiting.failed('Could not load channels', err.message, () => app.showView('guide', { force: true }));
      return;
    }
    if (!root.isConnected) return;
    waiting.el.remove();
    waiting = null;
    groups = app.liveGroups();
    let i = groups.findIndex((g) => g.id === app.liveGroup);
    if (i < 0 || !groups[i].count) i = Math.max(0, groups.findIndex((g) => g.count));
    setGroup(i, app.tv.current?.id);
    tv.resume();
    requestAnimationFrame(rescale);
  }

  // ---------------------------------------------------------------- view API

  return {
    id: 'guide',
    longPress: true,

    mount(el) {
      groupNameEl = h('span', { class: 'ellipsis' });
      infoEl = h('div', { class: 'guide-info' },
        h('div', { class: 'guide-group' },
          h('button', { class: 'btn', html: icon('left'), title: 'Previous group ( [ )', onclick: () => changeGroup(-1) }),
          groupNameEl,
          h('button', { class: 'btn', html: icon('right'), title: 'Next group ( ] )', onclick: () => changeGroup(1) })));
      timesEl = h('div', { class: 'g-times' });
      cornerEl = h('div', { class: 'g-corner' });
      nowLine = h('div', { class: 'g-now' });
      const body = h('div');
      root = h('div', { class: 'guide', style: { '--g-ch-w': '17rem' } },
        h('div', { class: 'guide-top' }, infoEl, h('div', { class: 'preview-slot' })),
        h('div', { class: 'guide-grid' }, h('div', { class: 'g-head' }, cornerEl, timesEl), body, nowLine));
      root.style.setProperty('--g-ch-w', '17rem');
      el.append(root);

      grid = new VGrid({
        el: body,
        itemHeight: 4.2,
        overscan: 2,
        create: createRow,
        render: renderRow,
        onCursor: (i, prev) => {
          grid.refreshItem(prev);
          grid.refreshItem(i);
          updateInfo();
        },
        onClick: (i, e, dbl) => {
          const cell = e.target.closest('.g-cell');
          const start = cell?.dataset.start ? Number(cell.dataset.start) : null;
          const already = i === grid.cursor && (start == null || progAt(epg.get(list[i]?.id), focusTime)?.[0] === start);
          if (start != null && !already) focusTime = Math.max(start, viewStart);
          grid.setCursor(i, { silent: true });
          redraw();
          if (already || dbl) play(i);
          if (dbl) tv.enterWatch();
        },
        onContext: (i, e) => {
          const cell = e.target.closest('.g-cell');
          if (cell?.dataset.start) {
            focusTime = Number(cell.dataset.start);
            grid.setCursor(i, { silent: true });
            redraw();
            details(i);
          } else if (list[i]) app.actions.channelMenu(list[i], { list });
        },
      });
      grid.setFocused(true);

      ro = new ResizeObserver(rescale);
      ro.observe(timesEl);
      offs.push(
        epg.onChange(() => {
          grid.refresh();
          updateInfo();
        }),
        app.on('channel', () => grid.refresh()),
        app.on('reminders', () => redraw()),
        app.on('twitch', () => {
          groups = app.liveGroups();
          if (groups[gi]?.id === '__twitch') {
            const keep = list[grid.cursor]?.id;
            list = app.liveList('__twitch');
            const idx = list.findIndex((x) => x.id === keep);
            grid.setCount(list.length, { cursor: Math.max(0, idx), empty: 'No livestreams' });
          }
          redraw();
        }),
        app.on('jump', (item) => {
          let idx = list.findIndex((x) => x.id === item.id);
          if (idx < 0) {
            setGroup(Math.max(0, groups.findIndex((g) => g.id === (item.tw ? '__twitch' : '__all'))), item.id);
            idx = list.findIndex((x) => x.id === item.id);
          }
          if (idx >= 0) grid.setCursor(idx, { center: true });
        }),
        app.on('groups', () => {
          groups = app.liveGroups();
          let i = groups.findIndex((g) => g.id === app.liveGroup);
          if (i < 0) i = 0;
          setGroup(i, list[grid.cursor]?.id);
        }),
        app.on('watch-exit', () => {
          const idx = list.findIndex((x) => x.id === tv.current?.id);
          if (idx >= 0) grid.setCursor(idx, { center: true, silent: true });
          goNow();
        }),
      );
      tick = setInterval(() => {
        if (viewStart < minStart()) viewStart = minStart();
        redraw();
      }, 30000);
      load();
    },

    unmount() {
      clearInterval(tick);
      ro?.disconnect();
      offs.forEach((off) => off());
      grid?.destroy();
    },

    onKey(e) {
      const k = e.key;
      if (waiting) return waiting.onKey(e);
      if (/^\d$/.test(k)) {
        tv.digit(k);
        return true;
      }
      if ((k === 'Enter' || k === 'EnterLong') && tv.numberPending) {
        tv.commitNumber();
        return true;
      }
      if (onGroups) {
        if (k === 'ArrowLeft') return changeGroup(-1, { wrap: false }); // before the first group: the side menu
        if (k === 'ArrowRight') changeGroup(1, { wrap: false });
        else if (k !== 'ArrowUp') focusGroups(false);
        return !['GoBack', 'Escape', 'Backspace'].includes(k);
      }
      switch (k) {
        case 'ArrowUp': if (!grid.move(0, -1)) focusGroups(true); return true;
        case 'ArrowDown': grid.move(0, 1); return true;
        case 'PageUp': case 'ChannelUp': grid.page(-1); return true;
        case 'PageDown': case 'ChannelDown': grid.page(1); return true;
        case 'ArrowLeft': return moveH(-1);
        case 'ArrowRight': moveH(1); return true;
        case 'Enter': play(grid.cursor); return true;
        case 'EnterLong': if (list[grid.cursor]) app.actions.channelMenu(list[grid.cursor], { list }); return true;
        case 'i': case 'I': case 'Info': details(grid.cursor); return true;
        case 'ColorF2Yellow': if (list[grid.cursor]) tv.toggleFav(list[grid.cursor]); return true;
        case '[': case ',': changeGroup(-1); return true;
        case ']': case '.': changeGroup(1); return true;
        case 'Home': goNow(); return true;
        default: return false; // Back, and ← at the left edge: the side menu
      }
    },
  };
}
