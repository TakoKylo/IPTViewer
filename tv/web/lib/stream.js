// Opening channels in the TV app. Like src/lib/stream.js, but the video never passes through here: the app
// holds on to the open connection (Streams.kt) and its player reads from it, so there is still only one
// connection to the provider per channel.
import { request, HttpError, describeStatus } from './http.js';
import { PARK } from '../node/http.js';
import { native } from '../node/native.js';

export { describeStatus };

const liveConns = new Map(); // sourceId -> Set<AbortController>

export const proxyPath = (url, ua) => `/api/proxy?url=${encodeURIComponent(url)}&ua=${encodeURIComponent(ua)}`;

function track(sourceId, handle) {
  let set = liveConns.get(sourceId);
  if (!set) liveConns.set(sourceId, (set = new Set()));
  set.add(handle);
  return () => set.delete(handle);
}

/** Abort every live connection for this source (providers often allow only one). */
export function releaseLive(sourceId) {
  for (const c of liveConns.get(sourceId) || []) c.abort();
  liveConns.delete(sourceId);
}

/** Opens a live channel and finds out what the provider sends: { type: 'hls' | 'ts' | 'flv', url } for the player. */
export async function openLive(sourceId, url, ua) {
  releaseLive(sourceId);
  const ctrl = new AbortController();
  const release = track(sourceId, ctrl);
  const fail = (status, message) => {
    ctrl.abort();
    release();
    throw new HttpError(status, message);
  };

  let up;
  try {
    up = await request(url, { ua, headers: { [PARK]: '1' }, signal: ctrl.signal, timeout: 15000 });
  } catch (err) {
    release();
    throw err;
  }
  if (!up.ok) fail(502, describeStatus(up.status));

  // The app reads the start of the stream (waiting up to 12 seconds for it) and says what it is.
  const token = up.headers[PARK];
  const { type } = await native('sniff', { id: token, url }).catch(() => ({ type: 'dropped' }));
  if (ctrl.signal.aborted) throw new HttpError(499, 'Request cancelled');
  if (type === 'silent') fail(504, 'The channel did not send any video. It may be offline.');
  if (type === 'dropped') fail(502, 'The stream connection dropped');
  if (type === 'empty') fail(502, 'The channel sent no data. It may be offline.');
  if (type === 'hls') {
    release();
    return { type, url: proxyPath(url, ua) };
  }
  return { type, url: `/api/parked/${token}` };
}
