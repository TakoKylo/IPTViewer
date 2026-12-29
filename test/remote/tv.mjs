// The TV app on an emulated Google TV, with a remote whose button presses come in where a real one's do: at the bottom,
// in Android's input system (which also makes the repeats while a button is held).
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { connect, offline } from './cdp.mjs';
import { sleep } from './kit.mjs';

const APP = 'app.iptviewer.tv';
const sdk = process.env.ANDROID_HOME || path.join(process.env.LOCALAPPDATA || '', 'Android/Sdk');
const adb = path.join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');

// [Linux key code, HID usage where Android's layout goes by that]. Google's reference remote (0957:0001) has these:
const GOOGLE = {
  up: [103], down: [108], left: [105], right: [106], ok: [353], back: [158], home: [172],
  info: [358, 0xc01bd], red: [398, 0xc0069], green: [399, 0xc006a], yellow: [400, 0xc006c], blue: [401, 0xc006b],
  skipback: [168, 0xc00b4], skipfwd: [208, 0xc00b3], play: [164, 0xc00cd], star: [156, 0xc022a], settings: [141, 0xc0096],
  guide: [362, 0xc008d], tv: [377, 0xc0089], chup: [402, 0xc009c], chdown: [403, 0xc009d],
  0: [11], 1: [2], 2: [3], 3: [4], 4: [5], 5: [6], 6: [7], 7: [8], 8: [9], 9: [10],
};
// Other makers' remotes and small keyboards also have:
const OTHERS = { menu: [139], last: [405], ff: [208], rew: [168], next: [163], prev: [165], stop: [166], search: [217], enter: [28], esc: [1] };
const KEYBOARD = {};
'1234567890'.split('').forEach((c, i) => (KEYBOARD[`key${c}`] = [2 + i]));
['qwertyuiop', 'asdfghjkl', 'zxcvbnm'].forEach((row, r) => row.split('').forEach((c, i) => (KEYBOARD[c] = [[16, 30, 44][r] + i])));
Object.assign(KEYBOARD, { backspace: [14], space: [57] });

function plugIn(serial) {
  const sh = spawn(adb, ['-s', serial, 'shell', 'uinput', '-'], { stdio: ['pipe', 'ignore', 'inherit'] });
  const say = (o) => sh.stdin.write(`${JSON.stringify(o)}\n`);
  const devices = [[1, 'Test remote', 0x0957, 0x0001, GOOGLE], [2, 'Test remote of another brand', 0x1234, 0x0001, OTHERS], [3, 'Test keyboard', 0x1234, 0x0002, KEYBOARD]];
  for (const [id, name, vid, pid, keys] of devices) {
    say({ id, command: 'register', name, vid, pid, bus: 'bluetooth', configuration: [
      { type: 'UI_SET_EVBIT', data: ['EV_KEY', 'EV_MSC'] },
      { type: 'UI_SET_KEYBIT', data: Object.values(keys).map(([code]) => code) },
      { type: 'UI_SET_MSCBIT', data: ['MSC_SCAN'] },
    ] });
  }
  const find = (name) => devices.find(([, , , , keys]) => name in keys);
  const send = (name, down) => {
    const [id, , , , keys] = find(name);
    const [code, usage] = keys[name];
    say({ id, command: 'inject', events: [...(usage ? [4, 4, usage] : []), 1, code, down ? 1 : 0, 0, 0, 0] });
  };
  return { has: (name) => !!find(name), send, end: () => sh.stdin.end() };
}

/** [serial]: which device. Only emulators, because the app's data on it is wiped (unless [keep]). */
export async function startTV({ serial = process.env.TV_SERIAL, port = 9333, keep = false } = {}) {
  const run = (...a) => execFileSync(adb, ['-s', serial, ...a], { maxBuffer: 64e6 });
  serial ||= execFileSync(adb, ['devices']).toString().match(/^emulator-\d+(?=\tdevice)/m)?.[0];
  if (!serial?.startsWith('emulator-')) throw new Error('No emulated Google TV is running (see test/remote/README.md)');
  if (!run('shell', 'pm', 'list', 'packages', APP).toString().includes(APP)) throw new Error('The TV app is not installed on it (see test/remote/README.md)');

  const remote = plugIn(serial);
  if (!keep) run('shell', 'pm', 'clear', APP);
  run('shell', 'am', 'start', '-n', `${APP}/.MainActivity`);
  const targets = async () => {
    const pid = run('shell', `pidof ${APP} || true`).toString().trim().split(' ')[0];
    if (!pid) throw new Error('The app is not running');
    run('forward', `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`);
    return (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  };
  const isUi = (t) => t.type === 'page' && /127\.0\.0\.1:87/.test(t.url);
  let ui;
  for (let i = 0; i < 60 && !ui; i++) {
    await sleep(250);
    ui = (await targets().catch(() => [])).find(isUi);
  }
  if (!ui) throw new Error('The app has no page. (Only debug builds can be looked into.)');
  await sleep(keep ? 1500 : 500); // Android looks at the new remote

  return {
    kind: 'tv',
    host: '10.0.2.2', // this PC, for the emulator
    page: await connect(ui),
    has: remote.has,
    async press(name, ms = 70) {
      remote.send(name, true);
      await sleep(ms);
      remote.send(name, false);
    },
    down: async (name) => remote.send(name, true),
    up: async (name) => remote.send(name, false),
    async site(match, code) {
      const t = (await targets()).find((x) => x.type === 'page' && !isUi(x) && x.url.includes(match));
      if (!t) throw new Error(`No website with "${match}" is open`);
      const c = await connect(t);
      try { return await c.evaluate(code); } finally { c.close(); }
    },
    /** As if there was no internet for that website (or only these addresses), until the function it gives back is called. */
    async cutOff(match, urls) {
      return offline(await connect((await targets()).find((x) => x.type === 'page' && !isUi(x) && x.url.includes(match))), urls);
    },
    async shot(file) {
      fs.writeFileSync(file, run('exec-out', 'screencap', '-p'));
    },
    inFront: () => run('shell', 'dumpsys window | grep mCurrentFocus').toString().includes(APP),
    toFront: () => run('shell', 'am', 'start', '-n', `${APP}/.MainActivity`, '2>/dev/null'),
    keyboardOpen: () => /mInputShown=true/.test(run('shell', 'dumpsys input_method | grep mInputShown').toString()),
    run,
    async stop() {
      this.page.close();
      remote.end();
    },
  };
}
