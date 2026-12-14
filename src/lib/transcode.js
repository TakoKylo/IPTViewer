// Compatibility mode: runs a channel through ffmpeg so streams the built-in
// player can't decode (Dolby AC-3 / E-AC-3 audio, MPEG-2 video, ...) still play.
// Audio is always converted to AAC (cheap). Video is copied when it is H.264
// (or H.265 where the PC can decode it) and only re-encoded otherwise.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError, describeStatus } from './http.js';

const EXE = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
const procs = new Set();
let cache = null; // { key, at, result }

const readdir = (dir) => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
};

function candidates(custom) {
  const list = [];
  if (custom) list.push(custom);
  if (process.env.IPTVIEWER_FFMPEG) list.push(process.env.IPTVIEWER_FFMPEG);
  if (process.resourcesPath) list.push(path.join(process.resourcesPath, 'ffmpeg', EXE));
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    const d = dir.trim().replace(/^"|"$/g, '');
    if (d) list.push(path.join(d, EXE));
  }
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA;
    if (local) {
      list.push(path.join(local, 'Microsoft', 'WinGet', 'Links', EXE));
      const pk = path.join(local, 'Microsoft', 'WinGet', 'Packages');
      for (const d of readdir(pk).filter((x) => /ffmpeg/i.test(x))) {
        const base = path.join(pk, d);
        list.push(path.join(base, 'bin', EXE));
        for (const sub of readdir(base)) list.push(path.join(base, sub, 'bin', EXE));
      }
    }
    for (const root of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], 'C:\\']) {
      if (root) list.push(path.join(root, 'ffmpeg', 'bin', EXE));
    }
    if (process.env.ChocolateyInstall) list.push(path.join(process.env.ChocolateyInstall, 'bin', EXE));
    if (process.env.USERPROFILE) list.push(path.join(process.env.USERPROFILE, 'scoop', 'shims', EXE));
  } else {
    list.push('/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg');
  }
  return list;
}

function probeBinary(file) {
  try {
    if (!fs.statSync(file).isFile()) return null;
    const v = spawnSync(file, ['-hide_banner', '-version'], { timeout: 8000, windowsHide: true, encoding: 'utf8' });
    if (v.status !== 0 || !/ffmpeg version/i.test(v.stdout)) return null;
    const e = spawnSync(file, ['-hide_banner', '-encoders'], { timeout: 8000, windowsHide: true, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
    const enc = String(e.stdout || '');
    const h264 = ['libx264', 'h264_mf'].find((x) => new RegExp(`\\s${x}\\s`).test(enc)) || null;
    return { path: file, version: (v.stdout.match(/ffmpeg version (\S+)/i) || [])[1] || '?', h264 };
  } catch {
    return null;
  }
}

/** Checks one specific file (for the custom path setting). */
export function checkFfmpeg(file) {
  return file && fs.existsSync(file) ? probeBinary(file) : null;
}

/** Locates a working ffmpeg. Results are cached; a miss is re-checked after a minute. */
export function findFfmpeg(custom = '') {
  const key = custom || '';
  if (cache && cache.key === key && (cache.result ? fs.existsSync(cache.result.path) : Date.now() - cache.at < 60000)) {
    return cache.result;
  }
  let result = null;
  const seen = new Set();
  for (const c of candidates(custom)) {
    const k = c.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    if (!fs.existsSync(c)) continue;
    result = probeBinary(c);
    if (result) break;
  }
  cache = { key, at: Date.now(), result };
  return result;
}

export function killAll() {
  for (const p of procs) {
    try {
      p.kill('SIGKILL');
    } catch {
      /* gone */
    }
  }
  procs.clear();
}

function args(url, ua, video, ff) {
  const a = [
    '-hide_banner', '-nostdin', '-nostats', '-loglevel', 'info',
    '-fflags', '+genpts+discardcorrupt', '-analyzeduration', '3000000', '-probesize', '5000000',
  ];
  if (/^https?:/i.test(url)) {
    a.push('-user_agent', ua, '-rw_timeout', '15000000', '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_on_network_error', '1', '-reconnect_delay_max', '5');
  }
  a.push('-i', url, '-map', '0:v:0?', '-map', '0:a:0?', '-sn', '-dn');
  if (video === 'encode') {
    a.push('-vf', 'yadif=0:-1:1');
    if (ff.h264 === 'h264_mf') a.push('-c:v', 'h264_mf', '-b:v', '6M', '-pix_fmt', 'yuv420p');
    else a.push('-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-crf', '21', '-maxrate', '10M', '-bufsize', '20M', '-g', '50', '-pix_fmt', 'yuv420p');
  } else {
    a.push('-c:v', 'copy');
  }
  a.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2', '-ar', '48000');
  a.push('-f', 'mpegts', '-muxdelay', '0', '-muxpreload', '0', '-flush_packets', '1', 'pipe:1');
  return a;
}

function friendly(lines) {
  const all = lines.join('\n');
  const http = all.match(/Server returned (\d{3})|HTTP error (\d{3})/);
  if (http) return describeStatus(Number(http[1] || http[2]));
  if (/Connection refused/i.test(all)) return 'The provider refused the connection.';
  if (/timed out|Operation timed out/i.test(all)) return 'The channel did not respond in time. It may be offline.';
  if (/Invalid data found|could not find codec parameters|no streams/i.test(all)) return 'The channel did not send any playable video. It may be offline.';
  if (/Unknown encoder|Unrecognized option/i.test(all)) return 'Your ffmpeg version is missing something compatibility mode needs. Try a newer ffmpeg build.';
  const last = lines.filter((l) => l.trim() && !/^\s/.test(l)).at(-1);
  return `Compatibility mode could not open this channel${last ? ` (${last.trim().slice(0, 160)})` : ''}.`;
}

/** Starts ffmpeg and exposes promises for the probed input streams and the first output bytes. */
function run(ff, url, ua, video) {
  const proc = spawn(ff.path, args(url, ua, video, ff), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.add(proc);
  const lines = [];
  const streams = [];
  let mapped = false;
  let exited = false;
  let resolveProbe;
  let rejectProbe;
  const probe = new Promise((res, rej) => {
    resolveProbe = res;
    rejectProbe = rej;
  });

  let partial = '';
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (d) => {
    partial += d;
    const parts = partial.split(/\r?\n|\r/);
    partial = parts.pop();
    for (const line of parts) {
      lines.push(line);
      if (lines.length > 300) lines.shift();
      if (mapped) continue;
      if (/^Stream mapping:|^Output #0/.test(line)) {
        mapped = true;
        resolveProbe(streams);
        continue;
      }
      const m = /Stream #0:\d+\S*: (Video|Audio): ([\w-]+)/.exec(line);
      if (m) {
        const s = { type: m[1].toLowerCase(), codec: m[2] };
        const wh = /, (\d{2,5})x(\d{2,5})/.exec(line);
        if (wh) Object.assign(s, { width: +wh[1], height: +wh[2] });
        streams.push(s);
      }
    }
  });
  proc.stderr.on('error', () => {});
  proc.stdout.on('error', () => {});

  const kill = () => {
    if (exited) return;
    try {
      proc.kill('SIGKILL');
    } catch {
      /* gone */
    }
  };
  const exitError = () => new HttpError(502, friendly(lines));
  proc.on('error', (err) => {
    exited = true;
    procs.delete(proc);
    rejectProbe(new HttpError(500, `ffmpeg could not be started (${err.message})`));
  });
  proc.on('exit', () => {
    exited = true;
    procs.delete(proc);
    if (!mapped) rejectProbe(exitError());
  });

  const firstBytes = () => new Promise((resolve, reject) => {
    const out = proc.stdout;
    const timer = setTimeout(() => {
      cleanup();
      reject(new HttpError(504, 'The channel did not send any video in time. It may be offline.'));
    }, 25000);
    const onData = (c) => {
      out.pause();
      cleanup();
      resolve(c);
    };
    const onEnd = () => {
      cleanup();
      reject(exitError());
    };
    function cleanup() {
      clearTimeout(timer);
      out.off('data', onData);
      out.off('end', onEnd);
    }
    out.on('data', onData);
    out.on('end', onEnd);
  });

  const probeTimeout = setTimeout(() => rejectProbe(new HttpError(504, 'The channel did not respond in time. It may be offline.')), 30000);
  probe.finally(() => clearTimeout(probeTimeout)).catch(() => {});
  return { proc, probe, firstBytes, kill };
}

/**
 * Opens `url` through ffmpeg. `handle.abort` is kept pointing at the running
 * process so the caller can cancel it at any time (e.g. when the user zaps away).
 */
export async function openCompat(ff, url, ua, { hevc = false, handle }) {
  if (!ff) throw new HttpError(501, 'Compatibility mode needs ffmpeg, which was not found on this PC.');
  let r = run(ff, url, ua, 'copy');
  handle.abort = r.kill;
  let streams;
  try {
    streams = await r.probe;
    const video = streams.find((s) => s.type === 'video');
    const audio = streams.find((s) => s.type === 'audio');
    const copyable = !video || video.codec === 'h264' || (hevc && video.codec === 'hevc');
    if (!copyable) {
      if (!ff.h264) throw new HttpError(501, `This channel uses ${video.codec} video and your ffmpeg can't convert it to H.264.`);
      r.kill();
      r = run(ff, url, ua, 'encode');
      handle.abort = r.kill;
      await r.probe;
    }
    const head = await r.firstBytes();
    return {
      stream: r.proc.stdout,
      head,
      abort: r.kill,
      info: {
        video: video?.codec || null,
        audio: audio?.codec || null,
        width: video?.width || null,
        height: video?.height || null,
        videoMode: !video ? 'none' : copyable ? 'copy' : 'encode',
      },
    };
  } catch (err) {
    r.kill();
    throw err instanceof HttpError ? err : new HttpError(502, err.message || 'Compatibility mode failed');
  }
}
