/**
 * G-code preview window: reads the generated G-code text back with the independent parser (tests/gcode-parser.js) and shows
 *  - a 2D view of the path (rapids dashed, cuts solid, the tool circle at the playback position), and
 *  - a 3D material-removal simulation: the stock height field is cut by the tool as the program plays,
 *    drawn with the app's own WebGL / software renderer (Three.js could not be installed in this build).
 * Both follow one playback slider that moves along the program by path length.
 */
import { el, fmt } from './dom.js';
import { parseGcode, samplePath } from '../tests/gcode-parser.js';
import { createField, resetField, cutPath, toolProfile, volumeRemoved } from '../sim/removal.js';
import { buildCutMesh } from '../sim/cutmesh.js';
import { buildStock } from '../design/mesh-view.js';
import { buildToolMesh } from '../sim/toolmesh.js';
import { createCamera, fitCamera, orbit, pan, zoom, viewPreset, boundsRadius } from '../design/camera3d.js';
import { createWebGLRenderer, createSoftwareRenderer } from './view3d-render.js';

function cssColor(name, fallback) {
  const probe = cssColor.probe || (cssColor.probe = document.createElement('canvas').getContext('2d'));
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  probe.fillStyle = '#000'; probe.fillStyle = raw; const s = probe.fillStyle;
  if (s[0] === '#') return [parseInt(s.slice(1, 3), 16) / 255, parseInt(s.slice(3, 5), 16) / 255, parseInt(s.slice(5, 7), 16) / 255, 1];
  const m = /rgba?\(([^)]+)\)/.exec(s); const p = m ? m[1].split(',').map(Number) : [0, 0, 0, 1]; return [p[0] / 255, p[1] / 255, p[2] / 255, p.length > 3 ? p[3] : 1];
}
const css = (c, a = 1) => `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${a})`;
const MM = 25.4;

/** Motions in millimetres with cumulative path length, ready for playback. */
export function prepareProgram(text) {
  const parsed = parseGcode(text);
  const motions = parsed.motions.map((m) => {
    const k = m.units === 'in' ? MM : 1; const pts = (m.kind === 'arc' ? samplePath(m, 0.01) : [m.from, m.to]).map((p) => ({ x: p.x * k, y: p.y * k, z: p.z * k }));
    let len = 0; for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y, pts[i].z - pts[i - 1].z);
    return { kind: m.kind, line: m.line, pts, len };
  });
  const cum = new Float64Array(motions.length + 1); motions.forEach((m, i) => { cum[i + 1] = cum[i] + m.len; });
  return { parsed, motions, cum, total: cum[motions.length] };
}
/** Tool position (mm) and the index of the motion in progress for a fraction 0..1 of the program's path length. */
export function positionAt(prog, frac) {
  const { motions, cum, total } = prog; if (!motions.length) return { index: 0, pos: { x: 0, y: 0, z: 0 }, within: 0 };
  const d = Math.max(0, Math.min(1, frac)) * total; let lo = 0; let hi = motions.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid + 1] < d) lo = mid + 1; else hi = mid; }
  const m = motions[lo]; const within = m.len > 0 ? Math.min(1, Math.max(0, (d - cum[lo]) / m.len)) : 1;
  let pos = m.pts[m.pts.length - 1];
  if (m.len > 0) { let run = within * m.len; for (let i = 1; i < m.pts.length; i++) { const a = m.pts[i - 1]; const b = m.pts[i]; const L = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z); if (run <= L || i === m.pts.length - 1) { const t = L > 0 ? Math.min(1, run / L) : 1; pos = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t }; break; } run -= L; } }
  return { index: lo, pos, within };
}

export function openGcodePreview({ result, state, tools, host = document.body, onClose = () => {}, forceSoftware = false }) {
  const ac = new AbortController(); const { signal } = ac; const on = (t, ev, fn, o = {}) => t.addEventListener(ev, fn, { signal, ...o });
  const prog = prepareProgram(result.text); const jobK = state.job.units === 'in' ? MM : 1;
  const stock = buildStock(state.job).bounds; const sMin = stock.min.map((v) => v * jobK); const sMax = stock.max.map((v) => v * jobK);
  const toolOfSection = (line) => { const s = result.sections.find((q) => line >= q.first && line <= q.last); const t = s && tools.get(s.toolId); return t ? { type: t.type === 'ballnose' ? 'ball' : t.type, diameter: t.diameter * jobK, angle: t.angle, tip: (t.tip || 0) * jobK } : null; }; // the simulation calls a ball nose 'ball'
  const long = Math.max(sMax[0] - sMin[0], sMax[1] - sMin[1]); const area = (sMax[0] - sMin[0]) * (sMax[1] - sMin[1]); const cell = Math.max(0.04, long / 2400, Math.sqrt(area / 3.2e6)); // up to about 3 million cells, 2400 along the long side: 0.06 mm on a 150 mm part, 1 mm on a 1220 x 2440 sheet (no upper cap: a cap made large stock exceed the 4e6-cell limit)
  const field = createField({ minX: sMin[0], minY: sMin[1], maxX: sMax[0], maxY: sMax[1], topZ: sMax[2], bottomZ: sMin[2], cell });
  let simIndex = 0; let simWithin = 0; const profs = new Map(); const snaps = new Map(); const snapEvery = Math.max(1, Math.ceil(prog.motions.length / Math.max(3, Math.min(16, Math.floor(1.6e8 / field.z.byteLength))))); // rewind points, at most about 160 MB in total
  const profOf = (t) => { let p = profs.get(t.type + t.diameter + t.angle + t.tip); if (!p) { p = toolProfile(t); profs.set(t.type + t.diameter + t.angle + t.tip, p); } return p; };

  // ---- DOM
  const canvas2d = el('canvas', { class: 'gp-canvas', 'data-role': 'gp-2d', 'aria-label': '2D toolpath preview', role: 'img' });
  const canvas3d = el('canvas', { class: 'gp-canvas', 'data-role': 'gp-3d', tabindex: '0', 'aria-label': '3D material removal simulation. Drag to orbit, wheel to zoom.', role: 'img' });
  const info = el('div', { class: 'gp-info', 'data-role': 'gp-info', role: 'status' });
  const slider = el('input', { type: 'range', min: '0', max: '1000', value: '0', 'aria-label': 'Playback position', 'data-role': 'gp-slider' });
  const playBtn = el('button', { type: 'button', text: 'Play', 'data-action': 'gp-play' });
  const speed = el('select', { 'aria-label': 'Playback speed', 'data-role': 'gp-speed' }, ...[['0.5×', 0.5], ['1×', 1], ['2×', 2], ['4×', 4], ['8×', 8]].map(([t, v]) => el('option', { value: v, text: t, selected: v === 2 })));
  const tab = (id, text) => el('button', { type: 'button', role: 'tab', text, 'data-tab': id, 'aria-selected': 'false' });
  const tab2 = tab('2d', '2D path'); const tab3 = tab('3d', '3D removal');
  const code = el('pre', { class: 'gp-code', 'data-role': 'gp-code', 'aria-label': 'G-code around the current line' });
  const closeBtn = el('button', { type: 'button', text: 'Close', 'data-action': 'gp-close' });
  const views = el('div', { class: 'gp-views' }, canvas2d, canvas3d);
  const dlg = el('div', { class: 'gp-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'G-code preview', 'data-role': 'gcode-preview' },
    el('div', { class: 'gp-box' },
      el('div', { class: 'gp-head' }, el('h2', { text: 'G-code preview' }), el('div', { role: 'tablist', class: 'gp-tabs' }, tab2, tab3), el('span', { class: 'spacer' }), closeBtn),
      views,
      el('div', { class: 'gp-play' }, playBtn, slider, el('label', {}, 'Speed ', speed)),
      info, code));
  host.append(dlg);

  // ---- 3D
  let renderer = (forceSoftware ? null : createWebGLRenderer(canvas3d)) || null; let rendererName = renderer ? 'webgl' : 'software';
  if (!renderer) renderer = createSoftwareRenderer(canvas3d);
  canvas3d.dataset.renderer = rendererName;
  const bounds = { min: sMin, max: sMax }; let cam = viewPreset(fitCamera(createCamera({}), bounds, 1.6), 'iso'); cam = { ...cam, dist: cam.dist * 0.74 }; /* fills the window: the bounding sphere is much larger than a flat plate seen from the side */ let dirty3 = true; let raf = 0; let mode = '2d';
  const stockLines = buildStock({ ...state.job }); // edges are in job units; scale to mm below
  const scaleArr = (a) => Float32Array.from(a, (v) => v * jobK);
  const colors = () => { const bg = cssColor('--canvas-bg', '#fbfbfc'); const dark = bg[0] + bg[1] + bg[2] < 1.5; const edge = cssColor('--material-edge', '#9b7b3e'); const mat = cssColor('--material', '#e8d3a8'); return { bg, lo: dark ? [0.45, 0.33, 0.2] : [0.62, 0.45, 0.25], hi: dark ? [0.95, 0.82, 0.55] : [0.96, 0.84, 0.6], stock: [edge[0], edge[1], edge[2], 1], stockTop: [mat[0], mat[1], mat[2], 1], shape: [0, 0, 1, 1], rapid: [0.4, 0.4, 0.5, 0.8], feed: [0.05, 0.55, 0.35, 1], contour: [0.9, 0.15, 0.4, 1] }; };
  let lastInput = 0; let settleTimer = 0;
  // While the program plays or the slider is being dragged a coarser mesh keeps every frame quick; a moment after the last change the full-resolution mesh replaces it.
  const moving = () => timer !== 0 || performance.now() - lastInput < 220;
  function sceneNow() {
    const fast = moving(); if (fast) { clearTimeout(settleTimer); settleTimer = setTimeout(() => { settleTimer = 0; invalidate3(); }, 260); }
    const g = buildCutMesh(field, { maxTriangles: rendererName === 'software' ? 30000 : 500000, minStride: fast && rendererName !== 'software' ? Math.max(1, Math.round(0.25 / field.cell)) : 1 }); canvas3d.dataset.tris = String(g.triangleCount); canvas3d.dataset.stride = String(g.stride);
    const at = positionAt(prog, Number(slider.value) / 1000); const tp = at.pos; const pm = prog.parsed.motions[at.index]; const tool = toolOfSection(pm ? pm.line : 0);
    const surfaces = [g]; if (tool) surfaces.push(buildToolMesh(tool, tp, { segments: 36 }));
    return { surfaces, stockEdges: scaleArr(stockLines.edges), stockTop: null, shapes: new Float32Array(0), rapid: new Float32Array(0), feed: new Float32Array(0), contour: new Float32Array(0) };
  }
  function draw3d() {
    raf = 0; if (mode !== '3d' || !dirty3) return; dirty3 = false;
    const r = canvas3d.getBoundingClientRect(); const dpr = window.devicePixelRatio || 1; const w = Math.max(1, Math.round(r.width * dpr)); const h = Math.max(1, Math.round(r.height * dpr));
    if (canvas3d.width !== w || canvas3d.height !== h) { canvas3d.width = w; canvas3d.height = h; }
    renderer.setScene(sceneNow()); renderer.render(cam, w, h, boundsRadius(bounds), colors()); canvas3d.dataset.frames = String(Number(canvas3d.dataset.frames || 0) + 1);
  }
  const invalidate3 = () => { dirty3 = true; if (!raf && mode === '3d') raf = requestAnimationFrame(draw3d); };

  // ---- 2D
  function draw2d() {
    const r = canvas2d.getBoundingClientRect(); const dpr = window.devicePixelRatio || 1; const w = Math.max(1, Math.round(r.width * dpr)); const h = Math.max(1, Math.round(r.height * dpr));
    if (canvas2d.width !== w || canvas2d.height !== h) { canvas2d.width = w; canvas2d.height = h; }
    const g = canvas2d.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = css(cssColor('--canvas-bg', '#fbfbfc')); g.fillRect(0, 0, w, h);
    const pad = 24 * dpr; const sw = sMax[0] - sMin[0]; const sh = sMax[1] - sMin[1]; const sc = Math.min((w - 2 * pad) / sw, (h - 2 * pad) / sh);
    const ox = (w - sw * sc) / 2; const oy = (h + sh * sc) / 2; const X = (x) => ox + (x - sMin[0]) * sc; const Y = (y) => oy - (y - sMin[1]) * sc;
    g.fillStyle = css(cssColor('--material', '#e8d3a8'), 0.55); g.strokeStyle = css(cssColor('--material-edge', '#9b7b3e')); g.lineWidth = 1.5 * dpr; g.fillRect(X(sMin[0]), Y(sMax[1]), sw * sc, sh * sc); g.strokeRect(X(sMin[0]), Y(sMax[1]), sw * sc, sh * sc);
    const cur = positionAt(prog, Number(slider.value) / 1000); const rapid = cssColor('--tp-rapid', '#5a6478'); const cut = cssColor('--tp-cut', '#0a8f5a'); const active = cssColor('--tp-cut-active', '#e0245e');
    for (const pass of ['rapid', 'cut']) {
      for (const [done, alpha] of [[false, 0.22], [true, 1]]) {
        g.beginPath();
        for (let i = 0; i < prog.motions.length; i++) { const m = prog.motions[i]; if ((m.kind === 'rapid') !== (pass === 'rapid')) continue; const isDone = i < cur.index; if (isDone !== done) continue; const pts = m.pts; g.moveTo(X(pts[0].x), Y(pts[0].y)); for (let q = 1; q < pts.length; q++) g.lineTo(X(pts[q].x), Y(pts[q].y)); }
        g.strokeStyle = css(pass === 'rapid' ? rapid : cut, alpha * (pass === 'rapid' ? 0.8 : 1)); g.lineWidth = (pass === 'rapid' ? 1 : 1.6) * dpr; g.setLineDash(pass === 'rapid' ? [4 * dpr, 4 * dpr] : []); g.stroke();
      }
    }
    g.setLineDash([]); const tool = toolOfSection(prog.parsed.motions[cur.index] ? prog.parsed.motions[cur.index].line : 0);
    g.strokeStyle = css(active); g.fillStyle = css(active, 0.2); g.lineWidth = 2 * dpr; g.beginPath(); g.arc(X(cur.pos.x), Y(cur.pos.y), Math.max(3 * dpr, ((tool ? tool.diameter : 3) / 2) * sc), 0, Math.PI * 2); g.fill(); g.stroke();
    g.beginPath(); g.moveTo(X(cur.pos.x) - 7 * dpr, Y(cur.pos.y)); g.lineTo(X(cur.pos.x) + 7 * dpr, Y(cur.pos.y)); g.moveTo(X(cur.pos.x), Y(cur.pos.y) - 7 * dpr); g.lineTo(X(cur.pos.x), Y(cur.pos.y) + 7 * dpr); g.stroke();
    canvas2d.dataset.drawn = String(Number(canvas2d.dataset.drawn || 0) + 1);
  }

  // ---- simulation + playback
  /** Bring the simulated stock to the playback position: replay forward, or restart from the full block when moving back. */
  function simulateTo(frac) {
    const cur = positionAt(prog, frac); const target = cur.index; const within = cur.within;
    if (target < simIndex || (target === simIndex && within < simWithin)) { // going back: restart from the nearest saved state before the target
      let best = 0; for (const k of snaps.keys()) if (k <= target && k > best) best = k;
      if (best > 0) field.z.set(snaps.get(best)); else resetField(field); simIndex = best; simWithin = 0;
    }
    for (let i = simIndex; i <= target && i < prog.motions.length; i++) {
      if (i > simIndex && i % snapEvery === 0 && !snaps.has(i)) snaps.set(i, field.z.slice());
      const m = prog.motions[i]; if (m.kind === 'rapid') continue; const tool = toolOfSection(m.line); if (!tool) continue;
      let pts = m.pts; const last = i === target ? within : 1;
      if (last < 1) { const need = last * m.len; pts = [m.pts[0]]; let run = 0; for (let q = 1; q < m.pts.length; q++) { const a = m.pts[q - 1]; const b = m.pts[q]; const L = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z); if (run + L >= need) { const t = L > 0 ? (need - run) / L : 1; pts.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t }); break; } pts.push(b); run += L; } }
      if (i < simIndex || (i === simIndex && last <= simWithin && i !== target)) continue;
      cutPath(field, tool, pts, profOf(tool));
    }
    simIndex = target; simWithin = within;
    return cur;
  }
  function update() {
    lastInput = performance.now();
    const frac = Number(slider.value) / 1000; const cur = simulateTo(frac); const motion = prog.parsed.motions[cur.index]; const ln = motion ? motion.line : 1; const lines = result.text.split('\n');
    const from = Math.max(0, ln - 4); code.textContent = lines.slice(from, ln + 3).map((t, i) => `${i + from + 1 === ln ? '▶' : ' '} ${String(i + from + 1).padStart(4)}  ${t}`).join('\n');
    const vol = volumeRemoved(field) / (jobK === MM ? 16387.064 : 1); const unit = jobK === MM ? 'in³' : 'mm³';
    info.textContent = `Line ${ln} of ${lines.length - 1} · X ${fmt(cur.pos.x / jobK, 2)}  Y ${fmt(cur.pos.y / jobK, 2)}  Z ${fmt(cur.pos.z / jobK, 2)} ${state.job.units} · removed ${fmt(vol, 1)} ${unit} · ${rendererName}`;
    if (mode === '2d') draw2d(); else invalidate3();
  }
  function setMode(m) {
    mode = m; canvas2d.hidden = m !== '2d'; canvas3d.hidden = m !== '3d'; tab2.setAttribute('aria-selected', String(m === '2d')); tab3.setAttribute('aria-selected', String(m === '3d')); dlg.dataset.mode = m; update();
  }
  on(tab2, 'click', () => setMode('2d')); on(tab3, 'click', () => setMode('3d'));
  on(slider, 'input', update); on(window, 'resize', () => update());
  let timer = 0; let last = 0;
  function tick(now) {
    if (!last) last = now; const dt = Math.min(0.1, (now - last) / 1000); last = now; const v = Number(slider.value) + (dt * Number(speed.value) * 1000) / 20; // 1× is a 20 s run
    slider.value = String(Math.min(1000, v)); update(); if (Number(slider.value) >= 1000) stop(); else timer = requestAnimationFrame(tick);
  }
  function play() { if (Number(slider.value) >= 1000) slider.value = '0'; playBtn.textContent = 'Pause'; playBtn.dataset.state = 'playing'; last = 0; timer = requestAnimationFrame(tick); }
  function stop() { cancelAnimationFrame(timer); timer = 0; playBtn.textContent = 'Play'; playBtn.dataset.state = 'paused'; }
  on(playBtn, 'click', () => (timer ? stop() : play()));
  // 3D camera
  const ptr = new Map(); let dragMode = null;
  on(canvas3d, 'pointerdown', (e) => { canvas3d.setPointerCapture(e.pointerId); ptr.set(e.pointerId, { x: e.clientX, y: e.clientY }); dragMode = e.button === 2 || e.shiftKey ? 'pan' : 'orbit'; });
  on(canvas3d, 'pointermove', (e) => { const p = ptr.get(e.pointerId); if (!p) return; const dx = e.clientX - p.x; const dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY; cam = dragMode === 'pan' ? pan(cam, dx, dy, canvas3d.getBoundingClientRect().height) : orbit(cam, dx, dy); invalidate3(); });
  const endDrag = (e) => { ptr.delete(e.pointerId); };
  on(canvas3d, 'pointerup', endDrag); on(canvas3d, 'pointercancel', endDrag); on(canvas3d, 'contextmenu', (e) => e.preventDefault());
  on(canvas3d, 'wheel', (e) => { e.preventDefault(); const r = canvas3d.getBoundingClientRect(); const rad = boundsRadius(bounds); cam = zoom(cam, Math.exp(Math.max(-300, Math.min(300, e.deltaY)) * 0.0015), { x: e.clientX - r.left, y: e.clientY - r.top }, r.width, r.height, { min: rad * 0.05, max: rad * 30 }); invalidate3(); }, { passive: false });
  on(dlg, 'keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } else if (e.key === ' ' && e.target === dlg) { e.preventDefault(); playBtn.click(); } });
  function close() { stop(); clearTimeout(settleTimer); ac.abort(); cancelAnimationFrame(raf); renderer.dispose(); dlg.remove(); onClose(); }
  on(closeBtn, 'click', close);
  setMode('2d'); closeBtn.focus();
  return {
    close, setMode, setPosition(f) { slider.value = String(Math.round(Math.max(0, Math.min(1, f)) * 1000)); update(); }, play, stop, prog, field, renderer: () => rendererName,
    removedMm3: () => volumeRemoved(field), root: dlg,
  };
}
