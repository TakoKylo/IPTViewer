// Read-only Twitch chat beside the full-screen video. Connects anonymously to
// Twitch's chat server (no sign-in needed) and shows names, colours and emotes.
import { h, $, icon } from './util.js';
import { prefs } from './prefs.js';

const SERVER = 'wss://irc-ws.chat.twitch.tv:443';
const MAX_LINES = 150;
const EMOTE = (id) => `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(id)}/default/dark/1.0`;

function parseTags(raw) {
  const tags = {};
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    const k = i < 0 ? part : part.slice(0, i);
    const v = i < 0 ? '' : part.slice(i + 1);
    tags[k] = v.replace(/\\s/g, ' ').replace(/\\:/g, ';').replace(/\\\\/g, '\\').replace(/\\r/g, '').replace(/\\n/g, '');
  }
  return tags;
}

/** Parses one IRC line: @tags :prefix COMMAND params :trailing */
function parseLine(line) {
  let rest = line;
  let tags = {};
  if (rest.startsWith('@')) {
    const sp = rest.indexOf(' ');
    tags = parseTags(rest.slice(1, sp));
    rest = rest.slice(sp + 1);
  }
  let prefix = '';
  if (rest.startsWith(':')) {
    const sp = rest.indexOf(' ');
    prefix = rest.slice(1, sp);
    rest = rest.slice(sp + 1);
  }
  let trailing = '';
  const ti = rest.indexOf(' :');
  if (ti >= 0) {
    trailing = rest.slice(ti + 2);
    rest = rest.slice(0, ti);
  } else if (rest.startsWith(':')) {
    trailing = rest.slice(1);
    rest = '';
  }
  const [command, ...params] = rest.split(' ').filter(Boolean);
  return { tags, prefix, command, params, trailing };
}

/** Names in dark colours are hard to read on the dark panel: lighten them. */
function readable(color) {
  const m = /^#([0-9a-f]{6})$/i.exec(color || '');
  if (!m) return '#a970ff';
  const n = parseInt(m[1], 16);
  let r = n >> 16;
  let g = (n >> 8) & 255;
  let b = n & 255;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (lum < 0.45) {
    const k = 0.45 / Math.max(lum, 0.05);
    const f = (c) => Math.min(255, Math.round(c * k + 60));
    [r, g, b] = [f(r), f(g), f(b)];
  }
  return `rgb(${r}, ${g}, ${b})`;
}

/** Message text with Twitch emotes as images (positions count characters, not UTF-16 units). */
function renderText(text, emotes) {
  const chars = Array.from(text);
  const spans = [];
  for (const part of (emotes || '').split('/').filter(Boolean)) {
    const [id, ranges] = part.split(':');
    for (const r of (ranges || '').split(',')) {
      const [a, b] = r.split('-').map(Number);
      if (Number.isInteger(a) && Number.isInteger(b) && b >= a) spans.push([a, b, id]);
    }
  }
  spans.sort((x, y) => x[0] - y[0]);
  const out = [];
  let pos = 0;
  for (const [a, b, id] of spans) {
    if (a < pos) continue;
    if (a > pos) out.push(chars.slice(pos, a).join(''));
    const name = chars.slice(a, b + 1).join('');
    out.push(h('img', { class: 'emote', src: EMOTE(id), alt: name, title: name, referrerpolicy: 'no-referrer' }));
    pos = b + 1;
  }
  if (pos < chars.length) out.push(chars.slice(pos).join(''));
  return out;
}

export function createChat(app) {
  const body = document.body;
  const lines = h('div', { class: 'chat-lines' });
  const status = h('div', { class: 'chat-status' });
  const title = h('span', { class: 'ellipsis' });
  const panel = h('aside', { id: 'chat', class: 'hidden' },
    h('div', { class: 'chat-head' }, h('span', { class: 'chat-ic', html: icon('chat') }), title, h('span', { class: 'chat-key', text: 'T hides' })),
    lines, status);
  $('#layers').before(panel);

  let ws = null;
  let channel = null;
  let retry = 0;
  let retryTimer = null;
  let pinned = true; // keep scrolled to the newest message unless the user scrolls up

  lines.addEventListener('scroll', () => {
    pinned = lines.scrollTop + lines.clientHeight >= lines.scrollHeight - 30;
  });

  function setStatus(text) {
    status.textContent = text || '';
    status.style.display = text ? '' : 'none';
  }

  function add(node) {
    lines.append(node);
    while (lines.childElementCount > MAX_LINES) lines.firstElementChild.remove();
    if (pinned) lines.scrollTop = lines.scrollHeight;
  }

  function onMessage(m) {
    if (m.command === 'PING') {
      ws?.send(`PONG :${m.trailing || 'tmi.twitch.tv'}`);
    } else if (m.command === 'PRIVMSG') {
      let text = m.trailing;
      let action = false;
      if (text.startsWith('\u0001ACTION ') && text.endsWith('\u0001')) {
        text = text.slice(8, -1);
        action = true;
      }
      const name = m.tags['display-name'] || m.prefix.split('!')[0];
      const row = h('div', { class: `chat-msg${action ? ' action' : ''}`, 'data-id': m.tags.id || '', 'data-user': m.tags['user-id'] || '' },
        h('b', { style: { color: readable(m.tags.color) }, text: name }),
        action ? ' ' : ': ',
        h('span', {}, renderText(text, m.tags.emotes)));
      add(row);
    } else if (m.command === 'USERNOTICE') {
      const sys = m.tags['system-msg'];
      if (sys || m.trailing) add(h('div', { class: 'chat-msg notice' }, sys || '', m.trailing ? h('span', {}, ' ', renderText(m.trailing, m.tags.emotes)) : null));
    } else if (m.command === 'CLEARCHAT') {
      // A moderator removed someone's messages (or cleared the chat).
      const uid = m.tags['target-user-id'];
      if (uid) lines.querySelectorAll(`.chat-msg[data-user="${CSS.escape(uid)}"]`).forEach((n) => n.remove());
      else lines.replaceChildren();
    } else if (m.command === 'CLEARMSG') {
      const id = m.tags['target-msg-id'];
      if (id) lines.querySelector(`.chat-msg[data-id="${CSS.escape(id)}"]`)?.remove();
    } else if (m.command === 'RECONNECT') {
      ws?.close();
    } else if (m.command === 'JOIN' || m.command === 'ROOMSTATE' || m.command === '366') {
      setStatus('');
      retry = 0;
    }
  }

  function connect() {
    clearTimeout(retryTimer);
    if (!channel) return;
    const login = channel;
    setStatus('Connecting to chat…');
    const sock = new WebSocket(SERVER);
    ws = sock;
    sock.onopen = () => {
      sock.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      sock.send('PASS SCHMOOPIIE');
      sock.send(`NICK justinfan${Math.floor(10000 + Math.random() * 80000)}`);
      sock.send(`JOIN #${login}`);
    };
    sock.onmessage = (e) => {
      if (ws !== sock) return;
      for (const line of String(e.data).split('\r\n')) if (line) onMessage(parseLine(line));
    };
    sock.onclose = () => {
      if (ws !== sock || channel !== login) return;
      ws = null;
      retry = Math.min(retry + 1, 6);
      setStatus('Chat disconnected. Reconnecting…');
      retryTimer = setTimeout(connect, 1000 * 2 ** retry);
    };
    sock.onerror = () => {};
  }

  function disconnect() {
    clearTimeout(retryTimer);
    const s = ws;
    ws = null;
    try {
      s?.close();
    } catch {
      /* already closed */
    }
  }

  const chat = {
    get open() {
      return !panel.classList.contains('hidden');
    },

    /** Show chat for a Twitch channel (or hide it for anything else). */
    sync() {
      const it = app.tv.current;
      const want = app.tv.watching && it?.tw?.live && prefs.ui('chat', true) && !app.together?.panelShown;
      if (!want) return chat.hide();
      if (channel !== it.tw.login) {
        disconnect();
        channel = it.tw.login;
        lines.replaceChildren();
        pinned = true;
        add(h('div', { class: 'chat-msg notice', text: `Welcome to ${it.name}'s chat. Read-only: open the channel on twitch.tv to write.` }));
        connect();
      }
      title.textContent = `${it.name} chat`;
      panel.classList.remove('hidden');
      body.classList.add('with-chat');
    },

    hide() {
      disconnect();
      channel = null;
      panel.classList.add('hidden');
      body.classList.remove('with-chat');
    },
  };
  return chat;
}
