// Files. Paths under /data are the app's own folder on the TV (FileApi.kt); nothing else can be reached.
import { Emitter } from './events.js';
import { Readable } from './stream.js';
import { Buffer } from './buffer.js';

const DATA = '/data';
const inside = (p) => p === DATA || p.startsWith(`${DATA}/`);

function url(op, path, to) {
  if (!inside(path)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
  return `/native/fs/${op}?path=${encodeURIComponent(path)}${to ? `&to=${encodeURIComponent(to)}` : ''}`;
}

function check(status, text, path) {
  if (status === 200) return;
  const code = status === 404 ? 'ENOENT' : 'EIO';
  throw Object.assign(new Error(`${code}: ${status === 404 ? 'no such file' : text}: ${path}`), { code });
}

/** Waits for the answer: the server code reads its settings this way as it starts. */
function sync(op, path, { body = null, to } = {}) {
  const x = new XMLHttpRequest();
  x.open('POST', url(op, path, to), false);
  x.send(body);
  check(x.status, x.responseText, path);
  return x.responseText;
}

export async function ask(op, path, { body = null, to } = {}) {
  const r = await fetch(url(op, path, to), { method: 'POST', body });
  if (r.status !== 200) check(r.status, await r.text(), path);
  return r;
}

export function stats(s) {
  return { size: s.size, mtimeMs: s.mtime, isFile: () => s.file, isDirectory: () => !s.file };
}

function existsSync(path) {
  // The server code looks for VLC where Linux has it; on a TV that means: is the VLC app installed?
  if (path === '/usr/bin/vlc') {
    const x = new XMLHttpRequest();
    x.open('GET', '/native/vlc', false);
    x.send();
    return x.responseText === 'true';
  }
  if (!inside(path)) return false;
  try {
    sync('stat', path);
    return true;
  } catch {
    return false;
  }
}

function createReadStream(path) {
  let reader = null;
  return new Readable(async () => {
    reader ||= (await ask('read', path)).body.getReader();
    const { done, value } = await reader.read();
    return { done, value: value && new Buffer(value.buffer) };
  }, () => reader?.cancel().catch(() => {}));
}

/** Written in pieces of about a megabyte. */
class WriteStream extends Emitter {
  #path;
  #parts = [];
  #size = 0;
  #op = 'write'; // the first piece replaces the file, the others are added to it
  destroyed = false;

  constructor(path) {
    super();
    this.#path = path;
  }

  async #save() {
    const body = Buffer.concat(this.#parts);
    this.#parts = [];
    this.#size = 0;
    const op = this.#op;
    this.#op = 'append';
    await ask(op, this.#path, { body });
  }

  write(chunk) {
    this.#parts.push(chunk);
    this.#size += chunk.length;
    return this.#size < 1024 * 1024 ? true : this.#save();
  }

  end() {
    this.#save().then(() => !this.destroyed && this.emit('finish'), (err) => this.destroy(err));
  }

  destroy(err) {
    if (this.destroyed) return;
    this.destroyed = true;
    this.#parts = [];
    if (err) this.emit('error', err);
  }
}

export default {
  existsSync,
  readFileSync: (path) => sync('read', path),
  writeFileSync: (path, text) => void sync('write', path, { body: text }),
  mkdirSync: (path) => void sync('mkdir', path),
  renameSync: (path, to) => void sync('rename', path, { to }),
  rmSync: (path) => void sync('rm', path),
  readdirSync: (path) => JSON.parse(sync('readdir', path)),
  statSync: (path) => stats(JSON.parse(sync('stat', path))),
  createReadStream,
  createWriteStream: (path) => new WriteStream(path),
};
