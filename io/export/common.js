/** Shared helpers for exporters (worker-safe). */
import { subpathsBounds, isCurve } from '../../design/flatten.js';

export class ExportError extends Error {
  constructor(message) { super(message); this.name = 'ExportError'; }
}

/** Number -> shortest text with at most `dp` decimals ("-0" and "1e-7" never appear). */
export function fmt(v, dp = 6) {
  if (!Number.isFinite(v)) throw new ExportError('A coordinate is not a finite number, so the file cannot be written.');
  let s = v.toFixed(dp);
  if (s.indexOf('.') !== -1) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

/** Shapes to export, in drawing order. `ids` (optional) limits to the selection. */
export function selectShapes(state, ids) {
  let shapes = state.shapes || [];
  if (ids && ids.length) { const set = new Set(ids); shapes = shapes.filter((s) => set.has(s.id)); }
  shapes = shapes.filter((s) => s.subpaths && s.subpaths.some((p) => p.nodes.length >= 2));
  if (!shapes.length) throw new ExportError(ids && ids.length ? 'The selected shapes contain no geometry to export.' : 'There is nothing to export: the project has no shapes.');
  return shapes;
}

export function contentBounds(shapes, units) {
  const b = subpathsBounds(shapes.flatMap((s) => s.subpaths), units === 'in' ? 0.0002 : 0.005);
  return b;
}

/** Split a subpath into runs of consecutive straight or curved segments. Each run: {curved, pts:[node...]} */
export function segmentRuns(sp) {
  const n = sp.nodes.length;
  const segs = sp.closed ? n : n - 1;
  const runs = [];
  for (let i = 0; i < segs; i++) {
    const a = sp.nodes[i]; const b = sp.nodes[(i + 1) % n];
    const curved = isCurve(a, b);
    const last = runs[runs.length - 1];
    if (last && last.curved === curved) last.nodes.push(b);
    else runs.push({ curved, nodes: [a, b] });
  }
  return runs;
}

export const mmPerUnit = (units) => (units === 'in' ? 25.4 : 1);
