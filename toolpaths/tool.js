/**
 * Tool model. All lengths (diameter, stepdown) are in job units; feeds are units/min.
 *
 * tool = { id, name, type, diameter, flutes, angle, tip, stepdown, stepover, feedXY, feedZ, rpm }
 *   type: 'endmill' | 'ballnose' | 'vbit' | 'drill'
 *   stepover is a fraction of the diameter (0 < s <= 1); angle is the included angle (V-bits; the drill point angle is not used);
 *   tip is the flat tip diameter of a V-bit (0 = pointed); stepdown doubles as the peck depth of a drill.
 */
import { ValidationError } from '../state/job.js';

export const TOOL_TYPES = Object.freeze(['endmill', 'ballnose', 'vbit', 'drill']);
const LIM = {
  mm: { minDiameter: 0.05, diameter: 50, stepdown: 50, feed: 30000 },
  in: { minDiameter: 0.002, diameter: 2, stepdown: 2, feed: 1200 },
};
export const MAX_RPM = 100000;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function toolLimits(units) {
  return LIM[units] || LIM.mm;
}

export function defaultTool(units = 'mm') {
  return units === 'in'
    ? { name: '1/4" end mill', type: 'endmill', diameter: 0.25, flutes: 2, angle: 90, tip: 0, stepdown: 0.1, stepover: 0.4, feedXY: 60, feedZ: 20, rpm: 18000 }
    : { name: '6 mm end mill', type: 'endmill', diameter: 6, flutes: 2, angle: 90, tip: 0, stepdown: 2.5, stepover: 0.4, feedXY: 1500, feedZ: 500, rpm: 18000 };
}

function num(errors, field, v, { min = -Infinity, max = Infinity, minExclusive = false, integer = false } = {}) {
  if (typeof v !== 'number') return errors.push({ field, message: 'must be a number' });
  if (Number.isNaN(v)) return errors.push({ field, message: 'must not be NaN' });
  if (!Number.isFinite(v)) return errors.push({ field, message: 'must be finite' });
  if (integer && !Number.isInteger(v)) return errors.push({ field, message: 'must be a whole number' });
  if (v < 0 || Object.is(v, -0)) return errors.push({ field, message: 'must not be negative' });
  if (minExclusive ? v <= min : v < min) return errors.push({ field, message: minExclusive ? 'must be greater than zero' : `must be at least ${min}` });
  if (v > max) return errors.push({ field, message: `must be at most ${max}` });
  return null;
}

/** @returns {{field:string,message:string}[]} */
export function validateTool(tool, units, { requireId = true } = {}) {
  const errors = [];
  if (tool === null || typeof tool !== 'object' || Array.isArray(tool)) return [{ field: 'tool', message: 'must be an object' }];
  const lim = toolLimits(units);
  if (requireId || tool.id !== undefined) {
    if (typeof tool.id !== 'string' || !ID_RE.test(tool.id)) errors.push({ field: 'id', message: 'must be 1-64 chars of letters, digits, _ or -' });
  }
  if (typeof tool.name !== 'string' || tool.name.trim() === '' || tool.name.length > 200) errors.push({ field: 'name', message: 'must be non-empty text up to 200 characters' });
  if (!TOOL_TYPES.includes(tool.type)) errors.push({ field: 'type', message: `must be one of ${TOOL_TYPES.join(', ')}` });
  num(errors, 'diameter', tool.diameter, { min: lim.minDiameter, max: lim.diameter });
  num(errors, 'flutes', tool.flutes, { min: 1, max: 8, integer: true });
  if (num(errors, 'angle', tool.angle, { min: 0, minExclusive: true }) === null && tool.angle >= 180) errors.push({ field: 'angle', message: 'must be less than 180' });
  if (tool.tip !== undefined) {
    if (num(errors, 'tip', tool.tip, { min: 0 }) === null && tool.tip >= tool.diameter) errors.push({ field: 'tip', message: 'must be smaller than the diameter' });
  }
  num(errors, 'stepdown', tool.stepdown, { min: 0, minExclusive: true, max: lim.stepdown });
  if (num(errors, 'stepover', tool.stepover, { min: 0, minExclusive: true }) === null && tool.stepover > 1) errors.push({ field: 'stepover', message: 'must be at most 1 (a fraction of the diameter)' });
  num(errors, 'feedXY', tool.feedXY, { min: 0, minExclusive: true, max: lim.feed });
  num(errors, 'feedZ', tool.feedZ, { min: 0, minExclusive: true, max: lim.feed });
  num(errors, 'rpm', tool.rpm, { min: 1, max: MAX_RPM, integer: true });
  return errors;
}

/** Throws ValidationError, or returns a clean frozen copy (unknown keys dropped, -0 -> 0). */
export function sanitizeTool(tool, units, opts) {
  const errors = validateTool(tool, units, opts);
  if (errors.length) throw new ValidationError(errors.map((e) => ({ field: `tool.${e.field}`, message: e.message })));
  const t = {
    id: tool.id, name: tool.name, type: tool.type, diameter: tool.diameter + 0, flutes: tool.flutes + 0, angle: tool.angle + 0, tip: (tool.tip || 0) + 0,
    stepdown: tool.stepdown + 0, stepover: tool.stepover + 0, feedXY: tool.feedXY + 0, feedZ: tool.feedZ + 0, rpm: tool.rpm + 0,
  };
  if (t.id === undefined) delete t.id;
  return Object.freeze(t);
}

export const toolRadius = (tool) => tool.diameter / 2;

/** Half the included angle of a V-bit, as tan(): the horizontal reach of the cutting edge per unit of depth. */
export const halfAngleTan = (tool) => Math.tan((tool.angle * Math.PI) / 360);
/** Deepest cut a V-bit can make before its flutes are no wider than the shank diameter. */
export const vbitMaxDepth = (tool) => Math.max(0, (tool.diameter / 2 - (tool.tip || 0) / 2) / halfAngleTan(tool));
