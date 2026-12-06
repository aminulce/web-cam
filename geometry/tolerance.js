import { GeometryError } from './errors.js';

/**
 * Explicit tolerances for the geometry core.
 *
 * All boolean/offset work happens on an integer grid (user units * scale).
 * Integer coordinates make every orientation / intersection predicate exact
 * in IEEE doubles as long as |coordinate| <= MAX_COORD (2^24): cross products
 * of coordinate differences stay below 2^53.
 */
export const MAX_COORD = 2 ** 24;
/** Inputs are limited to half the range so offsets have headroom. */
export const INPUT_LIMIT = 2 ** 23;

const DEFAULTS = {
  mm: {
    units: 'mm',
    scale: 1000, // grid = 1 micron
    joinTolerance: 0.01, // endpoints closer than this are joined / considered equal
    arcTolerance: 0.005, // max chord deviation of round offset joins
    collinearTolerance: 0.001, // float-level simplify distance
    minArea: 0, // result rings with |area| below this (units^2) are dropped
  },
  in: {
    units: 'in',
    scale: 25400, // grid = 1 micron
    joinTolerance: 0.0005,
    arcTolerance: 0.0002,
    collinearTolerance: 0.00005,
    minArea: 0,
  },
};

const KEYS = ['scale', 'joinTolerance', 'arcTolerance', 'collinearTolerance', 'minArea'];

/** Build a validated, frozen tolerance set for the given units. */
export function makeTolerance(units = 'mm', overrides = {}) {
  const base = DEFAULTS[units];
  if (!base) throw new GeometryError(`Unknown units "${units}" (expected "mm" or "in")`);
  const t = { ...base };
  for (const [k, v] of Object.entries(overrides || {})) {
    if (!KEYS.includes(k)) throw new GeometryError(`Unknown tolerance key "${k}"`);
    t[k] = v;
  }
  for (const k of KEYS) {
    const v = t[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new GeometryError(`Tolerance "${k}" must be a finite number`);
    if (k === 'minArea' ? v < 0 : v <= 0) throw new GeometryError(`Tolerance "${k}" out of range: ${v}`);
  }
  if (t.scale < 1) throw new GeometryError('Tolerance "scale" must be >= 1');
  return Object.freeze(t);
}

/** Resolve the tolerance for an options object: opts.tolerance (full set) or opts.units + opts.tol overrides. */
export function resolveTolerance(opts = {}) {
  if (opts.tolerance) return opts.tolerance;
  return makeTolerance(opts.units || 'mm', opts.tol);
}

/** User units -> integer grid. Throws on NaN/Infinity/out of range. */
export function quantize(v, scale, what = 'coordinate') {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new GeometryError(`${what} must be a finite number (got ${v})`);
  const r = Math.round(v * scale);
  if (Math.abs(r) > INPUT_LIMIT) throw new GeometryError(`${what} ${v} is outside the supported range`);
  return r === 0 ? 0 : r; // normalise -0
}

export const dequantize = (v, scale) => (v === 0 ? 0 : v / scale);

/** Equality with explicit absolute tolerance. */
export const nearlyEqual = (a, b, tol) => Math.abs(a - b) <= tol;
