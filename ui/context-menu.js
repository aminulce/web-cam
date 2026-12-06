/**
 * A right-click menu: items {label, run, hint?, disabled?, checked?, act?}, 'sep', or {heading}.
 * Arrow keys move, Enter runs, Esc / a click elsewhere / scrolling closes it. One menu at a time.
 */
import { el } from './dom.js';

let open = null;

export function closeContextMenu() { if (open) open(); }

export function openContextMenu(x, y, items, { label = 'Menu' } = {}) {
  closeContextMenu();
  const menu = el('div', { class: 'ctx-menu', role: 'menu', 'aria-label': label, 'data-role': 'context-menu', tabindex: '-1' });
  const ac = new AbortController(); const { signal } = ac;
  const close = () => { ac.abort(); menu.remove(); if (open === close) open = null; };
  open = close;
  for (const it of items) {
    if (!it) continue;
    if (it === 'sep') { if (menu.lastChild && menu.lastChild.tagName !== 'HR') menu.append(el('hr')); continue; }
    if (it.heading) { menu.append(el('div', { class: 'ctx-heading', text: it.heading })); continue; }
    const b = el('button', { type: 'button', role: it.checked === undefined ? 'menuitem' : 'menuitemcheckbox', 'data-menu': it.act || '', title: it.title || '' },
      el('span', { class: 'ctx-check', text: it.checked ? '✓' : '' }), el('span', { class: 'ctx-label', text: it.label }), el('span', { class: 'ctx-hint', text: it.hint || '' }));
    if (it.checked !== undefined) b.setAttribute('aria-checked', String(Boolean(it.checked)));
    if (it.disabled) b.disabled = true;
    b.addEventListener('click', () => { close(); it.run(); }, { signal });
    menu.append(b);
  }
  while (menu.lastChild && menu.lastChild.tagName === 'HR') menu.lastChild.remove();
  document.body.append(menu);
  // keep it on screen
  const r = menu.getBoundingClientRect(); const W = window.innerWidth; const H = window.innerHeight;
  menu.style.left = `${Math.max(4, Math.min(x, W - r.width - 4))}px`;
  menu.style.top = `${Math.max(4, y + r.height > H - 4 ? Math.max(4, y - r.height) : y)}px`;
  const buttons = () => [...menu.querySelectorAll('button:not(:disabled)')];
  const first = buttons()[0]; if (first) first.focus({ preventScroll: true }); else menu.focus();
  menu.addEventListener('keydown', (e) => {
    const list = buttons(); const i = list.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length]?.focus(); }
    else if (e.key === 'Home') { e.preventDefault(); list[0]?.focus(); }
    else if (e.key === 'End') { e.preventDefault(); list[list.length - 1]?.focus(); }
    else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); close(); }
  }, { signal });
  const outside = (e) => { if (!menu.contains(e.target)) close(); };
  setTimeout(() => {
    if (signal.aborted) return;
    document.addEventListener('pointerdown', outside, { signal, capture: true });
    document.addEventListener('contextmenu', (e) => { if (!menu.contains(e.target)) close(); }, { signal, capture: true });
    window.addEventListener('blur', close, { signal });
    window.addEventListener('resize', close, { signal });
    document.addEventListener('wheel', close, { signal, passive: true });
  }, 0);
  menu.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
  return { close, menu };
}
