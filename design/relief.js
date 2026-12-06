/**
 * Height-map ("relief") engine: the data a 3D toolpath needs. Pure functions, worker-safe.
 *
 * A relief is a regular grid of top-surface heights seen from above. Cell (i, j) covers
 * x in [x + i*cell, x + (i+1)*cell), y in [y + j*cell, ...) and its height is sampled at the cell centre. Row 0 is the
 * lowest y. Cells the model does not cover are NaN. Heights are stored in the project as 16-bit codes.
 */
import { simplifyClosed } from '../io/trace.js';

export const MAX_RELIEF_CELLS = 16 * 1024 * 1024;
export const MAX_RELIEF_SIDE = 8192;
const CODE_RANGE = 65534; // codes 1..65535 map to zMin..zMax, 0 = empty

/** Top-down z-buffer of a triangle mesh. mesh coordinates are in job units already. */
export function rasterizeMesh(pos, { cell, minX, minY, maxX, maxY }, onProgress = () => {}) {
  const cols = Math.max(1, Math.ceil((maxX - minX) / cell - 1e-9)); const rows = Math.max(1, Math.ceil((maxY - minY) / cell - 1e-9));
  if (cols > MAX_RELIEF_SIDE || rows > MAX_RELIEF_SIDE || cols * rows > MAX_RELIEF_CELLS) {
    const e = new Error(`The height map would be ${cols} × ${rows} cells; the limit is ${MAX_RELIEF_CELLS.toLocaleString()} cells (${MAX_RELIEF_SIDE} per side). Use a larger cell size.`); e.name = 'ImportError'; throw e;
  }
  const z = new Float32Array(cols * rows).fill(NaN);
  const n = pos.length / 9; const inv = 1 / cell; let covered = 0;
  for (let t = 0; t < n; t++) {
    const o = t * 9;
    const x0 = pos[o]; const y0 = pos[o + 1]; const z0 = pos[o + 2];
    const x1 = pos[o + 3]; const y1 = pos[o + 4]; const z1 = pos[o + 5];
    const x2 = pos[o + 6]; const y2 = pos[o + 7]; const z2 = pos[o + 8];
    const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (area === 0) continue; // vertical wall seen edge-on
    const i0 = Math.max(0, Math.floor((Math.min(x0, x1, x2) - minX) * inv - 0.5)); const i1 = Math.min(cols - 1, Math.ceil((Math.max(x0, x1, x2) - minX) * inv - 0.5));
    const j0 = Math.max(0, Math.floor((Math.min(y0, y1, y2) - minY) * inv - 0.5)); const j1 = Math.min(rows - 1, Math.ceil((Math.max(y0, y1, y2) - minY) * inv - 0.5));
    const ia = 1 / area; const eps = -1e-9;
    for (let j = j0; j <= j1; j++) {
      const py = minY + (j + 0.5) * cell;
      for (let i = i0; i <= i1; i++) {
        const px = minX + (i + 0.5) * cell;
        const w0 = ((x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)) * ia;
        const w1 = ((x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)) * ia;
        const w2 = 1 - w0 - w1;
        if (w0 < eps || w1 < eps || w2 < eps) continue;
        const h = w0 * z0 + w1 * z1 + w2 * z2; const idx = j * cols + i; const cur = z[idx];
        if (Number.isNaN(cur)) { z[idx] = h; covered++; } else if (h > cur) z[idx] = h;
      }
    }
    if ((t & 0x3fff) === 0) onProgress(t / n);
  }
  let zMin = Infinity; let zMax = -Infinity;
  for (let k = 0; k < z.length; k++) { const v = z[k]; if (v === v) { if (v < zMin) zMin = v; if (v > zMax) zMax = v; } }
  return { cols, rows, cell, x: minX, y: minY, z, zMin, zMax, covered };
}

export function encodeHeights(z, zMin, zMax) {
  const codes = new Uint16Array(z.length); const span = zMax - zMin;
  for (let i = 0; i < z.length; i++) { const v = z[i]; codes[i] = v !== v ? 0 : span > 0 ? 1 + Math.round(((v - zMin) / span) * CODE_RANGE) : 1; }
  return codes;
}
export function decodeHeights(codes, zMin, zMax) {
  const z = new Float32Array(codes.length); const span = zMax - zMin;
  for (let i = 0; i < codes.length; i++) { const c = codes[i]; z[i] = c === 0 ? NaN : span > 0 ? zMin + ((c - 1) / CODE_RANGE) * span : zMin; }
  return z;
}

export function bytesToBase64(u8) {
  let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
export function base64ToBytes(b64) {
  const s = atob(b64); const u8 = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i); return u8;
}
export const codesToBase64 = (codes) => bytesToBase64(new Uint8Array(codes.buffer, codes.byteOffset, codes.byteLength));
export const base64ToCodes = (b64) => { const u8 = base64ToBytes(b64); return new Uint16Array(u8.buffer, 0, u8.length >> 1); };
export const expectedBase64Length = (cols, rows) => 4 * Math.ceil((cols * rows * 2) / 3);

const decodedCache = new WeakMap();
/** Project relief record -> {cols, rows, cell, x, y, zMin, zMax, z: Float32Array}. Cached per (frozen) record. */
export function decodeRelief(rec) {
  let d = decodedCache.get(rec);
  if (!d) { d = { cols: rec.cols, rows: rec.rows, cell: rec.cell, x: rec.x, y: rec.y, zMin: rec.zMin, zMax: rec.zMax, z: decodeHeights(base64ToCodes(rec.data), rec.zMin, rec.zMax) }; decodedCache.set(rec, d); }
  return d;
}

/** Height at world (x, y): bilinear between cell centres, falling back to the nearest covered cell; NaN outside. */
export function sampleRelief(r, x, y) {
  const fx = (x - r.x) / r.cell - 0.5; const fy = (y - r.y) / r.cell - 0.5;
  if (fx < -0.5 || fy < -0.5 || fx > r.cols - 0.5 || fy > r.rows - 0.5) return NaN;
  const i = Math.floor(fx); const j = Math.floor(fy); const tx = fx - i; const ty = fy - j;
  const g = (a, b) => (a >= 0 && b >= 0 && a < r.cols && b < r.rows ? r.z[b * r.cols + a] : NaN);
  const v = [g(i, j), g(i + 1, j), g(i, j + 1), g(i + 1, j + 1)];
  const w = [(1 - tx) * (1 - ty), tx * (1 - ty), (1 - tx) * ty, tx * ty];
  let sum = 0; let ws = 0;
  for (let k = 0; k < 4; k++) if (v[k] === v[k]) { sum += v[k] * w[k]; ws += w[k]; }
  return ws > 0 ? sum / ws : NaN;
}

/** Tool shapes: height `h(d)` of the cutting surface above the tip at horizontal distance d from the axis. */
export function toolProfile(tool) {
  const R = tool.diameter / 2;
  if (!(R > 0)) throw new RangeError('tool diameter must be greater than zero');
  switch (tool.type) {
    case 'flat': return { radius: R, h: () => 0 };
    case 'ball': return { radius: R, h: (d) => R - Math.sqrt(Math.max(0, R * R - d * d)) };
    case 'vbit': {
      const half = ((tool.angle ?? 60) * Math.PI) / 360; const tip = (tool.tipDiameter ?? 0) / 2;
      if (!(half > 0 && half < Math.PI / 2)) throw new RangeError('V-bit angle must be between 0 and 180 degrees');
      const k = 1 / Math.tan(half);
      return { radius: R, h: (d) => Math.max(0, d - tip) * k };
    }
    default: throw new RangeError(`unknown tool type "${tool.type}"`);
  }
}

/**
 * Drop-cutter on a height map: for every cell, the lowest Z the tool TIP can reach without cutting into the model.
 *   tip(x, y) = max over the tool footprint of ( surface(x + dx, y + dy) - h(distance) )
 * Cells the model does not cover count as `floor` (the lowest allowed Z); pass -Infinity to ignore them.
 * Cells outside the grid are treated like uncovered cells. Cost is cells * footprint cells (see README).
 */
export function toolSurface(r, tool, { floor = -Infinity } = {}, onProgress = () => {}) {
  const prof = toolProfile(tool);
  const rc = Math.ceil(prof.radius / r.cell - 1e-9);
  const { cols, rows } = r; const src = new Float32Array(cols * rows);
  let hi = -Infinity; let lo = Infinity;
  for (let i = 0; i < src.length; i++) { const v = r.z[i]; const w = v === v ? v : floor; src[i] = w; if (w > hi) hi = w; if (w < lo) lo = w; }
  // Every cell's result is at least its own height (or the floor), so a part of the tool that sits higher above the tip than the
  // whole height range of the grid can never decide the result: leave it out (a big saving for V-bits on shallow reliefs).
  const reach = Number.isFinite(floor) && Number.isFinite(hi) ? hi - Math.min(lo, floor) + 1e-9 : Infinity;
  const offs = [];
  for (let dy = -rc; dy <= rc; dy++) for (let dx = -rc; dx <= rc; dx++) {
    const d = Math.hypot(dx, dy) * r.cell;
    if (d > prof.radius + 1e-9) continue;
    const h = prof.h(Math.min(d, prof.radius));
    if (h <= reach) offs.push({ dx, dy, h });
  }
  const out = new Float32Array(cols * rows);
  const nO = offs.length; const odx = new Int32Array(nO); const ody = new Int32Array(nO); const oh = new Float64Array(nO);
  offs.forEach((o, k) => { odx[k] = o.dx; ody[k] = o.dy; oh[k] = o.h; });
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      let best = floor; // outside the grid the surface is the floor
      for (let k = 0; k < nO; k++) {
        const a = i + odx[k]; const b = j + ody[k];
        if (a < 0 || b < 0 || a >= cols || b >= rows) continue;
        const v = src[b * cols + a] - oh[k];
        if (v > best) best = v;
      }
      out[j * cols + i] = best;
    }
    if ((j & 15) === 0) onProgress(j / rows);
  }
  return { ...r, z: out, toolRadiusCells: rc, footprint: nO };
}

/**
 * Outlines of the region whose surface is at or above `level` (the material that must still be removed when cutting
 * down to that level). Marching squares with linear interpolation; the grid is padded so every outline closes.
 * @returns {{x:number,y:number}[][]} loops; outer loops are counter-clockwise, holes clockwise
 */
export function reliefContours(r, level, { empty = 'below', simplify = 0 } = {}) {
  const { cols, rows } = r; const W = cols + 2; const H = rows + 2;
  const f = (i, j) => { // padded sample: outside and empty cells are far below the level (or above for empty = 'above')
    if (i < 1 || j < 1 || i > cols || j > rows) return -Infinity;
    const v = r.z[(j - 1) * cols + (i - 1)];
    return v === v ? v : empty === 'above' ? Infinity : -Infinity;
  };
  const px = (i) => r.x + (i - 0.5) * r.cell; const py = (j) => r.y + (j - 0.5) * r.cell;
  const val = new Float64Array(W * H); for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) val[j * W + i] = f(i, j);
  const inside = (i, j) => val[j * W + i] >= level;
  // a grid edge is identified by (kind, i, j): kind 0 = horizontal edge from (i,j) to (i+1,j), 1 = vertical edge from (i,j) to (i,j+1)
  const eid = (kind, i, j) => (j * W + i) * 2 + kind;
  const pointOf = (id) => {
    const kind = id & 1; const cell = id >> 1; const i = cell % W; const j = (cell - i) / W;
    const a = val[j * W + i]; const b = kind === 0 ? val[j * W + i + 1] : val[(j + 1) * W + i];
    let t = 0.5;
    if (Number.isFinite(a) && Number.isFinite(b) && a !== b) t = Math.min(1, Math.max(0, (level - a) / (b - a)));
    return kind === 0 ? { x: px(i) + t * r.cell, y: py(j) } : { x: px(i), y: py(j) + t * r.cell };
  };
  const next = new Map(); // directed segment: edge id -> edge id (inside on the left)
  for (let j = 0; j < H - 1; j++) {
    for (let i = 0; i < W - 1; i++) {
      const a = inside(i, j); const b = inside(i + 1, j); const c = inside(i + 1, j + 1); const d = inside(i, j + 1);
      const code = (a ? 1 : 0) | (b ? 2 : 0) | (c ? 4 : 0) | (d ? 8 : 0);
      if (code === 0 || code === 15) continue;
      const bottom = eid(0, i, j); const right = eid(1, i + 1, j); const top = eid(0, i, j + 1); const left = eid(1, i, j);
      const seg = (from, to) => next.set(from, to);
      switch (code) {
        case 1: seg(left, bottom); break; case 2: seg(bottom, right); break; case 3: seg(left, right); break;
        case 4: seg(right, top); break; case 6: seg(bottom, top); break; case 7: seg(left, top); break;
        case 8: seg(top, left); break; case 9: seg(top, bottom); break; case 11: seg(top, right); break;
        case 12: seg(right, left); break; case 13: seg(right, bottom); break; case 14: seg(bottom, left); break;
        case 5: case 10: { // saddle: decide by the cell's average
          const centre = (val[j * W + i] + val[j * W + i + 1] + val[(j + 1) * W + i + 1] + val[(j + 1) * W + i]) / 4;
          const joined = centre >= level;
          if (code === 5) { if (joined) { seg(left, top); seg(right, bottom); } else { seg(left, bottom); seg(right, top); } }
          else if (joined) { seg(bottom, left); seg(top, right); } else { seg(bottom, right); seg(top, left); }
          break;
        }
        default: break;
      }
    }
  }
  const loops = []; const seen = new Set();
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const ids = []; let cur = start;
    while (cur !== undefined && !seen.has(cur)) { seen.add(cur); ids.push(cur); cur = next.get(cur); }
    if (cur === start && ids.length >= 3) {
      let pts = ids.map(pointOf);
      if (simplify > 0) pts = simplifyClosed(pts.map((p) => [p.x, p.y]), simplify).map(([x, y]) => ({ x, y }));
      if (pts.length >= 3) loops.push(pts.reverse()); // the walk keeps the inside on its right; reverse so outer loops are counter-clockwise
    }
  }
  return loops;
}

/** Outline of everything the model covers, seen from above (the "silhouette"). */
export function reliefSilhouette(r, opts = {}) {
  const mask = { ...r, z: Float32Array.from(r.z, (v) => (v === v ? 1 : 0)) };
  return reliefContours(mask, 0.5, opts);
}

/** Shaded picture of a relief (RGBA, row 0 at the top = highest y) for previews. */
export function shadeRelief(r, { lightDeg = 135 } = {}) { // lightDeg = direction towards the light (135° = from the upper left, like a map hillshade)
  const { cols, rows, z } = r; const img = new Uint8ClampedArray(cols * rows * 4);
  const span = r.zMax - r.zMin || 1; const lx = Math.cos((lightDeg * Math.PI) / 180); const ly = Math.sin((lightDeg * Math.PI) / 180);
  const at = (i, j) => { const ci = Math.min(cols - 1, Math.max(0, i)); const cj = Math.min(rows - 1, Math.max(0, j)); const v = z[cj * cols + ci]; return v; };
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const v = z[j * cols + i]; const o = ((rows - 1 - j) * cols + i) * 4;
      if (v !== v) { img[o + 3] = 0; continue; }
      const l = at(i - 1, j); const rr = at(i + 1, j); const d = at(i, j - 1); const u = at(i, j + 1);
      const gx = ((rr === rr ? rr : v) - (l === l ? l : v)) / (2 * r.cell); const gy = ((u === u ? u : v) - (d === d ? d : v)) / (2 * r.cell);
      const shade = Math.max(0, Math.min(1, 0.65 + 0.9 * (-gx * lx - gy * ly) / Math.hypot(1, gx, gy)));
      const h = (v - r.zMin) / span;
      img[o] = Math.round(255 * shade * (0.55 + 0.45 * h)); img[o + 1] = Math.round(255 * shade * (0.62 + 0.3 * h)); img[o + 2] = Math.round(255 * shade * (0.8 - 0.3 * h)); img[o + 3] = 255;
    }
  }
  return img;
}
