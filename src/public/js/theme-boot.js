// Runs before the stylesheet paints so the window never flashes the wrong theme.
// The saved choice lives in prefs; main.js mirrors it here in localStorage for this early read.
// In the desktop app the main process has already set the window's colour scheme from prefs,
// so prefers-color-scheme is the fallback there; in a plain browser the default is dark.
(function () {
  var pref = null;
  try {
    pref = localStorage.getItem('iptviewer-theme');
  } catch (e) { /* storage blocked */ }
  var mq = window.matchMedia && matchMedia('(prefers-color-scheme: light)');
  var light = pref === 'light' || (pref === 'system' && mq && mq.matches) || (!pref && window.native && mq && mq.matches);
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
})();
