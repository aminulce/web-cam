import { suite, test, assert } from './harness.js';
import * as tp from '../toolpaths/index.js';
import { createField, cutPath, heightAt } from '../sim/removal.js';
import { createStore } from '../state/store.js';
import { defaultState } from '../state/schema.js';
import { defaultTool } from '../toolpaths/tool.js';
import { ValidationError } from '../state/job.js';
import { serializeProject, parseProject } from '../io/project-file.js';

const JOB = defaultState('mm').job;
const rect = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const VB = { ...defaultTool('mm'), id: 'tv', name: '90° V-bit', type: 'vbit', diameter: 12, angle: 90, tip: 0, stepdown: 2 };
const EM = { ...defaultTool('mm'), id: 'te', name: '3 mm end mill', type: 'endmill', diameter: 3, stepdown: 1 };
const SIM = { vbit: 'vbit', endmill: 'endmill' };
const SHAPE = { id: 's1', name: 'Box', rings: [rect(0, 0, 30, 16)] };

function project(clearing, vover = {}) {
  const vc = { id: 'o2', name: 'V-carve 1', type: 'vcarve', shapeIds: ['s1'], toolId: 'tv', params: { ...tp.defaultOpParams('vcarve', VB, JOB), depth: 3, flatDepth: 1.5, ...vover } };
  const pk = { id: 'o1', name: 'Clearing', type: 'pocket', shapeIds: ['s1'], toolId: 'te', params: { ...tp.defaultOpParams('pocket', EM, JOB), vcarveFrom: 'o2' } };
  return { job: JOB, tools: [VB, EM], shapes: [SHAPE], operations: clearing ? [pk, vc] : [vc] };
}
function carve(st, ops) {
  const f = createField({ minX: -3, minY: -3, maxX: 33, maxY: 19, topZ: 0, bottomZ: -6, cell: 0.1 });
  for (const op of ops) {
    const r = tp.computeOperation(st, op);
    assert.ok(r.ok, JSON.stringify(r.errors));
    const tool = st.tools.find((t) => t.id === op.toolId);
    const s = { type: SIM[tool.type], diameter: tool.diameter, angle: tool.angle, tip: tool.tip };
    for (let i = 1; i < r.moves.length; i++) if (r.moves[i].type !== 'rapid') cutPath(f, s, [r.moves[i - 1], r.moves[i]]);
  }
  return f;
}
/** Worst deviation from the ideal flat-bottomed V-carve (90°: depth = distance to the edge, capped at 1.5). */
function deviation(f) {
  let over = 0; let under = 0;
  for (let x = 0.3; x < 30; x += 0.4) for (let y = 0.3; y < 16; y += 0.4) {
    const ideal = -Math.min(1.5, x, y, 30 - x, 16 - y);
    const z = heightAt(f, x, y);
    over = Math.max(over, ideal - z); under = Math.max(under, z - ideal);
  }
  return { over, under };
}

suite('V-carve level area cleared with another bit', () => {
  test('the clearing pocket cuts only the level area, at the level depth', () => {
    const st = project(true);
    const r = tp.computeOperation(st, st.operations[0]);
    assert.ok(r.ok, JSON.stringify(r.errors));
    const cuts = r.moves.filter((m) => m.type !== 'rapid');
    const zMin = Math.min(...cuts.map((m) => m.z));
    assert.ok(Math.abs(zMin + 1.5) < 1e-6, `deepest ${zMin}`);
    // the end mill edge stays inside the level area (1.5 mm in from the outline for a 90° bit)
    for (const m of cuts) if (m.z < -1e-6) assert.ok(m.x >= 1.5 + 1.5 - 1e-3 && m.x <= 30 - 3 + 1e-3 && m.y >= 3 - 1e-3 && m.y <= 13 + 1e-3, `${m.x},${m.y}`);
    assert.ok(r.passes >= 2, 'stepdown of the clearing bit is used');
  });
  test('the V-bit then cuts less, and both together make the full flat-bottomed carve', () => {
    const alone = project(false); const both = project(true);
    const a = tp.computeOperation(alone, alone.operations[0]); const b = tp.computeOperation(both, both.operations[1]);
    assert.ok(a.ok && b.ok);
    assert.ok(b.stats.cutLength < a.stats.cutLength * 0.8, `${b.stats.cutLength} vs ${a.stats.cutLength}`);
    assert.ok(!b.warnings.some((w) => w.code === 'flat-clearing'));
    const d = deviation(carve(both, both.operations));
    assert.ok(d.over < 0.12, `gouge ${d.over}`);
    assert.ok(d.under < 0.3, `left ${d.under}`);
  });
  test('without a level depth the maximum depth is the level', () => {
    const st = project(true, { flatDepth: 0, depth: 2 });
    const r = tp.computeOperation(st, st.operations[0]);
    assert.ok(r.ok);
    assert.ok(Math.abs(Math.min(...r.moves.map((m) => m.z)) + 2) < 1e-6);
  });
  test('a shape too narrow for the level depth: nothing to clear', () => {
    const st = project(true, { flatDepth: 0, depth: 10 }); // the bit reaches 6 mm: the V of a 10 mm wide shape stays above that
    st.shapes = [{ ...SHAPE, rings: [rect(0, 0, 30, 10)] }];
    const r = tp.computeOperation(st, st.operations[0]);
    assert.ok(r.ok);
    assert.equal(r.moves.length, 0);
    assert.ok(r.warnings.some((w) => w.code === 'nothing'));
  });
});

suite('V-carve clearing in the project', () => {
  const setup = () => {
    const st = createStore({ initialState: defaultState('mm') });
    st.dispatch({ type: 'shapes/add', shapes: [{ name: 'a', rings: [rect(0, 0, 30, 16)] }, { name: 'b', rings: [rect(40, 0, 20, 20)] }] });
    st.dispatch({ type: 'tools/add', tool: { type: 'vbit', name: 'V', diameter: 12, angle: 90, tip: 0 } });
    st.dispatch({ type: 'tools/add', tool: { type: 'endmill', name: 'E', diameter: 3 } });
    const s = st.getState();
    const [a, b] = s.shapes.map((x) => x.id); const [tv, te] = s.tools.slice(-2).map((t) => t.id);
    st.dispatch({ type: 'ops/add', op: { type: 'vcarve', shapeIds: [a], toolId: tv, params: { depth: 3, flatDepth: 1 } } });
    const vid = st.getState().operations.at(-1).id;
    st.dispatch({ type: 'ops/add', op: { type: 'pocket', shapeIds: [a], toolId: te, before: vid, params: { vcarveFrom: vid } } });
    return { st, a, b, vid, te };
  };
  test('the clearing goes before its V-carve and follows its shapes', () => {
    const { st, a, b, vid } = setup();
    const ops = st.getState().operations;
    assert.deepEqual(ops.map((o) => o.type), ['pocket', 'vcarve']);
    assert.equal(tp.linkedOp(ops, ops[1]), ops[0]);
    assert.equal(tp.linkedOp(ops, ops[0]), ops[1]);
    st.dispatch({ type: 'ops/update', id: vid, patch: { shapeIds: [a, b] } });
    assert.deepEqual(st.getState().operations[0].shapeIds, [a, b]);
  });
  test('removing the V-carve removes its clearing; removing the clearing leaves the V-carve', () => {
    let { st, vid } = setup();
    st.dispatch({ type: 'ops/remove', ids: [vid] });
    assert.equal(st.getState().operations.length, 0);
    ({ st, vid } = setup());
    st.dispatch({ type: 'ops/remove', ids: [st.getState().operations[0].id] });
    assert.deepEqual(st.getState().operations.map((o) => o.id), [vid]);
  });
  test('a clearing must point at a V-carve; projects save and load', () => {
    const { st, a, te } = setup();
    assert.throws(() => st.dispatch({ type: 'ops/add', op: { type: 'pocket', shapeIds: [a], toolId: te, params: { vcarveFrom: 'o999' } } }), ValidationError);
    const back = parseProject(serializeProject(st.getState())).state;
    assert.equal(back.operations[0].params.vcarveFrom, st.getState().operations[1].id);
  });
});
