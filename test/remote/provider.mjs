// A pretend IPTV provider: an Xtream login (test / secret) with 207 channels, a guide and catch-up. Only this PC can
// reach it; the emulated TV does so as 10.0.2.2. The picture is a test pattern made with ffmpeg; without ffmpeg the
// channels stay black, which is fine for testing buttons.
//   node test/remote/provider.mjs [port]      (run.mjs starts it by itself)
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const GROUPS = [['1', 'News'], ['2', 'Sports'], ['3', 'Kids; Cartoons'], ['4', 'Radio']];
const CHANNELS = [ // id, name, group, days of catch-up
  [101, 'BBC One HD', '1', 3], [102, 'Sky News', '1', 0], [103, 'CNN International', '1', 0],
  [201, 'Sky Sports Main Event', '2', 7], [202, 'ESPN', '2', 0], [301, 'Cartoon Network', '3', 1],
  [404, 'Radio without a guide', '4', 0],
  ...Array.from({ length: 200 }, (_, i) => [1000 + i, `Channel ${String(i + 1).padStart(3, '0')} HD`, String(1 + (i % 3)), 0]),
];
const TITLES = ['Breakfast', 'Morning News', 'Homes Under the Hammer', 'Bargain Hunt', 'News at One', 'Doctors', 'Escape to the Country', 'Pointless', 'News at Six', 'The One Show', 'EastEnders', 'Drama: The Long Night', 'News at Ten'];
const HALF = 30 * 60e3;

function programmes(id, from, to) {
  const list = [];
  if (id !== 404) for (let t = Math.floor(from / HALF) * HALF; t < to; t += HALF) list.push([t, t + HALF, TITLES[(t / HALF + id) % TITLES.length], 'What happens in this programme, long enough to need a second line on the screen of a TV.']);
  return list;
}

function guide() {
  const now = Date.now();
  const time = (t) => `${new Date(t).toISOString().replace(/\D/g, '').slice(0, 12)}00 +0000`;
  let s = '<?xml version="1.0" encoding="UTF-8"?>\n<tv>\n';
  for (const [id, name] of CHANNELS) s += `<channel id="ch${id}"><display-name>${name}</display-name></channel>\n`;
  for (const [id] of CHANNELS) for (const [a, b, title, text] of programmes(id, now - 86400e3, now + 86400e3)) s += `<programme start="${time(a)}" stop="${time(b)}" channel="ch${id}"><title>${title}</title><desc>${text}</desc></programme>\n`;
  return `${s}</tv>`;
}

const clip = path.join(os.tmpdir(), 'iptviewer-remote-test', 'clip.ts');
function makeClip() {
  if (fs.existsSync(clip)) return true;
  fs.mkdirSync(path.dirname(clip), { recursive: true });
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=330', '-t', '10',
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'aac', '-ac', '2', '-f', 'mpegts', clip]);
  if (r.status === 0) return true;
  fs.rmSync(clip, { force: true });
  return false;
}

function send(res, { live }) {
  res.writeHead(200, { 'Content-Type': 'video/mp2t' });
  if (!hasClip) return res.flushHeaders();
  const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...(live ? ['-re'] : []), '-stream_loop', '-1', '-i', clip, ...(live ? [] : ['-t', '90']), '-c', 'copy', '-f', 'mpegts', '-'], { stdio: ['ignore', 'pipe', 'ignore'] });
  p.stdout.pipe(res);
  return res.on('close', () => p.kill());
}

const hasClip = makeClip();
const broken = new Map();
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const q = Object.fromEntries(u.searchParams);
  const json = (d) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
  const b64 = (s) => Buffer.from(s).toString('base64');
  if (u.pathname === '/_standalone') return json(standalone);
  if (u.pathname === '/player_api.php') {
    if (q.username !== 'test' || q.password !== 'secret') return json({ user_info: { auth: 0 } });
    const now = Math.floor(Date.now() / 1000);
    if (!q.action) {
      return json({
        user_info: { username: 'test', password: 'secret', auth: 1, status: 'Active', exp_date: String(now + 40 * 86400), is_trial: '0', active_cons: '0', max_connections: '1', allowed_output_formats: ['ts'] },
        server_info: { url: req.headers.host, server_protocol: 'http', timezone: 'UTC', timestamp_now: now, time_now: new Date().toISOString().slice(0, 19).replace('T', ' ') },
      });
    }
    if (q.action === 'get_live_categories') return json(GROUPS.map(([id, name]) => ({ category_id: id, category_name: name, parent_id: 0 })));
    if (q.action === 'get_live_streams') return json(CHANNELS.map(([id, name, group, days], i) => ({ num: i + 1, name, stream_type: 'live', stream_id: id, stream_icon: '', epg_channel_id: `ch${id}`, category_id: group, tv_archive: days ? 1 : 0, tv_archive_duration: days })));
    const id = Number(q.stream_id);
    const days = CHANNELS.find((c) => c[0] === id)?.[3] || 0;
    return json({ epg_listings: programmes(id, Date.now() - days * 86400e3, Date.now() + 6 * HALF).map(([a, b, title, text]) => ({ title: b64(title), description: b64(text), start_timestamp: String(a / 1000), stop_timestamp: String(b / 1000), has_archive: b < Date.now() ? 1 : 0 })) });
  }
  if (u.pathname === '/xmltv.php') {
    res.writeHead(200, { 'Content-Type': 'application/xml' });
    return res.end(guide());
  }
  // For the Web section: a text box in the middle (where the pointer starts), and enough to scroll.
  if (u.pathname === '/page') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end('<!doctype html><meta name="viewport" content="width=device-width"><title>Test page</title><style>body{margin:0;height:3000px;font:20px sans-serif}input{position:absolute;left:25%;top:20vh;width:50%;height:30vh;font-size:30px}</style><input placeholder="Type here"><a href="/page?2" style="position:absolute;top:70vh;left:45%">A link</a><button onclick="document.querySelector(\'div\').requestFullscreen()" style="position:absolute;top:52vh;left:25%;width:50%;height:12vh;font-size:20px">Full screen</button><div style="position:absolute;top:80vh;background:#246;color:#fff">As if it was a video</div>');
  }
  // Channels that don't work: /_break?id=… switches one off (and on again), and says how often somebody has tried it.
  if (u.pathname === '/_break') {
    const tries = broken.get(q.id);
    if (q.on) broken.delete(q.id);
    else broken.set(q.id, tries || 0);
    return json(tries || 0);
  }
  const live = u.pathname.match(/^\/live\/test\/secret\/(\d+)\.(ts|m3u8)$/);
  if (live && broken.has(live[1])) broken.set(live[1], broken.get(live[1]) + 1);
  else if (live?.[2] === 'ts') return send(res, { live: true });
  if (u.pathname.startsWith('/timeshift/test/secret/')) return send(res, { live: false });
  res.writeHead(404);
  return res.end();
});

/** Starts it, unless one runs that somebody started by hand. Returns the port. */
export async function serve(port = 9700) {
  for (;; port++) {
    if (await fetch(`http://127.0.0.1:${port}/_standalone`).then((r) => r.json(), () => false)) return port;
    if (await new Promise((done) => server.once('error', () => done(false)).listen(port, '127.0.0.1', () => done(true)))) return port;
  }
}

const standalone = !!process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename;
if (standalone) {
  const port = await serve(Number(process.argv[2] || 9700));
  console.log(`Pretend provider on http://127.0.0.1:${port} (test / secret)${hasClip ? '' : ', without a picture: ffmpeg not found'}`);
}
