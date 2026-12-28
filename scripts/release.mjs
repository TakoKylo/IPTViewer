// npm run release: publish the built exes and the Google TV app as a GitHub release, which installed apps then
// update to. Run it after `npm run build` and `npm run build:tv`, with the changes committed and pushed. Needs the
// GitHub CLI (gh), signed in. `npm run release -- --no-tv` leaves the TV app out; TVs then stay on their version.
// The release notes are the version's section in CHANGELOG.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const tag = `v${version}`;

function stop(msg) {
  console.error(`\nNot released: ${msg}\n`);
  process.exit(1);
}
function run(cmd, args, { quiet = false } = {}) {
  const r = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: quiet ? 'pipe' : ['ignore', 'pipe', 'pipe'] });
  if (r.error) stop(`${cmd} could not be started (${r.error.code || r.error.message}).${cmd === 'gh' ? ' Install the GitHub CLI: https://cli.github.com' : ''}`);
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

// 1. The exes and the TV app for this version are built.
const files = [`IPTViewer-Setup-${version}.exe`, `IPTViewer-Portable-${version}.exe`].map((f) => path.join(root, 'dist', f));
for (const f of files) if (!fs.existsSync(f)) stop(`dist\\${path.basename(f)} is missing. Build first: npm run build`);
if (!process.argv.includes('--no-tv')) {
  const apk = path.join(root, 'dist', `IPTViewer-TV-${version}.apk`);
  if (!fs.existsSync(apk)) stop(`dist\\${path.basename(apk)} is missing. Build it with npm run build:tv, or release without the TV app: npm run release -- --no-tv`);
  files.push(apk);
}

// 2. Release notes.
const changelog = fs.existsSync(path.join(root, 'CHANGELOG.md')) ? fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8') : '';
const section = new RegExp(`^## ${version.replace(/\./g, '\\.')}\\s*$([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec(changelog);
const notes = section?.[1].trim();
if (!notes) stop(`CHANGELOG.md has no "## ${version}" section. Add one: it becomes the release notes.`);

// 3. Committed and pushed: the release points at a commit GitHub has.
const status = run('git', ['status', '--porcelain', '--untracked-files=no']);
if (!status.ok) stop(`git status failed: ${status.err}`);
if (status.out) stop(`there are changes that aren't committed:\n${status.out}`);
const head = run('git', ['rev-parse', 'HEAD']).out;
run('git', ['fetch', '--quiet', 'origin']);
if (!run('git', ['branch', '-r', '--contains', head]).out) stop('this commit isn\'t on GitHub yet. Push it first: git push');

// 4. Not published yet.
const auth = run('gh', ['auth', 'status'], { quiet: true });
if (!auth.ok) stop('the GitHub CLI isn\'t signed in. Run: gh auth login');
if (run('gh', ['release', 'view', tag], { quiet: true }).ok) stop(`${tag} is already published. Raise the version in package.json for a new release.`);

// 5. Publish.
const notesFile = path.join(os.tmpdir(), `iptviewer-notes-${version}.md`);
fs.writeFileSync(notesFile, `${notes}\n`);
console.log(`Publishing ${tag} (${head.slice(0, 7)}) with:\n${files.map((f) => `  ${path.basename(f)}  ${(fs.statSync(f).size / 1048576).toFixed(1)} MB`).join('\n')}\n`);
const r = spawnSync('gh', ['release', 'create', tag, ...files, '--title', `IPTViewer ${version}`, '--notes-file', notesFile, '--target', head], { cwd: root, stdio: 'inherit' });
fs.rmSync(notesFile, { force: true });
if (r.status !== 0) stop('gh release create failed (see above).');
const url = run('gh', ['release', 'view', tag, '--json', 'url', '--jq', '.url']).out;
console.log(`\nPublished: ${url}\nInstalled apps pick it up within 6 hours (or at once with Settings → About & updates → Check now).`);
