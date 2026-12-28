/** Node's EventEmitter, small. */
export class Emitter {
  #fns = new Map();

  on(name, fn) {
    if (!this.#fns.has(name)) this.#fns.set(name, []);
    this.#fns.get(name).push(fn);
    return this;
  }

  once(name, fn) {
    const one = (...args) => {
      this.off(name, one);
      fn(...args);
    };
    return this.on(name, one);
  }

  off(name, fn) {
    this.#fns.set(name, (this.#fns.get(name) || []).filter((f) => f !== fn));
    return this;
  }

  emit(name, ...args) {
    const list = this.#fns.get(name) || [];
    for (const fn of [...list]) fn.apply(this, args);
    return list.length > 0;
  }
}
