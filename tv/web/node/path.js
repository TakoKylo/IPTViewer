export const sep = '/';
export const delimiter = ':';

export function normalize(p) {
  const abs = p.startsWith('/');
  const out = [];
  for (const part of p.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && out.length && out.at(-1) !== '..') out.pop();
    else if (part !== '..' || !abs) out.push(part);
  }
  return (abs ? '/' : '') + out.join('/') || (abs ? '/' : '.');
}

export const join = (...parts) => normalize(parts.filter(Boolean).join('/') || '.');

export function resolve(...parts) {
  let p = '';
  for (const part of parts) p = part.startsWith('/') ? part : `${p}/${part}`;
  return normalize(p.startsWith('/') ? p : `/${p}`);
}

export function dirname(p) {
  const i = p.replace(/\/+$/, '').lastIndexOf('/');
  return i < 0 ? (p.startsWith('/') ? '/' : '.') : p.slice(0, i) || '/';
}

export const basename = (p) => p.replace(/\/+$/, '').split('/').pop();

export function extname(p) {
  const b = basename(p);
  const i = b.lastIndexOf('.');
  return i > 0 ? b.slice(i) : '';
}

export default { sep, delimiter, normalize, join, resolve, dirname, basename, extname };
