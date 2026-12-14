// Live game stats for sports channels: finds the game a channel is showing (from the
// channel name and the programme title) and reads scores, team stats, box scores and
// plays from ESPN's public scoreboard service (the same data espn.com shows).
import { fetchJson, HttpError } from './http.js';

const BASE = process.env.IPTVIEWER_ESPN || 'https://site.api.espn.com/apis/site/v2/sports';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const soccer = (id, name, kw = []) => ({ id, path: `soccer/${id}`, name, sport: 'soccer', kw: [name, ...kw] });
export const LEAGUES = [
  { id: 'nfl', path: 'football/nfl', name: 'NFL', sport: 'football', kw: ['nfl', 'american football'] },
  { id: 'college-football', path: 'football/college-football', name: 'College Football', sport: 'football', kw: ['ncaaf', 'college football', 'ncaa football', 'cfb'], qs: 'groups=80&limit=300' },
  { id: 'nba', path: 'basketball/nba', name: 'NBA', sport: 'basketball', kw: ['nba'] },
  { id: 'wnba', path: 'basketball/wnba', name: 'WNBA', sport: 'basketball', kw: ['wnba'] },
  { id: 'mens-college-basketball', path: 'basketball/mens-college-basketball', name: 'College Basketball', sport: 'basketball', kw: ['ncaab', 'ncaam', 'college basketball', 'ncaa basketball'], qs: 'groups=50&limit=400', halves: true },
  { id: 'womens-college-basketball', path: 'basketball/womens-college-basketball', name: "Women's College Basketball", sport: 'basketball', kw: ['ncaaw', 'womens college basketball'], qs: 'groups=50&limit=400' },
  { id: 'nhl', path: 'hockey/nhl', name: 'NHL', sport: 'hockey', kw: ['nhl'] },
  { id: 'mlb', path: 'baseball/mlb', name: 'MLB', sport: 'baseball', kw: ['mlb'] },
  soccer('eng.1', 'Premier League', ['epl', 'english premier league']),
  soccer('eng.2', 'Championship', ['efl championship', 'sky bet championship']),
  soccer('eng.fa', 'FA Cup', ['emirates fa cup']),
  soccer('eng.league_cup', 'Carabao Cup', ['league cup', 'efl cup']),
  soccer('esp.1', 'LaLiga', ['la liga']),
  soccer('esp.copa_del_rey', 'Copa del Rey'),
  soccer('ger.1', 'Bundesliga'),
  soccer('ger.dfb_pokal', 'DFB Pokal', ['dfb-pokal', 'german cup']),
  soccer('ita.1', 'Serie A'),
  soccer('ita.coppa_italia', 'Coppa Italia'),
  soccer('fra.1', 'Ligue 1'),
  soccer('fra.coupe_de_france', 'Coupe de France'),
  soccer('ned.1', 'Eredivisie'),
  soccer('por.1', 'Primeira Liga', ['liga portugal']),
  soccer('sco.1', 'Scottish Premiership', ['spfl']),
  soccer('bel.1', 'Belgian Pro League', ['jupiler pro league']),
  soccer('tur.1', 'Süper Lig', ['super lig']),
  soccer('uefa.champions', 'Champions League', ['ucl', 'uefa champions league']),
  soccer('uefa.europa', 'Europa League', ['uel', 'uefa europa league']),
  soccer('uefa.europa.conf', 'Conference League', ['uecl', 'uefa conference league']),
  soccer('uefa.nations', 'Nations League', ['uefa nations league']),
  soccer('fifa.world', 'World Cup', ['fifa world cup']),
  soccer('usa.1', 'MLS', ['major league soccer']),
  soccer('mex.1', 'Liga MX'),
  soccer('bra.1', 'Brasileirão', ['brasileirao', 'serie a brazil']),
  soccer('arg.1', 'Liga Profesional', ['liga argentina']),
  soccer('ksa.1', 'Saudi Pro League', ['roshn saudi league']),
];
const BY_ID = new Map(LEAGUES.map((l) => [l.id, l]));
const SPORT_WORDS = { football: ['football'], basketball: ['basketball'], hockey: ['hockey', 'ice hockey'], baseball: ['baseball'], soccer: ['soccer', 'football', 'futbol', 'fussball'] };

// Names channels and guides use that ESPN doesn't.
const ALIASES = {
  'manchester united': ['man utd', 'man united', 'manchester utd'],
  'manchester city': ['man city'],
  'tottenham hotspur': ['spurs', 'tottenham'],
  'wolverhampton wanderers': ['wolves'],
  'brighton & hove albion': ['brighton'],
  'west ham united': ['west ham'],
  'newcastle united': ['newcastle'],
  'nottingham forest': ["nott'm forest", 'forest'],
  'paris saint-germain': ['psg', 'paris sg', 'paris st germain'],
  internazionale: ['inter', 'inter milan'],
  'ac milan': ['milan'],
  'bayern munich': ['bayern', 'fc bayern', 'bayern munchen', 'bayern münchen'],
  'borussia dortmund': ['dortmund', 'bvb'],
  'bayer leverkusen': ['leverkusen'],
  'atlético madrid': ['atletico', 'atleti', 'atletico de madrid'],
  barcelona: ['barca', 'fc barcelona'],
  'real madrid': ['real madrid cf'],
  juventus: ['juve'],
  'los angeles lakers': ['la lakers'],
  'los angeles clippers': ['la clippers'],
  'los angeles kings': ['la kings'],
  'los angeles rams': ['la rams'],
  'los angeles chargers': ['la chargers'],
  'new york knicks': ['ny knicks'],
  'new york rangers': ['ny rangers'],
  'new york islanders': ['ny islanders'],
  'new york giants': ['ny giants'],
  'new york jets': ['ny jets'],
};

const SCOREBOARD_TTL = 60e3;
const SCOREBOARD_LIVE_TTL = 25e3;
const boards = new Map(); // league id -> { t, ttl, events }
const games = new Map(); // `${league}:${id}` -> { t, ttl, data }

// ---------------------------------------------------------------- text matching

/** "Atlético Madrid vs. Man Utd!" -> "atletico madrid vs man utd" */
export function norm(s) {
  return String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const has = (text, phrase) => !!phrase && ` ${text} `.includes(` ${phrase} `);

function nameVariants(t) {
  const out = [];
  const add = (s, w) => {
    const n = norm(s);
    if (n.length >= 3 && !out.some((x) => x.s === n)) out.push({ s: n, w });
  };
  add(t.displayName, 3);
  for (const a of ALIASES[String(t.displayName || '').toLowerCase()] || []) add(a, 3);
  if (t.location && t.name && norm(t.name) !== norm(t.location)) add(`${t.location} ${t.name}`, 3);
  add(t.shortDisplayName, 2);
  if (String(t.name || '').length >= 4) add(t.name, 2);
  if (String(t.location || '').length >= 4) add(t.location, 1);
  return out;
}

function teamScore(text, raw, t) {
  let best = 0;
  for (const v of nameVariants(t)) if (v.w > best && has(text, v.s)) best = v.w;
  // "BOS" in capitals counts a little (only 3+ letters: "LA", "NE" are too common)
  const ab = String(t.abbreviation || '').replace(/[^A-Za-z0-9]/g, '');
  if (!best && ab.length >= 3 && new RegExp(`(^|[^A-Za-z])${ab}([^A-Za-z]|$)`).test(raw)) best = 1;
  return best;
}

/** How well a channel / programme text names this game. 0 = not this game. */
function scoreEvent(text, raw, ev, league) {
  const [a, b] = ev.teams;
  if (!a || !b) return 0;
  const sa = teamScore(text, raw, a.team);
  const sb = teamScore(text, raw, b.team);
  let bonus = 0;
  if (league.kw.some((k) => has(text, norm(k)))) bonus = 1;
  else if ((SPORT_WORDS[league.sport] || []).some((k) => has(text, k))) bonus = 0.5;
  // "KC @ CIN", "CIN vs KC": both abbreviations side by side
  const ab = [a.team.abbreviation, b.team.abbreviation].map((x) => String(x || '').replace(/[^A-Za-z0-9]/g, ''));
  if (ab[0] && ab[1]) {
    const sep = '\\s*(?:@|vs\\.?|v|at|-)\\s*';
    const re = new RegExp(`(^|[^A-Za-z])(${ab[0]}${sep}${ab[1]}|${ab[1]}${sep}${ab[0]})([^A-Za-z]|$)`);
    if (re.test(raw)) return 5 + bonus;
  }
  if (sa && sb) return sa + sb + bonus >= 3 ? sa + sb + bonus : 0;
  // One team only (e.g. "Celtics Pregame"): needs its full name and the league
  const one = Math.max(sa, sb);
  return one >= 2 && bonus >= 1 ? one + bonus - 1.5 : 0;
}

// ---------------------------------------------------------------- scoreboards

async function getJson(url) {
  return fetchJson(url, { ua: UA, timeout: 15000, maxTime: 20000 });
}

/** Today's games in one league (cached; shorter while games are live). */
async function board(league) {
  const hit = boards.get(league.id);
  if (hit && Date.now() - hit.t < hit.ttl) return hit.events;
  try {
    const j = await getJson(`${BASE}/${league.path}/scoreboard${league.qs ? `?${league.qs}` : ''}`);
    const events = (j.events || []).map((e) => {
      const c = e.competitions?.[0] || {};
      return {
        id: String(e.id),
        name: e.name || '',
        short: e.shortName || '',
        start: Date.parse(e.date || c.date || '') || 0,
        state: c.status?.type?.state || e.status?.type?.state || 'pre',
        detail: c.status?.type?.shortDetail || '',
        broadcast: (c.broadcasts || []).flatMap((b) => b.names || []).join(', '),
        teams: orderTeams(league, c.competitors || []),
      };
    });
    const live = events.some((e) => e.state === 'in');
    boards.set(league.id, { t: Date.now(), ttl: live ? SCOREBOARD_LIVE_TTL : SCOREBOARD_TTL, events });
    return events;
  } catch {
    if (hit) return hit.events; // keep the old copy if ESPN hiccups
    boards.set(league.id, { t: Date.now(), ttl: 20e3, events: [] });
    return [];
  }
}

/** Soccer is written home team first ("Arsenal v Chelsea"); US sports away first ("Chiefs at Bengals"). */
function orderTeams(league, competitors) {
  const home = competitors.find((c) => c.homeAway === 'home');
  const away = competitors.find((c) => c.homeAway === 'away');
  if (!home || !away) return competitors.slice(0, 2);
  return league.sport === 'soccer' ? [home, away] : [away, home];
}

/** Games worth showing now: live, starting within 12 hours, or finished in the last 8. */
function current(ev) {
  const now = Date.now();
  if (ev.state === 'in') return true;
  if (ev.state === 'pre') return ev.start > now - 3 * 3600e3 && ev.start < now + 12 * 3600e3;
  return ev.start > now - 8 * 3600e3;
}

function brief(league, ev) {
  const [a, b] = ev.teams.map((c) => c.team?.displayName || '');
  return {
    league: league.id,
    leagueName: league.name,
    sport: league.sport,
    id: ev.id,
    // In the same order as the teams: "Arsenal v Chelsea", "Chiefs at Bengals".
    name: a && b ? `${a} ${league.sport === 'soccer' ? 'v' : 'at'} ${b}` : ev.name,
    short: ev.short,
    state: ev.state,
    detail: ev.detail,
    start: ev.start,
    broadcast: ev.broadcast,
    teams: ev.teams.map((c) => ({
      abbr: c.team?.abbreviation || '',
      name: c.team?.displayName || '',
      short: c.team?.shortDisplayName || c.team?.name || '',
      logo: c.team?.logo || c.team?.logos?.[0]?.href || '',
      score: c.score ?? '',
    })),
  };
}

const STATE_RANK = { in: 0, pre: 1, post: 2 };

/** Every current game in every league: live first, then upcoming, then finished. */
export async function allGames() {
  const lists = await Promise.all(LEAGUES.map(async (l) => (await board(l)).filter(current).map((ev) => brief(l, ev))));
  return lists.flat().sort((a, b) => (STATE_RANK[a.state] - STATE_RANK[b.state])
    || (a.state === 'post' ? b.start - a.start : a.start - b.start));
}

/** Cheap check before asking ESPN anything: does this text look like it could name a game? */
function looksSporty(text, raw) {
  return /\b(vs?|at|versus|live|match|game|cup|league|liga|nfl|nba|nhl|mlb|mls|ncaa|ucl|football|soccer|basketball|hockey|baseball|sport|sports)\b/.test(text) || /\s[-@]\s/.test(raw);
}

/**
 * The game a channel is showing, from its name, group and current programme.
 * The programme description is only used when the title and channel name don't settle it.
 */
export async function match({ channel = '', group = '', title = '', desc = '' } = {}) {
  const rawMain = [channel, group, title].join(' | ');
  const main = norm(rawMain);
  const full = norm(`${rawMain} | ${desc}`);
  if (!looksSporty(full, `${rawMain} | ${desc}`)) return null;
  const boardsNow = await Promise.all(LEAGUES.map(async (l) => [l, (await board(l)).filter(current)]));
  let best = null;
  for (const pass of [[main, rawMain], [full, `${rawMain} | ${desc}`]]) {
    for (const [l, events] of boardsNow) {
      for (const ev of events) {
        const s = scoreEvent(pass[0], pass[1], ev, l);
        if (!s) continue;
        const rank = s * 10 - STATE_RANK[ev.state];
        if (!best || rank > best.rank) best = { rank, score: s, game: brief(l, ev) };
      }
    }
    if (best) break;
    if (!desc) break;
  }
  return best ? { ...best.game, score: best.score } : null;
}

// ---------------------------------------------------------------- one game in full

const num = (v) => {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*%?\s*$/.exec(String(v ?? ''));
  return m ? Number(m[1]) : null;
};

function titleCase(label) {
  const s = String(label || '');
  if (s.length <= 3 || s !== s.toUpperCase()) return s;
  return s.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase());
}

function periodLabel(sport, n, i, halves = false) {
  if (halves) return i < 2 ? `${i + 1}H` : i === 2 ? 'OT' : `${i - 1}OT`;
  if (sport === 'soccer') return ['1H', '2H', 'ET1', 'ET2', 'PEN'][i] || String(n || i + 1);
  if (sport === 'hockey') return i < 3 ? String(i + 1) : i === 3 ? 'OT' : 'SO';
  if (sport === 'baseball') return String(i + 1);
  return i < 4 ? String(i + 1) : i === 4 ? 'OT' : `${i - 3}OT`;
}

function playTime(sport, p, halves = false) {
  const clock = p.clock?.displayValue || '';
  const n = p.period?.number;
  if (sport === 'soccer') return clock;
  if (sport === 'baseball') return p.period?.displayValue || '';
  if (!n) return clock;
  const per = halves ? (n <= 2 ? `H${n}` : n === 3 ? 'OT' : `${n - 2}OT`) : sport === 'hockey' ? (n <= 3 ? `P${n}` : n === 4 ? 'OT' : 'SO') : n <= 4 ? `Q${n}` : n === 5 ? 'OT' : `${n - 4}OT`;
  return clock ? `${per} ${clock}` : per;
}

const PLAYER_COLS = {
  basketball: { '': ['PTS', 'REB', 'AST', 'FG', 'MIN'] },
  football: {
    passing: ['C/ATT', 'YDS', 'TD', 'INT'],
    rushing: ['CAR', 'YDS', 'TD', 'LONG'],
    receiving: ['REC', 'YDS', 'TD', 'LONG'],
    defensive: ['TOT', 'SACKS', 'TFL', 'PD'],
    interceptions: ['INT', 'YDS', 'TD'],
    kicking: ['FG', 'XP', 'PTS'],
  },
  hockey: { forwards: ['G', 'A', '+/-', 'SOG', 'TOI'], defenses: ['G', 'A', '+/-', 'SOG', 'TOI'], goalies: ['SA', 'SV', 'SV%', 'TOI'] },
  baseball: { batting: ['AB', 'R', 'H', 'RBI', 'HR'], pitching: ['IP', 'H', 'ER', 'BB', 'K'] },
};
const GROUP_TITLES = { '': 'Box score', defenses: 'Defense', defensive: 'Defense', forwards: 'Forwards', goalies: 'Goalies' };

function playerGroups(sport, players, idx) {
  const out = [];
  for (const p of players || []) {
    const t = idx(p.team?.id);
    if (t < 0) continue;
    for (const g of p.statistics || []) {
      const key = g.name || '';
      const pref = PLAYER_COLS[sport]?.[key];
      if (sport === 'football' && !pref) continue; // returns, punting, fumbles: too much detail for a side panel
      const labels = g.labels || [];
      const cols = (pref || labels.slice(0, 4)).map((c) => labels.indexOf(c)).filter((i) => i >= 0).slice(0, 5);
      if (!cols.length) continue;
      const rows = (g.athletes || [])
        .filter((a) => !a.didNotPlay && a.stats?.length)
        .slice(0, 16)
        .map((a) => ({
          name: a.athlete?.shortName || a.athlete?.displayName || '',
          pos: a.athlete?.position?.abbreviation || '',
          starter: !!a.starter,
          stats: cols.map((i) => a.stats[i] ?? ''),
        }));
      if (!rows.length) continue;
      const title = GROUP_TITLES[key] ?? (key ? key.replace(/^./, (c) => c.toUpperCase()).replace(/([a-z])([A-Z])/g, '$1 $2') : 'Players');
      out.push({ team: t, title, cols: cols.map((i) => labels[i]), rows });
    }
  }
  return out;
}

/** Soccer has no box score: show the line-ups, with goals, assists and cards. */
function lineups(rosters, idx) {
  const out = [];
  const stat = (r, name) => r.stats?.find((s) => s.name === name)?.value || 0;
  for (const ro of rosters || []) {
    const t = idx(ro.team?.id);
    if (t < 0 || !ro.roster?.length) continue;
    const row = (r) => ({
      name: r.athlete?.displayName || r.athlete?.shortName || '',
      pos: r.position?.abbreviation || '',
      num: r.jersey || '',
      starter: !!r.starter,
      out: !!r.subbedOut,
      stats: [String(stat(r, 'totalGoals') || ''), String(stat(r, 'goalAssists') || ''), stat(r, 'redCards') ? 'R' : stat(r, 'yellowCards') ? 'Y' : ''],
    });
    const starters = ro.roster.filter((r) => r.starter).sort((a, b) => (Number(a.formationPlace) || 99) - (Number(b.formationPlace) || 99)).map(row);
    const subs = ro.roster.filter((r) => !r.starter && r.subbedIn).map(row);
    out.push({ team: t, title: `Starting line-up${ro.formation ? ` · ${ro.formation}` : ''}`, cols: ['G', 'A', 'Card'], rows: starters });
    if (subs.length) out.push({ team: t, title: 'Came on', cols: ['G', 'A', 'Card'], rows: subs });
  }
  return out;
}

function normalize(league, j) {
  const sport = league.sport;
  const comp = j.header?.competitions?.[0] || {};
  const ordered = orderTeams(league, comp.competitors || []);
  const ids = ordered.map((c) => String(c.team?.id ?? c.id));
  const idx = (id) => ids.indexOf(String(id));
  const state = comp.status?.type?.state || 'pre';
  const teams = ordered.map((c) => ({
    id: String(c.team?.id ?? c.id),
    name: c.team?.displayName || '',
    short: c.team?.shortDisplayName || c.team?.name || c.team?.displayName || '',
    abbr: c.team?.abbreviation || '',
    logo: c.team?.logos?.[0]?.href || c.team?.logo || '',
    color: c.team?.color ? `#${c.team.color}` : '',
    alt: c.team?.alternateColor ? `#${c.team.alternateColor}` : '',
    score: c.score ?? '',
    record: c.record?.[0]?.summary || c.record?.[0]?.displayValue || '',
    lines: (c.linescores || []).map((l) => l.displayValue ?? String(l.value ?? '')),
    winner: !!c.winner,
    home: c.homeAway === 'home',
    possession: !!c.possession,
  }));
  const nLines = Math.max(0, ...teams.map((t) => t.lines.length));
  const scoreAt = (p) => {
    const by = { home: p.homeScore, away: p.awayScore };
    if (by.home == null || by.away == null) return '';
    return teams.map((t) => (t.home ? by.home : by.away)).join('-');
  };

  // Team stats side by side
  const bt = (j.boxscore?.teams || []).slice().sort((a, b) => idx(a.team?.id) - idx(b.team?.id));
  const stats = [];
  if (bt.length === 2 && idx(bt[0].team?.id) === 0) {
    const other = new Map((bt[1].statistics || []).map((s) => [s.name, s]));
    for (const s of bt[0].statistics || []) {
      const o = other.get(s.name);
      if (!o) continue;
      let a = s.displayValue ?? '';
      let b = o.displayValue ?? '';
      let an = num(a);
      let bn = num(b);
      const label = titleCase(s.label || s.name);
      // ESPN gives soccer percentages as fractions (0.6 = 60%)
      if (sport === 'soccer' && /Pct$/.test(s.name) && s.name !== 'possessionPct' && an != null && bn != null && an <= 1 && bn <= 1) {
        an = Math.round(an * 100);
        bn = Math.round(bn * 100);
        a = `${an}%`;
        b = `${bn}%`;
      } else if (s.name === 'possessionPct' || /%|percent/i.test(label)) {
        if (an != null && !String(a).includes('%')) a = `${a}%`;
        if (bn != null && !String(b).includes('%')) b = `${b}%`;
      }
      stats.push({ label, a, b, an, bn });
    }
  }

  // Leaders (game leaders; season leaders before kick-off)
  const leaders = [];
  const lt = (j.leaders || []).filter((x) => idx(x.team?.id) >= 0).sort((a, b) => idx(a.team?.id) - idx(b.team?.id));
  if (lt.length === 2) {
    for (const cat of lt[0].leaders || []) {
      const other = (lt[1].leaders || []).find((c) => c.name === cat.name);
      const pick = (c) => {
        const x = c?.leaders?.[0];
        if (!x) return null;
        return { name: x.athlete?.shortName || x.athlete?.displayName || '', value: x.displayValue || '', img: x.athlete?.headshot?.href || '' };
      };
      const a = pick(cat);
      const b = pick(other);
      if (a || b) leaders.push({ label: cat.displayName || cat.name, a, b });
    }
  }

  const players = sport === 'soccer' ? lineups(j.rosters, idx) : playerGroups(sport, j.boxscore?.players, idx);

  // Plays, newest first, in sections
  const plays = [];
  const play = (p) => ({
    t: playTime(sport, p, league.halves),
    text: p.text || p.shortText || p.type?.text || '',
    team: idx(p.team?.id),
    score: p.scoringPlay ? scoreAt(p) : '',
    key: !!p.scoringPlay,
  });
  if (sport === 'football') {
    const cur = j.drives?.current;
    if (cur?.plays?.length && state === 'in') {
      plays.push({ title: `Current drive${cur.team?.abbreviation ? ` · ${cur.team.abbreviation}` : ''}`, items: cur.plays.slice(-12).reverse().map(play) });
    }
    if (j.scoringPlays?.length) plays.push({ title: 'Scoring', items: j.scoringPlays.slice().reverse().map((p) => ({ ...play(p), score: scoreAt(p), key: true })) });
    const prev = j.drives?.previous || [];
    if (prev.length) {
      plays.push({
        title: 'Drives',
        items: prev.slice(-25).reverse().map((d) => ({
          t: d.start?.text || '',
          text: `${d.displayResult || d.result || ''}${d.description ? ` · ${d.description}` : ''}`,
          team: idx(d.team?.id),
          score: '',
          key: !!d.isScore,
        })),
      });
    }
  } else if (sport === 'soccer') {
    const noise = /^(kickoff|start delay|end delay)$/i;
    const ev = (j.keyEvents || []).filter((k) => !noise.test(k.type?.text || ''));
    if (ev.length) {
      plays.push({
        title: 'Key events',
        items: ev.slice().reverse().map((k) => ({
          t: k.clock?.displayValue || '',
          text: k.shortText || k.text || k.type?.text || '',
          team: idx(k.team?.id),
          score: '',
          key: !!k.scoringPlay,
          kind: /goal|penalty - scored/i.test(k.type?.text || '') ? 'goal' : /red card/i.test(k.type?.text || '') ? 'red' : /yellow card/i.test(k.type?.text || '') ? 'yellow' : /substitution/i.test(k.type?.text || '') ? 'sub' : '',
        })),
      });
    }
    const com = j.commentary || [];
    if (com.length) plays.push({ title: 'Commentary', items: com.slice(-40).reverse().map((c) => ({ t: c.time?.displayValue || '', text: c.text || '', team: -1, score: '', key: false })) });
  } else {
    const all = j.plays || [];
    if (sport !== 'basketball') {
      const scoring = all.filter((p) => p.scoringPlay);
      if (scoring.length) plays.push({ title: sport === 'hockey' ? 'Goals' : 'Scoring', items: scoring.slice().reverse().map(play) });
    }
    if (all.length) plays.push({ title: 'Play-by-play', items: all.slice(-60).reverse().map(play) });
  }

  // Win probability (live only: afterwards it is just 100 / 0)
  let winProb = null;
  const wp = j.winprobability?.at(-1);
  if (state === 'in' && wp && typeof wp.homeWinPercentage === 'number') {
    const home = Math.round(wp.homeWinPercentage * 100);
    winProb = teams.map((t) => (t.home ? home : 100 - home));
  }

  const venue = j.gameInfo?.venue;
  const sit = comp.situation;
  return {
    league: league.id,
    leagueName: league.name,
    sport,
    id: String(j.header?.id || ''),
    state,
    detail: comp.status?.type?.shortDetail || comp.status?.type?.detail || '',
    start: Date.parse(comp.date || '') || 0,
    venue: venue ? [venue.fullName, venue.address?.city].filter(Boolean).join(', ') : '',
    broadcast: (comp.broadcasts || []).map((b) => b.media?.shortName || b.type?.shortName || '').filter(Boolean).join(', '),
    situation: state === 'in' ? sit?.downDistanceText || sit?.shortDownDistanceText || '' : '',
    teams,
    periods: Array.from({ length: nLines }, (_, i) => periodLabel(sport, null, i, league.halves)),
    winProb,
    stats,
    leaders,
    players,
    plays,
    updated: Date.now(),
  };
}

/** One game in full (cached a few seconds while live). */
export async function game(leagueId, id) {
  const league = BY_ID.get(leagueId);
  if (!league) throw new HttpError(404, 'Unknown league');
  if (!/^\d{1,15}$/.test(String(id))) throw new HttpError(400, 'Invalid game');
  const key = `${league.id}:${id}`;
  const hit = games.get(key);
  if (hit && Date.now() - hit.t < hit.ttl) return hit.data;
  let j;
  try {
    j = await getJson(`${BASE}/${league.path}/summary?event=${id}`);
  } catch (err) {
    if (hit) return hit.data;
    throw new HttpError(502, `Game stats could not be loaded (${err.message})`);
  }
  const data = normalize(league, j);
  const ttl = data.state === 'in' ? 10e3 : data.state === 'pre' ? 60e3 : 10 * 60e3;
  games.set(key, { t: Date.now(), ttl, data });
  if (games.size > 40) games.delete(games.keys().next().value);
  return data;
}
