import { suite, test, assert } from './harness.js';
import { rect } from './helpers.js';
import * as tp from '../toolpaths/index.js';
import { generateGcode } from '../post/generate.js';
import { buildSampleProject } from '../io/sample-project.js';
import { createStore } from '../state/store.js';
import { parseProject, serializeProject } from '../io/project-file.js';
import { configureToolpathService, getToolpath, toolpathsIdle, disposeToolpathService } from '../ui/toolpath-service.js';

const JOB = { units: 'mm', material: { width: 300, height: 300, thickness: 18 }, zeroPosition: 'bottom-left', zZero: 'material-top', safeZ: 8 };
const EM = { id: 'em', ...tp.defaultTool('mm') };

suite('operation feeds and spindle speed', () => {
  test('0 means the tool\'s; set values override it; new and old operations get 0', () => {
    for (const t of ['profile', 'pocket', 'drill', 'engrave']) { const d = tp.defaultOpParams(t, EM, JOB); assert.equal(d.feedXY, 0); assert.equal(d.rpm, 0); }
    const old = tp.completeParams('profile', (({ feedXY, feedZ, rpm, ...r }) => r)(tp.defaultOpParams('profile', EM, JOB)), JOB);
    assert.equal(old.feedXY, 0); assert.equal(old.feedZ, 0); assert.equal(old.rpm, 0);
    assert.equal(tp.opTool({ params: { feedXY: 0, feedZ: 0, rpm: 0 } }, EM), EM);
    const t = tp.opTool({ params: { feedXY: 800, feedZ: 0, rpm: 12000 } }, EM);
    assert.equal(t.feedXY, 800); assert.equal(t.feedZ, EM.feedZ); assert.equal(t.rpm, 12000); assert.equal(t.id, EM.id);
  });
  test('validation and unit conversion', () => {
    const p = tp.defaultOpParams('pocket', EM, JOB);
    assert.ok(tp.validateOpParams('pocket', { ...p, feedXY: -1 }, JOB).some((e) => e.field === 'params.feedXY'));
    assert.ok(tp.validateOpParams('pocket', { ...p, rpm: 1.5 }, JOB).some((e) => e.field === 'params.rpm'));
    assert.ok(tp.validateOpParams('pocket', { ...p, feedZ: 1e9 }, JOB).some((e) => e.field === 'params.feedZ'));
    assert.deepEqual(tp.validateOpParams('pocket', { ...p, feedXY: 900, feedZ: 300, rpm: 16000 }, JOB), []);
    const c = tp.convertOpParams({ ...p, feedXY: 2540, rpm: 16000 }, 'mm', 'in'); assert.approx(c.feedXY, 100, 1e-9); assert.equal(c.rpm, 16000);
  });
  test('the time estimate and the G-code use the operation\'s feed; the spindle speed changes between operations of one tool', () => {
    const st = buildSampleProject();
    const pocket = st.operations.find((o) => o.type === 'pocket'); const profile = st.operations.find((o) => o.type === 'profile');
    assert.equal(pocket.toolId, profile.toolId);
    const fast = { ...profile, params: { ...profile.params, feedXY: 3000, rpm: 12000 } };
    const ops = [pocket, fast];
    const state = { ...st, operations: st.operations.map((o) => (o.id === fast.id ? fast : o)) };
    const a = tp.computeOperation(st, profile); const b = tp.computeOperation(state, fast);
    assert.ok(b.stats.minutes < a.stats.minutes, 'faster feed, shorter time');
    const jobs = ops.map((op) => ({ op, tool: tp.opTool(op, state.tools.find((t) => t.id === op.toolId)), moves: tp.computeOperation(state, op).moves }));
    const g = generateGcode({ state, jobs, post: 'grbl', options: { date: 'x' }, templates: {} });
    const tool = state.tools.find((t) => t.id === pocket.toolId);
    assert.ok(g.text.includes(`M3 S${tool.rpm}`) && g.text.includes('M3 S12000'), 'spindle speed set again for the second operation');
    assert.ok(g.text.includes('F3000'), 'its own cutting feed');
    assert.ok(g.text.includes(`F${tool.feedXY}`), 'the tool\'s feed for the first');
    assert.equal((g.text.match(/M6/g) || []).length, 0, 'no tool change');
  });
  test('the store keeps the feeds, and projects save and load them', () => {
    const store = createStore({ initialState: buildSampleProject() });
    const op = store.getState().operations[0];
    store.dispatch({ type: 'ops/update', id: op.id, patch: { params: { feedXY: 700, feedZ: 200, rpm: 15000 } } });
    const back = parseProject(serializeProject(store.getState())).state.operations[0].params;
    assert.equal(back.feedXY, 700); assert.equal(back.feedZ, 200); assert.equal(back.rpm, 15000);
  });
  test('changing only the feeds keeps the calculated toolpath (new time estimate, no recalculation)', async () => {
    disposeToolpathService(); configureToolpathService({ noWorker: true, manual: true });
    try {
      const state = { job: JOB, tools: [EM], shapes: [{ id: 's1', name: 's1', rings: [rect(10, 10, 80, 60)] }], operations: [] };
      const op = { id: 'o1', name: 'o', type: 'pocket', shapeIds: ['s1'], toolId: 'em', params: { ...tp.defaultOpParams('pocket', EM, JOB), depth: 4 } };
      assert.ok(getToolpath(state, op).waiting);
      getToolpath(state, op, { run: true }); await toolpathsIdle();
      const r1 = getToolpath(state, op); assert.ok(r1.ok && r1.moves.length);
      const op2 = { ...op, params: { ...op.params, feedXY: EM.feedXY / 2 } };
      const r2 = getToolpath(state, op2);
      assert.ok(!r2.waiting && r2.ok, 'still calculated');
      assert.equal(r2.moves, r1.moves);
      assert.approx(r2.stats.minutes > r1.stats.minutes ? 1 : 0, 1, 0);
      const op3 = { ...op2, params: { ...op2.params, depth: 5 } };
      assert.ok(getToolpath(state, op3).waiting, 'other changes still wait for Calculate');
    } finally { disposeToolpathService(); configureToolpathService({ manual: false }); }
  });
});
