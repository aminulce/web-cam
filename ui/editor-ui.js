/** Assembles the 2D design editor: canvas, tool palette, option bar, side panels, shortcuts and help. */
import { el } from './dom.js';
import { createEditorCanvas } from './editor-canvas.js';
import { createEditorPanels } from './editor-panels.js';
import { createDynamicInput } from './dynamic-input.js';
import { createTabEditor } from './tab-editor.js';
import { createTools, TOOL_DEFS } from './editor/index.js';
import { hitShape, hitShapesAll } from '../design/hit.js';
import { openContextMenu, closeContextMenu } from './context-menu.js';
import { shapesOf, pickable, expandIds, run } from './editor/helpers.js';
import { translate } from '../design/matrix.js';

export const TOOL_LABELS = {
  select: 'Select', move: 'Move', rotate: 'Rotate', scale: 'Scale', mirror: 'Mirror', node: 'Nodes',
  line: 'Line', polyline: 'Polyline', rect: 'Rectangle', circle: 'Circle', ellipse: 'Ellipse', arc: 'Arc', bezier: 'Bezier', polygon: 'Polygon', text: 'Text',
};

/** Single source of truth for the help overlay and for duplicate-key tests. */
export const SHORTCUTS = [
  ...TOOL_DEFS.map((d) => ({ keys: d.key.toUpperCase(), what: `${TOOL_LABELS[d.id]} tool`, group: 'Tools' })),
  { keys: 'H', what: 'Hand (pan) tool', group: 'Tools' },
  { keys: 'Space + drag', what: 'Pan while held', group: 'View' },
  { keys: 'Middle / right drag', what: 'Pan (a right click without dragging opens the menu)', group: 'View' },
  { keys: 'Wheel', what: 'Zoom at the cursor', group: 'View' },
  { keys: 'Alt + wheel', what: 'Rotate the view', group: 'View' },
  { keys: '[  ]', what: 'Rotate the view by 15°', group: 'View' },
  { keys: '0', what: 'Reset view rotation', group: 'View' },
  { keys: '+  −', what: 'Zoom in / out', group: 'View' },
  { keys: 'F', what: 'Fit everything', group: 'View' },
  { keys: 'Shift+F', what: 'Zoom to selection', group: 'View' },
  { keys: 'Q', what: 'Snap to grid on/off', group: 'Snapping' },
  { keys: 'W', what: 'Snap to nodes and midpoints on/off', group: 'Snapping' },
  { keys: 'D', what: 'Show grid on/off', group: 'Snapping' },
  { keys: 'K', what: 'Show dimensions of the selection on/off', group: 'Snapping' },
  { keys: 'Shift (drawing)', what: 'Constrain angle / keep proportions', group: 'Drawing' },
  { keys: 'Alt (drawing)', what: 'Draw from centre; Alt on move/mirror keeps a copy', group: 'Drawing' },
  { keys: 'Digits (while drawing)', what: 'Type exact length/angle, width/height or radius; Tab = next box, Enter = commit', group: 'Drawing' },
  { keys: 'Enter', what: 'Finish polyline / Bezier', group: 'Drawing' },
  { keys: 'Backspace', what: 'Remove last point while drawing', group: 'Drawing' },
  { keys: 'Esc', what: 'Cancel, then back to Select, then clear selection', group: 'Drawing' },
  { keys: 'Ctrl+Z / Ctrl+Y', what: 'Undo / redo (Ctrl+Shift+Z also redoes)', group: 'Edit' },
  { keys: 'Ctrl+A', what: 'Select all (all nodes in the Nodes tool)', group: 'Edit' },
  { keys: 'Ctrl+D', what: 'Duplicate', group: 'Edit' },
  { keys: 'Ctrl+G / Ctrl+Shift+G', what: 'Group / ungroup', group: 'Edit' },
  { keys: 'Delete', what: 'Delete the selection (nodes in the Nodes tool)', group: 'Edit' },
  { keys: 'Arrow keys', what: 'Nudge by the grid (Shift = ×10)', group: 'Edit' },
  { keys: 'Alt + click', what: 'Pick the shape below the one on top (again for the next)', group: 'Edit' },
  { keys: 'Right-click', what: 'Menu: order, hide, lock, toolpaths …; while drawing: finish or cancel', group: 'Edit' },
  { keys: '?', what: 'This help', group: 'Help' },
];

const SETTINGS_KEY = 'cam.editor';
const loadSettings = () => { try { return JSON.parse(window.localStorage.getItem(SETTINGS_KEY)) || {}; } catch { return {}; } };
const saveSettings = (s) => { try { window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* not persisted */ } };

export function createEditor({ store, canvas, toolbar, optbar, sidePanel, hintEl, coordsEl, helpButton, getSelection, setSelection, say, getOverlays, getImageOverlays = () => [], getModelSelection = () => null, setModelSelection = () => {} }) {
  const ac = new AbortController();
  const { signal } = ac;
  const on = (node, type, fn, opts) => node.addEventListener(type, fn, { signal, ...opts });

  const saved = loadSettings();
  const defaultGrid = () => (store.getState().job.units === 'in' ? 0.5 : 10);
  const settings = { snapGrid: saved.snapGrid ?? true, snapObjects: saved.snapObjects ?? true, snapCenters: saved.snapCenters ?? false, showGrid: saved.showGrid ?? true, showDims: saved.showDims ?? true, gridSize: defaultGrid() };
  let lastUnits = store.getState().job.units;
  const persist = () => saveSettings({ snapGrid: settings.snapGrid, snapObjects: settings.snapObjects, snapCenters: settings.snapCenters, showGrid: settings.showGrid, showDims: settings.showDims });

  let toolId = 'select';
  let tools = null; let panels = null; let cv = null; let dynIn = null; let tabEd = null;
  const options = { sides: 6, star: false, starRatio: 0.5 };

  const ctx = {
    store, options,
    getSelection, setSelection, getModelSelection, setModelSelection,
    wpp: () => (cv ? cv.wpp() : 1),
    gridSize: () => (settings.snapGrid ? cv.effectiveGrid() : null),
    snap: (p, o) => cv.snap(p, o || {}),
    say,
    setTool: (id) => setTool(id),
    requestText: (r) => { if (toolId !== 'text') setTool('text'); panels.requestText(r); },
    hitShape: (p) => hitShape(pickable(ctx), p, 6 * ctx.wpp()),
  };
  tools = createTools(ctx);

  const zoomLabel = el('span', { class: 'zoom-label', 'aria-label': 'Zoom and rotation' });

  // ---------- canvas ----------
  cv = createEditorCanvas(canvas, {
    store, getSelection,
    getTool: () => tools[toolId],
    getExtraPreview: () => panels && panels.getPreview(),
    getOverlays, getImageOverlays, getModelSelection, getSettings: () => settings,
    isHandTool: () => toolId === 'hand',
    afterDraw: () => { if (dynIn) dynIn.update(); },
    onTabClick: (opId, at) => { if (tabEd) tabEd.open(opId, at); },
    onContextMenu: (ev, cx, cy) => showMenu(ev, cx, cy),
    onPointer: (ev) => { const u = store.getState().job.units; coordsEl.textContent = `X ${ev.x.toFixed(2)}  Y ${ev.y.toFixed(2)} ${u}`; },
    onView: (v) => { zoomLabel.textContent = `${Math.round(v.scale * 100) / 100}× · ${((v.rot * 180 / Math.PI) % 360).toFixed(0)}°`; },
  });
  dynIn = createDynamicInput({ host: canvas.parentElement, canvas, getTool: () => tools[toolId], getView: () => cv.getView(), getUnits: () => store.getState().job.units, requestDraw: () => cv.draw(), say, signal });
  tabEd = createTabEditor({ host: canvas.parentElement, canvas, store, say, requestDraw: () => cv.draw(), signal });
  panels = createEditorPanels({ store, container: sidePanel, getSelection, setSelection, say, requestDraw: () => cv.draw(), ctx, signal });

  // ---------- palette ----------
  const buttons = new Map();
  const mkTool = (id, label, key) => {
    const b = el('button', { type: 'button', class: 'tool-btn', 'data-tool': id, 'aria-pressed': 'false', title: `${label} (${key.toUpperCase()})` }, el('span', { text: label }), el('kbd', { text: key.toUpperCase() }));
    on(b, 'click', () => setTool(id));
    buttons.set(id, b);
    return b;
  };
  const group = (...nodes) => el('div', { class: 'tool-group', role: 'group' }, ...nodes);
  const D = (id) => TOOL_DEFS.find((d) => d.id === id);
  const t = (id) => mkTool(id, TOOL_LABELS[id], D(id).key);
  toolbar.replaceChildren(
    group(t('select'), mkTool('hand', 'Pan', 'h')),
    group(t('move'), t('rotate'), t('scale'), t('mirror'), t('node')),
    group(t('line'), t('polyline'), t('rect'), t('circle'), t('ellipse'), t('arc'), t('bezier'), t('polygon'), t('text')),
  );

  // ---------- option bar ----------
  const toggle = (label, key, title) => {
    const cb = el('input', { type: 'checkbox', checked: settings[key] || undefined, 'data-setting': key });
    on(cb, 'change', () => { settings[key] = cb.checked; persist(); cv.draw(); });
    return { node: el('label', { class: 'chk', title }, cb, ` ${label}`), cb, key };
  };
  const toggles = [toggle('Grid snap', 'snapGrid', 'Snap to the grid (Q)'), toggle('Object snap', 'snapObjects', 'Snap to nodes and midpoints (W)'), toggle('Centres', 'snapCenters', 'Snap to object centres'), toggle('Show grid', 'showGrid', 'Show the grid (D)'), toggle('Dimensions', 'showDims', 'Show dimensions of the selection (K)')];
  const gridInput = el('input', { type: 'text', inputmode: 'decimal', value: String(settings.gridSize), 'aria-label': 'Grid spacing', class: 'tiny', 'data-setting': 'gridSize' });
  on(gridInput, 'change', () => {
    const v = Number(gridInput.value.replace(',', '.'));
    if (Number.isFinite(v) && v > 0 && v < 1e6) { settings.gridSize = v; gridInput.setAttribute('aria-invalid', 'false'); cv.draw(); } else { gridInput.setAttribute('aria-invalid', 'true'); say('Grid spacing must be a number greater than zero.', true); }
  });
  on(gridInput, 'blur', () => { gridInput.value = String(settings.gridSize); gridInput.setAttribute('aria-invalid', 'false'); });
  const vbtn = (text, title, fn, extra = {}) => { const b = el('button', { type: 'button', text, title, 'aria-label': title, ...extra }); on(b, 'click', fn); return b; };

  const toolOpts = el('div', { class: 'tool-opts' });
  const sidesIn = el('input', { type: 'text', inputmode: 'numeric', value: '6', class: 'tiny', 'aria-label': 'Polygon sides' });
  const starCb = el('input', { type: 'checkbox' });
  const ratioIn = el('input', { type: 'text', inputmode: 'decimal', value: '0.5', class: 'tiny', 'aria-label': 'Star depth' });
  on(sidesIn, 'change', () => { const v = Number(sidesIn.value); if (Number.isInteger(v) && v >= 3 && v <= 100) { options.sides = v; sidesIn.setAttribute('aria-invalid', 'false'); } else { sidesIn.setAttribute('aria-invalid', 'true'); say('Sides must be a whole number from 3 to 100.', true); } });
  on(starCb, 'change', () => { options.star = starCb.checked; });
  on(ratioIn, 'change', () => { const v = Number(ratioIn.value); if (v > 0.05 && v < 1) { options.starRatio = v; ratioIn.setAttribute('aria-invalid', 'false'); } else { ratioIn.setAttribute('aria-invalid', 'true'); say('Star depth must be between 0.05 and 1.', true); } });
  const NODE_OPS = [['delete', 'Delete'], ['line', 'To line'], ['curve', 'To curve'], ['smooth', 'Smooth'], ['cusp', 'Corner'], ['symmetric', 'Symmetric'], ['close', 'Close'], ['break', 'Break'], ['join', 'Join ends'], ['reverse', 'Reverse']];
  const cancelBtn = el('button', { type: 'button', text: '✕ Cancel', class: 'tool-cancel', 'data-act': 'tool-cancel', title: 'Cancel the drawing, or go back to the Select tool (Esc, or right-click)' });
  on(cancelBtn, 'click', () => cancelDrawing());
  function renderToolOpts() {
    const kids = [];
    if (toolId !== 'select') kids.push(cancelBtn);
    if (toolId === 'polygon') kids.push(el('label', { class: 'chk' }, 'Sides ', sidesIn), el('label', { class: 'chk' }, starCb, ' Star'), el('label', { class: 'chk' }, 'Depth ', ratioIn));
    if (toolId === 'node') for (const [op, text] of NODE_OPS) { const b = el('button', { type: 'button', text, 'data-node-op': op }); on(b, 'click', () => { tools.node.apply(op); cv.draw(); }); kids.push(b); }
    toolOpts.replaceChildren(...kids);
  }

  optbar.replaceChildren(
    el('div', { class: 'opt-group' }, vbtn('−', 'Zoom out', () => cv.zoomBy(1 / 1.25), { 'data-act': 'zoom-out' }), vbtn('+', 'Zoom in', () => cv.zoomBy(1.25), { 'data-act': 'zoom-in' }), vbtn('Fit', 'Fit everything (F)', () => cv.fit(), { 'data-act': 'fit-view' }), vbtn('Fit sel.', 'Zoom to the selection (Shift+F)', () => cv.fitSelection(), { 'data-act': 'fit-selection' }),
      vbtn('⟲', 'Rotate view −15° ([)', () => cv.rotateBy(-Math.PI / 12), { 'data-act': 'rot-view-ccw' }), vbtn('⟳', 'Rotate view +15° (])', () => cv.rotateBy(Math.PI / 12), { 'data-act': 'rot-view-cw' }), vbtn('0°', 'Reset view rotation (0)', () => cv.resetRotation(), { 'data-act': 'rot-view-reset' }), zoomLabel),
    el('div', { class: 'opt-group' }, ...toggles.map((x) => x.node), el('label', { class: 'chk' }, 'Grid ', gridInput)),
    toolOpts,
  );

  // ---------- tools ----------
  function setTool(id) {
    if (id !== 'hand' && !tools[id]) return;
    if (tools[toolId] && toolId !== id) tools[toolId].cancel();
    toolId = id;
    for (const [k, b] of buttons) b.setAttribute('aria-pressed', String(k === id));
    canvas.style.cursor = id === 'hand' ? 'grab' : '';
    canvas.dataset.tool = id;
    hintEl.textContent = id === 'hand' ? 'Drag to pan the view. Wheel zooms, Alt+wheel rotates.' : tools[id].hint;
    if (id !== 'text') panels.closeText();
    renderToolOpts();
    cv.draw();
  }

  // ---------- right-click menu ----------
  const ribbonCmd = (sel) => () => { const b = document.querySelector(`.rb-btn[data-proxy="${sel}"]`) || document.querySelector(sel); if (b) b.click(); };
  const clickAct = (act) => () => { document.querySelector(`[data-act="${act}"]`)?.click(); };
  const layer = (action, done) => () => { const ids = expandIds(ctx, getSelection()); if (ids.length && run(ctx, { ...action, ids })) { if (done) done(ids); say(LAYER_SAID[action.type === 'shapes/reorder' ? action.to : action.hidden ? 'hide' : action.locked ? 'lock' : action.locked === false ? 'unlock' : 'show'](ids.length)); } };
  const LAYER_SAID = {
    front: (n) => `Brought ${n} shape(s) to the front.`, back: (n) => `Sent ${n} shape(s) to the back.`, forward: (n) => `Brought ${n} shape(s) forward.`, backward: (n) => `Sent ${n} shape(s) backward.`,
    hide: (n) => `Hid ${n} shape(s). They are still cut; show them again from the right-click menu or the Shapes window.`, show: (n) => `Showed ${n} shape(s).`,
    lock: (n) => `Locked ${n} shape(s): they can no longer be picked on the drawing (unlock from the right-click menu or the Shapes window).`, unlock: (n) => `Unlocked ${n} shape(s).`,
  };
  function cancelDrawing() { const t = tools[toolId]; if (t && t.active) { t.cancel(); say('Cancelled.'); } else if (toolId !== 'select') { setTool('select'); say('Back to the Select tool.'); } cv.draw(); }
  function showMenu(ev, cx, cy) {
    const tool = tools[toolId];
    const all = shapesOf(ctx);
    const hidden = all.filter((x) => x.hidden); const locked = all.filter((x) => x.locked);
    // while drawing, the menu is about the drawing
    if (tool && tool.active && toolId !== 'select') {
      const multi = toolId === 'polyline' || toolId === 'bezier';
      openContextMenu(cx, cy, [
        multi ? { label: 'Finish', hint: 'Enter', act: 'finish-drawing', run: () => { tool.key({ key: 'Enter', shift: false, alt: false, ctrl: false }); cv.draw(); } } : null,
        multi ? { label: 'Undo last point', hint: 'Backspace', act: 'undo-point', run: () => { tool.key({ key: 'Backspace', shift: false, alt: false, ctrl: false }); cv.draw(); } } : null,
        { label: 'Cancel drawing', hint: 'Esc', act: 'cancel-drawing', run: () => { tool.cancel(); cv.draw(); say('Cancelled.'); } },
        { label: 'Back to Select tool', hint: 'Esc Esc', act: 'tool-select', run: () => { tool.cancel(); setTool('select'); } },
      ], { label: 'Drawing' });
      return;
    }
    if (tool && tool.active) tool.cancel();
    // right-click on a shape that is not selected selects it (like a left click)
    const under = ev.keyboard ? [] : hitShapesAll(pickable(ctx), ev, 6 * ctx.wpp());
    if (under.length && !getSelection().includes(under[0].id)) setSelection(expandIds(ctx, [under[0].id]));
    const sel = getSelection(); const has = sel.length > 0;
    const selShapes = all.filter((x) => sel.includes(x.id));
    const one = selShapes.length === 1 ? selShapes[0] : null;
    const grouped = selShapes.some((x) => x.group);
    const items = [];
    if (toolId !== 'select') items.push({ label: 'Back to Select tool', hint: 'Esc', act: 'tool-select', run: () => setTool('select') }, 'sep');
    if (has) {
      items.push(
        one && one.kind === 'text' ? { label: 'Edit text…', act: 'edit-text', run: () => ctx.requestText({ shapeId: one.id }) } : null,
        one && one.kind !== 'text' ? { label: 'Edit nodes', hint: 'N', act: 'edit-nodes', run: () => setTool('node') } : null,
        { label: 'Duplicate', hint: 'Ctrl+D', act: 'duplicate', run: clickAct('duplicate') },
        { label: 'Delete', hint: 'Del', act: 'delete', run: () => { run(ctx, { type: 'shapes/remove', ids: expandIds(ctx, getSelection()) }); setSelection([]); } },
        sel.length > 1 && !(grouped && new Set(selShapes.map((x) => x.group)).size === 1 && selShapes.every((x) => x.group)) ? { label: 'Group', hint: 'Ctrl+G', act: 'group', run: clickAct('group') } : null,
        grouped ? { label: 'Ungroup', hint: 'Ctrl+Shift+G', act: 'ungroup', run: clickAct('ungroup') } : null,
        { label: 'Break apart', act: 'break-apart', run: clickAct('break-apart') },
        'sep',
        { heading: 'Order' },
        { label: 'Bring to front', act: 'order-front', run: layer({ type: 'shapes/reorder', to: 'front' }) },
        { label: 'Bring forward', act: 'order-forward', run: layer({ type: 'shapes/reorder', to: 'forward' }) },
        { label: 'Send backward', act: 'order-backward', run: layer({ type: 'shapes/reorder', to: 'backward' }) },
        { label: 'Send to back', act: 'order-back', run: layer({ type: 'shapes/reorder', to: 'back' }) },
        { label: 'Hide', act: 'hide', run: layer({ type: 'shapes/setFlags', hidden: true }, () => setSelection([])) },
        { label: 'Lock', act: 'lock', run: layer({ type: 'shapes/setFlags', locked: true }, () => setSelection([])) },
        'sep',
        { heading: 'Toolpath' },
        ...[['profile', 'Profile'], ['pocket', 'Pocket'], ['vcarve', 'V-carve'], ['engrave', 'Engrave'], ['drill', 'Drill']].map(([t, l]) => ({ label: l, act: `menu-add-${t}`, run: ribbonCmd(`[data-action=add-${t}]`) })),
        'sep',
        { label: 'Nest on the material', act: 'menu-nest', title: 'Pack the selected parts onto the material', run: ribbonCmd('[data-act=nest]') },
        { label: 'Zoom to selection', hint: 'Shift+F', act: 'fit-selection', run: () => cv.fitSelection() },
      );
    } else {
      items.push(
        { label: 'Select all', hint: 'Ctrl+A', act: 'select-all', disabled: !pickable(ctx).length, run: () => setSelection(pickable(ctx).map((x) => x.id)) },
        { label: 'Fit view', hint: 'F', act: 'fit-view', run: () => cv.fit() },
      );
    }
    // shapes stacked under the cursor: pick any of them
    if (under.length > 1) items.push('sep', { heading: 'Shapes here (top first)' }, ...under.slice(0, 10).map((x) => ({ label: x.name, act: 'pick-under', checked: getSelection().includes(x.id), run: () => setSelection(expandIds(ctx, [x.id])) })));
    if (hidden.length || locked.length) {
      items.push('sep',
        hidden.length ? { label: `Show all hidden (${hidden.length})`, act: 'show-all', run: () => { if (run(ctx, { type: 'shapes/setFlags', ids: hidden.map((x) => x.id), hidden: false })) say(LAYER_SAID.show(hidden.length)); } } : null,
        locked.length ? { label: `Unlock all (${locked.length})`, act: 'unlock-all', run: () => { if (run(ctx, { type: 'shapes/setFlags', ids: locked.map((x) => x.id), locked: false })) say(LAYER_SAID.unlock(locked.length)); } } : null);
    }
    openContextMenu(cx, cy, items, { label: has ? 'Selection' : 'Drawing' });
    cv.draw();
  }

  // ---------- keyboard ----------
  const help = el('dialog', { class: 'help', 'aria-label': 'Keyboard shortcuts' });
  const buildHelp = () => {
    const groups = [...new Set(SHORTCUTS.map((s) => s.group))];
    const close = el('button', { type: 'button', text: 'Close', 'data-act': 'help-close' });
    on(close, 'click', () => help.close());
    help.replaceChildren(el('h2', { text: 'Keyboard shortcuts' }), ...groups.map((g) => el('section', {}, el('h3', { text: g }), el('dl', {}, ...SHORTCUTS.filter((s) => s.group === g).flatMap((s) => [el('dt', {}, el('kbd', { text: s.keys })), el('dd', { text: s.what })])))), close);
  };
  buildHelp();
  document.body.append(help);
  const showHelp = () => { if (!help.open) help.showModal(); };
  if (helpButton) on(helpButton, 'click', showHelp);

  const keyTool = new Map(TOOL_DEFS.map((d) => [d.key, d.id]));
  const typing = (e) => { const t = e.target; return !!t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable); };
  on(document, 'keydown', (e) => {
    if (typing(e) || help.open || e.defaultPrevented || document.querySelector('dialog[open], [aria-modal="true"]')) return; // never act on the drawing behind a modal dialog
    const mod = e.ctrlKey || e.metaKey; const k = e.key.toLowerCase();
    const tool = tools[toolId];
    const stop = () => { e.preventDefault(); };
    if (!mod && dynIn.handleKey(e)) { stop(); return; }
    // undo / redo
    if (mod && k === 'z') { stop(); if (e.shiftKey) store.redo(); else store.undo(); return; }
    if (mod && k === 'y') { stop(); store.redo(); return; }
    // tool gets first chance at everything else (drawing sequences, nudges, node operations)
    if (tool && tool.key({ key: e.key, shift: e.shiftKey, alt: e.altKey, ctrl: mod })) { stop(); cv.draw(); return; }
    if (mod && k === 'a') { stop(); setSelection(pickable(ctx).map((s) => s.id)); return; }
    if (mod && k === 'd') { stop(); document.querySelector('[data-act="duplicate"]')?.click(); return; }
    if (mod && k === 'g') { stop(); document.querySelector(e.shiftKey ? '[data-act="ungroup"]' : '[data-act="group"]')?.click(); return; }
    if (mod || e.altKey) return;
    if (e.key === 'Escape') {
      stop();
      if (tool && tool.active) tool.cancel();
      else if (panels.isTextOpen()) panels.closeText();
      else if (toolId !== 'select') setTool('select');
      else setSelection([]);
      cv.draw(); return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && !getSelection().length && getModelSelection()) {
      stop(); const id = getModelSelection(); const r = store.tryDispatch({ type: 'reliefs/remove', ids: [id] }); setModelSelection(null);
      say(r.ok ? 'Deleted the 3D model.' : r.errors.map((x) => x.message).join('; '), !r.ok); cv.draw(); return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && getSelection().length) { stop(); run(ctx, { type: 'shapes/remove', ids: expandIds(ctx, getSelection()) }); setSelection([]); return; }
    if (e.key === '?' || e.key === 'F1') { stop(); showHelp(); return; }
    if (e.key === '+' || e.key === '=') { stop(); cv.zoomBy(1.25); return; }
    if (e.key === '-' || e.key === '_') { stop(); cv.zoomBy(1 / 1.25); return; }
    if (e.key === '[') { stop(); cv.rotateBy(-Math.PI / 12); return; }
    if (e.key === ']') { stop(); cv.rotateBy(Math.PI / 12); return; }
    if (e.key === '0') { stop(); cv.resetRotation(); return; }
    if (k === 'f') { stop(); if (e.shiftKey) cv.fitSelection(); else cv.fit(); return; }
    const flip = { q: 'snapGrid', w: 'snapObjects', d: 'showGrid', k: 'showDims' }[k];
    if (flip) { stop(); const x = toggles.find((t2) => t2.key === flip); x.cb.checked = !x.cb.checked; settings[flip] = x.cb.checked; persist(); cv.draw(); say(`${flip === 'showDims' ? 'Dimension display' : flip === 'showGrid' ? 'Grid display' : flip === 'snapGrid' ? 'Grid snap' : 'Object snap'} ${x.cb.checked ? 'on' : 'off'}.`); return; }
    if (k === 'h') { stop(); setTool('hand'); return; }
    if (keyTool.has(k)) { stop(); setTool(keyTool.get(k)); }
  });

  // ---------- store changes ----------
  const unsub = store.subscribe(() => {
    const u = store.getState().job.units;
    if (u !== lastUnits) {
      const f = u === 'in' ? 1 / 25.4 : 25.4;
      settings.gridSize = +(settings.gridSize * f).toPrecision(6);
      gridInput.value = String(settings.gridSize); lastUnits = u;
    }
    panels.render();
    cv.draw();
  });

  setTool('select');
  panels.render();

  return {
    canvas: cv, tools, panels, settings, ctx,
    get toolId() { return toolId; },
    setTool, render: () => { panels.render(); cv.draw(); }, showHelp,
    destroy() {
      ac.abort();
      unsub();
      for (const tl of Object.values(tools)) tl.cancel();
      closeContextMenu(); dynIn.destroy(); tabEd.destroy(); cv.destroy(); panels.destroy();
      help.remove();
      toolbar.replaceChildren(); optbar.replaceChildren();
    },
  };
}
