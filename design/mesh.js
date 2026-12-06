/** Triangle-mesh helpers (pure, worker-safe). A mesh is a Float32Array of 9 numbers per triangle. */

export const IDENTITY3D = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]); // 3x4 row-major: [r00 r01 r02 tx, r10 ... ]

export function mulAffine(a, b) { // a * b (apply b first)
  const o = new Array(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) o[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c];
    o[r * 4 + 3] = a[r * 4] * b[3] + a[r * 4 + 1] * b[7] + a[r * 4 + 2] * b[11] + a[r * 4 + 3];
  }
  return o;
}
export const scaleAffine = (sx, sy, sz) => [sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0];
export const translateAffine = (x, y, z) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];
export function rotateAffine(axis, deg) {
  const r = (deg * Math.PI) / 180; const c = Math.cos(r); const s = Math.sin(r);
  const snap = (v) => (Math.abs(v) < 1e-15 ? 0 : Math.abs(Math.abs(v) - 1) < 1e-15 ? Math.sign(v) : v);
  const C = snap(c); const S = snap(s);
  if (axis === 'x') return [1, 0, 0, 0, 0, C, -S, 0, 0, S, C, 0];
  if (axis === 'y') return [C, 0, S, 0, 0, 1, 0, 0, -S, 0, C, 0];
  return [C, -S, 0, 0, S, C, 0, 0, 0, 0, 1, 0];
}

/** Common "which way is up in the file" fixes, as rotations that bring that axis to +Z. */
export const ORIENTATIONS = Object.freeze({
  'z-up': { label: 'Z is up (CAD default)', m: IDENTITY3D },
  'y-up': { label: 'Y is up (many mesh and game tools)', m: rotateAffine('x', 90) },
  'x-up': { label: 'X is up', m: rotateAffine('y', -90) },
  'z-down': { label: 'Upside down (flip over)', m: rotateAffine('x', 180) },
});

export function transformMesh(pos, m) {
  const out = new Float32Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i]; const y = pos[i + 1]; const z = pos[i + 2];
    out[i] = m[0] * x + m[1] * y + m[2] * z + m[3];
    out[i + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
    out[i + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
  }
  return out;
}

export function meshBounds(pos) {
  const min = [Infinity, Infinity, Infinity]; const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { const v = pos[i + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
  return { min, max };
}

/**
 * Cross-section of the mesh with the horizontal plane at `z`. A vertex exactly on the plane counts as "above", which
 * keeps the result consistent between neighbouring triangles. Returns {loops, open}: closed outlines and any chains that
 * did not close (a mesh with holes). Points are {x, y}. End points closer than `tolerance` (default 1e-6 of the outline size) are joined.
 */
export function sliceMesh(pos, z, { tolerance = null } = {}) {
  const segs = []; // [x0,y0,x1,y1]
  const cross = (ax, ay, az, bx, by, bz) => {
    // canonical edge direction so both triangles sharing the edge compute bit-identical points
    if (az > bz || (az === bz && (ax > bx || (ax === bx && ay > by)))) { [ax, ay, az, bx, by, bz] = [bx, by, bz, ax, ay, az]; }
    const t = (z - az) / (bz - az);
    return [ax + (bx - ax) * t, ay + (by - ay) * t];
  };
  for (let i = 0; i < pos.length; i += 9) {
    const az = pos[i + 2]; const bz = pos[i + 5]; const cz = pos[i + 8];
    const ua = az >= z; const ub = bz >= z; const uc = cz >= z;
    if (ua === ub && ub === uc) continue;
    const pts = [];
    if (ua !== ub) pts.push(cross(pos[i], pos[i + 1], az, pos[i + 3], pos[i + 4], bz));
    if (ub !== uc) pts.push(cross(pos[i + 3], pos[i + 4], bz, pos[i + 6], pos[i + 7], cz));
    if (uc !== ua) pts.push(cross(pos[i + 6], pos[i + 7], cz, pos[i], pos[i + 1], az));
    if (pts.length === 2 && (pts[0][0] !== pts[1][0] || pts[0][1] !== pts[1][1])) segs.push([pts[0][0], pts[0][1], pts[1][0], pts[1][1]]);
  }
  // Snap end points that are closer than `q` to one node: exported meshes often have vertices that differ in the last bit.
  const extent = Math.max(1e-9, (() => { let lo = Infinity; let hi = -Infinity; for (const s of segs) for (const v of s) { if (v < lo) lo = v; if (v > hi) hi = v; } return Number.isFinite(lo) ? hi - lo : 0; })());
  const q = tolerance ?? extent * 1e-6;
  const cellOf = (v) => Math.floor(v / q);
  const grid = new Map(); const nodes = [];
  const nodeOf = (x, y) => {
    const cx = cellOf(x); const cy = cellOf(y);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const l = grid.get(`${cx + dx},${cy + dy}`);
      if (l) for (const id of l) if (Math.abs(nodes[id].x - x) <= q && Math.abs(nodes[id].y - y) <= q) return id;
    }
    const id = nodes.length; nodes.push({ x, y }); const k = `${cx},${cy}`; const l = grid.get(k); if (l) l.push(id); else grid.set(k, [id]); return id;
  };
  const edges = []; const at = [];
  for (const sg of segs) {
    const a0 = nodeOf(sg[0], sg[1]); const b0 = nodeOf(sg[2], sg[3]);
    if (a0 === b0) continue;
    const idx = edges.length; edges.push([a0, b0]);
    (at[a0] ||= []).push(idx); (at[b0] ||= []).push(idx);
  }
  const used = new Uint8Array(edges.length); const loops = []; const open = [];
  for (let e0 = 0; e0 < edges.length; e0++) {
    if (used[e0]) continue;
    used[e0] = 1;
    const chain = [edges[e0][0], edges[e0][1]];
    const grow = (tail) => {
      for (;;) {
        const p = tail ? chain[chain.length - 1] : chain[0];
        const cand = (at[p] || []).find((j) => !used[j]);
        if (cand === undefined) return;
        used[cand] = 1;
        const [u, v] = edges[cand]; const nxt = u === p ? v : u;
        if (tail) chain.push(nxt); else chain.unshift(nxt);
      }
    };
    grow(true);
    if (chain[0] !== chain[chain.length - 1]) grow(false);
    const pts = chain.map((id) => ({ x: nodes[id].x, y: nodes[id].y }));
    if (chain.length > 3 && chain[0] === chain[chain.length - 1]) { pts.pop(); loops.push(pts); } else open.push(pts);
  }
  return { loops, open };
}
