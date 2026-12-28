// The server code starts one program on a TV: the VLC app, when it is installed ("Open in VLC").
import { Emitter } from './events.js';
import { native } from './native.js';

export function spawn(file, args) {
  const opt = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) || '';
  native('vlc', { url: args[0], ua: opt('http-user-agent'), title: opt('meta-title') }).catch((err) => console.error('VLC:', err.message));
  return Object.assign(new Emitter(), { unref() {} });
}

export const spawnSync = () => ({ status: 1, stdout: '' });
