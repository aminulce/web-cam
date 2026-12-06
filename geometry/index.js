/**
 * Public geometry API (user units in, user units out).
 *
 *  - A "ring" is an array of {x,y} (or [x,y]) points, implicitly closed.
 *  - A "shape set" is an array of rings.
 *  - Outputs are normalised: outer rings counter-clockwise (area > 0),
 *    holes clockwise (area < 0), no self-intersections, no collinear points.
 *
 * Options accepted everywhere:
 *   units: 'mm' | 'in'            (default 'mm'; picks the tolerance set)
 *   tolerance: object from makeTolerance()   (overrides units)
 *   tol: partial overrides for makeTolerance(units, tol)
 * Boolean ops also take: fillRule ('evenodd' default | 'nonzero' | 'positive' | 'negative'),
 *   subjectFill / clipFill to set each operand separately.
 */
import { GeometryError } from './errors.js';
import { quantize, dequantize, resolveTolerance } from './tolerance.js';
import { booleanInt, groupInt, ringArea2, FILL_RULES, OPS } from './engine.js';
import { offsetInt, JOIN_TYPES } from './offset.js';

export * from './errors.js';
export * from './tolerance.js';
export * from './path.js';
export { FILL_RULES, OPS, JOIN_TYPES };

function toIntRings(rings, scale, label) {
  if (!Array.isArray(rings)) throw new GeometryError(`${label} must be an array of rings`);
  return rings.map((ring, ri) => {
    if (!Array.isArray(ring)) throw new GeometryError(`${label}[${ri}] must be an array of points`);
    return ring.map((p, pi) => {
      const x = Array.isArray(p) ? p[0] : p && p.x;
      const y = Array.isArray(p) ? p[1] : p && p.y;
      return {
        x: quantize(x, scale, `${label}[${ri}][${pi}].x`),
        y: quantize(y, scale, `${label}[${ri}][${pi}].y`),
      };
    });
  });
}

function toFloatRings(rings, tol) {
  const minArea2 = tol.minArea * 2 * tol.scale * tol.scale;
  return rings
    .filter((r) => minArea2 === 0 || Math.abs(ringArea2(r)) >= minArea2)
    .map((r) => r.map((p) => ({ x: dequantize(p.x, tol.scale), y: dequantize(p.y, tol.scale) })));
}

function fills(opts) {
  const base = opts.fillRule || 'evenodd';
  return { subjectFill: opts.subjectFill || base, clipFill: opts.clipFill || base };
}

/** General boolean operation between two shape sets. */
export function booleanOp(op, subject, clip = [], opts = {}) {
  const tol = resolveTolerance(opts);
  const out = booleanInt(op, toIntRings(subject, tol.scale, 'subject'), toIntRings(clip, tol.scale, 'clip'), fills(opts));
  return toFloatRings(out, tol);
}

export const union = (a, b = [], opts) => booleanOp('union', a, b, opts);
export const intersect = (a, b, opts) => booleanOp('intersect', a, b, opts);
export const subtract = (a, b, opts) => booleanOp('difference', a, b, opts);
export const xor = (a, b, opts) => booleanOp('xor', a, b, opts);

/** Resolve self-intersections and orientation of one shape set. */
export function normalize(rings, opts = {}) {
  return booleanOp('union', rings, [], opts);
}

/**
 * Union of several independent shape sets. Each set is normalised on its own
 * (so nested rings inside one set are holes), then all are merged.
 */
export function unionAll(shapeSets, opts = {}) {
  const tol = resolveTolerance(opts);
  const all = [];
  for (let i = 0; i < shapeSets.length; i++) {
    const ints = toIntRings(shapeSets[i], tol.scale, `shapeSets[${i}]`);
    all.push(...booleanInt('union', ints, [], { subjectFill: opts.fillRule || 'evenodd' }));
  }
  return toFloatRings(booleanInt('union', all, [], { subjectFill: 'positive' }), tol);
}

/**
 * Offset a shape set. delta > 0 grows (outside offset), delta < 0 shrinks (inside offset).
 * Offsets smaller than half a grid unit are a no-op (returns the normalised input).
 * Round joins are inscribed: the result may be smaller than the ideal arc by up to `arcTolerance`.
 *
 * @param {object} [opts] join: 'round'|'miter'|'square'; miterLimit (>=1, default 2); arcTolerance (user units)
 */
export function offset(rings, delta, opts = {}) {
  if (typeof delta !== 'number' || !Number.isFinite(delta)) throw new GeometryError(`offset distance must be a finite number (got ${delta})`);
  const tol = resolveTolerance(opts);
  const d = delta * tol.scale;
  if (Math.abs(d) > 2 ** 22) throw new GeometryError(`offset distance ${delta} is outside the supported range`);
  const arcTol = opts.arcTolerance !== undefined ? opts.arcTolerance : tol.arcTolerance;
  if (typeof arcTol !== 'number' || !(arcTol > 0)) throw new GeometryError('arcTolerance must be a positive number');

  const base = booleanInt('union', toIntRings(rings, tol.scale, 'rings'), [], { subjectFill: opts.fillRule || 'evenodd' });
  const out = Math.abs(d) < 0.5 ? base : offsetInt(base, d, { join: opts.join || 'round', miterLimit: opts.miterLimit ?? 2, arcTolerance: arcTol * tol.scale });
  return toFloatRings(out, tol);
}

export const offsetOutside = (rings, distance, opts) => offset(rings, Math.abs(distance), opts);
export const offsetInside = (rings, distance, opts) => offset(rings, -Math.abs(distance), opts);

/** Group oriented rings into polygons with holes: [{outer, holes:[...]}]. */
export function groupPolygons(rings, opts = {}) {
  const tol = resolveTolerance(opts);
  const ints = toIntRings(rings, tol.scale, 'rings');
  return groupInt(ints).map((g) => ({
    outer: g.outer.map((p) => ({ x: dequantize(p.x, tol.scale), y: dequantize(p.y, tol.scale) })),
    holes: g.holes.map((h) => h.map((p) => ({ x: dequantize(p.x, tol.scale), y: dequantize(p.y, tol.scale) }))),
  }));
}
