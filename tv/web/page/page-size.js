// Runs first on every website in the TV app; Pages.kt fills in ZOOMS and WIDTH. Pages are laid out for a screen
// WIDTH pixels wide, like in a browser window on a PC. Android would tell them a TV is the size of a tablet.
(() => {
  if (window !== window.top) return;
  const want = `width=${Math.round(WIDTH / (ZOOMS[location.hostname] || 1))}, user-scalable=no`;
  const fix = (el) => {
    if (el.nodeName === 'META' && /^viewport$/i.test(el.name) && el.content !== want) el.content = want;
  };
  const watch = new MutationObserver((changes) => {
    for (const { target, addedNodes } of changes) {
      fix(target);
      for (const el of addedNodes) {
        if (el.nodeName === 'HEAD') el.prepend(Object.assign(document.createElement('meta'), { name: 'viewport', content: want }));
        fix(el);
      }
    }
  });
  watch.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['content'] });
  addEventListener('load', () => watch.disconnect());
})();
