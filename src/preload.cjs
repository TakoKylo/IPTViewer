// The app window's only bridge to the desktop side: a short list of calls
// (web browser stats, Twitch sign-in, window buttons, restart to update) and events (keys pressed in the browser, window state).
const { contextBridge, ipcRenderer } = require('electron');

const CALLS = new Set(['web:stats', 'web:update-filters', 'web:clear', 'app:theme', 'twitch:signin', 'twitch:signout',
  'window:minimize', 'window:maximize', 'window:close', 'window:state', 'update:install']);
const EVENTS = new Set(['web:key', 'window:state']);

contextBridge.exposeInMainWorld('native', {
  call: (channel, ...args) => (CALLS.has(channel) ? ipcRenderer.invoke(channel, ...args) : Promise.reject(new Error('Unknown call'))),
  on: (channel, fn) => {
    if (!EVENTS.has(channel)) return () => {};
    const listener = (_event, data) => fn(data);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
});
