// Runs first in the YouTube section's pages (YouTube's TV app).
// - When ← finds nothing further left there, it tells the app, which opens the side menu.
// - With "Remove ads in YouTube" on (Settings → Web), it takes the ads out of what YouTube sends before the TV app
//   reads it, the way uBlock Origin's YouTube filters do: a video's description comes without its list of ads, and ad
//   tiles are dropped from the rows. The TV app then has no ads to play. (Blocking YouTube's requests with the general
//   filter lists breaks the TV app instead.)
const { contextBridge, ipcRenderer } = require('electron');

let on = false;
try {
  on = ipcRenderer.sendSync('yt:adfree') === true;
} catch { /* not the YouTube section */ }
if (on) contextBridge.executeInMainWorld({ func: adfree });
leaveLeft(() => ipcRenderer.send('yt:left'));

/**
 * ← opens the app's side menu where YouTube has no use for it, such as in YouTube's own menu: a moment later its
 * highlight (that is the real focus) is still where it was. Not while a video plays: there ← skips back.
 * (The TV app uses this too, see tv/web/assets.mjs.)
 */
function leaveLeft(tell) {
  let held = false;
  const look = (el) => {
    const r = el.getBoundingClientRect();
    return [r.left, r.top, r.width, el.textContent].join();
  };
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft') return;
    const at = document.activeElement;
    const fresh = !held && !e.repeat;
    held = true;
    if (!fresh || !at || at === document.body || at.matches('input, textarea') || /^#\/(watch|shorts)/.test(location.hash)) return;
    const before = look(at);
    setTimeout(() => {
      if (document.activeElement === at && look(at) === before && document.hasFocus()) tell();
    }, 250);
  }, true);
  window.addEventListener('keyup', (e) => {
    if (e.key === 'ArrowLeft') held = false;
  }, true);
  window.addEventListener('blur', () => { held = false; }); // the side menu opened: that hears it when ← is let go
}

/** Runs in the page itself (its own JavaScript world), so it must not use anything from this file. */
function adfree() {
  if (!/(^|\.)youtube\.com$/.test(location.hostname)) return;
  // Parts of a video's description that list its ads (before, during and after the video).
  const AD_KEYS = ['adPlacements', 'adSlots', 'playerAds', 'adBreakHeartbeatParams'];
  // Answers worth looking through: only these mention ads.
  const HINT = /"(adPlacements|adSlots|playerAds|adBreakHeartbeatParams|adSlotRenderer|promotedVideoRenderer)"/;
  const isAdTile = (x) => !!x && typeof x === 'object' && !Array.isArray(x) && ('adSlotRenderer' in x || 'promotedVideoRenderer' in x);

  function prune(o, depth) {
    if (!o || typeof o !== 'object' || depth > 60) return;
    if (Array.isArray(o)) {
      for (let i = o.length - 1; i >= 0; i--) {
        if (isAdTile(o[i])) o.splice(i, 1);
        else prune(o[i], depth + 1);
      }
      return;
    }
    for (const k of AD_KEYS) if (k in o) delete o[k];
    for (const k in o) prune(o[k], depth + 1);
  }
  const clean = (v) => {
    try {
      prune(v, 0);
    } catch { /* leave it as it came */ }
    return v;
  };

  // Text YouTube's scripts turn into data.
  const parse = JSON.parse;
  JSON.parse = function (text) {
    const v = parse.apply(this, arguments);
    return typeof text === 'string' && HINT.test(text) ? clean(v) : v;
  };
  // fetch(): response.json()
  const json = Response.prototype.json;
  Response.prototype.json = function () {
    return json.apply(this, arguments).then(clean);
  };
  // XMLHttpRequest with responseType "json"
  const resp = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'response');
  if (resp?.get) {
    Object.defineProperty(XMLHttpRequest.prototype, 'response', {
      ...resp,
      get() {
        const v = resp.get.call(this);
        return this.responseType === 'json' && v && typeof v === 'object' ? clean(v) : v;
      },
    });
  }
}
