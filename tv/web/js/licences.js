// Settings, About: what the TV app contains from others, and their licences (put together by assets.mjs).
import { h } from './util.js';

export async function showLicences(app) {
  let text;
  try {
    text = await (await fetch('/licences.txt')).text();
  } catch {
    return;
  }
  const page = h('div', { class: 'licences', text });
  const layer = {
    el: h('div', { class: 'layer menu-wrap' }, h('div', { class: 'menu wide' },
      h('div', { class: 'menu-title', text: 'Open-source licences' }),
      h('div', { class: 'menu-sub', text: '↑ ↓ to read · CH + − for a page · Back closes' }),
      page)),
    onKey(e) {
      const screen = page.clientHeight * 0.9;
      switch (e.key) {
        case 'ArrowUp': page.scrollTop -= 80; break;
        case 'ArrowDown': page.scrollTop += 80; break;
        case 'PageUp': case 'ChannelUp': page.scrollTop -= screen; break;
        case 'PageDown': case 'ChannelDown': page.scrollTop += screen; break;
        case 'Enter': case 'Escape': case 'Backspace': case 'GoBack': app.popLayer(layer); break;
        default:
      }
      return true;
    },
  };
  app.pushLayer(layer);
}
