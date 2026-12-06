import { suite, test, assert } from './harness.js';
import { createStore } from '../state/store.js';
import { defaultState, validateState, sanitizeState } from '../state/schema.js';
import { serializeProject, parseProject } from '../io/project-file.js';
import { createAutosave, createMemoryStorage, loadAutosave } from '../io/autosave.js';
import { codesToBase64 } from '../design/relief.js';

const rec = (o = {}) => ({ name: 'Model', source: 'a.stl', cols: 4, rows: 3, cell: 0.5, x: 1, y: 2, zMin: -5, zMax: 0, data: codesToBase64(new Uint16Array(12).map((_, i) => i * 5000)), ...o });
const mk = () => createStore(defaultState('mm'));

suite('state: 3D models (reliefs)', () => {
  test('add gives id m<nextId>, advances nextId, and undo/redo restore exactly', () => {
    const st = mk(); const before = st.getState();
    assert.ok(st.tryDispatch({ type: 'reliefs/add', relief: rec() }).ok);
    const s = st.getState(); assert.equal(s.reliefs.length, 1); assert.equal(s.reliefs[0].id, 'm1'); assert.equal(s.nextId, 2);
    st.undo(); assert.equal(st.getState(), before); st.redo(); assert.equal(st.getState(), s);
    assert.ok(Object.isFrozen(st.getState().reliefs[0]));
  });
  test('update renames and moves; no-op returns same state; bad values rejected', () => {
    const st = mk(); st.dispatch({ type: 'reliefs/add', relief: rec() });
    assert.ok(st.tryDispatch({ type: 'reliefs/update', id: 'm1', name: 'Top', x: 10, y: -3 }).ok);
    const r = st.getState().reliefs[0]; assert.equal(r.name, 'Top'); assert.equal(r.x, 10); assert.equal(r.y, -3);
    const s = st.getState(); st.tryDispatch({ type: 'reliefs/update', id: 'm1', x: 10 }); assert.equal(st.getState(), s);
    for (const bad of [{ x: NaN }, { x: 1e99 }, { name: '' }, { name: 'a'.repeat(300) }, {}, { x: '5' }]) assert.ok(!st.tryDispatch({ type: 'reliefs/update', id: 'm1', ...bad }).ok, JSON.stringify(bad));
    assert.ok(!st.tryDispatch({ type: 'reliefs/update', id: 'm9', x: 1 }).ok);
  });
  test('remove: unknown id rejected, known removed, undo brings it back', () => {
    const st = mk(); st.dispatch({ type: 'reliefs/add', relief: rec() });
    assert.ok(!st.tryDispatch({ type: 'reliefs/remove', ids: ['nope'] }).ok); assert.ok(st.tryDispatch({ type: 'reliefs/remove', ids: ['m1'] }).ok);
    assert.equal(st.getState().reliefs.length, 0); st.undo(); assert.equal(st.getState().reliefs.length, 1);
  });
  test('add validation: wrong data length, bad base64, NaN, zMin > zMax, huge grid, zero cell', () => {
    const st = mk();
    for (const bad of [{ data: 'AAAA' }, { data: '!!!!' }, { cell: NaN }, { cell: 0 }, { cell: -1 }, { zMin: 1, zMax: 0 }, { cols: 9000, rows: 1 }, { cols: 5000, rows: 5000 }, { cols: 1.5 }, { name: ' ' }, { x: Infinity }]) {
      const r = st.tryDispatch({ type: 'reliefs/add', relief: rec(bad) }); assert.ok(!r.ok, JSON.stringify(bad)); assert.equal(st.getState().reliefs.length, 0);
    }
    assert.ok(!st.tryDispatch({ type: 'reliefs/add', relief: null }).ok);
  });
  test('unit change converts model dimensions and heights', () => {
    const st = mk(); st.dispatch({ type: 'reliefs/add', relief: rec({ cell: 2.54, x: 25.4, y: 0, zMin: -12.7, zMax: 0 }) });
    st.dispatch({ type: 'job/setUnits', units: 'in' }); const r = st.getState().reliefs[0];
    assert.approx(r.cell, 0.1, 1e-9); assert.approx(r.x, 1, 1e-9); assert.approx(r.zMin, -0.5, 1e-9);
  });
  test('project JSON round trip keeps models bit-identical', () => {
    const st = mk(); st.dispatch({ type: 'reliefs/add', relief: rec() }); st.dispatch({ type: 'reliefs/add', relief: rec({ name: 'Second', x: -4 }) });
    const { state } = parseProject(serializeProject(st.getState())); assert.deepEqual(state.reliefs, st.getState().reliefs); assert.equal(state.nextId, 3);
  });
  test('v3 files load with an empty model list; corrupt model data is rejected clearly', () => {
    const doc = JSON.parse(serializeProject(mk().getState())); doc.schemaVersion = 3; doc.state.schemaVersion = 3; delete doc.state.reliefs;
    const { state } = parseProject(JSON.stringify(doc)); assert.equal(state.schemaVersion, 4); assert.deepEqual(state.reliefs, []);
    const st = mk(); st.dispatch({ type: 'reliefs/add', relief: rec() }); const d2 = JSON.parse(serializeProject(st.getState())); d2.state.reliefs[0].data = 'AAAA';
    assert.throws(() => parseProject(JSON.stringify(d2)), /length does not match/);
    const d3 = JSON.parse(serializeProject(st.getState())); d3.state.reliefs = 'x'; assert.throws(() => parseProject(JSON.stringify(d3)));
    const s = JSON.parse(JSON.stringify(st.getState())); s.reliefs[1] = { ...s.reliefs[0] }; assert.ok(!validateState(s).ok, 'duplicate id');
    s.reliefs = [{ ...s.reliefs[0], id: 'm7' }]; assert.ok(!validateState(s).ok, 'id above nextId');
  });
  test('unknown keys on a model are dropped', () => { const st = mk(); st.dispatch({ type: 'reliefs/add', relief: { ...rec(), evil: 1 } }); assert.equal('evil' in st.getState().reliefs[0], false); });
  test('autosave falls back to saving the drawing without models when storage is full', () => {
    const st = mk(); st.dispatch({ type: 'shapes/add', shape: { name: 'Box', rings: [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]] } }); st.dispatch({ type: 'reliefs/add', relief: rec() });
    const mem = createMemoryStorage(); const real = mem.setItem; mem.setItem = (k, v) => { if (v.length > 2500) throw new Error('QuotaExceededError'); real(k, v); };
    let status = null; const timers = []; const a = createAutosave({ store: st, storage: mem, setTimer: (f) => { timers.push(f); return timers.length; }, clearTimer: () => {}, onStatus: (s) => { status = s; } });
    st.dispatch({ type: 'reliefs/update', id: 'm2', x: 3 });
    // make the full project exceed the limit
    st.dispatch({ type: 'reliefs/add', relief: rec({ cols: 60, rows: 60, data: codesToBase64(new Uint16Array(3600)) }) });
    a.flush(); assert.equal(status.ok, false); assert.ok(/3D models/.test(status.error)); const l = loadAutosave(mem); assert.equal(l.state.reliefs.length, 0); assert.ok(l.state.shapes.length >= 1);
    a.dispose();
  });
});
