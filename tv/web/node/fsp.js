import { ask, stats } from './fs.js';
import { Buffer } from './buffer.js';

export default {
  readFile: async (path, enc) => {
    const b = new Buffer(await (await ask('read', path)).arrayBuffer());
    return enc ? b.toString(enc) : b;
  },
  writeFile: async (path, body) => void await ask('write', path, { body }),
  mkdir: async (path) => void await ask('mkdir', path),
  rename: async (path, to) => void await ask('rename', path, { to }),
  rm: async (path) => void await ask('rm', path),
  readdir: async (path) => (await ask('readdir', path)).json(),
  stat: async (path) => stats(await (await ask('stat', path)).json()),
};
