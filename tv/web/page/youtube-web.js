// YouTube's website (not its TV app) writes the description of the first video straight into the page: the ads
// are taken out there too. The rest is done by adfree() from src/yt-preload.cjs, which goes along with this.
(() => {
  let first;
  Object.defineProperty(window, 'ytInitialPlayerResponse', {
    configurable: true,
    get: () => first,
    set(v) {
      for (const k of ['adPlacements', 'adSlots', 'playerAds', 'adBreakHeartbeatParams']) if (v) delete v[k];
      first = v;
    },
  });
})();
