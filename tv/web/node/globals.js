// The parts of Node every module can count on. Imported before anything else (see worker.js).
import { Buffer } from './buffer.js';

const x = new XMLHttpRequest();
x.open('GET', '/native/info', false);
x.send();
/** About this TV app: version, the key and addresses for outside requests (http.js), … */
globalThis.tvInfo = JSON.parse(x.responseText);

globalThis.global = globalThis;
globalThis.Buffer = Buffer;
globalThis.process = {
  argv: [],
  // Paths under /data are the app's own private folder on the TV (fs.js).
  env: { IPTVIEWER_DATA: '/data', IPTVIEWER_UPDATE_DIR: '/data/updates' },
  platform: 'android',
  pid: 1,
};
