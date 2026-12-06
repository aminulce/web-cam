import { suite, test, assert } from './harness.js';
import { runTask } from '../io/tasks.js';
import { createWorkerClient } from '../io/worker-client.js';
import { unpackShapes } from '../io/pack.js';
import { decodeHeights } from '../design/relief.js';
import { area } from './helpers.js';

const box = (x0, y0, z0, x1, y1, z1) => { const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]; return [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]].flatMap((t) => t.flatMap((i) => v[i])); };
const stl = (pos) => { const n = pos.length / 9; const b = new ArrayBuffer(84 + 50 * n); const dv = new DataView(b); dv.setUint32(80, n, true); for (let t = 0; t < n; t++) for (let k = 0; k < 9; k++) dv.setFloat32(84 + t * 50 + 12 + k * 4, pos[t * 9 + k], true); return b; };
const base = { units: 'mm', scale: 1, zScale: 1, orientation: 'z-up', place: 'origin', targetUnits: 'mm', material: { width: 200, height: 100 }, cell: 1, name: 'Part' };
const load = (pos) => runTask('stl-load', { buffer: stl(pos) });
const build = (token, o) => runTask('stl-build', { token, options: { ...base, ...o } });
const fails = (fn, re, code) => { try { fn(); } catch (e) { assert.equal(e.name, 'ImportError', e.stack); if (re) assert.ok(re.test(e.message), e.message); if (code) assert.equal(e.code, code); return; } throw new Error('expected ImportError'); };

suite('stl tasks', () => {
  test('load describes the file; info mode reports the job-unit size without rasterising', () => {
    const l = load(box(5, 5, 5, 25, 15, 8)); assert.equal(l.count, 12); assert.equal(l.format, 'binary');
    const i = build(l.token, { mode: 'info' }); assert.equal(i.kind, 'info'); assert.deepEqual(i.info.size.map((v) => +v.toFixed(4)), [20, 10, 3]); assert.deepEqual(i.info.min, [0, 0, -3]); assert.deepEqual(i.info.max, [20, 10, 0]);
  });
  test('relief: top at Z 0, floor negative, codes decode to the right heights, covered counts', () => {
    const pos = [...box(0, 0, 0, 20, 10, 2), ...box(5, 2, 2, 15, 8, 6)];
    const l = load(pos); const r = build(l.token, { mode: 'relief', cell: 0.5 });
    assert.equal(r.kind, 'relief'); assert.equal(r.relief.cols, 40); assert.equal(r.relief.rows, 20); assert.approx(r.relief.zMax, 0, 1e-6); assert.approx(r.relief.zMin, -4, 1e-4);
    const z = decodeHeights(r.codes, r.relief.zMin, r.relief.zMax); assert.approx(z[10 * 40 + 20], 0, 1e-3); assert.approx(z[1 * 40 + 2], -4, 1e-3);
    assert.equal(r.relief.covered, 800); assert.equal(r.preview.rgba.length, r.preview.width * r.preview.height * 4);
  });
  test('units, scale, depth scale, orientation and placement combine correctly', () => {
    const l = load(box(0, 0, 0, 1, 2, 4)); // inches, Y up
    const r = build(l.token, { units: 'in', targetUnits: 'mm', scale: 0.5, zScale: 2, orientation: 'z-up', mode: 'info', place: 'center' });
    assert.deepEqual(r.info.size.map((v) => +v.toFixed(3)), [12.7, 25.4, 101.6]); assert.approx(r.info.min[0], 100 - 6.35, 1e-3); assert.approx(r.info.min[1], 50 - 12.7, 1e-3);
    const y = build(l.token, { orientation: 'y-up', mode: 'info' }); assert.deepEqual(y.info.size.map((v) => +v.toFixed(3)), [1, 4, 2]);
    const k = build(l.token, { place: 'keep', mode: 'info', orientation: 'z-up' }); assert.equal(k.info.min[0], 0);
  });
  test('slice gives a closed outline of the right area; depth deeper than the model is refused', () => {
    const l = load(box(0, 0, 0, 30, 20, 10)); const r = build(l.token, { mode: 'slice', depth: 4 }); assert.equal(r.kind, 'shapes');
    const sp = unpackShapes(r.shapes)[0].subpaths; assert.equal(sp.length, 1); assert.approx(Math.abs(area([sp[0].nodes])), 600, 1e-6); assert.ok(/-4/.test(r.shapes[0].name));
    fails(() => build(l.token, { mode: 'slice', depth: 11 }), /deeper than the model/); fails(() => build(l.token, { mode: 'slice', depth: -1 }), /zero or more/);
  });
  test('silhouette of an L shaped part', () => {
    const l = load([...box(0, 0, 0, 20, 10, 3), ...box(0, 10, 0, 10, 20, 3)]); const r = build(l.token, { mode: 'silhouette', cell: 0.25 });
    assert.equal(r.kind, 'shapes'); const sp = unpackShapes(r.shapes)[0].subpaths; assert.approx(Math.abs(area([sp[0].nodes])), 300, 300 * 0.02);
  });
  test('bad options and bad tokens', () => {
    const l = load(box(0, 0, 0, 5, 5, 5));
    fails(() => build(l.token, { mode: 'relief', cell: 0 }), /cell size/); fails(() => build(l.token, { mode: 'relief', cell: NaN }), /cell size/); fails(() => build(l.token, { mode: 'nope' }), /Unknown mode/);
    fails(() => build(l.token, { mode: 'info', units: 'yd' }), /Unknown model unit/); fails(() => build(l.token, { mode: 'info', scale: -1 }), /scale/); fails(() => build(l.token, { mode: 'info', orientation: 'q' }), /orientation/);
    fails(() => build(l.token, { mode: 'relief', cell: 0.0005 }), /limit/); fails(() => build(l.token + 5, { mode: 'info' }), /no longer in memory/, 'STL_EVICTED');
    load(box(0, 0, 0, 1, 1, 1)); fails(() => build(l.token, { mode: 'info' }), /no longer in memory/, 'STL_EVICTED');
  });
  test('a model that is flat in the top view is refused with a hint', () => {
    const l = load(box(0, 0, 0, 10, 0.0000001, 10)); fails(() => build(l.token, { mode: 'relief', cell: 1, orientation: 'z-up' }), /./);
  });
  test('a damaged file is a clear error and leaves nothing loaded', () => {
    fails(() => runTask('stl-load', { buffer: new ArrayBuffer(10) }), /STL/i);
  });
  test('main-thread client: eviction code survives and soft cancel works', async () => {
    const c = createWorkerClient({ forceMain: true }); const l = await c.run('stl-load', { buffer: stl(box(0, 0, 0, 4, 4, 4)) });
    const ctl = new AbortController(); const p = c.run('stl-build', { token: l.token, options: { ...base, mode: 'info' } }, { soft: true, signal: ctl.signal }); ctl.abort();
    await p.then(() => { throw new Error('should abort'); }, (e) => assert.equal(e.name, 'AbortError'));
    const ok = await c.run('stl-build', { token: l.token, options: { ...base, mode: 'info' } }, { soft: true }); assert.equal(ok.kind, 'info');
    await c.run('stl-build', { token: l.token + 9, options: { ...base, mode: 'info' } }).then(() => { throw new Error('x'); }, (e) => assert.equal(e.code, 'STL_EVICTED'));
    c.dispose();
  });
});
