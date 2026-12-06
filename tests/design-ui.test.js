import { suite, test, assert } from './harness.js';
import { createView, zoomAt, rotateAt, panBy, fitBounds, visibleBounds, niceStep, gridStep, worldPerPixel } from '../design/view.js';
import { hitShape, marqueeSelect, hitNode, hitHandle, hitSegment, shapeBounds, boxHandles, hitBoxHandle, distanceToOutline, unionBounds } from '../design/hit.js';
import { snapPoint, constrainAngle, snapAngle } from '../design/snap.js';
import { unitsOf, alignItems, distributeItems, gridArrayItems, circularArrayItems } from '../design/arrange.js';
import { createStore } from '../state/store.js';
import { rectSubpaths, circleSubpaths } from '../design/builders.js';
import { apply } from '../design/matrix.js';

const mk = (name, sp, extra = {}) => ({ name, kind: 'path', subpaths: sp, ...extra });
const rect = (n, x0, y0, x1, y1, extra) => mk(n, rectSubpaths(x0, y0, x1, y1), extra);
const storeWith = (...defs) => { const st = createStore(); defs.forEach((d) => st.dispatch({ type: 'shapes/add', shape: d })); return st; };

suite('view transform', () => {
  test('world/screen round trip with rotation, zoom and pan', () => {
    let v = createView({ scale: 3, rot: 0.7, tx: 120, ty: -40 });
    for (const [x, y] of [[0, 0], [10, -5], [-300.5, 77]]) {
      const [sx, sy] = v.toScreen(x, y); const [wx, wy] = v.toWorld(sx, sy);
      assert.approx(wx, x, 1e-9); assert.approx(wy, y, 1e-9);
    }
    v = createView({ scale: 2 });
    assert.deepEqual(v.toScreen(1, 1).map((n) => n + 0), [2, -2], 'y is flipped');
  });
  test('zoomAt keeps the point under the cursor fixed, also when rotated', () => {
    const v0 = createView({ scale: 2, rot: 0.4, tx: 50, ty: 80 });
    const before = v0.toWorld(300, 200);
    const v1 = zoomAt(v0, 300, 200, 1.7);
    assert.approx(v1.scale, 3.4, 1e-9);
    const after = v1.toWorld(300, 200);
    assert.approx(after[0], before[0], 1e-9); assert.approx(after[1], before[1], 1e-9);
    assert.throws(() => zoomAt(v0, 0, 0, 0), RangeError);
  });
  test('zoom is clamped to sane limits', () => {
    let v = createView({ scale: 1 });
    for (let i = 0; i < 100; i++) v = zoomAt(v, 0, 0, 10);
    assert.ok(Number.isFinite(v.scale) && v.scale <= 1e5);
    for (let i = 0; i < 200; i++) v = zoomAt(v, 0, 0, 0.1);
    assert.ok(v.scale >= 1e-4);
  });
  test('panBy moves content by the screen delta; rotateAt keeps the pivot fixed', () => {
    const v0 = createView({ scale: 2, tx: 10, ty: 10 });
    const v1 = panBy(v0, 25, -5);
    const s0 = v0.toScreen(4, 4); const s1 = v1.toScreen(4, 4);
    assert.approx(s1[0] - s0[0], 25, 1e-9); assert.approx(s1[1] - s0[1], -5, 1e-9);
    const w = v0.toWorld(100, 100);
    const v2 = rotateAt(v0, 100, 100, Math.PI / 3);
    const w2 = v2.toWorld(100, 100);
    assert.approx(w2[0], w[0], 1e-9); assert.approx(w2[1], w[1], 1e-9);
    assert.approx(v2.rot, Math.PI / 3, 1e-12);
  });
  test('fitBounds shows the whole box centred with padding, even when rotated', () => {
    for (const rot of [0, 0.5, 2]) {
      const b = { minX: 0, minY: 0, maxX: 300, maxY: 100 };
      const v = fitBounds(createView({ rot }), b, 800, 600, 40);
      for (const [x, y] of [[0, 0], [300, 0], [300, 100], [0, 100]]) {
        const [sx, sy] = v.toScreen(x, y);
        assert.ok(sx >= 39.99 && sx <= 760.01 && sy >= 39.99 && sy <= 560.01, `corner ${x},${y} rot ${rot}`);
      }
      const [cx, cy] = v.toScreen(150, 50);
      assert.approx(cx, 400, 1e-6); assert.approx(cy, 300, 1e-6);
    }
  });
  test('visible bounds, nice grid steps', () => {
    const vb = visibleBounds(createView({ scale: 2 }), 200, 100);
    assert.approx(vb.maxX - vb.minX, 100, 1e-9);
    assert.equal(niceStep(0.8), 1); assert.equal(niceStep(1.1), 2); assert.equal(niceStep(3), 5); assert.equal(niceStep(7), 10);
    assert.approx(niceStep(0.03), 0.05, 1e-12);
    assert.ok(gridStep(createView({ scale: 10 }), 24) * 10 >= 24);
    assert.equal(worldPerPixel(createView({ scale: 4 })), 0.25);
    assert.throws(() => createView({ scale: 0 }), RangeError);
    assert.throws(() => createView({ tx: NaN }), RangeError);
  });
});

suite('hit testing', () => {
  const st = storeWith(
    rect('big', 0, 0, 100, 100),
    mk('ring', [...rectSubpaths(200, 0, 300, 100), ...rectSubpaths(220, 20, 280, 80)]),
    mk('open', [{ closed: false, nodes: [{ x: 0, y: 200 }, { x: 100, y: 200 }] }]),
    rect('top', 50, 50, 150, 150),
  );
  const shapes = st.getState().shapes;
  test('topmost shape wins; fill and outline-tolerance hits; misses return null', () => {
    assert.equal(hitShape(shapes, { x: 75, y: 75 }, 1).name, 'top');
    assert.equal(hitShape(shapes, { x: 25, y: 25 }, 1).name, 'big');
    assert.equal(hitShape(shapes, { x: 100.8, y: 10 }, 1).name, 'big', 'within tolerance of the edge');
    assert.equal(hitShape(shapes, { x: 102, y: 10 }, 1), null);
    assert.equal(hitShape(shapes, { x: 500, y: 500 }, 1), null);
  });
  test('holes are not hit by fill, open paths only by proximity, skip set is honoured', () => {
    assert.equal(hitShape(shapes, { x: 250, y: 50 }, 1), null, 'inside the hole');
    assert.equal(hitShape(shapes, { x: 210, y: 50 }, 1).name, 'ring', 'in the ring wall');
    assert.equal(hitShape(shapes, { x: 50, y: 200.5 }, 1).name, 'open');
    assert.equal(hitShape(shapes, { x: 50, y: 210 }, 1), null);
    assert.equal(hitShape(shapes, { x: 75, y: 75 }, 1, new Set(['s4'])).name, 'big');
  });
  test('distanceToOutline and bounds', () => {
    assert.approx(distanceToOutline(shapes[0], { x: 50, y: 130 }), 30, 1e-9);
    assert.deepEqual(shapeBounds(shapes[1]), { minX: 200, minY: 0, maxX: 300, maxY: 100 });
    assert.deepEqual(unionBounds([shapeBounds(shapes[0]), null, shapeBounds(shapes[3])]), { minX: 0, minY: 0, maxX: 150, maxY: 150 });
  });
  test('marquee: window needs full containment, crossing touches; a rectangle fully inside a fill counts', () => {
    assert.deepEqual(marqueeSelect(shapes, { minX: -5, minY: -5, maxX: 110, maxY: 110 }, 'window'), ['s1']);
    assert.deepEqual(marqueeSelect(shapes, { minX: 90, minY: 90, maxX: 110, maxY: 110 }, 'window'), []);
    assert.deepEqual(marqueeSelect(shapes, { minX: 90, minY: 90, maxX: 110, maxY: 110 }, 'crossing'), ['s1', 's4']);
    assert.deepEqual(marqueeSelect(shapes, { minX: 10, minY: 10, maxX: 20, maxY: 20 }, 'crossing'), ['s1'], 'inside big fill');
    assert.deepEqual(marqueeSelect(shapes, { minX: 230, minY: 30, maxX: 270, maxY: 70 }, 'crossing'), [], 'inside the hole only');
    assert.deepEqual(marqueeSelect(shapes, { minX: -10, minY: 190, maxX: 10, maxY: 210 }, 'crossing'), ['s3'], 'open path');
    assert.deepEqual(marqueeSelect(shapes, { minX: 110, minY: 110, maxX: 90, maxY: 90 }, 'crossing'), ['s1', 's4'], 'reversed rect');
  });
  test('node, handle and segment hits', () => {
    const sp = [{ closed: false, nodes: [{ x: 0, y: 0, b: { x: 10, y: 10 } }, { x: 40, y: 0, a: { x: 30, y: 10 } }] }];
    assert.deepEqual(hitNode(sp, { x: 0.5, y: -0.4 }, 1), { sp: 0, i: 0 });
    assert.equal(hitNode(sp, { x: 20, y: 20 }, 1), null);
    assert.deepEqual(hitHandle(sp, [{ sp: 0, i: 0 }, { sp: 0, i: 1 }], { x: 30.2, y: 10 }, 1), { sp: 0, i: 1, which: 'a' });
    assert.equal(hitHandle(sp, [{ sp: 0, i: 1 }], { x: 10, y: 10 }, 1), null, 'handles only for the given nodes');
    const seg = hitSegment(sp, { x: 20, y: 7.5 }, 1);
    assert.ok(seg && seg.seg === 0 && Math.abs(seg.t - 0.5) < 0.01);
    assert.equal(hitSegment(sp, { x: 20, y: 40 }, 1), null);
  });
  test('selection box handles: corners, edges and rotate grip, scaled by pixel size', () => {
    const b = { minX: 0, minY: 0, maxX: 100, maxY: 50 };
    assert.equal(boxHandles(b, 1).length, 9);
    assert.equal(hitBoxHandle(b, { x: 101, y: 51 }, 1).id, 'ne');
    assert.equal(hitBoxHandle(b, { x: 50, y: 50 + 26 }, 1).id, 'rotate');
    assert.equal(hitBoxHandle(b, { x: 50, y: 25 }, 1), null);
    assert.equal(hitBoxHandle(b, { x: 108, y: 58 }, 0.5), null, 'zoomed in: tolerance shrinks in world units');
    assert.deepEqual([hitBoxHandle(b, { x: 0, y: 25 }, 1)].map((h) => [h.id, h.ax, h.ay])[0], ['w', 100, 25], 'anchor is opposite');
  });
});

suite('snapping', () => {
  const st = storeWith(rect('r', 0, 0, 10, 10), mk('c', circleSubpaths(50, 50, 5)));
  const shapes = st.getState().shapes;
  test('nodes beat midpoints beat grid; nothing in range returns the raw point', () => {
    const o = { shapes, grid: { size: 1 }, tol: 1, mids: true, centers: true };
    assert.deepEqual(snapPoint({ x: 0.4, y: 0.3 }, o), { x: 0, y: 0, kind: 'node' });
    assert.deepEqual(snapPoint({ x: 5.2, y: 0.4 }, o), { x: 5, y: 0, kind: 'mid' });
    assert.deepEqual(snapPoint({ x: 5.2, y: 5.4 }, o), { x: 5, y: 5, kind: 'center' });
    assert.deepEqual(snapPoint({ x: 20.4, y: 30.6 }, o), { x: 20, y: 31, kind: 'grid' });
    assert.deepEqual(snapPoint({ x: 20.4, y: 30.6 }, { shapes, tol: 1 }), { x: 20.4, y: 30.6, kind: null });
  });
  test('toggles and skip set are respected; curved segments have no midpoint snap', () => {
    assert.equal(snapPoint({ x: 0.2, y: 0.2 }, { shapes, tol: 1, nodes: false, mids: false }).kind, null);
    assert.equal(snapPoint({ x: 0.2, y: 0.2 }, { shapes, tol: 1, skip: new Set(['s1']) }).kind, null);
    assert.equal(snapPoint({ x: 55, y: 50 }, { shapes, tol: 0.5 }).kind, 'node', 'circle quadrant node');
    assert.equal(snapPoint({ x: 52.9, y: 52.9 }, { shapes, tol: 0.5 }).kind, null);
  });
  test('angle constraints', () => {
    const p = constrainAngle({ x: 0, y: 0 }, { x: 10, y: 1 });
    assert.approx(p.x, Math.hypot(10, 1), 1e-9); assert.approx(p.y, 0, 1e-9);
    const q = constrainAngle({ x: 5, y: 5 }, { x: 12, y: 13 });
    assert.approx(q.x - 5, q.y - 5, 1e-9);
    assert.deepEqual(constrainAngle({ x: 1, y: 1 }, { x: 1, y: 1 }), { x: 1, y: 1 });
    assert.approx(snapAngle(0.27, 15), Math.PI / 12, 1e-12);
  });
});

suite('arrange: align, distribute, arrays', () => {
  const apply2 = (st, items) => st.dispatch({ type: 'shapes/transformEach', items });
  const bx = (st, id) => shapeBounds(st.getState().shapes.find((s) => s.id === id));
  test('groups are one unit; align left/right/centre/top/bottom', () => {
    const st = storeWith(rect('a', 0, 0, 10, 10), rect('b', 20, 5, 40, 15), rect('c', 100, 30, 110, 60), rect('d', 120, 0, 130, 10));
    st.dispatch({ type: 'shapes/group', ids: ['s3', 's4'] });
    const units = unitsOf(st.getState().shapes, ['s1', 's2', 's3']);
    assert.equal(units.length, 3, 'selecting one group member pulls in the whole group');
    assert.deepEqual(units[2].ids, ['s3', 's4']);
    assert.deepEqual(units[2].bounds, { minX: 100, minY: 0, maxX: 130, maxY: 60 });
    apply2(st, alignItems(units, 'left'));
    assert.equal(bx(st, 's2').minX, 0); assert.equal(bx(st, 's3').minX, 0); assert.equal(bx(st, 's4').minX, 20, 'group moved rigidly');
    apply2(st, alignItems(unitsOf(st.getState().shapes, ['s1', 's2', 's3']), 'top'));
    assert.equal(bx(st, 's1').maxY, 60); assert.equal(bx(st, 's2').maxY, 60);
    st.undo(); st.undo();
    assert.equal(bx(st, 's2').minX, 20, 'both aligns undone, one step each');
  });
  test('align to a reference box (material) and the no-op case returns no items', () => {
    const st = storeWith(rect('a', 5, 5, 15, 15));
    const u = unitsOf(st.getState().shapes, ['s1']);
    const items = alignItems(u, 'hcenter', { minX: 0, minY: 0, maxX: 100, maxY: 100 });
    apply2(st, items);
    assert.equal(bx(st, 's1').minX, 45);
    assert.deepEqual(alignItems(unitsOf(st.getState().shapes, ['s1']), 'hcenter', { minX: 0, minY: 0, maxX: 100, maxY: 100 }), []);
    assert.throws(() => alignItems(u, 'diagonal'), RangeError);
  });
  test('distribute by gaps and by centres; needs three units; outer units stay', () => {
    const st = storeWith(rect('a', 0, 0, 10, 10), rect('b', 12, 0, 42, 10), rect('c', 60, 0, 70, 10), rect('d', 200, 0, 210, 10));
    apply2(st, distributeItems(unitsOf(st.getState().shapes, ['s1', 's2', 's3', 's4']), 'x', 'gaps'));
    const g = ['s1', 's2', 's3', 's4'].map((id) => bx(st, id));
    assert.equal(g[0].minX, 0); assert.equal(g[3].minX, 200);
    const gaps = [g[1].minX - g[0].maxX, g[2].minX - g[1].maxX, g[3].minX - g[2].maxX];
    assert.approx(gaps[0], gaps[1], 1e-9); assert.approx(gaps[1], gaps[2], 1e-9);
    apply2(st, distributeItems(unitsOf(st.getState().shapes, ['s1', 's2', 's3', 's4']), 'x', 'centers'));
    const cs = ['s1', 's2', 's3', 's4'].map((id) => { const b = bx(st, id); return (b.minX + b.maxX) / 2; });
    assert.approx(cs[1] - cs[0], cs[2] - cs[1], 1e-9); assert.approx(cs[2] - cs[1], cs[3] - cs[2], 1e-9);
    assert.throws(() => distributeItems(unitsOf(st.getState().shapes, ['s1', 's2']), 'x'), RangeError);
  });
  test('grid array: positions, ids, one undo step, and input limits', () => {
    const st = storeWith(rect('a', 0, 0, 10, 10));
    const before = st.getState();
    st.dispatch({ type: 'shapes/copy', items: gridArrayItems(['s1'], { cols: 3, rows: 2, dx: 15, dy: -20 }) });
    const sh = st.getState().shapes;
    assert.equal(sh.length, 6);
    const origins = sh.map((s) => [shapeBounds(s).minX, shapeBounds(s).minY]).map(([x, y]) => `${x},${y}`).sort();
    assert.deepEqual(origins, ['0,-20', '0,0', '15,-20', '15,0', '30,-20', '30,0']);
    st.undo();
    assert.equal(st.getState(), before);
    assert.throws(() => gridArrayItems(['s1'], { cols: 0, rows: 1, dx: 1, dy: 1 }), RangeError);
    assert.throws(() => gridArrayItems(['s1'], { cols: 1.5, rows: 1, dx: 1, dy: 1 }), RangeError);
    assert.throws(() => gridArrayItems(['s1'], { cols: 200, rows: 200, dx: 1, dy: 1 }), RangeError);
    assert.throws(() => gridArrayItems(['s1'], { cols: 2, rows: 1, dx: NaN, dy: 1 }), RangeError);
    assert.deepEqual(gridArrayItems(['s1'], { cols: 1, rows: 1, dx: 5, dy: 5 }), []);
  });
  test('circular array: full circle spaces copies evenly; partial arc ends at the angle; copies can keep orientation', () => {
    const st = storeWith(rect('a', 20, -2, 30, 2));
    st.dispatch({ type: 'shapes/copy', items: circularArrayItems(['s1'], { count: 4, cx: 0, cy: 0 }) });
    const cs = st.getState().shapes.map((s) => { const b = shapeBounds(s); return [Math.round((b.minX + b.maxX) / 2) + 0, Math.round((b.minY + b.maxY) / 2) + 0].map((n) => (Object.is(n, -0) ? 0 : n)); });
    assert.deepEqual(cs, [[25, 0], [0, 25], [-25, 0], [0, -25]]);
    const items = circularArrayItems(['s1'], { count: 3, cx: 0, cy: 0, totalAngle: 90 });
    const last = apply(items[1].matrix, { x: 25, y: 0 });
    assert.approx(last.x, 0, 1e-9); assert.approx(last.y, 25, 1e-9);
    const keep = circularArrayItems(['s1'], { count: 2, cx: 0, cy: 0, rotateItems: false, centre: { x: 25, y: 0 } });
    const st2 = storeWith(rect('a', 20, -2, 30, 2));
    st2.dispatch({ type: 'shapes/copy', items: keep });
    const b = shapeBounds(st2.getState().shapes[1]);
    assert.approx(b.maxX - b.minX, 10, 1e-9, 'not rotated, same extents');
    assert.approx((b.minX + b.maxX) / 2, -25, 1e-9);
    assert.throws(() => circularArrayItems(['s1'], { count: 1, cx: 0, cy: 0 }), RangeError);
    assert.throws(() => circularArrayItems(['s1'], { count: 3, cx: NaN, cy: 0 }), RangeError);
  });
});
