// Do the stand-ins for Node (tv/web/node) do the same as Node itself?   node --test tv/test/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import nodePath from 'node:path';
import nodeCrypto from 'node:crypto';
import nodeZlib from 'node:zlib';
import { Buffer as NodeBuffer } from 'node:buffer';
import path from '../web/node/path.js';
import crypto from '../web/node/crypto.js';
import zlib from '../web/node/zlib.js';
import { Buffer } from '../web/node/buffer.js';
import { Readable } from '../web/node/stream.js';
import { StringDecoder } from '../web/node/string_decoder.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('paths', () => {
  const some = ['/data', '/data/', '/data/cache/a.json', '/', 'a', 'a/b.txt', './a/../b', '../x', '/a/../../b', '/a//b/./c/', '.hidden', 'x.tar.gz', 'x.', '/data/x.', ''];
  for (const p of some) {
    for (const f of ['normalize', 'dirname', 'basename', 'extname']) {
      if (f === 'normalize' && p.endsWith('/') && p !== '/') continue; // Node keeps a last slash
      assert.equal(path[f](p), nodePath.posix[f](p), `${f}(${p})`);
    }
    for (const q of some) {
      if (q.endsWith('/') || (!q && p.endsWith('/'))) continue;
      assert.equal(path.join(p, q), nodePath.posix.join(p, q), `join(${p}, ${q})`);
    }
  }
  assert.equal(path.resolve('/data', 'x', '../y'), '/data/y');
  assert.equal(path.resolve('/data', '/other'), '/other');
});

test('hashes, of texts and of data in pieces', () => {
  for (const name of ['sha1', 'sha256']) {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 128, 1000, 100_003]) {
      const data = nodeCrypto.randomBytes(n);
      const h = crypto.createHash(name);
      for (let at = 0; at < n; at += 37) h.update(data.subarray(at, at + 37));
      assert.equal(h.digest('hex'), nodeCrypto.createHash(name).update(data).digest('hex'), `${name} of ${n} bytes`);
    }
    assert.equal(crypto.createHash(name).update('Çok güzel 📺').digest('hex'), nodeCrypto.createHash(name).update('Çok güzel 📺').digest('hex'));
  }
  assert.throws(() => crypto.createHash('md5'));
  assert.equal(crypto.randomBytes(8).toString('hex').length, 16);
});

test('Buffer: base64 as forgiving as in Node, hex, latin1', () => {
  for (const s of ['', 'TmV3cyBhdCBUZW4=', 'TmV3cyBhdCBUZW4', ' TmV3\ncyBh dCBUZW4=', 'w4dvayBHw7x6ZWw=', '_-_-', 'a', 'ab', 'abc', 'YWJj=ZGVm', '%%%']) {
    assert.equal(Buffer.from(s, 'base64').toString('hex'), NodeBuffer.from(s, 'base64').toString('hex'), JSON.stringify(s));
  }
  const bytes = nodeCrypto.randomBytes(20_000);
  const b = Buffer.from(bytes);
  for (const enc of ['hex', 'base64', 'latin1', 'utf8']) assert.equal(b.toString(enc), bytes.toString(enc), enc);
  assert.equal(Buffer.byteLength('Çok 📺'), NodeBuffer.byteLength('Çok 📺'));
  assert.equal(Buffer.concat([Buffer.from('a'), Buffer.from('Ç'), Buffer.from('')]).toString(), 'aÇ');
});

test('texts whose characters are cut in half', () => {
  const text = '\uFEFFFilm: Çok Güzel 📺 日本語';
  const bytes = NodeBuffer.from(text);
  for (let n = 1; n < 6; n++) {
    const d = new StringDecoder('utf8');
    let out = '';
    for (let at = 0; at < bytes.length; at += n) out += d.write(bytes.subarray(at, at + n));
    assert.equal(out + d.end(), text);
  }
});

test('streams: for await, pause, errors, destroy', async () => {
  const got = [];
  for await (const x of Readable.from([1, 2, 3])) got.push(x);
  assert.deepEqual(got, [1, 2, 3]);

  // Nothing arrives between pause and resume, and nothing gets lost.
  const s = Readable.from((async function* () { for (let i = 0; i < 6; i++) yield i; })());
  const seen = [];
  const events = [];
  s.on('end', () => events.push('end')).on('close', () => events.push('close'));
  s.on('data', (x) => {
    seen.push(x);
    if (x === 2) s.pause();
  });
  await sleep(20);
  assert.deepEqual(seen, [0, 1, 2]);
  s.resume();
  await sleep(20);
  assert.deepEqual(seen, [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(events, ['end', 'close']);
  assert.equal(s.readableEnded, true);

  const bad = new Readable(async () => { throw new Error('gone'); });
  await assert.rejects(async () => { for await (const _ of bad) ; }, /gone/);

  let cancelled = 0;
  const open = new Readable(() => new Promise(() => {}), () => cancelled++);
  open.on('data', () => {});
  open.destroy();
  open.destroy();
  assert.equal(cancelled, 1);
  assert.equal(open.readableEnded, false);
});

test('unpacking gzip', async () => {
  const text = '<tv>'.repeat(50_000);
  const packed = nodeZlib.gzipSync(text);
  const pieces = [];
  for (let at = 0; at < packed.length; at += 100) pieces.push(new Uint8Array(packed.subarray(at, at + 100)));
  let out = '';
  for await (const x of Readable.from(pieces).pipe(zlib.createGunzip())) out += x.toString();
  assert.equal(out.length, text.length);
  assert.equal(out === text, true);
});
