/**
 * Operation parameters: defaults, validation, sanitising, unit conversion. One table describes every operation type.
 * Depths are positive numbers measured down from the material surface.
 *
 * Types:  profile | pocket | drill | engrave | vcarve | carve3d (follows a 3D model's surface; uses op.reliefId, not shapes)
 * Older project files lack the newer keys (tabs, lead-in/out, raster ...): they are filled with defaults on load.
 */
import { ValidationError, convertLength } from '../state/job.js';
import { toolLimits, MAX_RPM } from './tool.js';

export const OP_TYPES = Object.freeze(['profile', 'pocket', 'drill', 'engrave', 'vcarve', 'carve3d']);
/** Operation types that cut a 3D model (op.reliefId) instead of shapes. */
export const MODEL_OPS = Object.freeze(['carve3d']);
export const OP_LABEL = Object.freeze({ profile: 'Profile', pocket: 'Pocket', drill: 'Drill', engrave: 'Engrave', vcarve: 'V-carve', carve3d: '3D carve' });
export const SIDES = Object.freeze(['outside', 'inside', 'on']);
export const DIRECTIONS = Object.freeze(['climb', 'conventional']);
export const ENTRIES = Object.freeze(['plunge', 'ramp']);
export const ORDERS = Object.freeze(['contour', 'level']);
export const CLEAR_ORDERS = Object.freeze(['outside-in', 'inside-out']);
export const STRATEGIES = Object.freeze(['offset', 'raster']);
export const LEADS = Object.freeze(['none', 'arc', 'line']);
export const RETRACTS = Object.freeze(['full', 'chip']);
export const TRAVELS = Object.freeze(['clearance', 'safe']);
export const BACKGROUNDS = Object.freeze(['keep', 'cut']);
/** 3D carve passes: rough + finish with one tool, roughing only (leaves `allowance`), finishing only (after an optional roughing operation `restFrom`). */
export const CARVE_PASSES = Object.freeze(['both', 'rough', 'finish']);

/** How far below the material bottom a through cut may go (into the spoilboard). */
export const overcutLimit = (units) => (units === 'in' ? 0.04 : 1);
const MAX = { mm: { allowance: 20, clearance: 100, tab: 200, lead: 100, gap: 100, tol: 5 }, in: { allowance: 0.8, clearance: 4, tab: 8, lead: 4, gap: 4, tol: 0.2 } };

const LENGTH_KEYS = ['depth', 'startDepth', 'stepdown', 'allowance', 'clearance', 'tabWidth', 'tabHeight', 'leadRadius', 'retractGap', 'flatDepth', 'tolerance', 'pitch', 'feedXY', 'feedZ'];
const KEYS = {
  profile: ['depth', 'startDepth', 'stepdown', 'allowance', 'side', 'direction', 'entry', 'rampAngle', 'order', 'clearance', 'tabs', 'tabCount', 'tabWidth', 'tabHeight', 'leadIn', 'leadOut', 'leadRadius', 'optimize', 'travel', 'feedXY', 'feedZ', 'rpm'],
  pocket: ['depth', 'startDepth', 'stepdown', 'stepover', 'allowance', 'direction', 'entry', 'rampAngle', 'clearOrder', 'clearance', 'strategy', 'rasterAngle', 'vcarveFrom', 'restFrom', 'optimize', 'travel', 'feedXY', 'feedZ', 'rpm'],
  drill: ['depth', 'startDepth', 'stepdown', 'clearance', 'retract', 'retractGap', 'optimize', 'travel', 'feedXY', 'feedZ', 'rpm'],
  engrave: ['depth', 'startDepth', 'stepdown', 'entry', 'rampAngle', 'clearance', 'optimize', 'travel', 'feedXY', 'feedZ', 'rpm'],
  vcarve: ['depth', 'startDepth', 'flatDepth', 'tolerance', 'clearFlat', 'clearance', 'optimize', 'travel', 'feedXY', 'feedZ', 'rpm'],
  carve3d: ['pass', 'depth', 'startDepth', 'stepdown', 'allowance', 'restFrom', 'pitch', 'rasterAngle', 'zigzag', 'background', 'tolerance', 'clearance', 'optimize', 'travel', 'feedXY', 'feedZ', 'rpm'],
};

/** Defaults for keys added after schema 4 shipped (used to complete older records). */
function addedDefaults(type, u) {
  const mm = u !== 'in';
  const order = { optimize: false, travel: 'safe', feedXY: 0, feedZ: 0, rpm: 0 }; // older projects keep their original order and full retracts; feeds: the tool's
  if (type === 'profile') return { ...order, tabs: false, tabCount: 4, tabWidth: mm ? 6 : 0.24, tabHeight: mm ? 2 : 0.08, leadIn: 'none', leadOut: 'none', leadRadius: mm ? 3 : 0.12 };
  if (type === 'pocket') return { ...order, strategy: 'offset', rasterAngle: 0, vcarveFrom: '', restFrom: '' };
  if (type === 'carve3d') return { ...order, pass: 'both', allowance: 0, restFrom: '' };
  if (type === 'vcarve') return { ...order, startDepth: 0 };
  return { ...order };
}

/** The params with any missing newer keys filled in. */
export function completeParams(type, params, job) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return params;
  const add = addedDefaults(type, job.units);
  let out = params;
  for (const k of Object.keys(add)) if (params[k] === undefined) { if (out === params) out = { ...params }; out[k] = add[k]; }
  return out;
}

export function defaultOpParams(type, tool, job) {
  const u = job.units;
  const t = job.material.thickness;
  const mm = u !== 'in';
  const fresh = { optimize: true, travel: 'clearance', feedXY: 0, feedZ: 0, rpm: 0 }; // new operations: shortest-travel order, hop just above the material; the tool's feeds
  const base = {
    startDepth: 0,
    stepdown: tool.stepdown,
    allowance: 0,
    direction: 'climb',
    entry: 'ramp',
    rampAngle: 5,
    clearance: mm ? 2 : 0.08,
  };
  if (type === 'profile') return { depth: t, ...base, side: 'outside', order: 'contour', ...addedDefaults('profile', u), ...fresh };
  if (type === 'pocket') return { depth: Math.min(t, mm ? 5 : 0.2), ...base, stepover: tool.stepover, clearOrder: 'outside-in', ...addedDefaults('pocket', u), ...fresh };
  if (type === 'drill') {
    const depth = t;
    return { depth, startDepth: 0, stepdown: Math.min(depth, Math.max(tool.stepdown, tool.diameter * 2)), clearance: base.clearance, retract: 'full', retractGap: mm ? 1 : 0.04, ...fresh };
  }
  if (type === 'engrave') {
    const depth = Math.min(t, mm ? 1 : 0.04);
    return { depth, startDepth: 0, stepdown: depth, entry: 'plunge', rampAngle: 5, clearance: base.clearance, ...fresh };
  }
  if (type === 'vcarve') return { depth: Math.min(t, mm ? 3 : 0.12), startDepth: 0, flatDepth: 0, tolerance: mm ? 0.05 : 0.002, clearFlat: true, clearance: base.clearance, ...fresh };
  if (type === 'carve3d') {
    // stepover between the raster passes: fine for a V-bit (the ridges are as deep as the stepover allows), a share of the diameter otherwise
    const pitch = tool.type === 'vbit' ? (mm ? 0.2 : 0.008) : tool.diameter * (tool.type === 'ballnose' ? 0.1 : 0.2);
    return { pass: 'both', depth: Math.min(t, mm ? 5 : 0.2), startDepth: 0, stepdown: tool.stepdown, allowance: 0, restFrom: '', pitch: +pitch.toFixed(mm ? 3 : 4), rasterAngle: 0, zigzag: true, background: 'keep', tolerance: mm ? 0.02 : 0.001, clearance: base.clearance, ...fresh };
  }
  throw new ValidationError([{ field: 'type', message: `must be one of ${OP_TYPES.join(', ')}` }]);
}

function num(errors, field, v, { min = 0, minExclusive = false, max = Infinity, integer = false } = {}) {
  if (typeof v !== 'number') return errors.push({ field, message: 'must be a number' }), false;
  if (Number.isNaN(v)) return errors.push({ field, message: 'must not be NaN' }), false;
  if (!Number.isFinite(v)) return errors.push({ field, message: 'must be finite' }), false;
  if (integer && !Number.isInteger(v)) return errors.push({ field, message: 'must be a whole number' }), false;
  if (v < 0 || Object.is(v, -0)) return errors.push({ field, message: 'must not be negative' }), false;
  if (minExclusive ? v <= min : v < min) return errors.push({ field, message: minExclusive ? 'must be greater than zero' : `must be at least ${min}` }), false;
  if (v > max) return errors.push({ field, message: `must be at most ${max}` }), false;
  return true;
}
const oneOf = (errors, field, v, list) => { if (!list.includes(v)) errors.push({ field, message: `must be one of ${list.join(', ')}` }); };

/** @returns {{field:string,message:string}[]} field names are prefixed with "params." */
export function validateOpParams(type, rawParams, job) {
  const errors = [];
  if (!OP_TYPES.includes(type)) return [{ field: 'type', message: `must be one of ${OP_TYPES.join(', ')}` }];
  if (rawParams === null || typeof rawParams !== 'object' || Array.isArray(rawParams)) return [{ field: 'params', message: 'must be an object' }];
  const params = completeParams(type, rawParams, job);
  const u = job.units;
  const maxDepth = job.material.thickness + overcutLimit(u);
  const okDepth = num(errors, 'params.depth', params.depth, { minExclusive: true, max: maxDepth });
  if (type !== 'vcarve') {
    const okStart = num(errors, 'params.startDepth', params.startDepth, { min: 0, max: maxDepth });
    if (okDepth && okStart && params.startDepth >= params.depth) errors.push({ field: 'params.startDepth', message: 'must be less than the depth' });
    num(errors, 'params.stepdown', params.stepdown, { minExclusive: true, max: maxDepth });
  }
  num(errors, 'params.clearance', params.clearance, { min: 0, max: MAX[u].clearance });
  if (typeof params.optimize !== 'boolean') errors.push({ field: 'params.optimize', message: 'must be true or false' });
  oneOf(errors, 'params.travel', params.travel, TRAVELS);
  // the operation's own feeds and spindle speed; 0 = the tool's
  num(errors, 'params.feedXY', params.feedXY, { min: 0, max: toolLimits(u).feed });
  num(errors, 'params.feedZ', params.feedZ, { min: 0, max: toolLimits(u).feed });
  num(errors, 'params.rpm', params.rpm, { min: 0, max: MAX_RPM, integer: true });
  if (type === 'profile' || type === 'pocket') {
    num(errors, 'params.allowance', params.allowance, { min: 0, max: MAX[u].allowance });
    oneOf(errors, 'params.direction', params.direction, DIRECTIONS);
  }
  if (type === 'profile' || type === 'pocket' || type === 'engrave') {
    num(errors, 'params.rampAngle', params.rampAngle, { minExclusive: true, max: 45 });
    oneOf(errors, 'params.entry', params.entry, ENTRIES);
  }
  if (type === 'profile') {
    oneOf(errors, 'params.side', params.side, SIDES);
    oneOf(errors, 'params.order', params.order, ORDERS);
    if (typeof params.tabs !== 'boolean') errors.push({ field: 'params.tabs', message: 'must be true or false' });
    num(errors, 'params.tabCount', params.tabCount, { min: 1, max: 100, integer: true });
    num(errors, 'params.tabWidth', params.tabWidth, { minExclusive: true, max: MAX[u].tab });
    const okTab = num(errors, 'params.tabHeight', params.tabHeight, { minExclusive: true, max: maxDepth });
    if (okTab && okDepth && params.tabs && typeof params.startDepth === 'number' && params.tabHeight >= params.depth - params.startDepth) errors.push({ field: 'params.tabHeight', message: 'must be less than the cutting depth (depth minus start depth)' });
    oneOf(errors, 'params.leadIn', params.leadIn, LEADS);
    oneOf(errors, 'params.leadOut', params.leadOut, LEADS);
    num(errors, 'params.leadRadius', params.leadRadius, { minExclusive: true, max: MAX[u].lead });
  }
  if (type === 'pocket') {
    num(errors, 'params.stepover', params.stepover, { minExclusive: true, max: 1 });
    oneOf(errors, 'params.clearOrder', params.clearOrder, CLEAR_ORDERS);
    oneOf(errors, 'params.strategy', params.strategy, STRATEGIES);
    if (num(errors, 'params.rasterAngle', params.rasterAngle, { min: 0, max: 179.999 }) === false) { /* reported */ }
    if (typeof params.vcarveFrom !== 'string' || params.vcarveFrom.length > 64) errors.push({ field: 'params.vcarveFrom', message: 'must be an operation id or empty' });
    if (typeof params.restFrom !== 'string' || params.restFrom.length > 64) errors.push({ field: 'params.restFrom', message: 'must be an operation id or empty' });
    else if (params.restFrom && params.vcarveFrom) errors.push({ field: 'params.restFrom', message: 'a V-carve clearing cannot also be a rest pocket' });
  }
  if (type === 'drill') {
    oneOf(errors, 'params.retract', params.retract, RETRACTS);
    num(errors, 'params.retractGap', params.retractGap, { minExclusive: true, max: MAX[u].gap });
  }
  if (type === 'carve3d') {
    num(errors, 'params.pitch', params.pitch, { minExclusive: true, max: MAX[u].lead });
    num(errors, 'params.rasterAngle', params.rasterAngle, { min: 0, max: 179.999 });
    if (typeof params.zigzag !== 'boolean') errors.push({ field: 'params.zigzag', message: 'must be true or false' });
    oneOf(errors, 'params.background', params.background, BACKGROUNDS);
    oneOf(errors, 'params.pass', params.pass, CARVE_PASSES);
    num(errors, 'params.allowance', params.allowance, { min: 0, max: MAX[u].allowance });
    if (typeof params.restFrom !== 'string' || params.restFrom.length > 64) errors.push({ field: 'params.restFrom', message: 'must be an operation id or empty' });
    num(errors, 'params.tolerance', params.tolerance, { minExclusive: true, max: MAX[u].tol });
  }
  if (type === 'vcarve') {
    const okFlat = num(errors, 'params.flatDepth', params.flatDepth, { min: 0, max: maxDepth });
    if (okFlat && okDepth && params.flatDepth > params.depth) errors.push({ field: 'params.flatDepth', message: 'must not be deeper than the maximum depth' });
    // start depth (an inlay plug): the whole carve is lowered by it; depths are measured from there
    if (num(errors, 'params.startDepth', params.startDepth, { min: 0, max: maxDepth }) && okDepth && params.startDepth + params.depth > maxDepth + 1e-9) errors.push({ field: 'params.startDepth', message: `plus the maximum depth must be at most ${+maxDepth.toFixed(4)} (material thickness and a little overcut)` });
    num(errors, 'params.tolerance', params.tolerance, { minExclusive: true, max: MAX[u].tol });
    if (typeof params.clearFlat !== 'boolean') errors.push({ field: 'params.clearFlat', message: 'must be true or false' });
  }
  return errors;
}

/** Throws ValidationError; returns a clean frozen copy with only the keys that belong to `type`. */
export function sanitizeOpParams(type, params, job) {
  const errors = validateOpParams(type, params, job);
  if (errors.length) throw new ValidationError(errors);
  const full = completeParams(type, params, job);
  const out = {};
  for (const k of KEYS[type]) out[k] = typeof full[k] === 'number' ? full[k] + 0 : full[k];
  return Object.freeze(out);
}

/** Convert the length-valued params between units. */
export function convertOpParams(params, from, to) {
  const out = { ...params };
  for (const k of LENGTH_KEYS) if (typeof out[k] === 'number') out[k] = convertLength(out[k], from, to);
  return out;
}

/** Convert a tool's lengths and feeds between units. */
export function convertTool(tool, from, to) {
  const f = (v) => convertLength(v, from, to);
  const out = { ...tool, diameter: f(tool.diameter), stepdown: f(tool.stepdown), feedXY: f(tool.feedXY), feedZ: f(tool.feedZ) };
  if (typeof tool.tip === 'number') out.tip = f(tool.tip);
  return out;
}

/**
 * The operation this one is linked to, or null:
 *   carve3d  finishing after a roughing operation (params.restFrom)
 *   pocket   clearing the level area of a V-carve with another bit (params.vcarveFrom)
 *   pocket   rest machining: only what a bigger tool's pocket (params.restFrom) could not reach
 *   vcarve   the pocket that clears its level area (the V-bit then only cuts the walls and the corners that bit cannot reach)
 */
export function linkedOp(operations, op) {
  const ops = operations || [];
  const p = op.params || {};
  if (op.type === 'carve3d' && p.restFrom) return ops.find((o) => o.id === p.restFrom) || null;
  if (op.type === 'pocket' && p.vcarveFrom) return ops.find((o) => o.id === p.vcarveFrom && o.type === 'vcarve') || null;
  if (op.type === 'pocket' && p.restFrom) return ops.find((o) => o.id === p.restFrom && o.type === 'pocket') || null;
  if (op.type === 'vcarve') return ops.find((o) => o.type === 'pocket' && o.params && o.params.vcarveFrom === op.id) || null;
  return null;
}

/** The tool as this operation runs it: its own cutting / plunge feed and spindle speed where set (above zero). */
export function opTool(op, tool) {
  const p = (op && op.params) || {};
  if (!tool || !(p.feedXY > 0 || p.feedZ > 0 || p.rpm > 0)) return tool;
  return { ...tool, feedXY: p.feedXY > 0 ? p.feedXY : tool.feedXY, feedZ: p.feedZ > 0 ? p.feedZ : tool.feedZ, rpm: p.rpm > 0 ? p.rpm : tool.rpm };
}

/** Which tool types an operation can use; a message when the tool does not fit, else null. */
export const TOOLS_FOR = Object.freeze({
  profile: ['endmill', 'ballnose', 'vbit'],
  pocket: ['endmill', 'ballnose'],
  drill: ['drill', 'endmill'],
  engrave: ['vbit', 'ballnose', 'endmill'],
  vcarve: ['vbit'],
  carve3d: ['vbit', 'ballnose', 'endmill'],
});
const TOOL_NAME = { endmill: 'end mill', ballnose: 'ball nose', vbit: 'V-bit', drill: 'drill' };
export function toolProblem(opType, tool) {
  const ok = TOOLS_FOR[opType];
  if (!ok || !tool || ok.includes(tool.type)) return null;
  return `${OP_LABEL[opType]} needs ${ok.map((t) => TOOL_NAME[t]).join(' or ')}; "${tool.name}" is a ${TOOL_NAME[tool.type] || tool.type}`;
}

/** A message when the shape cannot be used by this operation type, else null. */
export function shapeProblem(opType, shape) {
  const rings = Array.isArray(shape.rings) ? shape.rings.length : 0;
  const strokes = Array.isArray(shape.strokes) ? shape.strokes.length : 0;
  if (opType === 'engrave') return rings || strokes ? null : `shape "${shape.name}" has no lines to engrave`;
  return rings ? null : `shape "${shape.name}" has no closed outline (close the path first)`;
}
