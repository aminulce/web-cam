import { suite, test, assert } from './harness.js';
import { rect, poly } from './helpers.js';
import * as g from '../geometry/index.js';

suite('paths: area, orientation, bounds', () => {
  test('ringArea sign follows orientation; degenerate rings give 0', () => {
    assert.equal(g.ringArea(rect(0, 0, 4, 3)), 12);
    assert.equal(g.ringArea(rect(0, 0, 4, 3).reverse()), -12);
    assert.ok(g.isClockwise(rect(0, 0, 1, 1).reverse()));
    assert.equal(g.ringArea([]), 0);
    assert.equal(g.ringArea(poly([0, 0], [1, 1])), 0);
    assert.equal(g.ringArea(poly([0, 0], [1, 1], [2, 2])), 0);
  });
  test('bounds of empty and non-empty path sets', () => {
    assert.equal(g.pathsBounds([]), null);
    assert.deepEqual(g.pathsBounds([rect(-1, 2, 3, 4)]), { minX: -1, minY: 2, maxX: 2, maxY: 6 });
  });
  test('pointInRings uses even-odd', () => {
    const donut = [rect(0, 0, 10, 10), rect(3, 3, 4, 4)];
    assert.ok(g.pointInRings(1, 1, donut));
    assert.ok(!g.pointInRings(5, 5, donut));
    assert.ok(!g.pointInRings(20, 5, donut));
  });
});

suite('paths: duplicate removal and closing', () => {
  test('removeDuplicatePoints honours tolerance', () => {
    const pts = poly([0, 0], [0.005, 0], [1, 0], [1, 0.0001], [1, 1]);
    assert.equal(g.removeDuplicatePoints(pts, 0.01, false).length, 3);
    assert.equal(g.removeDuplicatePoints(pts, 0.001, false).length, 4);
    assert.equal(g.removeDuplicatePoints(pts, 0, false).length, 5);
  });
  test('closePath drops a closing point within tolerance, keeps it outside', () => {
    const open = poly([0, 0], [10, 0], [10, 10], [0, 10], [0.005, 0.005]);
    assert.equal(g.closePath(open, 0.01).length, 4);
    assert.equal(g.closePath(open, 0.001).length, 5);
  });
  test('closePath returns null when fewer than 3 distinct points remain', () => {
    assert.equal(g.closePath([], 0.01), null);
    assert.equal(g.closePath(poly([0, 0], [1, 0]), 0.01), null);
    assert.equal(g.closePath(poly([0, 0], [0.001, 0], [0, 0.001]), 0.01), null);
  });
  test('closePath validates tolerance and points', () => {
    assert.throws(() => g.closePath(rect(0, 0, 1, 1), -1), g.GeometryError);
    assert.throws(() => g.closePath(rect(0, 0, 1, 1), NaN), g.GeometryError);
    assert.throws(() => g.closePath([{ x: 0, y: 0 }, { x: NaN, y: 1 }, { x: 1, y: 1 }], 0.01), g.GeometryError);
  });
  test('closed result feeds the boolean engine', () => {
    const ring = g.closePath(poly([0, 0], [10, 0], [10, 10], [0, 10], [0, 0]), 0.01);
    assert.equal(g.ringArea(ring), 100);
  });
});

suite('paths: joinPaths', () => {
  test('four scrambled, mixed-direction segments join into one closed square', () => {
    const segs = [
      poly([10, 0], [10, 10]),
      poly([0, 0], [10, 0]),
      poly([0, 10], [10, 10]), // reversed relative to chain
      poly([0, 10], [0, 0]),
    ];
    const { closed, open, dropped } = g.joinPaths(segs, 0.01);
    assert.equal(closed.length, 1);
    assert.equal(open.length, 0);
    assert.equal(dropped, 0);
    assert.equal(closed[0].length, 4);
    assert.equal(Math.abs(g.ringArea(closed[0])), 100);
  });
  test('endpoints within tolerance join; gaps beyond tolerance stay open', () => {
    const a = poly([0, 0], [10, 0]);
    const b = poly([10.005, 0.003], [10, 10]);
    const c = poly([10, 10.5], [0, 10]);
    const joined = g.joinPaths([a, b, c], 0.01);
    assert.equal(joined.open.length, 2); // a+b joined, c separate (gap 0.5)
    assert.deepEqual(joined.open.map((p) => p.length).sort(), [3, 2].sort());
  });
  test('slightly open loop closes when the gap is within tolerance', () => {
    const { closed, open } = g.joinPaths([poly([0, 0], [10, 0], [10, 10], [0, 10], [0, 0.004])], 0.01);
    assert.equal(closed.length, 1);
    assert.equal(open.length, 0);
    assert.equal(closed[0].length, 4);
  });
  test('two independent loops are kept separate', () => {
    const l1 = [poly([0, 0], [5, 0]), poly([5, 0], [5, 5]), poly([5, 5], [0, 0])];
    const l2 = [poly([20, 0], [25, 0]), poly([25, 0], [25, 5]), poly([25, 5], [20, 0])];
    const { closed } = g.joinPaths([...l1, ...l2], 0.01);
    assert.equal(closed.length, 2);
    assert.ok(closed.every((r) => r.length === 3));
  });
  test('empty input, single-point paths and duplicate-only paths', () => {
    assert.deepEqual(g.joinPaths([], 0.01), { closed: [], open: [], dropped: 0 });
    const r = g.joinPaths([[{ x: 1, y: 1 }], poly([2, 2], [2, 2])], 0.01);
    assert.equal(r.dropped, 2);
    assert.equal(r.closed.length + r.open.length, 0);
  });
  test('a path that is already closed passes through as a ring', () => {
    const { closed } = g.joinPaths([poly([0, 0], [4, 0], [4, 4], [0, 0])], 0.01);
    assert.equal(closed.length, 1);
    assert.equal(closed[0].length, 3);
  });
  test('at a junction the nearest endpoint wins', () => {
    const a = poly([0, 0], [10, 0]);
    const near = poly([10.001, 0], [20, 0]);
    const far = poly([10.009, 0], [10, 30]);
    const { open } = g.joinPaths([a, far, near], 0.01);
    const long = open.find((p) => p.some((q) => q.x === 20));
    assert.ok(long && long.length === 3);
  });
  test('joinPaths validates tolerance', () => {
    assert.throws(() => g.joinPaths([], 0), g.GeometryError);
    assert.throws(() => g.joinPaths([], NaN), g.GeometryError);
  });
  test('joined loops can be used as boolean input', () => {
    const { closed } = g.joinPaths([poly([0, 0], [10, 0]), poly([10, 0], [10, 10]), poly([10, 10], [0, 10]), poly([0, 10], [0, 0])], 0.01);
    assert.equal(Math.abs(g.totalArea(g.normalize(closed))), 100);
  });
});

suite('paths: simplifyCollinear', () => {
  test('removes midpoints on straight edges, keeps corners', () => {
    const r = g.simplifyCollinear(poly([0, 0], [5, 0], [10, 0], [10, 10], [0, 10]), 0.001);
    assert.equal(r.length, 4);
  });
  test('tolerance decides whether a slight bump is removed', () => {
    const bumpy = poly([0, 0], [5, 0.02], [10, 0], [10, 10], [0, 10]);
    assert.equal(g.simplifyCollinear(bumpy, 0.01).length, 5);
    assert.equal(g.simplifyCollinear(bumpy, 0.05).length, 4);
  });
  test('fully collinear ring collapses to empty; negative tolerance throws', () => {
    assert.deepEqual(g.simplifyCollinear(poly([0, 0], [1, 1], [2, 2]), 0.001), []);
    assert.throws(() => g.simplifyCollinear(rect(0, 0, 1, 1), -1), g.GeometryError);
  });
});
