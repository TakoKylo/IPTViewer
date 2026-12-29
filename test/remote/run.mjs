// Tests the remote's buttons in the real app (see README.md here).
//   node test/remote/run.mjs pc|tv [group or part of a check's name …] [--windows=3] [--keep]
// Prints what went wrong, with a picture of the screen at that moment. Ends with 1 if something did.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checks } from './checks.mjs';
import { open } from './kit.mjs';
import { serve } from './provider.mjs';

const args = process.argv.slice(2);
const options = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => { const [k, v = true] = a.slice(2).split('='); return [k, v]; }));
const [kind, ...words] = args.filter((a) => !a.startsWith('--'));
if (!['pc', 'tv'].includes(kind)) {
  console.log(`node test/remote/run.mjs pc|tv [${[...new Set(checks.map((c) => c.group))].join(' | ')} | words from a check's name]`);
  process.exit(2);
}
const wanted = checks.filter((c) => (!c.only || c.only === kind) && (words.length ? words.some((w) => c.group === w || c.name.toLowerCase().includes(w.toLowerCase())) : c.group !== 'youtube'));
const pictures = path.join(os.tmpdir(), 'iptviewer-remote-test', 'pictures');
fs.mkdirSync(pictures, { recursive: true });

const started = Date.now();
const provider = await serve();
const todo = [...wanted];
const failed = [];
async function work(i) {
  const t = await open(kind, { port: (kind === 'pc' ? 9555 : 9333) + i });
  try {
    await t.prepare(provider);
    for (let c = todo.shift(); c; c = todo.shift()) {
      t.newTrail();
      const from = Date.now();
      let problem = await c.run(t).then(() => '', (err) => err.message);
      const errors = t.page.errors.splice(0).filter((e) => !/Failed to load resource|net::ERR/.test(e));
      if (!problem && errors.length) problem = `errors in the interface: ${errors[0]}`;
      if (problem) {
        const file = path.join(pictures, `${kind}-${failed.length + 1}.png`);
        await t.shot(file).catch(() => {});
        failed.push(c);
        console.log(`✗ ${c.group} · ${c.name}\n      ${problem}\n      ${file}`);
      } else console.log(`✓ ${c.group} · ${c.name}  (${((Date.now() - from) / 1000).toFixed(1)} s)`);
    }
  } finally {
    await t.stop();
  }
}
const windows = kind === 'tv' ? 1 : Math.min(Number(options.windows || 3), Math.ceil(wanted.length / 4));
const results = await Promise.allSettled(Array.from({ length: windows }, (_, i) => work(i)));
for (const r of results) if (r.status === 'rejected') console.log(`✗ ${r.reason.stack}`);
const ok = !failed.length && results.every((r) => r.status === 'fulfilled');
console.log(`\n${kind === 'pc' ? 'PC app' : 'TV app'}: ${wanted.length - failed.length - todo.length} of ${wanted.length} checks are fine (${Math.round((Date.now() - started) / 1000)} s)`);
process.exit(ok ? 0 : 1);
