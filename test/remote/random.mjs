// Presses random buttons for a while, and looks after each one whether the screen still makes sense:
//   something is highlighted, and only one thing; the side menu is open or closed, never something in between;
//   and from wherever it got to, Back leads to the side menu within a few presses.
// node test/remote/random.mjs pc|tv [--seconds=45] [--seed=1] [--windows=3] [--view=live]
import { open, sleep } from './kit.mjs';
import { serve } from './provider.mjs';

const [kind, ...args] = process.argv.slice(2);
const { seconds = 45, seed = Date.now() % 1000, windows = kind === 'tv' ? 1 : 3, view } = Object.fromEntries(args.map((a) => a.slice(2).split('=')));
const VIEWS = view ? [view] : ['live', 'guide', 'settings', 'together', 'web'];
// Not to be pressed: it would leave the app, ask somebody else's server for something, or end the test's own playlist.
const NOT_OK = /remove|refresh|clear|sign in|sign out|start a room|share|check now|check again|download|update|releases|reload|save|add |choose|join|test|leave|always|private|youtube|twitch|google|github|cloudflare|relay|picture-in|vlc|licen/i;

const provider = await serve();
let bad = 0;

async function run(number) {
  let state = number * 7919 + 1;
  const random = () => ((state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const t = await open(kind, { port: (kind === 'pc' ? 9575 : 9333) + (number % 100) });
  const seen = new Set();
  let trail = [];
  let presses = 0;
  const wrong = (s) => (s.covered ? 'the side menu is over the page'
    : !s.lit.length ? 'nothing is highlighted'
      : s.lit.some((x) => x.includes('NOT VISIBLE')) ? 'the highlight is outside the screen'
        : s.lit.length > 1 ? 'more than one thing is highlighted' : '');
  const complain = async (what, s) => {
    const key = `${what} (${t.describe(s)})`;
    if (seen.has(key)) return;
    seen.add(key);
    bad++;
    console.log(`✗ ${key}\n      ${trail.slice(-7).join('  ')}`);
  };
  /** The screen, when it has come to rest. */
  const settled = async () => {
    let s = await t.see();
    for (let i = 0; i < 12 && wrong(s) && !s.watching; i++) {
      await sleep(80);
      s = await t.see();
    }
    return s;
  };
  try {
    await t.prepare(provider);
    const end = Date.now() + seconds * 1000;
    for (let v = 0; Date.now() < end; v++) {
      const from = VIEWS[v % VIEWS.length];
      await t.go(from);
      trail = [`[${from}]`];
      const until = Math.min(end, Date.now() + Math.max(5000, (seconds * 1000) / VIEWS.length / 2));
      while (Date.now() < until) {
        const before = await t.see();
        const r = random();
        let button = r < 0.26 ? 'down' : r < 0.43 ? 'up' : r < 0.59 ? 'left' : r < 0.75 ? 'right' : r < 0.88 ? 'ok' : r < 0.93 ? 'ok:750' : r < 0.96 ? 'menu' : 'back';
        if (button.startsWith('ok') && before.lit.some((x) => NOT_OK.test(x))) button = 'down';
        if (button === 'back' && before.menu) button = 'right'; // on the TV that may leave the app
        await t.press(button);
        presses++;
        const s = await settled();
        trail.push(`${button} → ${s.view}${s.menu ? '/menu' : ''}${s.layers ? `/${s.layers}` : ''}: ${(s.lit[0] || 'NOTHING').slice(0, 40)}`);
        if (s.view === 'youtube') break;
        if (!s.watching && wrong(s)) await complain(wrong(s), s);
      }
      // However it got here: Back closes what is open, one after the other, and then opens the side menu.
      let s = await t.see();
      for (let i = 0; i < 7 && !s.menu; i++) {
        await t.press('back');
        await sleep(350);
        s = await settled();
        trail.push(`back → ${s.view}${s.menu ? '/menu' : ''}${s.layers ? `/${s.layers}` : ''}`);
      }
      if (!s.menu) await complain('Back doesn\'t lead to the side menu', s);
    }
    const errors = [...new Set(t.page.errors.filter((e) => !/Failed to load resource|net::ERR/.test(e)))];
    bad += errors.length;
    for (const e of errors) console.log(`✗ error in the interface: ${e}`);
    console.log(`${kind}, seed ${number}: ${presses} buttons pressed`);
  } finally {
    await t.stop();
  }
}
const results = await Promise.allSettled(Array.from({ length: Number(windows) }, (_, i) => run(Number(seed) + i)));
for (const r of results) if (r.status === 'rejected') console.log(`✗ ${r.reason.stack}`);
console.log(bad ? `${bad} problems` : 'no problems');
process.exit(bad || results.some((r) => r.status === 'rejected') ? 1 : 0);
