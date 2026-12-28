// The PC app's server code, running inside the TV app. The interface's /api requests arrive as messages
// (boot.js) and are answered by src/server.js, exactly as on the PC.
import './node/globals.js';
import { serve } from './node/http.js';
import { start } from './server.js';
import * as twitch from './lib/twitch.js';
import * as updater from './lib/updater.js';

/** What the PC app's main process does with the libraries itself. */
const calls = {
  'twitch.signIn': twitch.signIn,
  'twitch.signOut': twitch.signOut,
  'updater.plan': updater.plan,
};

updater.init({ version: tvInfo.version, mode: 'tv' });
const ready = start();

self.onmessage = async ({ data: { id, call, args, request } }) => {
  try {
    await ready;
    if (call) self.postMessage({ id, result: await calls[call](...args) });
    else self.postMessage({ id, ...await serve(request) });
  } catch (err) {
    console.error(err);
    self.postMessage({ id, error: err.message });
  }
};
