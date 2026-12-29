// What the checks work with: press buttons, look at the screen, wait for something to happen.
import { see } from './see.mjs';

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function open(kind, options) {
  const { [kind === 'tv' ? 'startTV' : 'startPC']: start } = await import(`./${kind}.mjs`);
  const app = await start(options);
  let trail = [];

  const t = {
    ...app,
    app,
    /** Code with `app` (the interface's own object, src/public/js/main.js) and `tv` at hand. */
    eval: (code) => app.page.evaluate(`import('/js/main.js').then(async ({ app }) => { const tv = app.tv; return (${code}); })`),
    see: () => t.eval(`(${see})(app)`),

    /** Presses buttons one after the other: 'left', 'ok:800' (held for 800 ms), 'wait:300'. */
    async press(...buttons) {
      for (const b of buttons) {
        const [name, ms] = String(b).split(':');
        if (name !== 'wait' && !app.has(name)) throw new Error(`This remote has no button "${name}"`);
        if (name === 'wait') await sleep(Number(ms));
        else {
          trail.push(b);
          await app.press(name, ms && Number(ms));
          await sleep(60);
        }
      }
    },

    /** Waits until the screen is as it should be, or says what was there instead. */
    async sees(what, is, ms = 1500) {
      const end = Date.now() + ms;
      let s;
      do {
        s = await t.see();
        if (is(s)) return s;
        await sleep(40);
      } while (Date.now() < end);
      throw new Error(`${what}\n      pressed: ${trail.join(' ') || 'nothing yet'}\n      on the screen: ${t.describe(s)}`);
    },
    describe: (s) => [s.view, s.menu && 'side menu', s.covered && 'THE SIDE MENU IS OVER THE PAGE', s.watching && 'full screen', s.on.dialog && 'dialog', s.on.popup && 'pop-up', s.on.list && 'channel list', s.channel && `playing ${s.channel}`, `highlighted: ${s.lit.join(' + ') || 'NOTHING'}`, s.toast && `message: ${s.toast}`].filter(Boolean).join(', '),
    fail: (what) => { throw new Error(`${what}\n      pressed: ${trail.join(' ')}`); },

    /** Presses a button until the screen is as it should be, but at most [max] times. Returns how often. */
    async until(button, what, is, max) {
      for (let n = 1; n <= max; n++) {
        await t.press(button);
        try {
          await t.sees('', is, n === max ? 900 : 250);
          return n;
        } catch { /* once more */ }
      }
      return t.sees(`${what} after at most ${max}× ${button}`, is, 0);
    },

    /** A fresh start in a section, with nothing open over it. [play]: with this channel playing (and highlighted). [playlist] false: as if the app was new. */
    async go(view, { play, setup, playlist = true, ready = 1200 } = {}) {
      trail = [];
      if (!app.inFront()) app.toFront();
      const there = await t.eval('app.state.sources.length');
      if (t.provider && playlist && !there) await t.prepare(t.provider); // the last check removed it
      if (!playlist && there) await t.eval("Promise.all(app.state.sources.map((s) => fetch('/api/sources/' + s.id, { method: 'DELETE' }))).then(() => app.reloadState()).then(() => 1)");
      await t.eval(`(document.activeElement?.blur?.(), [...app.layers].reverse().forEach((l) => app.popLayer(l)), app.closeRail(), document.querySelector('#toasts').replaceChildren(), ${play ? '' : 'tv.stop(),'} 1)`);
      // (Without the channel of the check before, which Live TV and the guide would go back to.)
      await t.eval("import('/js/prefs.js').then(({ prefs }) => (app.source && prefs.setLast(app.source.id, { channel: '', group: '' }), 1))");
      if (view === 'web') await t.eval("(app.emit('web-clear'), 1)"); // (closes the page that is still open there)
      if (!playlist) await t.eval('app.twitch.ready.then(() => 1)'); // (then Live TV waits for the livestreams, and Twitch can be slow)
      await t.eval(`(app.liveGroup = '__all', app.showView('${view}', { force: true }), 1)`);
      await t.sees(`${view} opens`, (s) => s.view === view, 3000);
      if (play) {
        await t.eval(`(tv.play(app.itemById('${play}')), app.emit('jump', app.itemById('${play}')), 1)`);
        await t.sees('the channel plays', (s) => !!s.channel);
      }
      if (setup) await t.eval(`(${setup}, 1)`);
      // Lists fill a moment after the section opened.
      const end = Date.now() + ready;
      while (Date.now() < end && !(await t.see()).lit.length) await sleep(50);
      await sleep(120);
      return t.see();
    },

    /** The pretend provider as playlist, and nothing that could open a window on this PC. */
    async prepare(provider) {
      t.provider = provider;
      // (Not before the page is there: asking for the interface's scripts too early would start them on an empty page.)
      const there = "document.readyState === 'complete' && !!document.querySelector('#rail .rail-item') && !document.body.matches('.booting')";
      for (let i = 0; i < 150 && !(await app.page.evaluate(there).catch(() => false)); i++) await sleep(100);
      await t.eval("(window.open = () => null, app.openExternal = () => {}, HTMLInputElement.prototype.click = ((click) => function () { return this.type === 'file' ? undefined : click.call(this); })(HTMLInputElement.prototype.click), 1)");
      if (!provider || await t.eval('app.state.sources.length')) return;
      const source = { type: 'xtream', name: 'Test provider', server: `http://${app.host}:${provider}`, username: 'test', password: 'secret' };
      const problem = await t.eval(`fetch('/api/sources', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(source))} }).then((r) => r.json()).then((r) => r.error || app.reloadState().then(() => ''))`);
      if (problem) throw new Error(`The pretend provider: ${problem}`);
      await t.eval("(app.showView('live', { force: true }), 1)");
      await t.waitFor("app.itemById('101')");
      await t.waitFor("fetch('/api/epg/' + app.source.id + '/status').then((r) => r.json()).then((s) => s.status === 'ready')", 15000);
    },
    /** Waits until the code gives something true. */
    async waitFor(code, ms = 8000) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const r = await t.eval(code).then((x) => (typeof x === 'object' ? !!x : x), () => false);
        if (r) return r;
        await sleep(100);
      }
      return t.fail(`Waited in vain for ${code}`);
    },
    newTrail: () => { trail = []; },
    trail: () => trail.join(' '),
  };
  return t;
}
