import { suite, test, assert } from './harness.js';
import { rect, circle, rawShape } from './helpers.js';
import { createStore, DEFAULT_HISTORY_LIMIT } from '../state/store.js';
import { defaultState, sanitizeState, validateState } from '../state/schema.js';
import { ValidationError } from '../state/job.js';

const add = (name = 'R', rings = [rect(0, 0, 10, 10)]) => ({ type: 'shapes/add', shape: { name, rings } });

suite('state: store basics', () => {
  test('default state is valid, frozen, with sensible defaults', () => {
    const s = createStore().getState();
    assert.ok(validateState(s).ok);
    assert.ok(Object.isFrozen(s) && Object.isFrozen(s.job.material) && Object.isFrozen(s.shapes));
    assert.equal(s.shapes.length, 0);
    assert.equal(s.nextId, 1);
  });
  test('state cannot be mutated from outside', () => {
    const s = createStore().getState();
    assert.throws(() => { s.job.safeZ = 99; }, TypeError);
    assert.throws(() => { s.shapes.push({}); }, TypeError);
  });
  test('adding shapes assigns sequential ids and keeps ids stable across undo/redo', () => {
    const st = createStore();
    st.dispatch(add('a'));
    st.dispatch(add('b'));
    assert.deepEqual(st.getState().shapes.map((s) => s.id), ['s1', 's2']);
    st.undo();
    st.undo();
    st.redo();
    st.redo();
    assert.deepEqual(st.getState().shapes.map((s) => s.id), ['s1', 's2']);
    st.undo();
    st.dispatch(add('c')); // new branch re-uses the id, as nextId lives in state
    assert.deepEqual(st.getState().shapes.map((s) => s.id), ['s1', 's2']);
    assert.equal(st.getState().shapes[1].name, 'c');
  });
  test('removing, renaming and translating shapes', () => {
    const st = createStore();
    st.dispatch({ type: 'shapes/add', shapes: [{ name: 'a', rings: [rect(0, 0, 1, 1)] }, { name: 'b', rings: [rect(5, 5, 1, 1)] }] });
    st.dispatch({ type: 'shapes/rename', id: 's1', name: 'first' });
    st.dispatch({ type: 'shapes/translate', ids: ['s2'], dx: 1.5, dy: -2 });
    assert.equal(st.getState().shapes[0].name, 'first');
    assert.deepEqual(st.getState().shapes[1].rings[0][0], { x: 6.5, y: 3 });
    st.dispatch({ type: 'shapes/remove', ids: ['s1'] });
    assert.deepEqual(st.getState().shapes.map((s) => s.id), ['s2']);
  });
  test('replace swaps shapes in ONE undo step', () => {
    const st = createStore();
    st.dispatch({ type: 'shapes/add', shapes: [{ name: 'a', rings: [rect(0, 0, 1, 1)] }, { name: 'b', rings: [rect(5, 5, 1, 1)] }] });
    const before = st.undoDepth();
    st.dispatch({ type: 'shapes/replace', remove: ['s1', 's2'], add: [{ name: 'merged', rings: [rect(0, 0, 6, 6)] }] });
    assert.equal(st.undoDepth(), before + 1);
    assert.deepEqual(st.getState().shapes.map((s) => s.name), ['merged']);
    st.undo();
    assert.deepEqual(st.getState().shapes.map((s) => s.name), ['a', 'b']);
  });
  test('job updates validate and merge nested material fields', () => {
    const st = createStore();
    st.dispatch({ type: 'job/update', patch: { material: { width: 800 }, safeZ: 12 } });
    const j = st.getState().job;
    assert.equal(j.material.width, 800);
    assert.equal(j.material.height, 400);
    assert.equal(j.safeZ, 12);
  });
  test('changing units converts job and shapes, and converting back restores them', () => {
    const st = createStore();
    st.dispatch(add('r', [rect(25.4, 50.8, 127, 12.7)]));
    const original = st.getState();
    st.dispatch({ type: 'job/setUnits', units: 'in' });
    assert.equal(st.getState().job.material.width, 23.6220472441);
    assert.deepEqual(st.getState().shapes[0].rings[0][1], { x: 6, y: 2 });
    st.dispatch({ type: 'job/setUnits', units: 'mm' });
    assert.deepEqual(st.getState().job, original.job);
    assert.deepEqual(st.getState().shapes, original.shapes);
  });
  test('units conversion that would exceed limits is refused and changes nothing', () => {
    const st = createStore({ initialState: defaultState('in') });
    st.dispatch({ type: 'job/update', patch: { material: { width: 399 } } }); // 10134.6 mm > the 10000 mm limit
    const before = st.getState();
    const r = st.tryDispatch({ type: 'job/setUnits', units: 'mm' });
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.field === 'material.width'));
    assert.equal(st.getState(), before);
    assert.equal(st.undoDepth(), 1);
  });
});

suite('state: validation failures leave everything untouched', () => {
  test('invalid job values', () => {
    const st = createStore();
    const before = st.getState();
    for (const patch of [{ material: { width: NaN } }, { material: { width: -1 } }, { safeZ: 0 }, { safeZ: Infinity }, { zeroPosition: 'nowhere' }, { material: { thickness: '19' } }]) {
      const r = st.tryDispatch({ type: 'job/update', patch });
      assert.equal(r.ok, false, JSON.stringify(patch));
      assert.ok(r.errors.length >= 1);
    }
    assert.equal(st.getState(), before);
    assert.equal(st.canUndo(), false);
  });
  test('dispatch throws ValidationError; units are not changeable through job/update', () => {
    const st = createStore();
    assert.throws(() => st.dispatch({ type: 'job/update', patch: { safeZ: -3 } }), ValidationError);
    assert.throws(() => st.dispatch({ type: 'job/update', patch: { units: 'in' } }), ValidationError);
    assert.throws(() => st.dispatch({ type: 'job/setUnits', units: 'cm' }), ValidationError);
  });
  test('invalid shapes are rejected', () => {
    const st = createStore();
    const bad = [
      { rings: [] },
      { rings: [[{ x: 0, y: 0 }, { x: 1, y: 1 }]] },
      { rings: [[{ x: 0, y: 0 }, { x: NaN, y: 1 }, { x: 1, y: 1 }]] },
      { rings: [[{ x: 0, y: 0 }, { x: 1e9, y: 1 }, { x: 1, y: 1 }]] },
      { rings: [[{ x: 0, y: 0 }, { x: 1 }, { x: 1, y: 1 }]] },
      { rings: 'nope' },
      { name: '', rings: [rect(0, 0, 1, 1)] },
    ];
    for (const shape of bad) assert.equal(st.tryDispatch({ type: 'shapes/add', shape }).ok, false, JSON.stringify(shape));
    assert.equal(st.getState().shapes.length, 0);
    assert.equal(st.getState().nextId, 1);
  });
  test('unknown ids and bad arguments', () => {
    const st = createStore();
    st.dispatch(add());
    for (const a of [
      { type: 'shapes/remove', ids: ['nope'] },
      { type: 'shapes/remove', ids: 'x' },
      { type: 'shapes/rename', id: 'nope', name: 'x' },
      { type: 'shapes/rename', id: 's1', name: '   ' },
      { type: 'shapes/translate', ids: ['s1'], dx: NaN, dy: 0 },
      { type: 'shapes/translate', ids: ['s1'], dx: 1e9, dy: 0 },
      { type: 'shapes/replace', remove: ['zzz'], add: [] },
      { type: 'project/rename', name: '' },
    ]) assert.equal(st.tryDispatch(a).ok, false, JSON.stringify(a));
    assert.equal(st.undoDepth(), 1);
  });
  test('unknown action types and malformed actions throw plain errors', () => {
    const st = createStore();
    assert.throws(() => st.dispatch({ type: 'nope' }), /Unknown action/);
    assert.throws(() => st.dispatch(null), /type/);
    assert.throws(() => st.dispatch({}), /type/);
  });
});

suite('state: undo / redo history', () => {
  test('150 distinct steps undo all the way back and redo all the way forward', () => {
    const st = createStore();
    const initial = st.getState();
    for (let i = 1; i <= 150; i++) {
      if (i % 3 === 0) st.dispatch(add(`shape ${i}`, [rect(i, i, 5, 5)]));
      else if (i % 3 === 1) st.dispatch({ type: 'job/update', patch: { safeZ: 10 + i / 100 } });
      else st.dispatch({ type: 'project/rename', name: `P${i}` });
    }
    assert.equal(st.undoDepth(), 150);
    const final = st.getState();
    let n = 0;
    while (st.undo()) n++;
    assert.equal(n, 150);
    assert.equal(st.getState(), initial, 'back at the exact initial state object');
    assert.equal(st.canUndo(), false);
    n = 0;
    while (st.redo()) n++;
    assert.equal(n, 150);
    assert.equal(st.getState(), final);
  });
  test('default history limit is at least 100 and trims oldest first beyond it', () => {
    assert.ok(DEFAULT_HISTORY_LIMIT >= 100);
    const st = createStore();
    for (let i = 0; i < DEFAULT_HISTORY_LIMIT + 50; i++) st.dispatch({ type: 'project/rename', name: `n${i}` });
    assert.equal(st.undoDepth(), DEFAULT_HISTORY_LIMIT);
    let n = 0;
    while (st.undo()) n++;
    assert.equal(n, DEFAULT_HISTORY_LIMIT);
    assert.equal(st.getState().projectName, 'n49'); // oldest 50 steps were dropped
  });
  test('custom limit is honoured; invalid limits are rejected', () => {
    const st = createStore({ historyLimit: 100 });
    for (let i = 0; i < 130; i++) st.dispatch({ type: 'project/rename', name: `n${i}` });
    assert.equal(st.undoDepth(), 100);
    assert.throws(() => createStore({ historyLimit: 0 }), RangeError);
    assert.throws(() => createStore({ historyLimit: 1.5 }), RangeError);
  });
  test('a new dispatch clears the redo stack', () => {
    const st = createStore();
    st.dispatch({ type: 'project/rename', name: 'a' });
    st.dispatch({ type: 'project/rename', name: 'b' });
    st.undo();
    assert.ok(st.canRedo());
    st.dispatch({ type: 'project/rename', name: 'c' });
    assert.equal(st.canRedo(), false);
    assert.equal(st.redo(), false);
  });
  test('undo/redo on empty history are harmless no-ops', () => {
    const st = createStore();
    const s = st.getState();
    assert.equal(st.undo(), false);
    assert.equal(st.redo(), false);
    assert.equal(st.getState(), s);
  });
  test('actions that change nothing record no history', () => {
    const st = createStore();
    st.dispatch({ type: 'job/update', patch: { safeZ: st.getState().job.safeZ } });
    st.dispatch({ type: 'job/setUnits', units: 'mm' });
    st.dispatch({ type: 'project/rename', name: st.getState().projectName });
    st.dispatch({ type: 'shapes/remove', ids: [] });
    assert.equal(st.undoDepth(), 0);
  });
  test('coalescing merges consecutive same-key edits into one step', () => {
    const st = createStore();
    const start = st.getState();
    for (let w = 601; w <= 610; w++) st.dispatch({ type: 'job/update', patch: { material: { width: w } } }, { coalesceKey: 'width' });
    assert.equal(st.undoDepth(), 1);
    st.dispatch({ type: 'job/update', patch: { material: { height: 500 } } }, { coalesceKey: 'height' });
    assert.equal(st.undoDepth(), 2);
    st.undo();
    assert.equal(st.getState().job.material.width, 610);
    st.undo();
    assert.equal(st.getState(), start);
  });
  test('coalescing does not merge across an undo', () => {
    const st = createStore();
    st.dispatch({ type: 'job/update', patch: { safeZ: 11 } }, { coalesceKey: 'z' });
    st.dispatch({ type: 'job/update', patch: { safeZ: 12 } }, { coalesceKey: 'z' });
    st.undo();
    st.dispatch({ type: 'job/update', patch: { safeZ: 13 } }, { coalesceKey: 'z' });
    assert.equal(st.undoDepth(), 1);
    st.undo();
    assert.equal(st.getState().job.safeZ, 10);
  });
});

suite('state: subscriptions, dirty flag, load', () => {
  test('subscribers hear dispatch / undo / redo / load and can unsubscribe', () => {
    const st = createStore();
    const seen = [];
    const off = st.subscribe((s, info) => seen.push(info.type));
    st.dispatch({ type: 'project/rename', name: 'x' });
    st.undo();
    st.redo();
    st.load(defaultState());
    off();
    st.dispatch({ type: 'project/rename', name: 'y' });
    assert.deepEqual(seen, ['dispatch', 'undo', 'redo', 'load']);
  });
  test('a throwing subscriber does not break the store or other subscribers', () => {
    const errors = [];
    const st = createStore({ onListenerError: (e) => errors.push(e.message) });
    let heard = 0;
    st.subscribe(() => { throw new Error('boom'); });
    st.subscribe(() => { heard++; });
    st.dispatch({ type: 'project/rename', name: 'x' });
    assert.equal(heard, 1);
    assert.deepEqual(errors, ['boom']);
    assert.equal(st.getState().projectName, 'x');
  });
  test('dirty flag follows the saved state, including undo back to it', () => {
    const st = createStore();
    assert.equal(st.isDirty(), false);
    st.dispatch({ type: 'project/rename', name: 'x' });
    assert.equal(st.isDirty(), true);
    st.markSaved();
    assert.equal(st.isDirty(), false);
    st.dispatch({ type: 'project/rename', name: 'y' });
    assert.equal(st.isDirty(), true);
    st.undo();
    assert.equal(st.isDirty(), false);
  });
  test('load replaces state, clears history, marks clean', () => {
    const st = createStore();
    st.dispatch(add());
    const other = { ...defaultState('in'), projectName: 'Loaded' };
    st.load(other);
    assert.equal(st.getState().projectName, 'Loaded');
    assert.equal(st.canUndo(), false);
    assert.equal(st.canRedo(), false);
    assert.equal(st.isDirty(), false);
  });
  test('load of invalid state throws and keeps the current state and history', () => {
    const st = createStore();
    st.dispatch(add());
    const before = st.getState();
    assert.throws(() => st.load({ ...defaultState(), nextId: 0 }), ValidationError);
    assert.throws(() => st.load(null), ValidationError);
    assert.equal(st.getState(), before);
    assert.equal(st.undoDepth(), 1);
  });
  test('shape ids must stay below nextId (prevents id collisions after load)', () => {
    const s = { ...defaultState(), shapes: [rawShape('s5', 'x', [rect(0, 0, 1, 1)])], nextId: 3 };
    assert.equal(validateState(s).ok, false);
    assert.equal(validateState({ ...s, nextId: 6 }).ok, true);
    const dup = { ...defaultState(), shapes: [rawShape('a', 'x', [rect(0, 0, 1, 1)]), rawShape('a', 'y', [rect(0, 0, 1, 1)])], nextId: 2 };
    assert.equal(validateState(dup).ok, false);
  });
  test('sanitizeState copies deeply, drops unknown keys and turns -0 into 0', () => {
    const input = { ...defaultState(), evil: 1, shapes: [{ ...rawShape('s1', 'x', [[{ x: -0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }]]), extra: true }], nextId: 2 };
    input.shapes[0].subpaths[0].nodes[0].z = 1;
    const clean = sanitizeState(input);
    assert.equal('evil' in clean, false);
    assert.equal('extra' in clean.shapes[0], false);
    assert.equal('z' in clean.shapes[0].subpaths[0].nodes[0], false);
    assert.ok(Object.is(clean.shapes[0].subpaths[0].nodes[0].x, 0));
    assert.ok(Object.is(clean.shapes[0].rings[0][0].x, 0));
    input.shapes[0].subpaths[0].nodes[1].x = 99;
    assert.equal(clean.shapes[0].subpaths[0].nodes[1].x, 1, 'no aliasing with the input');
    assert.equal(clean.shapes[0].rings[0][1].x, 1);
  });
});

suite('state: performance', () => {
  test('200 steps on a project with 20 large shapes stay fast (structural sharing)', () => {
    const st = createStore();
    for (let i = 0; i < 20; i++) st.dispatch(add(`c${i}`, [circle(i * 10, 0, 4, 2000)]));
    const t0 = Date.now();
    for (let i = 1; i <= 200; i++) st.dispatch({ type: 'job/update', patch: { safeZ: 10 + i / 1000 } });
    assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
    for (let i = 0; i < 200; i++) st.undo();
    assert.equal(st.getState().shapes.length, 20);
  });
});
