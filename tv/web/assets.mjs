// Puts together the web files that go inside the TV app: the PC app's own interface and server code,
// unchanged, plus the TV's additions from this folder. Gradle runs it for every build:
//   node tv/web/assets.mjs <folder>
//
// In the TV app the server code (src/server.js and src/lib) runs in a Web Worker instead of in Node, so
// its "node:…" imports are pointed at small stand-ins (tv/web/node). See tv/README.md for the whole picture.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const out = path.resolve(process.argv[2] || 'web-assets');
const web = path.join(out, 'web');

const read = (...p) => fs.readFileSync(path.join(repo, ...p), 'utf8');
function write(file, data) {
  const to = path.join(web, file);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, data);
}
/** Every file in a folder and the folders in it, as paths relative to it. */
function files(dir, at = '') {
  return fs.readdirSync(path.join(dir, at), { withFileTypes: true }).flatMap((e) => {
    const p = at ? `${at}/${e.name}` : e.name;
    return e.isDirectory() ? files(dir, p) : [p];
  });
}
/** Replaces text that has to be there: when the PC app's file changed, the build stops instead of shipping a broken app. */
function swap(name, text, from, to) {
  if (!text.includes(from)) throw new Error(`tv/web/assets.mjs: ${name} no longer contains:\n${from}\nUpdate the TV build to match.`);
  return text.replace(from, () => to);
}

fs.rmSync(web, { recursive: true, force: true });

// ---------------------------------------------------------------- the interface
const PUBLIC = path.join(repo, 'src/public');
for (const f of files(PUBLIC)) write(f, fs.readFileSync(path.join(PUBLIC, f)));
write('vendor/hls.js', read('node_modules/hls.js/dist/hls.min.js'));
write('vendor/mpegts.js', read('node_modules/mpegts.js/dist/mpegts.js'));

// What it contains from others.
write('licences.txt', [
  read('tv/web/licences.txt'),
  `\n\nA. GNU Lesser General Public License 2.1 (FFmpeg)\n\n${read('tv/sound/COPYING.LGPLv2.1')}`,
  `\n\nB. Apache License 2.0\n\n${read('node_modules/mpegts.js/LICENSE')}`,
  `\n\nC. hls.js\n\n${read('node_modules/hls.js/LICENSE')}`,
].join('').replace(/\r\n/g, '\n').replace(/\f/g, ''));

// The TV's own scripts and styles. The PC player stays available as player-web.js: the TV's is built on it.
write('js/player-web.js', read('src/public/js/player.js'));
for (const dir of ['js', 'css']) {
  for (const f of files(path.join(here, dir))) write(`${dir}/${f}`, fs.readFileSync(path.join(here, dir, f)));
}

let html = read('src/public/index.html');
html = swap('index.html', html, 'content="width=device-width, initial-scale=1"', 'content="width=1280"');
// First of all: what the page needs to know about the TV, and the connection to the app around it.
html = swap('index.html', html, '<script src="/js/theme-boot.js"></script>',
  '<script src="/native/info.js"></script>\n  <script src="/js/boot.js"></script>\n  <script src="/js/theme-boot.js"></script>');
html = swap('index.html', html, '<link rel="stylesheet" href="/css/app.css">',
  '<link rel="stylesheet" href="/css/app.css">\n  <link rel="stylesheet" href="/css/tv.css">');
// Last: the TV around the interface (remote, on-screen keyboard, where the picture is).
html = swap('index.html', html, '<script type="module" src="/js/main.js"></script>',
  '<script type="module" src="/js/main.js"></script>\n  <script type="module" src="/js/tv-shell.js"></script>');
// The players for the browser are loaded only when they are needed (sharing in Watch together).
html = swap('index.html', html, '  <script src="/vendor/hls.js"></script>\n  <script src="/vendor/mpegts.js"></script>\n', '');
write('index.html', html);

// ---------------------------------------------------------------- the server code
const NODE = {
  'node:http': 'http.js', 'node:https': 'http.js', 'node:fs': 'fs.js', 'node:fs/promises': 'fsp.js', 'node:path': 'path.js',
  'node:url': 'url.js', 'node:os': 'os.js', 'node:crypto': 'crypto.js', 'node:zlib': 'zlib.js', 'node:stream': 'stream.js',
  'node:string_decoder': 'string_decoder.js', 'node:child_process': 'child_process.js',
};
globalThis.tvInfo = { key: '', relays: [] }; // (http.js wants this)
const standIns = new Map();
for (const f of new Set(Object.values(NODE))) standIns.set(f, await import(pathToFileURL(path.join(here, 'node', f))));

/** src/server.js only needs these to hand out the interface's files, which the TV app does itself (Api.kt). */
const UNUSED = ['src/server.js: fs.stat'];

/** The build stops when the server code starts to use something of Node's that the stand-ins don't have. */
function missing(name, what) {
  throw new Error(`tv/web/assets.mjs: ${name} uses ${what}, which has no stand-in in tv/web/node yet.`);
}
function forWorker(name, text) {
  const code = text.replace(/\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/.*/gm, '');
  return text.replace(/\bimport\s+(?:(\w+)\s+from\s+|\{([^}]*)\}\s+from\s+)?'(node:[\w/]+)'/g, (line, all, some, mod) => {
    const standIn = standIns.get(NODE[mod]);
    if (!standIn) missing(name, mod);
    for (const x of some?.split(',') ?? []) if (x.trim() && !(x.trim().split(/\s/)[0] in standIn)) missing(name, `${x.trim()} from ${mod}`);
    if (all) for (const [, x] of code.matchAll(new RegExp(`(?<![\\w./$])${all}\\.(\\w+)`, 'g'))) if (!(x in standIn.default) && !UNUSED.includes(`${name}: ${all}.${x}`)) missing(name, `${all}.${x} from ${mod}`);
    return line.replace(`'${mod}'`, `'/server/node/${NODE[mod]}'`);
  });
}
const own = files(path.join(here, 'lib')); // these take the place of the PC app's
write('server/server.js', forWorker('src/server.js', read('src/server.js')));
for (const f of files(path.join(repo, 'src/lib'))) if (!own.includes(f)) write(`server/lib/${f}`, forWorker(`src/lib/${f}`, read('src/lib', f)));
for (const f of files(path.join(here, 'node'))) write(`server/node/${f}`, fs.readFileSync(path.join(here, 'node', f)));
for (const f of own) write(`server/lib/${f}`, fs.readFileSync(path.join(here, 'lib', f)));
write('server/worker.js', fs.readFileSync(path.join(here, 'worker.js')));

// ---------------------------------------------------------------- websites
// Scripts that websites run first (Pages.kt). They are not part of the interface, so they go beside its folder.
write('../page-size.js', fs.readFileSync(path.join(here, 'page/page-size.js')));
// The same as in the PC app's YouTube section (src/yt-preload.cjs): the ad remover, also for YouTube's website, and
// what opens the side menu with ←. (It calls the app with a line in the console, see Pages.kt.)
function fromYouTube(name) {
  const code = read('src/yt-preload.cjs').match(new RegExp(`\\nfunction ${name}\\(\\w*\\) \\{\\n[\\s\\S]*?\\n\\}\\n`))?.[0];
  if (!code) throw new Error(`tv/web/assets.mjs: src/yt-preload.cjs no longer has its ${name}() function.`);
  return code.trim();
}
write('../youtube-tv.js', `(${fromYouTube('adfree')})();\n`);
write('../youtube-web.js', `(${fromYouTube('adfree')})();\n${fs.readFileSync(path.join(here, 'page/youtube-web.js'), 'utf8')}`);
// YouTube's "Exit" closes its window, which Android only lets a page do as long as it hasn't been anywhere else. So that
// calls the app, too.
write('../youtube-menu.js', `((call) => {
${fromYouTube('leaveLeft')}
leaveLeft(() => call('left'));
if (window === top) window.close = () => call('close');
})(console.debug.bind(console, 'IPTViewer:'));
`);

console.log(`Web files for the TV app: ${files(web).length} in ${web}`);
