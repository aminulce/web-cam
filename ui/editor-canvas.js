/**
 * Hi-DPI editor canvas: view (pan / zoom / rotate), grid, rendering, and pointer routing to the active tool.
 * Every listener is registered with one AbortController signal and removed by destroy().
 */
import { materialBounds } from '../state/job.js';
import { drawReliefs, reliefBounds } from './relief-layer.js';
import { createView, zoomAt, rotateAt, panBy, fitBounds, visibleBounds, niceStep } from '../design/view.js';
import { flattenSubpath } from '../design/flatten.js';
import { shapeBounds, unionBounds, boxHandles } from '../design/hit.js';
import { snapPoint } from '../design/snap.js';
import { drawDimensionItems, drawTabMarkers } from './dim-draw.js';
import { shapeDimensions, tabMarkers, tabLabel } from '../design/dimensions.js';

const subCache = new WeakMap();
const shapePath = (shape) => {
  let p = subCache.get(shape);
  if (!p) {
    p = { fill: new Path2D(), line: new Path2D() };
    for (const ring of shape.rings) { ring.forEach((pt, i) => (i ? p.fill.lineTo(pt.x, pt.y) : p.fill.moveTo(pt.x, pt.y))); p.fill.closePath(); }
    for (const l of shape.strokes || []) l.forEach((pt, i) => (i ? p.line.lineTo(pt.x, pt.y) : p.line.moveTo(pt.x, pt.y)));
    subCache.set(shape, p);
  }
  return p;
};

function subpathsToPath(subpaths, tol) {
  const p = new Path2D();
  for (const sp of subpaths) {
    const pts = flattenSubpath(sp, tol);
    pts.forEach((pt, i) => (i ? p.lineTo(pt.x, pt.y) : p.moveTo(pt.x, pt.y)));
    if (sp.closed && pts.length) p.closePath();
  }
  return p;
}

const overlayPaths = new WeakMap();
function overlayPath(result) {
  let p = overlayPaths.get(result);
  if (!p) {
    p = { cut: new Path2D(), rapid: new Path2D(), plunge: new Path2D() };
    let prev = null;
    for (const m of result.moves) {
      if (prev) {
        if (m.type === 'cut') { p.cut.moveTo(prev.x, prev.y); p.cut.lineTo(m.x, m.y); }
        else if (m.type === 'rapid' && (m.x !== prev.x || m.y !== prev.y)) { p.rapid.moveTo(prev.x, prev.y); p.rapid.lineTo(m.x, m.y); }
        else if (m.type === 'plunge') { p.plunge.moveTo(m.x, m.y); p.plunge.lineTo(m.x, m.y); }
      }
      prev = m;
    }
    overlayPaths.set(result, p);
  }
  return p;
}

export function createEditorCanvas(canvas, {
  store, getSelection, getTool, getExtraPreview = () => null, getOverlays = () => [], getModelSelection = () => null, getSettings, onPointer = () => {}, onView = () => {}, isHandTool = () => false, afterDraw = () => {}, onTabClick = () => {}, onContextMenu = () => {}, getImageOverlays = () => [],
}) {
  const ac = new AbortController();
  const { signal } = ac;
  const g = canvas.getContext('2d');
  let view = createView({ scale: 2, tx: 60, ty: 400 });
  let cssW = 300; let cssH = 300; let dpr = 1; let tabHits = [];
  let fitted = false; let userView = false; let raf = 0; let destroyed = false;
  let colors = null;
  let spaceDown = false;
  let pan = null; let routed = false;
  const pointers = new Map(); let pinch = null;
  let lastScreen = null; let lastWorld = null;

  const wpp = () => 1 / view.scale;
  const rect = () => canvas.getBoundingClientRect();

  /** Grid step in world units after zoom adjustment (never denser than ~8px). */
  function effectiveGrid() {
    const s = getSettings();
    let step = s.gridSize;
    if (!(step > 0)) step = 10;
    if (step * view.scale < 8) step = Math.max(step, niceStep(8 / view.scale));
    return step;
  }

  function snap(p, { skip = null } = {}) {
    const s = getSettings();
    return snapPoint(p, {
      shapes: store.getState().shapes.filter((x) => !x.hidden),
      grid: s.snapGrid ? { size: effectiveGrid() } : null,
      nodes: s.snapObjects, mids: s.snapObjects, centers: s.snapCenters,
      tol: 8 * wpp(), skip,
    });
  }

  function loadColors() {
    const css = getComputedStyle(document.documentElement);
    const c = {};
    for (const n of ['grid', 'grid-major', 'material', 'material-edge', 'shape-fill', 'shape-stroke', 'shape-fill-sel', 'shape-stroke-sel', 'tp-cut', 'tp-cut-active', 'tp-rapid', 'tp-plunge', 'text', 'accent', 'ghost', 'guide', 'canvas-bg', 'good']) c[n] = css.getPropertyValue(`--${n}`).trim() || '#888';
    colors = c;
  }
  const invalidateColors = () => { colors = null; requestDraw(); };

  function resize() {
    if (destroyed) return;
    dpr = window.devicePixelRatio || 1;
    const r = rect();
    cssW = Math.max(50, r.width);
    cssH = Math.max(50, r.height);
    const w = Math.round(cssW * dpr); const h = Math.round(cssH * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    if (!fitted || !userView) fit(false); // until the user moves the view, keep it fitted while the layout settles
    requestDraw();
  }

  function setView(v) { view = v; userView = true; onView(view); requestDraw(); }

  function contentBounds() {
    const s = store.getState();
    const m = materialBounds(s.job);
    return unionBounds([{ ...m }, ...s.shapes.map(shapeBounds), ...s.reliefs.map(reliefBounds)]);
  }
  function fit(redraw = true) {
    view = fitBounds(view, contentBounds(), cssW, cssH, 40);
    fitted = true; userView = false; onView(view);
    if (redraw) requestDraw();
  }
  function fitSelection() {
    const sel = new Set(getSelection());
    const b = unionBounds(store.getState().shapes.filter((s) => sel.has(s.id)).map(shapeBounds));
    if (!b) return fit();
    const pad = Math.max(b.maxX - b.minX, b.maxY - b.minY, 1e-6) * 0.0;
    view = fitBounds(view, { minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad }, cssW, cssH, 60);
    userView = true; onView(view); requestDraw();
  }
  function zoomTo(b, pad = 60) { view = fitBounds(view, b, cssW, cssH, pad); userView = true; onView(view); requestDraw(); }
  const zoomBy = (f) => setView(zoomAt(view, cssW / 2, cssH / 2, f));
  const rotateBy = (rad) => setView(rotateAt(view, cssW / 2, cssH / 2, rad));
  const resetRotation = () => setView(rotateAt(view, cssW / 2, cssH / 2, -view.rot));
  const panScreen = (dx, dy) => setView(panBy(view, dx, dy));

  function requestDraw() {
    if (raf || destroyed) return;
    raf = requestAnimationFrame(() => { raf = 0; if (!destroyed) draw(); });
  }

  // ---------- drawing ----------
  function draw() {
    if ((window.devicePixelRatio || 1) !== dpr) { resize(); return; } // fallback when the browser did not announce a DPR change
    if (!colors) loadColors();
    const c = colors;
    const state = store.getState();
    const sel = new Set(getSelection());
    const settings = getSettings();
    const px = 1 / view.scale;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cssW, cssH);
    g.fillStyle = c['canvas-bg']; g.fillRect(0, 0, cssW, cssH);

    g.save();
    g.transform(...view.m);
    // grid (world space, so it rotates with the view)
    if (settings.showGrid) {
      const step = effectiveGrid();
      const vb = visibleBounds(view, cssW, cssH);
      let k = 1;
      while (((vb.maxX - vb.minX) / (step * k)) > 300 || ((vb.maxY - vb.minY) / (step * k)) > 300) k *= 2;
      const st = step * k;
      g.lineWidth = px;
      for (const major of [false, true]) {
        g.strokeStyle = major ? c['grid-major'] : c.grid;
        g.beginPath();
        for (let i = Math.ceil(vb.minX / st); i * st <= vb.maxX; i++) if ((i % 5 === 0) === major) { g.moveTo(i * st, vb.minY); g.lineTo(i * st, vb.maxY); }
        for (let i = Math.ceil(vb.minY / st); i * st <= vb.maxY; i++) if ((i % 5 === 0) === major) { g.moveTo(vb.minX, i * st); g.lineTo(vb.maxX, i * st); }
        g.stroke();
      }
    }
    // material
    const m = materialBounds(state.job);
    g.fillStyle = c.material; g.fillRect(m.minX, m.minY, m.maxX - m.minX, m.maxY - m.minY);
    g.strokeStyle = c['material-edge']; g.lineWidth = 2 * px; g.strokeRect(m.minX, m.minY, m.maxX - m.minX, m.maxY - m.minY);

    drawReliefs(g, state.reliefs, view);
    // shapes
    g.lineJoin = 'round';
    for (const shape of state.shapes) {
      if (shape.hidden) continue;
      const p = shapePath(shape); const on = sel.has(shape.id);
      if (shape.locked && !on) g.globalAlpha = 0.55;
      g.fillStyle = on ? c['shape-fill-sel'] : c['shape-fill'];
      g.fill(p.fill, shape.fill === 'nonzero' ? 'nonzero' : 'evenodd');
      g.lineWidth = (on ? 2.5 : 1.5) * px;
      g.strokeStyle = on ? c['shape-stroke-sel'] : c['shape-stroke'];
      g.stroke(p.fill); g.stroke(p.line);
      g.globalAlpha = 1;
    }
    // image overlays (the stock check): row 0 of the image is at minY, which the y-up view puts at the bottom
    for (const ov of getImageOverlays()) {
      if (!ov || !ov.image) continue;
      g.save(); g.imageSmoothingEnabled = false; g.globalAlpha = ov.alpha ?? 1;
      g.translate(ov.minX, ov.minY); g.scale((ov.maxX - ov.minX) / ov.image.width, (ov.maxY - ov.minY) / ov.image.height);
      g.drawImage(ov.image, 0, 0); g.restore();
    }
    // selected 3D model: dashed frame
    const selModel = getModelSelection();
    const selRec = selModel ? state.reliefs.find((r) => r.id === selModel) : null;
    if (selRec) {
      const bb = reliefBounds(selRec);
      g.setLineDash([6 * px, 4 * px]); g.lineWidth = 2 * px; g.strokeStyle = c['shape-stroke-sel']; g.strokeRect(bb.minX, bb.minY, bb.maxX - bb.minX, bb.maxY - bb.minY); g.setLineDash([]);
    }
    // toolpaths
    for (const { result, active } of getOverlays()) {
      const p = overlayPath(result);
      g.setLineDash([4 * px, 4 * px]); g.lineWidth = px; g.strokeStyle = c['tp-rapid']; g.stroke(p.rapid); g.setLineDash([]);
      g.lineWidth = (active ? 2 : 1.2) * px; g.lineCap = 'round'; g.strokeStyle = active ? c['tp-cut-active'] : c['tp-cut']; g.stroke(p.cut);
      g.lineWidth = 6 * px; g.strokeStyle = c['tp-plunge']; g.stroke(p.plunge); g.lineCap = 'butt';
    }
    // tool preview
    const tool = getTool();
    const pv = { ...(tool && tool.preview ? tool.preview() : {}), ...(getExtraPreview() || {}) };
    const tol = 0.4 * px;
    if (pv.ghost) for (const sps of pv.ghost) { g.setLineDash([5 * px, 3 * px]); g.lineWidth = 1.5 * px; g.strokeStyle = c.ghost; g.stroke(subpathsToPath(sps, tol)); g.setLineDash([]); }
    if (pv.rubber && pv.rubber.length) {
      const p = subpathsToPath(pv.rubber, tol);
      g.fillStyle = c['shape-fill']; g.fill(p, 'evenodd');
      g.lineWidth = 1.5 * px; g.strokeStyle = c.accent; g.stroke(p);
    }
    if (pv.guides) { g.setLineDash([4 * px, 4 * px]); g.lineWidth = px; g.strokeStyle = c.guide; g.beginPath(); for (const [a, b] of pv.guides) { g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); } g.stroke(); g.setLineDash([]); }
    g.restore();

    // ----- screen-space overlays -----
    const S = (x, y) => view.toScreen(x, y);
    const square = (x, y, r, fill, stroke) => {
      const [sx, sy] = S(x, y);
      g.beginPath(); g.rect(sx - r, sy - r, 2 * r, 2 * r);
      if (fill) { g.fillStyle = fill; g.fill(); }
      g.strokeStyle = stroke || c.accent; g.lineWidth = 1.5; g.stroke();
    };
    const dot = (x, y, r, fill) => { const [sx, sy] = S(x, y); g.beginPath(); g.arc(sx, sy, r, 0, 2 * Math.PI); g.fillStyle = fill; g.fill(); g.strokeStyle = c.accent; g.lineWidth = 1.5; g.stroke(); };

    // dimensions of the selection, tab markers, and the dimensions of the gesture being drawn
    tabHits = [];
    {
      const ov = getOverlays(); const entries = [];
      for (const o of ov) {
        const op = o.op; if (!op || !o.result.tabs || !o.result.tabs.length || !op.params || op.params.tabs !== true) continue;
        entries.push({ opId: op.id, active: o.active, markers: tabMarkers(o.result.tabs, op.params.tabWidth || 0), text: o.active ? tabLabel(op.params.tabWidth || 0, op.params.tabHeight || 0, state.job.units) : '' });
      }
      if (entries.length) tabHits = drawTabMarkers(g, entries, { S, wpp: wpp(), color: '#c26a00', bg: c['canvas-bg'], box: { w: cssW, h: cssH } });
      const st = getSettings();
      if (st.showDims) {
        const sel = new Set(getSelection()); const chosen = state.shapes.filter((x) => sel.has(x.id));
        drawDimensionItems(g, shapeDimensions(chosen, state.job.units), { S, wpp: wpp(), color: c.text, bg: c['canvas-bg'], box: { w: cssW, h: cssH } });
      }
      if (pv.dims && pv.dims.length) drawDimensionItems(g, pv.dims, { S, wpp: wpp(), color: c.accent, bg: c['canvas-bg'], box: { w: cssW, h: cssH } });
    }
    if (pv.points) for (const p of pv.points) square(p.x, p.y, 3.5, c['canvas-bg'], c.accent);
    if (pv.handles) for (const n of pv.handles) for (const w of ['a', 'b']) if (n[w]) {
      const [a1, a2] = S(n.x, n.y); const [b1, b2] = S(n[w].x, n[w].y);
      g.strokeStyle = c.guide; g.lineWidth = 1; g.beginPath(); g.moveTo(a1, a2); g.lineTo(b1, b2); g.stroke(); dot(n[w].x, n[w].y, 3.5, c['canvas-bg']);
    }
    if (selRec) { const bb = reliefBounds(selRec); for (const [x, y] of [[bb.minX, bb.minY], [bb.maxX, bb.minY], [bb.maxX, bb.maxY], [bb.minX, bb.maxY]]) square(x, y, 4.5, c['canvas-bg']); }
    if (pv.box) {
      const b = pv.box;
      const corners = [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]].map(([x, y]) => S(x, y));
      g.setLineDash([4, 3]); g.strokeStyle = c.accent; g.lineWidth = 1; g.beginPath(); corners.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.stroke(); g.setLineDash([]);
      for (const h of boxHandles(b, wpp())) {
        if (h.kind === 'rotate') { const [tx, ty] = S((b.minX + b.maxX) / 2, b.maxY); const [hx, hy] = S(h.x, h.y); g.beginPath(); g.moveTo(tx, ty); g.lineTo(hx, hy); g.strokeStyle = c.accent; g.stroke(); dot(h.x, h.y, 5, c['canvas-bg']); } else square(h.x, h.y, 4, c['canvas-bg']);
      }
    }
    if (pv.nodeEdit) {
      const { subpaths, selected } = pv.nodeEdit;
      g.save(); g.transform(...view.m); g.lineWidth = 2 * px; g.strokeStyle = c['shape-stroke-sel']; g.stroke(subpathsToPath(subpaths, tol)); g.restore();
      const isSel = (sp, i) => selected.some((r) => r.sp === sp && r.i === i);
      subpaths.forEach((sp, a) => sp.nodes.forEach((n, i) => {
        if (isSel(a, i)) for (const w of ['a', 'b']) if (n[w]) {
          const [x1, y1] = S(n.x, n.y); const [x2, y2] = S(n[w].x, n[w].y);
          g.strokeStyle = c.guide; g.lineWidth = 1; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); dot(n[w].x, n[w].y, 3.5, c['canvas-bg']);
        }
      }));
      subpaths.forEach((sp, a) => sp.nodes.forEach((n, i) => { square(n.x, n.y, 4, isSel(a, i) ? c.accent : c['canvas-bg'], c.accent); }));
    }
    if (pv.marquee) {
      const r = pv.marquee.rect;
      const [x0, y0] = S(r.minX, r.minY); const [x1, y1] = S(r.maxX, r.maxY); const [x2, y2] = S(r.minX, r.maxY); const [x3, y3] = S(r.maxX, r.minY);
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x2, y2); g.lineTo(x1, y1); g.lineTo(x3, y3); g.closePath();
      g.fillStyle = pv.marquee.mode === 'window' ? 'rgba(27,110,243,.12)' : 'rgba(26,160,80,.12)'; g.fill();
      g.setLineDash(pv.marquee.mode === 'window' ? [] : [5, 3]); g.strokeStyle = pv.marquee.mode === 'window' ? c.accent : c.good; g.lineWidth = 1; g.stroke(); g.setLineDash([]);
    }
    if (pv.snap && pv.snap.kind) {
      const [sx, sy] = S(pv.snap.x, pv.snap.y);
      g.strokeStyle = c.good; g.lineWidth = 2; g.beginPath();
      if (pv.snap.kind === 'grid') { g.moveTo(sx - 5, sy); g.lineTo(sx + 5, sy); g.moveTo(sx, sy - 5); g.lineTo(sx, sy + 5); }
      else if (pv.snap.kind === 'node') g.rect(sx - 6, sy - 6, 12, 12);
      else if (pv.snap.kind === 'mid') { g.moveTo(sx, sy - 7); g.lineTo(sx + 7, sy + 6); g.lineTo(sx - 7, sy + 6); g.closePath(); }
      else g.arc(sx, sy, 6, 0, 2 * Math.PI);
      g.stroke();
    }

    // origin and info
    const [zx, zy] = S(0, 0);
    const ax = S(1, 0); const ay = S(0, 1);
    const unit = (p) => { const dx = p[0] - zx; const dy = p[1] - zy; const l = Math.hypot(dx, dy) || 1; return [(dx / l) * 36, (dy / l) * 36]; };
    const ux = unit(ax); const uy = unit(ay);
    g.lineWidth = 2; g.strokeStyle = '#d33'; g.beginPath(); g.moveTo(zx, zy); g.lineTo(zx + ux[0], zy + ux[1]); g.stroke();
    g.strokeStyle = '#2a2'; g.beginPath(); g.moveTo(zx, zy); g.lineTo(zx + uy[0], zy + uy[1]); g.stroke();
    g.fillStyle = c.text; g.beginPath(); g.arc(zx, zy, 4, 0, 2 * Math.PI); g.fill();
    g.font = '12px system-ui, sans-serif'; g.fillText('X', zx + ux[0] * 1.15, zy + ux[1] * 1.15 + 4); g.fillText('Y', zx + uy[0] * 1.15 - 4, zy + uy[1] * 1.15);
    g.fillText(`grid ${+effectiveGrid().toPrecision(3)} ${state.job.units}`, 8, cssH - 8);
    afterDraw();
  }

  // ---------- pointer routing ----------
  const toEvent = (e) => {
    const r = rect(); const sx = e.clientX - r.left; const sy = e.clientY - r.top;
    const [x, y] = view.toWorld(sx, sy);
    return { x, y, sx, sy, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey };
  };

  canvas.addEventListener('pointerdown', (e) => {
    canvas.focus({ preventScroll: true });
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic events may lack an active pointer */ }
    const tool = getTool();
    if (pointers.size === 2) {
      if (routed && tool) tool.cancel(); routed = false; pan = null;
      const [p, q] = [...pointers.values()];
      pinch = { d: Math.hypot(p.x - q.x, p.y - q.y), cx: (p.x + q.x) / 2, cy: (p.y + q.y) / 2, ang: Math.atan2(q.y - p.y, q.x - p.x) };
      return;
    }
    if (pointers.size > 2) return;
    const wantsPan = e.button === 1 || e.button === 2 || (e.button === 0 && (spaceDown || isHandTool()));
    if (wantsPan) { e.preventDefault(); pan = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, right: e.button === 2 }; canvas.style.cursor = 'grabbing'; return; }
    if (e.button !== 0 || !tool) return;
    if (!tool.active) { const r = rect(); const px = e.clientX - r.left; const py = e.clientY - r.top; const hit = tabHits.slice().reverse().find((h) => px >= h.x && px <= h.x + h.w && py >= h.y && py <= h.y + h.h); if (hit) { onTabClick(hit.opId, { sx: px, sy: py }); return; } }
    tool.down(toEvent(e)); routed = true; requestDraw();
  }, { signal });

  canvas.addEventListener('pointermove', (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if ((window.devicePixelRatio || 1) !== dpr) resize();
    const ev = toEvent(e);
    lastScreen = [ev.sx, ev.sy]; lastWorld = [ev.x, ev.y];
    onPointer(ev);
    if (pinch && pointers.size === 2) {
      const [p, q] = [...pointers.values()];
      const d = Math.hypot(p.x - q.x, p.y - q.y); const cx = (p.x + q.x) / 2; const cy = (p.y + q.y) / 2; const ang = Math.atan2(q.y - p.y, q.x - p.x);
      const r = rect();
      let v = panBy(view, cx - pinch.cx, cy - pinch.cy);
      v = zoomAt(v, cx - r.left, cy - r.top, d / pinch.d);
      v = rotateAt(v, cx - r.left, cy - r.top, -(ang - pinch.ang));
      pinch = { d, cx, cy, ang };
      setView(v); return;
    }
    if (pan) { const dx = e.clientX - pan.x; const dy = e.clientY - pan.y; pan.x = e.clientX; pan.y = e.clientY; setView(panBy(view, dx, dy)); return; }
    const tool = getTool();
    if (tool) { tool.move(ev); requestDraw(); }
  }, { signal });

  const end = (e) => {
    pointers.delete(e.pointerId);
    try { canvas.releasePointerCapture(e.pointerId); } catch { /* not captured */ }
    if (pinch) { if (pointers.size < 2) pinch = null; return; }
    if (pan) {
      const p0 = pan; pan = null; canvas.style.cursor = '';
      // a right click that did not drag (drag = pan) opens the menu
      if (p0.right && e.type === 'pointerup' && Math.hypot(e.clientX - p0.x0, e.clientY - p0.y0) < 5) onContextMenu(toEvent(e), e.clientX, e.clientY);
      return;
    }
    const tool = getTool();
    if (routed && tool) { if (e.type === 'pointercancel') tool.cancel(); else tool.up(toEvent(e)); }
    routed = false; requestDraw();
  };
  canvas.addEventListener('pointerup', end, { signal });
  canvas.addEventListener('pointercancel', end, { signal });
  canvas.addEventListener('lostpointercapture', (e) => { pointers.delete(e.pointerId); }, { signal });
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    // the keyboard menu key / Shift+F10 (no pointer): open at the last pointer position
    if (e.button !== 2 && !pan) { const r = rect(); const [sx, sy] = lastScreen || [r.width / 2, r.height / 2]; const [x, y] = view.toWorld(sx, sy); onContextMenu({ x, y, sx, sy, shift: false, alt: false, ctrl: false, keyboard: true }, r.left + sx, r.top + sy); }
  }, { signal });
  canvas.addEventListener('dblclick', (e) => { const t = getTool(); if (t && e.button === 0) { t.dblclick(toEvent(e)); requestDraw(); } }, { signal });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = rect(); const sx = e.clientX - r.left; const sy = e.clientY - r.top;
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    if (e.altKey) setView(rotateAt(view, sx, sy, -dy * 0.0025));
    else if (e.shiftKey) setView(panBy(view, -dy, 0));
    else setView(zoomAt(view, sx, sy, Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015))));
  }, { passive: false, signal });

  // Space = temporary pan tool. The keyup also fires when focus leaves the window.
  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test((e.target && e.target.tagName) || '')) { spaceDown = true; canvas.style.cursor = 'grab'; e.preventDefault(); }
  }, { signal });
  document.addEventListener('keyup', (e) => { if (e.code === 'Space') { spaceDown = false; if (!pan) canvas.style.cursor = ''; } }, { signal });
  window.addEventListener('blur', () => { spaceDown = false; pan = null; pinch = null; pointers.clear(); }, { signal });

  // Size and device-pixel-ratio tracking
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  let mq = null;
  const watchDpr = () => {
    if (mq) mq.removeEventListener('change', onDpr);
    mq = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    mq.addEventListener('change', onDpr);
  };
  function onDpr() { watchDpr(); resize(); }
  watchDpr();
  window.addEventListener('resize', resize, { signal });
  const dark = window.matchMedia('(prefers-color-scheme: dark)');
  dark.addEventListener('change', invalidateColors, { signal });
  const unsub = store.subscribe((_s, info) => { if (info && info.type === 'load') { fitted = false; userView = false; } if (!fitted) fit(false); requestDraw(); });
  resize();

  return {
    draw: requestDraw, drawNow: draw, fit, fitSelection, zoomTo, zoomBy, rotateBy, resetRotation, panScreen, snap, invalidateColors,
    wpp, effectiveGrid, tabHits: () => tabHits.slice(), getView: () => view, setView, size: () => ({ w: cssW, h: cssH, dpr }), pointer: () => ({ screen: lastScreen, world: lastWorld }),
    get panning() { return pan !== null || spaceDown; },
    destroy() {
      if (destroyed) return;
      destroyed = true; ac.abort(); ro.disconnect();
      if (mq) mq.removeEventListener('change', onDpr);
      if (typeof unsub === 'function') unsub();
      if (raf) cancelAnimationFrame(raf);
      pointers.clear();
    },
  };
}
