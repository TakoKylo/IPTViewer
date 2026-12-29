// A friend in a Watch-together room: a second app, a window of the PC app on its own unseen desktop.
//
// The public relays through which the apps find each other are left out: this script carries those messages. All the
// rest (the picture, the chat, "change the channel") goes from app to app, as always.
import { open, sleep } from './kit.mjs';

const RELAY = `(window.relay ||= ((Real) => {
  const sockets = [];
  window.WebSocket = class {
    constructor(url, ...more) {
      if (!/broker\\./.test(url)) return new Real(url, ...more);
      this.readyState = 0;
      if (!/emqx/.test(url)) return; // one relay is enough
      sockets.push(this);
      setTimeout(() => { this.readyState = 1; this.onopen?.(); });
    }
    send(bytes) {
      const type = bytes[0] >> 4;
      if (type === 1) setTimeout(() => this.onmessage?.({ data: new Uint8Array([0x20, 2, 0, 0]).buffer })); // "connected"
      else if (type === 3) relay.out.push(btoa(String.fromCharCode(...bytes)));
    }
    close() { this.readyState = 3; this.onclose?.(); }
  };
  return {
    out: [],
    in: (m) => sockets.filter((s) => s.readyState === 1).forEach((s) => s.onmessage?.({ data: Uint8Array.from(atob(m), (c) => c.charCodeAt(0)).buffer })),
  };
})(window.WebSocket), 1)`;

async function meet(t, run) {
  const friend = await open('pc', { port: t.kind === 'tv' ? 9470 : 9480 });
  let on = true;
  let carry;
  try {
    await friend.prepare(t.provider);
    for (const x of [t, friend]) await x.page.evaluate(RELAY);
    carry = (async () => {
      while (on) {
        for (const from of [friend, t]) {
          for (const m of await from.page.evaluate('relay.out.splice(0)').catch(() => [])) {
            for (const to of [friend, t]) await to.page.evaluate(`(relay.in('${m}'), 1)`).catch(() => {});
          }
        }
        await sleep(50);
      }
    })();
    // Anna starts the room and shares her picture.
    await friend.eval("(app.together.setName('Anna'), 1)");
    await friend.go('live', { play: '101' });
    const code = await friend.eval('app.together.start()');
    await t.eval("(app.together.setName('Test'), 1)");
    await t.go('together');
    await t.eval(`app.together.join('${code}').then(() => 1)`);
    await t.waitFor('app.together.connected && tv.current?.room', 40000);
    await run(friend);
  } finally {
    on = false;
    await carry;
    await t.eval('(app.together.leave({ quiet: true }), 1)').catch(() => {});
    await friend.stop();
  }
}

let turn = Promise.resolve();
/** Meets Anna in a room, on its page, with her picture playing. (One room at a time: each is another app to open.) */
export function withFriend(t, run) {
  const mine = turn.then(() => meet(t, run));
  turn = mine.catch(() => {});
  return mine;
}
