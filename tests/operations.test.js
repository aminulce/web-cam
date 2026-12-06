import { suite, test, assert } from './harness.js';
import { rect } from './helpers.js';
import { createStore } from '../state/store.js';
import { defaultState, validateState, sanitizeState, SCHEMA_VERSION } from '../state/schema.js';
import { migrateState } from '../state/migrate.js';
import { serializeProject, parseProject, ProjectFileError } from '../io/project-file.js';
import { ValidationError } from '../state/job.js';
import { defaultTool, computeOperation } from '../toolpaths/index.js';

const addShape = (name = 'R', rings = [rect(0, 0, 50, 40)]) => ({ type: 'shapes/add', shape: { name, rings } });

/** Store with one shape (s1), one tool (t2) and nothing else. */
function base() {
  const st = createStore();
  st.dispatch(addShape());
  st.dispatch({ type: 'tools/add', tool: { name: '3 mm' , diameter: 3 } });
  return st;
}
const addOp = (st, over = {}) => st.dispatch({ type: 'ops/add', op: { type: 'profile', shapeIds: ['s1'], toolId: 't2', ...over } });

suite('state v2: tools', () => {
  test('schema version is 4 and the default state is valid with empty tools and operations', () => {
    assert.equal(SCHEMA_VERSION, 4);
    const s = createStore().getState();
    assert.deepEqual(s.tools, []);
    assert.deepEqual(s.operations, []);
    assert.ok(validateState(s).ok);
  });
  test('adding a tool fills defaults, assigns t<N> from the shared counter, and is validated', () => {
    const st = createStore();
    st.dispatch(addShape());
    st.dispatch({ type: 'tools/add', tool: { diameter: 3 } });
    const t = st.getState().tools[0];
    assert.equal(t.id, 't2');
    assert.equal(t.diameter, 3);
    assert.equal(t.type, 'endmill');
    assert.equal(st.getState().nextId, 3);
    assert.throws(() => st.dispatch({ type: 'tools/add', tool: { diameter: -1 } }), ValidationError);
    assert.throws(() => st.dispatch({ type: 'tools/add', tool: { diameter: NaN } }), ValidationError);
    assert.throws(() => st.dispatch({ type: 'tools/add', tool: { stepover: 2 } }), ValidationError);
    assert.equal(st.getState().tools.length, 1, 'failed adds change nothing');
  });
  test('updating a tool validates, and a no-op update keeps the same state object', () => {
    const st = base();
    const before = st.getState();
    st.dispatch({ type: 'tools/update', id: 't2', patch: { diameter: 3 } });
    assert.equal(st.getState(), before);
    st.dispatch({ type: 'tools/update', id: 't2', patch: { diameter: 4, name: 'four' } });
    assert.equal(st.getState().tools[0].diameter, 4);
    assert.equal(st.getState().tools[0].id, 't2', 'id cannot be changed through a patch');
    st.dispatch({ type: 'tools/update', id: 't2', patch: { id: 'evil', diameter: 5 } });
    assert.equal(st.getState().tools[0].id, 't2');
    assert.throws(() => st.dispatch({ type: 'tools/update', id: 't2', patch: { feedXY: 0 } }), ValidationError);
    assert.throws(() => st.dispatch({ type: 'tools/update', id: 'nope', patch: { diameter: 1 } }), ValidationError);
  });
  test('a tool used by an operation cannot be removed; an unused one can', () => {
    const st = base();
    st.dispatch({ type: 'tools/add', tool: { name: 'spare' } });
    addOp(st);
    const err = assert.throws(() => st.dispatch({ type: 'tools/remove', id: 't2' }), ValidationError);
    assert.ok(/used by operation/.test(err.message));
    st.dispatch({ type: 'tools/remove', id: 't3' });
    assert.deepEqual(st.getState().tools.map((t) => t.id), ['t2']);
    st.dispatch({ type: 'ops/remove', ids: ['o4'] });
    st.dispatch({ type: 'tools/remove', id: 't2' });
    assert.equal(st.getState().tools.length, 0);
  });
  test('editing a tool does not rewrite the parameters an operation already has', () => {
    const st = base();
    addOp(st);
    st.dispatch({ type: 'tools/update', id: 't2', patch: { stepdown: 1 } });
    assert.equal(st.getState().operations[0].params.stepdown, base().getState().tools[0].stepdown, 'op keeps its own stepdown');
  });
});

suite('state v2: operations', () => {
  test('adding an operation uses tool-based defaults and is stored with an o<N> id', () => {
    const st = base();
    addOp(st);
    const op = st.getState().operations[0];
    assert.equal(op.id, 'o3');
    assert.equal(op.name, 'Profile 1');
    assert.equal(op.params.side, 'outside');
    assert.equal(op.params.depth, st.getState().job.material.thickness);
    assert.equal(op.params.stepdown, st.getState().tools[0].stepdown);
    st.dispatch({ type: 'ops/add', op: { type: 'pocket', shapeIds: ['s1'], toolId: 't2' } });
    assert.equal(st.getState().operations[1].name, 'Pocket 1');
    assert.equal(st.getState().operations[1].params.stepover, st.getState().tools[0].stepover);
  });
  test('invalid operations are rejected with field-level errors', () => {
    const st = base();
    const bad = (op, re) => {
      const err = assert.throws(() => st.dispatch({ type: 'ops/add', op: { type: 'profile', shapeIds: ['s1'], toolId: 't2', ...op } }), ValidationError);
      assert.ok(err.errors.some((e) => re.test(e.field + ' ' + e.message)), JSON.stringify(err.errors));
    };
    bad({ shapeIds: [] }, /shapeIds/);
    bad({ shapeIds: ['s99'] }, /unknown shape/);
    bad({ shapeIds: ['s1', 's1'] }, /duplicates/);
    bad({ toolId: 't99' }, /toolId/);
    bad({ params: { depth: -1 } }, /params\.depth/);
    bad({ params: { depth: NaN } }, /params\.depth/);
    bad({ params: { depth: 500 } }, /params\.depth/);
    bad({ params: { side: 'sideways' } }, /params\.side/);
    bad({ name: '   ' }, /name/);
    assert.throws(() => st.dispatch({ type: 'ops/add', op: { type: 'laser', shapeIds: ['s1'], toolId: 't2' } }), ValidationError);
    assert.throws(() => st.dispatch({ type: 'ops/add', op: null }), ValidationError);
    assert.equal(st.getState().operations.length, 0);
  });
  test('updating, renaming and removing operations', () => {
    const st = base();
    addOp(st);
    st.dispatch({ type: 'ops/update', id: 'o3', patch: { name: 'Cut out', params: { depth: 12, direction: 'conventional' } } });
    const op = st.getState().operations[0];
    assert.equal(op.name, 'Cut out');
    assert.equal(op.params.depth, 12);
    assert.equal(op.params.side, 'outside', 'untouched params are kept');
    const before = st.getState();
    st.dispatch({ type: 'ops/update', id: 'o3', patch: { params: { depth: 12 } } });
    assert.equal(st.getState(), before, 'no-op keeps the state reference');
    assert.throws(() => st.dispatch({ type: 'ops/update', id: 'o3', patch: { params: { depth: 0 } } }), ValidationError);
    assert.throws(() => st.dispatch({ type: 'ops/update', id: 'zzz', patch: {} }), ValidationError);
    assert.throws(() => st.dispatch({ type: 'ops/remove', ids: ['zzz'] }), ValidationError);
    st.dispatch({ type: 'ops/remove', ids: ['o3'] });
    assert.equal(st.getState().operations.length, 0);
  });
  test('add / update / remove all undo and redo with identical ids', () => {
    const st = base();
    addOp(st);
    st.dispatch({ type: 'ops/update', id: 'o3', patch: { params: { depth: 7 } } });
    st.dispatch({ type: 'ops/remove', ids: ['o3'] });
    st.undo();
    assert.equal(st.getState().operations[0].params.depth, 7);
    st.undo();
    assert.equal(st.getState().operations[0].params.depth, st.getState().job.material.thickness);
    st.undo();
    assert.equal(st.getState().operations.length, 0);
    st.redo(); st.redo(); st.redo();
    assert.equal(st.getState().operations.length, 0);
    st.undo();
    assert.equal(st.getState().operations[0].id, 'o3');
  });
  test('ids of shapes, tools and operations never collide (shared counter)', () => {
    const st = base();
    addOp(st);
    st.dispatch(addShape('b'));
    const ids = [...st.getState().shapes, ...st.getState().tools, ...st.getState().operations].map((x) => x.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(ids, ['s1', 's4', 't2', 'o3']);
  });
});

suite('state v2: cascades and consistency', () => {
  test('removing a shape removes it from operations; an operation left with no shapes is removed', () => {
    const st = base();
    st.dispatch(addShape('b', [rect(100, 0, 20, 20)])); // s3
    addOp(st, { shapeIds: ['s1', 's3'] }); // o4
    addOp(st, { shapeIds: ['s3'], name: 'only b' }); // o5
    st.dispatch({ type: 'shapes/remove', ids: ['s3'] });
    const ops = st.getState().operations;
    assert.equal(ops.length, 1);
    assert.deepEqual(ops[0].shapeIds, ['s1']);
    assert.ok(validateState(st.getState()).ok);
    st.undo();
    assert.equal(st.getState().operations.length, 2, 'undo restores the operations');
    assert.deepEqual(st.getState().operations[0].shapeIds, ['s1', 's3']);
  });
  test('replacing shapes also detaches them from operations', () => {
    const st = base();
    addOp(st);
    st.dispatch({ type: 'shapes/replace', remove: ['s1'], add: [{ name: 'new', rings: [rect(0, 0, 5, 5)] }] });
    assert.equal(st.getState().operations.length, 0);
    assert.ok(validateState(st.getState()).ok);
  });
  test('translating a shape keeps operations attached and the toolpath follows the shape', () => {
    const st = base();
    addOp(st);
    const run = () => computeOperation(st.getState(), st.getState().operations[0]);
    const a = run().stats.bounds;
    st.dispatch({ type: 'shapes/translate', ids: ['s1'], dx: 10, dy: -5 });
    const b = run().stats.bounds;
    assert.approx(b.minX - a.minX, 10, 1e-6);
    assert.approx(b.minY - a.minY, -5, 1e-6);
  });
  test('job changes that would invalidate an operation are refused with the operation named', () => {
    const st = base();
    addOp(st, { name: 'Deep cut', params: { depth: 15 } });
    const err = assert.throws(() => st.dispatch({ type: 'job/update', patch: { material: { thickness: 5 } } }), ValidationError);
    assert.ok(/Deep cut/.test(err.message), err.message);
    assert.equal(st.getState().job.material.thickness, 19, 'state unchanged');
    st.dispatch({ type: 'job/update', patch: { material: { thickness: 16 } } }); // 15 <= 16 + 1 overcut
    assert.equal(st.getState().job.material.thickness, 16);
  });
  test('switching units converts tools and operation lengths together and stays valid', () => {
    const st = base();
    addOp(st, { params: { depth: 12.7, allowance: 0.508 } });
    st.dispatch({ type: 'job/setUnits', units: 'in' });
    const s = st.getState();
    assert.ok(validateState(s).ok, JSON.stringify(validateState(s).errors));
    assert.approx(s.tools[0].diameter, 3 / 25.4, 1e-6);
    assert.approx(s.operations[0].params.depth, 0.5, 1e-6);
    assert.approx(s.operations[0].params.allowance, 0.02, 1e-6);
    assert.equal(s.operations[0].params.rampAngle, 5);
    assert.equal(s.tools[0].stepover, 0.4);
    assert.equal(s.tools[0].rpm, 18000);
    st.dispatch({ type: 'job/setUnits', units: 'mm' });
    assert.approx(st.getState().operations[0].params.depth, 12.7, 1e-4);
    st.undo(); st.undo();
    assert.equal(st.getState().tools[0].diameter, 3);
    assert.equal(st.getState().job.units, 'mm');
  });
  test('toolpaths still compute after a units round trip', () => {
    const st = base();
    addOp(st);
    st.dispatch({ type: 'job/setUnits', units: 'in' });
    const r = computeOperation(st.getState(), st.getState().operations[0]);
    assert.ok(r.ok && r.moves.length > 0);
  });
  test('validateState finds dangling references, duplicate ids and id collisions', () => {
    const st = base();
    addOp(st);
    const s = JSON.parse(JSON.stringify(st.getState()));
    assert.ok(validateState(s).ok);
    assert.ok(!validateState({ ...s, operations: [{ ...s.operations[0], toolId: 'tX' }] }).ok);
    assert.ok(!validateState({ ...s, operations: [{ ...s.operations[0], shapeIds: ['sX'] }] }).ok);
    assert.ok(!validateState({ ...s, operations: [s.operations[0], s.operations[0]] }).ok);
    assert.ok(!validateState({ ...s, tools: [s.tools[0], s.tools[0]], operations: [] }).ok);
    assert.ok(!validateState({ ...s, nextId: 2 }).ok, 'ids at or above nextId are rejected');
    assert.ok(!validateState({ ...s, tools: 'x' }).ok);
    assert.ok(!validateState({ ...s, operations: null }).ok);
    const noTools = { ...s };
    delete noTools.tools;
    assert.ok(!validateState(noTools).ok);
  });
  test('sanitizeState throws on garbage and drops unknown keys from operations', () => {
    const st = base();
    addOp(st);
    const s = JSON.parse(JSON.stringify(st.getState()));
    s.operations[0].evil = 1;
    s.operations[0].params.junk = 2;
    const clean = sanitizeState(s);
    assert.ok(!('evil' in clean.operations[0]) && !('junk' in clean.operations[0].params));
    s.operations[0].params.depth = -1;
    assert.throws(() => sanitizeState(s), ValidationError);
  });
});

suite('state v2: migration and files', () => {
  const v1 = () => ({
    schemaVersion: 1,
    projectName: 'Old job',
    job: { units: 'mm', material: { width: 300, height: 200, thickness: 12 }, zeroPosition: 'bottom-left', zZero: 'material-top', safeZ: 8 },
    shapes: [{ id: 's1', name: 'Box', rings: [rect(0, 0, 20, 20)] }],
    nextId: 2,
  });
  test('migrateState upgrades v1 to the current schema without touching the job or nextId; shapes become editable paths', () => {
    const m = migrateState(v1(), 1);
    assert.equal(m.schemaVersion, 4);
    assert.deepEqual(m.tools, []);
    assert.deepEqual(m.operations, []);
    assert.equal(m.shapes[0].subpaths[0].nodes.length, 4);
    assert.equal(m.shapes[0].subpaths[0].closed, true);
    assert.equal(m.nextId, 2);
    assert.ok(validateState(sanitizeState(m)).ok);
  });
  test('a v1 project file loads, is upgraded, and new ids continue from nextId', () => {
    const text = JSON.stringify({ format: 'web-cam-project', schemaVersion: 1, state: v1() });
    const { state } = parseProject(text);
    assert.equal(state.schemaVersion, 4);
    assert.deepEqual(state.shapes[0].rings[0], rect(0, 0, 20, 20));
    assert.equal(state.projectName, 'Old job');
    const st = createStore({ initialState: state });
    st.dispatch({ type: 'tools/add', tool: {} });
    assert.equal(st.getState().tools[0].id, 't2');
  });
  test('v2 files round-trip exactly, including tools and operations', () => {
    const st = base();
    addOp(st, { params: { depth: 9.5, side: 'inside' } });
    st.dispatch({ type: 'ops/add', op: { type: 'pocket', shapeIds: ['s1'], toolId: 't2', params: { stepover: 0.6 } } });
    const text = serializeProject(st.getState(), { savedAt: 1 });
    const { state } = parseProject(text);
    assert.deepEqual(state, st.getState());
  });
  test('files from the future, mismatched versions, or v2 files missing tools are rejected', () => {
    const st = base();
    const doc = JSON.parse(serializeProject(st.getState()));
    assert.throws(() => parseProject(JSON.stringify({ ...doc, schemaVersion: 99 })), ProjectFileError);
    assert.throws(() => parseProject(JSON.stringify({ ...doc, schemaVersion: 1 })), ProjectFileError, 'doc says 1 but state says 4');
    const noTools = JSON.parse(JSON.stringify(doc));
    delete noTools.state.tools;
    assert.throws(() => parseProject(JSON.stringify(noTools)), ProjectFileError);
    const dangling = JSON.parse(JSON.stringify(doc));
    dangling.state.operations = [{ id: 'o3', name: 'x', type: 'profile', shapeIds: ['s9'], toolId: 't2', params: {} }];
    assert.throws(() => parseProject(JSON.stringify(dangling)), ProjectFileError);
  });
  test('a hand-edited file with NaN-like, negative or wrong-typed operation values is rejected, not loaded', () => {
    const st = base();
    addOp(st);
    const doc = JSON.parse(serializeProject(st.getState()));
    for (const [k, v] of [['depth', -3], ['depth', '5'], ['stepdown', 0], ['rampAngle', 90], ['side', 'x'], ['allowance', null]]) {
      const d = JSON.parse(JSON.stringify(doc));
      d.state.operations[0].params[k] = v;
      assert.throws(() => parseProject(JSON.stringify(d)), ProjectFileError, `${k}=${v}`);
    }
    const d2 = JSON.parse(JSON.stringify(doc));
    d2.state.tools[0].diameter = 0;
    assert.throws(() => parseProject(JSON.stringify(d2)), ProjectFileError);
  });
  test('default tool presets are valid for the current units (tools/add with no arguments)', () => {
    const st = createStore();
    st.dispatch({ type: 'tools/add', tool: {} });
    assert.equal(st.getState().tools[0].diameter, defaultTool('mm').diameter);
    st.dispatch({ type: 'job/setUnits', units: 'in' });
    st.dispatch({ type: 'tools/add', tool: {} });
    assert.equal(st.getState().tools[1].diameter, defaultTool('in').diameter);
  });
  test('defaultState(units) is valid for inches', () => {
    assert.ok(validateState(defaultState('in')).ok);
  });
});
