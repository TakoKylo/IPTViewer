// What the remote's buttons should do, the same on the PC and the TV. Each check starts fresh in a section, presses
// buttons, and looks at what is on the screen and highlighted. [group, name, check, only on: 'pc' | 'tv']
import http from 'node:http';
import { sleep } from './kit.mjs';
import { withFriend } from './room.mjs';

const menu = (s) => s.menu && s.lit.length === 1 && s.lit[0].startsWith('menu: ');
const closed = (s) => !s.menu && !s.covered && !s.layers && s.lit.length > 0;
const lit = (part) => (s) => s.lit.some((x) => x.toLowerCase().includes(part.toLowerCase()));
const inText = (s) => s.lit.some((x) => x.startsWith('text box'));
const inGroup = (id) => `(app.liveGroup = '${id}', app.showView(app.viewId, { force: true }))`;
/** Puts the highlight on something in Settings, as if the remote had gone there. */
const at = (what) => `(document.querySelector('#view').querySelector(${JSON.stringify(what)}).focus(), document.activeElement.scrollIntoView({ block: 'center' }))`;
const labelled = (tag, text) => `[...document.querySelectorAll('#view ${tag}')].find((x) => (x.closest('label') || x).textContent.includes('${text}'))`;
const focus = (el) => `((el) => (el.focus(), el.scrollIntoView({ block: 'center' })))(${el})`;
const countClicks = "(window.clicks = 0, window.counting ||= (document.addEventListener('click', () => window.clicks++, true), 1))";

const list = [];
const check = (group, name, run, only) => list.push({ group, name, run, only });

// ------------------------------------------------------------------ opening the side menu

const PLACES = [
  ['Live TV', 'live', {}, 2],
  ['Live TV while a channel plays', 'live', { play: '101' }, 2],
  ['TV Guide', 'guide', { setup: inGroup('1'), down: 1 }, 1],
  ['TV Guide while a channel plays', 'guide', { play: '102', down: 1 }, 1],
  ['TV Guide, a channel without programmes', 'guide', { setup: inGroup('4') }, 1],
  ['Settings', 'settings', {}, 2],
  ['Settings while a channel plays', 'settings', { play: '101' }, 2],
  ['Watch together', 'together', {}, 1],
  ['Web', 'web', {}, 1],
];
for (const [name, view, { down = 0, ...how }, max] of PLACES) {
  const go = async (t) => {
    await t.go(view, how);
    for (let i = 0; i < down; i++) await t.press('down');
  };
  check('left', `← opens the side menu: ${name}`, async (t) => {
    await go(t);
    await t.until('left', 'the side menu opens', menu, max);
  });
  check('back', `Back opens the side menu: ${name}`, async (t) => {
    await go(t);
    await t.press('back');
    await t.sees('the side menu opens', menu);
  });
  check('back', `Esc opens the side menu: ${name}`, async (t) => {
    await go(t);
    await t.until('esc', 'the side menu opens', menu, view === 'together' ? 2 : 1); // (it starts in a text box: Esc leaves that first)
  }, 'pc');
  check('menu button', `☰ opens and closes the side menu: ${name}`, async (t) => {
    await go(t);
    await t.press('menu');
    await t.sees('the side menu opens', menu);
    await t.press('menu');
    await t.sees('the side menu closes', closed);
  });
}
check('left', '← in the guide goes through programmes that can be replayed, held it gets to the side menu', async (t) => {
  await t.go('guide', { setup: inGroup('1') });
  await t.press('left');
  await t.sees('an earlier programme is highlighted', (s) => !s.menu && s.lit.length === 1);
  if (!await t.eval("document.querySelector('.g-cell.focus').matches('.past.replay')")) t.fail('The highlighted programme is one that can be replayed');
  await t.press('left:2600');
  await t.sees('the side menu opens', menu);
});
check('left', '← in the guide from later programmes comes back to now first', async (t) => {
  await t.go('guide', { setup: inGroup('1') });
  await t.press('down', 'right', 'right', 'left', 'left');
  await t.sees('the guide is back at now', closed);
  if (!await t.eval("document.querySelector('.g-cell.focus').matches('.now')")) t.fail('What is on now is highlighted');
  await t.press('left');
  await t.sees('the side menu opens', menu);
});
check('left', '← on the guide\'s group buttons goes to the first group, then to the side menu', async (t) => {
  await t.go('guide', { setup: inGroup('1') });
  await t.press('up');
  await t.sees('the group\'s name is highlighted, and nothing else', (s) => s.lit.join() === 'group: News');
  await t.until('left', 'the side menu opens', menu, 5);
  await t.press('right');
  await t.sees('the first group is highlighted again', (s) => closed(s) && lit('group: All channels')(s));
  await t.press('down');
  await t.sees('↓ goes to the channels', (s) => closed(s) && !lit('group: ')(s));
});
check('left', '← on a livestream in the guide', async (t) => {
  await t.go('guide', { setup: inGroup('__twitch') });
  if (await t.eval("app.liveGroup !== '__twitch'")) return; // no internet
  await t.press('down', 'left');
  await t.sees('the side menu opens', menu);
});
check('menu button', '☰ opens the side menu from full screen', async (t) => {
  await t.go('live', { play: '101' });
  await t.press('ok');
  await t.sees('full screen', (s) => s.watching);
  await t.press('menu');
  await t.sees('the side menu opens', menu);
});
check('menu button', '☰ opens the side menu from a pop-up', async (t) => {
  await t.go('live');
  await t.press('ok:800');
  await t.sees('the options open', (s) => s.on.popup);
  await t.press('menu');
  await t.sees('the side menu opens', menu);
});
check('menu button', 'F10 opens the side menu', async (t) => {
  await t.go('live');
  await t.press('f10');
  await t.sees('the side menu opens', menu);
}, 'pc');
check('menu button', 'holding Back opens the side menu from anywhere', async (t) => {
  await t.go('live', { play: '101' });
  await t.press('ok');
  await t.sees('full screen', (s) => s.watching);
  await t.press('back:900');
  await t.sees('the side menu opens', menu);
  await t.go('settings');
  await t.press('back:900');
  await t.sees('the side menu opens', menu);
}, 'tv');

// ------------------------------------------------------------------ the first start: no playlist yet

check('first start', 'Live TV has something highlighted at once, and ← opens the side menu', async (t) => {
  await t.go('live', { playlist: false, ready: 0 });
  await t.sees('something is highlighted', closed, 400);
  await t.until('left', 'the side menu opens', menu, 2);
});
check('first start', 'adding a playlist, and leaving that with ← and Back', async (t) => {
  for (const leave of ['left', 'back']) {
    await t.go('live', { playlist: false });
    await t.press('left');
    for (let i = 0; i < 6 && !lit('playlist')(await t.see()); i++) await t.press('down');
    await t.sees('"Add an IPTV playlist" is highlighted', lit('playlist'));
    await t.press('ok');
    await t.sees('Settings opens on a text box', (s) => s.view === 'settings' && inText(s), 3000);
    if (t.kind === 'tv') { // the on-screen keyboard opened: Back closes that
      await sleep(900);
      if (!t.keyboardOpen()) t.fail('The on-screen keyboard is open');
      await t.press('back');
      await sleep(700);
      if (t.keyboardOpen()) t.fail('Back closes the on-screen keyboard');
      await t.sees('the text box is still highlighted', (s) => closed(s) && inText(s));
    }
    await t.until(leave, 'the side menu opens', menu, 2);
    await t.press('right');
    await t.sees('→ goes back, and the side menu is gone', closed);
  }
});

// ------------------------------------------------------------------ the channels are not there (yet)

/** Opens a section whose channels stay on the way ('wait'), or can't be loaded ('fail'). What it returns lets them through. */
async function withoutChannels(t, view, how, { setup = '1', ...opts } = {}) {
  await t.go('settings');
  await t.eval(`((real) => {
    let go;
    const held = new Promise((done) => { go = done; });
    window.asked = 0;
    window.fetch = async (url, ...more) => {
      if (String(url).startsWith('/api/channels/')) {
        window.asked++;
        if ('${how}' === 'fail') throw new TypeError('Failed to fetch');
        await held;
      }
      return real(url, ...more);
    };
    window.letThrough = () => { window.fetch = real; go(); };
  })(window.fetch), ${setup}`);
  await t.eval(`(app.invalidate(), app.showView('${view}', ${JSON.stringify({ force: true, ...opts })}), 1)`);
  return () => t.eval('(window.letThrough(), 1)');
}
const arrived = (t) => t.waitFor("!document.querySelector('.center-msg')");

for (const [name, view] of [['Live TV', 'live'], ['the guide', 'guide']]) {
  check('no channels', `while they load, ←, Back and ☰ open the side menu: ${name}`, async (t) => {
    const letThrough = await withoutChannels(t, view, 'wait');
    try {
      for (const b of ['left', 'back', 'menu']) {
        await t.press(b);
        await t.sees(`${b} opens the side menu`, menu);
        await t.press(b === 'menu' ? 'menu' : 'right');
        await t.sees('it closes', (s) => !s.menu && !s.covered);
      }
      await t.press('ok', 'up', 'down', 'right', 'left');
      await t.sees('the other buttons change nothing', menu);
      await letThrough();
      await arrived(t);
      await t.sees('the side menu stays open when they arrive', menu, 0);
      await t.press('right');
      await t.sees('a channel is highlighted', (s) => closed(s) && lit('channel: ')(s));
    } finally {
      await letThrough();
    }
  });
  check('no channels', `they can't be loaded: OK tries again, ← and Back open the side menu: ${name}`, async (t) => {
    const again = (s) => closed(s) && lit('try again')(s);
    const letThrough = await withoutChannels(t, view, 'fail');
    try {
      for (const b of ['left', 'back']) {
        await t.sees('"Try again" is highlighted', again);
        await t.press(b);
        await t.sees(`${b} opens the side menu`, menu);
        await t.press('right');
      }
      await t.sees('"Try again" is highlighted', again);
      await t.press('ok');
      await t.waitFor('window.asked === 2');
      await t.sees('"Try again" is highlighted once more', again);
      await letThrough();
      await t.press('ok');
      await arrived(t);
      await t.sees('a channel is highlighted', (s) => closed(s) && lit('channel: ')(s));
    } finally {
      await letThrough();
    }
  });
}
check('no channels', 'the app starts in full screen, but not over a side menu that was opened meanwhile', async (t) => {
  const setup = "import('/js/prefs.js').then(({ prefs }) => (prefs.setUi('startup', 'fullscreen'), prefs.setLast(app.source.id, { channel: '101', group: '__all' }), 1))";
  try {
    for (const opened of [false, true]) {
      const letThrough = await withoutChannels(t, 'live', 'wait', { boot: true, setup });
      if (opened) {
        await t.press('left');
        await t.sees('← opens the side menu', menu);
      }
      await letThrough();
      await t.sees('the last channel plays', (s) => !!s.channel, 8000);
      if (!opened) {
        await t.sees('in full screen', (s) => s.watching);
        continue;
      }
      await t.sees('the side menu is still open', menu, 0);
      await t.press('down', 'ok');
      await t.sees('and opens another section', (s) => s.view === 'guide' && closed(s), 3000);
    }
  } finally {
    await t.eval("(window.letThrough?.(), import('/js/prefs.js').then(({ prefs }) => (prefs.setUi('startup', 'browse'), 1)))");
  }
});

// ------------------------------------------------------------------ in the side menu

check('in the menu', 'Back closes a side menu that ← opened', async (t) => {
  await t.go('live');
  await t.until('left', 'the side menu opens', menu, 2);
  await t.press('back');
  await t.sees('the side menu closes', closed);
  await sleep(500);
  if (!t.inFront()) t.fail('IPTViewer is still open');
});
check('in the menu', 'Back closes a side menu that ☰ opened', async (t) => {
  await t.go('settings');
  await t.press('menu');
  await t.sees('the side menu opens', menu);
  await t.press('back');
  await t.sees('the side menu closes', closed);
  await sleep(500);
  if (!t.inFront()) t.fail('IPTViewer is still open');
});
check('in the menu', '↑ ↓ pick a section, OK opens it, and something in it is highlighted', async (t) => {
  for (const [from, to, view] of [['live', 'TV Guide', 'guide'], ['guide', 'Settings', 'settings'], ['settings', 'Watch together', 'together'], ['together', 'Web', 'web'], ['web', 'Live TV', 'live']]) {
    await t.go(from);
    await t.press('menu');
    await t.sees('the side menu opens', menu);
    const items = await t.eval("[...document.querySelectorAll('.rail-item')].map((x) => x.textContent.trim())");
    const now = await t.eval("[...document.querySelectorAll('.rail-item')].findIndex((x) => x.matches('.cursor'))");
    const steps = items.indexOf(to) - now;
    for (let i = 0; i < Math.abs(steps); i++) await t.press(steps > 0 ? 'down' : 'up');
    await t.sees(`${to} is highlighted`, lit(`menu: ${to}`));
    await t.press('ok');
    await t.sees(`${to} opens, with something highlighted`, (s) => s.view === view && closed(s), 3000);
  }
});
check('in the menu', '→ goes back to where the highlight was', async (t) => {
  for (const [view, down] of [['live', 3], ['guide', 2], ['settings', 0], ['together', 1], ['web', 0]]) {
    await t.go(view);
    for (let i = 0; i < down; i++) await t.press('down');
    const { lit: before } = await t.see();
    await t.press('menu');
    await t.sees('the side menu opens', menu);
    await t.press('right');
    await t.sees(`${view}: ${before} is highlighted again`, (s) => closed(s) && s.lit.join() === before.join());
  }
});
check('in the menu', 'OK held on a section opens it, and presses nothing in it', async (t) => {
  await t.go('live');
  await t.eval(countClicks);
  await t.press('menu');
  await t.sees('the side menu opens', menu);
  while (!lit('menu: Settings')(await t.see())) await t.press('down');
  await t.eval('(window.clicks = 0)');
  await t.press('ok:1500');
  await t.sees('Settings opens', (s) => s.view === 'settings' && closed(s));
  const clicks = await t.eval('window.clicks');
  if (clicks) t.fail(`Nothing in Settings was pressed (it was, ${clicks} times)`);
});
check('in the menu', 'it closes again after the mouse was on it', async (t) => {
  await t.go('live');
  const width = () => t.eval("document.querySelector('#rail').offsetWidth");
  const narrow = await width();
  await t.page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 30, y: 300 });
  await sleep(500);
  if (await width() <= narrow) t.fail('The side menu opens under the mouse');
  await t.press('down');
  await sleep(500);
  const now = await width();
  await t.page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 700, y: 400 });
  if (now > narrow) t.fail(`The remote is used now, so it is narrow again (${now} px, not ${narrow})`);
});

// ------------------------------------------------------------------ holding OK

check('hold ok', 'a dialog is not answered by the press that opened it', async (t) => {
  await t.go('settings', { setup: focus(labelled('button', 'Remove')) });
  await t.press('ok:1500');
  await t.sees('the question is still there', (s) => s.on.dialog);
  await t.press('back');
  await t.sees('Back answers it with no', (s) => closed(s));
  await sleep(300);
  if (!await t.eval('app.state.sources.length')) t.fail('The playlist is still there');
});
check('hold ok', 'a switch changes once', async (t) => {
  await t.go('settings', { setup: focus(labelled('input[type=checkbox]', 'Remove ads in YouTube')) });
  const before = await t.eval('document.activeElement.checked');
  await t.eval(countClicks);
  await t.press('ok:1200');
  await sleep(200);
  const [clicks, after] = await t.eval('[window.clicks, document.activeElement.checked]');
  if (after === before) t.fail(`The switch changed (it was pressed ${clicks} times)`);
  await t.press('ok');
  await t.sees('and back', () => true);
  if (await t.eval('document.activeElement.checked') !== before) t.fail('A short press changes it back');
});
check('hold ok', 'a pop-up stays, and nothing in it is chosen', async (t) => {
  await t.go('live');
  await t.press('ok:1800');
  const { lit: now } = await t.sees('the options are open', (s) => s.on.popup);
  await sleep(400);
  await t.sees('and stay open', (s) => s.on.popup && s.lit.join() === now.join());
  await t.press('back');
  await t.sees('Back closes them', closed);
});
check('hold ok', 'CH − and CH + turn pages in the pop-up', async (t) => {
  await t.go('live');
  await t.press('ok:800');
  const { lit: [first] } = await t.sees('the options are open', (s) => s.on.popup && s.lit.length === 1);
  const place = "[...document.querySelectorAll('.menu-item:not(.disabled)')].findIndex((x) => x.matches('.focus'))";
  await t.press('chdown');
  await t.sees('the highlight moves', (s) => s.on.popup && s.lit.length === 1 && s.lit[0] !== first);
  if (await t.eval(place) < 3) t.fail('It moves further than ↓ does');
  await t.press('chup');
  await t.sees('and back', (s) => s.on.popup && s.lit[0] === first);
});
check('hold ok', 'one press on a pop-up, one thing chosen', async (t) => {
  await t.go('live', { setup: 'app.actions.help()' });
  await t.press('back');
  await t.sees('Back closes the help', closed);
  await t.press('ok:800');
  await t.sees('the options open', (s) => s.on.popup);
  while (!lit('avorites')(await t.see())) await t.press('down');
  await t.press('ok:1200');
  await t.sees('it is a favorite, and the pop-up is closed', (s) => closed(s));
  await sleep(200);
  const favorites = await t.eval("app.liveList('__fav').length");
  await t.eval("(app.liveList('__fav').forEach((x) => tv.toggleFav(x)), 1)");
  if (favorites !== 1) t.fail(`One favorite (there are ${favorites})`);
});

// ------------------------------------------------------------------ dialogs

check('dialogs', '← no, → yes, however often they are pressed', async (t) => {
  await t.go('settings', { setup: "(window.answer = 'none', app.confirm({ title: 'Test?', ok: 'Yes', cancel: 'No' }).then((v) => (window.answer = v)))" });
  await t.sees('the question is there', (s) => s.on.dialog);
  await t.press('right', 'right');
  await t.sees('Yes is highlighted', lit('Yes'));
  await t.press('left', 'left');
  await t.sees('No is highlighted', lit('No'));
  await t.press('right', 'ok');
  await t.sees('it closes', (s) => !s.on.dialog);
  if (await t.eval('window.answer') !== true) t.fail('The answer is yes');
});

// ------------------------------------------------------------------ Settings

check('settings', 'the list of sections can be reached, and ↑ ↓ go through it', async (t) => {
  await t.go('settings', { setup: focus(labelled('button', 'Refresh')) });
  await t.until('left', 'the list of sections is highlighted', lit('section: '), 1);
  const names = await t.eval("[...document.querySelectorAll('.settings-nav .nav-item')].map((x) => x.textContent.trim())");
  while (!lit(`section: ${names[0]}`)(await t.see())) await t.press('up');
  for (const n of names.slice(1)) {
    await t.press('down');
    await t.sees(`${n} is highlighted`, lit(`section: ${n}`));
  }
  await sleep(500);
  if (!await t.eval("((r) => r.top < innerHeight && r.bottom > 0)(document.querySelector('[data-section=about] h2').getBoundingClientRect())")) t.fail('The page shows that section');
  await t.press('right');
  await t.sees('→ goes into it', (s) => closed(s) && !lit('section: ')(s));
  if (!await t.eval("document.querySelector('[data-section=about]').contains(document.activeElement)")) t.fail('The highlight is in that section');
  await t.press('left');
  await t.sees('← comes back to the list', lit(`section: ${names.at(-1)}`));
  await t.press('left');
  await t.sees('and then opens the side menu', menu);
});
check('settings', '↓ goes to the next line, not along the line', async (t) => {
  await t.go('settings', { setup: focus(labelled('button', 'Refresh')) });
  const y = await t.eval('document.activeElement.getBoundingClientRect().bottom + document.querySelector(".settings").scrollTop');
  await t.press('down');
  await sleep(200);
  const y2 = await t.eval('document.activeElement.getBoundingClientRect().top + document.querySelector(".settings").scrollTop');
  if (y2 < y - 4) t.fail(`Something lower is highlighted (${Math.round(y)} → ${Math.round(y2)})`);
});
check('settings', 'everything can be reached with ↓, ← and →, and stays in view', async (t) => {
  await t.go('settings');
  await t.eval(`(window.reach = () => [...document.querySelectorAll('#view .settings button:not([disabled]), #view .settings input:not([disabled]), #view .settings select')].filter((x) => x.offsetParent !== null && x.type !== 'file'), window.seen = new Set(), window.hidden = [], document.addEventListener('focusin', (e) => window.seen.add(e.target)), 1)`);
  await t.eval('(window.first = window.reach(), window.first[0].focus(), window.seen.add(document.activeElement), 1)');
  const more = (right) => t.eval(`((cur, list) => { const box = (x) => ((/^(checkbox|radio)$/.test(x.type) && x.closest('label')) || x).getBoundingClientRect(); const r = box(cur); return list.some((x) => { const b = box(x); return x !== cur && (${right} ? b.left >= r.right - 2 : b.right <= r.left + 2) && b.top < r.bottom - 4 && b.bottom > r.top + 4; }); })(document.activeElement, window.reach())`);
  for (let i = 0; i < 120; i++) {
    for (const way of ['left', 'right']) for (let j = 0; j < 8 && await more(way === 'right'); j++) await t.press(way);
    await t.press('down');
    const now = await t.eval("((a) => { const r = a.getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight + 1) window.hidden.push(a.textContent.slice(0, 40) || a.placeholder || a.type); const same = a === window.last; window.last = a; return same; })(document.activeElement)");
    if (now) break; // the last line
  }
  const { missing, hidden } = await t.eval("({ missing: window.first.filter((x) => x.isConnected && !window.seen.has(x)).map((x) => (x.closest('label') || x).textContent.trim() || x.placeholder || x.type), hidden: window.hidden })");
  if (missing.length) t.fail(`Never reached: ${missing.join(', ')}`);
  if (hidden.length) t.fail(`Outside the screen when highlighted: ${hidden.join(', ')}`);
});
check('settings', 'opening it from the side menu highlights something', async (t) => {
  await t.go('live');
  await t.press('menu');
  await t.sees('the side menu opens', menu);
  while (!lit('menu: Settings')(await t.see())) await t.press('down');
  await t.press('right');
  await t.sees('something in Settings is highlighted', (s) => s.view === 'settings' && closed(s));
});

// ------------------------------------------------------------------ leaving the app, and coming back to it (TV)

/** Opens the app again from the TV's home screen, where [button] should have led. */
const comeBack = async (t, button) => {
  await t.press(button);
  for (let i = 0; i < 20 && t.inFront(); i++) await sleep(150);
  if (t.inFront()) t.fail('The TV\'s home screen is in front');
  await sleep(500);
  t.toFront();
  for (let i = 0; i < 20 && !t.inFront(); i++) await sleep(150);
  if (!t.inFront()) t.fail('IPTViewer is in front again'); // (nothing may be pressed on the TV's own screens)
};
for (const view of ['live', 'guide', 'settings', 'web']) {
  check('coming back', `Back, and Back again leaves the app, and the side menu with it: ${view}`, async (t) => {
    await t.go(view);
    await t.press('back');
    await t.sees('the side menu opens', menu);
    await comeBack(t, 'back');
    await t.sees('the side menu is closed', (s) => s.view === view && closed(s), 4000);
    await t.press('back');
    await t.sees('Back opens it', menu);
    await sleep(500);
    if (!t.inFront()) t.fail('IPTViewer is still open');
  }, 'tv');
}
check('coming back', 'Home in a list: the highlight is where it was', async (t) => {
  await t.go('live');
  await t.press('down', 'down', 'down');
  const { lit: before } = await t.see();
  await comeBack(t, 'home');
  await t.sees(`${before} is highlighted`, (s) => closed(s) && s.lit.join() === before.join(), 4000);
  await t.press('down');
  await t.sees('↓ goes on from there', (s) => closed(s) && s.lit.join() !== before.join());
}, 'tv');
check('coming back', 'Home in full screen: the channel goes on there', async (t) => {
  await t.go('live', { play: '101' });
  await t.press('ok');
  const { channel } = await t.sees('full screen', (s) => s.watching);
  await comeBack(t, 'home');
  await t.sees('full screen again, with the same channel', (s) => s.watching && s.channel === channel, 4000);
  await t.press('back');
  await t.sees('Back leaves full screen', closed);
  await t.press('back');
  await t.sees('and then opens the side menu', menu);
}, 'tv');
check('coming back', 'Home with the options open over the picture', async (t) => {
  await t.go('live', { play: '101' });
  await t.press('ok');
  await t.sees('full screen', (s) => s.watching);
  await t.press('ok:800');
  await t.sees('the options open', (s) => s.on.popup);
  await comeBack(t, 'home');
  const { lit: before } = await t.sees('they are still open, over the picture', (s) => s.channel && s.layers === 2 && s.on.popup && s.lit.length, 4000);
  await t.press('down');
  await t.sees('and have the remote', (s) => s.on.popup && s.lit.length && s.lit.join() !== before.join());
  await t.press('back');
  await t.sees('Back closes them', (s) => s.watching);
  await t.press('back');
  await t.sees('and then leaves full screen', closed);
}, 'tv');
check('coming back', 'Home with the channel list open over the picture', async (t) => {
  await t.go('live', { play: '101' });
  await t.press('ok');
  await t.sees('full screen', (s) => s.watching);
  await t.press('ok');
  await t.sees('the channel list opens', (s) => s.on.list);
  await comeBack(t, 'home');
  await t.sees('full screen again', (s) => s.watching, 4000);
  await t.press('back');
  await t.sees('Back leaves full screen', closed);
}, 'tv');
check('coming back', 'Home with the side menu open: Back closes it', async (t) => {
  await t.go('settings');
  await t.press('menu');
  await t.sees('the side menu opens', menu);
  await comeBack(t, 'home');
  await t.sees('it is still open', menu, 4000);
  await t.press('back');
  await t.sees('Back closes it', closed);
}, 'tv');
check('coming back', 'Home while typing: Back closes the keyboard, and the arrows work', async (t) => {
  await t.go('settings', { setup: focus("document.querySelector('[data-section=guide] input')") });
  await t.press('ok');
  await sleep(1200);
  if (!t.keyboardOpen()) t.fail('OK opens the on-screen keyboard');
  await comeBack(t, 'home');
  await t.sees('the text box is highlighted', inText, 4000);
  await sleep(1200);
  if (t.keyboardOpen()) await t.press('back', 'wait:800'); // (Android opens it again by itself)
  if (t.keyboardOpen()) t.fail('Back closes the on-screen keyboard');
  await t.sees('the text box is still highlighted', (s) => closed(s) && inText(s));
  if (await t.eval('document.body.style.transform')) t.fail('The page is back in its place');
  await t.press('left');
  await t.sees('← goes to the list of sections', lit('section: '));
  await t.press('back');
  await t.sees('Back opens the side menu', menu);
}, 'tv');
check('coming back', 'the TV off and on again: the channel goes on', async (t) => {
  await t.go('live', { play: '101' });
  await t.press('ok');
  const { channel } = await t.sees('full screen', (s) => s.watching);
  t.run('shell', 'input', 'keyevent', 'KEYCODE_SLEEP');
  await t.sees('the channel stops', (s) => !s.channel, 5000);
  t.run('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP');
  for (let i = 0; i < 20 && !t.inFront(); i++) await sleep(150);
  if (!t.inFront()) t.fail('IPTViewer is in front again');
  await t.sees('full screen, with the same channel', (s) => s.watching && s.channel === channel, 5000);
  await t.press('back');
  await t.sees('Back leaves full screen', closed);
}, 'tv');
check('coming back', 'the TV\'s own settings beside the app, and Back', async (t) => {
  await t.go('live');
  await t.press('down', 'down');
  const { lit: before } = await t.see();
  t.run('shell', 'am', 'start', '-a', 'android.settings.SETTINGS');
  for (let i = 0; i < 20 && t.inFront(); i++) await sleep(150);
  if (t.inFront()) t.fail('The TV\'s settings are in front');
  await t.press('wait:1500', 'back');
  for (let i = 0; i < 20 && !t.inFront(); i++) await sleep(150);
  if (!t.inFront()) t.fail('IPTViewer is in front again');
  await t.sees(`${before} is highlighted, and the side menu closed`, (s) => closed(s) && s.lit.join() === before.join());
  await t.press('down');
  await t.sees('↓ goes on from there', (s) => closed(s) && s.lit.join() !== before.join());
}, 'tv');
check('coming back', 'Home on a website: the pointer is there again', async (t) => {
  await openPage(t);
  await comeBack(t, 'home');
  await t.sees('the pointer is on the page', lit('pointer'), 4000);
  await t.press('back');
  await t.sees('Back goes to the bar', (s) => closed(s) && !lit('pointer')(s));
}, 'tv');

// ------------------------------------------------------------------ text boxes

check('text', 'Settings: Back opens the side menu, ← moves on', async (t) => {
  const box = "document.querySelector('[data-section=guide] input')";
  await t.go('settings', { setup: focus(box) });
  await t.sees('a text box is highlighted', inText);
  await t.press('back');
  await t.sees('the side menu opens', menu);
  await t.press('right');
  await t.sees('and → comes back to the text box', inText);
  await t.press('left');
  await t.sees('← goes to the list of sections', lit('section: '));
});
check('text', 'Settings: ☰ while typing closes the on-screen keyboard, and the side menu has the remote', async (t) => {
  await t.go('settings', { setup: focus("document.querySelector('[data-section=guide] input')") });
  for (const wait of [1200, 0]) { // the second time before it is quite there
    await t.press('ok', `wait:${wait}`);
    if (wait && !t.keyboardOpen()) t.fail('OK opens the on-screen keyboard');
    await t.press('menu');
    await t.sees('the side menu opens', menu);
    await sleep(1000);
    await noKeyboard(t);
    await t.press('up');
    await t.sees('↑ moves in it', (s) => menu(s) && !lit('menu: Settings')(s));
    await t.press('back');
    await t.sees('Back closes it, and the text box is highlighted', (s) => closed(s) && inText(s));
  }
}, 'tv');
check('text', 'Settings: ← in a text moves the cursor until its start', async (t) => {
  await t.go('settings', { setup: "((el) => { el.value = 'abc'; el.focus(); el.setSelectionRange(2, 2); el.scrollIntoView({ block: 'center' }); })(document.querySelector('[data-section=guide] input'))" });
  await t.press('left');
  await sleep(100);
  if (await t.eval('document.activeElement.selectionStart') !== 1) t.fail('The cursor moved in the text');
  await t.press('left', 'left');
  await t.sees('then the list of sections is highlighted', lit('section: '));
}, 'pc');
check('text', 'Live TV\'s search: ← goes to the groups, Back opens the side menu', async (t) => {
  await t.go('live');
  if (t.kind === 'tv') await t.press('up');
  else await t.press('slash');
  await t.sees('the search box is highlighted', inText);
  await t.press('left');
  await t.sees('a group is highlighted', lit('group: '));
  await t.press('right');
  if (t.kind === 'tv') await t.press('up');
  else await t.press('slash');
  await t.sees('the search box again', inText);
  await t.press('back');
  await t.sees('the side menu opens', menu);
  await t.press('right');
  await t.sees('something is highlighted', closed);
});
check('text', 'Live TV\'s search: Back clears it first', async (t) => {
  await t.go('live');
  await t.press('b', 'b', 'c');
  await t.sees('it shows what was found', () => true);
  if (await t.waitFor("document.querySelectorAll('.channels .ch-row').length && document.activeElement.value", 3000) !== 'bbc') t.fail('"bbc" is in the search box');
  await t.press('back');
  await t.sees('a channel is highlighted, the search is empty', (s) => closed(s) && lit('channel: ')(s));
  if (await t.eval("document.querySelector('.channels input, .live input')?.value")) t.fail('The search is empty');
});
check('text', 'Live TV\'s search for groups: ← opens the side menu', async (t) => {
  await t.go('live');
  await t.press('left', 'up:900');
  await t.press('up');
  await t.sees('the groups\' search box is highlighted', inText);
  await t.press('left');
  await t.sees('the side menu opens', menu);
});
check('text', 'Watch together: ← → ↑ ↓ and Back in its text boxes', async (t) => {
  await t.go('together', { setup: focus("document.querySelector('.wt-page input')") });
  await t.sees('a text box is highlighted', inText);
  await t.press('down');
  await t.sees('↓ moves on', closed);
  await t.eval(`(${focus("document.querySelector('.wt-page input')")}, 1)`);
  await t.press('back');
  await t.sees('Back opens the side menu', menu);
  await t.press('back');
  await t.sees('and Back closes it, or leaves the app', (s) => !s.menu || !t.inFront());
  if (!t.inFront()) t.toFront();
});
check('text', 'Web\'s address bar: ← and Back', async (t) => {
  await t.go('web');
  await t.press('up', 'ok');
  await t.sees('the address bar is highlighted', inText);
  await t.until('back', 'the side menu opens', menu, t.kind === 'tv' ? 2 : 1); // (on the TV OK opened the keyboard: Back closes that first)
  await t.go('web');
  await t.press('up', 'ok');
  await t.sees('the address bar is highlighted', inText);
  if (t.kind === 'tv') {
    await sleep(700);
    await t.press('back');
    await sleep(500);
  }
  await t.press('left');
  await t.sees('the start page\'s button is highlighted', (s) => closed(s) && !inText(s));
  await t.press('left');
  await t.sees('the side menu opens', menu);
});

// ------------------------------------------------------------------ the TV guide

/** Opens the guide on a channel with these programmes: [from, to, title], in half hours from now. */
const guideWith = async (t, programmes) => {
  const half = 30 * 60e3;
  const now = Math.floor(Date.now() / half) * half;
  await t.go('guide');
  await t.eval(`import('/js/epgcache.js').then((epg) => (epg.put('1005', ${JSON.stringify(programmes.map(([a, b, title]) => [now + a * half, now + b * half, title, '']))}), app.emit('jump', app.itemById('1005')), 1))`);
  await t.sees('the first programme is highlighted', lit(programmes[0][2]));
};
check('guide', '→ stops at the last programme (a livestream has only one)', async (t) => {
  await guideWith(t, [[-3, 2, 'The only one']]);
  await t.press('right', 'right');
  await t.sees('it is still highlighted', (s) => closed(s) && lit('The only one')(s));
  await t.press('left');
  await t.sees('← opens the side menu', menu);
});
check('guide', 'a time without a programme is highlighted too', async (t) => {
  await guideWith(t, [[-1, 1, 'Before'], [3, 4, 'After']]);
  await t.press('right');
  await t.sees('→ goes over the gap', lit('After'));
  await t.press('left', 'up', 'right', 'right');
  await t.sees('the channel above has a programme then', (s) => closed(s) && !lit('Before')(s));
  await t.press('down');
  await t.sees('the gap is highlighted', (s) => closed(s) && lit('No programme information')(s));
  await t.press('right');
  await t.sees('→ goes on to what comes after it', lit('After'));
  await t.press('up', 'right', 'right', 'down');
  await t.sees('and after the last one', (s) => closed(s) && lit('No programme information')(s));
  await t.press('left');
  await t.sees('← goes back to it', lit('After'));
});

// ------------------------------------------------------------------ lists and full screen

check('full screen', 'Back leaves full screen, then opens the side menu', async (t) => {
  await t.go('live', { play: '101' });
  await t.press('ok');
  await t.sees('full screen', (s) => s.watching);
  await t.press('ok');
  await t.sees('the channel list opens', (s) => s.on.list && s.lit.length === 1);
  await t.press('back');
  await t.sees('Back closes it', (s) => s.watching);
  await t.press('back');
  await t.sees('Back leaves full screen', closed);
  await t.press('back');
  await t.sees('Back opens the side menu', menu);
});
check('full screen', 'Esc leaves full screen, then opens the side menu', async (t) => {
  await t.go('live', { play: '101' });
  await t.press('ok');
  await t.sees('full screen', (s) => s.watching);
  await t.press('esc');
  await t.sees('Esc leaves full screen', closed);
  await t.press('esc');
  await t.sees('Esc opens the side menu', menu);
}, 'pc');
check('full screen', 'a pop-up that is open when full screen starts keeps the remote', async (t) => {
  await t.go('live', { play: '101' });
  await t.press('ok:800');
  const { lit: before } = await t.sees('the options open', (s) => s.on.popup && s.lit.length);
  await t.eval('(tv.enterWatch(), 1)'); // like a reminder's "Watch now", or a friend's picture in a room
  await t.press('down');
  await t.sees('↓ moves on in the options', (s) => s.on.popup && s.lit.length && s.lit.join() !== before.join());
  await t.press('back');
  await t.sees('Back closes them', (s) => s.watching);
  await t.press('back');
  await t.sees('and then leaves full screen', closed);
});
check('full screen', 'groups without channels keep the highlight', async (t) => {
  await t.go('live', { play: '101' });
  await t.press('ok');
  await t.sees('full screen', (s) => s.watching);
  await t.press('left');
  await t.sees('the groups open', (s) => s.on.list && lit('group: ')(s));
  for (let i = 0; i < 12 && !lit('Favorites')(await t.see()); i++) await t.press((await t.eval("document.querySelector('.cho-groups .cursor')?.dataset.index > 1")) ? 'up' : 'down');
  await t.sees('Favorites is highlighted', lit('Favorites'));
  await t.press('right');
  await sleep(300);
  await t.sees('something is highlighted', (s) => s.on.list && s.lit.length === 1);
});
check('full screen', 'groups without channels keep the highlight in Live TV', async (t) => {
  await t.go('live');
  await t.press('left', 'up:900', 'down');
  for (let i = 0; i < 6 && !lit('Favorites')(await t.see()); i++) await t.press('down');
  await t.sees('Favorites is highlighted', lit('Favorites'));
  await t.press('right');
  await sleep(300);
  await t.sees('something is highlighted', closed);
});
check('full screen', '↑ ↓ and the channel buttons change the channel', async (t) => {
  await t.go('live', { play: '101' });
  await t.press('ok');
  const { channel } = await t.sees('full screen', (s) => s.watching);
  await t.press('up');
  const { channel: second } = await t.sees('another channel', (s) => s.watching && s.channel !== channel);
  await t.press('down');
  await t.sees('the first one again', (s) => s.channel === channel);
  await t.press('chup');
  await t.sees('the other one with channel up', (s) => s.channel === second);
  await t.press('chdown');
  await t.sees('and back with channel down', (s) => s.channel === channel);
});
check('full screen', 'the channel buttons turn pages in the lists', async (t) => {
  for (const view of ['live', 'guide']) {
    await t.go(view);
    const { lit: before } = await t.see();
    await t.press('chdown');
    await t.sees(`${view}: a page further`, (s) => closed(s) && s.lit.join() !== before.join());
    await t.press('chup');
    await t.sees(`${view}: and back`, (s) => closed(s) && s.lit.join() === before.join());
  }
});
check('full screen', 'play, stop and the numbers', async (t) => {
  await t.go('live', { play: '101' });
  await t.press('ok');
  await t.sees('full screen', (s) => s.watching);
  await t.waitFor("app.player.state === 'playing'");
  await t.press('play');
  await t.waitFor('app.player.paused', 2500);
  await t.press('play');
  await t.waitFor('!app.player.paused', 2500);
  await t.press('2');
  await t.sees('channel 2', (s) => s.channel === 'Sky News', 4000);
  await t.press('stop');
  await t.sees('it stopped', (s) => !s.channel);
});
check('full screen', 'skipping in a programme from catch-up', async (t) => {
  const start = async () => {
    await t.go('guide', { setup: inGroup('1') });
    await t.eval("(app.emit('jump', app.itemById('101')), 1)");
    await t.press('left', 'ok');
    await t.sees('an earlier programme plays', (s) => s.watching);
    await t.waitFor("tv.mode === 'catchup' && app.player.state === 'playing' && app.player.position() < 30e3");
  };
  await start();
  await t.press(t.kind === 'tv' ? 'skipfwd' : 'ff');
  await t.waitFor("app.player.state === 'playing' && app.player.position() > 55e3"); // a minute further
  await t.press(t.kind === 'tv' ? 'skipback' : 'rew');
  await t.waitFor("app.player.state === 'playing' && app.player.position() < 30e3");
});
check('full screen', 'a channel that does not work: OK tries again', async (t) => {
  const provider = (what) => fetch(`http://127.0.0.1:${t.provider}/_break?id=1005${what}`).then((r) => r.json());
  await provider('');
  try {
    await t.go('live', { play: '1005' });
    await t.waitFor("app.player.state === 'error'", 25000);
    await t.press('ok');
    await t.sees('full screen', (s) => s.watching);
    const tried = await provider('');
    await t.press('ok');
    for (let i = 0; await provider('') <= tried; i++) {
      if (i === 30) t.fail('OK tries the channel again');
      await sleep(100);
    }
    await t.waitFor("app.player.state === 'error'", 25000);
    await t.sees('it is still full screen, with nothing over it', (s) => s.watching && !s.menu);
  } finally {
    await provider('&on=1');
  }
  await t.press('ok');
  await t.waitFor("app.player.state === 'playing'", 15000);
  await t.press('back');
  await t.sees('Back leaves full screen', closed);
});
check('full screen', 'the star button makes a favorite', async (t) => {
  for (const [view, play] of [['live'], ['guide'], ['live', '101']]) {
    await t.go(view, { play });
    if (play) {
      await t.press('ok');
      await t.sees('full screen', (s) => s.watching);
    }
    await t.press('star');
    await t.waitFor("app.liveList('__fav').length === 1", 1500);
    await t.press('star');
    await t.waitFor("app.liveList('__fav').length === 0", 1500);
  }
}, 'tv');

// ------------------------------------------------------------------ a pop-up that opens by itself: a reminder

const remind = (t) => t.eval("import('/js/prefs.js').then(({ prefs }) => (prefs.toggleReminder({ src: app.source.id, id: '102', start: Date.now() + 30e3, end: Date.now() + 18e5, title: 'The Match', name: 'Sky News' }), app.actions.checkReminders(), 1))");
const watchNow = (s) => s.on.popup && lit('watch now')(s);
for (const [name, view, how] of [
  ['Live TV\'s search', 'live', { setup: "document.querySelector('.channels input, .live input').focus()" }],
  ['a text box in Settings', 'settings', { setup: "document.querySelector('[data-section=guide] input').focus()" }],
  ['Watch together', 'together', { setup: "document.querySelector('.wt-page input').focus()" }],
]) {
  check('reminder', `over a text box it has the remote: ${name}`, async (t) => {
    await t.go(view, how);
    await t.sees('a text box is highlighted', inText);
    await remind(t);
    await t.sees('"Watch now" is highlighted', watchNow);
    await t.press('down');
    await t.sees('↓ goes to "Dismiss"', (s) => s.on.popup && lit('dismiss')(s));
    await t.press('ok');
    await t.sees('OK closes it, and the text box is highlighted again', (s) => closed(s) && inText(s));
    if (t.kind === 'tv') {
      await sleep(1000);
      if (t.keyboardOpen()) t.fail('No on-screen keyboard: nobody asked for it');
    }
    await remind(t);
    await t.sees('the next one', watchNow);
    await t.press('left');
    await t.sees('← closes it too', (s) => closed(s) && inText(s));
  });
}
for (const view of ['live', 'guide', 'settings', 'together', 'web']) {
  check('reminder', `while the side menu is open: ${view}`, async (t) => {
    await t.go(view);
    if (view === 'settings') await t.press('down'); // (on the PC nothing is highlighted there before the first key)
    await t.press('menu');
    await t.sees('the side menu opens', menu);
    await remind(t);
    await t.sees('"Watch now" is highlighted, and the side menu is gone', (s) => watchNow(s) && !s.menu && !s.covered);
    await t.press('back');
    await t.sees('Back closes it, and something is highlighted', closed);
    await t.press('menu');
    await t.sees('☰ opens the side menu', menu);
  });
}
check('reminder', '"Watch now" in Settings: Back goes back there', async (t) => {
  await t.go('settings');
  await t.press('down');
  await remind(t);
  await t.sees('"Watch now" is highlighted', watchNow);
  await t.press('ok');
  await t.sees('the channel is on, in full screen', (s) => s.watching && !!s.channel, 3000);
  await t.press('back');
  await t.sees('Back leaves full screen, and something is highlighted', (s) => s.view === 'settings' && closed(s));
});
check('reminder', 'while typing on a website', async (t) => {
  await typeOnPage(t);
  await remind(t);
  await t.sees('it is there', (s) => s.on.popup);
  if (t.kind === 'tv') {
    await t.press('back'); // the first Back is for the on-screen keyboard
    await noKeyboard(t);
    await sleep(300);
  }
  await t.press('back');
  await t.sees('Back closes it', (s) => !s.layers);
  if (t.kind === 'tv') await t.sees('the pointer is there', lit('pointer'));
  else {
    await t.press('h', 'i');
    await sleep(200);
    if (await t.site('/page', 'document.querySelector("input").value') !== 'hi') t.fail('Typing goes on');
  }
});

// ------------------------------------------------------------------ Web (with a page from the pretend provider)

const openPage = async (t) => {
  await t.go('web');
  await t.eval(`(app.openWeb('http://${t.host}:${t.provider}/page'), 1)`);
  await t.waitFor("document.querySelector('#web webview, #web web-page')?.getURL().includes('/page')");
  await t.sees('the pointer is on the page', lit('pointer'), 4000);
  await sleep(500);
};
/** Moves the pointer to the text box in the middle of the page. (It starts where it was the last time.) */
const toBox = async (t) => {
  for (let i = 0; i < 12; i++) {
    const [x, y, w, h] = await t.eval("((r, b) => [r.left - b.left + r.width / 2, r.top - b.top + r.height / 2, b.width, b.height])(document.querySelector('.web-cursor').getBoundingClientRect(), document.querySelector('.web-body').getBoundingClientRect())");
    const across = x < w * 0.35 ? 'right' : x > w * 0.65 ? 'left' : '';
    const down = y < h * 0.25 ? 'down' : y > h * 0.45 ? 'up' : '';
    if (!across && !down) return;
    await t.press(across || down, ...(across ? [across, across] : []));
  }
  t.fail('The pointer gets to the text box');
};
check('web', 'the bar: ← → skip buttons that are off', async (t) => {
  await t.go('web');
  await t.press('up');
  for (const [dir, n] of [['right', 4], ['left', 8]]) {
    for (let i = 0; i < n; i++) {
      await t.press(dir);
      const s = await t.see();
      if (s.menu) break;
      if (!s.lit.length) t.fail('Something in the bar is highlighted');
      if (await t.eval("!!document.querySelector('.web-bar .focus:disabled')")) t.fail('A button that is off is not highlighted');
    }
  }
  await t.sees('the side menu opens at the left end', menu);
});
check('web', 'on a page: Back goes to the bar, then opens the side menu', async (t) => {
  await openPage(t);
  await t.press('back');
  await t.sees('the bar is highlighted', (s) => closed(s) && !lit('pointer')(s));
  await t.press('back');
  await t.sees('the side menu opens', menu);
  await t.press('right');
  await t.sees('→ goes back', closed);
});
check('web', 'on a page: ☰ opens the side menu, → goes back to the pointer', async (t) => {
  await openPage(t);
  await t.press('menu');
  await t.sees('the side menu opens', menu);
  await t.press('right');
  await t.sees('the pointer is back', lit('pointer'));
});
check('web', 'on a page: ← at the left edge opens the side menu', async (t) => {
  await openPage(t);
  await t.press('left:2500');
  await t.sees('the pointer is at the edge', lit('pointer'));
  await t.press('left');
  await t.sees('the side menu opens', menu);
});
check('web', 'on a page: typing in a text box, and Back', async (t) => {
  await openPage(t);
  await toBox(t);
  await t.press('ok');
  await t.sees('the page has the keyboard', lit('the website'), 2500);
  if (t.kind === 'tv') {
    await sleep(1200);
    if (t.keyboardOpen()) await t.press('back');
  } else {
    await t.press('h', 'i');
    await sleep(200);
    if (await t.site('/page', 'document.querySelector("input").value') !== 'hi') t.fail('"hi" is in the text box');
    await t.press('esc');
    await t.sees('Esc: the pointer is back', lit('pointer'), 2500);
    await t.press('ok');
    await t.sees('the page has the keyboard again', lit('the website'), 2500);
    await t.press('wait:300', 'back');
  }
  await t.sees('Back: the pointer is back', lit('pointer'), 2500);
});
check('web', 'a full-screen video on a page: Back leaves it, ☰ opens the side menu', async (t) => {
  const full = () => t.eval("document.body.classList.contains('web-fs')");
  const fill = async () => {
    // The button is just below the text box.
    await toBox(t);
    for (let i = 0; i < 12 && await t.eval("((r, b) => (r.top - b.top + r.height / 2) / b.height)(document.querySelector('.web-cursor').getBoundingClientRect(), document.querySelector('.web-body').getBoundingClientRect())") < 0.55; i++) await t.press('down');
    await t.press('ok');
    for (let i = 0; i < 30 && !await full(); i++) await sleep(100);
    if (!await full()) t.fail('OK on "Full screen" fills the screen');
    await sleep(600);
  };
  const gone = async (what) => {
    for (let i = 0; i < 20 && await full(); i++) await sleep(100);
    if (await full()) t.fail(what);
  };
  await openPage(t);
  for (const button of t.kind === 'pc' ? ['back', 'esc'] : ['back']) {
    await fill();
    await t.press(button);
    await gone(`${button} leaves full screen`);
    await t.sees('the pointer is on the page', (s) => closed(s) && lit('pointer')(s));
  }
  await fill();
  await t.press('menu');
  await gone('☰ leaves full screen');
  await t.sees('and opens the side menu', menu);
  await t.press('right');
  await t.sees('→ goes back to the pointer', lit('pointer'));
});
const typeOnPage = async (t) => {
  await openPage(t);
  await toBox(t);
  await t.press('ok');
  await t.sees('the page has the keyboard', lit('the website'), 2500);
  if (t.kind !== 'tv') return;
  await sleep(1200);
  if (!t.keyboardOpen()) t.fail('OK opens the on-screen keyboard');
};
const noKeyboard = async (t) => {
  if (t.kind !== 'tv') return;
  for (let i = 0; i < 10 && t.keyboardOpen(); i++) await sleep(100);
  if (t.keyboardOpen()) t.fail('The on-screen keyboard is closed');
};
check('web', 'on a page: ☰ while typing, and then another section', async (t) => {
  await typeOnPage(t);
  await t.press('menu');
  await t.sees('the side menu opens', menu);
  await noKeyboard(t);
  await t.press('up', 'up', 'ok');
  await t.sees('the guide opens', (s) => s.view === 'guide' && closed(s), 3000);
  await t.press('ok');
  await t.sees('OK plays the channel', (s) => !!s.channel);
  await t.press('back');
  await t.sees('Back opens the side menu', menu);
  await t.press('up', 'ok');
  await t.sees('Live TV opens', (s) => s.view === 'live' && closed(s), 3000);
  await t.press('ok:800');
  await t.sees('OK held opens the options', (s) => s.on.popup);
});
check('web', 'on a page: ☰ while typing, and → back to the page', async (t) => {
  await openPage(t);
  const height = await t.site('/page', 'innerHeight');
  await typeOnPage(t);
  await t.press('menu');
  await t.sees('the side menu opens', menu);
  await t.press('right');
  await t.sees('the pointer is back', lit('pointer'));
  await noKeyboard(t);
  for (let i = 0; i < 10 && await t.site('/page', 'innerHeight') !== height; i++) await sleep(100);
  const now = await t.site('/page', 'innerHeight');
  if (now !== height) t.fail(`The page has all of its place again (${height} → ${now})`);
});
check('web', 'on a page: OK on a text box and ☰ at once: the side menu has the remote', async (t) => {
  await openPage(t);
  await toBox(t);
  await t.press('ok', 'menu');
  await t.sees('the side menu opens', menu);
  await sleep(1000); // by now the page has found out that this is a text box
  await noKeyboard(t);
  await t.press('up');
  await t.sees('↑ goes to YouTube', (s) => menu(s) && lit('menu: YouTube')(s));
  await t.press('back');
  await t.sees('Back closes it, and the pointer is back', lit('pointer'));
});
check('web', 'on a page: a click beside the side menu closes it', async (t) => {
  await openPage(t);
  await t.press('menu');
  await t.sees('the side menu opens', menu);
  const [x, y] = await t.eval("((r) => [r.left + r.width / 2, r.top + r.height * 0.9])(document.querySelector('.web-body').getBoundingClientRect())");
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await t.page.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
  await t.sees('it closes', (s) => !s.menu && !s.covered);
  await t.press('esc');
  await t.sees('Esc gives the remote back to the app', (s) => closed(s) && !lit('the website')(s));
}, 'pc');
check('web', 'another section by itself while typing on a page (like after signing in to Twitch)', async (t) => {
  await typeOnPage(t);
  await t.eval("(app.showView('live'), 1)");
  await t.sees('Live TV is there', (s) => s.view === 'live' && closed(s), 3000);
  await noKeyboard(t);
  await t.press('ok');
  await t.sees('OK plays the channel', (s) => !!s.channel);
});

check('web', 'a page that can\'t be opened: OK tries again, ← and Back lead out', async (t) => {
  const port = t.provider + 50; // nobody answers there yet
  const again = (s) => closed(s) && lit('try again')(s) && !lit('pointer')(s);
  await t.go('web');
  await t.eval(`(app.emit('web-clear'), app.openWeb('http://127.0.0.1:${port}/'), 1)`); // the very first page fails
  await t.sees('"Try again" is highlighted', again, 6000);
  await t.press('left');
  await t.sees('← opens the side menu', menu);
  await t.press('right');
  await t.sees('→ goes back', again);
  await t.press('up');
  await t.sees('↑ goes to the bar', (s) => closed(s) && !lit('try again')(s));
  await t.press('down');
  await t.sees('and ↓ back', again);
  await t.press('ok', 'wait:400');
  await t.sees('still nobody there', again, 6000);
  const site = http.createServer((_, res) => res.end('<title>There</title><p>Here it is.</p>')).listen(port, '127.0.0.1');
  t.run?.('reverse', `tcp:${port}`, `tcp:${port}`); // (the TV's own 127.0.0.1 leads here now)
  try {
    await t.press('ok');
    await t.sees('the page is there', (s) => lit('pointer')(s) && !lit('try again')(s), 6000);
    await t.waitFor("document.querySelector('.web-error').matches('.hidden')");
    let title;
    for (let i = 0; i < 30 && title !== 'There'; i++) {
      await sleep(100);
      title = await t.site(`:${port}`, 'document.title').catch(() => '');
    }
    if (title !== 'There') t.fail(`The page is there (its title is "${title}")`);
    await t.press('back');
    await t.sees('Back goes to the bar', (s) => closed(s) && !lit('pointer')(s));
  } finally {
    t.run?.('reverse', '--remove', `tcp:${port}`);
    site.closeAllConnections();
    site.close();
    await t.eval("(app.emit('web-clear'), 1)");
  }
});

// ------------------------------------------------------------------ in a Watch-together room, with a friend's picture

const friendPlays = (friend) => friend.eval('tv.current?.id');
check('room', 'on its page the arrows reach everything, ←, Back and ☰ open the side menu', (t) => withFriend(t, async () => {
  await t.sees('"Full screen" is highlighted', (s) => closed(s) && lit('full screen')(s));
  for (const b of ['left', 'back', 'menu']) {
    await t.press(b);
    await t.sees(`${b} opens the side menu`, menu);
    await t.press('right');
    await t.sees('→ goes back', (s) => closed(s) && lit('full screen')(s));
  }
  for (const what of ['change channel', 'share my picture', 'talk']) {
    await t.press('right');
    await t.sees(`→ goes to "${what}"`, lit(what));
  }
  await t.press('down');
  await t.sees('↓ goes to the reactions', (s) => closed(s) && !lit('talk')(s));
  await t.until('right', '→ gets to the chat', inText, 9);
  await t.until('up', '↑ gets to "Leave"', lit('leave'), 3);
  await t.press('ok');
  await t.sees('OK leaves the room', (s) => closed(s) && lit('start a room')(s) && !s.channel, 3000);
}));
check('room', 'in full screen: another channel for everyone, with ↑ ↓ or from the list', (t) => withFriend(t, async (friend) => {
  await t.press('ok');
  await t.sees('full screen', (s) => s.watching, 3000);
  await t.press('up');
  await t.sees('↑ asks for the next channel', (s) => s.watching && /Asked Anna/.test(s.toast));
  await friend.waitFor("tv.current.id === '102'");
  await t.sees('and it is here too', (s) => s.channel.includes('Sky News'), 4000);
  for (const [open, close] of [['ok', 'left'], ['left', 'back']]) {
    await t.press(open);
    await t.sees(`${open} opens the list of channels`, (s) => s.on.popup && s.lit.length === 1, 3000);
    if (t.kind === 'tv') {
      await t.sees('a channel is highlighted', (s) => s.on.popup && lit('item: ')(s));
      await sleep(900);
      if (t.keyboardOpen()) t.fail('No on-screen keyboard over it');
    }
    await t.press(close);
    await t.sees(`${close} closes it`, (s) => s.watching);
  }
  await t.press('ok');
  await t.until('down', 'BBC One is highlighted', lit('bbc one'), 6);
  await t.press('ok');
  await friend.waitFor("tv.current.id === '101'");
  await t.sees('it plays here too', (s) => s.watching && s.channel.includes('BBC One'), 4000);
  await t.press('back');
  await t.sees('Back leaves full screen', (s) => closed(s) && !s.watching && s.view === 'together');
}));
check('room', 'a message from full screen, and then the arrows change the channel again', (t) => withFriend(t, async (friend) => {
  await t.press('ok');
  await t.sees('full screen', (s) => s.watching, 3000);
  if (t.kind === 'tv') {
    await t.press('ok:900');
    await t.sees('OK held opens the options', (s) => s.on.popup);
    await t.until('down', '"Write a message" is highlighted', lit('write a message'), 8);
    await t.press('ok');
    await t.sees('the text box is highlighted', inText);
    await sleep(1200);
    if (!t.keyboardOpen()) t.fail('The on-screen keyboard is open');
    await t.press('ok', 'down', 'down', 'down', 'right', 'right', 'right', 'right', 'right', 'right', 'ok'); // q, and its last key
  } else await t.press('slash', 'wait:200', 'q', 'ok');
  await friend.waitFor("app.together.lines.some((l) => l.name === 'Test' && l.text === 'q')");
  await t.press('back');
  await noKeyboard(t);
  await t.sees('Back: done typing', (s) => s.watching && !inText(s));
  await t.press('up');
  await friend.waitFor("tv.current.id === '102'");
  await t.press('back');
  await t.sees('Back leaves full screen', (s) => closed(s) && !s.watching);
}));
check('room', 'nothing starts to play over a website: not the friend\'s picture, nor a channel the friend picks', (t) => withFriend(t, async (friend) => {
  await t.go('web');
  await friend.eval('(tv.zap(1), 1)');
  await friend.waitFor("tv.current.id === '102'");
  await sleep(1500);
  await t.sees('the friend changed the channel: nothing plays here', (s) => s.view === 'web' && !s.channel, 0);
  // Now the other way round: the friend watches ours, and we go to the Web section.
  await t.go('live', { play: '101' });
  await t.eval('(app.together.share(), 1)');
  await friend.go('together');
  await friend.waitFor('tv.current?.room', 15000);
  await t.go('web');
  await friend.eval("(app.together.zap(1), app.together.say('And?'), 1)");
  await t.waitFor("app.together.lines.some((l) => l.text === 'And?')");
  await t.sees('the friend asked for another channel: nothing plays here', (s) => s.view === 'web' && !s.channel, 0);
  await friend.waitFor("app.together.lines.some((l) => l.text === 'Test is in the Web section right now')");
}));

// ------------------------------------------------------------------ YouTube (the real one: needs the internet)

const inYouTube = (t, code) => t.site('youtube.com/tv', code).catch(() => '');
/** What YouTube highlights: the page, and where on it. */
const YOUTUBE = "[location.hash.slice(0, 40), document.activeElement?.closest('ytlr-guide-response') ? 'its menu' : '', document.activeElement?.textContent.slice(0, 40)].join(' | ')";
const waitInYouTube = async (t, code, what) => {
  for (let i = 0; i < 100; i++) {
    if (await inYouTube(t, code)) return;
    await sleep(200);
  }
  t.fail(what);
};
const youtube = async (t) => {
  await t.go('youtube', { ready: 0 });
  await waitInYouTube(t, "document.activeElement?.tagName.startsWith('YT')", 'YouTube opens');
  await sleep(1000);
  if (await inYouTube(t, "!!document.querySelector('ytlr-welcome')")) { // the first time: sign in, or watch as a guest
    await t.press('ok', 'wait:700');
    for (let i = 0; i < 4 && !/guest/i.test(await inYouTube(t, 'document.activeElement.textContent')); i++) await t.press('down', 'wait:300');
    await t.press('ok');
    await waitInYouTube(t, "!document.querySelector('ytlr-welcome') && !!document.querySelector('ytlr-guide-response')", 'YouTube opens for a guest');
    await sleep(2500);
  }
  await t.sees('YouTube has the remote', lit('the website'), 4000);
  t.newTrail();
};
check('youtube', '☰ opens the side menu, → goes back', async (t) => {
  await youtube(t);
  const before = await inYouTube(t, YOUTUBE);
  await t.press('menu');
  await t.sees('the side menu opens', menu);
  await t.press('right');
  await t.sees('YouTube has the remote again', lit('the website'));
  const now = await inYouTube(t, YOUTUBE);
  if (now !== before) t.fail(`YouTube is as it was (${before} → ${now})`);
});
check('youtube', '← in YouTube\'s own menu opens the side menu, Back closes it', async (t) => {
  await youtube(t);
  await t.press('left:1500', 'wait:600');
  await t.sees('held, it stays in YouTube', lit('the website'));
  if (!(await inYouTube(t, YOUTUBE)).includes('its menu')) t.fail(`YouTube's own menu is open (${await inYouTube(t, YOUTUBE)})`);
  await t.press('left');
  await t.sees('the side menu opens', menu);
  await t.press('back');
  await t.sees('YouTube has the remote again', lit('the website'));
  await sleep(500);
  if (!t.inFront()) t.fail('IPTViewer is still open');
  await t.press('right', 'wait:600');
  await t.sees('→ stays in YouTube', lit('the website'));
  if ((await inYouTube(t, YOUTUBE)).includes('its menu')) t.fail('→ leaves YouTube\'s own menu');
});
check('youtube', 'Home, and Back twice: YouTube has the remote again when you come back', async (t) => {
  await youtube(t);
  await comeBack(t, 'home');
  await t.sees('YouTube has the remote', lit('the website'), 4000);
  await t.press('left:1500', 'wait:600');
  if (!(await inYouTube(t, YOUTUBE)).includes('its menu')) t.fail(`← opens YouTube's own menu (${await inYouTube(t, YOUTUBE)})`);
  for (let i = 0; i < 4 && !(await t.see()).menu; i++) await t.press('back', 'wait:900');
  await t.sees('Back leads out of YouTube, into the side menu', menu);
  await comeBack(t, 'back');
  await t.sees('the side menu is closed', (s) => s.view === 'youtube' && !s.menu && !s.covered, 4000);
  await youtube(t);
}, 'tv');
check('youtube', '← held a moment too long in YouTube\'s own menu: the next one works too', async (t) => {
  await youtube(t);
  await t.press('left:1500', 'wait:600');
  for (const left of ['left:420', 'left', 'left:900', 'left']) {
    await t.press(left);
    await t.sees('the side menu opens', menu);
    await t.press('back');
    await t.sees('YouTube has the remote again', lit('the website'));
    await sleep(300);
  }
});
check('youtube', 'Back goes back in YouTube, and out of it into the side menu', async (t) => {
  await youtube(t);
  await inYouTube(t, "(history.pushState(history.state, ''), history.pushState(history.state, ''), 1)"); // as if you had been elsewhere in it
  // Back opens YouTube's own menu, then its question whether to leave ("Exit", or signing in), and then it closes itself.
  for (let i = 0, before = await inYouTube(t, YOUTUBE); i < 3 && !(await t.see()).menu; i++) {
    await t.press('back', 'wait:900');
    const now = await inYouTube(t, YOUTUBE);
    if (now === before && !(await t.see()).menu) t.fail(`Back does something in YouTube (${now})`);
    before = now;
  }
  await t.sees('the side menu opens', menu);
  await t.press('right');
  await youtube(t); // it starts again
});
check('youtube', 'on YouTube\'s first screen (here in private mode) Back opens the side menu', async (t) => {
  await t.go('youtube', { ready: 0 });
  await t.eval('(app.setPrivate(true), 1)');
  try {
    await waitInYouTube(t, "!!document.querySelector('ytlr-welcome') && document.activeElement?.tagName.startsWith('YT')", 'YouTube\'s first screen');
    await t.press('wait:1000', 'back');
    await t.sees('the side menu opens', menu);
  } finally {
    await t.eval('(app.closeRail(), app.setPrivate(false), 1)');
  }
});
check('youtube', 'while YouTube is loading, ← and Back open the side menu', async (t) => {
  await youtube(t);
  for (const button of ['left', 'back']) {
    for (let i = 0; i < 3 && !(await t.see()).menu; i++) { // (now and then YouTube is there first)
      await t.eval("(app.emit('private'), 1)"); // the very first moment: no page yet
      await t.press(button, 'wait:500');
    }
    await t.sees(`${button} opens the side menu`, menu);
    await t.eval('(app.closeRail(), 1)');
  }
  await youtube(t);
  const online = await t.cutOff('youtube.com/tv', ['*youtube.com/s/*']);
  try {
    await t.eval("(app.emit('youtube-adfree'), 1)"); // it starts again, but never gets further than the empty page
    await waitInYouTube(t, "document.readyState !== 'loading' && document.activeElement === document.body", 'YouTube is loading');
    for (const button of ['left', 'back', 'left']) {
      await t.press('down', 'ok', button);
      await t.sees(`${button} opens the side menu`, menu);
      await t.press('right');
      await t.sees('→ closes it', (s) => !s.menu && !s.covered);
    }
  } finally {
    online();
    await t.eval("(app.emit('youtube-adfree'), 1)");
  }
  await t.press('menu');
  await waitInYouTube(t, "document.activeElement?.tagName.startsWith('YT')", 'YouTube opens');
  await sleep(700);
  await t.sees('the side menu keeps the remote when YouTube is there', menu);
  await t.press('right');
  await t.sees('YouTube has the remote', lit('the website'));
});
check('youtube', 'a reminder over YouTube has the remote, and gives it back', async (t) => {
  await youtube(t);
  const before = await inYouTube(t, YOUTUBE);
  await remind(t);
  await t.sees('"Watch now" is highlighted', (s) => s.on.popup && lit('watch now')(s));
  await t.press('down');
  await t.sees('↓ goes to "Dismiss"', (s) => s.on.popup && lit('dismiss')(s));
  await t.press('ok');
  await t.sees('OK closes it, and YouTube has the remote again', (s) => !s.layers && lit('the website')(s));
  const now = await inYouTube(t, YOUTUBE);
  if (now !== before) t.fail(`YouTube is as it was (${before} → ${now})`);
  await remind(t);
  await t.sees('the next one', (s) => s.on.popup && lit('watch now')(s));
  await t.press('back');
  await t.sees('Back closes it too', (s) => !s.layers && lit('the website')(s));
  await remind(t);
  await t.sees('and one more', (s) => s.on.popup && lit('watch now')(s));
  await t.press('ok');
  const { channel } = await t.sees('the channel is on, in full screen', (s) => s.watching && !!s.channel, 3000);
  await t.press('back');
  await t.sees('Back leaves full screen, to where the channel is', (s) => s.view === 'live' && closed(s) && s.channel === channel, 3000);
});
check('youtube', 'OK held on YouTube in the side menu picks nothing in YouTube', async (t) => {
  await youtube(t);
  const before = await inYouTube(t, YOUTUBE);
  await t.press('menu');
  await t.sees('the side menu opens', menu);
  await t.press('ok:1500', 'wait:700');
  await t.sees('YouTube has the remote', lit('the website'));
  const now = await inYouTube(t, YOUTUBE);
  if (now !== before) t.fail(`YouTube is as it was (${before} → ${now})`);
});

check('youtube', 'without internet: OK tries again, ← and Back open the side menu', async (t) => {
  await youtube(t);
  const again = (s) => closed(s) && lit('try again')(s);
  const online = await t.cutOff('youtube.com/tv');
  try {
    await t.eval("(app.emit('youtube-adfree'), 1)"); // YouTube starts again
    await t.sees('"Try again" is highlighted', again, 8000);
    await t.press('left');
    await t.sees('← opens the side menu', menu);
    await t.press('right');
    await t.sees('→ goes back', again);
    await t.press('back');
    await t.sees('Back opens the side menu', menu);
    await t.press('right');
    await t.sees('→ goes back', again);
    await t.press('ok', 'wait:600');
    await t.sees('still no internet', again, 8000);
  } finally {
    online();
  }
  await t.press('ok');
  await t.sees('YouTube is there', (s) => lit('the website')(s) && !lit('try again')(s), 15000);
  await youtube(t);
});

export const checks = list;
