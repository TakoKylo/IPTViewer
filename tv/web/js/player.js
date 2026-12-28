// The TV app's player. What plays, and what happens after an error, works like on the PC (player-web.js is the
// PC app's player.js). Only the playing itself is different: the app's own video player does it, behind the page
// (VideoPlayer.kt), and the <video> element stands for it: it has the picture's size, time and volume.
// A friend's picture in Watch together, and sharing yours, need the browser's own player.
import { Player as WebPlayer, HEVC } from './player-web.js';

export { HEVC };

const native = window.native;

const FORMATS = {
  'audio/ac3': 'Dolby Digital',
  'audio/eac3': 'Dolby Digital Plus',
  'audio/eac3-joc': 'Dolby Atmos',
  'audio/ac4': 'Dolby AC-4',
  'audio/true-hd': 'Dolby TrueHD',
  'audio/vnd.dts': 'DTS',
  'audio/vnd.dts.hd': 'DTS-HD',
  'audio/mpeg-L1': 'MPEG audio',
  'audio/mpeg-L2': 'MPEG audio (MP2)',
  'video/hevc': 'H.265 (HEVC)',
  'video/avc': 'H.264',
  'video/mpeg2': 'MPEG-2',
  'video/av01': 'AV1',
  'video/dolby-vision': 'Dolby Vision',
};
const formatName = (mime) => FORMATS[mime] || mime.replace(/^\w+\//, '').toUpperCase();

/** The error codes of the app's player (androidx.media3 PlaybackException) that are about the format. */
const isFormat = (code) => (code >= 3001 && code <= 3004) || (code >= 4001 && code <= 4005) || code === 5001;

function describe(m) {
  if (m.text) return m.text;
  if (isFormat(m.code)) return "This stream uses a format this device can't play.";
  if (m.code === 2004) return 'The provider refused the stream.';
  if (m.code === 2001 || m.code === 2002 || m.code === 2000) return 'The stream connection was lost.';
  return `The stream could not be loaded (${m.name}).`;
}

const scripts = new Map();
/** hls.js and mpegts.js are only loaded when the browser's own player is needed. */
function load(src) {
  if (!scripts.has(src)) {
    scripts.set(src, new Promise((resolve, reject) => {
      const el = Object.assign(document.createElement('script'), { src, onload: resolve, onerror: () => reject(new Error(`${src} is missing`)) });
      document.head.append(el);
    }));
  }
  return scripts.get(src);
}

export class Player extends WebPlayer {
  constructor(video) {
    super(video);
    /** What the app's player shows: { width, height, time, paused }. Null while it shows nothing. */
    this.own = null;
    /** Friends in Watch together are watching along (see share). */
    this.shared = false;
    this._standIn(video);
    native.on('video', (m) => this._heard(m));
  }

  /** Lets <video> answer for the app's player while that is what's playing. */
  _standIn(video) {
    const get = (proto, name, value) => {
      const real = Object.getOwnPropertyDescriptor(proto, name);
      Object.defineProperty(video, name, {
        configurable: true,
        get: () => (this.own ? value(this.own) : real.get.call(video)),
        set: real.set && ((v) => real.set.call(video, v)),
      });
    };
    get(HTMLVideoElement.prototype, 'videoWidth', (o) => o.width);
    get(HTMLVideoElement.prototype, 'videoHeight', (o) => o.height);
    get(HTMLMediaElement.prototype, 'currentTime', (o) => o.time);
    get(HTMLMediaElement.prototype, 'paused', (o) => o.paused);
    const { play, pause } = HTMLMediaElement.prototype;
    video.play = async () => {
      if (!this.own) return play.call(video);
      this.own.paused = false;
      native.send('video:play');
    };
    video.pause = () => {
      if (!this.own) return pause.call(video);
      this.own.paused = true;
      native.send('video:pause');
    };
    const volume = () => native.send('video:volume', video.muted ? 0 : video.volume);
    video.addEventListener('volumechange', volume);
    volume();
  }

  /** Only what the browser's own player shows can be sent to friends (Watch together), so it takes over for that. */
  share(on) {
    if (on === this.shared) return;
    this.shared = on;
    const c = this.cur;
    if (!c || c.kind === 'remote') return;
    if (c.kind === 'catchup') c.offset = this.position();
    c.told = false;
    this._again();
  }

  /** Opens the channel afresh, in the player that is right for it now. */
  _again() {
    this.cur.ok = false;
    this.cur.retries = 0;
    this._open();
  }

  _attach(type, url, seq) {
    if (this.shared && !this.cur.cantShare) {
      Promise.all([load('/vendor/hls.js'), load('/vendor/mpegts.js')]).then(
        () => seq === this.seq && super._attach(type, url, seq),
        (err) => seq === this.seq && this._error(err.message),
      );
      return;
    }
    const own = { width: 0, height: 0, time: 0, paused: false };
    this.own = own;
    document.body.classList.add('native-video');
    native.send('video:open', { seq, type, url, quality: `${this.quality}` });
    this.engine = {
      type,
      destroy: () => {
        this.own = null;
        this.hls = null;
        document.body.classList.remove('native-video');
        native.send('video:stop');
      },
    };
    const c = this.cur;
    setTimeout(() => {
      if (seq === this.seq && this.cur === c && !c.ok) this._error('The channel is not sending any video right now. It may be offline.');
    }, 20000);
  }

  _error(msg, { codec, open } = {}) {
    const c = this.cur;
    if (!c || c.kind === 'remote') return super._error(msg);
    if (codec && !this.own) { // the browser can't play it, but the app can
      c.cantShare = 'format';
      this._again();
      return;
    }
    // A format this device can't play, and the provider has no other: that says more than "not found".
    if (codec) c.cantPlay ||= msg;
    super._error((open && c.cantPlay) || msg, { open: open || codec }); // (with "codec" it would suggest ffmpeg)
  }

  /** The app's player says how it goes. */
  _heard(m) {
    const { own, cur } = this;
    if (!own || !cur || m.seq !== this.seq) return;
    const tell = (name) => this.v.dispatchEvent(new Event(name));
    if (m.t != null) own.time = m.t;
    switch (m.what) {
      case 'playing':
        own.paused = false;
        tell('playing');
        break;
      case 'waiting':
        tell('waiting');
        break;
      case 'size':
        own.width = m.width;
        own.height = m.height;
        tell('resize');
        break;
      case 'fps':
        this.info.fps = m.fps;
        this._emitInfo();
        break;
      case 'tracks':
        this._tracks(m);
        break;
      case 'ended':
        if (cur.kind === 'catchup') this._ended();
        else this._reconnect();
        break;
      case 'interrupted': // another app plays sound now, or the headphones were unplugged
        own.paused = true;
        if (!cur.ok) this._error('Another app is using the sound right now.');
        else if (!cur.paused) this.togglePause();
        break;
      case 'error':
        console.warn(`Player: ${m.name || m.code} ${m.detail || ''}`);
        this._error(describe(m), { codec: isFormat(m.code) && !cur.ok });
        break;
      default:
    }
  }

  /**
   * Sound but no picture: is it radio? The app's player always knows (see _tracks). The browser's doesn't say,
   * so when no picture came after a few seconds, the app's player has a look.
   */
  _checkVideo(c) {
    if (this.own || c.audioOnly || c.kind === 'remote') return;
    const { seq } = this;
    setTimeout(() => {
      if (seq !== this.seq || this.cur !== c || this.v.videoWidth > 0) return;
      c.cantShare = 'picture';
      this._again();
    }, 3000);
  }

  _tracks({ levels, video, audio }) {
    const c = this.cur;
    if (video) c.audioOnly = false; // also when it was radio the last time
    else if (!c.audioOnly) {
      c.audioOnly = true;
      this.dispatchEvent(new CustomEvent('audio-only', { detail: { item: c.item } }));
    }
    if (this.shared && c.cantShare === 'picture' && !video) { // it is radio, so nothing is missing
      c.cantShare = false;
      this._again();
      return;
    }
    if (this.shared && c.cantShare && !c.told) {
      c.told = true;
      this.dispatchEvent(new CustomEvent('cant-share', { detail: { item: c.item } }));
    }
    if (video && !video.ok) {
      this._error(`This device can't show this channel's picture (${formatName(video.mime)}).`, { codec: true });
      return;
    }
    if (audio && !audio.ok && !c.silent) {
      c.silent = true;
      this.dispatchEvent(new CustomEvent('no-sound', { detail: { item: c.item, format: formatName(audio.mime) } }));
    }
    if (this.hls || levels.length < 2) return;
    // The list of qualities, in the shape hls.js has it on the PC.
    let current = -1;
    this.hls = {
      levels,
      get autoLevelEnabled() {
        return current < 0;
      },
      get currentLevel() {
        return current;
      },
      set currentLevel(index) {
        current = index;
        native.send('video:level', index);
      },
    };
    const want = this._levelFor(this.quality);
    if (want >= 0) this.hls.currentLevel = want;
    this._emitInfo();
  }
}
