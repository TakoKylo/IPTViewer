// Runs before everything else in the TV app. Connects the page to:
//  - the app around it, through window.native, like the PC app's preload.cjs does (player, web pages, …);
//  - the server code, which runs in a worker here: requests to /api/… go there instead of over the network.
(function () {
  const port = window.iptvNative; // put here by the app (Bridge.kt)
  const waiting = new Map();
  const listeners = new Map();
  let count = 0;

  port.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.event) {
      for (const fn of listeners.get(m.event) || []) fn(m.data);
      return;
    }
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error != null) w.reject(new Error(m.error));
    else w.resolve(m.result);
  };

  window.native = {
    tv: true,
    info: window.IPTV_INFO,
    call(name, ...args) {
      const own = calls[name];
      if (own) return own(...args);
      return new Promise((resolve, reject) => {
        waiting.set(++count, { resolve, reject });
        port.postMessage(JSON.stringify({ id: count, name, args }));
      });
    },
    /** Like call, when nobody needs the answer (many a second, for example while the pointer moves). */
    send(name, ...args) {
      port.postMessage(JSON.stringify({ name, args }));
    },
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
      return () => listeners.get(name).delete(fn);
    },
    /** Answers a call in the page itself (tv-shell.js). */
    handle(name, fn) {
      calls[name] = fn;
    },
  };

  window.native.send('hello');

  // Google TV's "now playing" card and the Assistant ("pause", "next channel"). Browsers have this built in; the
  // WebView leaves it to the app (NowPlaying.kt).
  if (!navigator.mediaSession) {
    const actions = new Map();
    window.MediaMetadata = class {
      constructor(m) {
        Object.assign(this, m);
      }
    };
    const session = {
      setActionHandler: (name, fn) => actions.set(name, fn),
      set metadata(m) {
        window.native.send('session', { title: m?.title || '', artist: m?.artist || '' });
      },
      set playbackState(state) {
        window.native.send('session', { state });
      },
    };
    Object.defineProperty(navigator, 'mediaSession', { value: session });
    window.native.on('session', (name) => actions.get(name)?.());
  }

  // ---------------------------------------------------------------- the server code
  const worker = new Worker('/server/worker.js', { type: 'module', name: 'server' });
  const asked = new Map();
  let ids = 0;
  worker.onmessage = ({ data }) => {
    asked.get(data.id)(data);
    asked.delete(data.id);
  };
  worker.onerror = (e) => console.error(`Server code: ${e.message} (${e.filename}:${e.lineno})`);
  const ask = (msg) => new Promise((resolve) => {
    asked.set(++ids, resolve);
    worker.postMessage({ id: ids, ...msg });
  });

  /** Calls a function in the server code directly (see worker.js). */
  window.native.server = async (call, ...args) => {
    const r = await ask({ call, args });
    if (r.error) throw new Error(r.error);
    return r.result;
  };

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, opts = {}) => {
    const url = new URL(input.url || input, location.href);
    // Video for the browser's own player still comes over the (local) network.
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/') || /^\/api\/(parked|proxy)\b/.test(url.pathname)) return realFetch(input, opts);
    const r = await ask({ request: { method: opts.method || 'GET', url: url.pathname + url.search, body: opts.body } });
    if (r.error) throw new TypeError(r.error);
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => JSON.parse(r.body), text: async () => r.body };
  };

  // ---------------------------------------------------------------- calls answered here
  const calls = {
    'window:state': async () => ({ fullscreen: true, maximized: true }),
    // The window behind the page has the theme's colour: the page itself is see-through (tv.css).
    'app:theme': async () => {
      const style = getComputedStyle(document.documentElement);
      window.native.send('background', style.getPropertyValue('--bg').trim());
    },
    'update:install': async () => {
      const plan = await window.native.server('updater.plan', { restart: true });
      return plan ? window.native.call('update:run', plan.file) : false;
    },
  };
})();
