import { suite, test, assert } from './harness.js';
import { rect, circle, poly, area, ringAreaOf, bounds } from './helpers.js';
import * as g from '../geometry/index.js';

const SQ = [rect(0, 0, 10, 10)];

suite('offset: squares and join types', () => {
  test('outside round: area = s^2 + 4sd + pi d^2 (inscribed arcs, within 0.3%)', () => {
    const r = g.offset(SQ, 1);
    assert.equal(r.length, 1);
    assert.approx(area(r), 100 + 40 + Math.PI, 0.5);
    assert.ok(area(r) <= 100 + 40 + Math.PI + 1e-9, 'inscribed arcs never overshoot');
  });
  test('outside miter: exact (s+2d)^2 with 4 vertices', () => {
    const r = g.offset(SQ, 1, { join: 'miter' });
    assert.equal(r[0].length, 4);
    assert.approx(area(r), 144, 1e-9);
  });
  test('outside square join: each 90-degree corner adds 2 d^2 tan(pi/8)', () => {
    const r = g.offset(SQ, 1, { join: 'square' });
    assert.approx(area(r), 100 + 40 + 4 * 2 * Math.tan(Math.PI / 8), 0.01);
    assert.equal(r[0].length, 8);
  });
  test('inside offset keeps sharp convex corners for every join type', () => {
    for (const join of ['round', 'miter', 'square']) {
      const r = g.offset(SQ, -1, { join });
      assert.approx(area(r), 64, 1e-9, join);
      assert.equal(r[0].length, 4, join);
    }
  });
  test('inside offset collapses at exactly half the width and beyond', () => {
    assert.deepEqual(g.offset(SQ, -5), []);
    assert.deepEqual(g.offset(SQ, -6), []);
    const almost = g.offset(SQ, -4.9);
    assert.approx(area(almost), 0.04, 1e-6);
  });
  test('delta 0 returns the normalised shape', () => {
    assert.approx(area(g.offset([rect(0, 0, 10, 10).reverse()], 0)), 100, 1e-9);
  });
  test('offsetOutside / offsetInside ignore the sign of the distance', () => {
    assert.approx(area(g.offsetOutside(SQ, -1, { join: 'miter' })), 144, 1e-9);
    assert.approx(area(g.offsetInside(SQ, 1)), 64, 1e-9);
  });
  test('miter limit: sharp spike is squared off instead of extending far', () => {
    const tri = [poly([0, 0], [20, 0], [20, 2.5])]; // ~7 degree tip at origin
    const long = bounds(g.offset(tri, 1, { join: 'miter', miterLimit: 100 }));
    const clipped = bounds(g.offset(tri, 1, { join: 'miter', miterLimit: 2 }));
    assert.ok(long.minX < -5, `unlimited miter tip at ${long.minX}`);
    assert.ok(clipped.minX > -2.5, `limited miter tip at ${clipped.minX}`);
  });
  test('equilateral triangle with miter scales exactly with the incircle', () => {
    const s = 12;
    const tri = [poly([0, 0], [s, 0], [s / 2, (s * Math.sqrt(3)) / 2])];
    const a0 = area(tri);
    const r = (s * Math.sqrt(3)) / 6;
    const d = 1.5;
    assert.approx(area(g.offset(tri, d, { join: 'miter', miterLimit: 3 })), a0 * ((r + d) / r) ** 2, 0.01);
    assert.approx(area(g.offset(tri, -d, { join: 'miter', miterLimit: 3 })), a0 * ((r - d) / r) ** 2, 0.01);
  });
  test('inch units: 4 in square +0.1 in', () => {
    const r = g.offset([rect(0, 0, 4, 4)], 0.1, { units: 'in', join: 'miter' });
    assert.approx(area(r), 4.2 * 4.2, 1e-6);
  });
  test('arcTolerance controls vertex count', () => {
    const coarse = g.offset(SQ, 2, { arcTolerance: 0.2 })[0].length;
    const fine = g.offset(SQ, 2, { arcTolerance: 0.001 })[0].length;
    assert.ok(fine > coarse * 3, `${coarse} vs ${fine}`);
  });
});

suite('offset: holes, merging and splitting', () => {
  const donut = [rect(0, 0, 20, 20), rect(5, 5, 10, 10).reverse()];
  test('outside offset shrinks the hole (sharp) and grows the outer boundary', () => {
    const r = g.offset(donut, 2, { join: 'miter' });
    const holes = r.filter((x) => ringAreaOf(x) < 0);
    assert.equal(holes.length, 1);
    assert.approx(ringAreaOf(holes[0]), -36, 1e-9);
    assert.approx(area(r), 24 * 24 - 36, 1e-9);
  });
  test('hole disappears once the offset exceeds half its size', () => {
    const r = g.offset(donut, 5.5, { join: 'miter' });
    assert.equal(r.length, 1);
    assert.approx(area(r), 31 * 31, 1e-9);
  });
  test('inside offset of a donut grows the hole with rounded corners', () => {
    const r = g.offset(donut, -1);
    const holes = r.filter((x) => ringAreaOf(x) < 0);
    assert.equal(holes.length, 1);
    const hole = Math.abs(ringAreaOf(holes[0]));
    assert.ok(hole > 142.5 && hole < 100 + 40 + Math.PI + 1e-9, `hole area ${hole}`); // 10x10 hole grown by 1, rounded corners
    assert.approx(area(r), 18 * 18 - hole, 1e-6);
  });
  test('two squares separated by a gap merge when the offset exceeds half the gap', () => {
    const two = [rect(0, 0, 10, 10), rect(12, 0, 10, 10)];
    assert.equal(g.offset(two, 0.5).length, 2);
    assert.equal(g.offset(two, 1.5).length, 1);
  });
  test('inside offset splits a dumbbell once the neck is thinner than 2d', () => {
    const dumbbell = [poly([0, 0], [10, 0], [10, 4], [15, 4], [15, 0], [25, 0], [25, 10], [15, 10], [15, 6], [10, 6], [10, 10], [0, 10])];
    assert.equal(g.offset(dumbbell, -0.5).length, 1);
    assert.equal(g.offset(dumbbell, -1.5).length, 2);
  });
  test('inside offset of an L shape rounds the reflex corner only', () => {
    const L = [poly([0, 0], [20, 0], [20, 10], [10, 10], [10, 20], [0, 20])];
    const r = g.offset(L, -2);
    assert.equal(r.length, 1);
    const sharp = g.offset(L, -2, { join: 'miter', miterLimit: 5 });
    assert.ok(area(r) >= area(sharp) - 1e-9, 'the arc keeps more material than the mitred corner');
    assert.ok(r[0].length > sharp[0].length, 'round join adds vertices at the reflex corner');
  });
  test('self-intersecting input is normalised before offsetting', () => {
    const bow = [poly([0, 0], [10, 10], [10, 0], [0, 10])];
    const r = g.offset(bow, 1, { join: 'miter' });
    assert.ok(area(r) > 50);
    const again = g.normalize(r, { fillRule: 'nonzero' });
    assert.approx(area(again), area(r), 1e-9);
  });
  test('circle: inside offset by almost r leaves a tiny disc; by >= r is empty', () => {
    const c = [circle(0, 0, 50, 100)]; // note: inset distances near the radius cost O(n^2) on dense curves
    const small = g.offset(c, -49.9);
    assert.equal(small.length, 1);
    assert.ok(area(small) < Math.PI * 0.2 && area(small) > 0);
    assert.deepEqual(g.offset(c, -50.1), []);
  });
});

suite('offset: invalid input', () => {
  test('delta must be a finite number', () => {
    for (const bad of [NaN, Infinity, -Infinity, '1', null, undefined]) {
      assert.throws(() => g.offset(SQ, bad), g.GeometryError, String(bad));
    }
  });
  test('absurd distances are rejected, not silently clipped', () => {
    assert.throws(() => g.offset(SQ, 1e7), /outside the supported range/);
  });
  test('unknown join, bad miterLimit and bad arcTolerance throw', () => {
    assert.throws(() => g.offset(SQ, 1, { join: 'bevel' }), /Unknown join/);
    assert.throws(() => g.offset(SQ, 1, { join: 'miter', miterLimit: 0.5 }), /miterLimit/);
    assert.throws(() => g.offset(SQ, 1, { join: 'miter', miterLimit: NaN }), /miterLimit/);
    assert.throws(() => g.offset(SQ, 1, { arcTolerance: 0 }), /arcTolerance/);
    assert.throws(() => g.offset(SQ, 1, { arcTolerance: -1 }), /arcTolerance/);
  });
  test('empty and degenerate input return empty for any delta', () => {
    for (const d of [-3, 0, 3]) {
      assert.deepEqual(g.offset([], d), []);
      assert.deepEqual(g.offset([poly([0, 0], [5, 0], [10, 0])], d), []);
    }
  });
  test('offsets near the edge of the supported range stay exact', () => {
    const r = g.offset([rect(8000, 8000, 300, 300)], 4000, { join: 'miter' }); // reaches ~12300 mm
    assert.approx(area(r), (300 + 8000) ** 2, 1);
    assert.throws(() => g.offset([rect(8000, 8000, 300, 300)], 4200), /outside the supported range/);
  });
});
