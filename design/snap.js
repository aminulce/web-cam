/** Snapping: grid, nodes, segment midpoints and shape centres, plus angle constraints. */
import { shapeBounds, centerOf } from './hit.js';

/**
 * Snap p. Object snaps (node > midpoint > centre) win when within `tol` world units; otherwise the
 * grid (if enabled). `skip` is a Set of shape ids to ignore (e.g. the shapes being dragged).
 * @returns {{x:number,y:number,kind:'node'|'mid'|'center'|'grid'|null}}
 */
export function snapPoint(p, { shapes = [], grid = null, nodes = true, mids = true, centers = false, tol, skip = null }) {
  let best = null;
  const consider = (x, y, kind, rank) => {
    const d = Math.hypot(x - p.x, y - p.y);
    if (d > tol) return;
    if (!best || rank < best.rank || (rank === best.rank && d < best.d)) best = { x, y, kind, d, rank };
  };
  for (const s of shapes) {
    if (skip && skip.has(s.id)) continue;
    const b = shapeBounds(s);
    if (!b || p.x < b.minX - tol || p.x > b.maxX + tol || p.y < b.minY - tol || p.y > b.maxY + tol) {
      if (!(centers && b)) continue;
    }
    for (const sp of s.subpaths) {
      const n = sp.nodes.length;
      if (nodes) for (const nd of sp.nodes) consider(nd.x, nd.y, 'node', 0);
      if (mids) {
        const segs = sp.closed ? n : n - 1;
        for (let i = 0; i < segs; i++) {
          const a = sp.nodes[i];
          const c = sp.nodes[(i + 1) % n];
          if (!a.b && !c.a) consider((a.x + c.x) / 2, (a.y + c.y) / 2, 'mid', 1);
        }
      }
    }
    if (centers && b) { const c = centerOf(b); consider(c.x, c.y, 'center', 2); }
  }
  if (best) return { x: best.x, y: best.y, kind: best.kind };
  if (grid && grid.size > 0) return { x: Math.round(p.x / grid.size) * grid.size + 0, y: Math.round(p.y / grid.size) * grid.size + 0, kind: 'grid' };
  return { x: p.x, y: p.y, kind: null };
}

/** Constrain the direction origin->p to multiples of `stepDeg` (default 45), keeping the distance. */
export function constrainAngle(origin, p, stepDeg = 45) {
  const dx = p.x - origin.x;
  const dy = p.y - origin.y;
  const d = Math.hypot(dx, dy);
  if (d === 0) return { x: p.x, y: p.y };
  const step = (stepDeg * Math.PI) / 180;
  const a = Math.round(Math.atan2(dy, dx) / step) * step;
  return { x: origin.x + d * Math.cos(a), y: origin.y + d * Math.sin(a) };
}

/** Snap an angle (radians) to a multiple of stepDeg. */
export const snapAngle = (rad, stepDeg = 15) => { const s = (stepDeg * Math.PI) / 180; return Math.round(rad / s) * s; };
