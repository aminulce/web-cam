/**
 * "What's left" stock check: simulate every calculated toolpath on a height field of the material, then compare it with
 * what the design asks for.
 *
 *  - left over: material that should have been cut but was not (pocket corners a round bit cannot reach, a profile that does
 *    not go all the way through, a narrow slot the bit does not fit in);
 *  - gouges: material cut deeper than the design allows (a profile on the wrong side, a tool bigger than the shape,
 *    a too-deep pass), credited to the operation that cut it.
 *
 * Expectations per operation (depths below the material top):
 *   pocket          required and allowed: its depth over the region (less the stock to leave)
 *   profile         allowed: its depth in a band one tool wide on its side; required: a thin strip next to the outline
 *                   (less the tab height when it has tabs); a through inside profile makes its inside waste
 *   V-carve, engrave, drill   allowed only (their depth varies or follows lines)
 *   3D carve        allowed anywhere over its model (not checked)
 * Outside through-profiles mark their parts; everything outside every part is waste and may be cut. Cells within about one
 * cell of an outline are not judged (the grid cannot tell which side they are on).
 * Pure code (no DOM). Lengths are in the job's units.
 */
import * as geo from '../geometry/index.js';
import { createField, toolProfile, cutPath } from './removal.js';
import { materialBounds, materialZRange } from '../state/job.js';
import { shapeBounds } from '../design/hit.js';

const MAX_CELLS = 2.5e6;

/** Cells (centres) inside rings, even-odd, as an index list: calls set(k) for every cell. */
function fillRings(f, rings, set) {
  if (!rings || !rings.length) return;
  const c = f.cell; const edges = [];
  for (const r of rings) for (let i = 0; i < r.length; i++) { const a = r[i]; const b = r[(i + 1) % r.length]; if (a.y !== b.y) edges.push(a.y < b.y ? [a.x, a.y, b.x, b.y] : [b.x, b.y, a.x, a.y]); }
  if (!edges.length) return;
  edges.sort((p, q) => p[1] - q[1]);
  let y0 = Infinity; let y1 = -Infinity; for (const e of edges) { if (e[1] < y0) y0 = e[1]; if (e[3] > y1) y1 = e[3]; }
  const j0 = Math.max(0, Math.floor((y0 - f.minY) / c)); const j1 = Math.min(f.rows - 1, Math.ceil((y1 - f.minY) / c));
  const xs = [];
  for (let j = j0; j <= j1; j++) {
    const y = f.minY + (j + 0.5) * c; xs.length = 0;
    for (const e of edges) { if (e[1] > y) break; if (e[3] > y) xs.push(e[0] + ((y - e[1]) / (e[3] - e[1])) * (e[2] - e[0])); }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil((xs[k] - f.minX) / c - 0.5)); const i1 = Math.min(f.cols - 1, Math.floor((xs[k + 1] - f.minX) / c - 0.5));
      for (let i = i0; i <= i1; i++) set(j * f.cols + i);
    }
  }
}

const simTool = (t) => ({ type: t.type === 'ballnose' ? 'ball' : t.type, diameter: t.diameter, angle: t.angle, tip: t.tip || 0 });

/**
 * @param {object} state  project state
 * @param {{op, tool, moves}[]} jobs  calculated operations in cutting order (tool: as the operation runs it)
 * @param {{cell?: number, tol?: number}} opts
 */
export function checkStock(state, jobs, opts = {}) {
  const job = state.job; const u = job.units; const mm = u !== 'in';
  const mb = materialBounds(job); const { minZ, maxZ } = materialZRange(job);
  const thick = maxZ - minZ;
  const W = mb.maxX - mb.minX; const H = mb.maxY - mb.minY;
  let cell = opts.cell || Math.max(mm ? 0.1 : 0.004, Math.max(W, H) / 1200);
  if ((W / cell) * (H / cell) > MAX_CELLS) cell = Math.sqrt((W * H) / MAX_CELLS);
  const tol = opts.tol ?? (mm ? 0.05 : 0.002);
  const f = createField({ minX: mb.minX, minY: mb.minY, maxX: mb.maxX, maxY: mb.maxY, topZ: maxZ, bottomZ: minZ - (mm ? 2 : 0.08), cell });
  const n = f.cols * f.rows;
  const allowed = new Float32Array(n); // deepest cut the design allows (0: none)
  const required = new Float32Array(n); // depth the design needs
  const reqOp = new Int16Array(n).fill(-1);
  const units = u; const edge = cell * 1.5;
  const shapesOf = (op) => op.shapeIds.map((id) => state.shapes.find((s) => s.id === id)).filter(Boolean);
  const off = (rings, d) => { if (!rings.length) return []; if (Math.abs(d) < 1e-9) return rings; try { return geo.offset(rings, d, { units }); } catch { return []; } };
  const allow = (rings, depth) => fillRings(f, rings, (k) => { if (allowed[k] < depth) allowed[k] = depth; });
  const need = (rings, depth, oi) => fillRings(f, rings, (k) => { if (required[k] < depth) { required[k] = depth; reqOp[k] = oi; } });
  /** Allow cutting within d of a polyline: a capsule per segment (no polygon union needed: `allow` keeps the maximum). */
  const allowLine = (pts, closed, d, depth) => {
    const m = closed ? pts.length : pts.length - 1;
    for (let i = 0; i < m; i++) {
      const a = pts[i]; const b = pts[(i + 1) % pts.length]; const L = Math.hypot(b.x - a.x, b.y - a.y);
      const ux = L > 0 ? (b.x - a.x) / L : 1; const uy = L > 0 ? (b.y - a.y) / L : 0;
      const cap = []; const N = 8;
      for (let q = 0; q <= N; q++) { const t = -Math.PI / 2 + (Math.PI * q) / N; cap.push({ x: b.x + d * (ux * Math.cos(t) - uy * Math.sin(t)), y: b.y + d * (uy * Math.cos(t) + ux * Math.sin(t)) }); }
      for (let q = 0; q <= N; q++) { const t = Math.PI / 2 + (Math.PI * q) / N; cap.push({ x: a.x + d * (ux * Math.cos(t) - uy * Math.sin(t)), y: a.y + d * (uy * Math.cos(t) + ux * Math.sin(t)) }); }
      allow([cap], depth);
    }
  };
  const through = (op) => op.params.depth >= thick - (mm ? 0.01 : 0.0004);

  // parts: inside outside through-profiles. If there are any, the rest of the sheet is waste.
  const parts = [];
  jobs.forEach(({ op }) => { if (op.type === 'profile' && op.params.side === 'outside' && through(op)) for (const s of shapesOf(op)) parts.push(...s.rings); });
  if (parts.length) {
    allowed.fill(Infinity);
    const inPart = new Uint8Array(n); fillRings(f, off(parts, edge), (k) => { inPart[k] = 1; });
    for (let k = 0; k < n; k++) if (inPart[k]) allowed[k] = 0;
  }

  jobs.forEach(({ op, tool }, oi) => {
    const p = op.params; const r = tool.diameter / 2; const depth = (p.startDepth || 0) + p.depth;
    const shapes = shapesOf(op); const rings = shapes.flatMap((s) => s.rings);
    if (op.type === 'pocket') {
      let region = rings;
      if (p.vcarveFrom) { allow(off(region, edge), depth + tol); return; } // the V-carve sets what is needed
      const a = p.allowance || 0;
      allow(off(region, -a + edge), depth);
      need(off(region, -a - edge), depth, oi);
    } else if (op.type === 'profile') {
      const a = p.allowance || 0; const dep = depth; const tabs = p.tabs ? Math.min(p.tabHeight || 0, dep) : 0;
      const strip = Math.min(r, cell * 3);
      const lead = p.leadIn !== 'none' || p.leadOut !== 'none' ? 2 * (p.leadRadius || 0) : 0; // lead arcs swing out further
      if (p.side === 'outside') {
        const inner = off(rings, a); allow(geo.subtract(off(inner, 2 * r + lead + edge), off(inner, -edge), { units }), dep);
        need(geo.subtract(off(inner, strip + edge), off(inner, edge), { units }), dep - tabs, oi);
      } else if (p.side === 'inside') {
        const inner = off(rings, -a);
        if (through(op)) allow(off(inner, edge), Infinity); else allow(geo.subtract(off(inner, edge), off(inner, -2 * r - lead - edge), { units }), dep);
        need(geo.subtract(off(inner, -edge), off(inner, -strip - edge), { units }), dep - tabs, oi);
      } else {
        for (const s of shapes) { for (const ring of s.rings) allowLine(ring, true, r + lead + edge, dep); for (const l of s.strokes || []) allowLine(l, false, r + lead + edge, dep); }
      }
    } else if (op.type === 'vcarve') {
      allow(off(rings, edge), depth + tol);
    } else if (op.type === 'engrave' || op.type === 'drill') {
      const tipExtra = tool.type === 'drill' ? r / Math.tan(((tool.angle || 118) * Math.PI) / 360) : 0;
      if (op.type === 'drill') for (const s of shapes) { const b = shapeBounds(s); if (!b) continue; const cx = (b.minX + b.maxX) / 2; const cy = (b.minY + b.maxY) / 2; const R = r + edge; allow([Array.from({ length: 48 }, (_, i) => ({ x: cx + R * Math.cos((i * Math.PI) / 24), y: cy + R * Math.sin((i * Math.PI) / 24) }))], depth + tipExtra + tol); }
      else for (const s of shapes) { for (const ring of s.rings) allowLine(ring, true, r + edge, depth + tol); for (const l of s.strokes || []) allowLine(l, false, r + edge, depth + tol); }
    } else if (op.type === 'carve3d') {
      const rec = (state.reliefs || []).find((m) => m.id === op.reliefId);
      if (rec) { const x1 = rec.x + rec.cols * rec.cell; const y1 = rec.y + rec.rows * rec.cell; const e = r + edge; allow([[{ x: rec.x - e, y: rec.y - e }, { x: x1 + e, y: rec.y - e }, { x: x1 + e, y: y1 + e }, { x: rec.x - e, y: y1 + e }]], Infinity); }
    }
  });

  // simulate, operation by operation, crediting gouges to the operation that made them
  const gougeOp = new Int16Array(n).fill(-1);
  let volume = 0;
  jobs.forEach(({ tool, moves }, oi) => {
    const prof = toolProfile(simTool(tool)); const t = simTool(tool);
    let pts = []; const flush = () => { if (pts.length) cutPath(f, t, pts, prof); pts = []; };
    let prev = null;
    for (const m of moves) {
      const q = { x: m.x, y: m.y, z: m.z };
      if (m.type === 'rapid') { flush(); prev = q; continue; }
      if (!pts.length && prev) pts.push(prev);
      pts.push(q); prev = q;
    }
    flush();
    for (let k = 0; k < n; k++) { if (gougeOp[k] < 0 && maxZ - f.z[k] > allowed[k] + tol) gougeOp[k] = oi; }
  });
  for (let k = 0; k < n; k++) volume += maxZ - f.z[k];
  volume *= cell * cell;

  // classify and cluster
  const kind = new Uint8Array(n); // 1 left over, 2 gouge
  for (let k = 0; k < n; k++) {
    const cut = maxZ - f.z[k];
    if (gougeOp[k] >= 0) kind[k] = 2;
    else if (required[k] > 0 && cut < required[k] - tol) kind[k] = 1;
  }
  const spots = { left: [], gouge: [] };
  const seen = new Uint8Array(n); const stack = [];
  for (let k0 = 0; k0 < n; k0++) {
    if (!kind[k0] || seen[k0]) continue;
    const kd = kind[k0]; let count = 0; let sx = 0; let sy = 0; let worst = 0; const opCount = new Map();
    let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
    stack.push(k0); seen[k0] = 1;
    while (stack.length) {
      const k = stack.pop(); const i = k % f.cols; const j = (k - i) / f.cols;
      count++; const x = f.minX + (i + 0.5) * cell; const y = f.minY + (j + 0.5) * cell; sx += x; sy += y;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      const cut = maxZ - f.z[k];
      const amount = kd === 1 ? required[k] - cut : cut - allowed[k]; if (amount > worst) worst = amount;
      const o = kd === 1 ? reqOp[k] : gougeOp[k]; opCount.set(o, (opCount.get(o) || 0) + 1);
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ii = i + di; const jj = j + dj; if (ii < 0 || jj < 0 || ii >= f.cols || jj >= f.rows) continue;
        const kk = jj * f.cols + ii; if (!seen[kk] && kind[kk] === kd) { seen[kk] = 1; stack.push(kk); }
      }
    }
    const area = count * cell * cell;
    if (count < 2) continue; // a single cell is grid noise
    const oi = [...opCount.entries()].sort((a, b) => b[1] - a[1])[0][0];
    (kd === 1 ? spots.left : spots.gouge).push({ x: sx / count, y: sy / count, area, amount: worst, op: oi >= 0 ? jobs[oi].op : null, bounds: { minX: minX - cell / 2, minY: minY - cell / 2, maxX: maxX + cell / 2, maxY: maxY + cell / 2 } });
  }
  for (const list of Object.values(spots)) list.sort((a, b) => b.area * b.amount - a.area * a.amount);
  // the cells of spots too small to report are not shown either
  return { field: f, kind, spots, volume, cell, tol, topZ: maxZ };
}

/** RGBA pixels for an overlay: left over red, gouges violet, cut material shaded by depth (row 0 = the bottom of the stock). */
export function overlayPixels(res) {
  const { field: f, kind, topZ } = res; const out = new Uint8ClampedArray(f.cols * f.rows * 4);
  const depthMax = Math.max(1e-9, topZ - f.bottomZ);
  for (let k = 0; k < kind.length; k++) {
    const o = k * 4;
    if (kind[k] === 1) { out[o] = 230; out[o + 1] = 30; out[o + 2] = 40; out[o + 3] = 220; }
    else if (kind[k] === 2) { out[o] = 150; out[o + 1] = 40; out[o + 2] = 220; out[o + 3] = 230; }
    else { const d = (topZ - f.z[k]) / depthMax; if (d > 1e-4) { out[o] = 50; out[o + 1] = 120; out[o + 2] = 230; out[o + 3] = Math.round(70 + 120 * Math.min(1, d)); } }
  }
  return out;
}
