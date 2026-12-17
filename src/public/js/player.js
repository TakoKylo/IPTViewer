// Playback engine: picks hls.js, mpegts.js or the native <video> pipeline,
// retries dropped live streams, falls back between TS and HLS, and switches to
// compatibility mode (ffmpeg) for streams the built-in decoders can't handle.
// Also plays catch-up (past programmes) with minute-level seeking.
import { api } from './api.js';

const CODEC_MSG = "This stream uses a format the built-in player can't decode (often Dolby/AC-3 audio or an unusual video codec).";
const PAUSE_LIMIT = 90e3; // a paused stream is closed after this long, and re-opened on resume

export const HEVC = (() => {
  try {
    return !!window.MediaSource?.isTypeSupported('video/mp4; codecs="hvc1.1.6.L120.90"');
  } catch {
    return false;
  }
})();

const HLS_CONFIG = {
  enableWorker: true,
  lowLatencyMode: false,
  backBufferLength: 30,
  maxBufferLength: 30,
  liveSyncDurationCount: 3,
  manifestLoadingMaxRetry: 2,
  levelLoadingMaxRetry: 3,
  fragLoadingMaxRetry: 4,
};

const MPEGTS_CONFIG = {
  enableWorker: true,
  enableStashBuffer: true,
  stashInitialSize: 384 * 1024,
  liveBufferLatencyChasing: false,
  autoCleanupSourceBuffer: true,
  autoCleanupMaxBackwardDuration: 60,
  autoCleanupMinBackwardDuration: 30,
  fixAudioTimestampGap: true,
};

function mediaErrorMessage(err) {
  if (!err) return 'Playback failed.';
  if (err.code === 2) return 'The stream connection was lost.';
  if (err.code === 3 || err.code === 4) return CODEC_MSG;
  return err.message || 'Playback failed.';
}

const floorMin = (t) => Math.floor(t / 60000) * 60000;

export class Player extends EventTarget {
  constructor(video) {
    super();
    this.v = video;
    this.engine = null;
    this.seq = 0;
    this.cur = null;
    this.state = 'idle';
    this.message = '';
    this.stall = 0;
    this.lastT = null;
    this.info = {};
    this.compatAvailable = false;
    this.pauseTimer = null;
    this.hls = null;
    this.quality = 'auto'; // preferred HLS quality: 'auto' or a height like 720

    video.addEventListener('playing', () => {
      const c = this.cur;
      if (!c) return;
      c.ok = true;
      c.okAt = Date.now();
      c.paused = false;
      this._set('playing');
      this._checkVideo(c);
    });
    video.addEventListener('waiting', () => {
      if (this.cur && this.state !== 'error' && this.state !== 'paused') this._set('buffering');
    });
    video.addEventListener('error', () => {
      if (this.cur && this.engine?.type === 'native') this._error(mediaErrorMessage(video.error), { codec: video.error?.code >= 3 });
    });
    video.addEventListener('ended', () => {
      if (this.cur?.kind === 'catchup') this._ended();
    });
    video.addEventListener('resize', () => this._emitInfo());
    setInterval(() => this._watchdog(), 3000);
  }

  get active() {
    return !!this.cur;
  }

  get paused() {
    return !!this.cur?.paused;
  }

  _set(state, message = '') {
    this.state = state;
    this.message = message;
    this.dispatchEvent(new CustomEvent('state', { detail: { state, message } }));
  }

  _emitInfo() {
    this.dispatchEvent(new CustomEvent('info', { detail: this.info }));
  }

  /**
   * Tune a live channel.
   * startCompat: open through ffmpeg straight away (channel known to need it, or setting = always).
   * audioOnly: channel is known to be radio (skip the "no picture" check).
   */
  playLive({ source, item, fmt, startCompat = false, audioOnly = false }) {
    // Twitch channels are always HLS with H.264/AAC: no format or ffmpeg fallbacks needed.
    const formats = source.type === 'xtream' && !item.tw ? (fmt === 'm3u8' ? ['m3u8', 'ts'] : ['ts', 'm3u8']) : [null];
    const compat = startCompat && this.compatAvailable && !item.tw;
    this.cur = { kind: 'live', source, item, formats, fi: 0, retries: 0, ok: false, compat, compatReason: compat ? 'start' : null, audioOnly };
    this._open();
  }

  /** Replay a past (or the current) programme from the provider's archive. offset = ms from its start. */
  playCatchup({ source, item, prog, offset = 0, startCompat = false, audioOnly = false }) {
    const compat = startCompat && this.compatAvailable;
    this.cur = { kind: 'catchup', source, item, prog, offset: Math.max(0, offset), formats: ['ts'], fi: 0, retries: 0, ok: false, compat, compatReason: compat ? 'start' : null, audioOnly };
    this._open();
  }

  /**
   * Show a picture that arrives as a MediaStream (Watch together: what a friend is sharing).
   * No downloading, formats or ffmpeg: the sharer's app already decoded it.
   */
  playStream({ item, stream }) {
    const seq = ++this.seq;
    clearTimeout(this.pauseTimer);
    this._teardown();
    this.cur = { kind: 'remote', item, stream, formats: [null], fi: 0, retries: 0, ok: false, compat: false, audioOnly: false };
    this.info = {};
    this._set('loading', item.room?.by ? `Waiting for ${item.room.by}'s picture…` : '');
    this._emitInfo();
    const v = this.v;
    v.srcObject = stream;
    // The sharer pausing or switching channel mutes the video for a moment.
    const c = this.cur;
    const onMute = () => {
      if (seq === this.seq && this.cur === c && c.ok && !c.paused && !c.audioOnly) this._set('buffering');
    };
    const onUnmute = () => {
      if (seq === this.seq && this.cur === c && this.state === 'buffering') this._set('playing');
    };
    for (const t of stream.getVideoTracks()) {
      t.addEventListener('mute', onMute);
      t.addEventListener('unmute', onUnmute);
    }
    this.engine = {
      type: 'remote',
      destroy: () => {
        for (const t of stream.getVideoTracks()) {
          t.removeEventListener('mute', onMute);
          t.removeEventListener('unmute', onUnmute);
        }
      },
    };
    v.play()?.catch((err) => {
      if (seq !== this.seq || err.name !== 'NotAllowedError') return;
      v.muted = true;
      this.dispatchEvent(new CustomEvent('muted-autoplay'));
      v.play().catch(() => {});
    });
  }

  async _open() {
    const seq = ++this.seq;
    const c = this.cur;
    clearTimeout(this.pauseTimer);
    c.paused = false;
    c.loaded = false;
    this._teardown();
    this._set('loading', c.compat ? 'Converting this channel so it can play…' : '');
    const opts = { compat: c.compat, hevc: HEVC };
    let info;
    try {
      if (c.kind === 'catchup') {
        c.base = floorMin(c.prog[0] + c.offset);
        info = await api.openCatchup(c.source.id, c.item.id, c.base, c.prog[1], opts);
      } else {
        info = await api.openLive(c.source.id, c.item.id, c.formats[c.fi], opts);
      }
    } catch (err) {
      if (seq === this.seq) this._error(err.message, { open: true });
      return;
    }
    if (seq !== this.seq) return;
    this.info = { type: info.type, compat: info.compat || null };
    if (info.compat) {
      c.audioOnly = info.compat.videoMode === 'none';
      this.dispatchEvent(new CustomEvent('compat', { detail: { item: c.item, info: info.compat, reason: c.compatReason || 'start' } }));
    }
    this._emitInfo();
    this._attach(info.type, info.url, seq);
  }

  retry() {
    const c = this.cur;
    if (!c) return;
    if (c.kind === 'remote') return this.playStream({ item: c.item, stream: c.stream });
    c.retries = 0;
    c.ok = false;
    c.fi = 0;
    this._open();
  }

  stop() {
    this.seq++;
    clearTimeout(this.pauseTimer);
    this.cur = null;
    this.info = {};
    this._teardown();
    this._set('idle');
  }

  /** Pause / resume. Live streams resume where they paused for a while, then jump back to live. */
  togglePause() {
    const c = this.cur;
    if (!c) return;
    if (c.paused) {
      c.paused = false;
      clearTimeout(this.pauseTimer);
      if (c.kind === 'remote') {
        this.v.play().catch(() => {});
        return;
      }
      if (c.closed) {
        c.closed = false;
        if (c.kind === 'catchup') c.offset = c.pausedAt;
        c.ok = false;
        c.retries = 0;
        this._open();
      } else {
        this.v.play().catch(() => {});
      }
      return;
    }
    if (!c.ok) return;
    c.paused = true;
    c.pausedAt = this.position();
    this.v.pause();
    this._set('paused');
    if (c.kind === 'remote') return; // a shared picture just stops on screen; nothing to download
    this.pauseTimer = setTimeout(() => {
      if (this.cur !== c || !c.paused) return;
      this.seq++;
      c.closed = true;
      this._teardown(); // stop downloading (and free the provider connection)
    }, PAUSE_LIMIT);
  }

  /** Catch-up position in ms from the programme start. */
  position() {
    const c = this.cur;
    if (!c || c.kind !== 'catchup') return 0;
    if (c.paused && c.closed) return c.pausedAt;
    return Math.max(0, c.base - c.prog[0] + (this.v.currentTime || 0) * 1000);
  }

  duration() {
    const c = this.cur;
    return c?.kind === 'catchup' ? c.prog[1] - c.prog[0] : 0;
  }

  /** Catch-up seek (re-opens the archive at the new minute). */
  seek(offset) {
    const c = this.cur;
    if (!c || c.kind !== 'catchup') return;
    c.offset = Math.max(0, Math.min(offset, this.duration() - 60000));
    c.ok = false;
    c.retries = 0;
    this._open();
  }

  /** HLS qualities: [{ index, height, fps, label }], best first. Empty when there is no choice. */
  levels() {
    const ls = this.hls?.levels || [];
    const out = ls.map((l, index) => ({
      index,
      height: l.height || 0,
      fps: l.frameRate ? Math.round(l.frameRate) : 0,
      bitrate: l.bitrate || 0,
    })).filter((l) => l.height);
    for (const l of out) l.label = `${l.height}p${l.fps > 30 ? l.fps : ''}`;
    return out.sort((a, b) => b.height - a.height || b.fps - a.fps || b.bitrate - a.bitrate);
  }

  /** The quality playing now ('auto' while adaptive). */
  get level() {
    const hls = this.hls;
    if (!hls) return null;
    return hls.autoLevelEnabled ? 'auto' : hls.currentLevel;
  }

  /** 'auto' or a level index from levels(). */
  setLevel(value) {
    const hls = this.hls;
    if (!hls) return;
    hls.currentLevel = value === 'auto' ? -1 : Number(value);
  }

  /** Index of the best level at or below a preferred height. */
  _levelFor(quality) {
    if (!quality || quality === 'auto' || !this.hls) return -1;
    const ls = this.levels();
    const pick = ls.find((l) => l.height <= Number(quality)) || ls.at(-1);
    return pick ? pick.index : -1;
  }

  _attach(type, url, seq) {
    const v = this.v;
    // Absolute URL: mpegts.js fetches from a Web Worker, which can't resolve relative paths.
    url = new URL(url, location.href).href;
    if (type === 'hls') {
      if (window.Hls?.isSupported()) {
        const hls = new window.Hls(HLS_CONFIG);
        let mediaRecovered = false;
        hls.on(window.Hls.Events.ERROR, (_, d) => {
          if (seq !== this.seq || !d.fatal) return;
          if (d.type === window.Hls.ErrorTypes.MEDIA_ERROR && !mediaRecovered) {
            mediaRecovered = true;
            hls.recoverMediaError();
            return;
          }
          const codec = /codec|bufferAppend|bufferAdd|incompatible/i.test(d.details || '');
          this._error(codec ? CODEC_MSG : `The stream could not be loaded (${d.details}).`, { codec });
        });
        hls.on(window.Hls.Events.MANIFEST_PARSED, (_, d) => {
          const l = d.levels?.[0];
          if (l?.codecs || l?.videoCodec) {
            this.info.codecs = l.codecs || [l.videoCodec, l.audioCodec].filter(Boolean).join(',');
          }
          const want = this._levelFor(this.quality);
          if (want >= 0) hls.currentLevel = want;
          this._emitInfo();
        });
        hls.on(window.Hls.Events.LEVEL_SWITCHED, (_, d) => {
          const l = hls.levels?.[d.level];
          this.info.fps = l?.frameRate ? Math.round(l.frameRate) : this.info.fps;
          this._emitInfo();
        });
        hls.loadSource(url);
        hls.attachMedia(v);
        this.hls = hls;
        this.engine = {
          type,
          destroy: () => {
            if (this.hls === hls) this.hls = null;
            hls.destroy();
          },
        };
      } else {
        v.src = url;
        this.engine = { type: 'native', destroy: () => {} };
      }
    } else if (type === 'ts' || type === 'flv') {
      const mpegts = window.mpegts;
      if (!mpegts?.isSupported()) return this._error('MPEG-TS playback is not supported here.');
      const p = mpegts.createPlayer({ type: type === 'flv' ? 'flv' : 'mpegts', isLive: true, url }, { ...MPEGTS_CONFIG, lazyLoad: false });
      p.on(mpegts.Events.ERROR, (etype, detail) => {
        if (seq !== this.seq) return;
        const codec = etype === mpegts.ErrorTypes.MEDIA_ERROR;
        const msg = codec ? CODEC_MSG : detail === 'HttpStatusCodeInvalid' ? 'The provider refused the stream.' : 'The stream connection was lost.';
        this._error(msg, { codec });
      });
      p.on(mpegts.Events.LOADING_COMPLETE, () => {
        if (seq !== this.seq) return;
        if (this.cur?.kind === 'catchup') this.cur.loaded = true;
        else this._reconnect();
      });
      p.on(mpegts.Events.MEDIA_INFO, (mi) => {
        if (seq !== this.seq) return;
        this.info.codecs = [mi?.videoCodec, mi?.audioCodec].filter(Boolean).join(',');
        this.info.fps = mi?.fps ? Math.round(mi.fps) : null;
        this._emitInfo();
      });
      p.attachMediaElement(v);
      p.load();
      this.engine = {
        type,
        destroy: () => {
          try {
            p.pause();
            p.unload();
            p.detachMediaElement();
            p.destroy();
          } catch {
            /* already gone */
          }
        },
      };
    } else {
      v.src = url;
      this.engine = { type: 'native', destroy: () => {} };
    }

    // Some dead channels keep the connection open but never send playable video.
    const c = this.cur;
    setTimeout(() => {
      if (seq === this.seq && this.cur === c && !c.ok) this._error('The channel is not sending any video right now. It may be offline.');
    }, c.compat ? 30000 : 20000);

    const attempt = v.play();
    attempt?.catch((err) => {
      if (seq !== this.seq || err.name !== 'NotAllowedError') return;
      v.muted = true;
      this.dispatchEvent(new CustomEvent('muted-autoplay'));
      v.play().catch(() => {});
    });
  }

  /** Sound but no picture after a few seconds usually means an unsupported video codec (e.g. MPEG-2). */
  _checkVideo(c) {
    if (c.checkedVideo || c.audioOnly) return;
    c.checkedVideo = true;
    const seq = this.seq;
    setTimeout(() => {
      if (seq !== this.seq || this.cur !== c || this.v.videoWidth > 0) return;
      if (!c.compat && this.compatAvailable && c.kind !== 'remote') this._error('', { novideo: true });
      else {
        c.audioOnly = true;
        this.dispatchEvent(new CustomEvent('audio-only', { detail: { item: c.item } }));
      }
    }, 5000);
  }

  _error(msg, { codec = false, novideo = false, open = false } = {}) {
    const c = this.cur;
    if (!c) return;
    if (c.kind === 'remote') {
      this._set('error', msg || 'The shared picture stopped.');
      return;
    }
    // Built-in decoders can't play it: run it through ffmpeg instead.
    if ((codec || novideo) && !c.compat && this.compatAvailable && !c.item.tw) {
      c.compat = true;
      c.compatReason = codec ? 'codec' : 'novideo';
      c.ok = false;
      c.retries = 0;
      c.checkedVideo = false;
      this._open();
      return;
    }
    // Never played yet: try the provider's other output format (TS <-> HLS).
    if (!c.ok && !c.compat && c.fi < c.formats.length - 1) {
      c.fi++;
      this._open();
      return;
    }
    // Was playing fine: treat it as a dropped connection and reconnect.
    if (c.ok && !codec && !open) {
      this._reconnect(msg);
      return;
    }
    this.seq++;
    this._teardown();
    const hint = codec && !this.compatAvailable ? ' Install ffmpeg to play channels like this one (see Settings).' : '';
    this._set('error', `${msg}${hint}`);
  }

  _ended() {
    this.seq++;
    this._teardown();
    this._set('ended');
  }

  _reconnect(reason = 'The stream stopped.') {
    const c = this.cur;
    if (!c) return;
    c.retries++;
    if (c.retries > 4) {
      this.seq++;
      this._teardown();
      this._set('error', `${reason} Reconnecting failed.`);
      return;
    }
    if (c.kind === 'catchup') c.offset = this.position();
    const seq = ++this.seq;
    this._teardown();
    this._set('buffering');
    setTimeout(() => {
      if (seq === this.seq && this.cur === c) this._open();
    }, 800 + c.retries * 700);
  }

  _watchdog() {
    const c = this.cur;
    if (!c || c.kind === 'remote' || !c.ok || c.paused || this.v.paused || this.state === 'error' || this.state === 'loading') {
      this.lastT = null;
      this.stall = 0;
      return;
    }
    const t = this.v.currentTime;
    if (this.lastT === t) {
      if (++this.stall >= (c.loaded ? 2 : 5)) {
        this.stall = 0;
        if (c.loaded) this._ended(); // catch-up finished downloading and the buffer ran out
        else this._reconnect('The stream stalled.');
      }
    } else {
      this.stall = 0;
      if (c.retries && Date.now() - c.okAt > 60000) c.retries = 0;
    }
    this.lastT = t;
  }

  _teardown() {
    if (this.engine) {
      const e = this.engine;
      this.engine = null;
      e.destroy();
    }
    this.v.srcObject = null;
    this.v.removeAttribute('src');
    try {
      this.v.load();
    } catch {
      /* ignore */
    }
  }
}
