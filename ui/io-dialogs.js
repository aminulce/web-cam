/**
 * Import, Trace and Export dialogs. Parsing/tracing/writing runs in a worker (io/worker-client.js); this file only
 * builds the DOM, shows progress / errors / previews, and dispatches one undoable action per import.
 */
import { el } from './dom.js';
import { MAX_IMPORT_BYTES, UNIT_LABELS, placeShapes, MM_PER } from '../io/import/common.js';
import { decodeImage, readTextFile } from '../io/bitmap.js';
import { downloadText, safeFileName } from '../io/file-dialog.js';
import { packState, unpackShapes } from '../io/pack.js';
import { createStlDialog, STL_RE } from './stl-dialog.js';

const IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp)$/i;
const DRAWING_RE = /\.(svg|dxf|pdf)$/i;
const PDF_RE = /\.pdf$/i;
const UNIT_CHOICES = ['mm', 'cm', 'm', 'in', 'ft', 'px', 'pt'];
const debounce = (fn, ms) => { let t = 0; const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; d.cancel = () => clearTimeout(t); return d; };
const num = (v, d) => { const n = Number(v); return v !== '' && Number.isFinite(n) ? n : d; };
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;

function clearPreview(canvas) { const c = canvas.getContext('2d'); c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, canvas.width, canvas.height); }

/** Draw packed shapes (io/pack.js) straight from the typed arrays, with real Bezier segments. `bounds` = {minX,minY,maxX,maxY}. */
function drawPreview(canvas, shapes, bounds, { image = null } = {}) {
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 360; const cssH = canvas.clientHeight || 220;
  canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  let { minX: x0, minY: y0, maxX: x1, maxY: y1 } = bounds;
  if (image) { x0 = Math.min(x0, image.x0); y0 = Math.min(y0, image.y0); x1 = Math.max(x1, image.x1); y1 = Math.max(y1, image.y1); }
  if (!Number.isFinite(x0)) return;
  const pad = 10; const w = Math.max(x1 - x0, 1e-9); const h = Math.max(y1 - y0, 1e-9);
  const k = Math.min((cssW - 2 * pad) / w, (cssH - 2 * pad) / h);
  const ox = (cssW - w * k) / 2; const oy = (cssH - h * k) / 2;
  const X = (x) => ox + (x - x0) * k; const Y = (y) => cssH - (oy + (y - y0) * k);
  if (image) { ctx.globalAlpha = 0.35; ctx.drawImage(image.canvas, X(image.x0), Y(image.y1), (image.x1 - image.x0) * k, (image.y1 - image.y0) * k); ctx.globalAlpha = 1; }
  ctx.lineWidth = 1.25; ctx.lineJoin = 'round';
  ctx.strokeStyle = getComputedStyle(canvas).getPropertyValue('--accent').trim() || '#1b6ef3';
  let total = 0; for (const s of shapes) total += s.packed.flags.length;
  const step = Math.max(1, Math.ceil(total / 150000)); // very large drawings: sample the nodes so the preview stays instant
  ctx.beginPath();
  for (const s of shapes) {
    const { counts, closed, flags, coords } = s.packed; let n = 0;
    for (let i = 0; i < counts.length; i++) {
      const cnt = counts[i]; const base = n; n += cnt;
      if (cnt < 2) continue;
      ctx.moveTo(X(coords[base * 6]), Y(coords[base * 6 + 1]));
      if (step > 1) { for (let j = step; j < cnt; j += step) ctx.lineTo(X(coords[(base + j) * 6]), Y(coords[(base + j) * 6 + 1])); if (closed[i]) ctx.closePath(); continue; }
      const segs = closed[i] ? cnt : cnt - 1;
      for (let j = 0; j < segs; j++) {
        const p = (base + j) * 6; const q = (base + ((j + 1) % cnt)) * 6;
        if ((flags[base + j] & 2) || (flags[base + ((j + 1) % cnt)] & 1)) {
          const hb = flags[base + j] & 2; const ha = flags[base + ((j + 1) % cnt)] & 1;
          ctx.bezierCurveTo(X(hb ? coords[p + 4] : coords[p]), Y(hb ? coords[p + 5] : coords[p + 1]), X(ha ? coords[q + 2] : coords[q]), Y(ha ? coords[q + 3] : coords[q + 1]), X(coords[q]), Y(coords[q + 1]));
        } else ctx.lineTo(X(coords[q]), Y(coords[q + 1]));
      }
      if (closed[i]) ctx.closePath();
    }
  }
  ctx.stroke();
}

export function createIoUi({ store, client, getSelection, setSelection, say, fit, buttons }) {
  const ac = new AbortController();
  const sig = ac.signal;
  const on = (node, type, fn, opts) => node.addEventListener(type, fn, { signal: sig, ...opts });
  const units = () => store.getState().job.units;
  let active = null; // {close}

  function makeDialog(title, cls) {
    const dlg = el('dialog', { class: `io-dialog ${cls}`, 'aria-label': title });
    document.body.append(dlg);
    const local = new AbortController();
    const jobs = { ctl: null };
    const cancelJob = () => { if (jobs.ctl) { jobs.ctl.abort(); jobs.ctl = null; } };
    const closers = []; let closed = false; // closers run once, before the dialog's listeners are removed
    const finish = () => { if (closed) return; closed = true; for (const f of closers) { try { f(); } catch { /* a cleanup callback must not block closing */ } } };
    const close = () => { finish(); cancelJob(); local.abort(); if (dlg.open) dlg.close(); dlg.remove(); if (active && active.dlg === dlg) active = null; };
    dlg.addEventListener('cancel', () => close(), { signal: local.signal });
    dlg.addEventListener('close', () => { finish(); cancelJob(); local.abort(); dlg.remove(); if (active && active.dlg === dlg) active = null; }, { signal: local.signal });
    return { dlg, local, jobs, cancelJob, close, closers, isClosed: () => closed, onLocal: (n, t, f, o) => n.addEventListener(t, f, { signal: local.signal, ...o }) };
  }
  function openDialog(d) { if (active) active.close(); active = d; d.dlg.showModal(); }

  /** Common parts: progress bar + cancel, error and warnings areas. */
  function statusBlock(d) {
    const bar = el('progress', { max: 1, value: 0, hidden: true, 'aria-label': 'Progress' });
    const busyText = el('span', { class: 'io-busy', 'aria-live': 'polite' });
    const cancel = el('button', { type: 'button', text: 'Stop', hidden: true, 'data-act': 'io-stop' });
    const error = el('div', { class: 'io-error', role: 'alert', hidden: true });
    const warns = el('ul', { class: 'io-warnings', 'aria-label': 'Warnings', hidden: true });
    d.onLocal(cancel, 'click', () => { d.cancelJob(); setBusy(false); });
    const setBusy = (b, text = '') => { bar.hidden = !b; cancel.hidden = !b; busyText.textContent = b ? text : ''; if (!b) bar.value = 0; };
    const setError = (m) => { error.textContent = m || ''; error.hidden = !m; };
    const setWarnings = (list) => { warns.replaceChildren(...list.slice(0, 50).map((w) => el('li', { text: w }))); if (list.length > 50) warns.append(el('li', { text: `…and ${list.length - 50} more.` })); warns.hidden = !list.length; };
    return { bar, busyText, cancel, error, warns, setBusy, setError, setWarnings, row: el('div', { class: 'io-status' }, bar, busyText, cancel) };
  }
  /** Start a worker job, cancelling the previous one. Resolves undefined when superseded. */
  async function job(d, st, op, payload, label, extra = {}) {
    d.cancelJob();
    const ctl = new AbortController(); d.jobs.ctl = ctl;
    st.setError(''); st.setBusy(true, label);
    try {
      const res = await client.run(op, payload, { signal: ctl.signal, onProgress: (v) => { st.bar.value = v; }, ...extra });
      if (d.jobs.ctl === ctl) { d.jobs.ctl = null; st.setBusy(false); }
      return res;
    } catch (err) {
      if (err && err.name === 'AbortError') return undefined;
      if (d.jobs.ctl === ctl) { d.jobs.ctl = null; st.setBusy(false); }
      throw err;
    }
  }
  const field = (labelText, control, hint) => el('label', { class: 'io-field' }, el('span', { text: labelText }), control, hint ? el('small', { text: hint }) : null);
  const fileButton = (accept, onFile, text) => {
    const input = el('input', { type: 'file', accept, 'aria-label': text });
    input.addEventListener('change', () => { const f = input.files && input.files[0]; if (f) onFile(f); input.value = ''; }, { signal: sig });
    return input;
  };

  // ------------------------------------------------------------------ import
  function openImport(initialFile = null) {
    const d = makeDialog('Import drawing', 'io-import');
    const st = statusBlock(d);
    const o = {
      src: el('select', { 'aria-label': 'Source units' }, el('option', { value: 'auto', text: 'Auto-detect' }), ...UNIT_CHOICES.map((u) => el('option', { value: u, text: UNIT_LABELS[u] || u }))),
      scale: el('input', { type: 'number', value: '100', min: '0.001', step: 'any', 'aria-label': 'Scale percent' }),
      place: el('select', { 'aria-label': 'Placement' }, el('option', { value: 'keep', text: 'Keep original position' }), el('option', { value: 'origin', text: 'Lower-left at (0, 0)' }), el('option', { value: 'center', text: 'Centre on the material' })),
      join: el('input', { type: 'checkbox', checked: true, 'aria-label': 'Join touching paths' }),
      tol: el('input', { type: 'number', min: '0', step: 'any', placeholder: 'auto', 'aria-label': 'Join tolerance' }),
      page: el('input', { type: 'number', value: '1', min: '1', step: '1', 'aria-label': 'PDF page' }),
      group: el('select', { 'aria-label': 'Grouping' }, el('option', { value: '', text: 'Automatic (layers for DXF, objects for SVG, paths for PDF)' }), el('option', { value: 'element', text: 'One shape per object' }), el('option', { value: 'layer', text: 'One shape per layer' }), el('option', { value: 'single', text: 'Everything as one shape' })),
    };
    const preview = el('canvas', { class: 'io-preview', 'aria-label': 'Preview of the import' });
    const summary = el('p', { class: 'io-summary', 'aria-live': 'polite', text: 'Choose an SVG, DXF or PDF file, or drop one here.' });
    const importBtn = el('button', { type: 'button', text: 'Import', disabled: true, 'data-act': 'io-do-import' });
    const closeBtn = el('button', { type: 'button', text: 'Cancel', 'data-act': 'io-close' });
    const picker = fileButton('.svg,.dxf,.pdf,image/svg+xml,image/vnd.dxf,application/pdf', (f) => load(f), 'Choose file');
    let text = null; let bytes = null; let filename = ''; let result = null;
    const pageField = field('PDF page', o.page, 'Only the chosen page is imported.'); pageField.hidden = true;

    d.dlg.append(
      el('h2', { text: 'Import SVG, DXF or PDF' }),
      el('div', { class: 'io-grid' },
        el('div', { class: 'io-col' }, field('File', picker, `Up to ${MAX_IMPORT_BYTES / 1048576} MB. Parsed in the background.`),
          field('Source units', o.src, 'Auto uses the file’s own units (PDF: points, 1/72 inch).'), pageField, field('Scale (%)', o.scale), field('Placement', o.place), field('Grouping', o.group),
          el('label', { class: 'io-check' }, o.join, el('span', { text: 'Join touching paths' })), field(`Join tolerance (${units()})`, o.tol, 'Blank = automatic.')),
        el('div', { class: 'io-col' }, preview, summary)),
      st.row, st.error, st.warns,
      el('div', { class: 'io-actions' }, importBtn, closeBtn));
    d.onLocal(closeBtn, 'click', d.close);

    const options = () => {
      const scalePct = num(o.scale.value, NaN);
      if (!(scalePct > 0)) throw Object.assign(new Error('The scale must be a number greater than zero.'), { name: 'ImportError' });
      const tol = o.tol.value === '' ? null : num(o.tol.value, NaN);
      if (tol !== null && !(tol >= 0)) throw Object.assign(new Error('The join tolerance must be zero or more.'), { name: 'ImportError' });
      const s = store.getState().job;
      return { sourceUnits: o.src.value, scale: scalePct / 100, place: o.place.value, join: o.join.checked, joinTolerance: tol, grouping: o.group.value || null, page: Math.max(1, Math.round(num(o.page.value, 1))), targetUnits: s.units, material: { width: s.material.width, height: s.material.height } };
    };
    async function run() {
      result = null; importBtn.disabled = true;
      if (text === null && bytes === null) return;
      let opts;
      try { opts = options(); } catch (e) { st.setError(e.message); return; }
      try {
        const r = await job(d, st, 'import', { text: bytes ? undefined : text, bytes: bytes || undefined, filename, options: opts }, `Reading ${filename}…`);
        if (!r) return;
        result = r;
        if (r.format === 'pdf') { pageField.hidden = false; o.page.max = String(r.stats.pages || 1); o.page.value = String(r.stats.page || 1); } else pageField.hidden = true;
        const u = units();
        o.src.options[0].textContent = r.units.how === 'chosen' ? 'Auto-detect' : `Auto-detect (${r.units.source || '?'}: ${r.units.how})`;
        summary.textContent = `${plural(r.shapes.length, 'shape')}, ${plural(r.stats.nodes, 'node')}${r.stats.joined ? `, ${plural(r.stats.joined, 'join')}` : ''}. Size ${(+r.stats.width.toFixed(3))} × ${(+r.stats.height.toFixed(3))} ${u}. Units: ${r.units.source} (${r.units.how}).`;
        st.setWarnings(r.warnings); drawPreview(preview, r.shapes, r.stats.bounds); importBtn.disabled = false;
      } catch (err) {
        summary.textContent = 'This file cannot be imported.'; st.setError(err.message); st.setWarnings([]);
        clearPreview(preview);
      }
    }
    const runSoon = debounce(run, 250); d.closers.push(() => runSoon.cancel());
    for (const c of [o.src, o.scale, o.place, o.join, o.tol, o.group, o.page]) { d.onLocal(c, 'input', runSoon); d.onLocal(c, 'change', runSoon); }
    async function load(file) {
      if (STL_RE.test(file.name)) { d.close(); openStl(file); return; }
      if (IMAGE_RE.test(file.name)) { d.close(); openTrace(file); return; }
      if (!DRAWING_RE.test(file.name)) { st.setError(`"${file.name}" is not an SVG, DXF or PDF file. Choose a .svg, .dxf or .pdf file (images are traced with Trace…, 3D models are imported with 3D model…).`); return; }
      st.setError(''); filename = file.name; summary.textContent = `Reading ${file.name}…`;
      try {
        if (PDF_RE.test(file.name)) { if (file.size > MAX_IMPORT_BYTES) throw new Error(`The file is too large (limit ${MAX_IMPORT_BYTES / 1048576} MB).`); bytes = new Uint8Array(await file.arrayBuffer()); text = null; o.page.value = '1'; } else { text = await readTextFile(file, MAX_IMPORT_BYTES); bytes = null; pageField.hidden = true; }
      } catch (e) { text = null; bytes = null; summary.textContent = 'This file cannot be imported.'; st.setError(e.message); return; }
      run();
    }
    d.onLocal(d.dlg, 'dragover', (e) => e.preventDefault());
    d.onLocal(d.dlg, 'drop', (e) => { e.preventDefault(); e.stopPropagation(); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) load(f); });
    d.onLocal(importBtn, 'click', () => {
      if (!result) return;
      const before = store.getState().shapes.length;
      const r = store.tryDispatch({ type: 'shapes/replace', remove: [], add: unpackShapes(result.shapes) });
      if (!r.ok) { st.setError(`The project rejected this import: ${r.errors.map((x) => x.message).join('; ')}`); return; }
      const added = store.getState().shapes.slice(before).map((s) => s.id);
      setSelection(added); fit();
      say(`Imported ${plural(result.shapes.length, 'shape')} from ${filename}.`);
      d.close();
    });
    openDialog(d);
    if (initialFile) load(initialFile);
    return d;
  }

  // ------------------------------------------------------------------ trace
  function openTrace(initialFile = null) {
    const d = makeDialog('Trace bitmap', 'io-trace');
    const st = statusBlock(d);
    const u = units();
    const o = {
      thr: el('input', { type: 'range', min: '0', max: '255', step: '1', value: '128', 'aria-label': 'Threshold' }),
      thrNum: el('input', { type: 'number', min: '0', max: '255', step: '1', value: '128', 'aria-label': 'Threshold value' }),
      auto: el('button', { type: 'button', text: 'Auto', 'data-act': 'trace-auto', title: 'Pick the threshold automatically (Otsu)' }),
      invert: el('input', { type: 'checkbox', 'aria-label': 'Invert' }),
      speckle: el('input', { type: 'number', min: '0', step: '1', value: '4', 'aria-label': 'Remove speckles smaller than (pixels squared)' }),
      smooth: el('input', { type: 'number', min: '0', step: '0.25', value: '0.75', 'aria-label': 'Smoothing in pixels' }),
      width: el('input', { type: 'number', min: '0', step: 'any', 'aria-label': `Output width (${u})` }),
      place: el('select', { 'aria-label': 'Placement' }, el('option', { value: 'origin', text: 'Lower-left at (0, 0)' }), el('option', { value: 'center', text: 'Centre on the material' }), el('option', { value: 'keep', text: 'Bottom-left of image at (0, 0)' })),
    };
    const preview = el('canvas', { class: 'io-preview', 'aria-label': 'Trace preview' });
    const summary = el('p', { class: 'io-summary', 'aria-live': 'polite', text: 'Choose a bitmap image (PNG, JPEG, GIF, WebP, BMP), or drop one here.' });
    const importBtn = el('button', { type: 'button', text: 'Import trace', disabled: true, 'data-act': 'io-do-import' });
    const closeBtn = el('button', { type: 'button', text: 'Cancel', 'data-act': 'io-close' });
    const picker = fileButton('image/png,image/jpeg,image/gif,image/webp,image/bmp', (f) => load(f), 'Choose image');
    let bmp = null; let imgCanvas = null; let result = null; let name = 'Trace'; let gen = 0;

    d.dlg.append(
      el('h2', { text: 'Trace bitmap to vectors' }),
      el('div', { class: 'io-grid' },
        el('div', { class: 'io-col' }, field('Image', picker),
          el('div', { class: 'io-field' }, el('span', { text: 'Threshold (darker than this is traced)' }), el('div', { class: 'io-row' }, o.thr, o.thrNum, o.auto)),
          el('label', { class: 'io-check' }, o.invert, el('span', { text: 'Invert (trace light areas)' })),
          field('Remove speckles smaller than (px²)', o.speckle), field('Smoothing (px)', o.smooth, 'Higher = fewer nodes, softer corners.'),
          field(`Output width (${u})`, o.width), field('Placement', o.place)),
        el('div', { class: 'io-col' }, preview, summary)),
      st.row, st.error, st.warns,
      el('div', { class: 'io-actions' }, importBtn, closeBtn));
    d.onLocal(closeBtn, 'click', d.close);

    const copyBitmap = () => ({ width: bmp.width, height: bmp.height, data: new Uint8ClampedArray(bmp.data) });
    async function run() {
      result = null; importBtn.disabled = true;
      if (!bmp) return;
      const my = ++gen;
      const width = num(o.width.value, NaN);
      const opts = { threshold: num(o.thrNum.value, NaN), invert: o.invert.checked, minArea: num(o.speckle.value, NaN), simplify: num(o.smooth.value, NaN), targetWidth: Number.isFinite(width) ? width : null, targetUnits: u, place: 'keep', name };
      const b = copyBitmap();
      try {
        const r = await job(d, st, 'trace', { bitmap: b, options: opts }, 'Tracing…', { transfer: [b.data.buffer] });
        if (!r || my !== gen) return;
        result = r;
        const f = (Number.isFinite(width) ? width : (bmp.width * MM_PER.px) / MM_PER[u]) / bmp.width; // job units per image pixel
        summary.textContent = `${plural(r.stats.subpaths, 'path')}, ${plural(r.stats.nodes, 'node')}. Size ${(+r.stats.width.toFixed(3))} × ${(+r.stats.height.toFixed(3))} ${u}.`;
        st.setWarnings(r.warnings);
        drawPreview(preview, r.shapes, r.stats.bounds, { image: { canvas: imgCanvas, x0: 0, y0: 0, x1: bmp.width * f, y1: bmp.height * f } });
        importBtn.disabled = false;
      } catch (err) {
        summary.textContent = 'Nothing to show.'; st.setError(err.message); st.setWarnings([]);
        clearPreview(preview);
      }
    }
    const runSoon = debounce(run, 150); d.closers.push(() => runSoon.cancel());
    d.onLocal(o.thr, 'input', () => { o.thrNum.value = o.thr.value; runSoon(); });
    d.onLocal(o.thrNum, 'input', () => { o.thr.value = o.thrNum.value; runSoon(); });
    for (const c of [o.invert, o.speckle, o.smooth, o.width]) { d.onLocal(c, 'input', runSoon); d.onLocal(c, 'change', runSoon); }
    d.onLocal(o.auto, 'click', async () => {
      if (!bmp) return;
      const b = copyBitmap();
      try { const r = await job(d, st, 'otsu', { bitmap: b }, 'Finding the best threshold…', { transfer: [b.data.buffer] }); if (r) { o.thr.value = o.thrNum.value = String(r.threshold); run(); } } catch (e) { st.setError(e.message); }
    });
    async function load(file) {
      if (!IMAGE_RE.test(file.name) && !(file.type || '').startsWith('image/')) {
        st.setError(`"${file.name}" is not a bitmap image. Choose a PNG, JPEG, GIF, WebP or BMP file (SVG and DXF files are imported with Import…).`); return;
      }
      st.setError(''); summary.textContent = `Reading ${file.name}…`;
      try {
        bmp = await decodeImage(file);
        imgCanvas = document.createElement('canvas'); imgCanvas.width = bmp.width; imgCanvas.height = bmp.height;
        imgCanvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(bmp.data), bmp.width, bmp.height), 0, 0);
        name = file.name.replace(/\.[^.]+$/, '').slice(0, 100) || 'Trace';
        o.width.value = String(+((bmp.width * MM_PER.px) / MM_PER[u]).toFixed(3));
        if (bmp.scaled) st.setWarnings([`The image is ${bmp.originalWidth}×${bmp.originalHeight}; it was reduced to ${bmp.width}×${bmp.height} pixels for tracing.`]);
        const t = await job(d, st, 'otsu', { bitmap: copyBitmap() }, 'Choosing a threshold…');
        if (t) o.thr.value = o.thrNum.value = String(t.threshold);
      } catch (e) { bmp = null; summary.textContent = 'This image cannot be traced.'; st.setError(e.message); return; }
      run();
    }
    d.onLocal(d.dlg, 'dragover', (e) => e.preventDefault());
    d.onLocal(d.dlg, 'drop', (e) => { e.preventDefault(); e.stopPropagation(); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) load(f); });
    d.onLocal(importBtn, 'click', () => {
      if (!result) return;
      const s = store.getState().job;
      const shapes = placeShapes(unpackShapes(result.shapes), o.place.value, { width: s.material.width, height: s.material.height });
      const before = store.getState().shapes.length;
      const r = store.tryDispatch({ type: 'shapes/replace', remove: [], add: shapes });
      if (!r.ok) { st.setError(`The project rejected this trace: ${r.errors.map((x) => x.message).join('; ')}`); return; }
      setSelection(store.getState().shapes.slice(before).map((x) => x.id)); fit();
      say(`Traced ${name}: ${plural(result.stats.subpaths, 'path')}.`);
      d.close();
    });
    openDialog(d);
    if (initialFile) load(initialFile);
    return d;
  }

  // ------------------------------------------------------------------ export
  function openExport() {
    const d = makeDialog('Export', 'io-export');
    const st = statusBlock(d);
    const state = store.getState();
    const sel = getSelection().filter((id) => state.shapes.some((s) => s.id === id));
    const fmtSel = el('select', { 'aria-label': 'Format' },
      el('option', { value: 'svg', text: 'SVG (.svg): drawing for Inkscape, Illustrator, lasers' }),
      el('option', { value: 'dxf', text: 'DXF (.dxf): CAD and CAM programs' }),
      el('option', { value: 'json', text: 'Project (.camproj.json): everything, reopen with Open…' }));
    const onlySel = el('input', { type: 'checkbox', disabled: sel.length === 0, 'aria-label': 'Selected shapes only' });
    const nameIn = el('input', { type: 'text', maxlength: '120', 'aria-label': 'File name' });
    const info = el('p', { class: 'io-summary', text: '' });
    const go = el('button', { type: 'button', text: 'Export', 'data-act': 'io-do-export' });
    const closeBtn = el('button', { type: 'button', text: 'Cancel', 'data-act': 'io-close' });
    const extOf = (f) => (f === 'svg' ? '.svg' : f === 'dxf' ? '.dxf' : '.camproj.json');
    let edited = false;
    const refreshName = () => { if (!edited) nameIn.value = safeFileName(state.projectName, extOf(fmtSel.value)); };
    const refreshInfo = () => {
      const f = fmtSel.value; const n = onlySel.checked ? sel.length : state.shapes.length;
      info.textContent = `${plural(n, 'shape')} will be exported${f === 'json' ? '' : ' in ' + state.job.units}. ${f === 'json' ? '' : 'Groups are flattened; text is exported as outlines.'}`;
    };
    d.dlg.append(el('h2', { text: 'Export' }), field('Format', fmtSel), el('label', { class: 'io-check' }, onlySel, el('span', { text: `Selected shapes only (${sel.length})` })), field('File name', nameIn), info, st.row, st.error, el('div', { class: 'io-actions' }, go, closeBtn));
    d.onLocal(fmtSel, 'change', () => { refreshName(); refreshInfo(); });
    d.onLocal(onlySel, 'change', refreshInfo);
    d.onLocal(nameIn, 'input', () => { edited = true; });
    d.onLocal(closeBtn, 'click', d.close);
    refreshName(); refreshInfo();
    d.onLocal(go, 'click', async () => {
      go.disabled = true;
      try {
        const f = fmtSel.value;
        const packed = packState(store.getState());
        const r = await job(d, st, 'export', { state: packed.state, format: f, options: { ids: onlySel.checked ? sel : null } }, 'Writing file…', { transfer: packed.transfer });
        if (!r) return;
        let fileName = nameIn.value.trim() || safeFileName(state.projectName, extOf(f));
        if (!fileName.toLowerCase().endsWith(extOf(f))) fileName += extOf(f);
        downloadText(fileName.replace(/[\\/:*?"<>|]+/g, '_'), r.text, r.mime);
        say(`Exported ${fileName} (${(r.text.length / 1024).toFixed(r.text.length > 10240 ? 0 : 1)} KB).`);
        d.close();
      } catch (err) { st.setError(err.message); } finally { go.disabled = false; }
    });
    openDialog(d);
    return d;
  }

  const stl = createStlDialog({ store, client, say, setSelection, fit, makeDialog, openDialog, statusBlock, job, field, fileButton, drawPreview, clearPreview });
  const openStl = stl.openStl;

  // ------------------------------------------------------------------ drag and drop onto the page
  const onDragOver = (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) { e.preventDefault(); document.body.classList.add('io-dragging'); } };
  const onDragEnd = () => document.body.classList.remove('io-dragging');
  const onDrop = (e) => {
    onDragEnd();
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;
    e.preventDefault();
    if (STL_RE.test(f.name)) openStl(f);
    else if (DRAWING_RE.test(f.name)) openImport(f);
    else if (IMAGE_RE.test(f.name) || (f.type || '').startsWith('image/')) openTrace(f);
    else say(`"${f.name}" is not something this page can import. Drop an .svg, .dxf, .stl or image file, or use Open… for project files.`, true);
  };
  on(window, 'dragover', onDragOver); on(window, 'dragleave', (e) => { if (!e.relatedTarget) onDragEnd(); }); on(window, 'drop', onDrop);
  if (buttons.import) on(buttons.import, 'click', () => openImport());
  if (buttons.model) on(buttons.model, 'click', () => openStl());
  if (buttons.trace) on(buttons.trace, 'click', () => openTrace());
  if (buttons.export) on(buttons.export, 'click', () => openExport());

  return { openImport, openTrace, openExport, openStl, destroy() { if (active) active.close(); ac.abort(); document.body.classList.remove('io-dragging'); } };
}
