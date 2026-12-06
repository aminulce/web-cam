/**
 * Pure reducers. Each returns a new state (structurally sharing untouched parts)
 * or the SAME reference when the action changes nothing (so no undo step is recorded).
 * Invalid actions throw ValidationError and leave the previous state untouched.
 */
import { ValidationError, sanitizeJob, convertJobUnits, convertLength, UNITS } from './job.js';
import { sanitizeState, validateShapes, validateOperations, MAX_NAME, deepFreeze, coordLimit } from './schema.js';
import { validateReliefs, sanitizeRelief } from './relief-record.js';
import { validateShapeDef, buildShape, transformShape, convertShape, subpathsFromRings } from './shape.js';
import { isFiniteMatrix, mul, translate as translateM, det } from '../design/matrix.js';
import { sanitizeTool, defaultTool } from '../toolpaths/tool.js';
import { sanitizeOpParams, defaultOpParams, convertOpParams, convertTool, OP_TYPES, OP_LABEL, MODEL_OPS } from '../toolpaths/params.js';

export const ACTIONS = Object.freeze([
  'project/rename',
  'job/update',
  'job/setUnits',
  'shapes/add',
  'shapes/remove',
  'shapes/replace',
  'shapes/rename',
  'shapes/translate',
  'shapes/transform',
  'shapes/transformEach',
  'shapes/copy',
  'shapes/setPath',
  'shapes/setText',
  'shapes/group',
  'shapes/ungroup',
  'shapes/setFlags',
  'shapes/reorder',
  'tools/add',
  'tools/update',
  'tools/remove',
  'ops/add',
  'ops/update',
  'ops/remove',
]);

const fail = (field, message) => {
  throw new ValidationError([{ field, message }]);
};

function checkName(name, field) {
  if (typeof name !== 'string' || name.trim() === '' || name.length > MAX_NAME) fail(field, `must be non-empty text up to ${MAX_NAME} characters`);
  return name;
}

const sameJob = (a, b) =>
  a.units === b.units && a.zeroPosition === b.zeroPosition && a.zZero === b.zZero && a.safeZ === b.safeZ &&
  a.material.width === b.material.width && a.material.height === b.material.height && a.material.thickness === b.material.thickness;

function withShapes(state, shapes, nextId = state.nextId, removedIds = new Set()) {
  const errors = validateShapes(shapes, state.job.units, nextId);
  if (errors.length) throw new ValidationError(errors);
  return deepFreeze({ ...state, shapes, nextId, operations: pruneOperations(state.operations, removedIds) });
}

/** Throw if the given job / tools no longer fit the operations (e.g. thickness below an operation's depth). */
function assertOperationsValid(state, job, tools) {
  const errors = validateOperations(state.operations, { job, shapes: state.shapes, tools, nextId: state.nextId, reliefs: state.reliefs });
  if (errors.length) {
    throw new ValidationError(errors.map((e) => {
      const i = Number((/operations\[(\d+)\]/.exec(e.field) || [])[1]);
      const name = Number.isInteger(i) && state.operations[i] ? state.operations[i].name : '';
      return { field: e.field, message: `${e.message}${name ? ` (operation "${name}")` : ''}` };
    }));
  }
}

const cleanNum = (v) => (v === 0 ? 0 : v); // -0 -> 0, anything else untouched (validated later)

/**
 * Links between operations stay valid: a finish whose roughing is gone finishes on its own, a V-carve's clearing pocket
 * goes with its V-carve and always cuts the same shapes.
 */
function fixLinks(operations) {
  const byId = new Map(operations.map((o) => [o.id, o]));
  let changed = false;
  const out = [];
  for (const o of operations) {
    let n = o;
    if (o.params && o.params.restFrom && !byId.has(o.params.restFrom)) n = { ...o, params: { ...o.params, restFrom: '' } };
    if (o.type === 'pocket' && o.params && o.params.vcarveFrom) {
      const v = byId.get(o.params.vcarveFrom);
      if (!v || v.type !== 'vcarve') { changed = true; continue; }
      if (v.shapeIds.join('\n') !== o.shapeIds.join('\n')) n = { ...n, shapeIds: v.shapeIds.slice() };
    }
    if (n !== o) changed = true;
    out.push(n);
  }
  return changed ? out : operations;
}

/** Operations lose references to removed shapes; an operation left with no shapes is removed. */
function pruneOperations(operations, removedIds) {
  if (!removedIds.size) return operations;
  return fixLinks(pruneShapes(operations, removedIds));
}
function pruneShapes(operations, removedIds) {
  let changed = false;
  const out = [];
  for (const op of operations) {
    const keep = op.shapeIds.filter((id) => !removedIds.has(id));
    if (keep.length === op.shapeIds.length) out.push(op);
    else {
      changed = true;
      if (keep.length) out.push({ ...op, shapeIds: keep });
    }
  }
  return changed ? out : operations;
}

/** Turn user-supplied shape definitions into complete shapes with fresh ids. */
function makeShapes(state, defs) {
  let id = state.nextId;
  const units = state.job.units;
  const limit = coordLimit(units);
  const errors = [];
  const raw = defs.map((d, i) => {
    if (d === null || typeof d !== 'object') { errors.push({ field: `add[${i}]`, message: 'must be an object' }); return null; }
    const def = { ...d };
    if (def.subpaths === undefined && def.rings !== undefined && !Array.isArray(def.rings)) { errors.push({ field: `add[${i}].rings`, message: 'must be an array of rings' }); return null; }
    if (def.subpaths === undefined && Array.isArray(def.rings)) {
      // plain polygons (booleans, offsets, imports)
      const bad = def.rings.some((r) => !Array.isArray(r) || r.some((p) => p === null || typeof p !== 'object'));
      if (bad) { errors.push({ field: `add[${i}].rings`, message: 'must be arrays of {x,y} points' }); return null; }
      if (def.rings.length === 0) { errors.push({ field: `add[${i}].rings`, message: 'must contain at least one ring' }); return null; }
      if (def.rings.some((r) => r.length < 3)) { errors.push({ field: `add[${i}].rings`, message: 'each ring needs at least 3 points' }); return null; }
      def.subpaths = subpathsFromRings(def.rings.map((r) => r.map((p) => ({ x: cleanNum(p.x), y: cleanNum(p.y) }))));
    }
    def.id = `s${id++}`;
    def.name = d.name ?? `Shape ${id - 1}`;
    if (typeof def.name !== 'string' || def.name.trim() === '' || def.name.length > MAX_NAME) errors.push({ field: `add[${i}].name`, message: `must be non-empty text up to ${MAX_NAME} characters` });
    validateShapeDef(def, `add[${i}]`, limit, errors);
    return def;
  });
  if (errors.length) throw new ValidationError(errors);
  return { shapes: raw.map((d) => buildShape(d, units)), nextId: id };
}

const sameMembers = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

function findShapes(state, ids, field = 'ids') {
  if (!Array.isArray(ids)) fail(field, 'must be an array');
  const set = new Set(ids);
  const missing = [...set].filter((id) => !state.shapes.some((s) => s.id === id));
  if (missing.length) fail(field, `unknown shape id(s): ${missing.join(', ')}`);
  return set;
}

function checkMatrix(m, field = 'matrix') {
  if (!isFiniteMatrix(m)) fail(field, 'must be six finite numbers');
  if (!(Math.abs(det(m)) > 1e-12)) fail(field, 'collapses the shapes to a line or point');
}

/** Ids of the given shapes plus every other member of their groups. */
function expandGroups(state, set) {
  const groups = new Set();
  for (const s of state.shapes) if (set.has(s.id) && s.group) groups.add(s.group);
  const out = new Set(set);
  for (const s of state.shapes) if (s.group && groups.has(s.group)) out.add(s.id);
  return out;
}

export function reduce(state, action) {
  if (!action || typeof action.type !== 'string') throw new Error('Action must have a string "type"');
  switch (action.type) {
    case 'batch': {
      if (!Array.isArray(action.actions) || !action.actions.length) fail('actions', 'must be a non-empty array');
      return action.actions.reduce((st, a) => reduce(st, a), state); // one undo step; if any action fails, nothing changes
    }

    case 'project/rename': {
      const name = checkName(action.name, 'projectName');
      return name === state.projectName ? state : deepFreeze({ ...state, projectName: name });
    }

    case 'job/update': {
      const patch = action.patch;
      if (!patch || typeof patch !== 'object') fail('patch', 'must be an object');
      const j = state.job;
      const candidate = {
        units: j.units,
        zeroPosition: patch.zeroPosition ?? j.zeroPosition,
        zZero: patch.zZero ?? j.zZero,
        safeZ: patch.safeZ ?? j.safeZ,
        material: { ...j.material, ...(patch.material || {}) },
      };
      if ('units' in patch) fail('units', 'use job/setUnits to change units');
      const job = sanitizeJob(candidate);
      if (sameJob(job, j)) return state;
      assertOperationsValid(state, job, state.tools);
      return deepFreeze({ ...state, job });
    }

    case 'job/setUnits': {
      if (!UNITS.includes(action.units)) fail('units', `must be one of ${UNITS.join(', ')}`);
      if (action.units === state.job.units) return state;
      const from = state.job.units;
      const job = sanitizeJob(convertJobUnits(state.job, action.units));
      const f = (v) => convertLength(v, from, action.units);
      const shapes = state.shapes.map((s) => convertShape(s, f, action.units));
      const errors = validateShapes(shapes, action.units, state.nextId);
      if (errors.length) throw new ValidationError(errors);
      const tools = state.tools.map((t) => sanitizeTool(convertTool(t, from, action.units), action.units));
      const operations = state.operations.map((op) => ({ ...op, params: sanitizeOpParams(op.type, convertOpParams(op.params, from, action.units), job) }));
      const reliefs = state.reliefs.map((r) => ({ ...r, cell: f(r.cell), x: f(r.x), y: f(r.y), zMin: f(r.zMin), zMax: f(r.zMax) }));
      const rerr = validateReliefs(reliefs, action.units, state.nextId);
      if (rerr.length) throw new ValidationError(rerr);
      const next = { ...state, job, shapes, tools, operations, reliefs: reliefs.map(sanitizeRelief) };
      assertOperationsValid(next, job, tools);
      return deepFreeze(next);
    }

    case 'shapes/add': {
      const defs = Array.isArray(action.shapes) ? action.shapes : [action.shape];
      if (!defs.length || defs.some((d) => !d || typeof d !== 'object')) fail('shapes', 'must contain at least one shape');
      const made = makeShapes(state, defs);
      return withShapes(state, [...state.shapes, ...made.shapes], made.nextId);
    }

    case 'shapes/remove': {
      if (!Array.isArray(action.ids)) fail('ids', 'must be an array');
      const ids = new Set(action.ids);
      const missing = [...ids].filter((id) => !state.shapes.some((s) => s.id === id));
      if (missing.length) fail('ids', `unknown shape id(s): ${missing.join(', ')}`);
      if (ids.size === 0) return state;
      return withShapes(state, state.shapes.filter((s) => !ids.has(s.id)), state.nextId, ids);
    }

    case 'shapes/replace': {
      const remove = action.remove || [];
      const add = action.add || [];
      if (!Array.isArray(remove) || !Array.isArray(add)) fail('replace', 'remove and add must be arrays');
      const ids = new Set(remove);
      const missing = [...ids].filter((id) => !state.shapes.some((s) => s.id === id));
      if (missing.length) fail('remove', `unknown shape id(s): ${missing.join(', ')}`);
      if (ids.size === 0 && add.length === 0) return state;
      const made = makeShapes(state, add);
      return withShapes(state, [...state.shapes.filter((s) => !ids.has(s.id)), ...made.shapes], made.nextId, ids);
    }

    case 'reliefs/add': {
      const r = action.relief;
      if (!r || typeof r !== 'object') fail('relief', 'must be an object');
      const rec = sanitizeRelief({ ...r, id: `m${state.nextId}` });
      const reliefs = [...state.reliefs, rec];
      const errors = validateReliefs(reliefs, state.job.units, state.nextId + 1);
      if (errors.length) throw new ValidationError(errors);
      return deepFreeze({ ...state, reliefs, nextId: state.nextId + 1 });
    }

    case 'reliefs/remove': {
      if (!Array.isArray(action.ids)) fail('ids', 'must be an array');
      const ids = new Set(action.ids);
      const missing = [...ids].filter((id) => !state.reliefs.some((r) => r.id === id));
      if (missing.length) fail('ids', `unknown model id(s): ${missing.join(', ')}`);
      if (ids.size === 0) return state;
      // operations that cut a removed model go with it
      return deepFreeze({ ...state, reliefs: state.reliefs.filter((r) => !ids.has(r.id)), operations: state.operations.filter((o) => !(o.reliefId && ids.has(o.reliefId))) });
    }

    case 'reliefs/update': {
      const idx = state.reliefs.findIndex((r) => r.id === action.id);
      if (idx < 0) fail('id', `unknown model id: ${action.id}`);
      const patch = {};
      for (const k of ['name', 'x', 'y']) if (action[k] !== undefined) patch[k] = action[k];
      const cur = state.reliefs[idx];
      if (action.scale !== undefined) { // uniform scale in the XY plane about `anchor` (default: the model centre)
        const f = action.scale;
        if (typeof f !== 'number' || !Number.isFinite(f) || f <= 0 || f > 1000) fail('scale', 'must be a number greater than 0 (at most 1000)');
        const a = action.anchor || { x: (patch.x ?? cur.x) + (cur.cols * cur.cell) / 2, y: (patch.y ?? cur.y) + (cur.rows * cur.cell) / 2 };
        if (!a || !Number.isFinite(a.x) || !Number.isFinite(a.y)) fail('anchor', 'must be {x, y} numbers');
        patch.cell = cur.cell * f;
        patch.x = a.x + ((patch.x ?? cur.x) - a.x) * f;
        patch.y = a.y + ((patch.y ?? cur.y) - a.y) * f;
      }
      if (action.zScale !== undefined) { // scale the height (depth) of the model, keeping its top where it is
        const f = action.zScale;
        if (typeof f !== 'number' || !Number.isFinite(f) || f <= 0 || f > 1000) fail('zScale', 'must be a number greater than 0 (at most 1000)');
        patch.zMin = cur.zMax - (cur.zMax - cur.zMin) * f;
      }
      if (!Object.keys(patch).length) fail('reliefs', 'nothing to update (name, x, y, scale or zScale)');
      const reliefs = state.reliefs.slice();
      reliefs[idx] = { ...reliefs[idx], ...patch };
      const errors = validateReliefs(reliefs, state.job.units, state.nextId);
      if (errors.length) throw new ValidationError(errors);
      if (Object.keys(patch).every((k) => patch[k] === state.reliefs[idx][k])) return state;
      reliefs[idx] = sanitizeRelief(reliefs[idx]);
      return deepFreeze({ ...state, reliefs });
    }

    case 'shapes/rename': {
      const name = checkName(action.name, 'name');
      const idx = state.shapes.findIndex((s) => s.id === action.id);
      if (idx < 0) fail('id', `unknown shape id: ${action.id}`);
      if (state.shapes[idx].name === name) return state;
      const shapes = state.shapes.slice();
      shapes[idx] = { ...shapes[idx], name };
      return withShapes(state, shapes);
    }

    case 'shapes/translate': {
      const { ids, dx, dy } = action;
      if (!Array.isArray(ids)) fail('ids', 'must be an array');
      if (typeof dx !== 'number' || typeof dy !== 'number' || !Number.isFinite(dx) || !Number.isFinite(dy)) fail('dx/dy', 'must be finite numbers');
      const set = findShapes(state, ids);
      if ((dx === 0 && dy === 0) || set.size === 0) return state;
      const m = translateM(dx, dy);
      return withShapes(state, state.shapes.map((s) => (set.has(s.id) ? transformShape(s, m, state.job.units) : s)));
    }

    case 'shapes/transform': {
      const set = findShapes(state, action.ids);
      checkMatrix(action.matrix);
      if (set.size === 0 || action.matrix.every((v, i) => v === [1, 0, 0, 1, 0, 0][i])) return state;
      return withShapes(state, state.shapes.map((s) => (set.has(s.id) ? transformShape(s, action.matrix, state.job.units) : s)));
    }

    case 'shapes/transformEach': {
      if (!Array.isArray(action.items)) fail('items', 'must be an array');
      const by = new Map();
      action.items.forEach((it, i) => {
        if (!it || typeof it !== 'object') fail(`items[${i}]`, 'must be an object');
        const set = findShapes(state, it.ids, `items[${i}].ids`);
        checkMatrix(it.matrix, `items[${i}].matrix`);
        for (const id of set) {
          if (by.has(id)) fail(`items[${i}].ids`, `shape ${id} appears in more than one item`);
          by.set(id, it.matrix);
        }
      });
      const identity = (m) => m.every((v, i) => v === [1, 0, 0, 1, 0, 0][i]);
      if ([...by.values()].every(identity)) return state;
      return withShapes(state, state.shapes.map((s) => (by.has(s.id) && !identity(by.get(s.id)) ? transformShape(s, by.get(s.id), state.job.units) : s)));
    }

    case 'shapes/copy': {
      if (!Array.isArray(action.items) || action.items.length === 0) fail('items', 'must list at least one copy');
      const units = state.job.units;
      let id = state.nextId;
      const added = [];
      action.items.forEach((it, i) => {
        if (!it || typeof it !== 'object') fail(`items[${i}]`, 'must be an object');
        const set = findShapes(state, it.ids, `items[${i}].ids`);
        if (set.size === 0) fail(`items[${i}].ids`, 'must list at least one shape');
        const m = it.matrix === undefined ? [1, 0, 0, 1, 0, 0] : it.matrix;
        checkMatrix(m, `items[${i}].matrix`);
        const groupMap = new Map();
        for (const s of state.shapes) {
          if (!set.has(s.id)) continue;
          let group = null;
          if (s.group) {
            if (!groupMap.has(s.group)) groupMap.set(s.group, `g${id++}`);
            group = groupMap.get(s.group);
          }
          added.push({ ...transformShape({ ...s, group }, m, units), id: `s${id++}` });
        }
      });
      return withShapes(state, [...state.shapes, ...added], id);
    }

    case 'shapes/setPath': {
      const idx = state.shapes.findIndex((s) => s.id === action.id);
      if (idx < 0) fail('id', `unknown shape id: ${action.id}`);
      const cur = state.shapes[idx];
      const errors = [];
      const def = { ...cur, kind: 'path', subpaths: action.subpaths };
      delete def.text;
      validateShapeDef(def, 'subpaths', coordLimit(state.job.units), errors);
      if (errors.length) throw new ValidationError(errors.map((e) => ({ field: e.field.replace(/^subpaths\.subpaths/, 'subpaths'), message: e.message })));
      const next = buildShape(def, state.job.units);
      const shapes = state.shapes.slice();
      shapes[idx] = next;
      const out = withShapes(state, shapes);
      assertOperationsValid(out, out.job, out.tools);
      return out;
    }

    case 'shapes/setText': {
      const idx = state.shapes.findIndex((s) => s.id === action.id);
      if (idx < 0) fail('id', `unknown shape id: ${action.id}`);
      const cur = state.shapes[idx];
      if (cur.kind !== 'text') fail('id', `shape ${cur.id} is not a text shape`);
      const errors = [];
      const def = { ...cur, subpaths: action.subpaths, text: action.text };
      validateShapeDef(def, 'text', coordLimit(state.job.units), errors);
      if (errors.length) throw new ValidationError(errors);
      const shapes = state.shapes.slice();
      shapes[idx] = buildShape(def, state.job.units);
      const out = withShapes(state, shapes);
      assertOperationsValid(out, out.job, out.tools);
      return out;
    }

    case 'shapes/group': {
      const set = expandGroups(state, findShapes(state, action.ids));
      if (set.size < 2) fail('ids', 'select at least two shapes to group');
      const group = `g${state.nextId}`;
      return withShapes(state, state.shapes.map((s) => (set.has(s.id) ? { ...s, group } : s)), state.nextId + 1);
    }

    case 'shapes/setFlags': { // {ids, hidden?, locked?}: layer control
      const set = expandGroups(state, findShapes(state, action.ids));
      const patch = {};
      for (const f of ['hidden', 'locked']) if (action[f] !== undefined) { if (typeof action[f] !== 'boolean') fail(f, 'must be true or false'); patch[f] = action[f]; }
      if (!Object.keys(patch).length) return state;
      let changed = false;
      const shapes = state.shapes.map((s) => {
        if (!set.has(s.id)) return s;
        const n = { ...s };
        for (const [k, v] of Object.entries(patch)) { if (Boolean(s[k]) !== v) changed = true; if (v) n[k] = true; else delete n[k]; }
        return n;
      });
      return changed ? withShapes(state, shapes) : state;
    }

    case 'shapes/reorder': { // {ids, to: 'front' | 'back' | 'forward' | 'backward'}: drawing / picking order (the last is on top)
      const set = expandGroups(state, findShapes(state, action.ids));
      if (!['front', 'back', 'forward', 'backward'].includes(action.to)) fail('to', 'must be front, back, forward or backward');
      const list = state.shapes.slice(); const moving = list.filter((s) => set.has(s.id)); const rest = list.filter((s) => !set.has(s.id));
      let out;
      if (action.to === 'front') out = [...rest, ...moving];
      else if (action.to === 'back') out = [...moving, ...rest];
      else {
        // one step past the nearest other shape (that is not moving) in that direction
        const idx = list.map((s, i) => (set.has(s.id) ? i : -1)).filter((i) => i >= 0);
        if (action.to === 'forward') {
          const after = list.findIndex((s, i) => i > idx[idx.length - 1] && !set.has(s.id));
          if (after < 0) return state;
          const pos = rest.indexOf(list[after]) + 1; out = [...rest.slice(0, pos), ...moving, ...rest.slice(pos)];
        } else {
          let before = -1; for (let i = idx[0] - 1; i >= 0; i--) if (!set.has(list[i].id)) { before = i; break; }
          if (before < 0) return state;
          const pos = rest.indexOf(list[before]); out = [...rest.slice(0, pos), ...moving, ...rest.slice(pos)];
        }
      }
      return out.every((s, i) => s === list[i]) ? state : withShapes(state, out);
    }

    case 'shapes/ungroup': {
      const set = expandGroups(state, findShapes(state, action.ids));
      if (!state.shapes.some((s) => set.has(s.id) && s.group)) return state;
      return withShapes(state, state.shapes.map((s) => (set.has(s.id) && s.group ? { ...s, group: null } : s)));
    }

    case 'tools/add': {
      const units = state.job.units;
      const id = `t${state.nextId}`;
      const tool = sanitizeTool({ ...defaultTool(units), ...(action.tool || {}), id }, units);
      return deepFreeze({ ...state, tools: [...state.tools, tool], nextId: state.nextId + 1 });
    }

    case 'tools/update': {
      const idx = state.tools.findIndex((t) => t.id === action.id);
      if (idx < 0) fail('id', `unknown tool id: ${action.id}`);
      if (!action.patch || typeof action.patch !== 'object') fail('patch', 'must be an object');
      const tool = sanitizeTool({ ...state.tools[idx], ...action.patch, id: action.id }, state.job.units);
      if (JSON.stringify(tool) === JSON.stringify(state.tools[idx])) return state;
      const tools = state.tools.slice();
      tools[idx] = tool;
      assertOperationsValid(state, state.job, tools);
      return deepFreeze({ ...state, tools });
    }

    case 'tools/remove': {
      const idx = state.tools.findIndex((t) => t.id === action.id);
      if (idx < 0) fail('id', `unknown tool id: ${action.id}`);
      const user = state.operations.find((o) => o.toolId === action.id);
      if (user) fail('id', `tool "${state.tools[idx].name}" is used by operation "${user.name}"; remove or change that operation first`);
      return deepFreeze({ ...state, tools: state.tools.filter((t) => t.id !== action.id) });
    }

    case 'ops/add': {
      const def = action.op;
      if (!def || typeof def !== 'object') fail('op', 'must be an object');
      if (!OP_TYPES.includes(def.type)) fail('type', `must be one of ${OP_TYPES.join(', ')}`);
      const tool = state.tools.find((t) => t.id === def.toolId);
      if (!tool) fail('toolId', `unknown tool "${def.toolId}"`);
      const id = `o${state.nextId}`;
      const count = state.operations.filter((o) => o.type === def.type).length + 1;
      const label = OP_LABEL[def.type];
      const op = {
        id,
        name: checkName(def.name ?? `${label} ${count}`, 'name'),
        type: def.type,
        shapeIds: Array.isArray(def.shapeIds) ? def.shapeIds.slice() : MODEL_OPS.includes(def.type) && def.shapeIds === undefined ? [] : def.shapeIds,
        ...(def.reliefId !== undefined ? { reliefId: def.reliefId } : {}),
        toolId: def.toolId,
        params: sanitizeOpParams(def.type, { ...defaultOpParams(def.type, tool, state.job), ...(def.params || {}) }, state.job),
      };
      if (op.params.vcarveFrom && !state.operations.some((o) => o.id === op.params.vcarveFrom && o.type === 'vcarve')) fail('params.vcarveFrom', 'must be a V-carve operation');
      const at = def.before ? state.operations.findIndex((o) => o.id === def.before) : -1; // e.g. a clearing pass before its V-carve
      if (op.params.vcarveFrom) op.shapeIds = state.operations.find((o) => o.id === op.params.vcarveFrom).shapeIds.slice(); // same shapes as its V-carve
      const operations = at >= 0 ? [...state.operations.slice(0, at), op, ...state.operations.slice(at)] : [...state.operations, op];
      const next = { ...state, operations, nextId: state.nextId + 1 };
      assertOperationsValid(next, state.job, state.tools);
      return deepFreeze(next);
    }

    case 'ops/update': {
      const idx = state.operations.findIndex((o) => o.id === action.id);
      if (idx < 0) fail('id', `unknown operation id: ${action.id}`);
      const patch = action.patch;
      if (!patch || typeof patch !== 'object') fail('patch', 'must be an object');
      const cur = state.operations[idx];
      const op = {
        ...cur,
        name: patch.name !== undefined ? checkName(patch.name, 'name') : cur.name,
        shapeIds: patch.shapeIds !== undefined ? (Array.isArray(patch.shapeIds) ? patch.shapeIds.slice() : patch.shapeIds) : cur.shapeIds,
        toolId: patch.toolId !== undefined ? patch.toolId : cur.toolId,
        params: sanitizeOpParams(cur.type, { ...cur.params, ...(patch.params || {}) }, state.job),
      };
      if (JSON.stringify(op) === JSON.stringify(cur)) return state;
      let operations = state.operations.slice();
      operations[idx] = op;
      operations = fixLinks(operations);
      const next = { ...state, operations };
      assertOperationsValid(next, state.job, state.tools);
      return deepFreeze(next);
    }

    case 'ops/remove': {
      if (!Array.isArray(action.ids)) fail('ids', 'must be an array');
      const ids = new Set(action.ids);
      const missing = [...ids].filter((id) => !state.operations.some((o) => o.id === id));
      if (missing.length) fail('ids', `unknown operation id(s): ${missing.join(', ')}`);
      if (!ids.size) return state;
      // a finish whose roughing is removed finishes on its own again; a V-carve's clearing pass goes with its V-carve
      const operations = fixLinks(state.operations.filter((o) => !ids.has(o.id)));
      return deepFreeze({ ...state, operations });
    }

    default:
      throw new Error(`Unknown action type "${action.type}"`);
  }
}

export { sanitizeState };
