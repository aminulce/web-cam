/**
 * "Import 3D model (STL)" dialog. The file is parsed in the io worker (task stl-load) and stays there; every option
 * change asks the worker for a new result (stl-build): a height-map relief, slice outlines or a silhouette.
 * Nothing touches the project until the Import button, which makes one undoable step.
 */
import { el } from './dom.js';
import { MAX_STL_BYTES } from '../io/import/stl.js';
import { ORIENTATIONS } from '../design/mesh.js';
import { unpackShapes } from '../io/pack.js';
import { codesToBase64, MAX_RELIEF_CELLS, MAX_RELIEF_SIDE } from '../design/relief.js';
import { STL_UNITS } from '../io/stl-task.js';

export const STL_RE = /\.stl$/i;
const num = (v, d) => { const n = Number(v); return v !== '' && Number.isFinite(n) ? n : d; };
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
const debounce = (fn, ms) => { let t = 0; const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; d.cancel = () => clearTimeout(t); return d; };
const UNIT_TEXT = { mm: 'Millimetres', cm: 'Centimetres', m: 'Metres', in: 'Inches', ft: 'Feet' };

export function createStlDialog(kit) {
  const { store, client, say, setSelection, fit, makeDialog, openDialog, statusBlock, job, field, fileButton } = kit;
  const units = () => store.getState().job.units;

  function openStl(initialFile = null) {
    const d = makeDialog('Import 3D model', 'io-stl');
    const st = statusBlock(d);
    const u = units();
    const sel = (label, opts, value) => el('select', { 'aria-label': label }, ...opts.map(([v, t]) => el('option', { value: v, text: t, selected: v === value })));
    const o = {
      units: sel('Model units', STL_UNITS.map((k) => [k, UNIT_TEXT[k]]), u in UNIT_TEXT ? u : 'mm'),
      scale: el('input', { type: 'number', value: '100', min: '0.001', step: 'any', 'aria-label': 'Scale percent' }),
      orient: sel('Orientation', Object.entries(ORIENTATIONS).map(([k, v]) => [k, v.label]), 'z-up'),
      mode: sel('Result', [['relief', 'Height map (for 3D roughing and finishing)'], ['slice', 'Outline at a depth (vectors)'], ['silhouette', 'Outline seen from above (vectors)']], 'relief'),
      cell: el('input', { type: 'number', min: '0', step: 'any', 'aria-label': `Cell size (${u})` }),
      zScale: el('input', { type: 'number', value: '100', min: '0.001', step: 'any', 'aria-label': 'Depth scale percent' }),
      depth: el('input', { type: 'number', value: '0', min: '0', step: 'any', 'aria-label': `Depth below the top (${u})` }),
      place: sel('Placement', [['origin', 'Lower-left at (0, 0)'], ['center', 'Centre on the material'], ['keep', 'Keep original position']], 'origin'),
    };
    const resNote = el('small', { text: '' });
    const sizeNote = el('p', { class: 'io-summary', 'aria-live': 'polite', text: '' });
    const preview = el('canvas', { class: 'io-preview', 'aria-label': 'Preview of the model seen from above' });
    const summary = el('p', { class: 'io-summary', 'aria-live': 'polite', text: 'Choose a binary or ASCII .stl file, or drop one here.' });
    const importBtn = el('button', { type: 'button', text: 'Import', disabled: true, 'data-act': 'io-do-import' });
    const closeBtn = el('button', { type: 'button', text: 'Cancel', 'data-act': 'io-close' });
    const picker = fileButton('.stl,model/stl,application/sla', (f) => load(f), 'Choose STL file');
    const rowCell = field(`Cell size (${u})`, o.cell, 'Smaller = more detail, bigger files.');
    const rowZ = field('Depth scale (%)', o.zScale, 'Stretch or squash the model height only.');
    const rowDepth = field(`Depth below the top (${u})`, o.depth, '0 = the top surface.');
    d.dlg.append(
      el('h2', { text: 'Import 3D model (STL)' }),
      el('div', { class: 'io-grid' },
        el('div', { class: 'io-col' }, field('File', picker, `Binary or ASCII STL, up to ${MAX_STL_BYTES / 1048576} MB. Read in the background.`),
          field('Model units', o.units, 'STL files carry no units; choose what the model was drawn in.'), field('Scale (%)', o.scale),
          field('Orientation', o.orient, 'Which model axis points up toward the cutter.'), field('Result', o.mode), rowCell, resNote, rowZ, rowDepth, field('Placement', o.place)),
        el('div', { class: 'io-col' }, preview, summary, sizeNote)),
      st.row, st.error, st.warns,
      el('div', { class: 'io-actions' }, importBtn, closeBtn));
    d.onLocal(closeBtn, 'click', d.close);

    let file = null; let loaded = null; let result = null; let gen = 0; let cellTouched = false; let infoGen = 0;
    const baseName = () => (file ? file.name.replace(/\.[^.]+$/, '') : 'Model').slice(0, 100) || 'Model';
    const syncRows = () => { const m = o.mode.value; rowCell.hidden = m === 'slice'; resNote.hidden = m === 'slice'; rowZ.hidden = m !== 'relief'; rowDepth.hidden = m !== 'slice'; };

    const options = () => {
      const scale = num(o.scale.value, NaN); const zs = num(o.zScale.value, NaN); const mode = o.mode.value;
      if (!(scale > 0)) throw Object.assign(new Error('The scale must be a number greater than zero.'), { name: 'ImportError' });
      if (mode === 'relief' && !(zs > 0)) throw Object.assign(new Error('The depth scale must be a number greater than zero.'), { name: 'ImportError' });
      const cell = num(o.cell.value, NaN);
      if (mode !== 'slice' && !(cell > 0)) throw Object.assign(new Error('The cell size must be a number greater than zero.'), { name: 'ImportError' });
      const depth = num(o.depth.value, NaN);
      if (mode === 'slice' && !(depth >= 0)) throw Object.assign(new Error('The depth must be zero or more.'), { name: 'ImportError' });
      const s = store.getState().job;
      return { units: o.units.value, scale: scale / 100, zScale: mode === 'relief' ? zs / 100 : 1, orientation: o.orient.value, mode, cell, depth, simplify: mode === 'slice' ? 0 : 0, place: o.place.value, targetUnits: s.units, material: { width: s.material.width, height: s.material.height }, name: baseName() };
    };

    /** Suggest a cell size (about 800 cells on the long side) from the model's size. */
    async function refreshInfo() {
      if (!loaded || d.isClosed()) return;
      const my = ++infoGen;
      try {
        const sc = num(o.scale.value, 100) / 100; const zs = 1;
        const s = store.getState().job;
        const info = await job(d, st, 'stl-build', { token: loaded.token, options: { units: o.units.value, scale: sc > 0 ? sc : 1, zScale: zs, orientation: o.orient.value, mode: 'info', place: o.place.value, targetUnits: s.units, material: { width: s.material.width, height: s.material.height } } }, 'Measuring…', { soft: true });
        if (!info || my !== infoGen) return;
        const [w, h, dd] = info.info.size; const nm = (v) => +v.toFixed(Math.abs(v) < 10 ? 3 : 1);
        sizeNote.textContent = `Size ${nm(w)} × ${nm(h)} × ${nm(dd)} ${s.units} (width × height × thickness).`;
        if (!cellTouched) {
          const long = Math.max(w, h); const nice = (v) => { const e = 10 ** Math.floor(Math.log10(v)); const f = v / e; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * e; };
          const side = Math.max(w, h) / MAX_RELIEF_SIDE; const c = Math.max(nice(long / 800), side * 1.01);
          o.cell.value = String(+c.toPrecision(2));
        }
        const c = num(o.cell.value, NaN);
        if (c > 0) { const cols = Math.ceil(w / c); const rows = Math.ceil(h / c); resNote.textContent = `${cols.toLocaleString()} × ${rows.toLocaleString()} cells${cols > MAX_RELIEF_SIDE || rows > MAX_RELIEF_SIDE || cols * rows > MAX_RELIEF_CELLS ? ' (too many: use a larger cell size)' : ''}.`; }
      } catch (e) { if (e.code === 'STL_EVICTED') await reload(); else if (e.name !== 'AbortError') st.setError(e.message); }
    }

    async function reload() {
      if (!file || d.isClosed()) return;
      const buf = await file.arrayBuffer();
      loaded = await job(d, st, 'stl-load', { buffer: buf }, `Reading ${file.name}…`, { transfer: [buf] });
    }

    async function run() {
      result = null; importBtn.disabled = true;
      if (!loaded || d.isClosed()) return;
      let opts;
      try { opts = options(); } catch (e) { st.setError(e.message); return; }
      const my = ++gen; const key = formKey();
      try {
        let r;
        try { r = await job(d, st, 'stl-build', { token: loaded.token, options: opts }, opts.mode === 'relief' ? 'Building the height map…' : 'Working…', { soft: true }); } catch (e) {
          if (e.code !== 'STL_EVICTED') throw e;
          await reload(); if (!loaded || my !== gen) return;
          r = await job(d, st, 'stl-build', { token: loaded.token, options: opts }, 'Building…', { soft: true });
        }
        if (!r || my !== gen || key !== formKey() || d.isClosed()) return; // stale: the options changed while it was being built
        result = r; builtKey = key;
        const w = r.info.size; const nm = (v) => +v.toFixed(3);
        if (r.kind === 'relief') {
          summary.textContent = `Height map ${r.relief.cols.toLocaleString()} × ${r.relief.rows.toLocaleString()} cells, depth ${nm(-r.relief.zMin)} ${units()} below the top.`;
          const c = preview.getContext('2d'); const dpr = window.devicePixelRatio || 1; const cw = preview.clientWidth || 360; const ch = preview.clientHeight || 220;
          preview.width = Math.round(cw * dpr); preview.height = Math.round(ch * dpr); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, cw, ch);
          const tmp = document.createElement('canvas'); tmp.width = r.preview.width; tmp.height = r.preview.height;
          tmp.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(r.preview.rgba), r.preview.width, r.preview.height), 0, 0);
          const k = Math.min((cw - 20) / r.preview.width, (ch - 20) / r.preview.height); const iw = r.preview.width * k; const ih = r.preview.height * k;
          c.drawImage(tmp, (cw - iw) / 2, (ch - ih) / 2, iw, ih);
        } else {
          summary.textContent = `${plural(r.stats.subpaths, 'outline')}, ${plural(r.stats.nodes, 'node')}. Size ${nm(r.stats.width)} × ${nm(r.stats.height)} ${units()}.`;
          kit.drawPreview(preview, r.shapes, r.stats.bounds);
        }
        void w;
        st.setWarnings([...loaded.warnings, ...r.warnings]);
        importBtn.disabled = false;
      } catch (err) {
        summary.textContent = 'Nothing to show.'; st.setError(err.message); st.setWarnings(loaded ? loaded.warnings : []); kit.clearPreview(preview);
      }
    }
    // One update loop: measuring and building never run at the same time, and a newer change interrupts the older job.
    let dirtyInfo = false; let dirtyRun = false; let busy = false; let loading = false;
    async function pump() {
      if (busy) return; busy = true;
      try {
        while (dirtyInfo || dirtyRun) {
          if (dirtyInfo) { dirtyInfo = false; dirtyRun = true; await refreshInfo(); }
          if (dirtyRun) { dirtyRun = false; await run(); }
        }
      } finally { busy = false; }
    }
    const mark = (info) => { if (info) dirtyInfo = true; dirtyRun = true; if (loading) return; if (busy) d.cancelJob(); pump(); };
    // Never import a result that no longer matches the options; but a blur 'change' event with unchanged values must not discard a good result.
    const formKey = () => JSON.stringify(Object.values(o).map((c) => c.value));
    let builtKey = null;
    const invalidate = () => { result = null; importBtn.disabled = true; };
    const edited = (schedule) => () => { if (formKey() === builtKey && result) return; invalidate(); schedule(); };
    const runSoon = debounce(() => mark(false), 300); const infoSoon = debounce(() => mark(true), 250);
    d.closers.push(() => { runSoon.cancel(); infoSoon.cancel(); dirtyInfo = dirtyRun = false; });
    for (const c of [o.units, o.scale, o.orient, o.place]) for (const ev of ['input', 'change']) d.onLocal(c, ev, edited(() => infoSoon()));
    for (const c of [o.zScale, o.depth]) for (const ev of ['input', 'change']) d.onLocal(c, ev, edited(() => runSoon()));
    for (const ev of ['input', 'change']) d.onLocal(o.cell, ev, () => { if (formKey() === builtKey && result) return; cellTouched = true; invalidate(); runSoon(); });
    d.onLocal(o.mode, 'change', () => { syncRows(); if (formKey() === builtKey && result) return; invalidate(); runSoon(); });

    async function load(f) {
      if (!STL_RE.test(f.name)) { st.setError(`"${f.name}" is not an STL file. Choose a .stl file (SVG and DXF files are imported with Import…).`); return; }
      if (f.size > MAX_STL_BYTES) { st.setError(`This file is ${(f.size / 1048576).toFixed(0)} MB; the limit is ${MAX_STL_BYTES / 1048576} MB.`); return; }
      st.setError(''); st.setWarnings([]); result = null; importBtn.disabled = true; loaded = null; file = f; cellTouched = false; loading = true; dirtyInfo = dirtyRun = false; runSoon.cancel(); infoSoon.cancel();
      summary.textContent = `Reading ${f.name}…`; sizeNote.textContent = '';
      try { await reload(); } catch (e) { loaded = null; loading = false; if (e.name === 'AbortError') return; summary.textContent = 'This file cannot be imported.'; st.setError(e.message); kit.clearPreview(preview); return; }
      loading = false;
      if (!loaded) return;
      summary.textContent = `${plural(loaded.count, 'triangle')} (${loaded.format}).`;
      st.setWarnings(loaded.warnings);
      syncRows();
      mark(true);
    }
    d.onLocal(d.dlg, 'dragover', (e) => e.preventDefault());
    d.onLocal(d.dlg, 'drop', (e) => { e.preventDefault(); e.stopPropagation(); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) load(f); });

    d.onLocal(importBtn, 'click', () => {
      if (!result) return;
      importBtn.disabled = true;
      if (result.kind === 'relief') {
        const rl = result.relief;
        const rec = { name: baseName(), source: file ? file.name.slice(0, 200) : '', cols: rl.cols, rows: rl.rows, cell: rl.cell, x: rl.x, y: rl.y, zMin: rl.zMin, zMax: rl.zMax, data: codesToBase64(result.codes) };
        const r = store.tryDispatch({ type: 'reliefs/add', relief: rec });
        if (!r.ok) { st.setError(`The project rejected this model: ${r.errors.map((x) => x.message).join('; ')}`); importBtn.disabled = false; return; }
        fit(); say(`Imported 3D model ${rec.name} (${rl.cols} × ${rl.rows} cells).`);
      } else {
        const before = store.getState().shapes.length;
        const r = store.tryDispatch({ type: 'shapes/replace', remove: [], add: unpackShapes(result.shapes) });
        if (!r.ok) { st.setError(`The project rejected this import: ${r.errors.map((x) => x.message).join('; ')}`); importBtn.disabled = false; return; }
        setSelection(store.getState().shapes.slice(before).map((s) => s.id)); fit(); say(`Imported ${plural(result.stats.subpaths, 'outline')} from ${file ? file.name : 'the model'}.`);
      }
      d.close();
    });
    syncRows();
    openDialog(d);
    if (initialFile) load(initialFile);
    return d;
  }
  return { openStl };
}
