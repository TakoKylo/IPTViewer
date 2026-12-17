// Game stats beside the full-screen video for sports channels, the way chat sits beside
// livestreams. The game is found from the channel name and the programme on now; if
// that doesn't work, the viewer picks it (in the panel, or hold OK → Game stats).
// Scores, team stats, box scores and plays come from ESPN through the app's server.
import { h, $, icon, fmtTime, fmtDay } from './util.js';
import { prefs } from './prefs.js';
import { api } from './api.js';
import { openMenu } from './menu.js';
import * as epg from './epgcache.js';

const TABS = [['game', 'Game'], ['players', 'Players'], ['plays', 'Plays']];
const REFRESH = { in: 15e3, pre: 60e3, post: 0 };
// Box score: the name column gets what the stat columns leave, by how many there are.
const NAME_W = [70, 70, 64, 58, 48, 40, 36];

/** Team colours that show up on the dark panel, and don't look alike. */
function teamColors(teams) {
  const lum = (hex) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return -1;
    const n = parseInt(m[1], 16);
    return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  };
  const pick = (t) => [t.color, t.alt].find((c) => lum(c) > 0.22) || '#a3a3a3';
  const a = pick(teams[0] || {});
  let b = pick(teams[1] || {});
  const near = (x, y) => {
    const p = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
    const [r1, g1, b1] = p(x);
    const [r2, g2, b2] = p(y);
    return Math.abs(r1 - r2) + Math.abs(g1 - g2) + Math.abs(b1 - b2) < 120;
  };
  if (near(a, b)) b = [teams[1]?.alt, '#e5e5e5', '#737373'].find((c) => lum(c) > 0.22 && !near(a, c)) || '#e5e5e5';
  return [a, b];
}

const teamLine = (sport, teams) => (sport === 'soccer' ? `${teams[0]?.short} v ${teams[1]?.short}` : `${teams[0]?.short} at ${teams[1]?.short}`);

export function createStats(app) {
  const body = document.body;
  const title = h('span', { class: 'ellipsis' });
  const keyHint = h('span', { class: 'chat-key' });
  const closeBtn = h('button', { class: 'st-x', title: 'Hide game stats (T)', 'aria-label': 'Hide game stats', tabindex: '-1', html: icon('close') });
  const score = h('div', { class: 'st-score' });
  const tabsEl = h('div', { class: 'st-tabs' });
  const content = h('div', { class: 'st-body' });
  const foot = h('div', { class: 'st-foot' });
  const panel = h('aside', { id: 'stats', class: 'hidden' },
    h('div', { class: 'chat-head st-head' }, h('span', { class: 'st-ic', html: icon('stats') }), title, keyHint, closeBtn),
    score, tabsEl, content, foot);
  $('#layers').before(panel);
  for (const el of [panel, closeBtn]) el.addEventListener('mousedown', (e) => e.target.closest('button') && e.preventDefault());
  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    stats.close();
  });
  // Wheel over the panel scrolls it (not the volume, which the video uses).
  panel.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });

  const detected = new Map(); // `${channel}|${programme}` -> brief game or null
  const picked = new Map(); // channel id -> { game, until }
  let tab = TABS.some(([id]) => id === prefs.ui('statsTab')) ? prefs.ui('statsTab') : 'game';
  let forced = false; // opened with T on a channel without a found game: show the picker
  let shown = null; // { itemId, key: 'league:id' } on screen
  let data = null; // full game data on screen
  let lastScores = null;
  let timer = null;
  let syncSeq = 0;
  let gamesCache = { t: 0, games: null };

  // ---------------------------------------------------------------- finding the game

  function progOf(item) {
    return epg.nowNext(epg.get(item.id)).now;
  }
  const detectKey = (item) => {
    const p = progOf(item);
    return `${item.id}|${p ? `${p[0]}|${p[2]}` : '-'}`;
  };

  /** The game picked for this channel, or the one found automatically (null: none). */
  async function gameOf(item) {
    const pick = picked.get(item.id);
    if (pick && pick.until > Date.now()) return pick.game;
    const key = detectKey(item);
    if (detected.has(key)) return detected.get(key);
    const p = progOf(item);
    let game = null;
    try {
      ({ game } = await api.sportsMatch({
        channel: item.name || '',
        group: app.data.live?.catNames?.get(item.cat) || '',
        title: p?.[2] || '',
        desc: p?.[3] || '',
      }));
    } catch {
      return null; // offline: try again next time
    }
    detected.set(key, game || null);
    if (detected.size > 300) detected.delete(detected.keys().next().value);
    return game || null;
  }

  async function allGames(maxAge = 30e3) {
    if (gamesCache.games && Date.now() - gamesCache.t < maxAge) return gamesCache.games;
    const { games } = await api.sportsGames();
    gamesCache = { t: Date.now(), games };
    return games;
  }

  // ---------------------------------------------------------------- showing / hiding

  function show() {
    panel.classList.remove('hidden');
    body.classList.add('with-stats');
    app.layoutStage();
  }

  function hide() {
    clearTimeout(timer);
    timer = null;
    shown = null;
    data = null;
    panel.classList.add('hidden');
    body.classList.remove('with-stats');
  }

  function setKeyHint() {
    const i = TABS.findIndex(([id]) => id === tab);
    keyHint.textContent = !data || i === TABS.length - 1 ? 'T hides' : `T: ${TABS[i + 1][1]}`;
  }

  async function load(item, game, { quiet = false } = {}) {
    clearTimeout(timer);
    const key = `${game.league}:${game.id}`;
    if (!quiet) {
      title.textContent = `${game.leagueName} · ${teamLine(game.sport, game.teams)}`;
      if (shown?.key !== key) {
        data = null;
        lastScores = null;
        score.replaceChildren();
        tabsEl.replaceChildren();
        content.replaceChildren(h('div', { class: 'st-empty' }, h('div', { class: 'spinner' })));
        foot.textContent = '';
      }
    }
    shown = { itemId: item.id, key };
    let next;
    try {
      next = await api.sportsGame(game.league, game.id);
    } catch (err) {
      if (shown?.key !== key) return;
      if (!data) content.replaceChildren(h('div', { class: 'st-empty' }, h('p', { text: err.message || 'Game stats could not be loaded.' })));
      foot.textContent = 'Trying again shortly…';
      timer = setTimeout(() => load(item, game, { quiet: true }), 30e3);
      return;
    }
    if (shown?.key !== key) return; // hidden or another game since
    data = next;
    render();
    const every = REFRESH[data.state];
    if (every) timer = setTimeout(() => load(item, game, { quiet: true }), every);
  }

  function showPicker(item) {
    clearTimeout(timer);
    shown = { itemId: item.id, key: 'pick' };
    data = null;
    title.textContent = 'Game stats';
    keyHint.textContent = 'T hides';
    score.replaceChildren();
    tabsEl.replaceChildren();
    foot.textContent = '';
    const p = progOf(item);
    content.replaceChildren(
      h('div', { class: 'st-pick-head' },
        h('b', { text: 'No game found for this channel' }),
        h('p', { text: p ? `"${p[2]}" doesn't name a game that is on today. Pick the one ${item.name} is showing:` : `Pick the game ${item.name} is showing:` }),
        h('p', { class: 'dim', text: 'With the remote: hold OK → Game stats.' })),
      h('div', { class: 'st-empty' }, h('div', { class: 'spinner' })));
    allGames().then((games) => {
      if (shown?.key !== 'pick' || app.tv.current?.id !== item.id) return;
      content.lastChild.replaceWith(gameList(games, (g) => stats.pick(item, g)));
    }, (err) => {
      if (shown?.key !== 'pick') return;
      content.lastChild.replaceWith(h('p', { class: 'st-empty', text: err.message || 'Games could not be loaded.' }));
    });
  }

  function gameList(games, onPick) {
    if (!games.length) return h('p', { class: 'st-empty', text: 'No games today.' });
    const out = h('div', { class: 'st-games' });
    let league = null;
    for (const g of games) {
      if (g.leagueName !== league) {
        league = g.leagueName;
        out.append(h('div', { class: 'st-sec', text: league }));
      }
      const row = h('button', { class: 'st-game', tabindex: '-1' },
        h('span', { class: 'st-game-teams' }, g.teams.map((t) => h('span', { class: 'st-game-team' },
          t.logo ? h('img', { src: t.logo, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : h('i'),
          h('span', { class: 'ellipsis', text: t.short || t.abbr }),
          g.state !== 'pre' ? h('b', { text: t.score }) : null))),
        h('span', { class: `st-game-when${g.state === 'in' ? ' now' : ''}`, text: whenText(g) }));
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        onPick(g);
      });
      out.append(row);
    }
    return out;
  }

  function whenText(g) {
    if (g.state === 'pre') return `${fmtDay(g.start) === 'Today' ? '' : `${fmtDay(g.start)} `}${fmtTime(g.start)}`;
    return g.detail || (g.state === 'post' ? 'Final' : 'Live');
  }

  // ---------------------------------------------------------------- rendering

  function render() {
    const d = data;
    if (!d) return;
    const colors = teamColors(d.teams);
    panel.style.setProperty('--team-a', colors[0]);
    panel.style.setProperty('--team-b', colors[1]);
    title.textContent = `${d.leagueName} · ${teamLine(d.sport, d.teams)}`;
    renderScore(d);
    tabsEl.replaceChildren(...TABS.map(([id, label]) => {
      const b = h('button', { class: `st-tab${id === tab ? ' on' : ''}`, tabindex: '-1', text: label });
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        setTab(id);
      });
      return b;
    }));
    const keep = content.scrollTop;
    content.replaceChildren(...(tab === 'players' ? renderPlayers(d) : tab === 'plays' ? renderPlays(d) : renderGame(d)));
    content.scrollTop = keep;
    const ago = d.state === 'in' ? `Updated ${fmtTime(d.updated)}` : '';
    foot.textContent = [ago, 'Data: ESPN'].filter(Boolean).join(' · ');
    setKeyHint();
  }

  function renderScore(d) {
    const scores = d.teams.map((t) => t.score).join('-');
    const changed = lastScores != null && lastScores !== scores && d.state === 'in';
    lastScores = scores;
    const showScore = d.state !== 'pre';
    const rows = d.teams.map((t, i) => h('div', { class: `st-team${d.state === 'post' && !t.winner && d.teams.some((x) => x.winner) ? ' lost' : ''}` },
      h('i', { class: 'st-chip', style: { background: `var(--team-${i ? 'b' : 'a'})` } }),
      t.logo ? h('img', { class: 'st-logo', src: t.logo, alt: '', referrerpolicy: 'no-referrer' }) : h('span', { class: 'st-logo' }),
      h('span', { class: 'st-name' }, h('span', { class: 'ellipsis', text: t.name }), t.record ? h('small', { text: t.record }) : null),
      t.possession && d.state === 'in' ? h('span', { class: 'st-poss', title: 'Has the ball', text: '●' }) : null,
      showScore ? h('b', { class: `st-pts${changed ? ' flash' : ''}`, text: t.score }) : null));
    let status;
    if (d.state === 'in') status = h('div', { class: 'st-status' }, h('span', { class: 'live-pill', text: 'Live' }), h('span', { text: d.detail }), d.situation ? h('span', { class: 'dim', text: d.situation }) : null);
    else if (d.state === 'pre') status = h('div', { class: 'st-status' }, h('span', { text: `${fmtDay(d.start)} ${fmtTime(d.start)}` }), d.broadcast ? h('span', { class: 'dim', text: d.broadcast }) : null);
    else status = h('div', { class: 'st-status' }, h('span', { text: d.detail || 'Final' }));
    score.replaceChildren(...rows, status);
  }

  function setTab(id) {
    tab = id;
    prefs.setUi('statsTab', id);
    content.scrollTop = 0;
    render();
  }

  const sec = (text) => h('div', { class: 'st-sec', text });

  function renderGame(d) {
    const out = [];
    if (d.periods.length && d.state !== 'pre') {
      const head = h('tr', {}, h('th'), ...d.periods.map((p) => h('th', { text: p })), h('th', { text: 'T' }));
      const rows = d.teams.map((t) => h('tr', {}, h('td', { class: 'st-abbr', text: t.abbr }), ...d.periods.map((_, i) => h('td', { text: t.lines[i] ?? '' })), h('td', { class: 'st-tot', text: t.score })));
      out.push(h('table', { class: 'st-lines' }, h('thead', {}, head), h('tbody', {}, rows)));
    }
    if (d.winProb) {
      out.push(sec('Win probability'),
        h('div', { class: 'st-wp' },
          h('span', { text: `${d.teams[0].abbr} ${d.winProb[0]}%` }),
          h('div', { class: 'st-split' }, h('b', { style: { width: `${d.winProb[0]}%`, background: 'var(--team-a)' } }), h('b', { style: { width: `${d.winProb[1]}%`, background: 'var(--team-b)' } })),
          h('span', { text: `${d.winProb[1]}% ${d.teams[1].abbr}` })));
    }
    if (d.leaders.length) {
      out.push(sec(d.state === 'pre' ? 'Season leaders' : 'Leaders'));
      for (const l of d.leaders.slice(0, 6)) {
        const side = (x) => (x ? h('div', { class: 'st-leader' }, h('span', { class: 'ellipsis', text: x.name }), h('small', { class: 'ellipsis', text: x.value })) : h('div', { class: 'st-leader' }));
        out.push(h('div', { class: 'st-lrow' }, side(l.a), h('span', { class: 'st-llabel', text: l.label }), side(l.b)));
      }
    }
    if (d.stats.length) {
      out.push(sec('Team stats'), h('div', { class: 'st-cmp-head' }, h('span', { text: d.teams[0].abbr }), h('span', { text: d.teams[1].abbr })));
      for (const s of d.stats) {
        const total = (s.an ?? 0) + (s.bn ?? 0);
        const bars = s.an != null && s.bn != null && total > 0
          ? h('div', { class: 'st-split' }, h('b', { style: { width: `${(s.an / total) * 100}%`, background: 'var(--team-a)' } }), h('b', { style: { width: `${(s.bn / total) * 100}%`, background: 'var(--team-b)' } }))
          : null;
        out.push(h('div', { class: 'st-cmp' },
          h('div', { class: 'st-cmp-row' }, h('b', { text: s.a }), h('span', { text: s.label }), h('b', { text: s.b })),
          bars));
      }
    }
    const info = [d.venue, d.state !== 'pre' ? d.broadcast : ''].filter(Boolean);
    if (info.length) out.push(h('div', { class: 'st-info dim', text: info.join(' · ') }));
    if (!out.length) out.push(h('p', { class: 'st-empty', text: 'Stats show up here once the game starts.' }));
    return out;
  }

  function renderPlayers(d) {
    if (!d.players.length) return [h('p', { class: 'st-empty', text: d.state === 'pre' ? 'Player stats show up here once the game starts.' : 'No player stats for this game.' })];
    const out = [];
    for (let t = 0; t < 2; t++) {
      const groups = d.players.filter((g) => g.team === t);
      if (!groups.length) continue;
      const team = d.teams[t];
      out.push(h('div', { class: 'st-pteam' },
        h('i', { class: 'st-chip', style: { background: `var(--team-${t ? 'b' : 'a'})` } }),
        team.logo ? h('img', { src: team.logo, alt: '', referrerpolicy: 'no-referrer' }) : null,
        h('span', { text: team.name })));
      for (const g of groups) {
        out.push(h('table', { class: 'st-box' },
          h('thead', {}, h('tr', {}, h('th', { class: 'st-pname', title: g.title, style: { width: `${NAME_W[Math.min(g.cols.length, NAME_W.length - 1)]}%` }, text: g.title }), ...g.cols.map((c) => h('th', { text: c })))),
          h('tbody', {}, g.rows.map((r) => h('tr', { class: r.out ? 'subbed' : '' },
            h('td', { class: 'st-pname' }, h('div', { class: 'st-pn' },
              r.num ? h('small', { class: 'st-num', text: r.num }) : null,
              h('span', { class: 'ellipsis', text: r.name }),
              r.pos ? h('small', { class: 'st-pos', text: r.pos }) : null)),
            ...r.stats.map((v, i) => h('td', { class: g.cols[i] === 'Card' && v ? `st-card ${v === 'R' ? 'red' : 'yellow'}` : '', text: g.cols[i] === 'Card' ? '' : v })))))));
      }
    }
    return out;
  }

  function renderPlays(d) {
    if (!d.plays.length) return [h('p', { class: 'st-empty', text: d.state === 'pre' ? 'Plays show up here once the game starts.' : 'No play-by-play for this game.' })];
    const out = [];
    for (const s of d.plays) {
      out.push(sec(s.title));
      for (const p of s.items) {
        out.push(h('div', { class: `st-play${p.key ? ' key' : ''}${p.kind ? ` ${p.kind}` : ''}`, style: p.team >= 0 ? { '--c': `var(--team-${p.team ? 'b' : 'a'})` } : null },
          h('span', { class: 'st-t', text: p.t }),
          h('span', { class: 'st-text', text: p.text }),
          p.score ? h('b', { class: 'st-pscore', text: p.score }) : null));
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- public

  const stats = {
    get open() {
      return !panel.classList.contains('hidden');
    },

    /** The game known for a channel right now (for the banner), without asking anyone. */
    gameFor(item) {
      if (!item || item.tw || item.room) return null;
      const pick = picked.get(item.id);
      const g = pick && pick.until > Date.now() ? pick.game : detected.get(detectKey(item)) || null;
      // The panel's copy is fresher than the one from when the game was found.
      if (g && data && shown?.key === `${g.league}:${g.id}`) {
        return { ...g, state: data.state, detail: data.detail, teams: g.teams.map((t, i) => ({ ...t, score: data.teams[i]?.score ?? t.score })) };
      }
      return g;
    },

    /** Work out the panel for the channel on screen: the game, the picker, or nothing. */
    async sync() {
      const seq = ++syncSeq;
      const it = app.tv.current;
      if (!app.tv.watching || !it || it.tw || it.room) {
        forced = false;
        return hide();
      }
      if (shown && shown.itemId !== it.id) {
        forced = false;
        if (shown.key !== 'pick') shown = null;
      }
      const game = await gameOf(it);
      if (seq !== syncSeq || app.tv.current !== it) return;
      app.emit('stats-game', { item: it, game });
      if (!app.tv.watching) return hide();
      if (!prefs.ui('stats', false) && !forced) return hide();
      if (app.together?.panelShown) return hide(); // the Watch together panel has the side for now
      if (!game) {
        if (!forced) return hide(); // channels without a game stay full width
        if (shown?.key !== 'pick' || shown.itemId !== it.id) showPicker(it);
        return show();
      }
      show();
      if (shown?.key !== `${game.league}:${game.id}`) load(it, game);
      else setKeyHint();
      app.emit('stats-toggle');
    },

    /** T: open → next page → … → hide. */
    toggle() {
      if (!stats.open) {
        prefs.setUi('stats', true);
        forced = true;
        if (app.together?.panelShown) app.together.togglePanel(false); // one side panel at a time
        stats.sync();
        return;
      }
      const i = TABS.findIndex(([id]) => id === tab);
      if (data && i < TABS.length - 1) setTab(TABS[i + 1][0]);
      else {
        if (data) setTab(TABS[0][0]); // start on the first page next time
        stats.close();
      }
    },

    close() {
      prefs.setUi('stats', false);
      forced = false;
      syncSeq++;
      hide();
      app.layoutStage();
      app.emit('stats-toggle');
    },

    /** Show this game for this channel (until it has long finished). */
    pick(item, game) {
      if (game) picked.set(item.id, { game, until: Math.max(Date.now(), game.start || 0) + 8 * 3600e3 });
      else picked.delete(item.id);
      prefs.setUi('stats', true);
      forced = true;
      shown = null;
      if (app.together?.panelShown) app.together.togglePanel(false);
      if (!app.tv.watching && app.tv.current?.id === item.id) app.tv.enterWatch();
      stats.sync();
      app.emit('stats-toggle');
    },

    /** Hold OK → Game stats: pick the game with the remote. */
    menu(item) {
      const cur = stats.gameFor(item);
      const auto = picked.has(item.id);
      openMenu(app, {
        title: 'Game stats',
        subtitle: cur ? `Showing ${cur.leagueName}: ${teamLine(cur.sport, cur.teams)}` : `Pick the game ${item.name} is showing`,
        side: true,
        empty: 'No games today.',
        items: allGames(15e3).then((games) => {
          const items = [];
          if (auto) items.push({ label: 'Find the game automatically', sub: 'From the channel and programme name', icon: 'refresh', action: () => stats.pick(item, null) });
          if (stats.open) items.push({ label: 'Hide game stats', icon: 'close', action: () => stats.close() });
          let league = null;
          for (const g of games) {
            if (g.leagueName !== league) {
              league = g.leagueName;
              items.push({ header: true, label: league });
            }
            items.push({
              label: teamLine(g.sport, g.teams),
              sub: g.state === 'pre' ? null : g.teams.map((t) => `${t.abbr} ${t.score}`).join(' – '),
              right: whenText(g),
              icon: cur && cur.league === g.league && cur.id === g.id ? 'check' : 'blank',
              action: () => stats.pick(item, g),
            });
          }
          return items;
        }, (err) => [{ label: err.message || 'Games could not be loaded', disabled: true }]),
      });
    },
  };

  // Channel changes, full screen on / off, programme changes.
  let syncTimer = null;
  const syncSoon = () => {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => stats.sync(), 400); // not on every channel while zapping fast
  };
  app.on('channel', syncSoon);
  app.on('watch-exit', () => stats.sync());
  return stats;
}
