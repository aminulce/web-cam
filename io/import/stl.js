/**
 * STL reader (binary and ASCII), worker-safe. Returns triangles as one Float32Array (9 numbers per triangle: three
 * x,y,z vertices). Normals are ignored (recomputed from the vertices when needed). Zero-area triangles are dropped.
 */
import { ImportError } from './common.js';

export const MAX_STL_BYTES = 400 * 1024 * 1024;
export const MAX_TRIANGLES = 6_000_000;
const WELD_CHECK_LIMIT = 1_000_000; // the watertight check is skipped above this many triangles

const lineAt = (text, pos) => { let n = 1; for (let i = text.indexOf('\n'); i !== -1 && i < pos; i = text.indexOf('\n', i + 1)) n++; return n; };

function bytesOf(input) {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new ImportError('The STL data could not be read.');
}

/** 'binary' | 'ascii' | null. A binary file may start with "solid", so the size arithmetic decides first. */
export function detectStlFormat(u8) {
  if (u8.length >= 84) {
    const n = new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getUint32(80, true);
    if (84 + 50 * n === u8.length) return 'binary';
  }
  let i = 0; while (i < u8.length && i < 64 && (u8[i] <= 32 || u8[i] === 0xef || u8[i] === 0xbb || u8[i] === 0xbf)) i++;
  const head = String.fromCharCode(...u8.subarray(i, Math.min(u8.length, i + 5))).toLowerCase();
  if (head === 'solid') return 'ascii';
  return u8.length >= 84 ? 'binary' : null;
}

function parseBinary(u8, warnings) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const declared = dv.getUint32(80, true);
  const fit = Math.floor((u8.length - 84) / 50);
  if (declared > fit) throw new ImportError(`This STL file is truncated: its header says ${declared.toLocaleString()} triangles but the file only holds ${fit.toLocaleString()}. Re-export or re-download the model.`);
  if (84 + 50 * declared < u8.length) warnings.push(`${u8.length - 84 - 50 * declared} extra byte(s) at the end of the file were ignored.`);
  if (declared === 0) throw new ImportError('This STL file contains no triangles.');
  if (declared > MAX_TRIANGLES) throw new ImportError(`This model has ${declared.toLocaleString()} triangles; the limit is ${MAX_TRIANGLES.toLocaleString()}. Decimate it in a mesh tool first.`);
  const pos = new Float32Array(declared * 9); let kept = 0; let degenerate = 0;
  for (let t = 0; t < declared; t++) {
    const o = 84 + t * 50 + 12;
    const a0 = dv.getFloat32(o, true); const a1 = dv.getFloat32(o + 4, true); const a2 = dv.getFloat32(o + 8, true);
    const b0 = dv.getFloat32(o + 12, true); const b1 = dv.getFloat32(o + 16, true); const b2 = dv.getFloat32(o + 20, true);
    const c0 = dv.getFloat32(o + 24, true); const c1 = dv.getFloat32(o + 28, true); const c2 = dv.getFloat32(o + 32, true);
    if (!(Number.isFinite(a0 + a1 + a2 + b0 + b1 + b2 + c0 + c1 + c2))) throw new ImportError(`Triangle ${t + 1} has a coordinate that is not a number (NaN or infinity). The file is damaged.`);
    const ux = b0 - a0; const uy = b1 - a1; const uz = b2 - a2; const vx = c0 - a0; const vy = c1 - a1; const vz = c2 - a2;
    const nx = uy * vz - uz * vy; const ny = uz * vx - ux * vz; const nz = ux * vy - uy * vx;
    if (nx * nx + ny * ny + nz * nz === 0) { degenerate++; continue; }
    const k = kept * 9; pos[k] = a0; pos[k + 1] = a1; pos[k + 2] = a2; pos[k + 3] = b0; pos[k + 4] = b1; pos[k + 5] = b2; pos[k + 6] = c0; pos[k + 7] = c1; pos[k + 8] = c2; kept++;
  }
  return { pos: kept === declared ? pos : pos.slice(0, kept * 9), kept, degenerate, name: '' };
}

function parseAscii(u8, warnings) {
  const text = new TextDecoder('utf-8').decode(u8);
  const nameMatch = /^\s*solid[ \t]*([^\r\n]*)/i.exec(text);
  const re = /vertex\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)/gi;
  const out = []; let m; let count = 0;
  while ((m = re.exec(text))) {
    const x = Number(m[1]); const y = Number(m[2]); const z = Number(m[3]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) throw new ImportError(`Line ${lineAt(text, m.index)}: "${m[0].slice(0, 40)}" is not a valid vertex (coordinates must be numbers).`);
    out.push(x, y, z); count++;
    if (count > MAX_TRIANGLES * 3) throw new ImportError(`This model has more than ${MAX_TRIANGLES.toLocaleString()} triangles; decimate it in a mesh tool first.`);
  }
  if (count === 0) throw new ImportError('No triangles were found in this ASCII STL file (no "vertex" lines).');
  if (count % 3 !== 0) throw new ImportError(`The ASCII STL file is damaged or cut off: it has ${count} vertices, which is not a multiple of 3 (a triangle needs three).`);
  if (!/endsolid/i.test(text)) warnings.push('The file has no "endsolid" line; it may be cut off.');
  const tris = count / 3; const pos = new Float32Array(tris * 9); let kept = 0; let degenerate = 0;
  for (let t = 0; t < tris; t++) {
    const o = t * 9;
    const ux = out[o + 3] - out[o]; const uy = out[o + 4] - out[o + 1]; const uz = out[o + 5] - out[o + 2];
    const vx = out[o + 6] - out[o]; const vy = out[o + 7] - out[o + 1]; const vz = out[o + 8] - out[o + 2];
    const nx = uy * vz - uz * vy; const ny = uz * vx - ux * vz; const nz = ux * vy - uy * vx;
    if (nx * nx + ny * ny + nz * nz === 0) { degenerate++; continue; }
    for (let k = 0; k < 9; k++) pos[kept * 9 + k] = out[o + k];
    kept++;
  }
  return { pos: pos.slice(0, kept * 9), kept, degenerate, name: nameMatch ? nameMatch[1].trim() : '' };
}

/** Share vertices by exact position and count edges used by only one triangle (holes) or by more than two. */
export function checkWatertight(pos, count) {
  const n = count * 3; const size = 1 << Math.ceil(Math.log2(n * 2 + 2));
  const table = new Int32Array(size).fill(-1); const ids = new Uint32Array(n); let unique = 0;
  const u32 = new Uint32Array(pos.buffer, pos.byteOffset, pos.length);
  const rep = []; // representative vertex index per unique id
  for (let v = 0; v < n; v++) {
    const a = u32[v * 3]; const b = u32[v * 3 + 1]; const c = u32[v * 3 + 2];
    let h = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791)) >>> 0 & (size - 1);
    for (;;) {
      const slot = table[h];
      if (slot === -1) { table[h] = unique; rep.push(v); ids[v] = unique++; break; }
      const r = rep[slot];
      if (u32[r * 3] === a && u32[r * 3 + 1] === b && u32[r * 3 + 2] === c) { ids[v] = slot; break; }
      h = (h + 1) & (size - 1);
    }
  }
  const edges = new Map();
  for (let t = 0; t < count; t++) {
    for (let e = 0; e < 3; e++) {
      const p = ids[t * 3 + e]; const q = ids[t * 3 + ((e + 1) % 3)];
      if (p === q) continue;
      const key = p < q ? p * unique + q : q * unique + p;
      edges.set(key, (edges.get(key) || 0) + 1);
    }
  }
  let open = 0; let over = 0;
  for (const c of edges.values()) { if (c === 1) open++; else if (c > 2) over++; }
  return { vertices: unique, openEdges: open, nonManifoldEdges: over };
}

/**
 * @param {ArrayBuffer|Uint8Array} input
 * @returns {{positions:Float32Array, count:number, format:string, name:string, bounds:{min:number[],max:number[]}, warnings:string[], stats:object}}
 */
export function parseStl(input) {
  let u8;
  try { u8 = bytesOf(input); } catch (e) { throw e; }
  if (u8.length === 0) throw new ImportError('The file is empty.');
  if (u8.length > MAX_STL_BYTES) throw new ImportError(`The file is ${(u8.length / 1048576).toFixed(0)} MB; the limit for STL files is ${MAX_STL_BYTES / 1048576} MB.`);
  const format = detectStlFormat(u8);
  if (!format) throw new ImportError('This does not look like an STL file (too short for the binary format and it does not start with "solid"). If it is an SVG or DXF, use Import for drawings.');
  const warnings = [];
  const r = format === 'binary' ? parseBinary(u8, warnings) : parseAscii(u8, warnings);
  if (r.kept === 0) throw new ImportError('Every triangle in this STL file has zero area, so there is no surface to use.');
  if (r.degenerate) warnings.push(`${r.degenerate.toLocaleString()} zero-area triangle(s) were ignored.`);
  const p = r.pos;
  const min = [Infinity, Infinity, Infinity]; const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) { const v = p[i + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
  const stats = { triangles: r.kept, degenerate: r.degenerate, bytes: u8.length };
  if (r.kept <= WELD_CHECK_LIMIT) {
    const w = checkWatertight(p, r.kept);
    stats.vertices = w.vertices; stats.openEdges = w.openEdges; stats.nonManifoldEdges = w.nonManifoldEdges;
    if (w.openEdges) warnings.push(`The mesh is not closed: ${w.openEdges.toLocaleString()} edge(s) belong to only one triangle (holes or a bad export). The top-down height map is usually still fine; slicing may give open outlines.`);
  }
  return { positions: p, count: r.kept, format, name: r.name, bounds: { min, max }, warnings, stats };
}
