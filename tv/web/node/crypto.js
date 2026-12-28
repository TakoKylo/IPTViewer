import { Buffer } from './buffer.js';

export function randomBytes(n) {
  return crypto.getRandomValues(new Buffer(n));
}

const rol = (x, n) => (x << n) | (x >>> (32 - n));
const ror = (x, n) => (x >>> n) | (x << (32 - n));

// The browser's own hashing only works asynchronously; the server code needs the answer right away.
const SHA1 = {
  init: [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0],
  w: new Int32Array(80),
  block(h, data, at) {
    const w = SHA1.w;
    for (let i = 0; i < 16; i++, at += 4) w[i] = (data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3];
    for (let i = 16; i < 80; i++) w[i] = rol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    let [a, b, c, d, e] = h;
    for (let i = 0; i < 80; i++) {
      const f = i < 20 ? ((b & c) | (~b & d)) + 0x5a827999
        : i < 40 ? (b ^ c ^ d) + 0x6ed9eba1
          : i < 60 ? ((b & c) | (b & d) | (c & d)) + 0x8f1bbcdc
            : (b ^ c ^ d) + 0xca62c1d6;
      const t = (rol(a, 5) + f + e + w[i]) | 0;
      e = d;
      d = c;
      c = rol(b, 30);
      b = a;
      a = t;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
  },
};

const SHA256 = {
  init: [],
  k: new Int32Array(64),
  w: new Int32Array(64),
  block(h, data, at) {
    const { w, k } = SHA256;
    for (let i = 0; i < 16; i++, at += 4) w[i] = (data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3];
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15];
      const y = w[i - 2];
      w[i] = w[i - 16] + (ror(x, 7) ^ ror(x, 18) ^ (x >>> 3)) + w[i - 7] + (ror(y, 17) ^ ror(y, 19) ^ (y >>> 10));
    }
    let [a, b, c, d, e, f, g, i7] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (i7 + (ror(e, 6) ^ ror(e, 11) ^ ror(e, 25)) + ((e & f) ^ (~e & g)) + k[i] + w[i]) | 0;
      const t2 = ((ror(a, 2) ^ ror(a, 13) ^ ror(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      i7 = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += i7;
  },
};
// Its constants: the fractions of the square roots of the first 8 primes and the cube roots of the first 64.
for (let n = 2, i = 0; i < 64; n++) {
  let prime = true;
  for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
  if (!prime) continue;
  const frac = (x) => ((x - Math.floor(x)) * 0x100000000) | 0;
  if (i < 8) SHA256.init.push(frac(Math.sqrt(n)));
  SHA256.k[i++] = frac(Math.cbrt(n));
}

const encoder = new TextEncoder();

class Hash {
  constructor(algo) {
    this.algo = algo;
    this.h = Int32Array.from(algo.init);
    this.rest = new Uint8Array(64);
    this.used = 0;
    this.size = 0;
  }

  update(data) {
    const b = typeof data === 'string' ? encoder.encode(data) : data;
    this.size += b.length;
    let at = 0;
    if (this.used) {
      at = Math.min(64 - this.used, b.length);
      this.rest.set(b.subarray(0, at), this.used);
      this.used += at;
      if (this.used < 64) return this;
      this.algo.block(this.h, this.rest, 0);
      this.used = 0;
    }
    for (; at + 64 <= b.length; at += 64) this.algo.block(this.h, b, at);
    this.rest.set(b.subarray(at), 0);
    this.used = b.length - at;
    return this;
  }

  digest(enc) {
    const end = new Uint8Array(this.used < 56 ? 64 : 128);
    end.set(this.rest.subarray(0, this.used));
    end[this.used] = 0x80;
    const view = new DataView(end.buffer);
    view.setUint32(end.length - 8, Math.floor(this.size / 0x20000000));
    view.setUint32(end.length - 4, (this.size << 3) >>> 0);
    for (let at = 0; at < end.length; at += 64) this.algo.block(this.h, end, at);
    const out = new Buffer(this.h.length * 4);
    const o = new DataView(out.buffer);
    this.h.forEach((x, i) => o.setInt32(i * 4, x));
    return enc ? out.toString(enc) : out;
  }
}

export function createHash(name) {
  const algo = { sha1: SHA1, sha256: SHA256 }[name];
  if (!algo) throw new Error(`Hash ${name} is not supported here`);
  return new Hash(algo);
}

export default { randomBytes, createHash };
