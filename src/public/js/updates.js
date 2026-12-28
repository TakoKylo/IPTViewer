// New versions of IPTViewer, from the GitHub Releases page (the work happens in lib/updater.js).
// This keeps the latest state, tells the rest of the app ('update' event), says once when an
// update is ready, and starts it ("Restart to update").
import { api } from './api.js';
import { isTV } from './util.js';

export function createUpdates(app) {
  let st = null;
  let timer = null;
  let told = '';

  function schedule() {
    clearTimeout(timer);
    // Often while something is happening (and until the first check, a little after the app starts).
    const busy = !st || ['idle', 'checking', 'downloading'].includes(st.status);
    timer = setTimeout(refresh, busy ? 1000 : 60e3);
  }

  function set(next) {
    if (!next) return;
    st = next;
    schedule();
    app.emit('update', st);
    // Said once for each new version, when it is ready to go.
    if (st.status === 'ready' && st.latest && told !== st.latest.version) {
      told = st.latest.version;
      app.toast(isTV ? `IPTViewer ${st.latest.version} is ready. Install it in Settings → About & updates.`
        : st.mode === 'installed' && st.auto
        ? `IPTViewer ${st.latest.version} is ready. It installs when you close the app, or press "Restart to update" at the top.`
        : `IPTViewer ${st.latest.version} is ready. Press "Restart to update" at the top to switch to it.`, { ms: 6500 });
    }
  }

  async function refresh() {
    try {
      set(await api.update());
    } catch {
      schedule();
    }
  }

  return {
    get state() {
      return st;
    },
    refresh,
    /** Look for a new version now. */
    async check() {
      if (st) set({ ...st, status: 'checking', error: null });
      try {
        set(await api.checkUpdate());
      } catch (err) {
        app.toast(err.message, { error: true });
        refresh();
      }
      return st;
    },
    /** Download the new version (it's done in the background; the state follows). */
    download() {
      if (st) set({ ...st, status: 'downloading', progress: 0, error: null });
      api.downloadUpdate().then(set, (err) => {
        app.toast(err.message, { error: true });
        refresh();
      });
    },
    async setAuto(on) {
      try {
        set(await api.autoUpdate(on));
      } catch (err) {
        app.toast(err.message, { error: true });
      }
    },
    /** Close and run the downloaded update, which starts the app again. */
    async install() {
      if (!app.native || st?.status !== 'ready') return false;
      const ok = await app.native.call('update:install').catch(() => false);
      if (!ok) app.toast('The update could not be started. Try again from Settings → About.', { error: true });
      else if (!isTV) app.toast('Restarting to update…', { ms: 10000 }); // a TV asks first
      return ok;
    },
    start() {
      refresh();
    },
  };
}
