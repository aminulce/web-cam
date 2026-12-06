/**
 * STL tasks that run in the io worker (or on the main thread when workers are unavailable).
 *   stl-load  {buffer}            parse the file, keep the mesh in memory, return a small description
 *   stl-build {token, options}    orient / scale / place the mesh and make a relief, outlines or a silhouette
 * The parsed mesh stays inside whichever thread parsed it; only small results and typed arrays travel.
 */
import { parseStl } from './import/stl.js';
import { ImportError, MM_PER } from './import/common.js';
import { IDENTITY3D, ORIENTATIONS, mulAffine, scaleAffine, transformMesh, sliceMesh } from '../design/mesh.js';
import { rasterizeMesh, encodeHeights, reliefSilhouette, shadeRelief, MAX_RELIEF_CELLS, MAX_RELIEF_SIDE } from '../design/relief.js';
import { simplifyClosed } from './trace.js';
import { packShapes } from './pack.js';

export const STL_UNITS = ['mm', 'cm', 'm', 'in', 'ft'];
export const STL_MODES = ['relief', 'slice', 'silhouette'];
const PREVIEW_SIDE = 480;

let cache = { token: 0, mesh: null };

export function stlLoad({ buffer }, onProgress = () => {}) {
  cache = { token: cache.token, mesh: null }; // free the previous model first
  const r = parseStl(buffer);
  onProgress(1);
  cache = { token: cache.token + 1, mesh: r };
  return { token: cache.token, name: r.name, format: r.format, count: r.count, bounds: r.bounds, warnings: r.warnings, stats: r.stats };
}
export const stlRelease = () => { cache = { token: cache.token, mesh: null }; };

function fail(msg) { throw new ImportError(msg); }

/** Matrix from source STL coordinates to job coordinates (before placement). */
function matrixFor(o, mesh) {
  const orient = ORIENTATIONS[o.orientation || 'z-up'];
  if (!orient) fail(`Unknown orientation "${o.orientation}".`);
  const src = MM_PER[o.units]; const dst = MM_PER[o.targetUnits];
  if (!src || !STL_UNITS.includes(o.units)) fail(`Unknown model unit "${o.units}".`);
  if (!dst) fail(`Unknown job unit "${o.targetUnits}".`);
  const scale = o.scale ?? 1; const zs = o.zScale ?? 1;
  if (!(scale > 0) || !Number.isFinite(scale)) fail('The scale must be a number greater than zero.');
  if (!(zs > 0) || !Number.isFinite(zs)) fail('The depth scale must be a number greater than zero.');
  const f = (src / dst) * scale;
  void mesh;
  return mulAffine(scaleAffine(f, f, f * zs), orient.m);
}

/** Bounds of the transformed box (exact for any rotation by multiples of 90°, conservative otherwise). */
function boxBounds(b, m) {
  const min = [Infinity, Infinity, Infinity]; const max = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < 8; k++) {
    const p = [k & 1 ? b.max[0] : b.min[0], k & 2 ? b.max[1] : b.min[1], k & 4 ? b.max[2] : b.min[2]];
    for (let a = 0; a < 3; a++) { const v = m[a * 4] * p[0] + m[a * 4 + 1] * p[1] + m[a * 4 + 2] * p[2] + m[a * 4 + 3]; if (v < min[a]) min[a] = v; if (v > max[a]) max[a] = v; }
  }
  return { min, max };
}

function placement(o, bb) {
  const m = o.material || { width: 0, height: 0 };
  let dx = 0; let dy = 0;
  if (o.place === 'origin') { dx = -bb.min[0]; dy = -bb.min[1]; } else if (o.place === 'center') { dx = m.width / 2 - (bb.min[0] + bb.max[0]) / 2; dy = m.height / 2 - (bb.min[1] + bb.max[1]) / 2; }
  return { dx, dy, dz: -bb.max[2] };
}

function checkSize(w, h, d, label) {
  if (!(w > 0 && h > 0)) fail(`The ${label} has no width or height in the top view (size ${w} × ${h}). Try another orientation.`);
  void d;
}

function loopsToShape(loops, name) {
  return { name, kind: 'path', fill: 'evenodd', group: null, subpaths: loops.map((l) => ({ closed: true, nodes: l.map((p) => ({ x: p.x, y: p.y })) })) };
}
function shapeStats(shapes) {
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity; let nodes = 0; let subpaths = 0;
  for (const s of shapes) for (const sp of s.subpaths) { subpaths++; nodes += sp.nodes.length; for (const n of sp.nodes) { if (n.x < minX) minX = n.x; if (n.x > maxX) maxX = n.x; if (n.y < minY) minY = n.y; if (n.y > maxY) maxY = n.y; } }
  return { nodes, subpaths, width: maxX - minX, height: maxY - minY, bounds: { minX, minY, maxX, maxY } };
}

/** Max-pool a relief down so its longest side is about PREVIEW_SIDE, then shade it. */
function previewImage(r) {
  const s = Math.max(1, Math.ceil(Math.max(r.cols, r.rows) / PREVIEW_SIDE));
  const cols = Math.ceil(r.cols / s); const rows = Math.ceil(r.rows / s); const z = new Float32Array(cols * rows).fill(NaN);
  for (let j = 0; j < r.rows; j++) { const pj = Math.floor(j / s); for (let i = 0; i < r.cols; i++) { const v = r.z[j * r.cols + i]; if (v === v) { const k = pj * cols + Math.floor(i / s); const c = z[k]; if (c !== c || v > c) z[k] = v; } } }
  return { width: cols, height: rows, rgba: shadeRelief({ cols, rows, cell: r.cell * s, z, zMin: r.zMin, zMax: r.zMax }) };
}

export function stlBuild({ token, options }, onProgress = () => {}) {
  const mesh = cache.mesh;
  if (!mesh || token !== cache.token) { const e = new ImportError('The model is no longer in memory. Choose the file again.'); e.code = 'STL_EVICTED'; throw e; }
  const o = options || {};
  const m = matrixFor(o, mesh);
  const bb = boxBounds(mesh.bounds, m);
  const { dx, dy, dz } = placement(o, bb);
  const size = [bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]];
  const info = { size, min: [bb.min[0] + dx, bb.min[1] + dy, bb.min[2] + dz], max: [bb.max[0] + dx, bb.max[1] + dy, bb.max[2] + dz] };
  if (o.mode === 'info') return { kind: 'info', info };
  if (!STL_MODES.includes(o.mode)) fail(`Unknown mode "${o.mode}".`);
  checkSize(size[0], size[1], size[2], 'model');
  const shift = mulAffine([1, 0, 0, dx, 0, 1, 0, dy, 0, 0, 1, dz], IDENTITY3D);
  const pos = transformMesh(mesh.positions, mulAffine(shift, m));
  const name = String(o.name || mesh.name || 'Model').slice(0, 150);
  const warnings = [];
  if (o.mode === 'slice') {
    const depth = o.depth ?? 0;
    if (!Number.isFinite(depth) || depth < 0) fail('The slice depth must be zero or more.');
    if (depth > size[2] + 1e-9) fail(`The slice depth (${+depth.toFixed(4)}) is deeper than the model (${+size[2].toFixed(4)}).`);
    const { loops, open } = sliceMesh(pos, -depth);
    onProgress(0.9);
    if (open.length) warnings.push(`${open.length} outline${open.length === 1 ? ' is' : 's are'} not closed (the mesh has holes at this height) and ${open.length === 1 ? 'was' : 'were'} left out.`);
    if (!loops.length) fail(`The model has no outline at ${+depth.toFixed(4)} below its top.`);
    const tol = o.simplify > 0 ? o.simplify : 0;
    const L = tol ? loops.map((l) => simplifyClosed(l.map((p) => [p.x, p.y]), tol).map((p) => ({ x: p[0], y: p[1] }))).filter((l) => l.length >= 3) : loops;
    const shapes = [loopsToShape(L, `${name} @ -${+depth.toFixed(3)}`)];
    return { kind: 'shapes', info, warnings, stats: shapeStats(shapes), shapes: packShapes(shapes) };
  }
  const cell = o.cell;
  if (!(cell > 0) || !Number.isFinite(cell)) fail('The cell size must be a number greater than zero.');
  const r = rasterizeMesh(pos, { cell, minX: info.min[0], minY: info.min[1], maxX: info.max[0], maxY: info.max[1] }, (v) => onProgress(v * 0.9));
  if (!r.covered) fail('Nothing of the model is visible from above. Try another orientation.');
  return finishRaster(o, r, info, name, warnings, onProgress);
}

function finishRaster(o, r, info, name, warnings, onProgress) {
  if (o.mode === 'silhouette') {
    const loops = reliefSilhouette(r, { simplify: o.simplify > 0 ? o.simplify : r.cell * 0.5 });
    if (!loops.length) fail('The silhouette is empty.');
    const shapes = [loopsToShape(loops, `${name} silhouette`)];
    return { kind: 'shapes', info, warnings, stats: shapeStats(shapes), shapes: packShapes(shapes) };
  }
  const zMax = 0; const zMin = Math.min(r.zMin, 0); // the model's top is Z 0 exactly (sampling may miss the very highest point)
  const codes = encodeHeights(r.z, zMin, zMax);
  onProgress(0.97);
  const prev = previewImage({ ...r, zMin, zMax });
  if (r.covered < r.cols * r.rows) warnings.push(`${Math.round((100 * (r.cols * r.rows - r.covered)) / (r.cols * r.rows))}% of the area has no model above it (left empty).`);
  return {
    kind: 'relief', info, warnings, name,
    relief: { cols: r.cols, rows: r.rows, cell: r.cell, x: r.x, y: r.y, zMin, zMax, covered: r.covered },
    codes, preview: prev,
  };
}

export const stlLimits = () => ({ cells: MAX_RELIEF_CELLS, side: MAX_RELIEF_SIDE });
export const stlTransfer = (res) => (!res ? [] : res.kind === 'relief' ? [res.codes.buffer, res.preview.rgba.buffer] : res.kind === 'shapes' ? res.shapes.flatMap((s) => [s.packed.counts.buffer, s.packed.closed.buffer, s.packed.flags.buffer, s.packed.coords.buffer]) : []);
