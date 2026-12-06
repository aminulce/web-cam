import { suite, test, assert } from './harness.js';
import { createWorkerClient, TaskError } from '../io/worker-client.js';
import { runTask } from '../io/tasks.js';
import { createStore } from '../state/store.js';
import { unpackShapes, packState } from '../io/pack.js';

const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">${body}</svg>`;
const rejects = async (p, name, re) => { try { await p; } catch (e) { assert.equal(e.name, name, e.message); if (re) assert.ok(re.test(e.message), e.message); return e; } throw new Error('expected rejection'); };
const bmp = (w, h, f) => { const d = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) { const v = f(i % w, Math.floor(i / w)) ? 0 : 255; d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255; } return { width: w, height: h, data: d }; };

/** A stand-in for window.Worker that speaks the same protocol as io/worker/io-worker.js, with failure modes. */
function installFakeWorker(behaviour) {
  const real = globalThis.Worker; const made = [];
  class FakeWorker {
    constructor(url, opts) { this.url = url; this.opts = opts; this.listeners = { message: [], error: [], messageerror: [] }; this.terminated = false; made.push(this); this.mode = behaviour.next ? behaviour.next() : behaviour.mode; setTimeout(() => this.boot(), 0); }
    addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
    emit(t, data) { if (this.terminated) return; for (const f of this.listeners[t] || []) f(t === 'error' ? { preventDefault() {}, message: 'boom' } : { data }); }
    boot() { if (this.mode === 'neverStarts') this.emit('error'); else this.emit('message', { type: 'ready' }); }
    terminate() { this.terminated = true; }
    postMessage(m) {
      setTimeout(() => {
        if (this.terminated) return;
        if (this.mode === 'hang') return;
        if (this.mode === 'crash') { this.emit('error'); return; }
        try { const result = runTask(m.op, m.payload, (v) => this.emit('message', { id: m.id, type: 'progress', value: v })); this.emit('message', { id: m.id, type: 'done', result }); } catch (e) { this.emit('message', { id: m.id, type: 'error', name: e.name, message: e.message }); }
      }, 0);
    }
  }
  globalThis.Worker = FakeWorker;
  return { made, restore() { if (real === undefined) delete globalThis.Worker; else globalThis.Worker = real; } };
}

suite('io worker client: main-thread mode', () => {
  test('runs import, trace and export through the same task code', async () => {
    const c = createWorkerClient({ forceMain: true });
    assert.equal(c.mode, 'main');
    const imp = await c.run('import', { text: svg('<rect width="10" height="10"/>'), filename: 'a.svg', options: {} });
    assert.equal(imp.shapes.length, 1);
    const tr = await c.run('trace', { bitmap: bmp(20, 20, (x, y) => x > 4 && x < 15 && y > 4 && y < 15), options: { targetWidth: 20 } });
    assert.equal(tr.stats.subpaths, 1);
    const ot = await c.run('otsu', { bitmap: bmp(10, 10, (x) => x < 5) });
    assert.ok(ot.threshold >= 1 && ot.threshold <= 255);
    const st = createStore(); st.dispatch({ type: 'shapes/add', shape: unpackShapes(imp.shapes)[0] });
    const ex = await c.run('export', { state: packState(st.getState()).state, format: 'svg', options: {} });
    assert.ok(ex.text.startsWith('<?xml'));
    c.dispose();
  });
  test('user errors keep their name and message; unexpected errors become a generic message', async () => {
    const c = createWorkerClient({ forceMain: true });
    await rejects(c.run('import', { text: '', filename: 'a.svg', options: {} }), 'ImportError', /empty/);
    await rejects(c.run('export', { state: { job: { units: 'mm' }, shapes: [] }, format: 'svg' }), 'ExportError', /nothing to export/);
    const e = await rejects(c.run('import', { text: null, filename: 'a.svg', options: null }), 'ImportError');
    assert.ok(e.message.length > 5);
    const e2 = await rejects(c.run('trace', { bitmap: null, options: {} }), 'ImportError');
    assert.ok(!/TypeError|undefined/.test(e2.message));
    c.dispose();
  });
  test('tasks run in order and progress is reported', async () => {
    const c = createWorkerClient({ forceMain: true }); const order = []; const prog = [];
    let big = 'M0 0'; for (let i = 0; i < 20000; i++) big += `L${i % 90} ${i % 7}`;
    const a = c.run('import', { text: svg(`<path d="${big}"/>`), filename: 'a.svg', options: {} }, { onProgress: (v) => prog.push(v) }).then(() => order.push('a'));
    const b = c.run('import', { text: svg('<rect width="5" height="5"/>'), filename: 'b.svg', options: {} }).then(() => order.push('b'));
    await Promise.all([a, b]); assert.deepEqual(order, ['a', 'b']); assert.ok(prog.length > 0);
    c.dispose();
  });
  test('abort before start rejects with AbortError and later tasks still run', async () => {
    const c = createWorkerClient({ forceMain: true }); const ctl = new AbortController();
    const first = c.run('import', { text: svg('<rect width="5" height="5"/>'), filename: 'a.svg', options: {} });
    const second = c.run('import', { text: svg('<rect width="6" height="6"/>'), filename: 'b.svg', options: {} }, { signal: ctl.signal });
    const third = c.run('import', { text: svg('<rect width="7" height="7"/>'), filename: 'c.svg', options: {} });
    ctl.abort();
    await rejects(second, 'AbortError');
    assert.equal((await first).shapes.length, 1); assert.equal((await third).shapes.length, 1);
    await rejects(c.run('import', { text: 'x', filename: 'a.svg', options: {} }, { signal: ctl.signal }), 'AbortError');
    c.dispose();
  });
  test('dispose rejects pending work and refuses new work', async () => {
    const c = createWorkerClient({ forceMain: true });
    const p = c.run('import', { text: svg('<rect width="5" height="5"/>'), filename: 'a.svg', options: {} }); c.dispose();
    await rejects(p, 'AbortError'); await rejects(c.run('otsu', { bitmap: bmp(2, 2, () => true) }), 'Error', /shut down/);
  });
  test('unknown task name is a clear error', async () => { const c = createWorkerClient({ forceMain: true }); await rejects(c.run('nope', {}), 'ImportError', /Unknown task/); c.dispose(); });
});

suite('io worker client: worker protocol (simulated Worker)', () => {
  test('uses the worker when available and passes results and progress back', async () => {
    const fake = installFakeWorker({ mode: 'ok' });
    try {
      const c = createWorkerClient(); assert.equal(c.mode, 'worker');
      const prog = []; let big = 'M0 0'; for (let i = 0; i < 5000; i++) big += `L${i % 90} ${i % 7}`;
      const r = await c.run('import', { text: svg(`<path d="${big}"/>`), filename: 'a.svg', options: {} }, { onProgress: (v) => prog.push(v) });
      assert.equal(r.shapes.length, 1); assert.equal(fake.made.length, 1); assert.equal(fake.made[0].opts.type, 'module'); assert.equal(c.mode, 'worker');
      assert.ok(prog.length > 0 && prog.every((v) => v >= 0 && v <= 1));
      await rejects(c.run('import', { text: '', filename: 'a.svg', options: {} }), 'ImportError', /empty/);
      assert.equal(fake.made.length, 1, 'the same worker is reused');
      c.dispose(); assert.ok(fake.made[0].terminated);
    } finally { fake.restore(); }
  });
  test('cancelling terminates the worker and the next task gets a fresh one', async () => {
    const fake = installFakeWorker({ next: (() => { let n = 0; return () => (n++ === 0 ? 'hang' : 'ok'); })() });
    try {
      const c = createWorkerClient(); const ctl = new AbortController();
      const stuck = c.run('import', { text: svg('<rect width="5" height="5"/>'), filename: 'a.svg', options: {} }, { signal: ctl.signal });
      await new Promise((r) => setTimeout(r, 10)); ctl.abort();
      await rejects(stuck, 'AbortError'); assert.ok(fake.made[0].terminated);
      const ok = await c.run('import', { text: svg('<rect width="5" height="5"/>'), filename: 'a.svg', options: {} });
      assert.equal(ok.shapes.length, 1); assert.equal(fake.made.length, 2);
      c.dispose();
    } finally { fake.restore(); }
  });
  test('a worker that crashes mid-task gives a readable error and is replaced', async () => {
    const fake = installFakeWorker({ next: (() => { let n = 0; return () => (n++ === 0 ? 'crash' : 'ok'); })() });
    try {
      const c = createWorkerClient();
      const e = await rejects(c.run('import', { text: svg('<rect width="5" height="5"/>'), filename: 'a.svg', options: {} }), 'Error', /stopped unexpectedly/);
      assert.ok(e instanceof TaskError);
      const ok = await c.run('import', { text: svg('<rect width="5" height="5"/>'), filename: 'a.svg', options: {} });
      assert.equal(ok.shapes.length, 1); assert.equal(c.mode, 'worker');
      c.dispose();
    } finally { fake.restore(); }
  });
  test('a worker that cannot start makes the client fall back to the main thread, and the task still completes', async () => {
    const fake = installFakeWorker({ mode: 'neverStarts' });
    try {
      const c = createWorkerClient();
      const r = await c.run('import', { text: svg('<rect width="5" height="5"/>'), filename: 'a.svg', options: {} });
      assert.equal(r.shapes.length, 1); assert.equal(c.mode, 'main');
      c.dispose();
    } finally { fake.restore(); }
  });
  test('a Worker constructor that throws also falls back', async () => {
    const real = globalThis.Worker;
    globalThis.Worker = class { constructor() { throw new Error('blocked by CSP'); } };
    try {
      const c = createWorkerClient();
      const r = await c.run('import', { text: svg('<rect width="5" height="5"/>'), filename: 'a.svg', options: {} });
      assert.equal(r.shapes.length, 1); assert.equal(c.mode, 'main'); c.dispose();
    } finally { if (real === undefined) delete globalThis.Worker; else globalThis.Worker = real; }
  });
});

suite('io pack: typed-array transfer format', () => {
  test('pack/unpack round trips nodes, handles, closed flags and ordering exactly', () => {
    const shapes = [{ name: 'A', kind: 'path', fill: 'evenodd', subpaths: [
      { closed: true, nodes: [{ x: 0, y: 0 }, { x: 1.5, y: -2, a: { x: 1, y: -1 }, b: { x: 2, y: -3 } }, { x: 3, y: 4, a: { x: 2.5, y: 4.5 } }] },
      { closed: false, nodes: [{ x: 5, y: 5, b: { x: 6, y: 6 } }, { x: 7, y: 8 }] }, { closed: false, nodes: [] }] }];
    const back = unpackShapes(packShapesForTest(shapes));
    assert.deepEqual(back, shapes);
  });
  test('unpacking is exact for big inputs and the packed buffers are transferable', async () => {
    const nodes = []; for (let i = 0; i < 100000; i++) nodes.push({ x: Math.sin(i) * 100, y: i * 0.001 });
    const p = packShapesForTest([{ name: 'big', subpaths: [{ closed: false, nodes }] }]);
    assert.equal(p[0].packed.coords.length, 600000); assert.ok(p[0].packed.coords.buffer instanceof ArrayBuffer);
    const back = unpackShapes(p)[0].subpaths[0].nodes; assert.equal(back.length, 100000); assert.deepEqual(back[99999], nodes[99999]);
  });
  test('worker results are packed and match the direct importer', async () => {
    const c = createWorkerClient({ forceMain: true });
    const r = await c.run('import', { text: svg('<rect width="10" height="10"/><circle cx="30" cy="30" r="5"/>'), filename: 'a.svg', options: {} });
    assert.ok(r.shapes.every((s) => s.packed && !s.subpaths));
    const { importDrawing } = await import('../io/import/index.js');
    const direct = importDrawing(svg('<rect width="10" height="10"/><circle cx="30" cy="30" r="5"/>'), 'a.svg', {});
    assert.deepEqual(unpackShapes(r.shapes), direct.shapes); c.dispose();
  });
});
import { packShapes as packShapesForTest } from '../io/pack.js';
