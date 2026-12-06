/**
 * Subpath model and flattening.
 *
 * subpath = { closed: boolean, nodes: [{ x, y, a?: {x,y}, b?: {x,y}, type?: 'cusp'|'smooth'|'symmetric' }] }
 *   a = incoming handle, b = outgoing handle, both in absolute coordinates.
 *   The segment node[i] -> node[i+1] is a cubic Bezier when node[i].b or node[i+1].a exists, else a line.
 *   A closed subpath has an extra segment from its last node back to its first.
 */

export const NODE_TYPES = Object.freeze(['cusp', 'smooth', 'symmetric']);
const MAX_SEGMENTS = 2000;

export const segmentCount = (sp) => (sp.closed ? sp.nodes.length : Math.max(0, sp.nodes.length - 1));
export const isCurve = (n0, n1) => Boolean(n0.b || n1.a);
/** Control points {p0,p1,p2,p3} of segment i (i may be nodes.length-1 for the closing segment of a closed path). */
export function segmentPoints(sp, i) {
  const n0 = sp.nodes[i];
  const n1 = sp.nodes[(i + 1) % sp.nodes.length];
  return { p0: n0, p1: n0.b || n0, p2: n1.a || n1, p3: n1 };
}

/** Points of a cubic from t=0 (exclusive) to t=1 (inclusive), chord error <= tol. */
export function flattenCubic(p0, p1, p2, p3, tol) {
  const m1x = p0.x - 2 * p1.x + p2.x;
  const m1y = p0.y - 2 * p1.y + p2.y;
  const m2x = p1.x - 2 * p2.x + p3.x;
  const m2y = p1.y - 2 * p2.y + p3.y;
  const M = Math.max(Math.hypot(m1x, m1y), Math.hypot(m2x, m2y));
  const n = Math.min(MAX_SEGMENTS, Math.max(1, Math.ceil(Math.sqrt((0.75 * M) / tol))));
  const out = [];
  for (let k = 1; k < n; k++) {
    const t = k / n;
    const u = 1 - t;
    const b0 = u * u * u;
    const b1 = 3 * u * u * t;
    const b2 = 3 * u * t * t;
    const b3 = t * t * t;
    out.push({ x: b0 * p0.x + b1 * p1.x + b2 * p2.x + b3 * p3.x, y: b0 * p0.y + b1 * p1.y + b2 * p2.y + b3 * p3.y });
  }
  out.push({ x: p3.x, y: p3.y });
  return out;
}

/** Point on segment i at parameter t. */
export function pointOnSegment(sp, i, t) {
  const { p0, p1, p2, p3 } = segmentPoints(sp, i);
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
}

/** Flatten one subpath to a point list. For closed paths the closing point is NOT repeated. */
export function flattenSubpath(sp, tol) {
  const nodes = sp.nodes;
  const pts = [{ x: nodes[0].x, y: nodes[0].y }];
  const segs = segmentCount(sp);
  for (let i = 0; i < segs; i++) {
    const n0 = nodes[i];
    const n1 = nodes[(i + 1) % nodes.length];
    const last = sp.closed && i === segs - 1;
    if (isCurve(n0, n1)) {
      const pts2 = flattenCubic(n0, n0.b || n0, n1.a || n1, n1, tol);
      if (last) pts2.pop(); // the end point is the start point again
      pts.push(...pts2);
    } else if (!last) pts.push({ x: n1.x, y: n1.y });
  }
  // drop consecutive duplicates
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || q.x !== p.x || q.y !== p.y) out.push(p);
  }
  if (sp.closed && out.length > 1) {
    const f = out[0];
    const l = out[out.length - 1];
    if (f.x === l.x && f.y === l.y) out.pop();
  }
  return out;
}

/** Bounds of a subpath list using the flattened outline (error <= tol). Returns null if empty. */
export function subpathsBounds(subpaths, tol = 0.005) {
  let b = null;
  for (const sp of subpaths) {
    for (const p of flattenSubpath(sp, tol)) {
      if (!b) b = { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y };
      else {
        if (p.x < b.minX) b.minX = p.x; if (p.x > b.maxX) b.maxX = p.x;
        if (p.y < b.minY) b.minY = p.y; if (p.y > b.maxY) b.maxY = p.y;
      }
    }
  }
  return b;
}

const mapPt = (m, p) => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });

/** New subpaths with the matrix applied to every node and handle. */
export function transformSubpaths(m, subpaths) {
  return subpaths.map((sp) => ({
    closed: sp.closed,
    nodes: sp.nodes.map((n) => {
      const out = { ...mapPt(m, n) };
      if (n.a) out.a = mapPt(m, n.a);
      if (n.b) out.b = mapPt(m, n.b);
      if (n.type) out.type = n.type;
      return out;
    }),
  }));
}

/** Plain deep copy (no shared references). */
export const cloneSubpaths = (subpaths) => subpaths.map((sp) => ({
  closed: sp.closed,
  nodes: sp.nodes.map((n) => {
    const o = { x: n.x, y: n.y };
    if (n.a) o.a = { x: n.a.x, y: n.a.y };
    if (n.b) o.b = { x: n.b.x, y: n.b.y };
    if (n.type) o.type = n.type;
    return o;
  }),
}));

/** Closed polygon / open polyline from points (line nodes only). */
export const subpathFromPoints = (points, closed) => ({ closed, nodes: points.map((p) => ({ x: p.x, y: p.y })) });

/** Every segment is a straight line. */
export const isPolygonal = (sp) => sp.nodes.every((n) => !n.a && !n.b);
