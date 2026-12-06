/** Side panels of the design editor: numeric transform, arrange, arrays and text. Everything edits through the store. */
import { el } from './dom.js';
import { materialBounds } from '../state/job.js';
import { translate, rotate, scale as scaleM } from '../design/matrix.js';
import { transformSubpaths } from '../design/flatten.js';
import { shapeBounds, unionBounds, centerOf } from '../design/hit.js';
import { unitsOf, alignItems, distributeItems, gridArrayItems, circularArrayItems } from '../design/arrange.js';
import { buildTextDef } from '../design/text-shape.js';
import { breakApartSelection } from './break-apart-action.js';
import { FONTS, FONT_GROUPS, DEFAULT_FONT, MY_FONTS, loadFont, initUserFonts, listUserFonts, isUserFont, addUserFont, removeUserFont } from '../fonts/index.js';
import { applyToSelection } from './editor/tools-edit.js';
import { expandIds, selectedShapes, selectionBounds, run, commitShape } from './editor/helpers.js';

export const parseSigned = (text) => {
  const s = String(text).trim().replace(',', '.');
  if (s === '' || !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return NaN;
  const v = Number(s);
  return Number.isFinite(v) ? v : NaN;
};
const round = (v) => (Number.isFinite(v) ? String(+v.toFixed(4)) : '');
const MAX_GHOST_COPIES = 150;

export function createEditorPanels({ store, container, getSelection, setSelection, say, requestDraw, ctx, signal }) {
  const on = (node, type, fn) => node.addEventListener(type, fn, { signal });
  const state = () => store.getState();
  const units = () => state().job.units;

  // ---------- small form helpers ----------
  const inputs = [];
  function numBox(label, { get, set, value = '', name, wide = false }) {
    const id = `ed-${name || label.replace(/\W+/g, '-').toLowerCase()}-${inputs.length}`;
    const input = el('input', { id, type: 'text', inputmode: 'decimal', autocomplete: 'off', 'data-field': name || label, value });
    const box = el('div', { class: wide ? 'field wide' : 'field' }, el('label', { for: id, text: label }), input);
    const entry = { input, get };
    inputs.push(entry);
    if (set) {
      on(input, 'input', () => input.setAttribute('aria-invalid', Number.isNaN(parseSigned(input.value)) ? 'true' : 'false'));
      on(input, 'change', () => {
        const v = parseSigned(input.value);
        if (Number.isNaN(v)) { say(`${label}: enter a number.`, true); input.setAttribute('aria-invalid', 'true'); return; }
        input.setAttribute('aria-invalid', 'false');
        const err = set(v);
        if (err) { say(`${label}: ${err}`, true); input.setAttribute('aria-invalid', 'true'); }
      });
      on(input, 'blur', () => { input.value = get ? get() : input.value; input.setAttribute('aria-invalid', 'false'); });
    }
    return { box, input };
  }
  const button = (text, fn, attrs = {}) => { const b = el('button', { type: 'button', text, ...attrs }); on(b, 'click', fn); return b; };
  const check = (label, checked, fn) => {
    const cb = el('input', { type: 'checkbox', checked: checked || undefined });
    on(cb, 'change', () => fn(cb.checked));
    return { box: el('label', { class: 'inline' }, cb, ` ${label}`), cb };
  };
  const bounds = () => selectionBounds(ctx);
  const needSel = () => { if (!getSelection().length) { say('Select something first.', true); return false; } return true; };
  const unitTag = () => units();

  // ---------- Selection / transform ----------
  const keepOriginal = check('Keep original (copy)', false, () => {});
  let lockRatio = true;
  const lock = check('Lock proportions', true, (v) => { lockRatio = v; });
  const apply = (m, label) => { if (!needSel()) return null; const ok = applyToSelection(ctx, m, keepOriginal.cb.checked); if (ok) say(label); return null; };
  const bx = (key) => () => { const b = bounds(); return b ? round(b[key]) : ''; };
  const X = numBox('X', { name: 'sel-x', get: bx('minX'), set: (v) => { const b = bounds(); if (!b) return 'select something first'; apply(translate(v - b.minX, 0), 'Moved.'); return null; } });
  const Y = numBox('Y', { name: 'sel-y', get: bx('minY'), set: (v) => { const b = bounds(); if (!b) return 'select something first'; apply(translate(0, v - b.minY), 'Moved.'); return null; } });
  const resizeTo = (axis) => (v) => {
    const b = bounds(); if (!b) return 'select something first';
    if (!(v > 0)) return 'must be greater than zero';
    const w = b.maxX - b.minX; const h = b.maxY - b.minY;
    const size = axis === 'x' ? w : h;
    if (size <= 0) return 'this object has no size in that direction';
    const f = v / size;
    const other = axis === 'x' ? h : w;
    const sx = axis === 'x' ? f : (lockRatio && other > 0 ? f : 1);
    const sy = axis === 'y' ? f : (lockRatio && other > 0 ? f : 1);
    apply(scaleM(sx, sy, b.minX, b.minY), 'Resized.');
    return null;
  };
  const W = numBox('Width', { name: 'sel-w', get: () => { const b = bounds(); return b ? round(b.maxX - b.minX) : ''; }, set: resizeTo('x') });
  const H = numBox('Height', { name: 'sel-h', get: () => { const b = bounds(); return b ? round(b.maxY - b.minY) : ''; }, set: resizeTo('y') });
  const dxBox = numBox('Move by X', { name: 'mv-dx', value: '10' });
  const dyBox = numBox('Move by Y', { name: 'mv-dy', value: '0' });
  const angBox = numBox('Rotate (deg, CCW)', { name: 'rot-angle', value: '90' });
  const sclBox = numBox('Scale (%)', { name: 'scale-pct', value: '200' });
  const readNum = (box, label) => { const v = parseSigned(box.input.value); if (Number.isNaN(v)) { say(`${label}: enter a number.`, true); return null; } return v; };
  const centre = () => { const b = bounds(); return b ? centerOf(b) : null; };
  const selPanel = el('section', { class: 'panel', 'aria-label': 'Transform' },
    el('h2', { text: 'Transform' }),
    el('div', { class: 'grid2' }, X.box, Y.box, W.box, H.box),
    lock.box, keepOriginal.box,
    el('div', { class: 'grid2' }, dxBox.box, dyBox.box),
    el('div', { class: 'btn-row' },
      button('Move', () => { const dx = readNum(dxBox, 'Move by X'); const dy = readNum(dyBox, 'Move by Y'); if (dx !== null && dy !== null) apply(translate(dx, dy), 'Moved.'); }, { 'data-act': 'move-by' })),
    el('div', { class: 'grid2' }, angBox.box, sclBox.box),
    el('div', { class: 'btn-row' },
      button('Rotate', () => { const a = readNum(angBox, 'Rotate'); const c = centre(); if (a !== null && c) apply(rotate((a * Math.PI) / 180, c.x, c.y), 'Rotated.'); else if (a !== null) needSel(); }, { 'data-act': 'rotate-by' }),
      button('Scale', () => { const p = readNum(sclBox, 'Scale'); const c = centre(); if (p === null) return; if (!(p > 0)) { say('Scale: must be greater than zero.', true); return; } if (c) apply(scaleM(p / 100, p / 100, c.x, c.y), 'Scaled.'); else needSel(); }, { 'data-act': 'scale-by' }),
      button('Flip H', () => { const c = centre(); if (c) apply(scaleM(-1, 1, c.x, c.y), 'Flipped.'); else needSel(); }, { 'data-act': 'flip-h' }),
      button('Flip V', () => { const c = centre(); if (c) apply(scaleM(1, -1, c.x, c.y), 'Flipped.'); else needSel(); }, { 'data-act': 'flip-v' })));

  // ---------- Arrange ----------
  const alignTo = el('select', { 'aria-label': 'Align relative to' }, el('option', { value: 'selection', text: 'selection' }), el('option', { value: 'material', text: 'material' }));
  const distBy = el('select', { 'aria-label': 'Distribute by' }, el('option', { value: 'gaps', text: 'equal gaps' }), el('option', { value: 'centers', text: 'equal centres' }));
  const doAlign = (mode) => {
    if (!needSel()) return;
    const u = unitsOf(state().shapes, getSelection());
    const ref = alignTo.value === 'material' ? materialBounds(state().job) : null;
    if (!ref && u.length < 2) { say('Select two or more objects to align them to each other, or align to the material.', true); return; }
    const items = alignItems(u, mode, ref);
    if (!items.length) { say('Already aligned.'); return; }
    if (run(ctx, { type: 'shapes/transformEach', items })) say('Aligned.');
  };
  const doDistribute = (axis) => {
    const u = unitsOf(state().shapes, getSelection());
    if (u.length < 3) { say('Distribute needs at least three objects (a group counts as one).', true); return; }
    const items = distributeItems(u, axis, distBy.value);
    if (!items.length) { say('Already evenly spaced.'); return; }
    if (run(ctx, { type: 'shapes/transformEach', items })) say('Distributed.');
  };
  const alignButtons = [['left', 'Left'], ['hcenter', 'Centre H'], ['right', 'Right'], ['top', 'Top'], ['vcenter', 'Centre V'], ['bottom', 'Bottom']].map(([m, t]) => button(t, () => doAlign(m), { 'data-act': `align-${m}` }));
  const duplicate = () => {
    if (!needSel()) return;
    const ids = expandIds(ctx, getSelection());
    const b = bounds();
    const off = ctx.gridSize() || Math.max((b.maxX - b.minX) * 0.1, 5 * ctx.wpp());
    const n = state().shapes.length;
    if (run(ctx, { type: 'shapes/copy', items: [{ ids, matrix: translate(off, -off) }] })) { setSelection(state().shapes.slice(n).map((s) => s.id)); say('Duplicated.'); }
  };
  const group = () => {
    const ids = getSelection();
    if (ids.length < 2) { say('Select at least two objects to group.', true); return; }
    if (run(ctx, { type: 'shapes/group', ids })) { setSelection(expandIds(ctx, ids)); say('Grouped.'); }
  };
  const ungroup = () => { if (needSel() && run(ctx, { type: 'shapes/ungroup', ids: getSelection() })) say('Ungrouped.'); };
  const breakApartSel = () => { if (needSel()) breakApartSelection({ store, ids: expandIds(ctx, getSelection()), say, setSelection }); };
  const remove = () => { if (needSel() && run(ctx, { type: 'shapes/remove', ids: expandIds(ctx, getSelection()) })) { setSelection([]); say('Deleted.'); } };
  const arrPanel = el('section', { class: 'panel', 'aria-label': 'Arrange' },
    el('h2', { text: 'Arrange' }),
    el('div', { class: 'btn-row' }, button('Group', group, { 'data-act': 'group' }), button('Ungroup', ungroup, { 'data-act': 'ungroup' }), button('Break apart', breakApartSel, { 'data-act': 'break-apart', title: 'Split into one object per outline, e.g. separate letters' }), button('Duplicate', duplicate, { 'data-act': 'duplicate' }), button('Delete', remove, { 'data-act': 'delete' })),
    el('label', { text: 'Align relative to' }), alignTo,
    el('div', { class: 'btn-row' }, ...alignButtons),
    el('label', { text: 'Distribute' }), distBy,
    el('div', { class: 'btn-row' }, button('Horizontally', () => doDistribute('x'), { 'data-act': 'dist-x' }), button('Vertically', () => doDistribute('y'), { 'data-act': 'dist-y' })));

  // ---------- Arrays ----------
  const arrMode = el('select', { 'aria-label': 'Array type' }, el('option', { value: 'grid', text: 'Grid (rows × columns)' }), el('option', { value: 'circular', text: 'Circular' }));
  const gCols = numBox('Columns', { name: 'arr-cols', value: '3' }); const gRows = numBox('Rows', { name: 'arr-rows', value: '2' });
  const gDx = numBox('Column spacing', { name: 'arr-dx', value: '50' }); const gDy = numBox('Row spacing', { name: 'arr-dy', value: '50' });
  const cCount = numBox('Count (incl. original)', { name: 'arr-count', value: '6' }); const cAngle = numBox('Total angle (deg)', { name: 'arr-angle', value: '360' });
  const cX = numBox('Centre X (blank = auto)', { name: 'arr-cx', value: '' }); const cY = numBox('Centre Y (blank = auto)', { name: 'arr-cy', value: '' });
  const rotCopies = check('Rotate the copies', true, () => { refreshPreview(); });
  const previewOn = check('Preview on canvas', false, () => refreshPreview());
  const gridBox = el('div', { class: 'grid2' }, gCols.box, gRows.box, gDx.box, gDy.box);
  const circBox = el('div', { class: 'grid2' }, cCount.box, cAngle.box, cX.box, cY.box);
  circBox.classList.add('hidden');
  let arrayGhost = null;

  function arrayItems() {
    const ids = expandIds(ctx, getSelection());
    if (!ids.length) throw new RangeError('select something to array');
    const gv = (b, label, integer = false) => { const v = parseSigned(b.input.value); if (Number.isNaN(v)) throw new RangeError(`${label} must be a number`); if (integer && !Number.isInteger(v)) throw new RangeError(`${label} must be a whole number`); return v; };
    if (arrMode.value === 'grid') return gridArrayItems(ids, { cols: gv(gCols, 'Columns', true), rows: gv(gRows, 'Rows', true), dx: gv(gDx, 'Column spacing'), dy: gv(gDy, 'Row spacing') });
    const b = bounds(); const c = centerOf(b);
    const cx = cX.input.value.trim() === '' ? c.x : gv(cX, 'Centre X'); const cy = cY.input.value.trim() === '' ? c.y : gv(cY, 'Centre Y');
    return circularArrayItems(ids, { count: gv(cCount, 'Count', true), cx, cy, totalAngle: gv(cAngle, 'Total angle'), rotateItems: rotCopies.cb.checked, centre: c });
  }
  function refreshPreview() {
    arrayGhost = null;
    if (previewOn.cb.checked && getSelection().length) {
      try {
        const items = arrayItems();
        const sel = selectedShapes(ctx);
        const ids = new Set(expandIds(ctx, getSelection()));
        const shapes = state().shapes.filter((s) => ids.has(s.id) || sel.includes(s));
        arrayGhost = items.slice(0, MAX_GHOST_COPIES).flatMap((it) => shapes.map((s) => transformSubpaths(it.matrix, s.subpaths)));
      } catch { arrayGhost = null; }
    }
    requestDraw();
  }
  on(arrMode, 'change', () => { gridBox.classList.toggle('hidden', arrMode.value !== 'grid'); circBox.classList.toggle('hidden', arrMode.value !== 'circular'); refreshPreview(); });
  for (const b of [gCols, gRows, gDx, gDy, cCount, cAngle, cX, cY]) on(b.input, 'input', refreshPreview);
  const applyArray = () => {
    if (!needSel()) return;
    try {
      const items = arrayItems();
      if (!items.length) { say('That array makes no copies.', true); return; }
      const n = state().shapes.length;
      if (run(ctx, { type: 'shapes/copy', items })) { setSelection(state().shapes.slice(n).map((s) => s.id)); say(`Created ${items.length} copies.`); }
    } catch (err) { say(err.message, true); }
  };
  const arrayPanel = el('section', { class: 'panel', 'aria-label': 'Array' },
    el('h2', { text: 'Array' }), arrMode, gridBox, circBox, rotCopies.box, previewOn.box,
    el('div', { class: 'btn-row' }, button('Create array', applyArray, { 'data-act': 'array-apply' })));

  // ---------- Text ----------
  const fontSel = el('select', { id: 'text-font', 'aria-label': 'Font', 'data-role': 'text-font' });
  /** The font list: the user's own fonts first, then the bundled groups; `keep` is a font to show even if it is not here. */
  function fillFonts(keep = fontSel.value || DEFAULT_FONT) {
    const mine = listUserFonts();
    const known = mine.some((f) => f.id === keep) || FONTS.some((f) => f.id === keep);
    fontSel.replaceChildren(
      ...(known ? [] : [el('option', { value: keep, text: `${keep} (not on this computer)` })]),
      ...(mine.length ? [el('optgroup', { label: MY_FONTS }, mine.map((f) => el('option', { value: f.id, text: f.id })))] : []),
      ...FONT_GROUPS.map((g) => el('optgroup', { label: g }, FONTS.filter((f) => f.group === g).map((f) => el('option', { value: f.id, text: f.id })))));
    fontSel.value = keep;
    removeFontBtn.hidden = !isUserFont(fontSel.value);
  }
  const fontFile = el('input', { type: 'file', accept: '.ttf,.otf,.woff,font/ttf,font/otf,font/woff,application/font-sfnt', multiple: true, hidden: true, 'data-role': 'font-file' });
  const addFontBtn = el('button', { type: 'button', text: 'Add font…', 'data-act': 'font-add', title: 'Add your own font: a TrueType (.ttf), OpenType (.otf) or web font (.woff) file. It is kept in this browser for next time.' });
  const removeFontBtn = el('button', { type: 'button', text: 'Remove', 'data-act': 'font-remove', title: 'Remove this font from your fonts (text already placed keeps its shape)', hidden: true });
  on(addFontBtn, 'click', () => fontFile.click());
  on(fontFile, 'change', async () => {
    const files = [...fontFile.files]; fontFile.value = '';
    const added = []; const failed = [];
    for (const f of files) {
      try { const r = await addUserFont(await f.arrayBuffer(), f.name); added.push(r.id); } catch (err) { failed.push(`${f.name}: ${err.message}`); }
    }
    if (added.length) { fillFonts(added[added.length - 1]); updateTextGhost(); }
    const ok = added.length ? `Added ${added.map((x) => `"${x}"`).join(', ')} to My fonts.` : '';
    say([ok, ...failed].filter(Boolean).join(' '), failed.length > 0 && !added.length);
    tStatus.textContent = [ok, ...failed].filter(Boolean).join(' '); tStatus.className = failed.length ? 'form-status bad' : 'form-status';
  });
  on(removeFontBtn, 'click', async () => {
    const id = fontSel.value; if (!isUserFont(id)) return;
    await removeUserFont(id); fillFonts(DEFAULT_FONT); updateTextGhost();
    say(`Removed "${id}" from My fonts. Text already placed with it keeps its shape.`);
  });
  on(fontSel, 'change', () => { removeFontBtn.hidden = !isUserFont(fontSel.value); });
  fillFonts(DEFAULT_FONT);
  initUserFonts().then(() => fillFonts()).catch(() => {});
  const content = el('textarea', { id: 'text-content', rows: '3', 'aria-label': 'Text', placeholder: 'Type the text here', spellcheck: 'false', maxlength: '2000' });
  const tSize = numBox('Size (height)', { name: 'text-size', value: '20' });
  const tSpacing = numBox('Letter spacing', { name: 'text-spacing', value: '0' });
  const tStatus = el('div', { class: 'form-status', role: 'status' });
  let textEdit = null; let ghostSeq = 0; let textGhost = null;
  const setTextVisible = (v) => textPanel.classList.toggle('hidden', !v);
  async function updateTextGhost() {
    const seq = ++ghostSeq;
    textGhost = null;
    if (!textEdit) { requestDraw(); return; }
    const size = parseSigned(tSize.input.value); const spacing = parseSigned(tSpacing.input.value);
    if (content.value.trim() === '') { tStatus.textContent = 'Type some text.'; tStatus.className = 'form-status'; requestDraw(); return; }
    try {
      const font = await loadFont(fontSel.value);
      if (seq !== ghostSeq) return;
      const def = buildTextDef(font, { content: content.value, font: fontSel.value, size, spacing }, textEdit.matrix);
      textGhost = def.subpaths.map((s) => s);
      textEdit.def = def;
      tStatus.textContent = `${def.layout.width.toFixed(2)} × ${def.layout.height.toFixed(2)} ${units()}`; tStatus.className = 'form-status';
    } catch (err) { if (seq === ghostSeq) { textEdit.def = null; tStatus.textContent = err.message; tStatus.className = 'form-status bad'; } }
    requestDraw();
  }
  function openText(req) {
    const s = state();
    if (req.shapeId) {
      const shape = s.shapes.find((x) => x.id === req.shapeId);
      if (!shape || shape.kind !== 'text') return;
      setSelection([shape.id]);
      textEdit = { mode: 'edit', id: shape.id, matrix: shape.text.matrix.slice() };
      content.value = shape.text.content; fillFonts(shape.text.font); tSize.input.value = round(shape.text.size); tSpacing.input.value = round(shape.text.spacing);
    } else {
      textEdit = { mode: 'new', matrix: translate(req.x, req.y) };
      if (!content.value) content.value = '';
      if (!(parseSigned(tSize.input.value) > 0)) tSize.input.value = units() === 'in' ? '0.75' : '20';
    }
    placeBtn.textContent = textEdit.mode === 'new' ? 'Place text' : 'Apply changes';
    setTextVisible(true);
    textPanel.scrollIntoView?.({ block: 'nearest' });
    content.focus();
    updateTextGhost();
  }
  const closeText = () => { textEdit = null; textGhost = null; ghostSeq++; setTextVisible(false); requestDraw(); };
  const placeText = () => {
    if (!textEdit) return;
    const def = textEdit.def;
    if (!def) { say(tStatus.textContent || 'The text is not valid yet.', true); return; }
    const { layout, ...shapeDef } = def;
    if (textEdit.mode === 'edit') {
      if (run(ctx, { type: 'shapes/setText', id: textEdit.id, text: def.text, subpaths: def.subpaths })) { say('Text updated.'); closeText(); }
    } else if (commitShape(ctx, 'Text', shapeDef.subpaths, { kind: 'text', text: shapeDef.text, name: shapeDef.name, fill: 'nonzero' })) {
      say('Text placed.'); closeText(); content.value = '';
    }
  };
  const placeBtn = button('Place text', placeText, { 'data-act': 'text-place' });
  for (const n of [content, fontSel, tSize.input, tSpacing.input]) on(n, n === fontSel ? 'change' : 'input', updateTextGhost);
  on(content, 'keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeText(); content.blur(); }
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); placeText(); }
  });
  const textPanel = el('section', { class: 'panel hidden', 'aria-label': 'Text' },
    el('h2', { text: 'Text' }), content,
    el('label', { for: 'text-font', text: 'Font' }), fontSel,
    el('div', { class: 'btn-row' }, addFontBtn, removeFontBtn, fontFile),
    el('div', { class: 'grid2' }, tSize.box, tSpacing.box),
    tStatus,
    el('div', { class: 'btn-row' }, placeBtn, button('Cancel', () => { closeText(); }, { 'data-act': 'text-cancel' })),
    el('div', { class: 'form-status', text: 'Ctrl+Enter places the text. Add your own fonts with Add font… (.ttf, .otf, .woff).' }));

  container.replaceChildren(selPanel, arrPanel, arrayPanel, textPanel);

  function render() {
    const hasSel = getSelection().length > 0;
    for (const { input, get } of inputs) {
      if (get && document.activeElement !== input) input.value = hasSel ? get() : '';
    }
    for (const b of container.querySelectorAll('button[data-act]')) b.disabled = !hasSel && !['text-place', 'text-cancel', 'font-add', 'font-remove'].includes(b.dataset.act);
    if (textEdit && textEdit.mode === 'edit' && !state().shapes.some((s) => s.id === textEdit.id)) closeText();
    if (!textEdit) setTextVisible(false);
    if (previewOn.cb.checked) refreshPreview();
  }

  return {
    render,
    requestText: openText,
    isTextOpen: () => textEdit !== null,
    closeText,
    getPreview: () => {
      const ghost = [...(arrayGhost || []), ...(textGhost ? [textGhost] : [])];
      return ghost.length ? { ghost } : null;
    },
    destroy() { closeText(); container.replaceChildren(); },
  };
}
