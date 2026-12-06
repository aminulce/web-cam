import { suite, test, assert } from './harness.js';
import { orderItems, greedyOrder, pathLength, samplePoints } from '../toolpaths/sequence.js';

const pt = (x, y) => ({ pts: [{ x, y }] });
let seed = 7; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const perms = (a) => (a.length <= 1 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p])));
const isPerm = (o, n) => o.length === n && new Set(o).size === n && o.every((i) => i >= 0 && i < n);

suite('cutting order optimiser', () => {
  test('small jobs are solved exactly: equal to brute force over every order', () => {
    for (let t = 0; t < 12; t++) {
      const n = 3 + (t % 5); const items = Array.from({ length: n }, () => pt(rnd() * 100, rnd() * 100)); const start = { x: rnd() * 100, y: rnd() * 100 };
      const o = orderItems(items, { start }); assert.ok(isPerm(o, n));
      const best = Math.min(...perms(items.map((_, i) => i)).map((p) => pathLength(items, p, start)));
      assert.approx(pathLength(items, o, start), best, 1e-9);
    }
  });
  test('free start (null) picks the best first feature: a line of points is walked end to end', () => {
    const items = [5, 1, 9, 3, 7].map((x) => pt(x * 10, 0)); const o = orderItems(items, { start: null }); assert.approx(pathLength(items, o), 80, 1e-9);
    const g = greedyOrder(items, { x: 50, y: 0 }); assert.ok(pathLength(items, g, { x: 50, y: 0 }) > pathLength(items, orderItems(items, { start: { x: 50, y: 0 } }), { x: 50, y: 0 }) - 1e-9);
  });
  test('large jobs: always a valid order, never longer than nearest neighbour, usually clearly shorter', () => {
    let wins = 0; for (let t = 0; t < 6; t++) {
      const n = 60 + t * 30; const items = Array.from({ length: n }, () => pt(rnd() * 500, rnd() * 300)); const start = { x: 0, y: 0 };
      const o = orderItems(items, { start }); assert.ok(isPerm(o, n)); const a = pathLength(items, o, start); const g = pathLength(items, greedyOrder(items, start), start);
      assert.ok(a <= g + 1e-9, `${a} vs ${g}`); if (a < g * 0.95) wins++;
    }
    assert.ok(wins >= 4, `improved by 5% or more in ${wins}/6 random jobs`);
  });
  test('a grid of holes is visited as a serpentine, not with long jumps', () => {
    const items = []; for (let r = 0; r < 6; r++) for (let c = 0; c < 8; c++) items.push(pt(c * 10, r * 10)); const o = orderItems(items, { start: { x: 0, y: 0 } });
    assert.ok(pathLength(items, o, { x: 0, y: 0 }) <= 47 * 10 + 1e-9, 'a grid of 48 points can be walked with 47 steps of 10');
  });
  test('closed outlines can be entered anywhere: the gap is measured between nearest points', () => {
    const ring = (cx, cy, r) => ({ pts: Array.from({ length: 24 }, (_, i) => ({ x: cx + r * Math.cos((i / 24) * 2 * Math.PI), y: cy + r * Math.sin((i / 24) * 2 * Math.PI) })) });
    const items = [ring(100, 0, 10), ring(0, 0, 10), ring(50, 0, 10)]; const o = orderItems(items, { start: { x: -20, y: 0 } }); assert.deepEqual(o, [1, 2, 0]);
  });
  test('degenerate inputs: none, one, duplicates, identical points', () => {
    assert.deepEqual(orderItems([]), []); assert.deepEqual(orderItems([pt(1, 1)]), [0]);
    const same = Array.from({ length: 15 }, () => pt(5, 5)); assert.ok(isPerm(orderItems(same, { start: { x: 0, y: 0 } }), 15));
    assert.deepEqual(samplePoints([1, 2, 3], 8), [1, 2, 3]); assert.equal(samplePoints(Array.from({ length: 100 }, (_, i) => i), 5).length, 5);
  });
  test('a very large job stays fast and valid (time budget)', () => {
    const n = 900; const items = Array.from({ length: n }, () => pt(rnd() * 1000, rnd() * 1000)); const t0 = Date.now(); const o = orderItems(items, { start: { x: 0, y: 0 } }); const ms = Date.now() - t0;
    assert.ok(isPerm(o, n) && ms < 4000, `${ms} ms`); assert.ok(pathLength(items, o, { x: 0, y: 0 }) <= pathLength(items, greedyOrder(items, { x: 0, y: 0 }), { x: 0, y: 0 }) + 1e-9);
  });
});
