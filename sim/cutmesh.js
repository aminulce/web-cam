/**
 * Mesh of the simulated stock with crisp geometry:
 *  - every cell is a tile; tiles inside a smooth region (neighbouring heights within `slope` cells of each other, e.g. the flanks of a
 *    V-groove or the curve of a ball-nose cut) share corner heights and use gradient normals, so slopes and curves shade smoothly;
 *  - where neighbouring heights jump (the walls of an end-mill cut, the outline cut-out, the stock sides) the tiles do NOT join:
 *    a true vertical wall is added instead, so a flat end mill leaves square walls and a flat floor;
 *  - runs of identical flat tiles and identical wall pieces are merged, so a mostly uncut block costs a handful of triangles.
 * `overlap` (a fraction of a cell) makes tops and walls overlap slightly so no pixel-wide cracks open at T-junctions; tests use 0.
 * Returns a surface in the format of design/mesh-view.js (positions, normals, height 0..1, indices, triangleCount) plus `stride`.
 */
const SLOPE = 3; // largest height spread around a corner, in cell widths, that is still drawn as one smooth slope (about 70 degrees)

class Out {
  constructor() { this.p = new Float32Array(3 * 8192); this.n = new Float32Array(3 * 8192); this.v = 0; this.idx = new Uint32Array(3 * 8192); this.t = 0; }
  vert(x, y, z, nx, ny, nz) {
    if ((this.v + 1) * 3 > this.p.length) { const p = new Float32Array(this.p.length * 2); p.set(this.p); this.p = p; const n = new Float32Array(this.n.length * 2); n.set(this.n); this.n = n; }
    const k = this.v * 3; this.p[k] = x; this.p[k + 1] = y; this.p[k + 2] = z; this.n[k] = nx; this.n[k + 1] = ny; this.n[k + 2] = nz; return this.v++;
  }
  tri(a, b, c) { if ((this.t + 1) * 3 > this.idx.length) { const q = new Uint32Array(this.idx.length * 2); q.set(this.idx); this.idx = q; } const k = this.t * 3; this.idx[k] = a; this.idx[k + 1] = b; this.idx[k + 2] = c; this.t++; }
}

/** Lowest height of each s x s block, so narrow grooves survive when the mesh is coarser than the field. */
function pool(f, s) {
  const cols = Math.ceil(f.cols / s); const rows = Math.ceil(f.rows / s); const z = new Float32Array(cols * rows).fill(Infinity); const fz = f.z; const fc = f.cols;
  for (let bj = 0; bj < rows; bj++) {
    const jEnd = Math.min(f.rows, (bj + 1) * s); const out = bj * cols;
    for (let j = bj * s; j < jEnd; j++) {
      const row = j * fc;
      for (let bi = 0; bi < cols; bi++) {
        const iEnd = Math.min(fc, (bi + 1) * s); let m = z[out + bi];
        for (let i = bi * s; i < iEnd; i++) { const v = fz[row + i]; if (v < m) m = v; }
        z[out + bi] = m;
      }
    }
  }
  return { cols, rows, cell: f.cell * s, minX: f.minX, minY: f.minY, bottomZ: f.bottomZ, topZ: f.topZ, z };
}

function build(g, maxTriangles, overlap) {
  const { cols, rows, cell, z, minX, minY } = g; const thr = SLOPE * cell; const eps = 1e-5; const bottom = g.bottomZ; const span = (g.topZ - g.bottomZ) || 1;
  const grow = overlap * cell; const o = new Out(); const over = () => o.t > maxTriangles;
  // corner heights of every tile: mean of the surrounding cells that are within thr of the tile (so smooth regions join, cliffs do not)
  const cor = new Float32Array(cols * rows * 4); // order: (x0,y0) (x1,y0) (x0,y1) (x1,y1)
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const zt = z[j * cols + i]; const base = (j * cols + i) * 4;
    { // fast path: a cell whose whole 3x3 neighbourhood is at the same height has four corners at that height
      const i0 = i > 0 ? i - 1 : 0; const i1 = i < cols - 1 ? i + 1 : cols - 1; const j0 = j > 0 ? j - 1 : 0; const j1 = j < rows - 1 ? j + 1 : rows - 1; let same = true;
      for (let b = j0; b <= j1 && same; b++) { const row = b * cols; for (let a = i0; a <= i1; a++) if (z[row + a] !== zt) { same = false; break; } }
      if (same) { cor[base] = zt; cor[base + 1] = zt; cor[base + 2] = zt; cor[base + 3] = zt; continue; }
    }
    for (let q = 0; q < 4; q++) {
      const ci = i + (q & 1 ? 1 : 0); const cj = j + (q & 2 ? 1 : 0); let sum = 0; let n = 0; let lo = Infinity; let hi = -Infinity;
      for (let dj = -1; dj <= 0; dj++) for (let di = -1; di <= 0; di++) { const a = ci + di; const b = cj + dj; if (a < 0 || b < 0 || a >= cols || b >= rows) continue; const v = z[b * cols + a]; sum += v; n++; if (v < lo) lo = v; if (v > hi) hi = v; }
      if (hi - lo > thr) { // a cliff passes through this corner: this tile only joins the cells on its own side
        sum = 0; n = 0;
        for (let dj = -1; dj <= 0; dj++) for (let di = -1; di <= 0; di++) { const a = ci + di; const b = cj + dj; if (a < 0 || b < 0 || a >= cols || b >= rows) continue; const v = z[b * cols + a]; if (Math.abs(v - zt) <= thr) { sum += v; n++; } }
      }
      cor[base + q] = sum / n;
    }
  }
  const isFlat = (k) => { const b = k * 4; const zt = z[k]; return Math.abs(cor[b] - zt) < eps && Math.abs(cor[b + 1] - zt) < eps && Math.abs(cor[b + 2] - zt) < eps && Math.abs(cor[b + 3] - zt) < eps; };
  const X = (u) => minX + u * cell; const Y = (v) => minY + v * cell;
  // ---- tops. Flat runs are merged along x, and identical runs in consecutive rows are merged along y.
  let open = new Map();
  const flushRun = (r, j1) => { const a = o.vert(X(r.i) - grow, Y(r.j0) - grow, r.z, 0, 0, 1); const b = o.vert(X(r.e) + grow, Y(r.j0) - grow, r.z, 0, 0, 1); const c = o.vert(X(r.e) + grow, Y(j1) + grow, r.z, 0, 0, 1); const d = o.vert(X(r.i) - grow, Y(j1) + grow, r.z, 0, 0, 1); o.tri(a, b, c); o.tri(a, c, d); };
  for (let j = 0; j < rows; j++) {
    const next = new Map(); let i = 0;
    while (i < cols) {
      const k = j * cols + i;
      if (isFlat(k)) {
        let e = i + 1; while (e < cols && z[j * cols + e] === z[k] && isFlat(j * cols + e)) e++;
        const key = `${i}|${e}|${z[k]}`; const prev = open.get(key); next.set(key, prev || { i, e, z: z[k], j0: j }); if (prev) open.delete(key); i = e;
      } else {
        const zt = z[k]; const l = i > 0 ? z[k - 1] : zt; const r = i < cols - 1 ? z[k + 1] : zt; const dn = j > 0 ? z[k - cols] : zt; const up = j < rows - 1 ? z[k + cols] : zt;
        const lv = Math.abs(l - zt) <= thr; const rv = Math.abs(r - zt) <= thr; const dv = Math.abs(dn - zt) <= thr; const uv = Math.abs(up - zt) <= thr;
        const gx = ((rv ? r : zt) - (lv ? l : zt)) / (((rv ? 1 : 0) + (lv ? 1 : 0) || 1) * cell); const gy = ((uv ? up : zt) - (dv ? dn : zt)) / (((uv ? 1 : 0) + (dv ? 1 : 0) || 1) * cell);
        const len = Math.hypot(gx, gy, 1); const nx = -gx / len; const ny = -gy / len; const nz = 1 / len; const b = k * 4;
        const a0 = o.vert(X(i), Y(j), cor[b], nx, ny, nz); const a1 = o.vert(X(i + 1), Y(j), cor[b + 1], nx, ny, nz); const a2 = o.vert(X(i + 1), Y(j + 1), cor[b + 3], nx, ny, nz); const a3 = o.vert(X(i), Y(j + 1), cor[b + 2], nx, ny, nz);
        if (Math.abs(cor[b] - cor[b + 3]) <= Math.abs(cor[b + 1] - cor[b + 2])) { o.tri(a0, a1, a2); o.tri(a0, a2, a3); } else { o.tri(a0, a1, a3); o.tri(a1, a2, a3); }
        i++;
      }
    }
    for (const r of open.values()) flushRun(r, j);
    open = next; if (over()) return null;
  }
  for (const r of open.values()) flushRun(r, rows);
  // ---- walls. wall(ax,ay,bx,by, zA0,zA1 (high-side-or-A heights at the two ends), zB0,zB1, nx,ny)
  const wall = (x0, y0, x1, y1, za0, za1, zb0, zb1, nx, ny) => { // runs a hair past both ends and above / below, so no crack can open where it meets the tops
    const ux = x1 - x0; const uy = y1 - y0; const ul = Math.hypot(ux, uy) || 1; const ex = (ux / ul) * grow; const ey = (uy / ul) * grow; const hiA = za0 >= zb0 ? grow : -grow; const hiB = -hiA;
    const p0 = o.vert(x0 - ex, y0 - ey, za0 + hiA, nx, ny, 0); const p1 = o.vert(x1 + ex, y1 + ey, za1 + hiA, nx, ny, 0); const p2 = o.vert(x1 + ex, y1 + ey, zb1 + hiB, nx, ny, 0); const p3 = o.vert(x0 - ex, y0 - ey, zb0 + hiB, nx, ny, 0); o.tri(p0, p1, p2); o.tri(p0, p2, p3);
  };
  // walls on edges that run along x (between row j-1 and row j): neighbour below / above. Normal points to the lower side.
  for (let jj = 0; jj <= rows; jj++) {
    let i = 0;
    while (i < cols) {
      // tile above the edge is row jj (corners 0,1 = its y0 edge), tile below is row jj-1 (corners 2,3 = its y1 edge); outside = virtual bottom
      const getA = (ii) => { if (jj === rows) return null; const b = (jj * cols + ii) * 4; return [cor[b], cor[b + 1]]; };
      const getB = (ii) => { if (jj === 0) return null; const b = ((jj - 1) * cols + ii) * 4; return [cor[b + 2], cor[b + 3]]; };
      const seg = (ii) => { if (jj > 0 && jj < rows) { const ka = (jj * cols + ii) * 4; const kb = ((jj - 1) * cols + ii) * 4; if (Math.abs(cor[ka] - cor[kb + 2]) < eps && Math.abs(cor[ka + 1] - cor[kb + 3]) < eps) return null; } const A = getA(ii); const B = getB(ii); const a = A || [bottom, bottom]; const b = B || [bottom, bottom]; if (!A && !B) return null; return Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps ? null : { a, b }; };
      const s0 = seg(i); if (!s0) { i++; continue; }
      let e = i + 1; const same = (p, q) => p && q && Math.abs(p.a[0] - p.a[1]) < eps && Math.abs(q.a[0] - q.a[1]) < eps && Math.abs(p.b[0] - p.b[1]) < eps && Math.abs(q.b[0] - q.b[1]) < eps && Math.abs(p.a[0] - q.a[0]) < eps && Math.abs(p.b[0] - q.b[0]) < eps;
      if (Math.abs(s0.a[0] - s0.a[1]) < eps && Math.abs(s0.b[0] - s0.b[1]) < eps) while (e < cols) { const sn = seg(e); if (!same(s0, sn)) break; e++; }
      const above = (s0.a[0] + s0.a[1]) / 2 > (s0.b[0] + s0.b[1]) / 2; // tile above (row jj) is higher: wall faces -y (towards the lower, below tile)
      wall(X(i), Y(jj), X(e), Y(jj), s0.a[0], s0.a[1], s0.b[0], s0.b[1], 0, above ? -1 : 1);
      i = e;
    }
    if (over()) return null;
  }
  for (let ii = 0; ii <= cols; ii++) {
    let j = 0;
    while (j < rows) {
      // tile right of the edge is column ii (corners 0,2 = its x0 edge), tile left is column ii-1 (corners 1,3 = its x1 edge)
      const getA = (jj) => { if (ii === cols) return null; const b = (jj * cols + ii) * 4; return [cor[b], cor[b + 2]]; };
      const getB = (jj) => { if (ii === 0) return null; const b = (jj * cols + ii - 1) * 4; return [cor[b + 1], cor[b + 3]]; };
      const seg = (jj) => { if (ii > 0 && ii < cols) { const ka = (jj * cols + ii) * 4; const kb = (jj * cols + ii - 1) * 4; if (Math.abs(cor[ka] - cor[kb + 1]) < eps && Math.abs(cor[ka + 2] - cor[kb + 3]) < eps) return null; } const A = getA(jj); const B = getB(jj); const a = A || [bottom, bottom]; const b = B || [bottom, bottom]; if (!A && !B) return null; return Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps ? null : { a, b }; };
      const s0 = seg(j); if (!s0) { j++; continue; }
      const flatS = (p) => Math.abs(p.a[0] - p.a[1]) < eps && Math.abs(p.b[0] - p.b[1]) < eps; let e = j + 1;
      if (flatS(s0)) while (e < rows) { const sn = seg(e); if (!sn || !flatS(sn) || Math.abs(sn.a[0] - s0.a[0]) >= eps || Math.abs(sn.b[0] - s0.b[0]) >= eps) break; e++; }
      const right = (s0.a[0] + s0.a[1]) / 2 > (s0.b[0] + s0.b[1]) / 2; // right tile higher: wall faces -x
      wall(X(ii), Y(j), X(ii), Y(e), s0.a[0], s0.a[1], s0.b[0], s0.b[1], right ? -1 : 1, 0);
      j = e;
    }
    if (over()) return null;
  }
  const n = o.v; const height = new Float32Array(n); for (let k = 0; k < n; k++) height[k] = Math.max(0, Math.min(1, (o.p[k * 3 + 2] - bottom) / span));
  return { positions: o.p.subarray(0, n * 3), normals: o.n.subarray(0, n * 3), height, indices: o.idx.subarray(0, o.t * 3), vertexCount: n, triangleCount: o.t };
}

export function buildCutMesh(f, { maxTriangles = 400000, overlap = 0.03, minStride = 1 } = {}) {
  let s = Math.max(1, Math.floor(minStride));
  for (;;) {
    const g = s === 1 ? f : pool(f, s); const m = build(g, maxTriangles, overlap);
    if (m) return { ...m, stride: s, cell: g.cell };
    if (Math.max(g.cols, g.rows) <= 8) throw new Error('simulation mesh does not fit the triangle budget');
    s *= 2;
  }
}
