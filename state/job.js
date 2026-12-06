/**
 * Job setup model: material size, units, zero position, Z zero and safe Z.
 * Every numeric field is validated: finite, not NaN, not negative, and within sane limits.
 */

export const UNITS = Object.freeze(['mm', 'in']);
export const ZERO_POSITIONS = Object.freeze(['bottom-left', 'bottom-right', 'top-left', 'top-right', 'center']);
/** 'material-top': Z=0 on the material surface; 'machine-bed': Z=0 on the table/spoilboard. */
export const Z_ZEROS = Object.freeze(['material-top', 'machine-bed']);

/** Upper limits per unit (guards against typos like 1e9 and keeps geometry inside engine range). */
export const LIMITS = Object.freeze({
  mm: Object.freeze({ width: 10000, height: 10000, thickness: 1000, safeZ: 2000 }),
  in: Object.freeze({ width: 400, height: 400, thickness: 40, safeZ: 80 }),
});

export const MM_PER_INCH = 25.4;

export class ValidationError extends Error {
  /** @param {{field:string,message:string}[]} errors */
  constructor(errors, message) {
    super(message || errors.map((e) => `${e.field}: ${e.message}`).join('; '));
    this.name = 'ValidationError';
    this.errors = errors;
  }
}

export function defaultJob(units = 'mm') {
  if (units === 'in') {
    return { units: 'in', material: { width: 24, height: 24, thickness: 0.75 }, zeroPosition: 'bottom-left', zZero: 'material-top', safeZ: 0.5 };
  }
  return { units: 'mm', material: { width: 600, height: 400, thickness: 19 }, zeroPosition: 'bottom-left', zZero: 'material-top', safeZ: 10 };
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function checkLength(errors, field, v, max, { allowZero = false } = {}) {
  if (typeof v !== 'number') return errors.push({ field, message: 'must be a number' });
  if (Number.isNaN(v)) return errors.push({ field, message: 'must not be NaN' });
  if (!Number.isFinite(v)) return errors.push({ field, message: 'must be finite' });
  if (v < 0 || Object.is(v, -0)) return errors.push({ field, message: 'must not be negative' });
  if (v === 0 && !allowZero) return errors.push({ field, message: 'must be greater than zero' });
  if (v > max) return errors.push({ field, message: `must be at most ${max}` });
  return null;
}

/**
 * Validate a job object. Returns {ok, errors:[{field,message}]}; never throws on bad input.
 */
export function validateJob(job) {
  const errors = [];
  if (!job || typeof job !== 'object' || Array.isArray(job)) {
    return { ok: false, errors: [{ field: 'job', message: 'must be an object' }] };
  }
  if (!UNITS.includes(job.units)) errors.push({ field: 'units', message: `must be one of ${UNITS.join(', ')}` });
  if (!ZERO_POSITIONS.includes(job.zeroPosition)) errors.push({ field: 'zeroPosition', message: `must be one of ${ZERO_POSITIONS.join(', ')}` });
  if (!Z_ZEROS.includes(job.zZero)) errors.push({ field: 'zZero', message: `must be one of ${Z_ZEROS.join(', ')}` });

  const lim = LIMITS[job.units] || LIMITS.mm;
  const m = job.material;
  if (!m || typeof m !== 'object' || Array.isArray(m)) {
    errors.push({ field: 'material', message: 'must be an object' });
  } else {
    checkLength(errors, 'material.width', m.width, lim.width);
    checkLength(errors, 'material.height', m.height, lim.height);
    checkLength(errors, 'material.thickness', m.thickness, lim.thickness);
  }
  const safeErr = errors.length;
  checkLength(errors, 'safeZ', job.safeZ, lim.safeZ);

  // Cross-field: rapids must clear the top of the material.
  if (errors.length === safeErr && m && isNum(m.thickness) && m.thickness > 0) {
    if (job.zZero === 'machine-bed' && job.safeZ <= m.thickness) {
      errors.push({ field: 'safeZ', message: 'must be greater than the material thickness when Z zero is the machine bed' });
    }
  }
  return { ok: errors.length === 0, errors };
}

/** Throws ValidationError unless the job is valid; returns a clean frozen copy (unknown keys dropped, -0 -> 0). */
export function sanitizeJob(job) {
  const { ok, errors } = validateJob(job);
  if (!ok) throw new ValidationError(errors);
  return Object.freeze({
    units: job.units,
    material: Object.freeze({ width: job.material.width + 0, height: job.material.height + 0, thickness: job.material.thickness + 0 }),
    zeroPosition: job.zeroPosition,
    zZero: job.zZero,
    safeZ: job.safeZ + 0,
  });
}

/**
 * Parse a text field from a form. Rejects empty, NaN, Infinity, negatives, exponents and junk.
 * @returns {{ok:true,value:number}|{ok:false,error:string}}
 */
export function parseNumberInput(text) {
  if (typeof text !== 'string') return { ok: false, error: 'must be text' };
  const s = text.trim();
  if (s === '') return { ok: false, error: 'is required' };
  if (/^-/.test(s)) return /^-\s*0*\.?0*$/.test(s) ? { ok: false, error: 'must be greater than zero' } : { ok: false, error: 'must not be negative' };
  if (!/^\+?(\d+\.?\d*|\.\d+)$/.test(s)) return { ok: false, error: 'is not a valid number' };
  const v = Number(s);
  if (!Number.isFinite(v)) return { ok: false, error: 'is too large' };
  return { ok: true, value: v };
}

const roundTo = (v, dp) => {
  const k = 10 ** dp;
  return Math.round(v * k) / k + 0;
};

/**
 * Convert a length between units. Results are rounded (inches to 1e-10, mm to 1e-6) so that
 * mm -> in -> mm returns the original for any mm value with up to 6 decimals, and
 * in -> mm -> in does for any inch value with up to 5 decimals.
 */
export function convertLength(v, from, to) {
  if (from === to) return v;
  return from === 'mm' ? roundTo(v / MM_PER_INCH, 10) : roundTo(v * MM_PER_INCH, 6);
}

/** Convert all lengths in a job to other units. */
export function convertJobUnits(job, to) {
  if (!UNITS.includes(to)) throw new ValidationError([{ field: 'units', message: `must be one of ${UNITS.join(', ')}` }]);
  const f = (v) => convertLength(v, job.units, to);
  return {
    units: to,
    material: { width: f(job.material.width), height: f(job.material.height), thickness: f(job.material.thickness) },
    zeroPosition: job.zeroPosition,
    zZero: job.zZero,
    safeZ: f(job.safeZ),
  };
}

/** Material rectangle in work coordinates (relative to the XY zero). */
export function materialBounds(job) {
  const { width: w, height: h } = job.material;
  switch (job.zeroPosition) {
    case 'bottom-left': return { minX: 0, minY: 0, maxX: w, maxY: h };
    case 'bottom-right': return { minX: -w, minY: 0, maxX: 0, maxY: h };
    case 'top-left': return { minX: 0, minY: -h, maxX: w, maxY: 0 };
    case 'top-right': return { minX: -w, minY: -h, maxX: 0, maxY: 0 };
    case 'center': return { minX: -w / 2, minY: -h / 2, maxX: w / 2, maxY: h / 2 };
    default: throw new ValidationError([{ field: 'zeroPosition', message: 'invalid' }]);
  }
}

/** Material Z extent in work coordinates. */
export function materialZRange(job) {
  const t = job.material.thickness;
  return job.zZero === 'material-top' ? { minZ: -t, maxZ: 0 } : { minZ: 0, maxZ: t };
}
