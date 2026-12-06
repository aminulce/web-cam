/** Hit-testing against shapes (fill, outline, open paths), nodes, handles, selection boxes and marquees. */
import { pointInRings } from '../geometry/index.js';
import { segmentCount, segmentPoints, isCurve } from './flatten.js';
import { nearestOnSubpath } from './path-edit.js';

const boundsCache = new WeakMap();

/** Bounds of a shape's flattened outline and open paths (cached per shape object). Null for empty shapes. */
export function shapeBounds(shape) {
  if (boundsCache.has(shape)) return boundsCache.get(shape);
  let b = null;
  for (const list of [shape.rings, shape.strokes || []]) {
    for (const ring of list) {
      for (const p of ring) {
        if (!b) b = { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y };
        else {
          if (p.x < b.minX) b.minX = p.x; if (p.x > b.maxX) b.maxX = p.x;
          if (p.y < b.minY) b.minY = p.y; if (p.y > b.maxY) b.maxY = p.y;
        }
      }
    }
  }
  boundsCache.set(shape, b);
  return b;
}

export function unionBounds(list) {
  let b = null;
  for (const o of list) {
    if (!o) continue;
    if (!b) b = { ...o };
    else { b.minX = Math.min(b.minX, o.minX); b.maxX = Math.max(b.maxX, o.maxX); b.minY = Math.min(b.minY, o.minY); b.maxY = Math.max(b.maxY, o.maxY); }
  }
  return b;
}

export const centerOf = (b) => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });

function distToSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** Distance from p to the shape's outline or open paths (Infinity for empty shapes). */
export function distanceToOutline(shape, p) {
  let best = Infinity;
  for (const ring of shape.rings) for (let i = 0; i < ring.length; i++) best = Math.min(best, distToSegment(p, ring[i], ring[(i + 1) % ring.length]));
  for (const line of shape.strokes || []) for (let i = 0; i + 1 < line.length; i++) best = Math.min(best, distToSegment(p, line[i], line[i + 1]));
  return best;
}

export const insideShape = (shape, p) => shape.rings.length > 0 && pointInRings(p.x, p.y, shape.rings);

/**
 * Topmost shape under p (the last in the list wins): inside its fill, or within `tol` world units of its outline.
 * Returns the shape or null. `skip` is an optional Set of ids to ignore.
 */
export function hitShape(shapes, p, tol, skip = null) {
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i];
    if (skip && skip.has(s.id)) continue;
    const b = shapeBounds(s);
    if (!b || p.x < b.minX - tol || p.x > b.maxX + tol || p.y < b.minY - tol || p.y > b.maxY + tol) continue;
    if (insideShape(s, p) || distanceToOutline(s, p) <= tol) return s;
  }
  return null;
}

/** Every shape under p, topmost first (for picking a shape hidden below another). */
export function hitShapesAll(shapes, p, tol) {
  const out = [];
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i]; const b = shapeBounds(s);
    if (!b || p.x < b.minX - tol || p.x > b.maxX + tol || p.y < b.minY - tol || p.y > b.maxY + tol) continue;
    if (insideShape(s, p) || distanceToOutline(s, p) <= tol) out.push(s);
  }
  return out;
}

function rectContainsPoint(r, p) { return p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY; }
function segHitsRect(a, b, r) {
  if (rectContainsPoint(r, a) || rectContainsPoint(r, b)) return true;
  // Liang-Barsky
  let t0 = 0; let t1 = 1;
  const dx = b.x - a.x; const dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - r.minX], [dx, r.maxX - a.x], [-dy, a.y - r.minY], [dy, r.maxY - a.y]]) {
    if (p === 0) { if (q < 0) return false; } else {
      const t = q / p;
      if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
    }
  }
  return true;
}

/**
 * Shapes selected by a marquee rectangle. mode 'window': shape bounds entirely inside; 'crossing': touches it
 * (an outline crosses it, it lies inside, or the rectangle is inside the shape's fill).
 */
export function marqueeSelect(shapes, rect, mode) {
  const r = { minX: Math.min(rect.minX, rect.maxX), maxX: Math.max(rect.minX, rect.maxX), minY: Math.min(rect.minY, rect.maxY), maxY: Math.max(rect.minY, rect.maxY) };
  const out = [];
  for (const s of shapes) {
    const b = shapeBounds(s);
    if (!b) continue;
    if (mode === 'window') {
      if (b.minX >= r.minX && b.maxX <= r.maxX && b.minY >= r.minY && b.maxY <= r.maxY) out.push(s.id);
      continue;
    }
    if (b.maxX < r.minX || b.minX > r.maxX || b.maxY < r.minY || b.minY > r.maxY) continue;
    let hit = false;
    for (const ring of s.rings) { for (let i = 0; i < ring.length && !hit; i++) hit = segHitsRect(ring[i], ring[(i + 1) % ring.length], r); if (hit) break; }
    if (!hit) for (const line of s.strokes || []) { for (let i = 0; i + 1 < line.length && !hit; i++) hit = segHitsRect(line[i], line[i + 1], r); if (hit) break; }
    if (!hit && s.rings.length) hit = pointInRings(r.minX, r.minY, s.rings) || pointInRings(r.maxX, r.maxY, s.rings);
    if (hit) out.push(s.id);
  }
  return out;
}

/** Nearest node within tol: {sp, i} or null. Later (top) subpaths win ties. */
export function hitNode(subpaths, p, tol) {
  let best = null;
  subpaths.forEach((sp, s) => sp.nodes.forEach((n, i) => {
    const d = Math.hypot(n.x - p.x, n.y - p.y);
    if (d <= tol && (!best || d <= best.d)) best = { sp: s, i, d };
  }));
  return best && { sp: best.sp, i: best.i };
}

/** Handles are only offered for the given node refs. Returns {sp, i, which} or null. */
export function hitHandle(subpaths, refs, p, tol) {
  let best = null;
  for (const r of refs) {
    const n = subpaths[r.sp] && subpaths[r.sp].nodes[r.i];
    if (!n) continue;
    for (const which of ['a', 'b']) {
      if (!n[which]) continue;
      const d = Math.hypot(n[which].x - p.x, n[which].y - p.y);
      if (d <= tol && (!best || d < best.d)) best = { sp: r.sp, i: r.i, which, d };
    }
  }
  return best && { sp: best.sp, i: best.i, which: best.which };
}

/** Nearest segment within tol: {sp, seg, t, dist} or null. */
export function hitSegment(subpaths, p, tol) {
  let best = null;
  subpaths.forEach((sp, s) => {
    const h = nearestOnSubpath(sp, p);
    if (h && h.dist <= tol && (!best || h.dist < best.dist)) best = { sp: s, seg: h.seg, t: h.t, dist: h.dist };
  });
  return best;
}

/** Selection box handles around bounds b; sizes in world units (handle size = px * worldPerPixel). */
export function boxHandles(b, wpp, rotateOffsetPx = 26) {
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  return [
    { id: 'nw', kind: 'scale', x: b.minX, y: b.maxY, ax: b.maxX, ay: b.minY },
    { id: 'n', kind: 'scale', x: cx, y: b.maxY, ax: cx, ay: b.minY },
    { id: 'ne', kind: 'scale', x: b.maxX, y: b.maxY, ax: b.minX, ay: b.minY },
    { id: 'e', kind: 'scale', x: b.maxX, y: cy, ax: b.minX, ay: cy },
    { id: 'se', kind: 'scale', x: b.maxX, y: b.minY, ax: b.minX, ay: b.maxY },
    { id: 's', kind: 'scale', x: cx, y: b.minY, ax: cx, ay: b.maxY },
    { id: 'sw', kind: 'scale', x: b.minX, y: b.minY, ax: b.maxX, ay: b.maxY },
    { id: 'w', kind: 'scale', x: b.minX, y: cy, ax: b.maxX, ay: cy },
    { id: 'rotate', kind: 'rotate', x: cx, y: b.maxY + rotateOffsetPx * wpp, ax: cx, ay: cy },
  ];
}

/** Handle under p (tolerance in world units), or null. */
export function hitBoxHandle(b, p, wpp, tolPx = 8) {
  let best = null;
  for (const h of boxHandles(b, wpp)) {
    const d = Math.hypot(h.x - p.x, h.y - p.y);
    if (d <= tolPx * wpp && (!best || d < best.d)) best = { ...h, d };
  }
  return best;
}

export { segmentCount, segmentPoints, isCurve };
