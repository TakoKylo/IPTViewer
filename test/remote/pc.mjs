// The PC app: its real window, on a Windows desktop nobody sees, with real key presses.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { connect, offline } from './cdp.mjs';
import { sleep } from './kit.mjs';

const repo = path.resolve(import.meta.dirname, '../..');

// Windows' key codes. A remote's Back, ☰ and Home arrive as the browser keys.
const KEYS = {
  up: 0x26, down: 0x28, left: 0x25, right: 0x27, ok: 0x0D, back: 0xA6, menu: 0x5D, home: 0xAC,
  esc: 0x1B, backspace: 0x08, f10: 0x79, pgup: 0x21, pgdn: 0x22, space: 0x20, slash: 0xBF,
  play: 0xB3, stop: 0xB2, next: 0xB0, prev: 0xB1,
};
for (let i = 0; i < 10; i++) KEYS[i] = 0x30 + i;
for (const c of 'abcdefghijklmnopqrstuvwxyz') KEYS[c] = c.toUpperCase().charCodeAt(0);
// Buttons that aren't keys to Windows: it tells the window what they mean.
const COMMANDS = { chup: 51, chdown: 52, ff: 49, rew: 50, mouseback: 1 };

/**
 * Starts the app from the source code, or a built one (IPTVIEWER_EXE). Each [port] has a desktop and a (new, empty)
 * profile of its own, so several can run at the same time.
 */
export async function startPC({ port = 9555, size = [1280, 720], keep = false, tries = 5 } = {}) {
  const data = path.join(os.tmpdir(), 'iptviewer-remote-test', `pc-${port}`);
  if (!keep) fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'window.json'), JSON.stringify({ x: 40, y: 40, width: size[0], height: size[1] }));

  const desk = spawn('pwsh', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, 'pc-desktop.ps1'), '-Name', `iptviewer-test-${port}`],
    { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, IPTVIEWER_DATA: data } });
  const lines = readline.createInterface({ input: desk.stdout })[Symbol.asyncIterator]();
  await lines.next();
  let last = Promise.resolve();
  const ask = (command) => (last = last.catch(() => {}).then(async () => {
    desk.stdin.write(`${command}\n`);
    const answer = (await lines.next()).value || 'error: the desktop is gone';
    if (answer.startsWith('error')) throw new Error(`${command}: ${answer}`);
    return answer;
  }));
  const built = process.env.IPTVIEWER_EXE;
  const app = built ? `${path.resolve(built)}|` : `${path.join(repo, 'node_modules/electron/dist/electron.exe')}|"${repo}" `;
  const pid = Number((await ask(`start ${app}--remote-debugging-port=${port} --mute-audio`)).split(' ')[1]);
  const kill = () => {
    try { process.kill(pid); } catch { /* already closed */ }
    desk.kill();
  };
  process.on('exit', kill);

  const targets = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  let ui;
  for (let i = 0; i < 100 && !ui; i++) {
    await sleep(150);
    ui = (await targets().catch(() => [])).find((t) => t.type === 'page' && /127\.0\.0\.1:87/.test(t.url));
  }
  if (!ui) throw new Error('The window did not open');
  const page = await connect(ui);
  for (let i = 0; i < 100 && !await page.evaluate("!!document.querySelector('#rail .rail-item')").catch(() => false); i++) await sleep(100);

  // Did somebody press Ctrl on the real keyboard just as the window opened? Then this window will think it is still held.
  await page.evaluate("addEventListener('keydown', (e) => { window.held = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.metaKey && 'Windows', e.shiftKey && 'Shift'].filter(Boolean).join('+') || 'nothing'; }, { capture: true, once: true })");
  let held;
  for (let i = 0; i < 60 && !held; i++) {
    if (i % 6 === 0) await ask('key 126 40').catch(() => {}); // F15: nobody uses it. (The window may not be there yet.)
    await sleep(100);
    held = await page.evaluate('window.held');
  }
  if (held !== 'nothing') {
    page.close();
    kill();
    process.off('exit', kill);
    if (tries > 1) return startPC({ port, size, keep, tries: tries - 1 });
    throw new Error(held ? `Somebody holds ${held} on this PC's keyboard` : 'The window gets no keys');
  }

  return {
    kind: 'pc',
    host: '127.0.0.1',
    page,
    has: (name) => name in KEYS || name in COMMANDS,
    press: (name, ms = 40) => (name in COMMANDS ? ask(`command ${COMMANDS[name]}`) : ask(`key ${KEYS[name]} ${ms}`)),
    down: (name) => ask(`down ${KEYS[name]}`),
    up: (name) => ask(`up ${KEYS[name]}`),
    /** Runs code in a website that is open in Web or YouTube. */
    async site(match, code) {
      const t = (await targets()).find((x) => x.type === 'webview' && x.url.includes(match));
      if (!t) throw new Error(`No website with "${match}" is open`);
      const c = await connect(t);
      try { return await c.evaluate(code); } finally { c.close(); }
    },
    /** As if there was no internet for that website (or only these addresses), until the function it gives back is called. */
    async cutOff(match, urls) {
      return offline(await connect((await targets()).find((x) => x.type === 'webview' && x.url.includes(match))), urls);
    },
    async shot(file) {
      fs.writeFileSync(file, Buffer.from((await this.page.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
    },
    inFront: () => true,
    async stop() {
      this.page.close();
      await ask('close').catch(() => {});
      for (let i = 0; i < 30; i++) {
        await sleep(100);
        try { process.kill(pid, 0); } catch { break; }
      }
      await ask('quit').catch(() => {});
      desk.stdin.end();
    },
  };
}
