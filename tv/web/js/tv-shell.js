// The TV around the interface: where the picture shows behind the page, the remote's buttons, the on-screen
// keyboard, and leaving the app and coming back.
import { app, movesTextCursor } from './main.js';
import { $, isTextInput } from './util.js';
import { installWebviews, focusedPage } from './webview.js';
import { showLicences } from './licences.js';

const native = window.native;
const body = document.body;
const view = $('#view');
const stage = $('#stage');
const video = $('#video');
installWebviews(app);
app.showLicences = () => showLicences(app);

// ---------------------------------------------------------------- the picture

let placed = '';
/** Tells the app's player where #stage is: it shows the picture there, behind the page. */
function place() {
  if (!innerWidth) return; // the page has no size yet
  const r = stage.getBoundingClientRect();
  const at = {
    shown: !stage.classList.contains('hidden'),
    x: r.left / innerWidth,
    y: r.top / innerHeight,
    w: r.width / innerWidth,
    h: r.height / innerHeight,
    fit: video.style.objectFit || 'contain',
  };
  if (JSON.stringify(at) === placed) return;
  placed = JSON.stringify(at);
  native.send('video:place', at);

  // In Settings the small picture is over the page. From behind it only shows through a hole.
  let hole = '';
  if (at.shown && body.classList.contains('mini-player')) {
    const v = view.getBoundingClientRect();
    const [x1, y1, x2, y2] = [r.left - v.left, r.top - v.top, r.right - v.left, r.bottom - v.top].map((n) => `${n}px`);
    hole = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x1} ${y1}, ${x2} ${y1}, ${x2} ${y2}, ${x1} ${y2}, ${x1} ${y1})`;
  }
  view.style.clipPath = hole;
}
const { layoutStage } = app;
app.layoutStage = () => {
  layoutStage();
  place();
};
new ResizeObserver(place).observe(stage); // side panels make it narrower
new MutationObserver(place).observe(video, { attributes: true, attributeFilter: ['style'] }); // picture size

app.player.addEventListener('state', ({ detail: { state } }) => {
  navigator.mediaSession.playbackState = { idle: 'none', error: 'none', ended: 'none', paused: 'paused' }[state] || 'playing';
});
app.player.addEventListener('no-sound', ({ detail: { item, format } }) => {
  app.toast(`This device can't play the sound of "${item.name}" (${format}).`, { error: true, ms: 7000 });
});

// ---------------------------------------------------------------- Watch together

app.on('together', () => {
  const { sharing, connected } = app.together;
  if (!sharing || connected) app.player.share(sharing); // alone in the room: nothing to send yet
});
app.player.addEventListener('cant-share', ({ detail: { item } }) => {
  app.toast(`Your friends can't see "${item.name}": it has a format that only plays on this TV.`, { error: true, ms: 7000 });
});

// ---------------------------------------------------------------- the remote

/** Presses a key, as if it came from a keyboard. */
function press(key, repeat = false) {
  (document.activeElement || body).dispatchEvent(new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true }));
}

/** Back: closes what is on top, then opens the side menu, then leaves the app. */
function back() {
  const page = app.layers.length ? null : focusedPage();
  if (page && app.viewId === 'youtube') page.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); // YouTube's own Back
  else if (page) app.view.onNative({ key: 'Escape' }); // done typing on a website
  else if (body.classList.contains('web-fs')) native.send('page:unfull');
  else if (app.railOpen && app.railByBack) { // (opened with ← or ☰, Back only closes it)
    app.leaveRail(); // or it would still be open the next time
    native.send('leave');
  } else press('GoBack');
}

const t = app.tv;
const BUTTONS = {
  GoBack: back,
  Menu: () => app.sideMenu(), // ☰
  SideMenu: () => !app.railOpen && app.sideMenu(), // Back, held
  Info: () => press(app.viewId === 'live' && !app.layers.length ? 'EnterLong' : 'Info'),
  LastChannel: () => t.lastChannel(),
  MediaPlayPause: () => t.togglePause(),
  MediaPlay: () => app.player.paused && t.togglePause(),
  MediaPause: () => !app.player.paused && t.togglePause(),
  MediaStop: () => t.stop(),
  MediaTrackNext: () => t.zap(1),
  MediaTrackPrevious: () => t.zap(-1),
  Guide: () => app.showView('guide'),
  LiveTV: () => app.showView('live'),
  Settings: () => app.showView('settings'),
  Search: () => {
    app.showView('live');
    press('/');
    openKeyboardSoon();
  },
  // The coloured buttons some remotes have. (Yellow, for favorites, goes to the list or the picture itself.)
  ColorF0Red: () => { // chat, game stats or the room beside the picture
    if (t.watching) press('t');
    else if (t.current && !app.layers.length) {
      t.enterWatch();
      if (!app.chat.open && !app.stats.open && !app.together.panelShown) press('t');
    }
  },
  ColorF1Green: () => app.showView('guide'),
  ColorF3Blue: () => BUTTONS.Info(),
};
native.on('key', ({ key, repeat }) => {
  const run = BUTTONS[key];
  if (!run) press(key, repeat);
  else if (!repeat) run();
});

// The WebView doesn't say which presses are repeats of an arrow that is held. (Of other buttons it doesn't get any, see
// MainActivity.)
const down = new Set();
window.addEventListener('keydown', (e) => {
  if (!e.isTrusted || !/^(Arrow|Page)/.test(e.key)) return;
  if (down.has(e.key)) Object.defineProperty(e, 'repeat', { value: true });
  down.add(e.key);
}, true);
window.addEventListener('keyup', (e) => down.delete(e.key), true);
window.addEventListener('blur', () => down.clear());

// On a TV the WebView has its own idea of what arrow keys are for: it gives the focus to whatever is next in that
// direction and can be clicked, as if a mouse was there. Only this interface moves the highlight, so the WebView
// doesn't get to see them. (It once opened the side menu that way, which then stayed open over the page.)
document.addEventListener('keydown', (e) => {
  if (e.key.startsWith('Arrow') && !movesTextCursor(e)) e.preventDefault();
});
document.addEventListener('focusin', (e) => {
  if (!e.target.matches('button, input, select, textarea, a[href], [tabindex]')) e.target.blur();
});

// ---------------------------------------------------------------- the on-screen keyboard

let covered = 0; // how much of the screen's height it covers
let pressedOk = -Infinity; // when, if that was the last key (not in the side menu: you want to see the section first)
let selected = null; // the text box whose text was all selected (the address bar), so that typing replaces it
document.addEventListener('keydown', (e) => {
  pressedOk = e.key === 'Enter' && !app.railOpen ? e.timeStamp : -Infinity;
}, true);

// It opens when OK is pressed on a text box, not each time the remote passes one.
document.addEventListener('focusin', (e) => {
  const text = isTextInput(e.target);
  native.send('text', text);
  if (!text) return;
  e.target.virtualKeyboardPolicy = 'manual';
  // User names, addresses and channel names: they are typed as they are, like with a PC's keyboard.
  e.target.setAttribute('autocapitalize', 'none');
  e.target.setAttribute('autocorrect', 'off');
  // OK on something that leads to a text box ("Add", "Search"): typing is what comes next. And an open keyboard whose
  // "Next" led here has to hear what this box is for (a password, for example).
  if (!app.givingKeys && (covered || performance.now() - pressedOk < 700)) openKeyboardSoon();
});
document.addEventListener('focusout', () => native.send('text', false));
document.addEventListener('click', (e) => e.isTrusted && isTextInput(e.target) && openKeyboard()); // with a mouse

function openKeyboard() {
  const box = document.activeElement;
  if (!isTextInput(box) && !focusedPage()) return;
  selected = box.value && box.selectionStart === 0 && box.selectionEnd === box.value.length ? box : null;
  native.send('keyboard:open');
}
/** OK was pressed where the app thinks there is something to type in. */
native.on('keyboard:open', () => {
  if (isTextInput(document.activeElement) || focusedPage()) return openKeyboard();
  // There isn't (any more), so OK was meant for what is highlighted.
  native.send('text', false);
  for (const type of ['keydown', 'keyup']) (document.activeElement || body).dispatchEvent(new KeyboardEvent(type, { key: 'Enter', bubbles: true, cancelable: true }));
});
/** For a text box that has just got the focus: the WebView knows about it two frames later. */
const openKeyboardSoon = () => requestAnimationFrame(() => requestAnimationFrame(openKeyboard));

/** Moves the page up when the keyboard is over the text box. */
function showTextBox() {
  body.style.transform = '';
  const el = document.activeElement;
  if (covered && isTextInput(el)) {
    const over = el.getBoundingClientRect().bottom + 24 - innerHeight * (1 - covered);
    if (over > 0) body.style.transform = `translateY(${-Math.ceil(over)}px)`;
  }
  place();
}
native.on('keyboard', ({ shown, height }) => {
  covered = shown ? height : 0;
  // Google's keyboard puts the cursor at the end when it opens.
  if (shown && selected) setTimeout((box) => document.activeElement === box && box.select(), 250, selected);
  selected = null;
  // Closed over a website, or the room's chat beside the picture: typing is done, so the remote does there what it did before.
  if (!shown && app.viewId === 'web' && focusedPage()) app.view.onNative({ key: 'Escape' });
  else if (!shown && app.together.typing) document.activeElement.blur();
  showTextBox();
});
document.addEventListener('focusin', showTextBox);

// The same for text boxes on websites. (Web says where the remote is in data-zone; "native" is on the page.)
let onPage = false;
new MutationObserver(() => {
  const now = $('#web').dataset.zone === 'native' && !!focusedPage();
  if (now === onPage) return;
  onPage = now;
  if (now || !isTextInput(document.activeElement)) native.send('text', now);
  if (now) native.send('keyboard:open');
}).observe($('#web'), { attributes: true, attributeFilter: ['data-zone'] });

// ---------------------------------------------------------------- Twitch sign-in

// The PC app opens a window for it. Here it is a page in the Web section: when Twitch has signed you in there, the
// app takes over the sign-in and goes back to Settings.
native.handle('twitch:signin', async () => {
  const signIn = async (token) => {
    try {
      return { ok: true, auth: await native.server('twitch.signIn', token) };
    } catch (err) {
      await native.call('twitch:forget');
      return { ok: false, error: err.message };
    }
  };
  const before = await native.call('twitch:cookie');
  if (before) return signIn(before); // signed in there already
  app.openWeb('https://www.twitch.tv/login');
  app.toast('Sign in to Twitch here. IPTViewer goes back to Settings by itself.', { ms: 8000 });
  let token = '';
  while (!token && app.viewId === 'web') {
    await new Promise((r) => setTimeout(r, 1000));
    token = await native.call('twitch:cookie');
  }
  const result = token ? await signIn(token) : { ok: false };
  if (result.ok) await app.twitch.refresh(); // Settings opens again, and says who is signed in
  if (app.viewId === 'web') app.showView('settings', { section: 'twitch' });
  return result;
});
native.handle('twitch:signout', async () => {
  await native.server('twitch.signOut');
  await native.call('twitch:forget');
});

// Older WebViews keep the websites' data together with the interface's. After "Clear everything", the theme for the
// first moment of the next start is put back.
app.on('web-clear', () => setTimeout(() => localStorage.setItem('iptviewer-theme', app.theme), 1500));

// ---------------------------------------------------------------- picture-in-picture

/** The whole app shrinks to a small window over other apps, so the picture has to fill it. */
t.togglePip = () => {
  if (!t.current) return;
  if (!t.watching) t.enterWatch();
  native.call('pip').catch(() => app.toast('Picture-in-picture is not available right now.', { error: true }));
};

// ---------------------------------------------------------------- leaving the app and coming back

let left = null; // what was playing

native.on('app:hidden', () => {
  if (!t.current || t.current.room) return;
  left = { item: t.current, list: t.list, prog: t.mode === 'catchup' && t.prog, at: app.player.position(), watching: t.watching, paused: app.player.paused };
  t.stop();
});
native.on('app:shown', () => {
  const was = left;
  left = null;
  if (!was || t.current || !['live', 'guide', 'settings', 'together'].includes(app.viewId)) return;
  if (was.prog) t.playCatchup(was.item, was.prog, was.at);
  else t.play(was.item, was.list);
  if (was.watching) t.enterWatch();
});

place();
