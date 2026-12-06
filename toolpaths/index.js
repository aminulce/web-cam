/**
 * Toolpath API. computeOperation() is pure: (state, operation, ctx) -> moves + stats + warnings + errors.
 * ctx.progress(0..1) is called periodically (used by the worker to report progress).
 */
import { GeometryError } from '../geometry/errors.js';
import { profileToolpath, zLevels, surfaceZ } from './profile.js';
import { pocketToolpath, pocketRegions } from './pocket.js';
import { drillToolpath } from './drill.js';
import { engraveToolpath } from './engrave.js';
import { vcarveToolpath } from './vcarve.js';
import { carve3dToolpath } from './carve3d.js';
import { validateToolpath } from './validate.js';
import { toolpathStats } from './emit.js';
import { toolProblem, completeParams, MODEL_OPS, linkedOp, opTool } from './params.js';
import { depthModel } from './vcarve.js';
import * as geo from '../geometry/index.js';

export * from './tool.js';
export * from './params.js';
export { toolpathStats, PathBuilder } from './emit.js';
export { profileToolpath, pocketToolpath, pocketRegions, drillToolpath, engraveToolpath, vcarveToolpath, carve3dToolpath, validateToolpath, zLevels, surfaceZ };

const GENERATORS = { profile: profileToolpath, pocket: pocketToolpath, drill: drillToolpath, engrave: engraveToolpath, vcarve: vcarveToolpath, carve3d: carve3dToolpath };

/**
 * @returns {{ok:boolean, moves:object[], warnings:{code:string,message:string}[], errors:{code:string,message:string}[], passes:number, stats:object|null}}
 * ok is false (and moves empty) when the operation cannot be generated or the result fails validation.
 */
/**
 * Rest machining: the parts of the pocket that the earlier, bigger tool could not reach (inside corners, narrow slots).
 * The bigger tool's centre stays (R + its allowance) inside the outline, so it clears the "opening" of the region;
 * what is left is the region minus that. This tool pockets the left-over bits, each widened by twice its own diameter so
 * it can get into them from the cleared area (the widened part is air).
 */
export function restCut(state, op, shapes, tool, params, rest) {
  if (!rest) return { fail: ['no-link', 'The pocket this rest machining follows (or its tool) no longer exists.'] };
  const units = state.job.units;
  const R = rest.tool.diameter / 2 + (rest.params.allowance || 0); const r = tool.diameter / 2;
  if (!(tool.diameter < rest.tool.diameter)) return { fail: ['rest-tool', `Rest machining needs a smaller tool than "${rest.op.name}" uses (${rest.tool.name}, ⌀${rest.tool.diameter} ${units}); this one is ⌀${tool.diameter} ${units}.`] };
  const tiny = units === 'in' ? 0.0004 : 0.01;
  const out = [];
  for (const sh of shapes) {
    const region = sh.rings.filter((x) => x.length >= 3);
    if (!region.length) continue;
    let reached = [];
    try { const centre = geo.offset(region, -R, { units }); reached = centre.length ? geo.offset(centre, rest.tool.diameter / 2, { units }) : []; } catch { reached = []; }
    let left = reached.length ? geo.subtract(region, reached, { units }) : region;
    // drop slivers thinner than a hundredth of a millimetre (round-off along curved walls)
    if (left.length) { const shrunk = geo.offset(left, -tiny, { units }); left = shrunk.length ? geo.offset(shrunk, tiny, { units }) : []; }
    if (!left.length) continue;
    const zone = geo.intersect(region, geo.offset(left, 2 * r + 2 * tiny, { units }), { units });
    if (zone.length) out.push({ ...sh, rings: zone });
  }
  return { shapes: out };
}

export function computeOperation(state, op, ctx = {}) {
  const tool = state.tools.find((t) => t.id === op.toolId);
  if (!tool) return fail('missing-tool', `Tool ${op.toolId} no longer exists.`);
  const gen = GENERATORS[op.type];
  if (!gen) return fail('bad-type', `Unknown operation type "${op.type}".`);
  const bad = toolProblem(op.type, tool);
  if (bad) return fail('tool-type', bad);
  const model = MODEL_OPS.includes(op.type);
  const relief = model ? (state.reliefs || []).find((m) => m.id === op.reliefId) : null;
  if (model && !relief) return fail('no-model', 'The 3D model of this operation no longer exists.');
  const shapes = model ? [] : op.shapeIds.map((id) => state.shapes.find((s) => s.id === id)).filter(Boolean);
  if (!model && !shapes.length) return fail('no-shapes', 'The operation has no shapes.');
  let params = completeParams(op.type, op.params, state.job);
  try {
    // the linked operation: the roughing before a finish, the V-carve whose level area a pocket clears, or a V-carve's clearing pocket
    let rest = null;
    const lo = linkedOp(state.operations, op);
    const lt = lo && state.tools.find((t) => t.id === lo.toolId);
    if (lo && lt && !toolProblem(lo.type, lt)) rest = { tool: lt, params: completeParams(lo.type, lo.params, state.job), op: lo };
    let cut = shapes;
    if (op.type === 'pocket' && params.vcarveFrom) {
      // clearing a V-carve's level area: the area where the V-bit would go below the level depth, at that depth
      if (!rest) return fail('no-link', 'The V-carve this clearing belongs to (or its V-bit) no longer exists.');
      const m = depthModel(rest.tool, rest.params);
      const eps = state.job.units === 'in' ? 1e-5 : 2e-4;
      const vshapes = rest.op.shapeIds.map((id) => state.shapes.find((s) => s.id === id)).filter(Boolean);
      cut = [];
      for (const sh of vshapes) {
        let rings = [];
        try { rings = geo.offset(sh.rings.filter((r) => r.length >= 3), -(m.radiusAtDepth(m.flat) + eps), { units: state.job.units }); } catch { rings = []; }
        if (rings.length) cut.push({ ...sh, rings });
      }
      params = { ...params, depth: m.start + m.flat, startDepth: 0, allowance: 0, stepdown: Math.min(params.stepdown, m.start + m.flat) };
      if (!cut.length) return { ok: true, moves: [], warnings: [{ code: 'nothing', message: `"${rest.op.name}" has no level area: nothing is wide enough to reach the level depth (${+(m.start + m.flat).toFixed(4)} ${state.job.units}), so this clearing has nothing to cut.` }], errors: [], passes: 0, stats: toolpathStats([], tool), tabs: [] };
    }
    if (op.type === 'pocket' && params.restFrom) {
      const rc = restCut(state, op, cut, tool, params, rest);
      if (rc.fail) return fail(rc.fail[0], rc.fail[1]);
      if (!rc.shapes.length) return { ok: true, moves: [], warnings: [{ code: 'nothing', message: `Nothing left over: "${rest.op.name}" (${rest.tool.name}) reaches every corner of these shapes, so this rest pocket has nothing to cut.` }], errors: [], passes: 0, stats: toolpathStats([], tool), tabs: [] };
      cut = rc.shapes;
    }
    const r = gen({ shapes: cut, relief, tool, job: state.job, params, rest }, ctx);
    const warnings = r.warnings.slice();
    const v = validateToolpath(r.moves, state.job);
    for (const w of v.warnings) if (!warnings.some((x) => x.code === w.code)) warnings.push(w);
    if (v.errors.length) return { ok: false, moves: [], warnings, errors: v.errors, passes: 0, stats: null };
    return { ok: true, moves: r.moves, warnings, errors: [], passes: r.passes, stats: toolpathStats(r.moves, opTool(op, tool)), tabs: r.tabs || [] };
  } catch (err) {
    if (err instanceof GeometryError) return fail('geometry', err.message);
    throw err;
  }
}

function fail(code, message) {
  const e = { code, message };
  return { ok: false, moves: [], warnings: [e], errors: [e], passes: 0, stats: null };
}
