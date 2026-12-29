// Watch together page. Out of a room: your name, start a room, or join one with a code.
// In a room: the shared picture, who is sharing what, the controls (watch, change channel,
// share, talk, react), the room code, who is here and the chat.
// Arrow keys move between the controls by where they are on screen.
import { h, icon, isTextInput, isTV } from '../util.js';
import { prefs } from '../prefs.js';
import { REACTIONS, fmtCode, codeProblem } from '../together.js';

export function togetherView(app) {
  const w = app.together;
  let root;
  let mode = null; // 'lobby' | 'room'
  let ui = {};
  let offs = [];
  let pinned = true;
  let relayTimer = null;

  // ---------------------------------------------------------------- helpers

  function btn(cls, name, label, fn, title) {
    const b = h('button', { class: `btn ${cls}`.trim(), title: title || '', onclick: (e) => {
      e.stopPropagation();
      fn();
    } });
    setBtn(b, name, label);
    return b;
  }
  function setBtn(b, name, label, { disabled = false, title } = {}) {
    const key = `${name}|${label}`;
    if (b._key !== key) {
      b._key = key;
      b.innerHTML = name ? icon(name) : '';
      b.append(h('span', { text: label }));
    }
    b.disabled = disabled;
    if (title != null) b.title = title;
  }

  const focusables = () => (root ? [...root.querySelectorAll('button:not([disabled]), input:not([disabled])')].filter((el) => el.offsetParent !== null) : []);

  function focusDefault() {
    const el = ui.first?.() || focusables()[0];
    el?.focus();
  }

  /** Move focus to the nearest control in the direction of the arrow. */
  function nav(key) {
    const list = focusables();
    const cur = document.activeElement;
    if (!list.includes(cur)) {
      focusDefault();
      return true;
    }
    const r = cur.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    let best = null;
    let bestScore = Infinity;
    for (const el of list) {
      if (el === cur) continue;
      const b = el.getBoundingClientRect();
      const x = b.left + b.width / 2;
      const y = b.top + b.height / 2;
      let main;
      let cross;
      if (key === 'ArrowRight') {
        if (b.left < r.right - 2) continue;
        main = b.left - r.right;
        cross = Math.max(0, Math.abs(y - cy) - r.height / 2);
      } else if (key === 'ArrowLeft') {
        if (b.right > r.left + 2) continue;
        main = r.left - b.right;
        cross = Math.max(0, Math.abs(y - cy) - r.height / 2);
      } else if (key === 'ArrowDown') {
        if (b.top < r.bottom - 2) continue;
        main = b.top - r.bottom;
        cross = Math.abs(x - cx);
      } else {
        if (b.bottom > r.top + 2) continue;
        main = r.top - b.bottom;
        cross = Math.abs(x - cx);
      }
      const score = main + cross * 3;
      if (score < bestScore) {
        bestScore = score;
        best = el;
      }
    }
    if (!best) return key !== 'ArrowLeft'; // nothing to the left: the side menu opens
    best.focus();
    best.scrollIntoView({ block: 'nearest' });
    return true;
  }

  // ---------------------------------------------------------------- out of a room

  function buildLobby() {
    const nameInput = h('input', { type: 'text', maxlength: '32', placeholder: 'How the others see you', spellcheck: 'false', value: prefs.ui('wtName', '') });
    const saveName = () => w.setName(nameInput.value);
    nameInput.addEventListener('change', saveName);
    const codeInput = h('input', { type: 'text', class: 'wt-code-input', maxlength: '20', placeholder: 'ABCD-EFGH-JKLM', spellcheck: 'false', autocomplete: 'off' });
    const status = h('div', { class: 'form-status' });
    const say = (text, error = false) => {
      status.textContent = text;
      status.classList.toggle('error', error);
    };
    codeInput.addEventListener('input', () => {
      const atEnd = codeInput.selectionStart === codeInput.value.length;
      const v = fmtCode(codeInput.value).slice(0, 14);
      if (v !== codeInput.value && atEnd) codeInput.value = v;
      say('');
    });

    let busy = false;
    async function start() {
      if (busy) return;
      busy = true;
      saveName();
      startBtn.classList.add('busy');
      try {
        await w.start();
      } catch (err) {
        app.toast(err.message || 'The room could not be started.', { error: true });
        startBtn.classList.remove('busy');
      }
      busy = false;
    }
    async function join() {
      if (busy) return;
      const problem = codeProblem(codeInput.value);
      if (problem) {
        say(problem, true);
        codeInput.focus();
        return;
      }
      busy = true;
      saveName();
      say('Joining…');
      try {
        await w.join(codeInput.value);
      } catch (err) {
        say(err.message || 'Could not join.', true);
      }
      busy = false;
    }
    const startBtn = btn('primary', 'cast', 'Start a room', start);
    const joinBtn = btn('', 'users', 'Join', join);
    nameInput.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      e.stopPropagation();
      saveName();
      startBtn.focus();
    });
    codeInput.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      e.stopPropagation();
      join();
    });

    root.replaceChildren(
      h('div', { class: 'wt-lobby' },
        h('div', { class: 'view-header' }, h('h1', { class: 'view-title', text: 'Watch together' })),
        h('p', { class: 'lead', text: 'Watch with friends who also have IPTViewer. One of you shares the picture; everyone sees and hears it, chats, sends reactions and can talk. Anyone in the room can change the channel.' }),
        h('div', { class: 'field wt-name' }, h('label', { text: 'Your name' }), nameInput, h('div', { class: 'hint', text: 'Shown to the others in the room.' })),
        h('div', { class: 'wt-cards' },
          h('div', { class: 'wt-card' },
            h('div', { class: 'src-icon', html: icon('cast') }),
            h('h3', { text: 'Start a room' }),
            h('p', { text: 'You share what you\'re watching. You get a code to send to your friends.' }),
            h('div', { class: 'wt-card-actions' }, startBtn)),
          h('div', { class: 'wt-card' },
            h('div', { class: 'src-icon', html: icon('users') }),
            h('h3', { text: 'Join a room' }),
            h('p', { text: 'Type the code a friend sent you.' }),
            h('div', { class: 'wt-join' }, codeInput, joinBtn),
            status)),
        h('div', { class: 'wt-about' },
          h('h3', { text: 'How it works' }),
          h('ul', {},
            h('li', { text: 'The apps connect straight to each other. Free public relays only help them find each other, and everything sent through them is encrypted with the room code.' }),
            h('li', { text: 'Only people with the code can join. Treat it like a password and make a new room for new people.' }),
            h('li', { text: 'Sharing uses about 4.5 Mb/s of upload for each friend watching. The Web section isn\'t shared.' }),
            h('li', { text: 'Some strict networks (work, school, some mobile hotspots) block direct connections. If a friend never connects, try another network.' })))));
    ui = { first: () => (cleanName() ? startBtn : nameInput), codeInput, startBtn };
  }
  const cleanName = () => (prefs.ui('wtName', '') || '').trim();

  // ---------------------------------------------------------------- in a room

  function buildRoom() {
    const slotMsg = h('div', { class: 'wt-empty' });
    const slot = h('div', { class: 'preview-slot wt-slot' }, slotMsg);
    slot.addEventListener('click', () => {
      if (app.tv.current) app.tv.enterWatch();
    });
    const nowEl = h('div', { class: 'wt-now' });
    const mainBtn = btn('primary', 'play', 'Watch', () => mainAction());
    const changeBtn = btn('', 'list', 'Change channel', () => w.picker());
    const shareBtn = btn('', 'cast', 'Share my picture', () => w.share());
    const micBtn = btn('', 'mic', 'Talk', () => w.toggleMic());
    const reacts = h('div', { class: 'wt-reacts big' }, REACTIONS.map((e) => h('button', { class: 'wt-react-btn', title: `React ${e}`, text: e, onclick: (ev) => {
      ev.stopPropagation();
      w.react(e);
    } })));

    const codeEl = h('div', { class: 'wt-code' });
    const netEl = h('div', { class: 'wt-net' });
    const hintText = h('span');
    const hintEl = h('div', { class: 'wt-hint hidden' }, h('span', { class: 'wt-hint-ic', html: icon('alert') }), h('div', {}, hintText,
      btn('small', 'settings', 'Set up a relay', () => app.showView('settings', { section: 'together' }))));
    const copyBtn = btn('small', 'copy', 'Copy invite', () => copyInvite());
    const leaveBtn = btn('small danger', 'leave', 'Leave', () => w.leave());
    const peopleHead = h('span', { class: 'panel-label' });
    const peopleEl = h('div', { class: 'wt-people' });
    const linesEl = h('div', { class: 'chat-lines wt-lines' });
    linesEl.addEventListener('scroll', () => {
      pinned = linesEl.scrollTop + linesEl.clientHeight >= linesEl.scrollHeight - 30;
    });
    const chatInput = h('input', { type: 'text', class: 'wt-say-input', placeholder: isTV ? 'Say something' : 'Say something (press /)', maxlength: '500', spellcheck: 'false' });
    const send = () => {
      w.say(chatInput.value);
      chatInput.value = '';
      pinned = true;
    };
    const sendBtn = h('button', { class: 'wt-send', title: 'Send', 'aria-label': 'Send', html: icon('send'), onclick: (e) => {
      e.stopPropagation();
      send();
    } });
    chatInput.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      e.stopPropagation();
      send();
    });

    root.replaceChildren(
      h('div', { class: 'wt-room' },
        h('section', { class: 'wt-main' },
          slot,
          nowEl,
          h('div', { class: 'wt-controls' }, mainBtn, changeBtn, shareBtn, micBtn),
          reacts),
        h('section', { class: 'wt-side' },
          h('div', { class: 'panel wt-code-card' },
            h('div', { class: 'panel-head' }, h('span', { text: 'Room code' })),
            codeEl,
            netEl,
            h('div', { class: 'wt-code-actions' }, isTV ? null : copyBtn, leaveBtn),
            hintEl),
          h('div', { class: 'panel wt-people-card' }, h('div', { class: 'panel-head' }, peopleHead), peopleEl),
          h('div', { class: 'panel wt-chat' },
            h('div', { class: 'panel-head' }, h('span', { text: 'Chat' })),
            linesEl,
            h('div', { class: 'wt-say' }, chatInput, sendBtn)))));
    ui = { slotMsg, nowEl, mainBtn, changeBtn, shareBtn, micBtn, codeEl, netEl, hintEl, hintText, peopleHead, peopleEl, linesEl, chatInput, first: () => (mainBtn.disabled ? shareBtn : mainBtn) };
    pinned = true;
  }

  /** The big button: watch the shared picture, go full screen, or pick a channel to share. */
  function mainAction() {
    const s = w.sharer();
    if (s && !s.self && !s.watching) w.watch();
    else if (app.tv.current) app.tv.enterWatch();
    else if (app.source) app.showView('live');
  }

  async function copyInvite() {
    const text = `Watch TV with me in IPTViewer: open Watch together, choose "Join a room" and type ${w.code}`;
    try {
      await navigator.clipboard.writeText(text);
      app.toast('Invite copied. Paste it to your friends.');
    } catch {
      app.toast(`The room code is ${w.code}`, { ms: 6000 });
    }
  }

  function updateRoom() {
    const s = w.sharer();
    const cur = app.tv.current;
    const n = s?.now;
    const what = n ? [n.name, n.catchup || n.title].filter(Boolean).join(' · ') : '';

    // What the room is watching
    let msg;
    if (!s) msg = 'Nobody is sharing a picture yet. Share yours, or wait for a friend to share theirs.';
    else if (s.self) msg = cur ? '' : 'You\'re sharing. Play a channel (Live TV) and everyone here sees it.';
    else if (!s.watching) msg = `${s.name} is sharing${what ? ` ${what}` : ''}. Press Watch to see it.`;
    else msg = `Waiting for ${s.name}'s picture…`;
    ui.slotMsg.textContent = msg;
    ui.nowEl.replaceChildren(...(s
      ? [h('span', { class: 'badge together', html: `${icon('cast')}${s.self ? 'You\'re sharing' : `${s.name} is sharing`}` }),
        h('span', { class: 'ellipsis', text: what || (s.self ? 'Nothing playing yet' : 'Connecting…') }),
        n?.paused ? h('span', { class: 'badge soft', text: 'Paused' }) : null].filter(Boolean)
      : [h('span', { class: 'muted', text: 'Nobody is sharing right now' })]));

    // Controls
    if (s && !s.self && !s.watching) setBtn(ui.mainBtn, 'play', `Watch ${s.name}'s picture`);
    else if (cur) setBtn(ui.mainBtn, 'fullscreen', 'Full screen');
    else setBtn(ui.mainBtn, 'tv', 'Pick a channel', { disabled: !app.source });
    setBtn(ui.changeBtn, 'list', 'Change channel', { disabled: !s, title: s ? (s.self ? 'Pick a channel in Live TV' : `Plays on ${s.name}'s app for everyone`) : 'Nobody is sharing yet' });
    setBtn(ui.shareBtn, 'cast', w.sharing && s?.self ? 'Stop sharing' : 'Share my picture', { title: 'Everyone in the room sees what your player shows' });
    ui.shareBtn.classList.toggle('on', w.sharing && !!s?.self);
    setBtn(ui.micBtn, w.micOn || !w.hasMic ? 'mic' : 'micOff', !w.hasMic ? 'Talk' : w.micOn ? 'Mute mic' : 'Unmute mic', { title: 'Voice chat with the room' });
    ui.micBtn.classList.toggle('on', w.micOn);

    // Code and connection
    ui.codeEl.textContent = w.code;
    const others = w.members().length - 1;
    let net;
    if (!w.online) net = Date.now() - joinedAt > 12e3 ? 'Can\'t reach the relays. Check your internet connection.' : 'Connecting…';
    else if (!others) net = 'Online. Waiting for friends to join…';
    else net = `Online · ${w.connected} of ${others} connected`;
    if (w.relayOn) net += ' · relay ready';
    ui.netEl.textContent = net;
    // Strict network, or a friend who can't get in, and no relay yet: say what helps.
    const strict = w.network && (w.network.strict || !w.network.udp);
    let hint = '';
    if (!w.relayOn && w.trouble) hint = strict
      ? 'A friend can\'t connect: your network blocks direct connections. A free relay fixes it (only one of you needs one).'
      : 'A friend can\'t connect: their network probably blocks direct connections. A free relay on either side fixes it.';
    else if (!w.relayOn && strict && (!others || w.connected < others)) hint = 'Your network blocks direct connections, so friends may not get in. A free relay fixes it.';
    ui.hintEl.classList.toggle('hidden', !hint);
    ui.hintText.textContent = hint;

    // People
    const ms = w.members();
    ui.peopleHead.textContent = `People · ${ms.length}`;
    ui.peopleEl.replaceChildren(...ms.map((m) => h('div', { class: `wt-person${m.speaking ? ' speaking' : ''}${m.connecting ? ' connecting' : ''}` },
      h('i', { class: 'wt-avatar', style: { background: w.colorOf(m.id) }, text: (m.name.trim()[0] || '?').toUpperCase() }),
      h('span', { class: 'ellipsis', text: m.self ? `${m.name} (you)` : m.name }),
      m.connecting ? h('span', { class: `wt-sub${m.trouble ? ' bad' : ' dim'}`, text: m.trouble ? 'can\'t connect' : 'connecting…' }) : null,
      m.sharing ? h('span', { class: 'wt-flag', title: 'Sharing their picture', html: icon('cast') }) : null,
      m.mic ? h('span', { class: 'wt-flag', title: 'Microphone on', html: icon('mic') }) : null)));

    // Chat
    w.renderLines(ui.linesEl);
    if (pinned) ui.linesEl.scrollTop = ui.linesEl.scrollHeight;
  }
  let joinedAt = Date.now();

  // ---------------------------------------------------------------- render

  function render() {
    if (!root) return;
    const want = w.inRoom ? 'room' : 'lobby';
    if (want !== mode) {
      const hadFocus = root.contains(document.activeElement);
      mode = want;
      if (want === 'room') {
        joinedAt = Date.now();
        buildRoom();
      } else buildLobby();
      app.layoutStage();
      if (hadFocus || !app.railOpen) requestAnimationFrame(focusDefault);
    }
    if (mode === 'room') {
      const on = document.activeElement;
      updateRoom();
      if (root.contains(on) && !focusables().includes(on)) focusDefault();
    }
  }

  return {
    id: 'together',
    mount(el) {
      root = h('div', { class: 'wt-page' });
      el.append(root);
      render();
      // Coming here while someone shares and nothing else plays: show their picture.
      const s = w.sharer();
      if (s && !s.self && !s.watching && !app.tv.current) w.watch();
      offs.push(
        app.on('together', render),
        app.on('channel', render),
      );
      const onState = () => render();
      app.player.addEventListener('state', onState);
      offs.push(() => app.player.removeEventListener('state', onState));
      relayTimer = setInterval(() => mode === 'room' && updateRoom(), 3000); // "can't reach the relays" after a while
    },

    unmount() {
      clearInterval(relayTimer);
      offs.forEach((off) => off());
      offs = [];
      root = null;
      mode = null;
    },

    focus() {
      if (!root?.contains(document.activeElement)) focusDefault();
    },

    onKey(e) {
      const k = e.key;
      const a = document.activeElement;
      if (isTextInput(a)) {
        if (k === 'Escape') {
          a.blur();
          if (a === ui.chatInput) a.value = '';
          (mode === 'room' ? ui.first() : ui.startBtn)?.focus();
          return true;
        }
        // (← and → only come here when the text cursor can't go further.)
        return k.startsWith('Arrow') ? nav(k) : false;
      }
      switch (k) {
        case 'ArrowUp': case 'ArrowDown': case 'ArrowLeft': case 'ArrowRight': return nav(k);
        case 'Enter':
          if (a && root?.contains(a) && a.tagName === 'BUTTON') a.click();
          else focusDefault();
          return true;
        case '/':
          if (mode !== 'room') return false;
          ui.chatInput.focus();
          return true;
        case 'e': case 'E':
          if (mode !== 'room') return false;
          w.reactMenu();
          return true;
        case 'f': case 'F':
          if (!app.tv.current) return false;
          app.tv.enterWatch();
          return true;
        default:
          return false;
      }
    },
  };
}
