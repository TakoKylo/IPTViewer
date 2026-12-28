const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder('utf-8', { ignoreBOM: true });

/** As much of Node's Buffer as the server code uses. */
export class Buffer extends Uint8Array {
  static from(v, enc) {
    if (typeof v !== 'string') return v instanceof ArrayBuffer ? new Buffer(v) : new Buffer(v.buffer ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : new Uint8Array(v).buffer);
    if (enc === 'base64' || enc === 'base64url') {
      // As forgiving as Node: skips anything that isn't base64, both alphabets, padding or not.
      const s = v.split('=')[0].replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/]/g, '');
      const bin = atob(s.length % 4 === 1 ? s.slice(0, -1) : s);
      const b = new Buffer(bin.length);
      for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
      return b;
    }
    return new Buffer(utf8.encode(v).buffer);
  }

  static byteLength(s) {
    return typeof s === 'string' ? utf8.encode(s).length : s.byteLength;
  }

  static concat(list) {
    const b = new Buffer(list.reduce((n, x) => n + x.length, 0));
    let at = 0;
    for (const x of list) {
      b.set(x, at);
      at += x.length;
    }
    return b;
  }

  static isBuffer(v) {
    return v instanceof Buffer;
  }

  toString(enc) {
    if (enc === 'hex') return Array.from(this, (x) => x.toString(16).padStart(2, '0')).join('');
    if (enc === 'latin1' || enc === 'binary' || enc === 'base64') {
      let s = '';
      for (let i = 0; i < this.length; i += 8192) s += String.fromCharCode(...Uint8Array.prototype.subarray.call(this, i, i + 8192));
      return enc === 'base64' ? btoa(s) : s;
    }
    return fromUtf8.decode(this);
  }
}
