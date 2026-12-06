import { suite, test, assert } from './harness.js';
import { rect, circle, fakeTimers } from './helpers.js';
import { createStore } from '../state/store.js';
import { defaultState } from '../state/schema.js';
import { serializeProject, parseProject, ProjectFileError, FILE_FORMAT } from '../io/project-file.js';
import { createAutosave, loadAutosave, createMemoryStorage, getStorage, AUTOSAVE_KEY, CORRUPT_SUFFIX } from '../io/autosave.js';

function richState() {
  const st = createStore();
  st.dispatch({ type: 'job/update', patch: { material: { width: 812.5, height: 401.125, thickness: 18.9 }, zeroPosition: 'center', zZero: 'machine-bed', safeZ: 25.4 } });
  st.dispatch({ type: 'project/rename', name: 'Café – 木工 "quote" \\ slash' });
  st.dispatch({ type: 'shapes/add', shapes: [
    { name: 'floats', rings: [[{ x: 0.1 + 0.2, y: 1 / 3 }, { x: 1e-7, y: -2.5e-6 }, { x: 8000.123456789, y: -7999.987654321 }, { x: 5e-324, y: 0 }]] },
    { name: 'donut', rings: [circle(100, 100, 50, 90), circle(100, 100, 20, 45).reverse()] },
    { name: 'negzero', rings: [[{ x: -0, y: -0 }, { x: 1, y: -0 }, { x: 1, y: 1 }]] },
  ] });
  return st.getState();
}

suite('io: project file round trip', () => {
  test('serialise -> parse reproduces the state exactly (floats, unicode, holes, -0)', () => {
    const s = richState();
    const back = parseProject(serializeProject(s)).state;
    assert.deepEqual(back, s);
    assert.ok(Object.isFrozen(back));
  });
  test('pretty and compact output both round-trip; savedAt is carried', () => {
    const s = richState();
    for (const pretty of [false, true]) {
      const r = parseProject(serializeProject(s, { pretty, savedAt: 1234567 }));
      assert.deepEqual(r.state, s);
      assert.equal(r.savedAt, 1234567);
    }
    assert.equal(parseProject(serializeProject(s)).savedAt, null);
  });
  test('inch project round-trips', () => {
    const st = createStore({ initialState: defaultState('in') });
    st.dispatch({ type: 'shapes/add', shape: { name: 'r', rings: [rect(0.125, 0.0625, 3.5, 2.25)] } });
    assert.deepEqual(parseProject(serializeProject(st.getState())).state, st.getState());
  });
  test('large project (100k points) round-trips', () => {
    const st = createStore();
    for (let i = 0; i < 20; i++) st.dispatch({ type: 'shapes/add', shape: { name: `c${i}`, rings: [circle(i * 10, 0, 4, 5000)] } });
    const text = serializeProject(st.getState());
    assert.deepEqual(parseProject(text).state, st.getState());
  });
  test('round trip through a store: save, load into a fresh store, history empty, not dirty', () => {
    const s = richState();
    const fresh = createStore();
    fresh.load(parseProject(serializeProject(s)).state);
    assert.deepEqual(fresh.getState(), s);
    assert.equal(fresh.canUndo(), false);
    assert.equal(fresh.isDirty(), false);
  });
  test('save -> load -> modify -> undo works from the loaded state', () => {
    const st = createStore();
    st.load(parseProject(serializeProject(richState())).state);
    const loaded = st.getState();
    st.dispatch({ type: 'shapes/remove', ids: ['s1'] });
    st.undo();
    assert.equal(st.getState(), loaded);
  });
});

suite('io: rejecting bad files', () => {
  const good = () => JSON.parse(serializeProject(richState()));
  const bad = (doc) => assert.throws(() => parseProject(typeof doc === 'string' ? doc : JSON.stringify(doc)), ProjectFileError);

  test('empty, whitespace, non-string, truncated and non-JSON input', () => {
    for (const t of ['', '   \n', 'not json', '{"format":', '[]', 'null', '42']) bad(t);
    assert.throws(() => parseProject(null), ProjectFileError);
    assert.throws(() => parseProject(undefined), ProjectFileError);
    assert.throws(() => parseProject(serializeProject(richState()).slice(0, 200)), /not valid JSON/);
  });
  test('wrong format marker and bad schema versions', () => {
    bad({ ...good(), format: 'other' });
    bad({ ...good(), schemaVersion: 0 });
    bad({ ...good(), schemaVersion: 1.5 });
    bad({ ...good(), schemaVersion: '1' });
    const err = assert.throws(() => parseProject(JSON.stringify({ ...good(), schemaVersion: 99 })), ProjectFileError);
    assert.ok(/newer version/.test(err.message));
  });
  test('missing or malformed state', () => {
    const d = good();
    delete d.state;
    bad(d);
    bad({ ...good(), state: [] });
    bad({ ...good(), state: 'x' });
  });
  test('invalid numbers inside a valid-looking file are rejected with details', () => {
    const mut = (fn) => { const d = good(); fn(d.state); return d; };
    bad(mut((s) => { s.job.material.width = -5; }));
    bad(mut((s) => { s.job.material.width = 0; }));
    bad(mut((s) => { s.job.material.width = null; })); // JSON turns NaN into null
    bad(mut((s) => { s.job.safeZ = '10'; }));
    bad(mut((s) => { s.job.units = 'furlongs'; }));
    bad(mut((s) => { s.shapes[0].subpaths[0].nodes[0].x = null; }));
    bad(mut((s) => { s.shapes[0].subpaths[0].nodes[0].x = 1e12; }));
    bad(mut((s) => { s.shapes[0].subpaths[0].nodes = s.shapes[0].subpaths[0].nodes.slice(0, 2); }));
    bad(mut((s) => { s.shapes[1].id = s.shapes[0].id; }));
    bad(mut((s) => { s.nextId = 1; }));
    const err = assert.throws(() => parseProject(JSON.stringify(mut((s) => { s.job.material.width = -5; s.job.safeZ = -1; }))), ProjectFileError);
    assert.equal(err.errors.length, 2);
    assert.ok(err.errors.some((e) => e.field === 'job.material.width'));
  });
  test('the bare 1e999 literal (parses to Infinity) is rejected', () => {
    const text = serializeProject(richState()).replace(/"safeZ":25.4/, '"safeZ":1e999');
    assert.throws(() => parseProject(text), ProjectFileError);
  });
  test('unknown keys are dropped and __proto__ keys cannot pollute', () => {
    const text = serializeProject(richState()).replace('"state":{', '"state":{"__proto__":{"polluted":true},"extra":1,');
    const { state } = parseProject(text);
    assert.equal('extra' in state, false);
    assert.equal({}.polluted, undefined);
    assert.equal(Object.getPrototypeOf(state), Object.prototype);
  });
});

function memStorageWith(failures = {}) {
  const base = createMemoryStorage();
  return {
    ...base,
    getItem: (k) => { if (failures.get) throw new Error('read blocked'); return base.getItem(k); },
    setItem: (k, v) => { if (failures.set && failures.set(k, v)) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; } base.setItem(k, v); },
    removeItem: (k) => base.removeItem(k),
    _base: base,
  };
}

suite('io: autosave', () => {
  test('writes are debounced into a single save after the quiet period', () => {
    const t = fakeTimers();
    const storage = createMemoryStorage();
    const store = createStore();
    const as = createAutosave({ store, storage, delayMs: 500, setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now });
    for (let i = 0; i < 5; i++) { store.dispatch({ type: 'project/rename', name: `n${i}` }); t.advance(100); }
    assert.equal(storage.getItem(AUTOSAVE_KEY), null, 'nothing written while still typing');
    assert.ok(as.hasPending());
    t.advance(500);
    const rec = parseProject(storage.getItem(AUTOSAVE_KEY));
    assert.equal(rec.state.projectName, 'n4');
    assert.equal(rec.savedAt, t.now());
    assert.equal(as.hasPending(), false);
    assert.equal(as.status().ok, true);
  });
  test('flush writes immediately and cancels the timer', () => {
    const t = fakeTimers();
    const storage = createMemoryStorage();
    const store = createStore();
    const as = createAutosave({ store, storage, setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now });
    store.dispatch({ type: 'project/rename', name: 'now' });
    as.flush();
    assert.equal(parseProject(storage.getItem(AUTOSAVE_KEY)).state.projectName, 'now');
    assert.equal(t.pendingCount(), 0);
    assert.equal(as.flush().ok, true); // nothing pending: harmless
  });
  test('undo and redo are autosaved too', () => {
    const t = fakeTimers();
    const storage = createMemoryStorage();
    const store = createStore();
    const as = createAutosave({ store, storage, setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now });
    store.dispatch({ type: 'project/rename', name: 'a' });
    store.dispatch({ type: 'project/rename', name: 'b' });
    store.undo();
    as.flush();
    assert.equal(parseProject(storage.getItem(AUTOSAVE_KEY)).state.projectName, 'a');
  });
  test('quota errors are reported, do not throw, and saving recovers later', () => {
    const t = fakeTimers();
    let full = true;
    const storage = memStorageWith({ set: (k) => full && k === AUTOSAVE_KEY });
    const store = createStore();
    const statuses = [];
    const as = createAutosave({ store, storage, setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now, onStatus: (s) => statuses.push(s) });
    store.dispatch({ type: 'project/rename', name: 'a' });
    t.advance(1000);
    assert.equal(as.status().ok, false);
    assert.ok(/Autosave failed/.test(as.status().error));
    assert.equal(statuses.at(-1).ok, false);
    full = false;
    store.dispatch({ type: 'project/rename', name: 'b' });
    t.advance(1000);
    assert.equal(as.status().ok, true);
    assert.equal(parseProject(storage._base.getItem(AUTOSAVE_KEY)).state.projectName, 'b');
  });
  test('a full storage retries after dropping the old corrupt-backup', () => {
    const t = fakeTimers();
    const base = createMemoryStorage();
    base.setItem(AUTOSAVE_KEY + CORRUPT_SUFFIX, 'x'.repeat(10));
    const storage = { ...base, setItem: (k, v) => { if (k === AUTOSAVE_KEY && base.getItem(AUTOSAVE_KEY + CORRUPT_SUFFIX) !== null) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; } base.setItem(k, v); }, removeItem: (k) => base.removeItem(k), getItem: (k) => base.getItem(k) };
    const store = createStore();
    const as = createAutosave({ store, storage, setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now });
    store.dispatch({ type: 'project/rename', name: 'a' });
    assert.equal(as.flush().ok, true);
    assert.equal(base.getItem(AUTOSAVE_KEY + CORRUPT_SUFFIX), null);
  });
  test('a throwing status callback cannot break saving', () => {
    const t = fakeTimers();
    const storage = createMemoryStorage();
    const store = createStore();
    createAutosave({ store, storage, setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now, onStatus: () => { throw new Error('ui bug'); } });
    store.dispatch({ type: 'project/rename', name: 'a' });
    t.advance(1000);
    assert.equal(parseProject(storage.getItem(AUTOSAVE_KEY)).state.projectName, 'a');
  });
  test('dispose stops saving; clear removes the record', () => {
    const t = fakeTimers();
    const storage = createMemoryStorage();
    const store = createStore();
    const as = createAutosave({ store, storage, setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now });
    store.dispatch({ type: 'project/rename', name: 'a' });
    as.dispose();
    t.advance(5000);
    assert.equal(storage.getItem(AUTOSAVE_KEY), null);
    const as2 = createAutosave({ store, storage, setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now });
    store.dispatch({ type: 'project/rename', name: 'b' });
    as2.flush();
    assert.ok(storage.getItem(AUTOSAVE_KEY));
    as2.clear();
    assert.equal(storage.getItem(AUTOSAVE_KEY), null);
  });
  test('session restore: autosave -> new store has identical state', () => {
    const t = fakeTimers();
    const storage = createMemoryStorage();
    const s1 = createStore();
    const as = createAutosave({ store: s1, storage, setTimer: t.setTimer, clearTimer: t.clearTimer, now: t.now });
    s1.load(richState());
    as.flush();
    const loaded = loadAutosave(storage);
    assert.ok(loaded.state);
    const s2 = createStore();
    s2.load(loaded.state);
    assert.deepEqual(s2.getState(), richState());
  });
  test('nothing stored -> null', () => {
    assert.equal(loadAutosave(createMemoryStorage()), null);
  });
  test('corrupt autosave is moved aside and reported, never thrown', () => {
    for (const junk of ['{oops', JSON.stringify({ format: FILE_FORMAT, schemaVersion: 1, state: { nope: true } }), JSON.stringify({ format: 'x' })]) {
      const storage = createMemoryStorage();
      storage.setItem(AUTOSAVE_KEY, junk);
      const r = loadAutosave(storage);
      assert.equal(r.state, null);
      assert.ok(r.error.length > 0);
      assert.equal(storage.getItem(AUTOSAVE_KEY), null);
      assert.equal(storage.getItem(AUTOSAVE_KEY + CORRUPT_SUFFIX), junk);
    }
  });
  test('unreadable storage is reported, not thrown', () => {
    const r = loadAutosave(memStorageWith({ get: true }));
    assert.equal(r.state, null);
    assert.ok(/not readable/.test(r.error));
  });
  test('getStorage falls back to memory when localStorage is missing or throws', () => {
    assert.equal(getStorage({}).persistent, false);
    const hostile = { get localStorage() { throw new Error('SecurityError'); } };
    const f = getStorage(hostile);
    assert.equal(f.persistent, false);
    f.storage.setItem('a', '1');
    assert.equal(f.storage.getItem('a'), '1');
    const full = { localStorage: { setItem() { throw new Error('quota'); }, removeItem() {}, getItem() { return null; } } };
    assert.equal(getStorage(full).persistent, false);
    const ok = getStorage({ localStorage: createMemoryStorage() });
    assert.equal(ok.persistent, true);
  });
});
