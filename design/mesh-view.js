/**
 * Geometry for the 3D view: everything is plain typed arrays so it is testable without a browser.
 * The model sits on the material: its top (relative Z 0) is at the material surface.
 */
import { decodeRelief, reliefContours } from './relief.js';
import { materialBounds, materialZRange } from '../state/job.js';

export const surfaceZOf = (job) => materialZRange(job).maxZ;

/** The stored height map, reduced (max pooling, so thin ridges survive) to at most maxSide cells on the long side. */
export function reliefGrid(rec, maxSide = 700) {
  const r = decodeRelief(rec); const s = Math.max(1, Math.ceil(Math.max(r.cols, r.rows) / maxSide));
  if (s === 1) return { cols: r.cols, rows: r.rows, cell: r.cell, x: r.x, y: r.y, z: r.z, stride: 1 };
  const cols = Math.ceil(r.cols / s); const rows = Math.ceil(r.rows / s); const z = new Float32Array(cols * rows).fill(NaN);
  for (let j = 0; j < r.rows; j++) { const pj = Math.floor(j / s) * cols; for (let i = 0; i < r.cols; i++) { const v = r.z[j * r.cols + i]; if (v === v) { const k = pj + Math.floor(i / s); const c = z[k]; if (c !== c || v > c) z[k] = v; } } }
  return { cols, rows, cell: r.cell * s, x: r.x, y: r.y, z, stride: s };
}

/**
 * Triangle mesh of a grid: a vertex per cell centre, two triangles per square whose four corners all have data.
 * zBase lifts the model onto the material, zScale exaggerates depth. Returns positions, normals, height fraction (0..1) per vertex.
 */
export function buildSurface(g, { zBase = 0, zScale = 1 } = {}) {
  const { cols, rows, cell, z } = g; const n = cols * rows;
  const positions = new Float32Array(n * 3); const normals = new Float32Array(n * 3); const height = new Float32Array(n);
  let lo = Infinity; let hi = -Infinity; for (let i = 0; i < n; i++) { const v = z[i]; if (v === v) { if (v < lo) lo = v; if (v > hi) hi = v; } }
  const span = hi - lo || 1; const at = (i, j) => { i = i < 0 ? 0 : i >= cols ? cols - 1 : i; j = j < 0 ? 0 : j >= rows ? rows - 1 : j; return z[j * cols + i]; };
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const k = j * cols + i; const v = z[k];
    positions[k * 3] = g.x + (i + 0.5) * cell; positions[k * 3 + 1] = g.y + (j + 0.5) * cell; positions[k * 3 + 2] = v === v ? zBase + v * zScale : zBase;
    height[k] = v === v ? (v - lo) / span : 0;
    if (v !== v) { normals[k * 3 + 2] = 1; continue; }
    const l = at(i - 1, j); const r = at(i + 1, j); const d = at(i, j - 1); const u = at(i, j + 1);
    const gx = ((r === r ? r : v) - (l === l ? l : v)) * zScale / ((i > 0 && i < cols - 1 ? 2 : 1) * cell); const gy = ((u === u ? u : v) - (d === d ? d : v)) * zScale / ((j > 0 && j < rows - 1 ? 2 : 1) * cell);
    const len = Math.hypot(gx, gy, 1); normals[k * 3] = -gx / len; normals[k * 3 + 1] = -gy / len; normals[k * 3 + 2] = 1 / len;
  }
  let tri = 0; for (let j = 0; j < rows - 1; j++) for (let i = 0; i < cols - 1; i++) { const a = j * cols + i; if (z[a] === z[a] && z[a + 1] === z[a + 1] && z[a + cols] === z[a + cols] && z[a + cols + 1] === z[a + cols + 1]) tri += 2; }
  const indices = new Uint32Array(tri * 3); let o = 0;
  for (let j = 0; j < rows - 1; j++) for (let i = 0; i < cols - 1; i++) {
    const a = j * cols + i; const b = a + 1; const c = a + cols; const d = c + 1;
    if (z[a] === z[a] && z[b] === z[b] && z[c] === z[c] && z[d] === z[d]) { indices[o++] = a; indices[o++] = b; indices[o++] = d; indices[o++] = a; indices[o++] = d; indices[o++] = c; }
  }
  return { positions, normals, height, indices, vertexCount: n, triangleCount: tri, zLow: lo, zHigh: hi };
}

const boxEdges = (x0, y0, z0, x1, y1, z1) => { const c = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]; const e = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]]; return Float32Array.from(e.flatMap(([a, b]) => [...c[a], ...c[b]])); };
/** Material block as 12 edges plus the top face as two triangles. */
export function buildStock(job) {
  const b = materialBounds(job); const { minZ, maxZ } = materialZRange(job);
  const top = Float32Array.from([b.minX, b.minY, maxZ, b.maxX, b.minY, maxZ, b.maxX, b.maxY, maxZ, b.minX, b.minY, maxZ, b.maxX, b.maxY, maxZ, b.minX, b.maxY, maxZ]);
  return { edges: boxEdges(b.minX, b.minY, minZ, b.maxX, b.maxY, maxZ), top, bounds: { min: [b.minX, b.minY, minZ], max: [b.maxX, b.maxY, maxZ] } };
}

/** Segment list (pairs of points) for closed rings / open strokes at a fixed Z. */
export function ringSegments(rings, z, closed = true) {
  let n = 0; for (const r of rings) n += closed ? r.length : Math.max(0, r.length - 1);
  const out = new Float32Array(n * 6); let o = 0;
  for (const r of rings) { const m = closed ? r.length : r.length - 1; for (let i = 0; i < m; i++) { const a = r[i]; const b = r[(i + 1) % r.length]; out[o++] = a.x; out[o++] = a.y; out[o++] = z; out[o++] = b.x; out[o++] = b.y; out[o++] = z; } }
  return out;
}
export function shapeSegments(shapes, z) {
  const parts = []; for (const s of shapes) { if (s.rings && s.rings.length) parts.push(ringSegments(s.rings, z, true)); if (s.strokes && s.strokes.length) parts.push(ringSegments(s.strokes, z, false)); }
  return concat(parts);
}
function concat(parts) { let n = 0; for (const p of parts) n += p.length; const o = new Float32Array(n); let k = 0; for (const p of parts) { o.set(p, k); k += p.length; } return o; }

/** Toolpath moves -> segments split by kind: rapids (air moves) and feeds (cutting). */
export function moveSegments(moves) {
  const rapid = []; const feed = []; let p = null;
  for (const m of moves) { if (p) (m.type === 'rapid' ? rapid : feed).push(p.x, p.y, p.z, m.x, m.y, m.z); p = m; }
  return { rapid: Float32Array.from(rapid), feed: Float32Array.from(feed) };
}

/** Contour line of a height map at a depth below its top, as segments at that Z. */
export function contourSegments(g, depth, zBase) {
  const loops = reliefContours({ cols: g.cols, rows: g.rows, cell: g.cell, x: g.x, y: g.y, z: g.z }, -depth, { simplify: g.cell * 0.25 });
  return { loops, segments: ringSegments(loops.map((l) => l.map((p) => ({ x: p.x, y: p.y }))), zBase - depth, true) };
}

export function sceneBounds({ job, reliefs = [], zBase }) {
  const s = buildStock(job).bounds; const min = [...s.min]; const max = [...s.max];
  for (const r of reliefs) { min[0] = Math.min(min[0], r.x); min[1] = Math.min(min[1], r.y); min[2] = Math.min(min[2], zBase + r.zMin); max[0] = Math.max(max[0], r.x + r.cols * r.cell); max[1] = Math.max(max[1], r.y + r.rows * r.cell); max[2] = Math.max(max[2], zBase + r.zMax); }
  return { min, max };
}
