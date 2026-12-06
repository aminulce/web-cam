/**
 * Float-level path utilities on {x,y} points: area/orientation, bounds,
 * duplicate removal, closing and joining open paths with an explicit tolerance.
 */
import { GeometryError } from './errors.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export function assertPoint(p, label = 'point') {
  if (!p || !isNum(p.x) || !isNum(p.y)) throw new GeometryError(`${label} must be {x,y} with finite numbers`);
}

/** Signed area; counter-clockwise (y up) is positive. */
export function ringArea(ring) {
  const n = ring.length;
  if (n < 3) return 0;
  const x0 = ring[0].x;
  const y0 = ring[0].y;
  let s = 0;
  for (let i = 1; i < n - 1; i++) {
    s += (ring[i].x - x0) * (ring[i + 1].y - y0) - (ring[i].y - y0) * (ring[i + 1].x - x0);
  }
  return s / 2;
}

export const isClockwise = (ring) => ringArea(ring) < 0;
export const reverseRing = (ring) => ring.slice().reverse();

/** Net area of a set of oriented rings (outer + , holes -). */
export const totalArea = (rings) => rings.reduce((s, r) => s + ringArea(r), 0);

export function pathsBounds(paths) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const path of paths) {
    for (const p of path) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  return minX === Infinity ? null : { minX, minY, maxX, maxY };
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Remove consecutive points closer than `tol` (distance <= tol).
 * When `closed`, a last point equal to the first is also dropped.
 */
export function removeDuplicatePoints(points, tol = 0, closed = true) {
  const out = [];
  for (const p of points) {
    assertPoint(p);
    if (!out.length || dist(out[out.length - 1], p) > tol) out.push({ x: p.x, y: p.y });
  }
  if (closed) while (out.length > 1 && dist(out[0], out[out.length - 1]) <= tol) out.pop();
  return out;
}

/**
 * Close an open path into a ring: drops duplicate/closing points within `tol`.
 * Returns null if fewer than 3 distinct points remain.
 */
export function closePath(points, tol) {
  if (!isNum(tol) || tol < 0) throw new GeometryError('closePath requires a non-negative tolerance');
  const ring = removeDuplicatePoints(points, tol, true);
  return ring.length >= 3 ? ring : null;
}

/** True if the first and last point coincide within `tol`. */
export function isClosedPath(points, tol) {
  return points.length >= 3 && dist(points[0], points[points.length - 1]) <= tol;
}

/**
 * Join open paths end-to-end when endpoints are within `tol`.
 * @returns {{closed: object[][], open: object[][], dropped: number}}
 *   closed: rings (no repeated closing point); open: chains that stayed open;
 *   dropped: inputs with fewer than 2 distinct points.
 */
export function joinPaths(paths, tol) {
  if (!isNum(tol) || tol <= 0) throw new GeometryError('joinPaths requires a positive tolerance');
  const items = [];
  let dropped = 0;
  for (const p of paths) {
    const pts = removeDuplicatePoints(p, 0, false);
    if (pts.length < 2) dropped++;
    else items.push(pts);
  }

  // spatial hash of endpoints
  const cell = (v) => Math.floor(v / tol);
  const grid = new Map();
  const put = (pt, id, atStart) => {
    const k = `${cell(pt.x)},${cell(pt.y)}`;
    let l = grid.get(k);
    if (!l) grid.set(k, (l = []));
    l.push({ id, atStart });
  };
  items.forEach((pts, id) => {
    put(pts[0], id, true);
    put(pts[pts.length - 1], id, false);
  });
  const used = new Array(items.length).fill(false);

  const findNear = (pt) => {
    let best = null;
    let bestD = Infinity;
    const cx = cell(pt.x);
    const cy = cell(pt.y);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const l = grid.get(`${cx + dx},${cy + dy}`);
        if (!l) continue;
        for (const c of l) {
          if (used[c.id]) continue;
          const q = c.atStart ? items[c.id][0] : items[c.id][items[c.id].length - 1];
          const d = dist(pt, q);
          if (d <= tol && (d < bestD || (d === bestD && c.id < best.id))) {
            best = c;
            bestD = d;
          }
        }
      }
    }
    return best;
  };

  const closed = [];
  const open = [];
  for (let s = 0; s < items.length; s++) {
    if (used[s]) continue;
    used[s] = true;
    let chain = items[s].slice();

    if (!isClosedPath(chain, tol)) {
      for (;;) {
        const m = findNear(chain[chain.length - 1]);
        if (!m) break;
        used[m.id] = true;
        const next = m.atStart ? items[m.id] : items[m.id].slice().reverse();
        chain = chain.concat(next.slice(1));
        if (isClosedPath(chain, tol)) break;
      }
      if (!isClosedPath(chain, tol)) {
        for (;;) {
          const m = findNear(chain[0]);
          if (!m) break;
          used[m.id] = true;
          const prev = m.atStart ? items[m.id].slice().reverse() : items[m.id];
          chain = prev.slice(0, -1).concat(chain);
          if (isClosedPath(chain, tol)) break;
        }
      }
    }

    if (isClosedPath(chain, tol)) {
      const ring = removeDuplicatePoints(chain, tol, true);
      if (ring.length >= 3) closed.push(ring);
      else dropped++;
    } else {
      open.push(chain);
    }
  }
  return { closed, open, dropped };
}

/** Remove vertices lying within `tol` of the line through their neighbours (between them). */
export function simplifyCollinear(ring, tol) {
  if (!isNum(tol) || tol < 0) throw new GeometryError('simplifyCollinear requires a non-negative tolerance');
  let pts = ring.map((p) => ({ x: p.x, y: p.y }));
  let changed = true;
  while (changed && pts.length >= 3) {
    changed = false;
    for (let i = 0; i < pts.length && pts.length >= 3; i++) {
      const a = pts[(i + pts.length - 1) % pts.length];
      const b = pts[i];
      const c = pts[(i + 1) % pts.length];
      const dx = c.x - a.x;
      const dy = c.y - a.y;
      const len2 = dx * dx + dy * dy;
      let d;
      let t = 0.5;
      if (len2 === 0) d = dist(a, b);
      else {
        t = ((b.x - a.x) * dx + (b.y - a.y) * dy) / len2;
        d = Math.abs((b.x - a.x) * dy - (b.y - a.y) * dx) / Math.sqrt(len2);
      }
      if (d <= tol && t >= 0 && t <= 1) {
        pts.splice(i, 1);
        changed = true;
        i--;
      }
    }
  }
  return pts.length >= 3 ? pts : [];
}

/** Even-odd point test over a set of rings (for hit testing; not used by the engine). */
export function pointInRings(x, y, rings) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
  }
  return inside;
}
