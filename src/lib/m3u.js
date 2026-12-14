// M3U / M3U8 (EXTINF) playlist parsing. Only live channels are kept;
// movie and series entries (common in Xtream-generated playlists) are skipped.
import { createHash } from 'node:crypto';

const VOD_EXT = /\.(mp4|mkv|avi|mov|m4v|wmv|webm|mpg|mpeg|divx|3gp)$/i;

const hash = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);

export function parseM3U(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  let epgUrl = null;
  let cur = null;
  const entries = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTM3U')) {
      const a = parseAttrs(line);
      epgUrl = a['url-tvg'] || a['x-tvg-url'] || a['tvg-url'] || epgUrl;
    } else if (line.startsWith('#EXTINF')) {
      cur = parseExtinf(line);
    } else if (line.startsWith('#EXTGRP:')) {
      if (cur && !cur.group) cur.group = line.slice(8).trim();
    } else if (line.startsWith('#EXTVLCOPT:')) {
      const m = line.match(/http-user-agent=(.+)$/i);
      if (cur && m) cur.ua = m[1].trim();
    } else if (!line.startsWith('#')) {
      const e = cur || { name: line.split('/').pop() || line, attrs: {}, group: '' };
      e.url = line;
      entries.push(e);
      cur = null;
    }
  }
  return { epgUrl, entries };
}

function parseExtinf(line) {
  // #EXTINF:-1 tvg-id="x" tvg-logo="y" group-title="z",Display Name
  const body = line.slice(line.indexOf(':') + 1);
  let inQuote = false;
  let split = -1;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '"') inQuote = !inQuote;
    else if (c === ',' && !inQuote) {
      split = i;
      break;
    }
  }
  const attrs = parseAttrs(split >= 0 ? body.slice(0, split) : body);
  const title = split >= 0 ? body.slice(split + 1).trim() : '';
  return { name: title || attrs['tvg-name'] || 'Unnamed', attrs, group: attrs['group-title'] || '' };
}

function parseAttrs(s) {
  const attrs = {};
  const re = /([\w-]+)=(?:"([^"]*)"|'([^']*)'|([^\s,]+))/g;
  let m;
  while ((m = re.exec(s))) attrs[m[1].toLowerCase()] = (m[2] ?? m[3] ?? m[4] ?? '').trim();
  return attrs;
}

function isVod(url) {
  const p = url.split(/[?#]/)[0];
  return /\/(movie|series)\//i.test(p) || VOD_EXT.test(p);
}

/** Convert parsed entries into the live catalog plus server-only URL tables. */
export function buildM3UCatalog({ epgUrl, entries }) {
  const live = { categories: [], items: [] };
  const cats = new Map();
  const urls = {};
  const uas = {};
  let skipped = 0;

  for (const e of entries) {
    if (isVod(e.url)) {
      skipped++;
      continue;
    }
    const group = e.group || 'Uncategorized';
    let cat = cats.get(group);
    if (!cat) {
      cat = `g${hash(group).slice(0, 8)}`; // stable across playlist refreshes
      cats.set(group, cat);
      live.categories.push({ id: cat, name: group });
    }
    const id = hash(`${e.url}|${group}|${e.name}`);
    urls[id] = e.url;
    if (e.ua) uas[id] = e.ua;
    live.items.push({
      id,
      num: live.items.length + 1,
      name: e.name,
      logo: e.attrs['tvg-logo'] || e.attrs.logo || '',
      cat,
      epg: e.attrs['tvg-id'] || '',
    });
  }
  return { epgUrl, live, urls, uas, skipped };
}
