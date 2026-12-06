import { suite, test, assert } from './harness.js';
import { rect, circle, poly, area, ringAreaOf, winding, inside } from './helpers.js';
import * as g from '../geometry/index.js';

const A = [rect(0, 0, 10, 10)];
const B = [rect(5, 5, 10, 10)];
const sortedAreas = (rings) => rings.map(ringAreaOf).sort((a, b) => a - b);

suite('geometry: tolerance', () => {
  test('defaults per unit are frozen and explicit', () => {
    const mm = g.makeTolerance('mm');
    const inch = g.makeTolerance('in');
    assert.equal(mm.scale, 1000);
    assert.equal(inch.scale, 25400);
    assert.ok(Object.isFrozen(mm));
    assert.equal(mm.joinTolerance, 0.01);
  });
  test('overrides apply and are validated', () => {
    assert.equal(g.makeTolerance('mm', { joinTolerance: 0.05 }).joinTolerance, 0.05);
    assert.throws(() => g.makeTolerance('mm', { scale: NaN }), g.GeometryError);
    assert.throws(() => g.makeTolerance('mm', { scale: -1 }), g.GeometryError);
    assert.throws(() => g.makeTolerance('mm', { arcTolerance: 0 }), g.GeometryError);
    assert.throws(() => g.makeTolerance('mm', { bogus: 1 }), /Unknown tolerance key/);
    assert.throws(() => g.makeTolerance('cm'), /Unknown units/);
    assert.equal(g.makeTolerance('mm', { minArea: 0 }).minArea, 0);
  });
  test('quantize rejects NaN, Infinity, strings and out-of-range values; normalises -0', () => {
    assert.throws(() => g.quantize(NaN, 1000), g.GeometryError);
    assert.throws(() => g.quantize(Infinity, 1000), g.GeometryError);
    assert.throws(() => g.quantize('1', 1000), g.GeometryError);
    assert.throws(() => g.quantize(1e9, 1000), /outside the supported range/);
    assert.ok(Object.is(g.quantize(-0.0001, 1000), 0));
    assert.equal(g.quantize(1.0005, 1000), 1001);
  });
});

suite('geometry: boolean basics', () => {
  test('union of overlapping squares', () => {
    const r = g.union(A, B);
    assert.equal(r.length, 1);
    assert.equal(r[0].length, 8);
    assert.approx(area(r), 175, 1e-9);
  });
  test('intersection of overlapping squares', () => {
    const r = g.intersect(A, B);
    assert.equal(r.length, 1);
    assert.deepEqual(r[0].length, 4);
    assert.approx(area(r), 25, 1e-9);
  });
  test('subtract leaves an L shape', () => {
    const r = g.subtract(A, B);
    assert.equal(r.length, 1);
    assert.equal(r[0].length, 6);
    assert.approx(area(r), 75, 1e-9);
  });
  test('xor gives two pieces', () => {
    const r = g.xor(A, B);
    assert.equal(r.length, 2);
    assert.approx(area(r), 150, 1e-9);
  });
  test('subtracting an interior square makes a clockwise hole', () => {
    const r = g.subtract([rect(0, 0, 10, 10)], [rect(3, 3, 2, 2)]);
    assert.deepEqual(sortedAreas(r), [-4, 100]);
    const polys = g.groupPolygons(r);
    assert.equal(polys.length, 1);
    assert.equal(polys[0].holes.length, 1);
  });
  test('outer rings are CCW, holes CW, regardless of input orientation', () => {
    const cw = rect(0, 0, 10, 10).reverse();
    const r = g.normalize([cw]);
    assert.equal(r.length, 1);
    assert.ok(ringAreaOf(r[0]) > 0);
  });
  test('disjoint shapes stay separate; touching edge merges; touching corner stays two rings', () => {
    assert.equal(g.union([rect(0, 0, 1, 1)], [rect(5, 5, 1, 1)]).length, 2);
    const merged = g.union([rect(0, 0, 10, 10)], [rect(10, 0, 10, 10)]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].length, 4); // collinear vertices removed
    assert.approx(area(merged), 200, 1e-9);
    assert.equal(g.union([rect(0, 0, 1, 1)], [rect(1, 1, 1, 1)]).length, 2);
  });
  test('partial shared edge (T-junction) unions into a single ring', () => {
    const r = g.union([rect(0, 0, 10, 10)], [rect(10, 2, 10, 5)]);
    assert.equal(r.length, 1);
    assert.approx(area(r), 150, 1e-9);
    assert.equal(r[0].length, 8);
  });
  test('subtracting an adjacent shape changes nothing; intersecting adjacent shapes is empty', () => {
    const adj = [rect(10, 0, 10, 10)];
    assert.approx(area(g.subtract(A, adj)), 100, 1e-9);
    assert.deepEqual(g.intersect(A, adj), []);
  });
  test('identical shapes: union=A, intersect=A, subtract/xor empty', () => {
    assert.approx(area(g.union(A, A)), 100, 1e-9);
    assert.approx(area(g.intersect(A, A)), 100, 1e-9);
    assert.deepEqual(g.subtract(A, A), []);
    assert.deepEqual(g.xor(A, A), []);
  });
  test('contained shape: union keeps outer, intersect yields inner, subtract makes hole', () => {
    const inner = [rect(2, 2, 3, 3)];
    assert.approx(area(g.union(A, inner)), 100, 1e-9);
    assert.approx(area(g.intersect(A, inner)), 9, 1e-9);
    assert.approx(area(g.subtract(A, inner)), 91, 1e-9);
    assert.deepEqual(g.subtract(inner, A), []);
  });
  test('shape fully covered by another vanishes on subtract', () => {
    assert.deepEqual(g.subtract([rect(2, 2, 3, 3)], [rect(0, 0, 10, 10)]), []);
  });
  test('three shapes meeting at one point', () => {
    const r = g.unionAll([[rect(0, 0, 1, 1)], [rect(1, 0, 1, 1)], [rect(0, 1, 1, 1)]]);
    assert.approx(area(r), 3, 1e-9);
  });
  test('array-style points [x,y] are accepted', () => {
    const r = g.union([[[0, 0], [4, 0], [4, 4], [0, 4]]], []);
    assert.approx(area(r), 16, 1e-9);
  });
  test('inch units use the inch tolerance set', () => {
    const r = g.union([rect(0, 0, 2, 2)], [rect(1, 1, 2, 2)], { units: 'in' });
    assert.approx(area(r), 7, 1e-6);
  });
  test('unionAll merges separately-normalised sets (nested ring inside one set is a hole)', () => {
    const donut = [rect(0, 0, 10, 10), rect(3, 3, 4, 4)];
    const plug = [rect(4, 4, 2, 2)];
    assert.approx(area(g.unionAll([donut])), 84, 1e-9);
    assert.approx(area(g.unionAll([donut, plug])), 88, 1e-9);
  });
});

suite('geometry: empty and malformed input', () => {
  test('all-empty operands give empty results', () => {
    for (const op of ['union', 'intersect', 'difference', 'xor']) assert.deepEqual(g.booleanOp(op, [], []), []);
    assert.deepEqual(g.normalize([]), []);
  });
  test('empty operand semantics', () => {
    assert.approx(area(g.union(A, [])), 100, 1e-9);
    assert.approx(area(g.union([], A)), 100, 1e-9);
    assert.deepEqual(g.intersect(A, []), []);
    assert.deepEqual(g.intersect([], A), []);
    assert.deepEqual(g.subtract([], A), []);
    assert.approx(area(g.subtract(A, [])), 100, 1e-9);
    assert.approx(area(g.xor(A, [])), 100, 1e-9);
    assert.approx(area(g.xor([], A)), 100, 1e-9);
  });
  test('rings with 0, 1 or 2 points are ignored without error', () => {
    assert.deepEqual(g.normalize([[], [{ x: 1, y: 1 }], poly([0, 0], [5, 5])]), []);
    assert.approx(area(g.union(A, [[], poly([0, 0], [5, 5])])), 100, 1e-9);
  });
  test('zero-area rings (collinear, repeated, back-and-forth) vanish', () => {
    assert.deepEqual(g.normalize([poly([0, 0], [5, 0], [10, 0])]), []);
    assert.deepEqual(g.normalize([poly([1, 1], [1, 1], [1, 1])]), []);
    assert.deepEqual(g.normalize([poly([0, 0], [10, 0], [0, 0], [10, 0])]), []);
  });
  test('duplicate consecutive points and explicit closing point are harmless', () => {
    const r = g.normalize([poly([0, 0], [0, 0], [10, 0], [10, 0], [10, 10], [0, 10], [0, 0])]);
    assert.equal(r.length, 1);
    assert.equal(r[0].length, 4);
    assert.approx(area(r), 100, 1e-9);
  });
  test('non-array input throws GeometryError', () => {
    assert.throws(() => g.union(null, []), g.GeometryError);
    assert.throws(() => g.union({}, []), g.GeometryError);
    assert.throws(() => g.union([null], []), g.GeometryError);
    assert.throws(() => g.union('abc', []), g.GeometryError);
  });
  test('NaN, Infinity, string and missing coordinates throw GeometryError', () => {
    assert.throws(() => g.union([poly([0, 0], [NaN, 1], [1, 1])], []), /finite number/);
    assert.throws(() => g.union([poly([0, 0], [Infinity, 1], [1, 1])], []), g.GeometryError);
    assert.throws(() => g.union([[{ x: 0, y: 0 }, { x: '1', y: 0 }, { x: 1, y: 1 }]], []), g.GeometryError);
    assert.throws(() => g.union([[{ x: 0, y: 0 }, { x: 1 }, { x: 1, y: 1 }]], []), g.GeometryError);
    assert.throws(() => g.union([[{ x: 0, y: 0 }, null, { x: 1, y: 1 }]], []), g.GeometryError);
  });
  test('coordinates beyond the supported range throw (mm and in)', () => {
    assert.throws(() => g.union([rect(0, 0, 9000, 10)], []), /outside the supported range/);
    assert.throws(() => g.union([rect(0, 0, 400, 10)], [], { units: 'in' }), /outside the supported range/);
    assert.approx(area(g.union([rect(7000, 7000, 1000, 1000)], [])), 1e6, 1e-3);
  });
  test('unknown op / fill rule throw', () => {
    assert.throws(() => g.booleanOp('nand', A, B), g.GeometryError);
    assert.throws(() => g.union(A, B, { fillRule: 'whatever' }), g.GeometryError);
  });
});

suite('geometry: tiny shapes', () => {
  test('shape smaller than half a grid unit collapses to nothing', () => {
    assert.deepEqual(g.normalize([rect(0, 0, 0.0004, 0.0004)]), []);
  });
  test('1-micron square survives at mm resolution', () => {
    const r = g.normalize([rect(0, 0, 0.001, 0.001)]);
    assert.equal(r.length, 1);
    assert.approx(area(r), 1e-6, 1e-12);
  });
  test('tiny island next to a large shape survives union', () => {
    const r = g.union([rect(0, 0, 100, 100)], [rect(200, 200, 0.002, 0.002)]);
    assert.equal(r.length, 2);
  });
  test('tiny hole in a large shape survives subtract and has clockwise orientation', () => {
    const r = g.subtract([rect(0, 0, 100, 100)], [rect(50, 50, 0.002, 0.002)]);
    assert.equal(r.length, 2);
    assert.approx(area(r), 10000 - 4e-6, 1e-9);
    assert.ok(r.some((x) => ringAreaOf(x) < 0));
  });
  test('sliver triangles (area ~1e-4) do not throw and keep their area', () => {
    const r = g.normalize([poly([0, 0], [100, 0], [100, 0.002])]);
    assert.equal(r.length, 1);
    assert.approx(area(r), 0.1, 1e-3);
  });
  test('minArea tolerance drops small results', () => {
    const r = g.union([rect(0, 0, 100, 100)], [rect(200, 200, 0.5, 0.5)], { tol: { minArea: 1 } });
    assert.equal(r.length, 1);
  });
  test('offsets below the grid resolution are a no-op (normalised copy)', () => {
    assert.approx(area(g.offset(A, 0.0004)), 100, 1e-9);
    assert.approx(area(g.offset(A, -0.0004)), 100, 1e-9);
  });
  test('inside offset of a tiny shape is empty; outside offset of a tiny shape works', () => {
    const t = [rect(0, 0, 0.01, 0.01)];
    assert.deepEqual(g.offset(t, -0.01), []);
    const out = g.offset(t, 0.5);
    assert.approx(area(out), 0.0001 + 4 * 0.01 * 0.5 + Math.PI * 0.25, 0.012); // inscribed arcs: up to ~1% low
  });
  test('tiny shapes: 1-unit squares union / intersect exactly', () => {
    const u = g.union([rect(0, 0, 0.001, 0.001)], [rect(0.001, 0, 0.001, 0.001)]);
    assert.equal(u.length, 1);
    assert.approx(area(u), 2e-6, 1e-12);
    assert.deepEqual(g.intersect([rect(0, 0, 0.001, 0.001)], [rect(0.001, 0, 0.001, 0.001)]), []);
  });
});

suite('geometry: self-intersecting shapes', () => {
  const bowtie = poly([0, 0], [10, 10], [10, 0], [0, 10]);
  test('bow-tie splits into two triangles (evenodd and nonzero)', () => {
    for (const fillRule of ['evenodd', 'nonzero']) {
      const r = g.normalize([bowtie], { fillRule });
      assert.equal(r.length, 2, fillRule);
      assert.deepEqual(sortedAreas(r), [25, 25]);
    }
  });
  test('pentagram: evenodd leaves the centre empty, nonzero fills it', () => {
    const star = Array.from({ length: 5 }, (_, i) => {
      const a = (Math.PI / 2) + (i * 4 * Math.PI) / 5;
      return { x: 10 * Math.cos(a), y: 10 * Math.sin(a) };
    });
    const eo = g.normalize([star], { fillRule: 'evenodd' });
    const nz = g.normalize([star], { fillRule: 'nonzero' });
    assert.equal(nz.length, 1);
    assert.equal(nz[0].length, 10);
    assert.ok(winding({ x: 0, y: 0 }, nz) !== 0);
    assert.ok(!inside({ x: 0, y: 0 }, eo, 'evenodd'));
    assert.ok(area(eo) < area(nz) - 1);
    assert.equal(eo.length, 5); // five separate star points
  });
  test('ring traced twice (winding 2): nonzero fills it, evenodd cancels it', () => {
    const twice = [...rect(0, 0, 10, 10), ...rect(0, 0, 10, 10)];
    assert.deepEqual(g.normalize([twice], { fillRule: 'evenodd' }), []);
    const nz = g.normalize([twice], { fillRule: 'nonzero' });
    assert.equal(nz.length, 1);
    assert.approx(area(nz), 100, 1e-9);
  });
  test('inner loop of a self-overlapping ring: nonzero fills it, evenodd leaves a hole', () => {
    // outer square, a bridge to an inner square wound the same way, and the bridge back
    const ring = poly([0, 0], [10, 0], [10, 10], [0, 10], [0, 0], [2, 2], [8, 2], [8, 8], [2, 8], [2, 2], [0, 0]);
    const eo = g.normalize([ring], { fillRule: 'evenodd' });
    const nz = g.normalize([ring], { fillRule: 'nonzero' });
    assert.approx(area(eo), 100 - 36, 1e-9);
    assert.approx(area(nz), 100, 1e-9);
  });
  test('ring touching itself at a vertex becomes two rings', () => {
    const r = g.normalize([poly([0, 0], [5, 0], [5, 5], [10, 5], [10, 10], [5, 10], [5, 5], [0, 5])]);
    assert.equal(r.length, 2);
    assert.deepEqual(sortedAreas(r), [25, 25]);
  });
  test('spike (A->B->A) is removed', () => {
    const r = g.normalize([poly([0, 0], [10, 0], [20, 0], [10, 0], [10, 10], [0, 10])]);
    assert.equal(r.length, 1);
    assert.equal(r[0].length, 4);
    assert.approx(area(r), 100, 1e-9);
  });
  test('X-crossing thin rectangles union at non-integer intersection points', () => {
    const a = poly([0, 0], [10.003, 0.007], [10.001, 0.9], [-0.002, 0.8]);
    const b = poly([0, 10], [0.007, -0.003], [0.9, -0.001], [0.8, 10.002]);
    const u = g.union([a], [b]);
    const sum = Math.abs(area(g.normalize([a]))) + Math.abs(area(g.normalize([b])));
    const i = g.intersect([a], [b]);
    assert.approx(area(u) + area(i), sum, 0.01); // intersection points snap to the 1-micron grid
  });
  test('result of every boolean is itself simple (normalising is idempotent)', () => {
    const scribble = poly([0, 0], [7, 9], [3, 1], [9, 6], [1, 8], [8, 2]);
    for (const r of [g.union([scribble], [bowtie]), g.xor([scribble], [bowtie]), g.normalize([scribble])]) {
      const again = g.normalize(r, { fillRule: 'nonzero' });
      assert.equal(again.length, r.length);
      assert.approx(area(again), area(r), 1e-9);
    }
  });
});

suite('geometry: fill rules', () => {
  const nested = [rect(0, 0, 10, 10), rect(2, 2, 6, 6)]; // both CCW
  test('nested same-direction rings: evenodd -> hole, nonzero/positive -> solid', () => {
    assert.approx(area(g.normalize(nested, { fillRule: 'evenodd' })), 64, 1e-9);
    assert.approx(area(g.normalize(nested, { fillRule: 'nonzero' })), 100, 1e-9);
    assert.approx(area(g.normalize(nested, { fillRule: 'positive' })), 100, 1e-9);
  });
  test('nested opposite-direction rings make a hole under nonzero', () => {
    const r = g.normalize([rect(0, 0, 10, 10), rect(2, 2, 6, 6).reverse()], { fillRule: 'nonzero' });
    assert.approx(area(r), 64, 1e-9);
  });
  test('positive vs negative select by orientation', () => {
    const cw = rect(0, 0, 10, 10).reverse();
    assert.deepEqual(g.normalize([cw], { fillRule: 'positive' }), []);
    assert.approx(area(g.normalize([cw], { fillRule: 'negative' })), 100, 1e-9);
  });
  test('subjectFill and clipFill can differ', () => {
    const r = g.union(nested, [], { subjectFill: 'nonzero' });
    assert.approx(area(r), 100, 1e-9);
  });
});

suite('geometry: grouping', () => {
  test('islands inside holes pair with the right parent', () => {
    const rings = g.union(g.subtract([rect(0, 0, 100, 100)], [rect(10, 10, 80, 80)]), [rect(40, 40, 20, 20)]);
    const polys = g.groupPolygons(rings);
    assert.equal(polys.length, 2);
    const big = polys.find((p) => p.holes.length === 1);
    assert.ok(big);
    assert.approx(area([big.outer, ...big.holes]), 10000 - 6400, 1e-9);
  });
  test('hole whose every vertex touches the outer boundary is still assigned', () => {
    const outer = rect(0, 0, 10, 10);
    const diamond = poly([5, 0], [10, 5], [5, 10], [0, 5]);
    const r = g.subtract([outer], [diamond]);
    const polys = g.groupPolygons(r);
    // diamond touches all four sides: result is four corner triangles, no holes
    assert.equal(polys.length, 4);
    assert.ok(polys.every((p) => p.holes.length === 0));
  });
});

suite('geometry: performance sanity', () => {
  test('union of two 4000-point circles completes quickly and correctly', () => {
    const t0 = Date.now();
    const u = g.union([circle(0, 0, 50, 4000)], [circle(30, 0, 50, 4000)]);
    const ms = Date.now() - t0;
    assert.equal(u.length, 1);
    assert.ok(area(u) > Math.PI * 2500 && area(u) < Math.PI * 5000);
    assert.ok(ms < 5000, `took ${ms} ms`);
  });
  test('1000 random small rectangles union without error', () => {
    const rects = [];
    for (let i = 0; i < 1000; i++) rects.push(rect((i * 37) % 500, (i * 91) % 500, 20, 20));
    const u = g.unionAll(rects.map((r) => [r]));
    assert.ok(u.length >= 1);
    assert.ok(area(u) <= 1000 * 400);
  });
});
