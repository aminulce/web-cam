/**
 * Randomised tests against independent oracles:
 *  - booleans: membership of random sample points (own winding-number code) must match the
 *    set-theoretic result of the operands, away from boundaries;
 *  - offsets: membership must match "inside and farther than d from the boundary" (own distance code).
 * Seeds are fixed so failures reproduce.
 */
import { suite, test, assert } from './harness.js';
import { rng, area, inside, distToEdges, bounds, randomStar, randomScribble, randomGridPoly, ringAreaOf, snapAreaTol } from './helpers.js';
import * as g from '../geometry/index.js';

const OPS = {
  union: (a, b) => a || b,
  intersect: (a, b) => a && b,
  subtract: (a, b) => a && !b,
  xor: (a, b) => a !== b,
};

function makeSet(kind, rand) {
  const count = rand.int(1, 3);
  const rings = [];
  for (let i = 0; i < count; i++) {
    if (kind === 'star') rings.push(randomStar(rand, rand.range(3, 9), rand.range(3, 9), 1, 5, rand.int(3, 12)));
    else if (kind === 'scribble') rings.push(randomScribble(rand, rand.int(3, 9), 12));
    else rings.push(randomGridPoly(rand, rand.int(3, 8), 8));
  }
  return rings;
}

function checkBoolean(kind, seed, rule) {
  const rand = rng(seed);
  const a = makeSet(kind, rand);
  const b = makeSet(kind, rand);
  const all = [...a, ...b];
  const bb = bounds(all);
  for (const [name, op] of Object.entries(OPS)) {
    const res = g[name](a, b, { fillRule: rule });
    // oriented, simple result
    for (const r of res) assert.ok(ringAreaOf(r) !== 0, `${kind}#${seed} ${name}: zero-area ring in result`);
    const again = g.normalize(res, { fillRule: 'nonzero' });
    assert.approx(area(again), area(res), 1e-6, `${kind}#${seed} ${name}/${rule}: result not simple`);
    assert.equal(again.length, res.length, `${kind}#${seed} ${name}/${rule}: ring count changed on re-normalise`);
    // sample oracle
    let checked = 0;
    for (let i = 0; i < 250; i++) {
      const p = { x: rand.range(bb.minX - 1, bb.maxX + 1), y: rand.range(bb.minY - 1, bb.maxY + 1) };
      if (distToEdges(p, all) < 0.02) continue;
      const expected = op(inside(p, a, rule), inside(p, b, rule));
      const got = inside(p, res, 'nonzero');
      checked++;
      if (expected !== got) {
        throw new Error(`${kind} seed ${seed} ${name}/${rule}: point (${p.x.toFixed(4)},${p.y.toFixed(4)}) expected ${expected} got ${got}\nA=${JSON.stringify(a)}\nB=${JSON.stringify(b)}`);
      }
    }
    assert.ok(checked > 50, 'too few usable samples');
  }
  // inclusion-exclusion on areas
  const aN = area(g.normalize(a, { fillRule: rule }));
  const bN = area(g.normalize(b, { fillRule: rule }));
  const u = area(g.union(a, b, { fillRule: rule }));
  const i = area(g.intersect(a, b, { fillRule: rule }));
  const x = area(g.xor(a, b, { fillRule: rule }));
  const s = area(g.subtract(a, b, { fillRule: rule }));
  const tol = snapAreaTol(all); // intersection points are snapped to the 1-micron grid
  assert.approx(u + i, aN + bN, tol, `${kind}#${seed} |A∪B|+|A∩B|=|A|+|B|`);
  assert.approx(x, u - i, tol, `${kind}#${seed} xor = union - intersect`);
  assert.approx(s, aN - i, tol, `${kind}#${seed} |A\\B| = |A|-|A∩B|`);
}

suite('fuzz: booleans vs point-membership oracle', () => {
  for (const kind of ['star', 'scribble', 'grid']) {
    for (const rule of ['evenodd', 'nonzero']) {
      test(`${kind} shapes, ${rule}, 120 random cases x 4 ops`, () => {
        for (let seed = 1; seed <= 120; seed++) checkBoolean(kind, seed * 7919 + (kind.length * 13), rule);
      });
    }
  }
  test('grid-aligned rectangles (maximum collinear/coincident degeneracy), 200 cases', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rand = rng(seed * 104729);
      const rects = (n) => Array.from({ length: n }, () => {
        const x = rand.int(0, 6);
        const y = rand.int(0, 6);
        const w = rand.int(1, 4);
        const h = rand.int(1, 4);
        return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
      });
      const a = rects(rand.int(1, 4));
      const b = rects(rand.int(1, 4));
      const bb = bounds([...a, ...b]);
      for (const [name, op] of Object.entries(OPS)) {
        const res = g[name](a, b, { fillRule: 'nonzero' });
        for (let k = 0; k < 120; k++) {
          const p = { x: rand.range(bb.minX - 1, bb.maxX + 1), y: rand.range(bb.minY - 1, bb.maxY + 1) };
          if (distToEdges(p, [...a, ...b]) < 0.02) continue;
          assert.equal(inside(p, res, 'nonzero'), op(inside(p, a, 'nonzero'), inside(p, b, 'nonzero')), `rect seed ${seed} ${name}`);
        }
        // result of rectangle booleans has exact integer-valued area
        const ar = area(res);
        assert.ok(Math.abs(ar - Math.round(ar)) < 1e-9, `area ${ar} not integral`);
      }
    }
  });
  test('thin near-parallel crossings stress noding convergence (300 cases)', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const rand = rng(seed * 31337);
      const thin = () => {
        const a = rand.range(0, Math.PI);
        const cx = rand.range(4, 8);
        const cy = rand.range(4, 8);
        const L = rand.range(5, 9);
        const w = rand.range(0.001, 0.05);
        const dx = Math.cos(a);
        const dy = Math.sin(a);
        return [
          { x: +(cx - dx * L).toFixed(3), y: +(cy - dy * L).toFixed(3) },
          { x: +(cx + dx * L).toFixed(3), y: +(cy + dy * L).toFixed(3) },
          { x: +(cx + dx * L - dy * w).toFixed(3), y: +(cy + dy * L + dx * w).toFixed(3) },
          { x: +(cx - dx * L - dy * w).toFixed(3), y: +(cy - dy * L + dx * w).toFixed(3) },
        ];
      };
      const a = [thin(), thin()];
      const b = [thin()];
      const u = g.union(a, b, { fillRule: 'nonzero' });
      const i = g.intersect(a, b, { fillRule: 'nonzero' });
      const aN = area(g.normalize(a, { fillRule: 'nonzero' }));
      const bN = area(g.normalize(b, { fillRule: 'nonzero' }));
      assert.approx(area(u) + area(i), aN + bN, snapAreaTol([...a, ...b]), `thin seed ${seed}`);
    }
  });
});

function shapeWithHole(rand) {
  const cx = 8;
  const cy = 8;
  const outer = randomStar(rand, cx, cy, 4, 7, rand.int(5, 14));
  const rings = [outer];
  if (rand() < 0.5) {
    const hole = randomStar(rand, cx, cy, 0.5, 1.8, rand.int(3, 8)).reverse();
    rings.push(hole);
  }
  return rings;
}

function checkOffset(seed, d, join) {
  const rand = rng(seed);
  const rings = shapeWithHole(rand);
  const res = g.offset(rings, d, { join, arcTolerance: 0.005 });
  const bb = bounds(rings);
  const band = 0.02;
  let checked = 0;
  for (let i = 0; i < 300; i++) {
    const p = { x: rand.range(bb.minX - 3, bb.maxX + 3), y: rand.range(bb.minY - 3, bb.maxY + 3) };
    const dist = distToEdges(p, rings);
    if (Math.abs(dist - Math.abs(d)) < band || dist < 1e-3) continue;
    const inS = inside(p, rings, 'evenodd');
    const expected = d > 0 ? inS || dist < d : inS && dist > -d;
    const got = inside(p, res, 'nonzero');
    checked++;
    if (expected !== got) {
      throw new Error(`offset seed ${seed} d=${d}: point (${p.x.toFixed(4)},${p.y.toFixed(4)}) dist=${dist.toFixed(4)} inside=${inS} expected ${expected} got ${got}\nrings=${JSON.stringify(rings)}`);
    }
  }
  assert.ok(checked > 80);
  const again = g.normalize(res, { fillRule: 'nonzero' });
  assert.approx(area(again), area(res), 1e-6, `offset seed ${seed} d=${d}: result not simple`);
}

suite('fuzz: offsets vs distance oracle (round joins)', () => {
  test('outside offsets of random star shapes with optional holes (150 cases)', () => {
    for (let seed = 1; seed <= 150; seed++) checkOffset(seed * 6571, 0.3 + (seed % 7) * 0.35, 'round');
  });
  test('inside offsets of random star shapes with optional holes (150 cases)', () => {
    for (let seed = 1; seed <= 150; seed++) checkOffset(seed * 4813, -(0.2 + (seed % 6) * 0.3), 'round');
  });
  test('miter and square outside offsets never shrink below the round offset', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const rand = rng(seed * 977);
      const rings = shapeWithHole(rand);
      const round = area(g.offset(rings, 0.8));
      const sq = area(g.offset(rings, 0.8, { join: 'square' }));
      const mi = area(g.offset(rings, 0.8, { join: 'miter', miterLimit: 10 }));
      assert.ok(sq >= round - 0.05, `seed ${seed}: square ${sq} < round ${round}`);
      assert.ok(mi >= sq - 0.05, `seed ${seed}: miter ${mi} < square ${sq}`);
    }
  });
  test('offset then inverse offset of a convex shape returns (nearly) the original', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const rand = rng(seed * 1237);
      const n = rand.int(5, 14);
      const pts = randomStar(rand, 0, 0, 5, 6, n);
      const base = area(g.normalize([pts]));
      const grown = g.offset([pts], 1, { join: 'miter', miterLimit: 20 });
      const back = g.offset(grown, -1, { join: 'miter', miterLimit: 20 });
      assert.ok(area(back) >= base - 0.5, `seed ${seed}: ${area(back)} < ${base}`);
    }
  });
});
