/**
 * Lead-in / lead-out for profile cuts. The cutter approaches the contour along a quarter circle (or a 45-degree line) that lies
 * on the waste side, so it meets the wall tangentially and leaves no plunge mark. The start is the middle of a straight edge.
 *
 * Climb milling keeps the material on the left of travel, so the waste is on the right; conventional is the other way round.
 */
import * as geo from '../geometry/index.js';
import { dist } from './emit.js';

const STEP = (10 * Math.PI) / 180;

/**
 * Points of the lead-in (from the far end up to, but not including, p0) and the lead-out (after p0 to the far end).
 * @param p0 point on the contour; t unit direction of travel there; wasteLeft true when the waste is on the left
 */
export function leadGeometry(p0, t, wasteLeft, kind, size) {
  const n = wasteLeft ? { x: -t.y, y: t.x } : { x: t.y, y: -t.x };
  if (kind === 'line') {
    const k = Math.SQRT1_2 * size;
    return { inPts: [{ x: p0.x + n.x * k - t.x * k, y: p0.y + n.y * k - t.y * k }], outPts: [{ x: p0.x + n.x * k + t.x * k, y: p0.y + n.y * k + t.y * k }] };
  }
  // circle centre on the waste side; sigma = +1 when the cutter turns counter-clockwise (waste on the left)
  const c = { x: p0.x + n.x * size, y: p0.y + n.y * size };
  const sigma = wasteLeft ? 1 : -1;
  const r0 = { x: -n.x * size, y: -n.y * size };
  const rot = (v, a) => ({ x: v.x * Math.cos(a) - v.y * Math.sin(a), y: v.x * Math.sin(a) + v.y * Math.cos(a) });
  const steps = Math.ceil(Math.PI / 2 / STEP);
  const inPts = []; const outPts = [];
  for (let i = steps; i >= 1; i--) { const v = rot(r0, -sigma * (i / steps) * (Math.PI / 2)); inPts.push({ x: c.x + v.x, y: c.y + v.y }); }
  for (let i = 1; i <= steps; i++) { const v = rot(r0, sigma * (i / steps) * (Math.PI / 2)); outPts.push({ x: c.x + v.x, y: c.y + v.y }); }
  return { inPts, outPts };
}

/** Dense samples of a polyline (about `step` apart) for the keep-out test. */
function sample(pts, step) {
  const out = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]; const b = pts[i + 1]; const k = Math.max(1, Math.ceil(dist(a, b) / step));
    for (let j = 0; j < k; j++) out.push({ x: a.x + ((b.x - a.x) * j) / k, y: a.y + ((b.y - a.y) * j) / k });
  }
  if (pts.length) out.push(pts[pts.length - 1]);
  return out;
}

/**
 * Region tests: is a point on the waste side of this shape's cut?
 * outside cut: not inside the shape grown by (radius + allowance); inside cut: inside the shape shrunk by it.
 */
export function wasteTester(shapeRings, side, reach, units) {
  const slack = units === 'in' ? 0.0001 : 0.002;
  if (side === 'outside') {
    const grown = geo.offset(shapeRings, Math.max(reach - slack, 0), { units });
    return (p) => !geo.pointInRings(p.x, p.y, grown);
  }
  const shrunk = geo.offset(shapeRings, -Math.max(reach - slack, 0), { units });
  return (p) => shrunk.length > 0 && geo.pointInRings(p.x, p.y, shrunk);
}

/**
 * Plan the lead for one loop: tries the requested size, then half and a quarter of it.
 * @returns {{in:object[]|null, out:object[]|null, p0:object, size:number}|null}
 */
export function planLead({ p0, t, wasteLeft, leadIn, leadOut, size, isWaste, units }) {
  const kinds = [leadIn, leadOut].filter((k) => k !== 'none');
  if (!kinds.length) return null;
  const kind = kinds[0];
  const minSize = units === 'in' ? 0.01 : 0.25;
  for (let s = size; s >= minSize - 1e-12; s /= 2) {
    const g = leadGeometry(p0, t, wasteLeft, kind, s);
    const pts = [...g.inPts, p0, ...g.outPts];
    const dense = sample(pts, s / 6).filter((p) => dist(p, p0) > 1e-9);
    if (dense.every(isWaste)) return { in: leadIn !== 'none' ? g.inPts : null, out: leadOut !== 'none' ? g.outPts : null, p0, size: s };
  }
  return null;
}
