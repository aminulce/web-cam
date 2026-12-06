import { suite, test, assert } from './harness.js';
import { area, rng } from './helpers.js';
import { traceBitmap, otsuThreshold, luminance, TRACE_MAX_SIDE } from '../io/trace.js';
import { flattenSubpath } from '../design/flatten.js';

const mk = (w, h, f) => { const d = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = f(x, y); const g = typeof v === 'number' ? v : (v ? 0 : 255); const i = (y * w + x) * 4; d[i] = d[i + 1] = d[i + 2] = g; d[i + 3] = 255; } return { width: w, height: h, data: d }; };
const rings = (r) => r.shapes.flatMap((s) => s.subpaths.map((p) => flattenSubpath(p, 0.01)));
const signed = (r) => area(rings(r));
const px1 = (o = {}) => ({ minArea: 0, simplify: 0, ...o }); // 1 pixel = 1 mm when targetWidth = width
const fails = (fn, re) => { try { fn(); } catch (e) { assert.equal(e.name, 'ImportError'); if (re) assert.ok(re.test(e.message), e.message); return; } throw new Error('expected ImportError'); };
const total = (r) => r.shapes.reduce((a, s) => a + s.subpaths.reduce((b, p) => b + p.nodes.length, 0), 0);

suite('trace: geometry', () => {
  test('filled rectangle becomes exactly 4 corners and exact area', () => {
    const r = traceBitmap(mk(20, 20, (x, y) => x >= 5 && x < 15 && y >= 3 && y < 9), px1({ targetWidth: 20 }));
    assert.equal(total(r), 4); assert.approx(signed(r), 60, 1e-9);
    assert.approx(r.stats.bounds.minX, 0, 1e-9); // placed at the origin
    assert.approx(r.stats.width, 10, 1e-9); assert.approx(r.stats.height, 6, 1e-9);
  });
  test('y axis is flipped: ink at the image top ends up at the top', () => {
    const r = traceBitmap(mk(10, 10, (x, y) => y < 2), px1({ targetWidth: 10, place: 'keep' }));
    assert.approx(r.stats.bounds.minY, 8, 1e-9); assert.approx(r.stats.bounds.maxY, 10, 1e-9);
  });
  test('ring: outer loop plus a hole, area is correct', () => {
    const r = traceBitmap(mk(40, 40, (x, y) => { const d = Math.hypot(x - 19.5, y - 19.5); return d < 15 && d > 7; }), px1({ targetWidth: 40 }));
    assert.equal(r.shapes[0].subpaths.length, 2); assert.equal(r.shapes[0].fill, 'evenodd');
    const expected = mk(40, 40, (x, y) => { const d = Math.hypot(x - 19.5, y - 19.5); return d < 15 && d > 7; }).data.filter((v, i) => i % 4 === 0 && v === 0).length;
    assert.approx(signed(r), expected, 1e-9);
    assert.approx(expected, Math.PI * (225 - 49), expected * 0.03);
  });
  test('exact oracle: signed area equals ink pixel count for random bitmaps', () => {
    const rand = rng(99);
    for (let n = 0; n < 40; n++) {
      const w = rand.int(1, 24); const h = rand.int(1, 24); const dens = rand.range(0.1, 0.9);
      const bm = mk(w, h, () => rand() < dens);
      let ink = 0; for (let i = 0; i < w * h; i++) if (bm.data[i * 4] === 0) ink++;
      if (!ink) continue;
      const r = traceBitmap(bm, px1({ targetWidth: w }));
      assert.approx(signed(r), ink, 1e-6, `bitmap ${n} (${w}x${h}, ${ink} ink)`);
    }
  });
  test('checkerboard (saddle points) separates diagonal pixels', () => {
    const r = traceBitmap(mk(4, 4, (x, y) => (x + y) % 2 === 0), px1({ targetWidth: 4 }));
    assert.equal(r.shapes[0].subpaths.length, 8); assert.approx(signed(r), 8, 1e-9);
  });
  test('single pixel, all-ink image', () => {
    const one = traceBitmap(mk(1, 1, () => true), px1({ targetWidth: 1 }));
    assert.equal(total(one), 4);
    const all = traceBitmap(mk(8, 8, () => true), px1({ targetWidth: 8 }));
    assert.equal(total(all), 4); assert.ok(all.warnings.some((w) => /Every pixel/.test(w)));
  });
  test('two touching blobs and nested island inside a hole', () => {
    const r = traceBitmap(mk(30, 30, (x, y) => (x < 30 && y < 30 && ((x > 2 && x < 27 && y > 2 && y < 27) && !(x > 6 && x < 23 && y > 6 && y < 23))) || (x > 12 && x < 17 && y > 12 && y < 17)), px1({ targetWidth: 30 }));
    assert.equal(r.shapes[0].subpaths.length, 3);
  });
});

suite('trace: controls', () => {
  const grad = mk(64, 8, (x) => x * 4); // 0..252 left to right
  test('threshold grows the traced area monotonically', () => {
    let last = -1;
    for (const t of [32, 64, 128, 192, 250]) { const r = traceBitmap(grad, px1({ threshold: t, targetWidth: 64 })); const a = signed(r); assert.ok(a > last, `t=${t} area ${a} <= ${last}`); last = a; }
  });
  test('threshold boundary is exact: pixel < threshold is ink', () => {
    const r = traceBitmap(mk(10, 1, (x) => x * 10), px1({ threshold: 35, targetWidth: 10 }));
    assert.approx(signed(r), 4, 1e-9); // lum 0,10,20,30 are < 35
  });
  test('invert flips ink and background', () => {
    const bm = mk(10, 10, (x, y) => x < 4);
    assert.approx(signed(traceBitmap(bm, px1({ targetWidth: 10 }))), 40, 1e-9);
    assert.approx(signed(traceBitmap(bm, px1({ invert: true, targetWidth: 10 }))), 60, 1e-9);
  });
  test('speckle removal drops small blobs but keeps big ones', () => {
    const bm = mk(30, 30, (x, y) => (x > 10 && x < 20 && y > 10 && y < 20) || (x === 2 && y === 2) || (x === 27 && y === 3));
    assert.equal(traceBitmap(bm, px1({ targetWidth: 30 })).shapes[0].subpaths.length, 3);
    const r = traceBitmap(bm, { minArea: 4, simplify: 0, targetWidth: 30 });
    assert.equal(r.shapes[0].subpaths.length, 1); assert.ok(r.warnings.some((w) => /2 speckle/.test(w)));
  });
  test('small holes are removed as speckles too', () => {
    const bm = mk(20, 20, (x, y) => !(x === 10 && y === 10));
    assert.equal(traceBitmap(bm, { minArea: 4, simplify: 0, targetWidth: 20 }).shapes[0].subpaths.length, 1);
  });
  test('simplify cuts nodes and stays within tolerance', () => {
    const bm = mk(120, 120, (x, y) => Math.hypot(x - 60, y - 60) < 50);
    const raw = traceBitmap(bm, px1({ targetWidth: 120 })); const sm = traceBitmap(bm, { minArea: 0, simplify: 1, targetWidth: 120 });
    assert.ok(total(sm) < total(raw) / 4, `${total(sm)} vs ${total(raw)}`);
    assert.ok(total(sm) >= 8);
    assert.approx(signed(sm), signed(raw), signed(raw) * 0.02);
  });
  test('Otsu finds the gap between two grey populations', () => {
    const rand = rng(5);
    const bm = mk(100, 100, (x) => (x < 50 ? 40 + Math.floor(rand() * 30) : 180 + Math.floor(rand() * 40)));
    const t = otsuThreshold(bm); assert.ok(t >= 70 && t <= 180, `otsu ${t}`);
    assert.approx(signed(traceBitmap(bm, px1({ threshold: t, targetWidth: 100 }))), 5000, 1e-9);
  });
  test('transparent pixels count as white', () => {
    const bm = mk(10, 10, () => false); for (let i = 0; i < 100; i++) { bm.data[i * 4] = bm.data[i * 4 + 1] = bm.data[i * 4 + 2] = 0; bm.data[i * 4 + 3] = i < 50 ? 255 : 0; }
    assert.equal(luminance(bm)[99], 255); assert.equal(luminance(bm)[0], 0);
  });
});

suite('trace: scaling and units', () => {
  test('target width in mm and inches', () => {
    const bm = mk(100, 50, (x, y) => x < 100 && y < 50 && x > 0);
    const mm = traceBitmap(bm, { targetWidth: 200, simplify: 0 }); assert.approx(mm.stats.width, 198, 1e-6); assert.approx(mm.stats.height, 100, 1e-6);
    const inch = traceBitmap(bm, { targetWidth: 4, targetUnits: 'in', simplify: 0 }); assert.approx(inch.stats.width, 3.96, 1e-9);
  });
  test('default scale is 96 dpi', () => {
    const r = traceBitmap(mk(96, 96, () => true), px1()); assert.approx(r.stats.width, 25.4, 1e-9);
  });
  test('place center puts the trace mid-material', () => {
    const r = traceBitmap(mk(10, 10, (x, y) => x < 4), px1({ targetWidth: 10, place: 'center', material: { width: 100, height: 60 } }));
    assert.approx((r.stats.bounds.minX + r.stats.bounds.maxX) / 2, 50, 1e-9); assert.approx((r.stats.bounds.minY + r.stats.bounds.maxY) / 2, 30, 1e-9);
  });
});

suite('trace: errors and limits', () => {
  test('nothing to trace', () => {
    fails(() => traceBitmap(mk(10, 10, () => false), {}), /Raise the threshold/);
    fails(() => traceBitmap(mk(10, 10, () => true), { invert: true }), /Lower the threshold/);
  });
  test('only speckles', () => { fails(() => traceBitmap(mk(10, 10, (x, y) => x === 3 && y === 3), { minArea: 5 }), /speckle/); });
  test('bad bitmaps', () => {
    fails(() => traceBitmap(null), /no pixels/);
    fails(() => traceBitmap({ width: 0, height: 5, data: new Uint8Array(0) }), /no pixels/);
    fails(() => traceBitmap({ width: 5, height: 5, data: new Uint8Array(10) }), /incomplete/);
    fails(() => traceBitmap({ width: 2.5, height: 5, data: new Uint8Array(50) }), /no pixels/);
    fails(() => traceBitmap({ width: TRACE_MAX_SIDE + 1, height: 1, data: new Uint8Array((TRACE_MAX_SIDE + 1) * 4) }), /at most/);
  });
  test('bad options', () => {
    const bm = mk(5, 5, () => true);
    fails(() => traceBitmap(bm, { threshold: 300 }), /threshold/); fails(() => traceBitmap(bm, { threshold: NaN }), /threshold/);
    fails(() => traceBitmap(bm, { minArea: -1 }), /speckle/); fails(() => traceBitmap(bm, { simplify: -1 }), /smoothing/);
    fails(() => traceBitmap(bm, { targetWidth: 0 }), /width/); fails(() => traceBitmap(bm, { targetUnits: 'furlong' }), /unit/);
  });
  test('a pathologically detailed image is refused with a helpful message, quickly', () => {
    const t0 = Date.now();
    fails(() => traceBitmap(mk(2000, 2000, (x, y) => (x + y) % 2 === 0), {}), /too much detail/);
    assert.ok(Date.now() - t0 < 10000);
  });
  test('large clean image (2000x2000, many circles) traces in reasonable time', () => {
    const t0 = Date.now();
    const r = traceBitmap(mk(2000, 2000, (x, y) => { const cx = (x % 100) - 50; const cy = (y % 100) - 50; return cx * cx + cy * cy < 1600; }), { targetWidth: 2000 });
    const ms = Date.now() - t0;
    assert.equal(r.shapes[0].subpaths.length, 400);
    assert.ok(ms < 15000, `took ${ms} ms`);
  });
});
