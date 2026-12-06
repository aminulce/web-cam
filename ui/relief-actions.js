/** Turn a stored 3D model into a vector shape (outline at a depth, or silhouette). One undo step. Shared by the Models panel and the 3D view. */
import { decodeRelief, reliefContours, reliefSilhouette } from '../design/relief.js';

const nm = (v) => String(+v.toFixed(4));

/** @returns {{ok:boolean, message:string, ids?:string[]}} */
export function reliefToShape(store, rec, kind, depth = 0, coalesceKey = null) {
  if (kind !== 'silhouette' && kind !== 'contour') return { ok: false, message: `Unknown outline kind "${kind}".` };
  if (kind === 'contour' && !(Number.isFinite(depth) && depth >= 0)) return { ok: false, message: 'The depth must be zero or more.' };
  const r = decodeRelief(rec); const simplify = rec.cell * 0.5;
  const loops = kind === 'silhouette' ? reliefSilhouette(r, { simplify }) : reliefContours(r, -depth, { simplify });
  const u = store.getState().job.units;
  if (!loops.length) return { ok: false, message: kind === 'silhouette' ? 'The model has no outline.' : `Nothing of the model is at ${nm(depth)} ${u} below its top.` };
  const name = (kind === 'silhouette' ? `${rec.name} silhouette` : `${rec.name} @ -${nm(depth)}`).slice(0, 190);
  const def = { name, kind: 'path', fill: 'evenodd', group: null, subpaths: loops.map((l) => ({ closed: true, nodes: l.map((p) => ({ x: p.x, y: p.y })) })) };
  const before = store.getState().shapes.length;
  const res = store.tryDispatch({ type: 'shapes/replace', remove: [], add: [def] }, coalesceKey ? { coalesceKey } : undefined);
  if (!res.ok) return { ok: false, message: res.errors.map((e) => e.message).join('; ') };
  return { ok: true, message: `Made "${name}" (${loops.length} outline${loops.length === 1 ? '' : 's'}).`, ids: store.getState().shapes.slice(before).map((s) => s.id) };
}
