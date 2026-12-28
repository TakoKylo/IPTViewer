import { Readable } from './stream.js';
import { Buffer } from './buffer.js';

/** Unpacks what is written to it. (Guides packed as .gz are already unpacked by the app; this is for the rest.) */
function unpack(format) {
  const { readable, writable } = new DecompressionStream(format);
  const reader = readable.getReader();
  const writer = writable.getWriter();
  const out = new Readable(async () => {
    const { done, value } = await reader.read();
    return { done, value: value && new Buffer(value.buffer) };
  }, () => reader.cancel().catch(() => {}));
  out.write = (chunk) => writer.write(chunk);
  out.end = () => writer.close().catch(() => {});
  return out;
}

export default {
  createGunzip: () => unpack('gzip'),
  createInflate: () => unpack('deflate'),
  createBrotliDecompress: () => {
    throw new Error('Brotli is not supported here');
  },
};
