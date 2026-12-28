// node:http and node:https for the TV app.
//
// Outside requests: a web page can't choose its user agent or read other sites' answers, so the app makes
// them (Upstream.kt) and passes them on. The first line of what it sends is the status and headers (or what
// went wrong, with the code Node would give it), the rest is the body as it comes in.
//
// The server side: the interface doesn't use the network for its /api requests, they come as messages (worker.js).
import { Emitter } from './events.js';
import { Readable } from './stream.js';
import { Buffer } from './buffer.js';

const { key, relays } = tvInfo;
// A browser keeps at most 6 connections to one address. Several addresses of this same TV make room for
// more requests at once (a slow guide download must not hold up everything else).
const busy = new Map(relays.map((r) => [r, 0]));
const run = Date.now().toString(36);
let count = 0;

/** With this header an answer's body isn't sent here: the app holds on to it for the player (lib/stream.js). */
export const PARK = 'x-park';

class ClientRequest extends Emitter {
  #id = `${run}-${++count}`;
  #ctrl = new AbortController();
  #done = false; // nothing left to cancel
  #opts;

  constructor(url, { method = 'GET', headers = {} } = {}) {
    super();
    const { [PARK]: park, ...rest } = headers;
    delete rest.Connection; // the app's HTTP client looks after connections itself
    this.#opts = { key, id: this.#id, url: String(url), method, headers: rest, park: !!park };
  }

  end(body) {
    this.#send(body).catch((err) => {
      if (this.#done) return;
      this.#done = true;
      this.emit('error', err);
    });
  }

  async #send(body) {
    const relay = [...busy].sort((a, b) => a[1] - b[1])[0][0];
    busy.set(relay, busy.get(relay) + 1);
    let left = false;
    const leave = () => {
      if (!left) busy.set(relay, busy.get(relay) - 1);
      left = true;
    };
    try {
      const r = await fetch(`${relay}/native/http`, { method: 'POST', body: JSON.stringify({ ...this.#opts, body }), signal: this.#ctrl.signal });
      if (!r.ok) throw new Error(`The app's own connection failed (HTTP ${r.status})`);
      const reader = r.body.getReader();
      let head = new Uint8Array(0);
      let end = -1;
      while (end < 0) {
        const { done, value } = await reader.read();
        if (done) throw new Error('The app\'s own connection was cut off');
        head = Buffer.concat([head, value]);
        end = head.indexOf(10);
      }
      const info = JSON.parse(head.subarray(0, end).toString());
      if (info.code) throw Object.assign(new Error(info.message), { code: info.code });

      let first = head.subarray(end + 1);
      const cancel = () => {
        this.destroy();
        leave();
      };
      const res = new Readable(this.#opts.park
        ? () => new Promise(() => {}) // the body stays with the app
        : async () => {
          if (first.length) {
            const value = first;
            first = [];
            return { done: false, value };
          }
          let part;
          try {
            part = await reader.read();
          } catch (err) {
            leave();
            throw Object.assign(new Error('The connection dropped'), { code: 'ECONNRESET', cause: err });
          }
          if (part.done) {
            this.#done = true;
            leave();
          }
          return { done: part.done, value: part.value && new Buffer(part.value.buffer, part.value.byteOffset, part.value.length) };
        }, cancel);
      if (this.#opts.park) leave();
      res.statusCode = info.status;
      res.headers = { ...info.headers, ...(this.#opts.park ? { [PARK]: this.#id } : {}) };
      this.emit('response', res);
    } catch (err) {
      leave();
      throw err;
    }
  }

  destroy() {
    if (this.#done) return this;
    this.#done = true;
    this.#ctrl.abort();
    // The app only notices a closed connection when it has something to send; tell it to stop.
    fetch('/native/cancel', { method: 'POST', body: this.#id }).catch(() => {});
    return this;
  }
}

class Server extends Emitter {
  listen() {
    queueMicrotask(() => this.emit('listening'));
    return this;
  }

  address() {
    return { port: Number(location.port) };
  }
}

let handler = null;

/** Answers one request of the interface: { method, url, body } → { status, body }. */
export function serve({ method, url, body }) {
  return new Promise((resolve) => {
    const out = [];
    let status = 200;
    const req = {
      method,
      url,
      headers: { host: location.host, 'content-type': 'application/json' },
      async* [Symbol.asyncIterator]() {
        if (body) yield Buffer.from(body);
      },
    };
    const res = {
      headersSent: false,
      writeHead(s) {
        status = s;
        res.headersSent = true;
        return res;
      },
      write: (x) => out.push(x),
      end(x) {
        if (x != null) out.push(x);
        resolve({ status, body: out.map((v) => (typeof v === 'string' ? v : Buffer.from(v).toString())).join('') });
      },
      destroy: () => resolve({ status: 500, body: '' }),
      on: () => res,
    };
    handler(req, res);
  });
}

export default {
  Agent: class {},
  request: (url, opts) => new ClientRequest(url, opts),
  createServer(fn) {
    handler = fn;
    return new Server();
  },
};
