/**
 * Nesting: pack parts onto the material to save stock.
 *
 * True-shape raster nesting: every part (a shape, or a whole group) is grown by half the spacing and drawn into a grid;
 * parts are placed biggest first at the lowest, then leftmost, free spot (bottom-left fill), trying each allowed rotation.
 * Holes in a part stay free, so small parts can land inside big ones. Shapes that are not nested are obstacles.
 * The grid is conservative: two placed parts are never closer than the spacing (they may be up to about one grid cell
 * further apart than needed).
 */
import * as geo from '../geometry/index.js';
import { shapeBounds, unionBounds } from './hit.js';
import { mul, rotate, translate, applyXY } from './matrix.js';
import { materialBounds } from '../state/job.js';

const MAX_CELLS = 600000;

/** Rings (with holes) to a raster at cell size `c`, origin (ox, oy): runs per row [[x0, x1), ...] (even-odd). */
function rasterRuns(rings, ox, oy, c, cols, rows) {
  const out = Array.from({ length: rows }, () => []);
  const edges = [];
  for (const r of rings) for (let i = 0; i < r.length; i++) { const a = r[i]; const b = r[(i + 1) % r.length]; if (a.y !== b.y) edges.push(a.y < b.y ? [a.x, a.y, b.x, b.y] : [b.x, b.y, a.x, a.y]); }
  edges.sort((p, q) => p[1] - q[1]);
  const xs = [];
  for (let j = 0; j < rows; j++) {
    const y = oy + (j + 0.5) * c; xs.length = 0;
    for (const e of edges) { if (e[1] > y) break; if (e[3] > y) xs.push(e[0] + ((y - e[1]) / (e[3] - e[1])) * (e[2] - e[0])); }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      // cells whose centre lies inside
      const i0 = Math.max(0, Math.ceil((xs[k] - ox) / c - 0.5)); const i1 = Math.min(cols, Math.floor((xs[k + 1] - ox) / c - 0.5) + 1);
      if (i1 > i0) out[j].push(i0, i1);
    }
  }
  return out;
}

/** The outline used for a shape: its rings, or the box around its open paths. */
function outlineOf(shape) {
  const rings = shape.rings.slice();
  if (shape.strokes && shape.strokes.length) {
    const b = unionBounds(shape.strokes.map((l) => ({ minX: Math.min(...l.map((p) => p.x)), maxX: Math.max(...l.map((p) => p.x)), minY: Math.min(...l.map((p) => p.y)), maxY: Math.max(...l.map((p) => p.y)) })));
    const e = 1e-3; rings.push([{ x: b.minX - e, y: b.minY - e }, { x: b.maxX + e, y: b.minY - e }, { x: b.maxX + e, y: b.maxY + e }, { x: b.minX - e, y: b.maxY + e }]);
  }
  return rings;
}

const area = (rings) => rings.reduce((s, r) => { let a = 0; for (let i = 0; i < r.length; i++) { const p = r[i]; const q = r[(i + 1) % r.length]; a += p.x * q.y - q.x * p.y; } return s + a / 2; }, 0);

/**
 * @param {object} state  the project state
 * @param {string[]} ids  shapes to nest (groups move as one part)
 * @param {{spacing, margin, rotations: 1|2|4|8, avoidOthers?: boolean, cell?: number}} opts
 * @returns {{items: [{ids, matrix}], placed, unplaced: string[][], cell, used: {minX,minY,maxX,maxY}|null}}
 */
export function nestShapes(state, ids, { spacing, margin = 0, rotations = 4, avoidOthers = true, cell = 0 } = {}) {
  const units = state.job.units;
  const want = new Set(ids);
  const shapes = state.shapes;
  // parts: one per group, one per loose shape
  const parts = []; const byGroup = new Map();
  for (const s of shapes) {
    if (!want.has(s.id)) continue;
    if (s.group) { if (!byGroup.has(s.group)) { const p = { ids: [], shapes: [] }; byGroup.set(s.group, p); parts.push(p); } const p = byGroup.get(s.group); p.ids.push(s.id); p.shapes.push(s); }
    else parts.push({ ids: [s.id], shapes: [s] });
  }
  // whole groups move together even if only one member was asked for
  for (const s of shapes) if (s.group && byGroup.has(s.group) && !want.has(s.id)) { const p = byGroup.get(s.group); p.ids.push(s.id); p.shapes.push(s); }
  const moving = new Set(parts.flatMap((p) => p.ids));
  const mat = materialBounds(state.job);
  const half = Math.max(0, spacing) / 2;
  const inset = Math.max(0, margin - half);
  const W = mat.maxX - mat.minX - 2 * inset; const H = mat.maxY - mat.minY - 2 * inset;
  if (!(W > 0 && H > 0)) throw new Error('The margin leaves no room on the material.');
  let c = cell > 0 ? cell : Math.max(W, H) / 500;
  if ((W / c) * (H / c) > MAX_CELLS) c = Math.sqrt((W * H) / MAX_CELLS);
  const cols = Math.max(1, Math.floor(W / c)); const rows = Math.max(1, Math.floor(H / c));
  const ox = mat.minX + inset; const oy = mat.minY + inset;
  const grow = half + c * Math.SQRT1_2; // conservative: any cell the grown part touches has its centre within this distance

  // occupancy with per-row prefix sums for O(1) run checks
  const occ = new Uint8Array(cols * rows);
  const pre = new Int32Array((cols + 1) * rows);
  const rebuildRow = (j) => { let acc = 0; const o = j * (cols + 1); pre[o] = 0; for (let i = 0; i < cols; i++) { acc += occ[j * cols + i]; pre[o + i + 1] = acc; } };
  const markRuns = (runs, gx, gy) => {
    for (let j = 0; j < runs.length; j++) {
      const y = gy + j; if (y < 0 || y >= rows || !runs[j].length) continue;
      for (let k = 0; k < runs[j].length; k += 2) for (let i = Math.max(0, gx + runs[j][k]); i < Math.min(cols, gx + runs[j][k + 1]); i++) occ[y * cols + i] = 1;
      rebuildRow(y);
    }
  };
  for (let j = 0; j < rows; j++) rebuildRow(j);
  if (avoidOthers) {
    const others = shapes.filter((s) => !moving.has(s.id) && shapeBounds(s));
    if (others.length) {
      const grown = geo.offset(others.flatMap(outlineOf), grow, { units, join: 'round' });
      if (grown.length) markRuns(rasterRuns(grown, ox, oy, c, cols, rows), 0, 0);
    }
  }

  // each part, at each rotation: its grown outline as runs on a local grid
  const angles = Array.from({ length: Math.max(1, rotations) }, (_, k) => (2 * Math.PI * k) / Math.max(1, rotations));
  const prepared = parts.map((p) => {
    const outline = p.shapes.flatMap(outlineOf);
    const b = unionBounds(p.shapes.map(shapeBounds));
    const cx = (b.minX + b.maxX) / 2; const cy = (b.minY + b.maxY) / 2;
    const grown = geo.offset(outline, grow, { units, join: 'round' });
    const filled = Math.abs(area(geo.normalize(outline, { units }))) || (b.maxX - b.minX) * (b.maxY - b.minY);
    const variants = angles.map((a) => {
      const m = mul(rotate(a), translate(-cx, -cy));
      const rings = grown.map((r) => r.map((q) => { const [x, y] = applyXY(m, q.x, q.y); return { x, y }; }));
      let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
      for (const r of rings) for (const q of r) { if (q.x < minX) minX = q.x; if (q.y < minY) minY = q.y; if (q.x > maxX) maxX = q.x; if (q.y > maxY) maxY = q.y; }
      const w = Math.ceil((maxX - minX) / c) + 1; const h = Math.ceil((maxY - minY) / c) + 1;
      return { a, m, minX, minY, w, h, runs: rasterRuns(rings, minX, minY, c, w, h) };
    });
    return { ...p, filled, variants, size: Math.max(b.maxX - b.minX, b.maxY - b.minY) };
  });
  // biggest first (area, then size)
  prepared.sort((p, q) => q.filled - p.filled || q.size - p.size);

  const fits = (v, gx, gy) => {
    for (let j = 0; j < v.h; j++) {
      const r = v.runs[j]; if (!r.length) continue;
      const o = (gy + j) * (cols + 1) + gx;
      for (let k = 0; k < r.length; k += 2) if (pre[o + r[k + 1]] - pre[o + r[k]] !== 0) return false;
    }
    return true;
  };
  const firstFit = (v) => {
    if (v.w > cols || v.h > rows) return null;
    for (let gy = 0; gy + v.h <= rows; gy++) for (let gx = 0; gx + v.w <= cols; gx++) if (fits(v, gx, gy)) return { gx, gy };
    return null;
  };

  const items = []; const unplaced = [];
  let used = null;
  for (const p of prepared) {
    let best = null;
    for (const v of p.variants) {
      const at = firstFit(v); if (!at) continue;
      const top = at.gy + v.h; const right = at.gx + v.w;
      if (!best || top < best.top || (top === best.top && right < best.right)) best = { v, ...at, top, right };
    }
    if (!best) { unplaced.push(p.ids); continue; }
    markRuns(best.v.runs, best.gx, best.gy);
    // local grid cell (i, j) centre = (minX + (i + .5)c, minY + (j + .5)c) -> world ox + (gx + i + .5)c
    const dx = ox + best.gx * c - best.v.minX; const dy = oy + best.gy * c - best.v.minY;
    const matrix = mul(translate(dx, dy), best.v.m);
    items.push({ ids: p.ids, matrix });
    const bb = { minX: ox + best.gx * c, minY: oy + best.gy * c, maxX: ox + best.right * c, maxY: oy + best.top * c };
    used = used ? unionBounds([used, bb]) : bb;
  }
  return { items, placed: items.length, unplaced, cell: c, used, parts: parts.length };
}
