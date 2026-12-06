/**
 * Relief (3D model height map) records stored in the project: validation and sanitising.
 * record = { id:'m<N>', name, source, cols, rows, cell, x, y, zMin, zMax, data }
 *   cell, x, y, zMin, zMax are in job units; data is base64 of cols*rows little-endian uint16 codes (0 = empty).
 */
import { MAX_RELIEF_CELLS, MAX_RELIEF_SIDE, expectedBase64Length } from '../design/relief.js';
import { coordLimit } from './shape.js';

export const MAX_RELIEFS = 50;
export const MAX_RELIEF_TOTAL_CELLS = 64 * 1024 * 1024;
const MAX_NAME = 200;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const fin = (v) => typeof v === 'number' && Number.isFinite(v);

export function validateReliefs(reliefs, units, nextId) {
  const errors = [];
  if (!Array.isArray(reliefs)) return [{ field: 'reliefs', message: 'must be an array' }];
  if (reliefs.length > MAX_RELIEFS) errors.push({ field: 'reliefs', message: `at most ${MAX_RELIEFS} models` });
  const lim = coordLimit(units); const seen = new Set(); let total = 0;
  reliefs.forEach((r, i) => {
    const p = `reliefs[${i}]`; const bad = (f, m) => errors.push({ field: `${p}.${f}`, message: m });
    if (r === null || typeof r !== 'object' || Array.isArray(r)) return bad('', 'must be an object');
    if (typeof r.id !== 'string' || !ID_RE.test(r.id)) bad('id', 'must be 1-64 letters, digits, - or _');
    else {
      if (seen.has(r.id)) bad('id', 'duplicate id'); seen.add(r.id);
      const m = /^m(\d+)$/.exec(r.id); if (m && Number.isInteger(nextId) && Number(m[1]) >= nextId) bad('id', 'is not below nextId');
    }
    if (typeof r.name !== 'string' || r.name.trim() === '' || r.name.length > MAX_NAME) bad('name', `must be non-empty text up to ${MAX_NAME} characters`);
    if (typeof r.source !== 'string' || r.source.length > MAX_NAME) bad('source', `must be text up to ${MAX_NAME} characters`);
    const dimOk = Number.isInteger(r.cols) && Number.isInteger(r.rows) && r.cols >= 1 && r.rows >= 1;
    if (!dimOk) bad('cols', 'cols and rows must be integers >= 1');
    else if (r.cols > MAX_RELIEF_SIDE || r.rows > MAX_RELIEF_SIDE || r.cols * r.rows > MAX_RELIEF_CELLS) bad('cols', 'height map is too large');
    else total += r.cols * r.rows;
    if (!fin(r.cell) || r.cell <= 0 || r.cell > lim) bad('cell', 'must be a positive number');
    for (const k of ['x', 'y', 'zMin', 'zMax']) if (!fin(r[k]) || Math.abs(r[k]) > lim) bad(k, `must be a number within ±${lim}`);
    if (fin(r.zMin) && fin(r.zMax) && r.zMin > r.zMax) bad('zMin', 'must not exceed zMax');
    if (dimOk && fin(r.cell) && (Math.abs(r.x + r.cols * r.cell) > lim * 2 || Math.abs(r.y + r.rows * r.cell) > lim * 2)) bad('x', 'model extends beyond the allowed area');
    if (typeof r.data !== 'string' || !B64_RE.test(r.data)) bad('data', 'must be base64 text');
    else if (dimOk && r.cols <= MAX_RELIEF_SIDE && r.rows <= MAX_RELIEF_SIDE && r.data.length !== expectedBase64Length(r.cols, r.rows)) bad('data', 'length does not match cols × rows');
  });
  if (total > MAX_RELIEF_TOTAL_CELLS) errors.push({ field: 'reliefs', message: 'models together exceed the memory limit' });
  return errors;
}

export function sanitizeRelief(r) {
  const z = (v) => (v === 0 ? 0 : v);
  return { id: r.id, name: r.name, source: r.source, cols: r.cols, rows: r.rows, cell: r.cell, x: z(r.x), y: z(r.y), zMin: z(r.zMin), zMax: z(r.zMax), data: r.data };
}
