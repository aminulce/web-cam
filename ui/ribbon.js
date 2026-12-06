/**
 * Ribbon interface (in the style of Word / AutoCAD): a File menu, tabs with labelled command groups, a quick access toolbar,
 * collapsible side panels that follow the active tab, and drafting toggles in the status bar.
 *
 * The panels build their own controls as before; this module MOVES those controls into the ribbon slots declared in index.html
 * (data-take) so every handler, id and data attribute keeps working. Other ribbon buttons forward to an existing control
 * (data-proxy), open a side panel (data-open) or run a small command (data-cmd).
 */
import { applyIcons } from './icons.js';

const KEY = 'cam.ribbon';
const load = () => { try { return JSON.parse(window.localStorage.getItem(KEY)) || {}; } catch { return {}; } };
const save = (v) => { try { window.localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* not persisted */ } };

/**
 * Panels: Job setup stays in the side bar; every other panel is a floating window that opens only from its ribbon button.
 * The Text window opens by itself while the Text tool places or edits text.
 */
const PANELS = {
  job: { sel: '#side-top > .panel', dock: true },
  text: { sel: 'section[aria-label="Text"]', auto: true },
  transform: { sel: 'section[aria-label="Transform"]' },
  shapes: { sel: '#side-bottom > .panel' },
  array: { sel: 'section[aria-label="Array"]' },
  models: { sel: '#models-panel', empty: 'No 3D models yet: use 3D model (Home tab or File menu) to import one.' },
  tools: { sel: '#tools-panel' },
  ops: { sel: '#ops-panel' },
  post: { sel: '.post-panel' },
};
const TABS = ['home', 'draw', 'modify', 'toolpaths', 'view'];

/** Icons for controls that the panels create (matched by data-tool / data-act / data-action). */
const ICON_FOR = {
  select: 'select', hand: 'hand', move: 'move', rotate: 'rotate', scale: 'scale', mirror: 'mirror', node: 'node',
  line: 'line', polyline: 'polyline', rect: 'rect', circle: 'circle', ellipse: 'ellipse', arc: 'arc', bezier: 'bezier', polygon: 'polygon', text: 'text',
  duplicate: 'duplicate', delete: 'delete', group: 'group', ungroup: 'ungroup', 'break-apart': 'breakapart',
  'shapes-union': 'union', 'shapes-subtract': 'subtract', 'shapes-intersect': 'intersect', 'offset-out': 'offsetout', 'offset-in': 'offsetin',
  'align-left': 'align-left', 'align-hcenter': 'align-hcenter', 'align-right': 'align-right', 'align-top': 'align-top', 'align-vcenter': 'align-vcenter', 'align-bottom': 'align-bottom',
  'dist-x': 'dist-x', 'dist-y': 'dist-y', 'zoom-in': 'zoomin', 'zoom-out': 'zoomout', 'fit-selection': 'fitsel', 'rot-view-ccw': 'rotl', 'rot-view-cw': 'rotr', 'rot-view-reset': 'rot0',
};
/** Shorter labels where a panel's text is too long for a ribbon button. */
const LABEL_FOR = { 'fit-selection': 'Fit selection', 'zoom-in': 'Zoom in', 'zoom-out': 'Zoom out', 'rot-view-ccw': 'Rotate −15°', 'rot-view-cw': 'Rotate +15°', 'rot-view-reset': 'Reset rotation', 'offset-out': 'Outside', 'offset-in': 'Inside', 'dist-x': 'Horizontally', 'dist-y': 'Vertically', 'align-hcenter': 'Centre', 'align-vcenter': 'Middle', hand: 'Pan' };

export function createRibbon({ store, getSelection, setSelection, say = () => {}, onLayout = () => {}, commands = {}, signal }) {
  const on = (t, ev, fn, o = {}) => t.addEventListener(ev, fn, { signal, ...o });
  const $ = (s, r = document) => r.querySelector(s);
  const ribbon = $('#ribbon');
  const prefs = { tab: 'home', collapsed: false, palette: true, closed: {}, win: {}, ...load() };
  if (!prefs.win || typeof prefs.win !== 'object') prefs.win = {};
  const persist = () => save(prefs);

  // ---- move the panels' controls into the ribbon and the status bar
  const sources = new Set();
  for (const slot of document.querySelectorAll('.rb-slot[data-take]')) {
    const size = slot.dataset.size; const keep = 'keep' in slot.dataset; const needsSel = 'needsSel' in slot.dataset;
    const nodes = [];
    for (let sel of slot.dataset.take.split('|')) {
      const parent = sel.startsWith('^'); if (parent) sel = sel.slice(1);
      let n = [...document.querySelectorAll(sel)].find((x) => !ribbon.contains(x) && !slot.contains(x));
      if (!n) continue;
      if (parent) n = n.closest('label') || n.parentElement;
      const panel = n.closest('.panel'); if (panel) sources.add(panel);
      const id = n.dataset.tool || n.dataset.act || n.dataset.action;
      if (size) {
        n.classList.add('rb-btn', size === 'big' ? 'rb-big' : 'rb-small');
        if (id && ICON_FOR[id] && !n.dataset.icon) n.dataset.icon = ICON_FOR[id];
        if (id && LABEL_FOR[id]) { const kbd = n.querySelector('kbd'); n.replaceChildren(document.createTextNode(LABEL_FOR[id])); if (kbd) n.append(kbd); n.setAttribute('aria-label', LABEL_FOR[id]); }
        for (const sp of n.querySelectorAll(':scope > span')) sp.classList.add('rb-text');
      }
      if (needsSel) n.dataset.needsSel = '';
      n.disabled = false;
      nodes.push(n);
    }
    if (keep) slot.replaceChildren(...nodes); else slot.replaceWith(...nodes);
  }
  // tidy what the moves left behind: empty rows, labels whose field moved away, the emptied Arrange panel, the old tool strip
  for (const p of sources) {
    for (const lab of p.querySelectorAll('label[for]')) if (!p.querySelector(`#${CSS.escape(lab.htmlFor)}`) && document.getElementById(lab.htmlFor)) lab.remove();
    for (const row of p.querySelectorAll('.btn-row, .with-unit')) if (!row.querySelector('button, input, select')) row.remove();
  }
  const arrange = $('section[aria-label="Arrange"]'); if (arrange) arrange.classList.add('hidden');
  const strip = $('#toolbar'); if (strip) strip.hidden = true;
  const optbar = $('#optbar'); if (optbar) for (const g of optbar.querySelectorAll('.opt-group')) g.hidden = true;
  applyIcons(document.body);

  // ---- Job setup in the side bar; the other panels are windows that stack in a dock on the right.
  // A window opens from its ribbon button (newest on top), folds to its title bar when the title is clicked, and closes with ×.
  const panels = {};
  const dock = $('#windows');
  const foldable = (p, h, key, isClosed) => {
    h.tabIndex = 0; h.setAttribute('role', 'button');
    const set = (c) => { p.classList.toggle('collapsed', c); h.setAttribute('aria-expanded', String(!c)); prefs.closed[key] = c; };
    set(isClosed);
    const flip = (e) => { if (e.target.closest('.win-close')) return; set(!p.classList.contains('collapsed')); persist(); };
    on(h, 'click', flip);
    on(h, 'keydown', (e) => { if (e.target === h && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); flip(e); } });
  };
  for (const [key, def] of Object.entries(PANELS)) {
    const p = $(def.sel); if (!p) continue;
    panels[key] = p; p.dataset.panel = key;
    const h = p.querySelector(':scope > h2'); if (!h) continue;
    h.classList.add('pal-head');
    if (def.dock) { foldable(p, h, key, Boolean(prefs.closed[key])); continue; }
    p.classList.add('win'); p.setAttribute('role', 'region'); p.setAttribute('aria-label', h.textContent);
    h.classList.add('win-title');
    const label = document.createElement('span'); label.className = 'win-name'; label.append(...h.childNodes); h.append(label);
    if (!def.auto) {
      p.classList.add('win-closed');
      const close = document.createElement('button');
      close.type = 'button'; close.className = 'win-close'; close.textContent = '×'; close.title = 'Close'; close.setAttribute('aria-label', `Close ${label.textContent}`);
      h.append(close);
      on(close, 'click', () => closeWindow(key, true));
    }
    foldable(p, h, key, false);
    if (def.auto) dock.prepend(p); else dock.append(p);
  }
  const isOpen = (key) => Boolean(panels[key]) && !panels[key].classList.contains('win-closed');
  function syncButtons() {
    for (const b of document.querySelectorAll('[data-open]')) if (!b.dataset.proxy && b.dataset.open !== 'job') b.setAttribute('aria-pressed', String(isOpen(b.dataset.open)));
    prefs.open = Object.keys(panels).filter((k) => !PANELS[k].dock && !PANELS[k].auto && isOpen(k)); persist();
    onLayout();
  }
  function openPanel(key, quiet = false) {
    const p = panels[key]; if (!p) return;
    if (PANELS[key].dock) {
      setPalette(true);
      p.classList.remove('collapsed'); p.querySelector(':scope > h2')?.setAttribute('aria-expanded', 'true'); prefs.closed[key] = false; persist();
    } else {
      if (!isOpen(key)) { p.classList.remove('win-closed'); const textWin = panels.text; dock.insertBefore(p, textWin && textWin.parentNode === dock ? textWin.nextSibling : dock.firstChild); }
      p.classList.remove('collapsed'); p.querySelector(':scope > h2')?.setAttribute('aria-expanded', 'true');
      if (p.hidden && PANELS[key].empty) say(PANELS[key].empty);
    }
    if (!quiet) { p.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); p.classList.remove('flash'); void p.offsetWidth; p.classList.add('flash'); }
    syncButtons();
  }
  function closeWindow(key, refocus = false) {
    const p = panels[key]; if (!p || PANELS[key].dock || PANELS[key].auto) return;
    p.classList.add('win-closed'); syncButtons();
    if (refocus) document.querySelector(`[data-open="${key}"]:not([data-proxy])`)?.focus();
  }


  // ---- tabs
  const tabs = [...ribbon.querySelectorAll('[role=tab]')];
  const bodies = [...ribbon.querySelectorAll('.rb-panel')];
  function selectTab(name, focus = false) {
    if (!TABS.includes(name)) name = 'home';
    prefs.tab = name; persist();
    for (const t of tabs) { const sel = t.dataset.tab === name; t.setAttribute('aria-selected', String(sel)); t.tabIndex = sel ? 0 : -1; if (sel && focus) t.focus(); }
    for (const b of bodies) b.hidden = b.dataset.tab !== name;
    if (prefs.collapsed) setCollapsed(false);
    onLayout();
  }
  for (const t of tabs) {
    on(t, 'click', () => selectTab(t.dataset.tab));
    on(t, 'dblclick', () => setCollapsed(!prefs.collapsed));
    on(t, 'keydown', (e) => {
      const i = tabs.indexOf(t);
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); selectTab(tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length].dataset.tab, true); }
      else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); selectTab(tabs[e.key === 'Home' ? 0 : tabs.length - 1].dataset.tab, true); }
    });
  }
  const collapseBtn = $('#ribbon-collapse');
  function setCollapsed(c) {
    prefs.collapsed = c; persist();
    document.body.classList.toggle('ribbon-collapsed', c);
    collapseBtn.setAttribute('aria-expanded', String(!c));
    collapseBtn.setAttribute('aria-label', c ? 'Expand the ribbon' : 'Collapse the ribbon');
    collapseBtn.title = c ? 'Expand the ribbon' : 'Collapse the ribbon (double-click a tab also toggles it)';
    onLayout();
  }
  on(collapseBtn, 'click', () => setCollapsed(!prefs.collapsed));

  // ---- side panel visibility (wide screens hide it; narrow screens open it over the canvas)
  const narrow = () => window.matchMedia('(max-width: 900px)').matches;
  const paletteBtn = $('#panels-toggle');
  function setPalette(show) {
    if (narrow()) document.body.classList.toggle('panels-open', show);
    else { prefs.palette = show; persist(); document.body.classList.toggle('palette-hidden', !show); }
    paletteBtn.setAttribute('aria-expanded', String(show)); paletteBtn.setAttribute('aria-pressed', String(show));
    onLayout();
  }
  on(paletteBtn, 'click', () => setPalette(narrow() ? !document.body.classList.contains('panels-open') : !prefs.palette));

  // ---- File menu
  const fileBtn = $('#file-menu-btn'); const menu = $('#file-menu');
  const items = () => [...menu.querySelectorAll('[role=menuitem]:not(:disabled)')];
  function openMenu(focusFirst) { menu.hidden = false; fileBtn.setAttribute('aria-expanded', 'true'); if (focusFirst) items()[0]?.focus(); }
  function closeMenu(refocus) { if (menu.hidden) return; menu.hidden = true; fileBtn.setAttribute('aria-expanded', 'false'); if (refocus) fileBtn.focus(); }
  on(fileBtn, 'click', () => (menu.hidden ? openMenu(false) : closeMenu(false)));
  on(fileBtn, 'keydown', (e) => { if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openMenu(true); } });
  on(menu, 'keydown', (e) => {
    const list = items(); const i = list.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(true); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
    else if (e.key === 'Tab') closeMenu(false);
  });
  on(menu, 'click', (e) => { if (e.target.closest('[role=menuitem]')) closeMenu(false); });
  on(document, 'pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target) && !fileBtn.contains(e.target)) closeMenu(false); });

  // ---- forwarding buttons and commands
  const COMMANDS = {
    'select-all': () => setSelection(store.getState().shapes.filter((s) => !s.hidden && !s.locked).map((s) => s.id)),
    toolpaths: () => selectTab('toolpaths'),
    'close-windows': () => { for (const k of Object.keys(panels)) closeWindow(k); },
    ...commands,
  };
  on(document, 'click', (e) => {
    const b = e.target.closest('[data-proxy], [data-open], [data-cmd]');
    if (!b || b.disabled) return;
    if (b.dataset.open) { const k = b.dataset.open; if (!b.dataset.proxy && k !== 'job' && isOpen(k)) closeWindow(k); else openPanel(k); }
    if (b.dataset.proxy) { const t = [...document.querySelectorAll(b.dataset.proxy)].find((x) => x !== b); if (t) t.click(); }
    if (b.dataset.cmd && COMMANDS[b.dataset.cmd]) COMMANDS[b.dataset.cmd]();
  });

  // ---- initial state
  setCollapsed(Boolean(prefs.collapsed));
  selectTab(prefs.tab);
  if (!narrow()) setPalette(prefs.palette !== false); else paletteBtn.setAttribute('aria-expanded', 'false');

  /** Called after every state change: commands that need a selection are greyed out without one. */
  function update() {
    const has = getSelection().length > 0;
    for (const b of document.querySelectorAll('[data-needs-sel]')) if ('disabled' in b) b.disabled = !has;
    const t = document.querySelector('#save'); const q = ribbon.querySelector('[data-proxy="#save"]');
    if (t && q) q.classList.toggle('attention', store.isDirty());
  }
  for (const k of Array.isArray(prefs.open) ? prefs.open.slice().reverse() : []) if (panels[k]) openPanel(k, true);
  syncButtons();
  return { update, selectTab, openPanel, closeWindow, isOpen, setCollapsed, get tab() { return prefs.tab; } };
}
