// Watch together: a room of IPTViewer users who watch one person's picture, chat, react
// and talk. There is no server of our own:
//  - apps find each other through free public MQTT relays, on a topic derived from the room
//    code, with every message encrypted with a key derived from the code (the relays only
//    ever see noise);
//  - then every pair of apps connects directly (WebRTC). The sharer's app sends what its
//    player shows (video.captureStream()), plus voice, chat and reactions, peer to peer.
// Anyone in the room can change the sharer's channel (↑ ↓ in full screen, or pick one).
// Networks with a strict (symmetric) NAT can't be reached directly: then a TURN relay set up in
// Settings → Watch together carries the (still encrypted) connection. One side having it is enough.
import { h, $, icon, matcher, isTextInput, isTV } from './util.js';
import { api } from './api.js';
import { prefs } from './prefs.js';
import * as epg from './epgcache.js';
import { openMenu } from './menu.js';

const RELAYS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
const ICE = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: 'stun:stun.cloudflare.com:3478' },
];
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0 / O / 1 / I
export const REACTIONS = ['😂', '❤️', '🔥', '👏', '😮', '😢', '👍', '🎉'];
const VIDEO_BITRATE = 4_500_000;
const MAX_LINES = 200;
const NAME_COLORS = ['#f472b6', '#60a5fa', '#34d399', '#fbbf24', '#a78bfa', '#f87171', '#22d3ee', '#fb923c'];
const CONNECT_TIMEOUT = 25e3;
const PROBE_STUN = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }, { urls: 'stun:stun.cloudflare.com:3478' }];

/** Gather candidates for a moment with these servers; resolves with the candidates found. */
async function gather(iceServers, { policy = 'all', ms = 6000 } = {}) {
  const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy: policy });
  const out = [];
  try {
    pc.createDataChannel('probe');
    pc.onicecandidate = ({ candidate }) => {
      if (candidate?.candidate) out.push(candidate);
    };
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === 'complete') {
          clearTimeout(t);
          resolve();
        }
      };
    });
  } finally {
    pc.close();
  }
  return out;
}

/**
 * Is this network strict? A symmetric NAT shows a different public port to every server it talks
 * to, so another app can't connect straight in. { udp: STUN answered, strict }
 */
async function probeNetwork() {
  const byBase = new Map();
  let srflx = 0;
  for (const c of await gather(PROBE_STUN)) {
    if (c.type !== 'srflx' || c.protocol !== 'udp') continue;
    srflx++;
    const k = String(c.relatedPort ?? '');
    if (!byBase.has(k)) byBase.set(k, new Set());
    byBase.get(k).add(`${c.address}:${c.port}`);
  }
  return { udp: srflx > 0, strict: [...byBase.values()].some((s) => s.size > 1), at: Date.now() };
}

/** Does this relay hand out an address? */
export async function relayWorks(iceServers) {
  if (!iceServers?.length) return false;
  return (await gather(iceServers, { policy: 'relay', ms: 9000 })).some((c) => c.type === 'relay');
}

// ---------------------------------------------------------------- codes and crypto

export function newCode() {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return fmtCode([...b].map((x) => CODE_CHARS[x % CODE_CHARS.length]).join(''));
}
export const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const fmtCode = (s) => cleanCode(s).replace(/(.{4})(?=.)/g, '$1-');
/** null when fine, else what is wrong with a typed code. */
export function codeProblem(s) {
  const c = cleanCode(s);
  if (!c) return 'Type the code a friend sent you.';
  if (/[01IO]/.test(c)) return 'Room codes have no 0, O, 1 or I. Check the code.';
  if (c.length !== 12) return 'A room code has 12 letters and numbers, like ABCD-EFGH-JKLM.';
  return null;
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const rid = (n = 8) => hex(crypto.getRandomValues(new Uint8Array(n)));
function b64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function roomSecrets(code) {
  const c = cleanCode(code);
  const topic = `iptviewer/wt1/${hex(await crypto.subtle.digest('SHA-256', enc.encode(`iptviewer-room|${c}`))).slice(0, 40)}`;
  const base = await crypto.subtle.importKey('raw', enc.encode(c), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode('iptviewer-room-key-v1'), iterations: 150000, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  return { topic, key };
}

async function seal(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj))));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return b64(out);
}

async function unseal(key, text) {
  try {
    const raw = unb64(text);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.subarray(0, 12) }, key, raw.subarray(12));
    return JSON.parse(dec.decode(pt));
  } catch {
    return null; // someone else's room, or noise
  }
}

// ---------------------------------------------------------------- a minimal MQTT 3.1.1 client over WebSocket

const mStr = (s) => {
  const b = enc.encode(s);
  return [b.length >> 8, b.length & 255, ...b];
};
function mLen(n) {
  const o = [];
  do {
    let d = n % 128;
    n = Math.floor(n / 128);
    if (n) d |= 128;
    o.push(d);
  } while (n);
  return o;
}
const mPacket = (type, body) => {
  const head = [type, ...mLen(body.length)];
  const out = new Uint8Array(head.length + body.length);
  out.set(head);
  out.set(body, head.length);
  return out;
};

class Relay {
  constructor(url, { onMessage, onState }) {
    this.url = url;
    this.onMessage = onMessage;
    this.onState = onState;
    this.topics = new Set();
    this.queue = [];
    this.ws = null;
    this.up = false;
    this.closed = false;
    this.tries = 0;
    this.buf = new Uint8Array(0);
    this.pid = 1;
    this.connect();
  }

  connect() {
    if (this.closed) return;
    let ws;
    try {
      ws = new WebSocket(this.url, 'mqtt');
    } catch {
      return this.retry();
    }
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => ws.send(mPacket(0x10, [...mStr('MQTT'), 4, 2, 0, 45, ...mStr(`iptv${rid(6)}`)]));
    ws.onmessage = (e) => this.read(new Uint8Array(e.data));
    ws.onclose = () => {
      if (this.ws !== ws) return;
      clearInterval(this.ping);
      if (this.up) {
        this.up = false;
        this.onState();
      }
      this.retry();
    };
    ws.onerror = () => {};
  }

  retry() {
    if (this.closed) return;
    const wait = Math.min(30e3, 1500 * 2 ** this.tries++);
    clearTimeout(this.again);
    this.again = setTimeout(() => this.connect(), wait);
  }

  read(chunk) {
    const b = new Uint8Array(this.buf.length + chunk.length);
    b.set(this.buf);
    b.set(chunk, this.buf.length);
    let p = 0;
    while (p + 2 <= b.length) {
      let len = 0;
      let mul = 1;
      let i = p + 1;
      let ok = false;
      for (; i < b.length && i < p + 5; i++) {
        len += (b[i] & 127) * mul;
        mul *= 128;
        if (!(b[i] & 128)) {
          ok = true;
          i++;
          break;
        }
      }
      if (!ok || i + len > b.length) break;
      this.packet(b[p], b.subarray(i, i + len));
      p = i + len;
    }
    this.buf = b.slice(p);
  }

  packet(head, body) {
    const type = head >> 4;
    if (type === 2) { // CONNACK
      if (body[1] !== 0) return this.ws.close();
      this.up = true;
      this.tries = 0;
      clearInterval(this.ping);
      this.ping = setInterval(() => this.send(new Uint8Array([0xc0, 0])), 30e3);
      for (const t of this.topics) this.sendSubscribe(t);
      const q = this.queue;
      this.queue = [];
      for (const [t, m] of q) this.publish(t, m);
      this.onState();
    } else if (type === 3) { // PUBLISH
      const tl = (body[0] << 8) | body[1];
      const topic = dec.decode(body.subarray(2, 2 + tl));
      const qos = (head >> 1) & 3;
      const payload = body.subarray(2 + tl + (qos ? 2 : 0));
      if (this.topics.has(topic)) this.onMessage(dec.decode(payload));
    }
  }

  send(bytes) {
    if (this.ws?.readyState === 1) this.ws.send(bytes);
  }

  sendSubscribe(topic) {
    this.pid = (this.pid % 65000) + 1;
    this.send(mPacket(0x82, [this.pid >> 8, this.pid & 255, ...mStr(topic), 0]));
  }

  subscribe(topic) {
    this.topics.add(topic);
    if (this.up) this.sendSubscribe(topic);
  }

  publish(topic, text) {
    if (!this.up) {
      if (this.queue.length < 50) this.queue.push([topic, text]);
      return;
    }
    this.send(mPacket(0x30, [...mStr(topic), ...enc.encode(text)]));
  }

  close() {
    this.closed = true;
    clearTimeout(this.again);
    clearInterval(this.ping);
    const ws = this.ws;
    this.ws = null;
    if (ws?.readyState === 1) ws.send(new Uint8Array([0xe0, 0]));
    try {
      ws?.close();
    } catch {
      /* gone */
    }
  }
}

// ---------------------------------------------------------------- the room

export function createTogether(app) {
  const body = document.body;
  const video = $('#video');
  const me = { id: rid(8), share: 0 };
  let room = null; // { code, topic, key, relays, peers, lines, seen, timers }
  let mic = null; // MediaStream from the microphone
  let cap = null; // video.captureStream() of what this app is playing
  const tvOut = new MediaStream(); // only names the shared picture's stream for the other apps
  let roomItem = null; // the item the player shows while watching someone's picture
  let emitQueued = false;
  let toldAbout = 0; // last sharer we pointed at with a toast (not following them)
  const pending = new Map(); // request id -> resolve
  const meters = new Map(); // member id -> { an, buf, speaking, quietSince }
  let actx = null;
  let meterTimer = null;
  let netInfo = null; // { udp, strict } from probeNetwork()
  let netCheck = null;
  const checkNetwork = (force = false) => {
    if (!netCheck || force) {
      netCheck = probeNetwork().then((r) => {
        netInfo = r;
        emit();
        return r;
      }, () => null);
    }
    return netCheck;
  };
  /** The relay's ICE servers from the app's server ([] when none is set up). */
  async function relayServers() {
    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('The relay did not answer in time.')), 9000));
    return (await Promise.race([api.relayIce(), timeout])).iceServers || [];
  }

  const name = () => (prefs.ui('wtName', '') || '').trim() || 'Me';
  const emit = () => {
    if (emitQueued) return;
    emitQueued = true;
    requestAnimationFrame(() => {
      emitQueued = false;
      app.emit('together');
      renderPanel();
    });
  };
  const colorOf = (id) => NAME_COLORS[parseInt(String(id).slice(0, 6), 16) % NAME_COLORS.length];
  const clip = (s, n) => String(s ?? '').slice(0, n);
  const absUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '');

  // ---------------------------------------------------------------- members

  const open = (p) => p.dc?.readyState === 'open';
  const ready = () => (room ? [...room.peers.values()].filter((p) => open(p) && p.state) : []);
  const memberName = (p) => clip(p.state?.name || p.name || 'Someone', 32);

  function members() {
    const list = [{ id: me.id, name: name(), self: true, mic: !!mic && micOn(), speaking: !!meters.get(me.id)?.speaking, sharing: sharerId() === me.id }];
    for (const p of room ? room.peers.values() : []) {
      const connecting = !open(p) || !p.state;
      list.push({ id: p.id, name: memberName(p), self: false, connecting, trouble: connecting && room.failed.has(p.id), mic: !!p.state?.mic, speaking: !!meters.get(p.id)?.speaking, sharing: sharerId() === p.id });
    }
    return list;
  }

  /** Whoever started sharing last shows their picture. */
  function sharerId() {
    if (!room) return null;
    let best = me.share ? { id: me.id, at: me.share } : null;
    for (const p of ready()) {
      const at = Number(p.state.share) || 0;
      if (at && (!best || at > best.at || (at === best.at && p.id > best.id))) best = { id: p.id, at };
    }
    return best?.id || null;
  }
  const amSharer = () => !!room && sharerId() === me.id;
  const maxShare = () => Math.max(me.share, ...ready().map((p) => Number(p.state.share) || 0));

  // ---------------------------------------------------------------- relay messages (finding each other)

  async function post(msg) {
    if (!room) return;
    const r = room;
    const text = await seal(r.key, { ...msg, from: me.id, name: name(), mid: rid(6) });
    if (room !== r) return;
    for (const relay of r.relays) relay.publish(r.topic, text);
  }

  async function onRelay(text) {
    const r = room;
    if (!r) return;
    const m = await unseal(r.key, text);
    if (room !== r || !m || m.from === me.id || typeof m.from !== 'string') return;
    if (r.seen.has(m.mid)) return; // the same message through the other relay
    r.seen.add(m.mid);
    if (r.seen.size > 600) r.seen.delete(r.seen.values().next().value);
    if (m.to && m.to !== me.id) return;
    let p = r.peers.get(m.from);
    if (m.t === 'hi') {
      if (p && stale(p)) {
        drop(p, { quiet: true });
        p = null;
      }
      if (p) return;
      if (me.id < m.from) newPeer(m.from, m.name); // the "impolite" side starts the connection
      else post({ t: 'hi', to: m.from });
    } else if (m.t === 'sdp' || m.t === 'ice') {
      if (!p && m.t === 'sdp' && m.d?.type === 'offer') p = newPeer(m.from, m.name);
      if (p) onSignal(p, m);
      else if (m.t === 'ice' && m.c) {
        // A candidate can overtake its offer (two relays): keep it for when the offer comes.
        const early = r.early.get(m.from) || [];
        if (early.length < 40) early.push(m.c);
        r.early.set(m.from, early);
      }
    } else if (m.t === 'bye') {
      if (r.failed.delete(m.from)) emit(); // gone for good: no more "can't connect"
      if (p) drop(p);
    }
  }

  const stale = (p) => ['failed', 'closed'].includes(p.pc.connectionState)
    || (!open(p) && Date.now() - p.created > CONNECT_TIMEOUT);

  // ---------------------------------------------------------------- peer connections

  function newPeer(id, peerName) {
    const pc = new RTCPeerConnection({ iceServers: room.ice });
    const p = {
      remoteTypes: new Set(),
      id, name: clip(peerName, 32), polite: me.id > id, pc, dc: null, makingOffer: false, ignoreOffer: false,
      pendingIce: room.early.get(id) || [], streams: new Map(), state: null, tv: null, tvIdle: null, micSender: null, audioEl: null, voiceTrack: null, created: Date.now(),
    };
    room.peers.set(id, p);
    room.early.delete(id);
    pc.onnegotiationneeded = async () => {
      try {
        p.makingOffer = true;
        await pc.setLocalDescription();
        signal(p, { t: 'sdp', d: pc.localDescription.toJSON() });
      } catch {
        /* closed meanwhile */
      } finally {
        p.makingOffer = false;
      }
    };
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) signal(p, { t: 'ice', c: candidate.toJSON() });
    };
    for (const c of p.pendingIce) noteType(p, c);
    pc.ontrack = (e) => {
      const s = e.streams[0];
      if (!s) return;
      p.streams.set(s.id, s);
      s.addEventListener('addtrack', () => useStreams(p));
      useStreams(p);
    };
    pc.ondatachannel = (e) => setupChannel(p, e.channel);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') drop(p, { why: 'lost' });
      else if (pc.connectionState === 'connected') applyBitrate(p);
      emit();
    };
    if (!p.polite) setupChannel(p, pc.createDataChannel('room', { ordered: true }));
    setTimeout(() => {
      if (room?.peers.get(id) !== p || open(p)) return;
      cannotConnect(p);
      drop(p, { quiet: !p.state, why: 'timeout' });
    }, CONNECT_TIMEOUT);
    emit();
    return p;
  }

  /** Which kinds of route the other app offered (host / srflx / relay), for a useful error. */
  function noteType(p, c) {
    const t = / typ (\w+)/.exec(c?.candidate || '')?.[1];
    if (t) p.remoteTypes.add(t);
  }

  /** A friend never connected: say why, once per friend and room, instead of "connecting…" forever. */
  function cannotConnect(p) {
    if (!room || p.state) return; // was connected: "lost the connection" covers it
    const n = (room.failed.get(p.id) || 0) + 1;
    room.failed.set(p.id, n);
    if (n !== 1) return;
    const who = memberName(p);
    const theirRelay = p.remoteTypes.has('relay');
    let text;
    if (room.relay || theirRelay) text = `Can't connect to ${who}, even through ${room.relay ? 'your' : 'their'} relay. Check it in Settings → Watch together.`;
    else if (netInfo && (netInfo.strict || !netInfo.udp)) text = `Can't connect to ${who}: your network blocks direct connections. Set up a free relay in Settings → Watch together (only one of you needs one).`;
    else text = `Can't connect to ${who} directly: their network probably blocks it. One of you can set up a free relay in Settings → Watch together.`;
    note(text);
    emit();
  }

  function signal(p, msg) {
    if (open(p)) p.dc.send(JSON.stringify(msg));
    else post({ ...msg, to: p.id });
  }

  async function onSignal(p, m) {
    const pc = p.pc;
    try {
      if (m.t === 'sdp' && m.d && typeof m.d.sdp === 'string') {
        const offer = m.d.type === 'offer';
        const collision = offer && (p.makingOffer || pc.signalingState !== 'stable');
        p.ignoreOffer = !p.polite && collision;
        if (p.ignoreOffer) return;
        await pc.setRemoteDescription(m.d);
        for (const c of p.pendingIce.splice(0)) await pc.addIceCandidate(c).catch(() => {});
        if (offer) {
          await pc.setLocalDescription();
          signal(p, { t: 'sdp', d: pc.localDescription.toJSON() });
        } else applyBitrate(p);
      } else if (m.t === 'ice' && m.c) {
        noteType(p, m.c);
        if (!pc.remoteDescription) p.pendingIce.push(m.c);
        else await pc.addIceCandidate(m.c).catch(() => {});
      }
    } catch {
      /* a stale description from a crossed message: the next one sorts it out */
    }
  }

  function setupChannel(p, dc) {
    p.dc = dc;
    dc.onopen = () => {
      room?.failed.delete(p.id); // got through in the end
      sendState(p);
      if (me.share) addTv(p);
      if (mic) addMic(p);
      emit();
    };
    dc.onmessage = (e) => {
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m && typeof m.t === 'string') onData(p, m);
    };
    dc.onclose = () => {
      if (room?.peers.get(p.id) === p) drop(p);
    };
  }

  function drop(p, { quiet = false, why = 'left' } = {}) {
    if (!room || room.peers.get(p.id) !== p) return;
    room.peers.delete(p.id);
    const was = !!p.state;
    const wasSharer = was && Number(p.state.share) > 0;
    try {
      p.dc?.close();
      p.pc.close();
    } catch {
      /* gone */
    }
    if (p.audioEl) {
      p.audioEl.srcObject = null;
      p.audioEl = null;
    }
    stopMeter(p.id);
    if (was && !quiet) note(why === 'lost' ? `Lost the connection to ${memberName(p)}` : `${memberName(p)} left`);
    if (wasSharer) follow();
    emit();
  }

  // ---------------------------------------------------------------- what we tell each other (data channel)

  function myState() {
    return {
      t: 'state',
      name: name(),
      mic: !!mic && micOn(),
      voice: mic ? mic.id : null,
      share: me.share,
      tv: me.share ? tvOut.id : null,
      now: amSharer() ? nowInfo() : null,
    };
  }
  const sendState = (p) => open(p) && p.dc.send(JSON.stringify(myState()));
  let stateTimer = null;
  function pushState() {
    clearTimeout(stateTimer);
    stateTimer = setTimeout(() => {
      if (!room) return;
      for (const p of room.peers.values()) sendState(p);
    }, 150);
  }
  function broadcast(msg) {
    if (!room) return;
    const text = JSON.stringify(msg);
    for (const p of room.peers.values()) if (open(p)) p.dc.send(text);
  }

  /** What the sharer is playing, for everyone's banner and the Watch together page. */
  function nowInfo() {
    const it = app.tv.current;
    if (!it || it.room) return null;
    const p = it.tw ? null : epg.nowNext(epg.get(it.id)).now;
    return {
      id: it.id,
      name: clip(it.name, 120),
      num: it.num ?? null,
      logo: absUrl(it.logo),
      title: clip(it.tw ? it.tw.title : p?.[2] || '', 200),
      game: clip(it.tw?.game || '', 80),
      kind: it.tw ? 'twitch' : 'tv',
      paused: app.player.paused,
      catchup: app.tv.mode === 'catchup' ? clip(app.tv.prog?.[2] || '', 200) : '',
    };
  }

  function onData(p, m) {
    const who = memberName(p);
    switch (m.t) {
      case 'sdp': case 'ice':
        onSignal(p, m);
        break;
      case 'state': {
        const first = !p.state;
        const before = sharerId();
        p.state = {
          name: clip(m.name, 32), mic: !!m.mic, voice: typeof m.voice === 'string' ? m.voice : null,
          share: Number(m.share) || 0, tv: typeof m.tv === 'string' ? m.tv : null, now: m.now && typeof m.now === 'object' ? m.now : null,
        };
        if (first) note(`${memberName(p)} joined`);
        // Someone started sharing after us: they take over.
        if (me.share && p.state.share > me.share) {
          stopSharing({ quiet: true });
          note(`${memberName(p)} is sharing their picture now`);
        } else if (p.state.share && before !== sharerId() && sharerId() === p.id && !first) {
          note(`${memberName(p)} is sharing their picture`);
        } else if (before === p.id && !p.state.share) {
          note(`${memberName(p)} stopped sharing`);
        }
        useStreams(p);
        emit();
        break;
      }
      case 'chat':
        if (typeof m.text === 'string' && m.text.trim()) line({ from: p.id, name: who, text: clip(m.text.trim(), 500) });
        break;
      case 'react':
        if (REACTIONS.includes(m.e)) showReaction(m.e, who);
        break;
      case 'note':
        if (typeof m.text === 'string') note(clip(m.text, 200));
        break;
      case 'zap':
        if (amSharer()) remoteZap(p, m.dir > 0 ? 1 : -1);
        break;
      case 'tune':
        if (amSharer() && typeof m.id === 'string') remoteTune(p, m.id);
        break;
      case 'find':
        if (typeof m.req === 'string' && open(p)) p.dc.send(JSON.stringify({ t: 'found', req: m.req, ...(amSharer() ? findChannels(clip(m.q, 80)) : { error: 'not-sharing' }) }));
        break;
      case 'found': {
        const done = pending.get(m.req);
        if (done) {
          pending.delete(m.req);
          done(m);
        }
        break;
      }
      case 'bye':
        drop(p);
        break;
      default:
    }
  }

  function ask(p, msg, ms = 8000) {
    return new Promise((resolve, reject) => {
      const req = rid(6);
      const timer = setTimeout(() => {
        pending.delete(req);
        reject(new Error(`${memberName(p)}'s app didn't answer.`));
      }, ms);
      pending.set(req, (m) => {
        clearTimeout(timer);
        resolve(m);
      });
      p.dc.send(JSON.stringify({ ...msg, req }));
    });
  }

  // ---------------------------------------------------------------- sharing my picture

  function captured() {
    const it = app.tv.current;
    if (!it || it.room) return [null, null];
    if (!cap || cap.getTracks().every((t) => t.readyState === 'ended')) {
      try {
        cap = video.captureStream();
        cap.addEventListener('addtrack', refreshTracks);
        cap.addEventListener('removetrack', refreshTracks);
      } catch {
        cap = null;
      }
    }
    if (!cap) return [null, null];
    // Each new source (another channel) adds new tracks; the old ones stay "live" but never get
    // another frame. Send the newest and let the old ones go.
    const vs = cap.getVideoTracks().filter((t) => t.readyState === 'live');
    const as = cap.getAudioTracks().filter((t) => t.readyState === 'live');
    for (const t of [...vs.slice(0, -1), ...as.slice(0, -1)]) {
      cap.removeTrack(t);
      t.stop();
    }
    const v = vs.at(-1) || null;
    const a = as.at(-1) || null;
    if (v) v.contentHint = 'motion';
    return [v, a];
  }

  let tracksTimer = null;
  function refreshTracks() {
    clearTimeout(tracksTimer);
    tracksTimer = setTimeout(() => {
      if (!room || !me.share) return;
      const [v, a] = captured();
      for (const p of room.peers.values()) {
        if (!p.tv) continue;
        p.tv[0].sender.replaceTrack(v).catch(() => {});
        p.tv[1].sender.replaceTrack(a).catch(() => {});
      }
    }, 120);
  }
  for (const ev of ['playing', 'loadeddata', 'emptied', 'resize']) video.addEventListener(ev, refreshTracks);

  // Every kind of media gets its own send-only slot (transceiver): addTrack would reuse the slot
  // the other app sends its picture on, and that slot only goes one way, so the media would be lost.
  function addTv(p) {
    if (p.tv || !open(p)) return;
    const [v, a] = captured();
    if (p.tvIdle) { // shared before: switch the old slots back on
      p.tv = p.tvIdle;
      p.tvIdle = null;
      p.tv.forEach((t, i) => {
        t.direction = 'sendonly';
        t.sender.replaceTrack(i ? a : v).catch(() => {});
      });
      return;
    }
    p.tv = [['video', v], ['audio', a]].map(([kind, track]) => {
      const t = p.pc.addTransceiver(kind, { direction: 'sendonly', streams: [tvOut] });
      t.sender.replaceTrack(track).catch(() => {});
      return t;
    });
  }

  function removeTv(p) {
    if (!p.tv) return;
    for (const t of p.tv) {
      try {
        t.direction = 'inactive';
        t.sender.replaceTrack(null).catch(() => {});
      } catch {
        /* closed */
      }
    }
    p.tvIdle = p.tv;
    p.tv = null;
  }

  async function applyBitrate(p) {
    const t = p.tv?.[0];
    if (!t) return;
    try {
      const params = t.sender.getParameters();
      if (!params.encodings?.length) return;
      params.encodings[0].maxBitrate = VIDEO_BITRATE;
      params.degradationPreference = 'balanced';
      await t.sender.setParameters(params);
    } catch {
      /* not negotiated yet */
    }
  }

  function startSharing() {
    if (!room) return;
    if (app.tv.current?.room) {
      app.toast(`You're watching ${app.tv.current.room.by}'s picture. Play one of your own channels first, then share it.`, { ms: 4500 });
      return;
    }
    me.share = Math.max(Date.now(), maxShare() + 1);
    for (const p of room.peers.values()) addTv(p);
    pushState();
    note(app.tv.current ? `You're sharing ${app.tv.current.name}` : 'You\'re sharing your picture. Play a channel and everyone sees it.');
    emit();
  }

  function stopSharing({ quiet = false } = {}) {
    if (!me.share) return;
    me.share = 0;
    if (room) for (const p of room.peers.values()) removeTv(p);
    pushState();
    if (!quiet) note('You stopped sharing');
    emit();
  }

  // ---------------------------------------------------------------- watching someone's picture

  function sharerPeer() {
    const id = sharerId();
    return id && id !== me.id ? room.peers.get(id) : null;
  }
  const tvStream = (p) => (p?.state?.tv && p.streams.get(p.state.tv)) || null;

  function useStreams(p) {
    // Voice (by its track: the stream object around it can change while the connection settles)
    const vt = (p.state?.voice && p.streams.get(p.state.voice)?.getAudioTracks()[0]) || null;
    if (vt && p.voiceTrack !== vt) {
      p.voiceTrack = vt;
      p.audioEl ??= new Audio();
      p.audioEl.autoplay = true;
      p.audioEl.srcObject = new MediaStream([vt]);
      p.audioEl.play().catch(() => {});
      watchLevel(p.id, p.audioEl.srcObject);
    }
    if (p === sharerPeer()) follow();
    else if (app.tv.current?.room?.peer === p.id) follow(); // they stopped sharing
  }

  function itemFor(p, stream) {
    const n = p.state?.now;
    return {
      id: '__room',
      name: n?.name || `${memberName(p)}'s picture`,
      num: n?.num ?? null,
      logo: absUrl(n?.logo),
      room: { peer: p.id, by: memberName(p), stream, vid: stream.getVideoTracks()[0]?.id || null, now: n },
    };
  }

  /** In Web and YouTube the player is off: nothing may start there by itself. */
  const inBrowser = () => ['web', 'youtube'].includes(app.viewId);

  /** Show the room's picture when it starts or changes (unless you're busy watching something else). */
  function follow({ force = false } = {}) {
    if (!room) return;
    const p = sharerPeer();
    const stream = tvStream(p);
    const cur = app.tv.current;
    if (!p || !stream) {
      if (cur?.room) {
        app.tv.stop();
        roomItem = null;
      }
      return;
    }
    const vid = stream.getVideoTracks()[0]?.id || null;
    if (cur?.room && cur.room.peer === p.id && cur.room.stream === stream && cur.room.vid === vid) {
      // Same picture: just the channel name / programme changed.
      const next = itemFor(p, stream);
      Object.assign(cur, { name: next.name, num: next.num, logo: next.logo });
      cur.room.now = next.room.now;
      cur.room.by = next.room.by;
      app.tv.refreshBanner?.();
      return;
    }
    const busy = (cur && !cur.room && app.viewId !== 'together') || inBrowser();
    if (busy && !force) {
      if (toldAbout !== p.id) {
        toldAbout = p.id;
        app.toast(`${memberName(p)} is sharing their picture. Open Watch together to watch it.`, { ms: 4500 });
      }
      return;
    }
    if (me.share) stopSharing({ quiet: true });
    roomItem = itemFor(p, stream);
    app.tv.play(roomItem);
  }

  // ---------------------------------------------------------------- remote control (anyone can change the channel)

  /** Tells a friend who wants another channel that there is no picture to change. */
  function away(p) {
    if (!inBrowser()) return false;
    p.dc.send(JSON.stringify({ t: 'note', text: `${name()} is in the ${app.viewId === 'web' ? 'Web' : 'YouTube'} section right now` }));
    return true;
  }

  function remoteZap(p, dir) {
    if (away(p)) return;
    app.tv.zap(dir);
    const it = app.tv.current;
    if (it) changed(memberName(p), it);
  }

  function remoteTune(p, id) {
    const it = app.itemById(id);
    if (!it) return p.dc.send(JSON.stringify({ t: 'note', text: 'That channel isn\'t available any more' }));
    if (it.tw && !it.tw.live) return p.dc.send(JSON.stringify({ t: 'note', text: `${it.name} is offline right now` }));
    if (away(p)) return;
    app.tv.play(it, app.tv.list.length ? app.tv.list : it.tw ? app.twitch.list() : app.liveList('__all'));
    changed(memberName(p), it);
  }

  function changed(who, it) {
    const text = `${who} changed the channel to ${it.name}`;
    note(text);
    broadcast({ t: 'note', text });
  }

  function packItem(it) {
    const now = it.tw ? (it.tw.live ? it.tw.title : 'Offline') : epg.nowNext(epg.get(it.id)).now?.[2] || '';
    return { id: it.id, name: clip(it.name, 120), num: it.num ?? null, logo: absUrl(it.logo), now: clip(now, 120), off: !!it.tw && !it.tw.live };
  }

  /** The sharer answers "what can we watch?" with favorites and recent channels, or search results. */
  function findChannels(q) {
    const src = app.source?.id;
    const ids = (list) => list.map((id) => app.itemById(id)).filter(Boolean);
    if (!q) {
      const sections = [];
      if (src) {
        const fav = ids(prefs.favs(src)).slice(0, 40);
        const recent = ids(prefs.recent(src)).filter((it) => !fav.includes(it)).slice(0, 20);
        if (fav.length) sections.push(['Favorites', fav.map(packItem)]);
        if (recent.length) sections.push(['Recently watched', recent.map(packItem)]);
      }
      const tw = (app.twitch?.list() || []).filter((it) => it.tw.live && !it.tw.top).slice(0, 20);
      if (tw.length) sections.push(['Livestreams', tw.map(packItem)]);
      return { sections };
    }
    const match = matcher(q);
    const found = [...app.liveList('__all'), ...(app.twitch?.list() || [])].filter((it) => match(it.name)).slice(0, 60);
    return { sections: found.length ? [['Results', found.map(packItem)]] : [] };
  }

  // ---------------------------------------------------------------- voice

  const micOn = () => !!mic?.getAudioTracks()[0]?.enabled;

  async function toggleMic() {
    if (!room) return;
    if (!mic) {
      try {
        mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      } catch (err) {
        app.toast(err?.name === 'NotAllowedError'
          ? `IPTViewer can't use your microphone. Allow it in ${isTV ? 'the TV\'s settings → Apps → IPTViewer → Permissions' : 'Windows Settings → Privacy & security → Microphone'}.`
          : 'No microphone found.', { error: true, ms: 5000 });
        return;
      }
      if (!room) {
        mic.getTracks().forEach((t) => t.stop());
        mic = null;
        return;
      }
      for (const p of room.peers.values()) addMic(p);
      watchLevel(me.id, mic);
    } else {
      const t = mic.getAudioTracks()[0];
      t.enabled = !t.enabled;
    }
    pushState();
    emit();
  }

  function addMic(p) {
    if (!mic || p.micSender || !open(p)) return;
    p.micSender = p.pc.addTransceiver(mic.getAudioTracks()[0], { direction: 'sendonly', streams: [mic] }).sender;
  }

  function watchLevel(id, stream) {
    stopMeter(id);
    try {
      actx ??= new AudioContext();
      actx.resume().catch(() => {});
      const src = actx.createMediaStreamSource(stream);
      const an = actx.createAnalyser();
      an.fftSize = 512;
      src.connect(an);
      meters.set(id, { src, an, buf: new Float32Array(512), speaking: false, quietSince: 0 });
    } catch {
      return;
    }
    meterTimer ??= setInterval(() => {
      let change = false;
      for (const [mid, m] of meters) {
        m.an.getFloatTimeDomainData(m.buf);
        let sum = 0;
        for (const x of m.buf) sum += x * x;
        const loud = Math.sqrt(sum / m.buf.length) > 0.02 && (mid !== me.id || micOn());
        const now = Date.now();
        if (loud) m.quietSince = 0;
        else if (!m.quietSince) m.quietSince = now;
        const speaking = loud || (m.quietSince && now - m.quietSince < 450);
        if (speaking !== m.speaking) {
          m.speaking = speaking;
          change = true;
        }
      }
      if (change) emit();
    }, 150);
  }

  function stopMeter(id) {
    const m = meters.get(id);
    if (!m) return;
    try {
      m.src.disconnect();
    } catch {
      /* gone */
    }
    meters.delete(id);
    if (!meters.size) {
      clearInterval(meterTimer);
      meterTimer = null;
    }
  }

  // ---------------------------------------------------------------- chat and reactions

  function line(entry) {
    if (!room) return;
    room.lines.push({ at: Date.now(), ...entry });
    if (room.lines.length > MAX_LINES) room.lines.shift();
    if (entry.from && entry.from !== me.id && !panelShown() && app.viewId !== 'together') {
      app.toast(`${entry.name}: ${entry.text}`, { ms: 4000 });
    }
    emit();
  }
  const note = (text) => line({ note: true, text });

  function showReaction(e, who) {
    const stage = $('#stage');
    if (stage.classList.contains('hidden') || !app.tv.current) {
      app.toast(`${who} ${e}`, { ms: 2500 });
      return;
    }
    const el = h('div', { class: 'wt-react', style: { left: `${62 + Math.random() * 26}%`, animationDuration: `${2.6 + Math.random() * 0.8}s` } },
      h('span', { text: e }), who ? h('small', { text: who }) : null);
    stage.append(el);
    setTimeout(() => el.remove(), 3600);
  }

  // ---------------------------------------------------------------- full-screen room panel

  const pTitle = h('span', { class: 'ellipsis', text: 'Watch together' });
  const pKey = h('span', { class: 'chat-key', text: 'T hides' });
  const pClose = h('button', { class: 'st-x', title: 'Hide (T)', 'aria-label': 'Hide the room panel', tabindex: '-1', html: icon('close') });
  const pPeople = h('div', { class: 'wt-strip' });
  const pLines = h('div', { class: 'chat-lines wt-lines' });
  const pInput = h('input', { type: 'text', class: 'wt-say-input', placeholder: isTV ? 'Say something' : 'Say something (press /)', maxlength: '500', spellcheck: 'false' });
  const pSend = h('button', { class: 'wt-send', title: 'Send', 'aria-label': 'Send', tabindex: '-1', html: icon('send') });
  const pReacts = h('div', { class: 'wt-reacts' }, REACTIONS.map((e) => h('button', { class: 'wt-react-btn', tabindex: '-1', title: `React ${e}`, text: e, onclick: (ev) => {
    ev.stopPropagation();
    together.react(e);
  } })));
  const panel = h('aside', { id: 'room', class: 'hidden' },
    h('div', { class: 'chat-head' }, h('span', { class: 'chat-ic wt-ic', html: icon('users') }), pTitle, pKey, pClose),
    pPeople, pLines, pReacts, h('div', { class: 'wt-say' }, pInput, pSend));
  $('#layers').before(panel);
  panel.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
  panel.addEventListener('mousedown', (e) => e.target.closest('button') && e.preventDefault());
  pClose.addEventListener('click', (e) => {
    e.stopPropagation();
    together.togglePanel(false);
  });
  const sendTyped = () => {
    together.say(pInput.value);
    pInput.value = '';
  };
  pSend.addEventListener('click', (e) => {
    e.stopPropagation();
    sendTyped();
  });
  pInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      sendTyped();
    } else if (['Escape', 'GoBack', 'BrowserBack'].includes(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      pInput.value = '';
      pInput.blur();
    }
  });

  const panelShown = () => !panel.classList.contains('hidden');
  let pinned = true;
  pLines.addEventListener('scroll', () => {
    pinned = pLines.scrollTop + pLines.clientHeight >= pLines.scrollHeight - 30;
  });

  function renderPanel() {
    const want = !!room && app.tv.watching && prefs.ui('roomPanel', true);
    const was = panelShown();
    panel.classList.toggle('hidden', !want);
    body.classList.toggle('with-room', want);
    if (want !== was) {
      app.chat?.sync();
      app.stats?.sync();
      app.layoutStage();
    }
    app.tv?.syncBar?.();
    if (!want) return;
    const ms = members();
    pTitle.textContent = `Watch together · ${ms.length} ${ms.length === 1 ? 'person' : 'people'}`;
    pPeople.replaceChildren(...ms.map(personChip));
    renderLines(pLines);
    if (pinned) pLines.scrollTop = pLines.scrollHeight;
  }

  function personChip(m) {
    return h('span', { class: `wt-chip${m.speaking ? ' speaking' : ''}${m.connecting ? ' connecting' : ''}`, title: m.connecting ? `${m.name}: connecting…` : m.name },
      h('i', { class: 'wt-avatar', style: { background: colorOf(m.id) }, text: (m.name.trim()[0] || '?').toUpperCase() }),
      h('span', { class: 'ellipsis', text: m.self ? `${m.name} (you)` : m.name }),
      m.sharing ? h('span', { class: 'wt-flag', title: 'Sharing their picture', html: icon('cast') }) : null,
      m.mic ? h('span', { class: 'wt-flag', title: 'Microphone on', html: icon('mic') }) : null);
  }

  /** Chat lines into a list element (the full-screen panel and the Watch together page share this). */
  function renderLines(el) {
    const lines = room?.lines || [];
    const have = el._count || 0;
    if (el._room !== room?.code || have > lines.length) {
      el.replaceChildren();
      el._count = 0;
      el._room = room?.code;
    }
    for (const l of lines.slice(el._count || 0)) {
      el.append(l.note
        ? h('div', { class: 'chat-msg notice wt-note', text: l.text })
        : h('div', { class: 'chat-msg' }, h('b', { style: { color: colorOf(l.from) }, text: l.from === me.id ? `${l.name} (you)` : l.name }), h('span', { text: `: ${l.text}` })));
    }
    el._count = lines.length;
  }

  // ---------------------------------------------------------------- the channel picker (for someone else's picture)

  function picker() {
    const p = sharerPeer();
    if (!room) return;
    if (!p) {
      if (amSharer()) {
        app.tv.exitWatch();
        app.showView('live');
        app.toast('Pick a channel: everyone in the room sees it.');
      } else app.toast('Nobody is sharing their picture yet.');
      return;
    }
    const who = memberName(p);
    const input = h('input', { type: 'text', placeholder: `Search ${who}'s channels`, spellcheck: 'false' });
    const list = h('div', { class: 'menu-list' });
    const status = h('div', { class: 'menu-empty', text: 'Loading…' });
    const box = h('div', { class: 'menu side wt-picker' },
      h('div', { class: 'menu-title', text: 'Change channel' }),
      h('div', { class: 'menu-sub', text: `Plays on ${who}'s app, and everyone in the room sees it` }),
      h('label', { class: 'search-box', html: icon('search') }, input),
      list);
    const el = h('div', { class: 'layer menu-wrap side' }, box);
    el.addEventListener('click', (e) => {
      if (e.target === el) close();
    });
    let rows = []; // [{ item } | { header }]
    let cursor = -1; // -1: the search box
    let first = isTV; // a TV highlights the first channel once the list is there: in the search box its keyboard would open over it
    let seq = 0;

    const selectable = (i) => rows[i] && !rows[i].header && !rows[i].item.off;
    const paint = () => {
      if (first) return;
      [...list.children].forEach((n, i) => n.classList.toggle('focus', i === cursor));
      if (cursor < 0) input.focus();
      else {
        input.blur();
        list.children[cursor]?.scrollIntoView({ block: 'nearest' });
      }
    };
    const render = () => {
      list.replaceChildren(...rows.map((r, i) => {
        if (r.header) return h('div', { class: 'menu-header', text: r.header });
        const it = r.item;
        const row = h('div', { class: `menu-item${it.off ? ' disabled' : ''}` },
          h('span', { class: 'mi-main' }, h('span', { class: 'mi-label', text: `${it.num != null ? `${it.num}  ` : ''}${it.name}` }), it.now ? h('span', { class: 'mi-sub', text: it.now }) : null));
        row.addEventListener('click', () => {
          cursor = i;
          choose();
        });
        return row;
      }));
      if (!rows.length) list.append(status);
      paint();
    };
    const load = async (q) => {
      const my = ++seq;
      status.textContent = 'Loading…';
      if (!rows.length) render();
      let res;
      try {
        res = await ask(p, { t: 'find', q });
      } catch (err) {
        if (my !== seq) return;
        rows = [];
        status.textContent = err.message;
        first = false;
        return render();
      }
      if (my !== seq) return;
      rows = [];
      for (const [header, items] of res.sections || []) {
        rows.push({ header: clip(header, 40) });
        for (const it of items || []) if (it && typeof it.id === 'string') rows.push({ item: it });
      }
      status.textContent = q ? 'No channels match.' : `Type to search ${who}'s channels.`;
      if (cursor >= rows.length) cursor = -1;
      if (first) cursor = rows.findIndex((_, i) => selectable(i));
      first = false;
      render();
    };
    let typeTimer = null;
    input.addEventListener('input', () => {
      clearTimeout(typeTimer);
      typeTimer = setTimeout(() => load(input.value.trim()), 250);
    });
    function choose() {
      const r = rows[cursor];
      if (!r || r.header || r.item.off) return;
      if (open(p)) p.dc.send(JSON.stringify({ t: 'tune', id: r.item.id }));
      close();
      app.toast(`Asked ${who}'s app to put on ${r.item.name}`);
    }
    function move(dir) {
      let i = cursor;
      for (;;) {
        i += dir;
        if (i < 0) {
          cursor = -1;
          return paint();
        }
        if (i >= rows.length) return;
        if (selectable(i)) {
          cursor = i;
          return paint();
        }
      }
    }
    const layer = {
      el,
      onKey(e) {
        switch (e.key) {
          case 'ArrowDown': move(1); return true;
          case 'ArrowUp': move(-1); return true;
          case 'PageDown': case 'ChannelDown': for (let i = 0; i < 8; i++) move(1); return true;
          case 'PageUp': case 'ChannelUp': for (let i = 0; i < 8; i++) move(-1); return true;
          case 'Enter': if (cursor >= 0) choose(); else move(1); return true;
          case 'Escape': case 'GoBack': case 'ArrowLeft': close(); return true;
          case 'Backspace': if (cursor < 0) return false; close(); return true;
          default: return cursor < 0 ? false : !isTextInput(document.activeElement);
        }
      },
    };
    function close() {
      app.popLayer(layer);
    }
    app.pushLayer(layer);
    load('');
    requestAnimationFrame(paint);
  }

  // ---------------------------------------------------------------- joining and leaving

  async function enter(code) {
    if (room) together.leave({ quiet: true });
    checkNetwork();
    const [{ topic, key }, relay] = await Promise.all([
      roomSecrets(code),
      relayServers().then((servers) => ({ servers }), (err) => ({ servers: [], error: err.message })),
    ]);
    me.id = rid(8); // a new id per visit, so the others never mix it up with the last one
    room = {
      code: fmtCode(code), topic, key, peers: new Map(), early: new Map(), lines: [], seen: new Set(), relays: [], joinedAt: Date.now(), timers: [],
      ice: [...ICE, ...relay.servers], relay: relay.servers.length > 0, relayError: relay.error || null, failed: new Map(),
    };
    if (relay.error) note(`Your relay couldn't be used: ${relay.error} Only direct connections for now.`);
    const r = room;
    const onState = () => emit();
    r.relays = RELAYS.map((url) => new Relay(url, { onMessage: onRelay, onState }));
    for (const relay of r.relays) relay.subscribe(topic);
    // Say hello a few times early on (a relay may drop one), then now and then so
    // dropped connections find each other again.
    const hi = () => room === r && post({ t: 'hi' });
    hi();
    for (const ms of [1500, 4000, 9000]) r.timers.push(setTimeout(hi, ms));
    r.timers.push(setInterval(hi, 15e3));
    emit();
  }

  // Keep the others up to date about what I'm sharing.
  app.on('channel', () => {
    if (!room) return;
    if (me.share) {
      refreshTracks();
      pushState();
    }
    if (roomItem && app.tv.current !== roomItem && !app.tv.current?.room) roomItem = null;
    emit();
  });
  app.player.addEventListener('state', () => {
    if (room && me.share) pushState();
  });
  epg.onChange(() => {
    if (room && me.share) pushState();
  });
  window.addEventListener('beforeunload', () => together.leave({ quiet: true }));

  const together = {
    REACTIONS,
    get inRoom() {
      return !!room;
    },
    get code() {
      return room?.code || null;
    },
    get name() {
      return name();
    },
    get lines() {
      return room?.lines || [];
    },
    get online() {
      return room ? room.relays.filter((r) => r.up).length : 0;
    },
    get connected() {
      return ready().length;
    },
    get sharing() {
      return !!me.share;
    },
    get micOn() {
      return !!mic && micOn();
    },
    get hasMic() {
      return !!mic;
    },
    get panelShown() {
      return panelShown();
    },
    /** { udp, strict } once the network check ran, else null. */
    get network() {
      return netInfo;
    },
    checkNetwork,
    get relayOn() {
      return !!room?.relay;
    },
    /** Someone in the room could not connect. */
    get trouble() {
      return !!room && room.failed.size > 0;
    },
    /** The relay was set up or changed in Settings: use it for the connections still to make. */
    async relayChanged() {
      if (!room) return;
      const r = room;
      let servers = [];
      try {
        servers = await relayServers();
      } catch (err) {
        note(`Your relay couldn't be used: ${err.message}`);
      }
      if (room !== r) return;
      r.ice = [...ICE, ...servers];
      r.relay = servers.length > 0;
      r.failed.clear();
      // Start again with whoever hasn't connected yet.
      for (const p of [...r.peers.values()]) if (!open(p)) drop(p, { quiet: true });
      post({ t: 'hi' });
      emit();
    },
    /** Full screen on / off: show or hide the room panel. */
    sync() {
      renderPanel();
    },
    members,
    renderLines,
    colorOf,
    /** { self, name, now } of whoever's picture the room shows, or null. */
    sharer() {
      const id = sharerId();
      if (!id) return null;
      if (id === me.id) return { self: true, name: name(), now: nowInfo() };
      const p = room.peers.get(id);
      return { self: false, name: memberName(p), now: p.state?.now || null, watching: app.tv.current?.room?.peer === id };
    },

    setName(n) {
      prefs.setUi('wtName', clip(String(n || '').trim(), 32));
      if (room) pushState();
      emit();
    },

    async start() {
      const code = newCode();
      await enter(code);
      me.share = Date.now(); // the one who starts the room shares their picture
      note(`Room started. Send your friends the code ${room.code}.`);
      if (app.tv.current && !app.tv.current.room) note(`You're sharing ${app.tv.current.name}`);
      emit();
      return room.code;
    },

    async join(code) {
      const problem = codeProblem(code);
      if (problem) throw new Error(problem);
      await enter(code);
      me.share = 0;
      note('Joined the room. Waiting for the others…');
      emit();
    },

    leave({ quiet = false } = {}) {
      if (!room) return;
      const r = room;
      for (const p of r.peers.values()) {
        try {
          if (open(p)) p.dc.send(JSON.stringify({ t: 'bye' }));
        } catch {
          /* closing */
        }
      }
      post({ t: 'bye' });
      for (const t of r.timers) {
        clearTimeout(t);
        clearInterval(t);
      }
      const peers = [...r.peers.values()];
      room = null;
      setTimeout(() => {
        for (const p of peers) {
          try {
            p.pc.close();
          } catch {
            /* gone */
          }
          if (p.audioEl) p.audioEl.srcObject = null;
        }
        for (const relay of r.relays) relay.close();
      }, 300);
      for (const id of [...meters.keys()]) stopMeter(id);
      if (mic) {
        mic.getTracks().forEach((t) => t.stop());
        mic = null;
      }
      me.share = 0;
      toldAbout = 0;
      if (app.tv.current?.room) app.tv.stop();
      roomItem = null;
      if (!quiet) app.toast('You left the room');
      emit();
    },

    share() {
      if (me.share && amSharer()) stopSharing();
      else startSharing();
    },

    /** Watch whoever is sharing (from the Watch together page). */
    watch() {
      follow({ force: true });
    },

    toggleMic,

    say(text) {
      const t = clip(String(text || '').trim(), 500);
      if (!room || !t) return;
      broadcast({ t: 'chat', text: t });
      line({ from: me.id, name: name(), text: t });
    },

    react(e) {
      if (!room || !REACTIONS.includes(e)) return;
      broadcast({ t: 'react', e });
      showReaction(e, name());
    },

    /** ↑ ↓ on someone else's picture: ask their app to change channel. */
    zap(dir) {
      const p = sharerPeer();
      if (!p || !open(p)) return;
      p.dc.send(JSON.stringify({ t: 'zap', dir }));
      app.toast(`Asked ${memberName(p)}'s app to change channel`);
    },

    picker,

    /** T in full screen. */
    togglePanel(on = !prefs.ui('roomPanel', true)) {
      prefs.setUi('roomPanel', on);
      renderPanel();
      if (!on) {
        pInput.blur();
        app.chat?.sync();
        app.stats?.sync();
      }
      app.emit('together');
    },

    /** / in full screen: start typing a message. */
    focusInput() {
      if (!prefs.ui('roomPanel', true)) together.togglePanel(true);
      renderPanel();
      requestAnimationFrame(() => pInput.focus());
    },
    get typing() {
      return document.activeElement === pInput;
    },

    /** E in full screen: a quick reaction. */
    reactMenu() {
      if (!room) return;
      openMenu(app, {
        title: 'React',
        subtitle: 'Everyone in the room sees it over the picture',
        side: true,
        items: REACTIONS.map((e) => ({ label: e, action: () => together.react(e) })),
      });
    },
  };
  return together;
}
