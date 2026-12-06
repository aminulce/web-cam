/**
 * 3D view: orbit / pan / zoom around the material block, the imported 3D models (height maps), the 2D shapes and the
 * toolpaths. Shows an outline-at-depth line on the model live and can turn it into a vector shape.
 * Renders with WebGL, or on a 2D canvas when WebGL is unavailable (or `?nowebgl`). Redraws only when something changed.
 */
import { el } from './dom.js';
import { createCamera, orbit, pan, zoom, fitCamera, viewPreset, boundsRadius, screenRay, PRESETS } from '../design/camera3d.js';
import { reliefGrid, buildSurface, buildStock, shapeSegments, moveSegments, contourSegments, sceneBounds, surfaceZOf } from '../design/mesh-view.js';
import { createWebGLRenderer, createSoftwareRenderer } from './view3d-render.js';
import { reliefToShape } from './relief-actions.js';
import { getToolpath, onToolpathChange } from './toolpath-service.js';

const num = (v) => { const n = Number(String(v).trim()); return String(v).trim() !== '' && Number.isFinite(n) ? n : NaN; };
const nm = (v) => String(+v.toFixed(3));

function cssColor(name, fallback) {
  const probe = cssColor.probe || (cssColor.probe = document.createElement('canvas').getContext('2d'));
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  probe.fillStyle = '#000'; probe.fillStyle = raw; const s = probe.fillStyle;
  if (s[0] === '#') return [parseInt(s.slice(1, 3), 16) / 255, parseInt(s.slice(3, 5), 16) / 255, parseInt(s.slice(5, 7), 16) / 255, 1];
  const m = /rgba?\(([^)]+)\)/.exec(s); const p = m ? m[1].split(',').map(Number) : [0, 0, 0, 1]; return [p[0] / 255, p[1] / 255, p[2] / 255, p.length > 3 ? p[3] : 1];
}
const scaleZ = (a, zBase, k) => { if (k === 1 || !a.length) return a; const o = Float32Array.from(a); for (let i = 2; i < o.length; i += 3) o[i] = zBase + (o[i] - zBase) * k; return o; };
const cat = (parts) => { let n = 0; for (const p of parts) n += p.length; const o = new Float32Array(n); let k = 0; for (const p of parts) { o.set(p, k); k += p.length; } return o; };

export function createView3D({ store, host, setStatus, setSelection, selectModel = null, forceSoftware = false }) {
  const ac = new AbortController(); const { signal } = ac;
  const on = (t, ev, fn, opt = {}) => t.addEventListener(ev, fn, { signal, ...opt });

  // ---------------------------------------------------------------- DOM
  const canvas = el('canvas', { class: 'v3d-canvas', tabindex: '0', 'aria-label': '3D view. Drag to orbit, right-drag or Shift-drag to pan, wheel to zoom.', role: 'img' });
  const btn = (text, title, fn) => { const b = el('button', { type: 'button', text, title }); on(b, 'click', fn); return b; };
  const check = (label, checked, fn) => { const c = el('input', { type: 'checkbox', checked }); on(c, 'change', () => fn(c.checked)); return el('label', { class: 'v3d-check' }, c, ` ${label}`); };
  const flags = { model: true, stock: true, shapes: true, toolpaths: true, contour: true };
  const viewButtons = Object.keys(PRESETS).map((k) => { const b = btn(k[0].toUpperCase() + k.slice(1), `${k} view`, () => setCam(viewPreset(cam, k), true)); b.dataset.view = k; return b; });
  const fitBtn = btn('Fit', 'Show everything (F, or double-click)', () => fit());
  const exag = el('input', { type: 'number', min: '1', max: '20', step: 'any', value: '1', 'aria-label': 'Depth exaggeration', class: 'v3d-num' });
  const modelSel = el('select', { 'aria-label': 'Model for the outline', hidden: true });
  const depthNum = el('input', { type: 'number', min: '0', step: 'any', value: '0', 'aria-label': 'Outline depth', class: 'v3d-num', 'data-role': 'v3d-depth' });
  const depthRange = el('input', { type: 'range', min: '0', max: '1', step: 'any', value: '0', 'aria-label': 'Outline depth slider', 'data-role': 'v3d-depth-range' });
  const makeContour = btn('Make outline shape', 'Create a vector shape from the outline at this depth (one undo step)', () => makeShape('contour'));
  const makeSil = btn('Make silhouette', 'Create a vector shape from the model as seen from above', () => makeShape('silhouette'));
  const info = el('span', { class: 'v3d-info', role: 'status', 'aria-live': 'polite' });
  const bar1 = el('div', { class: 'v3d-bar', role: 'toolbar', 'aria-label': '3D view' }, ...viewButtons, fitBtn,
    check('Model', true, (v) => { flags.model = v; rebuild(); }), check('Stock', true, (v) => { flags.stock = v; rebuild(); }), check('Shapes', true, (v) => { flags.shapes = v; rebuild(); }), check('Toolpaths', true, (v) => { flags.toolpaths = v; rebuild(); }),
    el('label', { class: 'v3d-check' }, 'Depth ×', exag), info);
  const bar2 = el('div', { class: 'v3d-bar v3d-outline', role: 'group', 'aria-label': 'Outline at a depth', hidden: true }, check('Outline line at depth', true, (v) => { flags.contour = v; rebuild(); }), modelSel,
    depthRange, depthNum, makeContour, makeSil);
  const hint = el('div', { class: 'v3d-hint', text: 'Drag: orbit · Right-drag or Shift-drag: pan · Wheel: zoom · Double-click: fit · Keys: arrows, + −, F, 1–4' });
  host.replaceChildren(bar1, bar2, canvas, hint);

  // ---------------------------------------------------------------- state
  let canvasRef = canvas; let cam = createCamera({ yaw: 35, pitch: 32, dist: 100 }); let visible = false; let fitted = false; let renderer = null; let sceneBoundsNow = null; let dirty = true; let raf = 0; let sceneInfo = { triangles: 0, surfaces: 0, segments: 0 };
  let sceneState = null; let selectedId = null; let depthTouched = false; let modelPicked = null; let downAt = null;
  const surfaceCache = new WeakMap(); const pathCache = new WeakMap();

  // A canvas that has been given a WebGL context can never give a 2D one, so a failed WebGL attempt or a lost context gets a fresh canvas.
  function freshCanvas() { const c = canvasRef.cloneNode(false); canvasRef.replaceWith(c); rebindCanvas(c); }
  const needsRenderer = () => {
    if (renderer && !renderer.lost) return;
    if (renderer) { renderer.dispose(); renderer = null; freshCanvas(); }
    if (!forceSoftware) renderer = createWebGLRenderer(canvasRef);
    if (!renderer) { freshCanvas(); renderer = createSoftwareRenderer(canvasRef); }
  };

  function rebuild() {
    if (!visible) { sceneState = null; return; }
    const state = store.getState(); needsRenderer(); const maxSide = renderer.maxSide; const zBase = surfaceZOf(state.job); const k = Math.max(1, Math.min(20, num(exag.value) || 1));
    const stock = buildStock(state.job);
    const surfaces = flags.model ? state.reliefs.map((r) => { let per = surfaceCache.get(r); if (!per) { per = new Map(); surfaceCache.set(r, per); } const key = `${maxSide}|${k}|${zBase}`; let s = per.get(key); if (!s) { s = buildSurface(reliefGrid(r, maxSide), { zBase, zScale: k }); per.set(key, s); } return s; }) : [];
    let shapes = flags.shapes ? shapeSegments(state.shapes, zBase) : new Float32Array(0);
    const picked = modelPicked ? state.reliefs.find((r) => r.id === modelPicked) : null;
    if (picked && flags.model) { // frame around the selected model at the stock surface
      const x0 = picked.x; const y0 = picked.y; const x1 = x0 + picked.cols * picked.cell; const y1 = y0 + picked.rows * picked.cell;
      const f = new Float32Array([x0, y0, zBase, x1, y0, zBase, x1, y0, zBase, x1, y1, zBase, x1, y1, zBase, x0, y1, zBase, x0, y1, zBase, x0, y0, zBase]);
      const merged = new Float32Array(shapes.length + f.length); merged.set(shapes); merged.set(f, shapes.length); shapes = merged;
    }
    let rapid = new Float32Array(0); let feed = new Float32Array(0);
    if (flags.toolpaths && state.operations.length) {
      const rp = []; const fd = [];
      for (const op of state.operations) { const res = getToolpath(state, op); if (!res || !res.moves || !res.moves.length) continue; let seg = pathCache.get(res); if (!seg) { seg = moveSegments(res.moves); pathCache.set(res, seg); } rp.push(seg.rapid); fd.push(seg.feed); }
      rapid = scaleZ(cat(rp), zBase, k); feed = scaleZ(cat(fd), zBase, k);
    }
    // outline-at-depth controls follow the models
    bar2.hidden = state.reliefs.length === 0;
    if (state.reliefs.length) {
      if (!selectedId || !state.reliefs.some((r) => r.id === selectedId)) selectedId = state.reliefs[0].id;
      if (modelSel.options.length !== state.reliefs.length || [...modelSel.options].some((o, i) => o.value !== state.reliefs[i].id || o.textContent !== state.reliefs[i].name)) modelSel.replaceChildren(...state.reliefs.map((r) => el('option', { value: r.id, text: r.name, selected: r.id === selectedId })));
      modelSel.value = selectedId; modelSel.hidden = state.reliefs.length < 2;
    }
    const rec = state.reliefs.find((r) => r.id === selectedId) || null;
    let contour = new Float32Array(0);
    if (rec) {
      const maxDepth = Math.max(rec.zMax - rec.zMin, 1e-9); depthRange.max = String(maxDepth); depthRange.step = String(maxDepth / 400);
      if (!depthTouched) { depthNum.value = String(+(maxDepth * 0.3).toPrecision(3)); depthRange.value = depthNum.value; }
      const d = num(depthNum.value);
      if (flags.contour && Number.isFinite(d) && d >= 0) contour = scaleZ(contourSegments(reliefGrid(rec, maxSide), d, zBase).segments, zBase, k);
    }
    const reliefs = flags.model ? state.reliefs : [];
    sceneState = { surfaces, stockEdges: flags.stock ? scaleZ(stock.edges, zBase, k) : new Float32Array(0), stockTop: !surfaces.length && !(rapid.length + feed.length) && flags.stock ? scaleZ(stock.top, zBase, k) : null, shapes, rapid, feed, contour };
    renderer.setScene(sceneState);
    const b = sceneBounds({ job: state.job, reliefs, zBase }); b.min[2] = zBase + (b.min[2] - zBase) * k; b.max[2] = zBase + (b.max[2] - zBase) * k; sceneBoundsNow = b;
    sceneInfo = { triangles: surfaces.reduce((n, s) => n + s.triangleCount, 0), surfaces: surfaces.length, segments: (shapes.length + rapid.length + feed.length + contour.length) / 6 };
    info.textContent = `${renderer.name}${sceneInfo.triangles ? ` · ${sceneInfo.triangles.toLocaleString()} triangles` : ''}`;
    canvasRef.dataset.renderer = renderer.name.toLowerCase();
    if (!fitted) fit(false);
    invalidate();
  }

  function makeShape(kind) {
    const rec = store.getState().reliefs.find((r) => r.id === selectedId); if (!rec) return;
    const r = reliefToShape(store, rec, kind, num(depthNum.value));
    if (r.ids && setSelection) setSelection(r.ids);
    setStatus(r.message, !r.ok); info.textContent = r.message;
  }

  // ---------------------------------------------------------------- camera + drawing
  const size = () => { const r = canvasRef.getBoundingClientRect(); const dpr = window.devicePixelRatio || 1; return { cw: Math.max(1, r.width), ch: Math.max(1, r.height), w: Math.max(1, Math.round(r.width * dpr)), h: Math.max(1, Math.round(r.height * dpr)) }; };
  function limits() { const rad = sceneBoundsNow ? boundsRadius(sceneBoundsNow) : 100; return { min: Math.max(rad * 0.01, 1e-3), max: rad * 60 + 1 }; }
  function setCam(c, animateless) { cam = c; void animateless; invalidate(); }
  function fit(redraw = true) {
    if (!sceneBoundsNow) return; const { cw, ch } = size(); cam = fitCamera(cam, sceneBoundsNow, cw / ch); fitted = true; if (redraw) invalidate();
  }
  function invalidate() { dirty = true; if (!raf && visible) raf = requestAnimationFrame(draw); }
  function colors() {
    const mat = cssColor('--material', '#e8d3a8'); const edge = cssColor('--material-edge', '#9b7b3e'); const sh = cssColor('--shape-stroke', '#1b4fb0'); const bg = cssColor('--canvas-bg', '#fbfbfc');
    const dark = bg[0] + bg[1] + bg[2] < 1.5;
    return { bg, lo: dark ? [0.28, 0.4, 0.62] : [0.45, 0.55, 0.75], hi: dark ? [0.95, 0.82, 0.55] : [0.93, 0.78, 0.5], stock: [edge[0], edge[1], edge[2], 1], stockTop: [mat[0], mat[1], mat[2], 1], shape: [sh[0], sh[1], sh[2], 1], rapid: [...cssColor('--tp-rapid', '#5a6478').slice(0, 3), 0.85], feed: [...cssColor('--tp-cut', '#0a8f5a').slice(0, 3), 1], contour: [...cssColor('--tp-cut-active', '#e0245e').slice(0, 3), 1] };
  }
  function draw() {
    raf = 0; if (!visible || !renderer || !dirty) return; dirty = false;
    const { cw, ch, w, h } = size(); if (canvasRef.width !== w || canvasRef.height !== h) { canvasRef.width = w; canvasRef.height = h; }
    try { renderer.render(cam, w, h, sceneBoundsNow ? boundsRadius(sceneBoundsNow) : 100, colors()); if (renderer.lost) throw new Error('context lost'); } catch (err) {
      if (renderer.name === 'WebGL') { console.error('WebGL failed, using the software renderer:', err); forceSoftwareNow(); } else console.error(err);
    }
    void cw; void ch;
  }
  function forceSoftwareNow() {
    forceSoftware = true; if (renderer) renderer.dispose(); renderer = null; freshCanvas(); rebuild();
  }

  // ---------------------------------------------------------------- input
  const pointers = new Map(); let drag = null;
  function rebindCanvas(c) { canvasRef = c; bindInput(c); }
  function bindInput(c) {
    c.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    c.addEventListener('pointerdown', (e) => {
      c.focus({ preventScroll: true }); c.setPointerCapture(e.pointerId); pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      downAt = pointers.size === 1 && e.button === 0 && !e.shiftKey ? { x: e.clientX, y: e.clientY, moved: false } : null;
      const grab = pointers.size === 1 && e.button === 0 && !e.shiftKey && modelPicked && selectModel ? modelAt(e.clientX, e.clientY) : null;
      if (grab && grab.id === modelPicked) { const pp = planePoint(e.clientX, e.clientY); drag = pp ? { mode: 'model', last: pp, id: grab.id, t: 0 } : { mode: 'orbit' }; }
      else if (pointers.size === 1) drag = { mode: e.button === 1 || e.button === 2 || e.shiftKey ? 'pan' : 'orbit' }; else if (pointers.size === 2) drag = { mode: 'pinch', d: pinchDist(), c: pinchCenter() };
    }, { signal });
    c.addEventListener('pointermove', (e) => {
      const p = pointers.get(e.pointerId); if (!p || !drag) return; if (downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 4) downAt.moved = true; const dx = e.clientX - p.x; const dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY; const { cw, ch } = size();
      if (drag.mode === 'model') {
        if (!downAt || !downAt.moved) return;
        const now = performance.now(); if (now - drag.t < 70) return;
        const pp = planePoint(e.clientX, e.clientY); const rec = store.getState().reliefs.find((q) => q.id === drag.id);
        if (pp && rec) { drag.t = now; const r2 = store.tryDispatch({ type: 'reliefs/update', id: rec.id, x: rec.x + pp.x - drag.last.x, y: rec.y + pp.y - drag.last.y }, { coalesceKey: `move3d:${rec.id}:${drag.startKey || (drag.startKey = now)}` }); if (r2.ok) drag.last = pp; }
        return;
      }
      if (drag.mode === 'orbit') cam = orbit(cam, dx, dy); else if (drag.mode === 'pan') cam = pan(cam, dx, dy, ch);
      else if (drag.mode === 'pinch' && pointers.size >= 2) { const d = pinchDist(); const ce = pinchCenter(); const r = c.getBoundingClientRect(); if (drag.d > 0 && d > 0) cam = zoom(cam, drag.d / d, { x: ce.x - r.left, y: ce.y - r.top }, cw, ch, limits()); cam = pan(cam, ce.x - drag.c.x, ce.y - drag.c.y, ch); drag.d = d; drag.c = ce; }
      invalidate();
    }, { signal });
    const up = (e) => {
      if (drag && drag.mode === 'model' && downAt && downAt.moved && e.type === 'pointerup') { const pp = planePoint(e.clientX, e.clientY); const rec = store.getState().reliefs.find((q) => q.id === drag.id); if (pp && rec && (pp.x !== drag.last.x || pp.y !== drag.last.y)) store.tryDispatch({ type: 'reliefs/update', id: rec.id, x: rec.x + pp.x - drag.last.x, y: rec.y + pp.y - drag.last.y }, { coalesceKey: `move3d:${rec.id}:${drag.startKey}` }); }
      if (e.type === 'pointerup' && downAt && !downAt.moved && pointers.size === 1) pickAt(e.clientX, e.clientY); downAt = null; pointers.delete(e.pointerId); drag = pointers.size === 1 ? { mode: 'orbit' } : pointers.size === 0 ? null : drag; };
    c.addEventListener('pointerup', up, { signal }); c.addEventListener('pointercancel', up, { signal });
    c.addEventListener('wheel', (e) => { e.preventDefault(); const r = c.getBoundingClientRect(); const f = Math.exp(Math.max(-300, Math.min(300, e.deltaY)) * 0.0015); cam = zoom(cam, f, { x: e.clientX - r.left, y: e.clientY - r.top }, r.width, r.height, limits()); invalidate(); }, { signal, passive: false });
    c.addEventListener('dblclick', () => fit(), { signal });
    c.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return; let used = true; const { ch } = size();
      switch (e.key) {
        case 'ArrowLeft': cam = e.shiftKey ? pan(cam, 30, 0, ch) : orbit(cam, -12, 0); break; case 'ArrowRight': cam = e.shiftKey ? pan(cam, -30, 0, ch) : orbit(cam, 12, 0); break;
        case 'ArrowUp': cam = e.shiftKey ? pan(cam, 0, 30, ch) : orbit(cam, 0, -12); break; case 'ArrowDown': cam = e.shiftKey ? pan(cam, 0, -30, ch) : orbit(cam, 0, 12); break;
        case '+': case '=': cam = zoom(cam, 0.85, null, 0, 0, limits()); break; case '-': case '_': cam = zoom(cam, 1 / 0.85, null, 0, 0, limits()); break;
        case 'f': case 'F': fit(false); break; case '1': cam = viewPreset(cam, 'top'); break; case '2': cam = viewPreset(cam, 'front'); break; case '3': cam = viewPreset(cam, 'right'); break; case '4': cam = viewPreset(cam, 'iso'); break;
        default: used = false;
      }
      if (used) { e.preventDefault(); e.stopPropagation(); invalidate(); }
    }, { signal });
  }
  /** Click on the 3D view: select the model under the cursor (its bounding box in the scene), or clear the selection. */
  function modelAt(cx, cy) {
    const state = store.getState(); if (!state.reliefs.length) return null;
    const r = canvasRef.getBoundingClientRect(); const ray = screenRay(cam, cx - r.left, cy - r.top, r.width, r.height);
    const zBase = surfaceZOf(state.job); const k = Math.max(1, Math.min(20, num(exag.value) || 1));
    let best = null; let bt = Infinity;
    for (const rec of state.reliefs) {
      const lo = [rec.x, rec.y, zBase + rec.zMin * k]; const hi = [rec.x + rec.cols * rec.cell, rec.y + rec.rows * rec.cell, zBase + rec.zMax * k];
      let t0 = 0; let t1 = Infinity; let ok = true;
      for (let a = 0; a < 3 && ok; a++) {
        const d = ray.dir[a]; const o = ray.origin[a];
        if (Math.abs(d) < 1e-12) { if (o < lo[a] || o > hi[a]) ok = false; continue; }
        let ta = (lo[a] - o) / d; let tb = (hi[a] - o) / d; if (ta > tb) [ta, tb] = [tb, ta];
        t0 = Math.max(t0, ta); t1 = Math.min(t1, tb); if (t0 > t1) ok = false;
      }
      if (ok && t0 < bt) { bt = t0; best = rec; }
    }
    return best;
  }
  function pickAt(cx, cy) {
    if (!selectModel || !visible) return;
    const best = modelAt(cx, cy);
    selectModel(best ? best.id : null);
  }
  /** Point where the ray through the pixel meets the horizontal plane at the stock surface (world X, Y), or null. */
  function planePoint(cx, cy) {
    const r = canvasRef.getBoundingClientRect(); const ray = screenRay(cam, cx - r.left, cy - r.top, r.width, r.height);
    if (Math.abs(ray.dir[2]) < 1e-6) return null;
    const t = (surfaceZOf(store.getState().job) - ray.origin[2]) / ray.dir[2]; if (!(t > 0)) return null;
    return { x: ray.origin[0] + ray.dir[0] * t, y: ray.origin[1] + ray.dir[1] * t };
  }
  const pinchDist = () => { const [a, b] = [...pointers.values()]; return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0; };
  const pinchCenter = () => { const [a, b] = [...pointers.values()]; return a && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : { x: 0, y: 0 }; };
  bindInput(canvas);

  on(depthNum, 'input', () => { depthTouched = true; const d = num(depthNum.value); if (Number.isFinite(d)) depthRange.value = String(d); rebuild(); });
  on(depthRange, 'input', () => { depthTouched = true; depthNum.value = String(+Number(depthRange.value).toPrecision(4)); rebuild(); });
  on(exag, 'input', () => { const k = num(exag.value); if (k >= 1 && k <= 20) { rebuild(); if (fitted) fit(); } });
  on(modelSel, 'change', () => { selectedId = modelSel.value; depthTouched = false; rebuild(); });
  const ro = new ResizeObserver(() => invalidate()); ro.observe(host);
  let destroyed = false; let rebuildTimer = 0;
  const later = () => { if (visible && !destroyed) { clearTimeout(rebuildTimer); rebuildTimer = setTimeout(() => { rebuildTimer = 0; if (!destroyed) rebuild(); }, 30); } };
  const unsub = store.subscribe(later);
  const offToolpaths = onToolpathChange(later);
  const themeObs = new MutationObserver(() => invalidate()); themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  const api = {
    get canvas() { return canvasRef; },
    /** The model highlighted in the 3D view (also the one the outline controls act on). */
    setSelectedModel(id) { if (id === modelPicked) return; modelPicked = id; if (id) { selectedId = id; depthTouched = false; } if (visible) rebuild(); },
    pickAt,
    show() { visible = true; host.hidden = false; rebuild(); invalidate(); try { canvasRef.focus({ preventScroll: true }); } catch { /* ignore */ } },
    hide() { visible = false; host.hidden = true; },
    toggle() { if (visible) api.hide(); else api.show(); return visible; },
    isVisible: () => visible,
    getCamera: () => cam, setCamera(c) { cam = c; invalidate(); }, fit: () => fit(), preset(name) { cam = viewPreset(cam, name); invalidate(); },
    get rendererName() { return renderer ? renderer.name : null; }, stats: () => ({ ...sceneInfo, bounds: sceneBoundsNow }),
    refresh() { rebuild(); }, drawNow() { dirty = true; draw(); },
    destroy() { if (destroyed) return; destroyed = true; clearTimeout(rebuildTimer); themeObs.disconnect(); ac.abort(); ro.disconnect(); unsub(); offToolpaths(); if (raf) cancelAnimationFrame(raf); if (renderer) renderer.dispose(); host.replaceChildren(); },
  };
  host.hidden = true;
  return api;
}
