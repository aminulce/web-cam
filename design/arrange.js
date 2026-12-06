/**
 * Align, distribute and array helpers. Everything works on "units": a group counts as one unit,
 * an ungrouped shape is a unit by itself. Results are lists of {ids, matrix} for the store's
 * shapes/transformEach and shapes/copy actions.
 */
import { shapeBounds, unionBounds, centerOf } from './hit.js';
import { translate, rotate } from './matrix.js';

/** Selected shapes -> units [{ids, bounds}] (groups expanded to all members). Shapes without geometry are skipped. */
export function unitsOf(shapes, ids) {
  const sel = new Set(ids);
  const groups = new Set(shapes.filter((s) => sel.has(s.id) && s.group).map((s) => s.group));
  const units = [];
  const byGroup = new Map();
  for (const s of shapes) {
    const inSel = sel.has(s.id) || (s.group && groups.has(s.group));
    if (!inSel) continue;
    if (s.group) {
      if (!byGroup.has(s.group)) { const u = { ids: [], list: [] }; byGroup.set(s.group, u); units.push(u); }
      byGroup.get(s.group).ids.push(s.id);
      byGroup.get(s.group).list.push(shapeBounds(s));
    } else units.push({ ids: [s.id], list: [shapeBounds(s)] });
  }
  return units.map((u) => ({ ids: u.ids, bounds: unionBounds(u.list) })).filter((u) => u.bounds);
}

export const ALIGN_MODES = Object.freeze(['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom']);

/** Move every unit so its edge/centre matches the reference bounds. */
export function alignItems(units, mode, ref) {
  if (!ALIGN_MODES.includes(mode)) throw new RangeError(`unknown align mode "${mode}"`);
  const r = ref || unionBounds(units.map((u) => u.bounds));
  const items = [];
  for (const u of units) {
    const b = u.bounds;
    let dx = 0; let dy = 0;
    if (mode === 'left') dx = r.minX - b.minX;
    else if (mode === 'right') dx = r.maxX - b.maxX;
    else if (mode === 'hcenter') dx = (r.minX + r.maxX) / 2 - (b.minX + b.maxX) / 2;
    else if (mode === 'bottom') dy = r.minY - b.minY;
    else if (mode === 'top') dy = r.maxY - b.maxY;
    else dy = (r.minY + r.maxY) / 2 - (b.minY + b.maxY) / 2;
    if (dx !== 0 || dy !== 0) items.push({ ids: u.ids, matrix: translate(dx, dy) });
  }
  return items;
}

/**
 * Spread units evenly along an axis ('x' | 'y'). by 'gaps': equal space between neighbours;
 * 'centers': equal distance between centres. The two outermost units stay put. Needs >= 3 units.
 */
export function distributeItems(units, axis, by = 'gaps') {
  if (units.length < 3) throw new RangeError('distribute needs at least three objects');
  const lo = axis === 'x' ? 'minX' : 'minY';
  const hi = axis === 'x' ? 'maxX' : 'maxY';
  const sorted = units.slice().sort((a, b) => (a.bounds[lo] + a.bounds[hi]) - (b.bounds[lo] + b.bounds[hi]));
  const first = sorted[0].bounds;
  const last = sorted[sorted.length - 1].bounds;
  const items = [];
  if (by === 'centers') {
    const c0 = (first[lo] + first[hi]) / 2;
    const c1 = (last[lo] + last[hi]) / 2;
    sorted.forEach((u, i) => {
      const target = c0 + ((c1 - c0) * i) / (sorted.length - 1);
      const d = target - (u.bounds[lo] + u.bounds[hi]) / 2;
      if (d !== 0) items.push({ ids: u.ids, matrix: axis === 'x' ? translate(d, 0) : translate(0, d) });
    });
  } else {
    const total = sorted.reduce((s, u) => s + (u.bounds[hi] - u.bounds[lo]), 0);
    const gap = (last[hi] - first[lo] - total) / (sorted.length - 1);
    let cursor = first[lo];
    sorted.forEach((u) => {
      const d = cursor - u.bounds[lo];
      if (d !== 0) items.push({ ids: u.ids, matrix: axis === 'x' ? translate(d, 0) : translate(0, d) });
      cursor += u.bounds[hi] - u.bounds[lo] + gap;
    });
  }
  return items;
}

/** Copies for a rows x cols grid; (0,0) is the original and is not included. Offsets may be negative. */
export function gridArrayItems(ids, { cols, rows, dx, dy }) {
  for (const [k, v] of [['cols', cols], ['rows', rows]]) if (!Number.isInteger(v) || v < 1 || v > 1000) throw new RangeError(`${k} must be a whole number from 1 to 1000`);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new RangeError('spacing must be finite numbers');
  if (cols * rows > 10000) throw new RangeError('that array would create more than 10000 copies');
  const items = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (r || c) items.push({ ids, matrix: translate(c * dx, r * dy) });
  return items;
}

/**
 * Copies around (cx, cy). `count` includes the original. totalAngle in degrees: 360 spreads evenly around the full
 * circle, otherwise the last copy sits at totalAngle. rotateItems turns each copy with its position.
 * `centre` is the unit's own centre, used when copies keep their orientation.
 */
export function circularArrayItems(ids, { count, cx, cy, totalAngle = 360, rotateItems = true, centre }) {
  if (!Number.isInteger(count) || count < 2 || count > 10000) throw new RangeError('count must be a whole number from 2 to 10000');
  if (![cx, cy, totalAngle].every(Number.isFinite)) throw new RangeError('centre and angle must be finite numbers');
  const full = Math.abs(totalAngle) >= 360 - 1e-9;
  const step = (totalAngle * Math.PI) / 180 / (full ? count : count - 1);
  const items = [];
  for (let i = 1; i < count; i++) {
    const R = rotate(step * i, cx, cy);
    if (rotateItems) items.push({ ids, matrix: R });
    else {
      if (!centre) throw new RangeError('centre of the object is needed when copies keep their orientation');
      const nx = cx + (centre.x - cx) * Math.cos(step * i) - (centre.y - cy) * Math.sin(step * i);
      const ny = cy + (centre.x - cx) * Math.sin(step * i) + (centre.y - cy) * Math.cos(step * i);
      items.push({ ids, matrix: translate(nx - centre.x, ny - centre.y) });
    }
  }
  return items;
}

export { centerOf };
