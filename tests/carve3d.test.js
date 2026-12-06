import { suite, test, assert } from './harness.js';
import * as tp from '../toolpaths/index.js';
import { encodeHeights, codesToBase64, decodeRelief, sampleRelief } from '../design/relief.js';
import { createField, cutPath, heightAt } from '../sim/removal.js';
import { createStore } from '../state/store.js';
import { defaultState } from '../state/schema.js';
import { defaultTool } from '../toolpaths/tool.js';
import { serializeProject, parseProject } from '../io/project-file.js';
import { ValidationError } from '../state/job.js';

const JOB = defaultState('mm').job; // material top at Z 0
const model = (cols, rows, cell, f, o = {}) => {
  const z = new Float32Array(cols * rows);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) z[j * cols + i] = f((i + 0.5) * cell, (j + 0.5) * cell);
  let zMin = 0; for (const v of z) if (v < zMin) zMin = v;
  return { id: 'm1', name: 'Model', source: 'test.stl', cols, rows, cell, x: 0, y: 0, zMin, zMax: 0, data: codesToBase64(encodeHeights(z, zMin, 0)), ...o };
};
// a dome 5 mm high on a 30 x 30 mm model: top at Z 0, edges at -5
const dome = () => model(60, 60, 0.5, (x, y) => { const d = Math.hypot(x - 15, y - 15); return -5 + 5 * Math.sqrt(Math.max(0, 1 - (d / 14) ** 2)); });
const TOOLS = {
  ball: { ...defaultTool('mm'), id: 'tb', name: '3 mm ball', type: 'ballnose', diameter: 3, stepdown: 10 },
  vbit: { ...defaultTool('mm'), id: 'tv', name: '60° V-bit', type: 'vbit', diameter: 6.35, angle: 60, tip: 0, stepdown: 2 },
};
const SIM = { ballnose: 'ball', vbit: 'vbit', endmill: 'endmill' };
const run = (rec, tool, over = {}) => tp.computeOperation({ job: JOB, tools: [tool], shapes: [], reliefs: [rec] },
  { type: 'carve3d', shapeIds: [], reliefId: rec.id, toolId: tool.id, params: { ...tp.defaultOpParams('carve3d', tool, JOB), depth: 6, ...over } });

/** Cut the moves into a height field and return {gouge, worst residual inside `where`} against the model surface. */
function simulate(rec, tool, moves, where = () => true) {
  const f = createField({ minX: -5, minY: -5, maxX: rec.cols * rec.cell + 5, maxY: rec.rows * rec.cell + 5, topZ: 0, bottomZ: -19, cell: 0.1 });
  const st = { type: SIM[tool.type], diameter: tool.diameter, angle: tool.angle, tip: tool.tip };
  for (let i = 1; i < moves.length; i++) if (moves[i].type !== 'rapid') cutPath(f, st, [moves[i - 1], moves[i]]);
  const r = decodeRelief(rec);
  let gouge = 0; let residual = 0;
  for (let y = 0.25; y < rec.rows * rec.cell; y += 0.5) for (let x = 0.25; x < rec.cols * rec.cell; x += 0.5) {
    const m = sampleRelief(r, x, y); const s = heightAt(f, x, y);
    const surface = m === m ? m : 0;
    gouge = Math.max(gouge, surface - s);
    if (where(x, y, surface)) residual = Math.max(residual, s - surface);
  }
  return { gouge, residual, field: f };
}

suite('toolpaths: 3D carve of a model', () => {
  test('ball nose follows a dome: no gouging, small scallops, valid toolpath', () => {
    const rec = dome(); const r = run(rec, TOOLS.ball, { pitch: 0.3, stepdown: 10 });
    assert.ok(r.ok, JSON.stringify(r.errors)); assert.equal(r.passes, 1);
    const s = simulate(rec, TOOLS.ball, r.moves, (x, y) => Math.hypot(x - 15, y - 15) < 11);
    assert.ok(s.gouge < 0.05, `gouge ${s.gouge}`);
    assert.ok(s.residual < 0.15, `material left on the dome ${s.residual}`);
  });
  test('V-bit in depth passes: stepdown makes several passes, every pass stays above the surface, the finish matches it', () => {
    const rec = dome(); const r = run(rec, TOOLS.vbit, { pitch: 0.2, stepdown: 2 });
    assert.ok(r.ok, JSON.stringify(r.errors));
    assert.ok(r.passes >= 3, `passes ${r.passes}`);
    const s = simulate(rec, TOOLS.vbit, r.moves, (x, y) => Math.hypot(x - 15, y - 15) < 12);
    assert.ok(s.gouge < 0.05, `gouge ${s.gouge}`);
    assert.ok(s.residual < 0.3, `material left ${s.residual}`);
    const one = run(rec, TOOLS.vbit, { pitch: 0.2, stepdown: 6 });
    assert.equal(one.passes, 1); assert.ok(r.moves.length > one.moves.length);
  });
  test('rapids stay above the material; the path ends at safe Z', () => {
    const r = run(dome(), TOOLS.vbit, { pitch: 0.5 });
    let prev = null;
    for (const m of r.moves) { if (m.type === 'rapid' && prev && !(m.x === prev.x && m.y === prev.y)) assert.ok(Math.min(m.z, prev.z) >= 0, `rapid at Z ${m.z}`); prev = m; }
    assert.equal(r.moves.at(-1).z, JOB.safeZ);
  });
  test('depth limit: nothing below it and a warning that the model was cut flat there', () => {
    const r = run(dome(), TOOLS.ball, { depth: 3, pitch: 0.5 });
    assert.ok(r.ok); assert.ok(Math.min(...r.moves.map((m) => m.z)) >= -3 - 1e-6);
    assert.ok(r.warnings.some((w) => w.code === 'clipped'));
  });
  test('model top lower than the surface: startDepth sinks the whole model', () => {
    const r = run(dome(), TOOLS.ball, { startDepth: 1, depth: 7, pitch: 0.5 });
    const s = simulate(dome(), TOOLS.ball, r.moves, () => false);
    assert.ok(heightAt(s.field, 15, 15) < -0.9 && heightAt(s.field, 15, 15) > -1.1, `${heightAt(s.field, 15, 15)}`);
  });
  test('area around the model: kept at the material top, or cut down to the model bottom', () => {
    // a 4 mm high bump in the middle of a 30 mm square; the model does not cover the rest
    const bump = model(60, 60, 0.5, (x, y) => { const d = Math.hypot(x - 15, y - 15); return d > 8 ? NaN : -4 + 4 * (1 - d / 8); });
    const keep = run(bump, TOOLS.ball, { pitch: 0.5, background: 'keep' });
    const sk = simulate(bump, TOOLS.ball, keep.moves, () => false);
    for (const [x, y] of [[2, 2], [28, 3], [15, 27.5]]) assert.ok(heightAt(sk.field, x, y) > -0.01, `kept ${x},${y}: ${heightAt(sk.field, x, y)}`);
    assert.ok(heightAt(sk.field, 15 + 6, 15) < -2, 'the bump itself is carved');
    const cut = run(bump, TOOLS.ball, { pitch: 0.5, background: 'cut' });
    const sc = simulate(bump, TOOLS.ball, cut.moves, () => false);
    for (const [x, y] of [[2, 2], [28, 3], [15, 27.5]]) assert.approx(heightAt(sc.field, x, y), -4, 0.1, `cut ${x},${y}`);
  });
  test('raster angle and one-way passes change the path, not the result', () => {
    const rec = dome();
    for (const over of [{ rasterAngle: 90 }, { rasterAngle: 45 }, { zigzag: false }]) {
      const r = run(rec, TOOLS.ball, { pitch: 0.3, ...over });
      assert.ok(r.ok, JSON.stringify(over));
      const s = simulate(rec, TOOLS.ball, r.moves, (x, y) => Math.hypot(x - 15, y - 15) < 11);
      assert.ok(s.gouge < 0.05 && s.residual < 0.2, `${JSON.stringify(over)} gouge ${s.gouge} residual ${s.residual}`);
    }
  });
  test('missing model or a tool that cannot carve is reported', () => {
    const r = tp.computeOperation({ job: JOB, tools: [TOOLS.ball], shapes: [], reliefs: [] }, { type: 'carve3d', shapeIds: [], reliefId: 'm9', toolId: 'tb', params: tp.defaultOpParams('carve3d', TOOLS.ball, JOB) });
    assert.ok(!r.ok); assert.equal(r.errors[0].code, 'no-model');
    assert.ok(tp.toolProblem('carve3d', { ...TOOLS.ball, type: 'drill', name: 'd' }));
    assert.equal(tp.toolProblem('carve3d', TOOLS.vbit), null);
  });
  test('defaults: fine stepover for a V-bit, a share of the diameter for a ball nose', () => {
    assert.equal(tp.defaultOpParams('carve3d', TOOLS.vbit, JOB).pitch, 0.2);
    assert.approx(tp.defaultOpParams('carve3d', TOOLS.ball, JOB).pitch, 0.3, 1e-9);
    assert.ok(tp.validateOpParams('carve3d', { ...tp.defaultOpParams('carve3d', TOOLS.ball, JOB), pitch: 0 }, JOB).some((e) => e.field === 'params.pitch'));
    assert.ok(tp.validateOpParams('carve3d', { ...tp.defaultOpParams('carve3d', TOOLS.ball, JOB), background: 'x' }, JOB).some((e) => e.field === 'params.background'));
  });
});

suite('state: 3D carve operations', () => {
  const setup = () => {
    const st = createStore(defaultState('mm'));
    st.dispatch({ type: 'reliefs/add', relief: { ...dome(), id: undefined } });
    st.dispatch({ type: 'tools/add', tool: { ...TOOLS.vbit, id: undefined } });
    const s = st.getState(); return { st, reliefId: s.reliefs[0].id, toolId: s.tools.at(-1).id };
  };
  test('added with the model it cuts and no shapes; survives save and open', () => {
    const { st, reliefId, toolId } = setup();
    st.dispatch({ type: 'ops/add', op: { type: 'carve3d', reliefId, toolId } });
    const op = st.getState().operations[0];
    assert.equal(op.reliefId, reliefId); assert.deepEqual(op.shapeIds, []); assert.equal(op.name, '3D carve 1');
    const back = parseProject(serializeProject(st.getState())).state;
    assert.equal(back.operations[0].reliefId, reliefId);
  });
  test('an unknown model, shapes on a model operation or a model on a shape operation are refused', () => {
    const { st, toolId, reliefId } = setup();
    assert.throws(() => st.dispatch({ type: 'ops/add', op: { type: 'carve3d', reliefId: 'm99', toolId } }), ValidationError);
    assert.throws(() => st.dispatch({ type: 'ops/add', op: { type: 'carve3d', reliefId, shapeIds: ['s1'], toolId } }), ValidationError);
    assert.throws(() => st.dispatch({ type: 'ops/add', op: { type: 'carve3d', toolId } }), ValidationError);
  });
  test('removing the model removes its 3D carve; undo brings both back', () => {
    const { st, reliefId, toolId } = setup();
    st.dispatch({ type: 'ops/add', op: { type: 'carve3d', reliefId, toolId } });
    st.dispatch({ type: 'reliefs/remove', ids: [reliefId] });
    assert.equal(st.getState().operations.length, 0);
    st.undo(); assert.equal(st.getState().operations.length, 1); assert.equal(st.getState().reliefs.length, 1);
  });
  test('switching the job to inches converts the stepover', () => {
    const { st, reliefId, toolId } = setup();
    st.dispatch({ type: 'ops/add', op: { type: 'carve3d', reliefId, toolId, params: { pitch: 0.254 } } });
    st.dispatch({ type: 'job/setUnits', units: 'in' });
    assert.approx(st.getState().operations[0].params.pitch, 0.01, 1e-9);
  });
});

suite('toolpaths: 3D roughing and finishing', () => {
  const MILL = { ...defaultTool('mm'), id: 'te', name: '6 mm end mill', type: 'endmill', diameter: 6, stepdown: 2 };
  test('roughing with an end mill stays the allowance above the model, in depth passes', () => {
    const rec = dome();
    const r = run(rec, MILL, { pass: 'rough', allowance: 0.5, pitch: 2.4, stepdown: 2 });
    assert.ok(r.ok, JSON.stringify(r.errors)); assert.ok(r.passes >= 2, `passes ${r.passes}`);
    assert.ok(new Set(r.moves.filter((m) => m.type === 'cut').map((m) => m.z)).has(-2), 'a level at one stepdown');
    const s = simulate(rec, MILL, r.moves, (x, y) => Math.hypot(x - 15, y - 15) < 6);
    const rr = decodeRelief(rec); let closest = Infinity;
    for (let y = 0.25; y < 30; y += 0.5) for (let x = 0.25; x < 30; x += 0.5) { const m = sampleRelief(rr, x, y); if (m < -1) closest = Math.min(closest, heightAt(s.field, x, y) - m); }
    // straight moves between the sampled points can dip a little into the allowance (measured exactly since the simulator
    // follows sloped moves): never more than about a tenth of it; the finishing pass takes it off
    assert.ok(closest > 0.43, `roughing leaves the stock: closest ${closest}`);
    assert.ok(s.residual < 2.6, `roughing removes the bulk: ${s.residual}`);
  });
  test('finishing after roughing: depth passes only where the roughing left a lot, then the whole surface', () => {
    const rec = dome();
    const rough = { tool: MILL, params: { ...tp.defaultOpParams('carve3d', MILL, JOB), depth: 6, pass: 'rough', allowance: 0.5, pitch: 2.4 } };
    const fin = (over, rest) => tp.computeOperation({ job: JOB, tools: [TOOLS.vbit, MILL], shapes: [], reliefs: [rec], operations: rest ? [{ id: 'o1', type: 'carve3d', reliefId: 'm1', toolId: 'te', shapeIds: [], params: rough.params }] : [] },
      { type: 'carve3d', shapeIds: [], reliefId: 'm1', toolId: 'tv', params: { ...tp.defaultOpParams('carve3d', TOOLS.vbit, JOB), depth: 6, pass: 'finish', pitch: 0.3, stepdown: 1, restFrom: rest ? 'o1' : '', ...over } });
    const after = fin({}, true); const alone = fin({}, false); const both = fin({ pass: 'both' }, false);
    assert.ok(after.ok && alone.ok && both.ok);
    assert.equal(alone.passes, 1); assert.ok(alone.warnings.some((w) => w.code === 'no-rough'));
    assert.ok(!after.warnings.some((w) => w.code === 'no-rough'));
    assert.ok(after.moves.length < both.moves.length, `${after.moves.length} < ${both.moves.length}`);
    const s = simulate(rec, TOOLS.vbit, after.moves, (x, y) => Math.hypot(x - 15, y - 15) < 11);
    assert.ok(s.gouge < 0.05, `gouge ${s.gouge}`); assert.ok(s.residual < 0.3, `left ${s.residual}`);
  });
});

suite('state: roughing and finishing operations', () => {
  const setup = () => {
    const st = createStore(defaultState('mm'));
    st.dispatch({ type: 'reliefs/add', relief: { ...dome(), id: undefined } });
    st.dispatch({ type: 'tools/add', tool: { ...TOOLS.vbit, id: undefined } });
    const s = st.getState(); return { st, reliefId: s.reliefs[0].id, toolId: s.tools.at(-1).id };
  };
  test('a finish refers to a roughing of the same model; removing the roughing unlinks it', () => {
    const { st, reliefId, toolId } = setup();
    st.dispatch({ type: 'ops/add', op: { type: 'carve3d', reliefId, toolId, params: { pass: 'rough', allowance: 0.5 } } });
    const rid = st.getState().operations[0].id;
    st.dispatch({ type: 'ops/add', op: { type: 'carve3d', reliefId, toolId, params: { pass: 'finish', restFrom: rid } } });
    assert.equal(st.getState().operations[1].params.restFrom, rid);
    assert.throws(() => st.dispatch({ type: 'ops/add', op: { type: 'carve3d', reliefId, toolId, params: { pass: 'finish', restFrom: 'o999' } } }), ValidationError);
    assert.throws(() => st.dispatch({ type: 'ops/add', op: { type: 'carve3d', reliefId, toolId, params: { pass: 'sideways' } } }), ValidationError);
    st.dispatch({ type: 'ops/remove', ids: [rid] });
    assert.equal(st.getState().operations[0].params.restFrom, '');
    const back = parseProject(serializeProject(st.getState())).state; assert.equal(back.operations[0].params.pass, 'finish');
  });
  test('3D carves saved before passes existed still open', () => {
    const { st, reliefId, toolId } = setup();
    st.dispatch({ type: 'ops/add', op: { type: 'carve3d', reliefId, toolId } });
    const json = JSON.parse(serializeProject(st.getState()));
    const o = json.state ? json.state.operations[0] : json.operations[0];
    delete o.params.pass; delete o.params.allowance; delete o.params.restFrom;
    const back = parseProject(JSON.stringify(json)).state;
    assert.equal(back.operations[0].params.pass, 'both');
  });
});

suite('ui: 3D operations wait for Calculate', () => {
  test('a 3D carve is not calculated until asked; a changed one waits again', async () => {
    const svc = await import('../ui/toolpath-service.js');
    svc.disposeToolpathService(); svc.configureToolpathService({ noWorker: true });
    const st = { job: JOB, tools: [TOOLS.ball], shapes: [], reliefs: [dome()], operations: [] };
    const op = { id: 'o1', type: 'carve3d', shapeIds: [], reliefId: 'm1', toolId: 'tb', params: { ...tp.defaultOpParams('carve3d', TOOLS.ball, JOB), pitch: 1 } };
    st.operations.push(op);
    const w = svc.getToolpath(st, op);
    assert.ok(w.waiting && !w.pending && !w.moves.length);
    await svc.toolpathsIdle(); assert.ok(svc.getToolpath(st, op).waiting, 'still waiting');
    assert.ok(svc.calculateOperation(st, op).pending);
    await svc.toolpathsIdle();
    const done = svc.getToolpath(st, op); assert.ok(done.ok && done.moves.length > 10, JSON.stringify(done.errors));
    const op2 = { ...op, params: { ...op.params, pitch: 0.8 } };
    assert.ok(svc.getToolpath(st, op2).waiting, 'changed options wait for Calculate again');
    assert.ok(svc.getToolpath(st, op2, { run: true }).pending, 'G-code asks with run');
    await svc.toolpathsIdle(); svc.disposeToolpathService();
  });
});
