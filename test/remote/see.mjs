/**
 * What somebody in front of the screen sees: which section, what is open on top of it, and above all what is
 * highlighted (`lit`). It runs in the interface, so it can't use anything from outside.
 */
export function see(app) {
  const inside = (r) => r.width > 0 && r.height > 0 && r.right > 1 && r.bottom > 1 && r.left < innerWidth - 1 && r.top < innerHeight - 1;
  const visible = (el) => !!el?.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && inside(el.getBoundingClientRect());
  const name = (el) => (el.getAttribute('aria-label') || el.innerText || el.placeholder || el.value || el.title || el.className || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 60);
  const lit = [];
  const layer = app.layers.at(-1);
  const active = document.activeElement;
  const box = (a) => (a.type === 'checkbox' || a.type === 'radio' ? `${a.checked ? '[x]' : '[ ]'} ${name(a.closest('label') || a)}` : `${a.tagName === 'BUTTON' ? 'button' : 'text box'} ${name(a)}`);

  const colour = (el) => getComputedStyle(el).backgroundColor;
  const bright = app.railOpen && colour(document.querySelector('.rail-item.cursor') || document.body);
  if (app.railOpen) for (const el of document.querySelectorAll('.rail-item.cursor')) lit.push(`menu: ${name(el)}`);
  const at = layer ? layer.el : document;
  for (const el of at?.querySelectorAll('.vg.focused .cursor, .focus, .on-groups .guide-group > span') || []) {
    if (!visible(el) || el.closest('#rail') || el.matches('.g-row')) continue; // (in the guide a programme is highlighted, not the line)
    if (el.matches('.on-groups .g-cell') && colour(el) !== colour(document.querySelector('.guide-group > span'))) continue; // grey, while the group's name is highlighted
    if (el !== active && el.contains(active)) continue; // (the frame around a text box)
    if (app.railOpen && colour(el) !== bright) continue; // the menu is open: the rest shows its place in grey
    lit.push(`${el.closest('.nav-item') ? 'section' : el.closest('.groups, .cho-groups, .guide-group') ? 'group' : el.closest('.channels, .cho-channels, .g-row') ? 'channel' : 'item'}: ${name(el)}`);
  }
  if (active && active !== document.body && !active.matches('.web-sink') && (at || document).contains(active) && !app.railOpen) {
    if (active.matches('webview, web-page')) lit.push('the website');
    else lit.push(`${visible(active) ? '' : '(NOT VISIBLE) '}${box(active)}`);
  }
  if (!layer && !app.railOpen && visible(document.querySelector('.web-cursor'))) lit.push('pointer');

  return {
    view: app.viewId,
    menu: app.railOpen, // the side menu ("burger menu")
    covered: !app.railOpen && document.querySelector('#rail').offsetWidth > 120, // it is not open, but wide all the same
    watching: app.tv.watching && app.layers.length === 1, // full screen, nothing over it
    layers: app.layers.length,
    on: { dialog: !!layer?.el?.querySelector('.dialog'), popup: !!layer?.el?.querySelector('.menu'), list: !!layer?.el?.matches('.ch-overlay') },
    channel: app.tv.current?.name || '',
    lit: [...new Set(lit)],
    toast: [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent).join(' | '),
  };
}
