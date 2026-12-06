/**
 * Drilling: one hole at the centre of every closed shape (a circle drawn at the hole position, or a small shape), with peck cycles.
 *
 * Pecks are equal ("depth / peck depth" rounded up). After each peck the drill retracts to clear chips:
 *  - 'full': straight up above the surface, then back down (rapid into the hole it already made, then feed the last `retractGap`);
 *  - 'chip': a short lift of `retractGap`, then back down.
 * The drill never travels sideways below the surface; holes are visited in a short-travel order (see sequence.js).
 */
import * as geo from '../geometry/index.js';
import { PathBuilder, roundZ, hop } from './emit.js';
import { orderItems } from './sequence.js';
import { surfaceZ, zLevels, approachZ } from './profile.js';

/** Hole centres of a shape: the middle of the bounding box of each outer outline. */
export function holeCentres(shape, units) {
  const groups = geo.groupPolygons(shape.rings, { units });
  return groups.map((g) => {
    let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
    for (const p of g.outer) { if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x; if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y; }
    return { x: roundZ((minX + maxX) / 2), y: roundZ((minY + maxY) / 2), w: maxX - minX, h: maxY - minY };
  });
}

export function drillToolpath({ shapes, tool, job, params }, ctx = {}) {
  const progress = ctx.progress || (() => {});
  const warnings = [];
  const units = job.units;
  const levels = zLevels(job, params); // peck depths
  const top = roundZ(surfaceZ(job) - params.startDepth);
  const holes = [];
  shapes.forEach((shape, si) => {
    const label = shape.name || `Shape ${si + 1}`;
    for (const h of holeCentres(shape, units)) {
      holes.push({ ...h, label });
      const big = tool.diameter * 1.25 + (units === 'in' ? 0.002 : 0.05);
      if (Math.max(h.w, h.h) > big) warnings.push({ code: 'drill-size', message: `${label}: the shape (${+Math.max(h.w, h.h).toFixed(3)} ${units}) is larger than the drill (${+tool.diameter.toFixed(3)} ${units}); only its centre is drilled. Use a pocket or profile for large holes.` });
    }
  });
  const pb = new PathBuilder();
  const clear = approachZ(job, top, params.clearance); // above the material
  let order = [];
  if (params.optimize === true) order = orderItems(holes.map((h) => ({ pts: [{ x: h.x, y: h.y }] })), { start: { x: 0, y: 0 } }).map((i) => holes[i]);
  else {
    let cx = 0; let cy = 0;
    const left = holes.slice();
    while (left.length) {
      let bi = 0; let bd = Infinity;
      left.forEach((h, i) => { const d = Math.hypot(h.x - cx, h.y - cy); if (d < bd) { bd = d; bi = i; } });
      const h = left.splice(bi, 1)[0]; order.push(h); cx = h.x; cy = h.y;
    }
  }
  order.forEach((h, n) => {
    hop(pb, job, h.x, h.y, clear, params);
    let prevZ = null;
    levels.forEach((z, k) => {
      if (k > 0) {
        if (params.retract === 'full') {
          pb.liftTo(clear); // straight up out of the hole
          pb.rapid(h.x, h.y, roundZ(Math.min(clear, prevZ + params.retractGap))); // back into the hole it made
        } else pb.rapid(h.x, h.y, roundZ(Math.min(clear, prevZ + params.retractGap))); // chip break: short lift
      }
      pb.plunge(z);
      prevZ = z;
    });
    pb.liftTo(clear);
    progress((n + 1) / order.length);
  });
  if (pb.z !== null) pb.liftTo(job.safeZ);
  if (!holes.length) warnings.push({ code: 'empty', message: 'There were no holes to drill.' });
  return { moves: pb.moves, warnings, passes: levels.length };
}
