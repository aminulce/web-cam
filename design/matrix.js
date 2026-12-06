/**
 * 2D affine matrices as [a, b, c, d, e, f]:  x' = a*x + c*y + e,  y' = b*x + d*y + f  (SVG convention).
 * mul(A, B) applies B first, then A.
 */
export const IDENTITY = Object.freeze([1, 0, 0, 1, 0, 0]);

export const mul = (A, B) => [
  A[0] * B[0] + A[2] * B[1],
  A[1] * B[0] + A[3] * B[1],
  A[0] * B[2] + A[2] * B[3],
  A[1] * B[2] + A[3] * B[3],
  A[0] * B[4] + A[2] * B[5] + A[4],
  A[1] * B[4] + A[3] * B[5] + A[5],
];

/** Compose several matrices; the LAST one is applied first. */
export const compose = (...ms) => ms.reduce((acc, m) => mul(acc, m), [1, 0, 0, 1, 0, 0]);

export const translate = (dx, dy) => [1, 0, 0, 1, dx, dy];
export const rotate = (rad, cx = 0, cy = 0) => {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
};
export const scale = (sx, sy = sx, cx = 0, cy = 0) => [sx, 0, 0, sy, cx - sx * cx, cy - sy * cy];

/** Reflection across the line through p and q. */
export function mirrorAcross(p, q) {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const l2 = dx * dx + dy * dy;
  if (!(l2 > 0)) throw new RangeError('mirror axis needs two different points');
  const a = (dx * dx - dy * dy) / l2;
  const b = (2 * dx * dy) / l2;
  // x' = p + R(x - p) with R = [[a, b], [b, -a]]
  return [a, b, b, -a, p.x - a * p.x - b * p.y, p.y - b * p.x + a * p.y];
}
/** Flip left-right about the vertical line x = cx. */
export const flipX = (cx = 0) => [-1, 0, 0, 1, 2 * cx, 0];
/** Flip top-bottom about the horizontal line y = cy. */
export const flipY = (cy = 0) => [1, 0, 0, -1, 0, 2 * cy];

export const det = (m) => m[0] * m[3] - m[1] * m[2];
export const isFiniteMatrix = (m) => Array.isArray(m) && m.length === 6 && m.every((v) => typeof v === 'number' && Number.isFinite(v));

export function invert(m) {
  const d = det(m);
  if (!(Math.abs(d) > 1e-300)) throw new RangeError('matrix is not invertible');
  const a = m[3] / d;
  const b = -m[1] / d;
  const c = -m[2] / d;
  const dd = m[0] / d;
  return [a, b, c, dd, -(a * m[4] + c * m[5]), -(b * m[4] + dd * m[5])];
}

export const apply = (m, p) => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });
export const applyXY = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
/** Rotation-free scale factors of a matrix (column lengths). */
export const scaleFactors = (m) => [Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3])];
export const approxEqual = (A, B, eps = 1e-9) => A.every((v, i) => Math.abs(v - B[i]) <= eps);
