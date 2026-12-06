/**
 * Whole-project state schema: validation, sanitising (deep, drops unknown keys) and defaults.
 *
 * state = {
 *   schemaVersion: 4,
 *   projectName: string,
 *   job: { units, material:{width,height,thickness}, zeroPosition, zZero, safeZ },
 *   shapes: [see state/shape.js: editable subpaths + derived rings],
 *   tools: [{ id, name, type, diameter, flutes, angle, stepdown, stepover, feedXY, feedZ, rpm }],
 *   operations: [{ id, name, type, shapeIds: [...], reliefId? (3D carve: the model it cuts; shapeIds is then empty), toolId, params: {...} }],
 *   reliefs: [see state/relief-record.js: 3D model height maps],
 *   nextId: integer   // ids are "s<N>" (shape), "t<N>" (tool), "o<N>" (operation), "m<N>" (model); kept in state so redo reproduces identical ids
 * }
 * Older files are upgraded by state/migrate.js.
 */
import { UNITS, ValidationError, defaultJob, validateJob, sanitizeJob } from './job.js';
import { validateTool, sanitizeTool } from '../toolpaths/tool.js';
import { coordLimit, validateShapeDef, buildShape, GROUP_RE } from './shape.js';
import { validateReliefs, sanitizeRelief } from './relief-record.js';
import { OP_TYPES, MODEL_OPS, validateOpParams, sanitizeOpParams, toolProblem, shapeProblem } from '../toolpaths/params.js';

export const SCHEMA_VERSION = 4;
export const MAX_NAME = 200;
export const MAX_SHAPES = 100000;
export const MAX_RINGS_PER_SHAPE = 10000;
export const MAX_POINTS_PER_RING = 1000000;

export { coordLimit };

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const MAX_TOOLS = 1000;
export const MAX_OPERATIONS = 10000;

/** Generated ids look like s12 / t3 / o7; they must stay below nextId so new ids cannot collide. */
function autoIdProblem(id, prefix, nextId) {
  const m = new RegExp(`^${prefix}(\\d+)$`).exec(id);
  return m && Number.isInteger(nextId) && Number(m[1]) >= nextId ? 'is not below nextId' : null;
}

export function defaultState(units = 'mm') {
  return sanitizeState({ schemaVersion: SCHEMA_VERSION, projectName: 'Untitled', job: defaultJob(units), shapes: [], tools: [], operations: [], reliefs: [], nextId: 1 });
}

function ownObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function validateRings(rings, path, limit, errors) {
  if (!Array.isArray(rings)) return errors.push({ field: path, message: 'must be an array of rings' });
  if (rings.length > MAX_RINGS_PER_SHAPE) return errors.push({ field: path, message: `has too many rings (max ${MAX_RINGS_PER_SHAPE})` });
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    const rp = `${path}[${r}]`;
    if (!Array.isArray(ring)) { errors.push({ field: rp, message: 'must be an array of points' }); continue; }
    if (ring.length < 3) { errors.push({ field: rp, message: 'needs at least 3 points' }); continue; }
    if (ring.length > MAX_POINTS_PER_RING) { errors.push({ field: rp, message: 'has too many points' }); continue; }
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      if (!ownObject(p) || typeof p.x !== 'number' || typeof p.y !== 'number' || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
        errors.push({ field: `${rp}[${i}]`, message: 'must be {x,y} with finite numbers' });
        break;
      }
      if (Math.abs(p.x) > limit || Math.abs(p.y) > limit) {
        errors.push({ field: `${rp}[${i}]`, message: `coordinate exceeds +/-${Math.floor(limit)}` });
        break;
      }
    }
  }
  return null;
}

/** Validate a shape list for given units. Returns an array of {field,message}. */
export function validateShapes(shapes, units, nextId) {
  const errors = [];
  if (!Array.isArray(shapes)) return [{ field: 'shapes', message: 'must be an array' }];
  if (shapes.length > MAX_SHAPES) return [{ field: 'shapes', message: 'has too many shapes' }];
  const limit = coordLimit(units);
  const seen = new Set();
  shapes.forEach((s, i) => {
    const p = `shapes[${i}]`;
    if (!ownObject(s)) return errors.push({ field: p, message: 'must be an object' });
    if (typeof s.id !== 'string' || !ID_RE.test(s.id)) errors.push({ field: `${p}.id`, message: 'must be 1-64 chars of letters, digits, _ or -' });
    else {
      if (seen.has(s.id)) errors.push({ field: `${p}.id`, message: `duplicate id "${s.id}"` });
      seen.add(s.id);
      const problem = autoIdProblem(s.id, 's', nextId);
      if (problem) errors.push({ field: `${p}.id`, message: problem });
    }
    if (typeof s.name !== 'string' || s.name.length > MAX_NAME) errors.push({ field: `${p}.name`, message: `must be text up to ${MAX_NAME} characters` });
    validateShapeDef(s, p, limit, errors);
    if (s.rings !== undefined) validateRings(s.rings, `${p}.rings`, limit, errors);
    if (s.group) {
      const gm = GROUP_RE.exec(s.group);
      if (gm && Number.isInteger(nextId) && Number(gm[1]) >= nextId) errors.push({ field: `${p}.group`, message: 'is not below nextId' });
    }
    return null;
  });
  return errors;
}

/** Validate the tool list. */
export function validateTools(tools, units, nextId) {
  if (!Array.isArray(tools)) return [{ field: 'tools', message: 'must be an array' }];
  if (tools.length > MAX_TOOLS) return [{ field: 'tools', message: 'has too many tools' }];
  const errors = [];
  const seen = new Set();
  tools.forEach((t, i) => {
    errors.push(...validateTool(t, units).map((e) => ({ field: `tools[${i}].${e.field}`, message: e.message })));
    if (t && typeof t.id === 'string') {
      if (seen.has(t.id)) errors.push({ field: `tools[${i}].id`, message: `duplicate id "${t.id}"` });
      seen.add(t.id);
      const problem = autoIdProblem(t.id, 't', nextId);
      if (problem) errors.push({ field: `tools[${i}].id`, message: problem });
    }
  });
  return errors;
}

/** Validate operations against the job, shapes and tools they refer to. */
export function validateOperations(ops, { job, shapes, tools, nextId, reliefs = [] }) {
  if (!Array.isArray(ops)) return [{ field: 'operations', message: 'must be an array' }];
  if (ops.length > MAX_OPERATIONS) return [{ field: 'operations', message: 'has too many operations' }];
  const errors = [];
  const seen = new Set();
  const shapeById = new Map(Array.isArray(shapes) ? shapes.filter(ownObject).map((s) => [s.id, s]) : []);
  const shapeIds = new Set(shapeById.keys());
  const toolById = new Map(Array.isArray(tools) ? tools.filter(ownObject).map((t) => [t.id, t]) : []);
  const toolIds = new Set(toolById.keys());
  ops.forEach((op, i) => {
    const p = `operations[${i}]`;
    if (!ownObject(op)) return errors.push({ field: p, message: 'must be an object' });
    if (typeof op.id !== 'string' || !ID_RE.test(op.id)) errors.push({ field: `${p}.id`, message: 'must be 1-64 chars of letters, digits, _ or -' });
    else {
      if (seen.has(op.id)) errors.push({ field: `${p}.id`, message: `duplicate id "${op.id}"` });
      seen.add(op.id);
      const problem = autoIdProblem(op.id, 'o', nextId);
      if (problem) errors.push({ field: `${p}.id`, message: problem });
    }
    if (typeof op.name !== 'string' || op.name.trim() === '' || op.name.length > MAX_NAME) errors.push({ field: `${p}.name`, message: `must be non-empty text up to ${MAX_NAME} characters` });
    if (!OP_TYPES.includes(op.type)) errors.push({ field: `${p}.type`, message: `must be one of ${OP_TYPES.join(', ')}` });
    const model = MODEL_OPS.includes(op.type);
    if (model) {
      if (typeof op.reliefId !== 'string' || !(Array.isArray(reliefs) && reliefs.some((r) => r && r.id === op.reliefId))) errors.push({ field: `${p}.reliefId`, message: `unknown 3D model "${op.reliefId}"` });
      const rest = op.params && op.params.restFrom;
      if (rest) { // finishing after a roughing operation: another 3D carve of the same model
        const ro = ops.find((x) => x && x.id === rest);
        if (!ro || ro === op || !MODEL_OPS.includes(ro.type) || ro.reliefId !== op.reliefId) errors.push({ field: `${p}.params.restFrom`, message: 'must be another 3D carve of the same model' });
      }
      if (!Array.isArray(op.shapeIds) || op.shapeIds.length) errors.push({ field: `${p}.shapeIds`, message: 'must be empty for an operation that cuts a 3D model' });
    } else if (op.reliefId !== undefined) errors.push({ field: `${p}.reliefId`, message: 'only 3D model operations have a model' });
    const rf = op.type === 'pocket' && op.params && op.params.restFrom;
    if (rf) { // rest machining after another pocket
      const ro = ops.find((x) => x && x.id === rf);
      if (!ro || ro === op || ro.type !== 'pocket') errors.push({ field: `${p}.params.restFrom`, message: 'must be another pocket operation' });
      else if (ro.params && ro.params.restFrom === op.id) errors.push({ field: `${p}.params.restFrom`, message: 'two pockets cannot each be the rest of the other' });
    }
    const vf = op.type === 'pocket' && op.params && op.params.vcarveFrom;
    if (vf) { // clearing the level area of a V-carve with another bit
      const vo = ops.find((x) => x && x.id === vf);
      if (!vo || vo.type !== 'vcarve') errors.push({ field: `${p}.params.vcarveFrom`, message: 'must be a V-carve operation' });
    }
    if (model) { /* the model was checked above */ } else if (!Array.isArray(op.shapeIds) || op.shapeIds.length === 0) errors.push({ field: `${p}.shapeIds`, message: 'must list at least one shape' });
    else {
      if (new Set(op.shapeIds).size !== op.shapeIds.length) errors.push({ field: `${p}.shapeIds`, message: 'contains duplicates' });
      for (const id of op.shapeIds) {
        if (!shapeIds.has(id)) errors.push({ field: `${p}.shapeIds`, message: `unknown shape "${id}"` });
        else {
          const sh = shapeById.get(id);
          const problem = sh && Array.isArray(sh.rings) && OP_TYPES.includes(op.type) ? shapeProblem(op.type, sh) : null;
          if (problem) errors.push({ field: `${p}.shapeIds`, message: problem });
        }
      }
    }
    if (!toolIds.has(op.toolId)) errors.push({ field: `${p}.toolId`, message: `unknown tool "${op.toolId}"` });
    else if (OP_TYPES.includes(op.type)) {
      const tp = toolProblem(op.type, toolById.get(op.toolId));
      if (tp) errors.push({ field: `${p}.toolId`, message: tp });
    }
    if (OP_TYPES.includes(op.type) && job) {
      errors.push(...validateOpParams(op.type, op.params, job).map((e) => ({ field: `${p}.${e.field}`, message: e.message })));
    }
    return null;
  });
  return errors;
}

export function validateState(state) {
  const errors = [];
  if (!ownObject(state)) return { ok: false, errors: [{ field: 'state', message: 'must be an object' }] };
  if (state.schemaVersion !== SCHEMA_VERSION) errors.push({ field: 'schemaVersion', message: `must be ${SCHEMA_VERSION}` });
  if (typeof state.projectName !== 'string' || state.projectName.length > MAX_NAME) errors.push({ field: 'projectName', message: `must be text up to ${MAX_NAME} characters` });
  const jv = validateJob(state.job);
  errors.push(...jv.errors.map((e) => ({ field: `job.${e.field}`, message: e.message })));
  if (!Number.isInteger(state.nextId) || state.nextId < 1) errors.push({ field: 'nextId', message: 'must be an integer >= 1' });
  const units = state.job && UNITS.includes(state.job.units) ? state.job.units : 'mm';
  errors.push(...validateShapes(state.shapes, units, state.nextId));
  errors.push(...validateTools(state.tools, units, state.nextId));
  errors.push(...validateReliefs(state.reliefs, units, state.nextId));
  if (jv.ok) errors.push(...validateOperations(state.operations, state));
  else if (!Array.isArray(state.operations)) errors.push({ field: 'operations', message: 'must be an array' });
  return { ok: errors.length === 0, errors };
}

export function deepFreeze(o) {
  if (o === null || typeof o !== 'object' || Object.isFrozen(o)) return o;
  Object.freeze(o);
  for (const k of Object.keys(o)) deepFreeze(o[k]);
  return o;
}

/**
 * Validate and return a clean, deeply frozen copy. Unknown keys are dropped,
 * -0 becomes 0. Throws ValidationError describing every problem found.
 */
export function sanitizeState(state) {
  const { ok, errors } = validateState(state);
  if (!ok) throw new ValidationError(errors);
  const clean = {
    schemaVersion: SCHEMA_VERSION,
    projectName: state.projectName,
    job: sanitizeJob(state.job),
    shapes: state.shapes.map((s) => buildShape(s, state.job.units)),
    tools: state.tools.map((t) => sanitizeTool(t, state.job.units)),
    operations: state.operations.map((op) => ({
      id: op.id,
      name: op.name,
      type: op.type,
      shapeIds: op.shapeIds.slice(),
      ...(MODEL_OPS.includes(op.type) ? { reliefId: op.reliefId } : {}),
      toolId: op.toolId,
      params: sanitizeOpParams(op.type, op.params, state.job),
    })),
    reliefs: state.reliefs.map(sanitizeRelief),
    nextId: state.nextId,
  };
  const again = validateOperations(clean.operations, clean);
  if (again.length) throw new ValidationError(again);
  return deepFreeze(clean);
}
