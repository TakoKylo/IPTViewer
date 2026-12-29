// TV-style pop-up menus: a vertical list you move through with ↑ ↓ and pick
// with OK, or click. Used for the channel menu, programme details,
// catch-up lists, reminders and the shortcut help.
import { h, icon } from './util.js';

/**
 * opts: {
 *   title, subtitle, text, side (slide-in panel on the right), wide,
 *   items: [{ label, sub, icon, action, header, danger, keepOpen, disabled }] or a Promise of them,
 *   empty, timeout (auto-close ms), onClose
 * }
 * Returns { close(), setItems(items) }.
 */
export function openMenu(app, opts) {
  let items = [];
  let cursor = 0;
  let closed = false;
  let timer = null;
  const list = h('div', { class: 'menu-list' });
  const box = h('div', { class: `menu${opts.side ? ' side' : ''}${opts.wide ? ' wide' : ''}` },
    opts.title ? h('div', { class: 'menu-title', text: opts.title }) : null,
    opts.subtitle ? h('div', { class: 'menu-sub', text: opts.subtitle }) : null,
    opts.text ? h('div', { class: 'menu-text', text: opts.text }) : null,
    list);
  const el = h('div', { class: `layer menu-wrap${opts.side ? ' side' : ''}` }, box);
  el.addEventListener('click', (e) => {
    if (e.target === el) close();
  });

  const selectable = (i) => items[i] && !items[i].header && !items[i].disabled && !items[i].static;

  function paint() {
    [...list.children].forEach((n, i) => n.classList.toggle('focus', i === cursor));
    list.children[cursor]?.scrollIntoView({ block: 'nearest' });
  }

  function render() {
    list.replaceChildren(...items.map((it, i) => {
      if (it.header) return h('div', { class: 'menu-header', text: it.label });
      const row = h('div', { class: `menu-item${it.danger ? ' danger' : ''}${it.disabled ? ' disabled' : ''}${it.static ? ' static' : ''}` },
        it.icon ? h('span', { class: 'mi-icon', html: icon(it.icon) }) : null,
        h('span', { class: 'mi-main' }, h('span', { class: 'mi-label', text: it.label }), it.sub ? h('span', { class: 'mi-sub', text: it.sub }) : null),
        it.right ? h('span', { class: 'mi-right', text: it.right }) : null);
      row.addEventListener('click', () => {
        cursor = i;
        choose();
      });
      row.addEventListener('mousemove', () => {
        if (cursor !== i && selectable(i)) {
          cursor = i;
          paint();
        }
      });
      return row;
    }));
    if (!items.length) list.append(h('div', { class: 'menu-empty', text: opts.empty || 'Nothing here' }));
    if (!selectable(cursor)) cursor = items.findIndex((_, i) => selectable(i));
    paint();
  }

  function move(dir) {
    if (!items.some((_, i) => selectable(i))) {
      list.scrollBy({ top: dir * 48, behavior: 'smooth' }); // read-only list (help): just scroll
      return;
    }
    const step = Math.sign(dir);
    const target = Math.max(0, Math.min(items.length - 1, cursor + dir));
    // nearest selectable row at/after the target, else back towards the cursor
    for (let i = target; i >= 0 && i < items.length; i += step) {
      if (selectable(i)) {
        cursor = i;
        return paint();
      }
    }
    for (let i = target - step; i !== cursor && i >= 0 && i < items.length; i -= step) {
      if (selectable(i)) {
        cursor = i;
        return paint();
      }
    }
  }

  function choose() {
    const it = items[cursor];
    if (!it || !selectable(cursor)) return;
    if (!it.keepOpen) close();
    it.action?.();
  }

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    app.popLayer(layer);
  }

  const layer = {
    el,
    onKey(e) {
      switch (e.key) {
        case 'ArrowUp': move(-1); break;
        case 'ArrowDown': move(1); break;
        case 'PageUp': case 'ChannelUp': move(-8); break;
        case 'PageDown': case 'ChannelDown': move(8); break;
        case 'Enter': choose(); break;
        case 'Escape': case 'Backspace': case 'GoBack': case 'ArrowLeft': close(); break;
        default:
          if (e.key === 'ArrowRight' && items[cursor]?.right) choose();
      }
      return true;
    },
    onClose() {
      closed = true;
      clearTimeout(timer);
      opts.onClose?.();
    },
  };

  function setItems(next) {
    items = next || [];
    cursor = 0;
    render();
  }

  if (opts.items && typeof opts.items.then === 'function') {
    list.append(h('div', { class: 'menu-empty' }, h('div', { class: 'spinner' })));
    opts.items.then((r) => !closed && setItems(r), (err) => {
      if (!closed) list.replaceChildren(h('div', { class: 'menu-empty', text: err.message || 'Could not load' }));
    });
  } else {
    setItems(opts.items);
  }
  if (opts.timeout) timer = setTimeout(close, opts.timeout);
  app.pushLayer(layer);
  return { close, setItems };
}
