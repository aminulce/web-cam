/** Constructors for the shapes the drawing tools create. All return arrays of subpaths. */
import { mul, rotate as rotM, translate } from './matrix.js';
import { transformSubpaths } from './flatten.js';

/** Bezier control-point factor for a quarter circle. */
export const KAPPA = 0.5522847498307936;

export const lineSubpaths = (p0, p1) => [{ closed: false, nodes: [{ x: p0.x, y: p0.y }, { x: p1.x, y: p1.y }] }];

export const polylineSubpaths = (points, closed = false) => [{ closed, nodes: points.map((p) => ({ x: p.x, y: p.y })) }];

export function rectSubpaths(x0, y0, x1, y1) {
  const minX = Math.min(x0, x1);
  const maxX = Math.max(x0, x1);
  const minY = Math.min(y0, y1);
  const maxY = Math.max(y0, y1);
  return [{ closed: true, nodes: [{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }] }];
}

/** Ellipse (or circle) as four smooth Bezier nodes; optional rotation in radians about its centre. */
export function ellipseSubpaths(cx, cy, rx, ry, rotation = 0) {
  const kx = KAPPA * rx;
  const ky = KAPPA * ry;
  const nodes = [
    { x: cx + rx, y: cy, a: { x: cx + rx, y: cy - ky }, b: { x: cx + rx, y: cy + ky }, type: 'symmetric' },
    { x: cx, y: cy + ry, a: { x: cx + kx, y: cy + ry }, b: { x: cx - kx, y: cy + ry }, type: 'symmetric' },
    { x: cx - rx, y: cy, a: { x: cx - rx, y: cy + ky }, b: { x: cx - rx, y: cy - ky }, type: 'symmetric' },
    { x: cx, y: cy - ry, a: { x: cx - kx, y: cy - ry }, b: { x: cx + kx, y: cy - ry }, type: 'symmetric' },
  ];
  const sp = [{ closed: true, nodes }];
  return rotation ? transformSubpaths(mul(translate(0, 0), rotM(rotation, cx, cy)), sp) : sp;
}
export const circleSubpaths = (cx, cy, r) => ellipseSubpaths(cx, cy, r, r);

/** Regular polygon (or star when innerRatio is given) with the first vertex at `startAngle`. */
export function polygonSubpaths(cx, cy, r, sides, startAngle = 0, innerRatio = null) {
  if (!Number.isInteger(sides) || sides < 3) throw new RangeError('a polygon needs at least 3 sides');
  const pts = [];
  const n = innerRatio ? sides * 2 : sides;
  for (let i = 0; i < n; i++) {
    const rad = innerRatio && i % 2 ? r * innerRatio : r;
    const a = startAngle + (i * 2 * Math.PI) / n;
    pts.push({ x: cx + rad * Math.cos(a), y: cy + rad * Math.sin(a) });
  }
  return [{ closed: true, nodes: pts }];
}

/** Circle through three points -> {cx, cy, r} or null when they are (nearly) collinear. */
export function circleThrough(p0, p1, p2) {
  const d = 2 * (p0.x * (p1.y - p2.y) + p1.x * (p2.y - p0.y) + p2.x * (p0.y - p1.y));
  const scale = Math.max(1, Math.abs(p0.x) + Math.abs(p0.y) + Math.abs(p1.x) + Math.abs(p1.y) + Math.abs(p2.x) + Math.abs(p2.y));
  if (Math.abs(d) < 1e-12 * scale * scale) return null;
  const s0 = p0.x * p0.x + p0.y * p0.y;
  const s1 = p1.x * p1.x + p1.y * p1.y;
  const s2 = p2.x * p2.x + p2.y * p2.y;
  const cx = (s0 * (p1.y - p2.y) + s1 * (p2.y - p0.y) + s2 * (p0.y - p1.y)) / d;
  const cy = (s0 * (p2.x - p1.x) + s1 * (p0.x - p2.x) + s2 * (p1.x - p0.x)) / d;
  return { cx, cy, r: Math.hypot(p0.x - cx, p0.y - cy) };
}

/**
 * Arc from p0 to p2 passing through p1, as an open subpath of cubic segments (each <= 90 degrees).
 * Collinear points give a straight line.
 */
export function arcSubpaths(p0, p1, p2) {
  const c = circleThrough(p0, p1, p2);
  if (!c) return lineSubpaths(p0, p2);
  const a0 = Math.atan2(p0.y - c.cy, p0.x - c.cx);
  const a2 = Math.atan2(p2.y - c.cy, p2.x - c.cx);
  const ccw = (p1.x - p0.x) * (p2.y - p1.y) - (p1.y - p0.y) * (p2.x - p1.x) > 0;
  const TAU = 2 * Math.PI;
  let sweep = ccw ? (((a2 - a0) % TAU) + TAU) % TAU : -((((a0 - a2) % TAU) + TAU) % TAU);
  if (sweep === 0) sweep = ccw ? TAU : -TAU;
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const step = sweep / n;
  const k = (4 / 3) * Math.tan(step / 4) * c.r;
  const nodes = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + i * step;
    const node = i === 0 ? { x: p0.x, y: p0.y } : i === n ? { x: p2.x, y: p2.y } : { x: c.cx + c.r * Math.cos(a), y: c.cy + c.r * Math.sin(a) };
    const tx = -Math.sin(a);
    const ty = Math.cos(a); // direction of increasing angle
    if (i > 0) node.a = { x: node.x - k * tx, y: node.y - k * ty };
    if (i < n) node.b = { x: node.x + k * tx, y: node.y + k * ty };
    if (i > 0 && i < n) node.type = 'smooth';
    nodes.push(node);
  }
  return [{ closed: false, nodes }];
}
