import { Emitter } from './events.js';

/** A readable stream like Node's: events, for await, pause / resume, destroy and pipe. */
export class Readable extends Emitter {
  #next;
  #cancel;
  #paused = true;
  #pumping = false;
  #held = null; // a piece that arrived after pause()

  /** next: like an iterator's; cancel: called once when the stream is closed before its end. */
  constructor(next, cancel = () => {}) {
    super();
    this.#next = next;
    this.#cancel = cancel;
    this.destroyed = false;
    this.readableEnded = false;
  }

  static from(iterable) {
    const it = iterable[Symbol.asyncIterator]?.() ?? iterable[Symbol.iterator]();
    return new Readable(() => it.next(), () => it.return?.());
  }

  on(name, fn) {
    super.on(name, fn);
    if (name === 'data') this.resume();
    return this;
  }

  pause() {
    this.#paused = true;
    return this;
  }

  resume() {
    this.#paused = false;
    this.#pump();
    return this;
  }

  async #read() {
    const r = this.#held || await this.#next();
    this.#held = null;
    if (r.done && !this.destroyed) {
      this.readableEnded = true;
      queueMicrotask(() => {
        this.emit('end');
        this.#close();
      });
    }
    return r;
  }

  async #pump() {
    if (this.#pumping) return;
    this.#pumping = true;
    try {
      while (!this.#paused && !this.destroyed && !this.readableEnded) {
        const r = await this.#read();
        if (r.done || this.destroyed) break;
        if (this.#paused) this.#held = r;
        else this.emit('data', r.value);
      }
    } catch (err) {
      this.destroy(err);
    } finally {
      this.#pumping = false;
    }
  }

  #close() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('close');
  }

  destroy(err) {
    if (this.destroyed) return this;
    this.destroyed = true;
    if (!this.readableEnded) this.#cancel();
    queueMicrotask(() => {
      if (err) this.emit('error', err);
      this.emit('close');
    });
    return this;
  }

  [Symbol.asyncIterator]() {
    return {
      next: async () => {
        if (this.destroyed || this.readableEnded) return { done: true, value: undefined };
        try {
          return await this.#read();
        } catch (err) {
          this.destroy(err);
          throw err;
        }
      },
      return: async () => {
        this.destroy();
        return { done: true, value: undefined };
      },
    };
  }

  /** Into a gunzip (zlib.js) or a file (fs.js). Waits while the other side is still busy with a piece. */
  pipe(to) {
    this.on('data', (chunk) => {
      const busy = to.write(chunk);
      if (typeof busy?.then !== 'function') return;
      this.pause();
      busy.then(() => this.resume(), (err) => to.destroy(err));
    });
    this.on('end', () => to.end());
    return to;
  }
}

export default { Readable };
