import { suite, test, assert } from './harness.js';
import { rect, circle, rng } from './helpers.js';
import * as tp from '../toolpaths/index.js';
import { completeParams } from '../toolpaths/params.js';
import { createField, cutSegment, toolProfile } from '../sim/removal.js';

const JOB = { units: 'mm', material: { width: 400, height: 300, thickness: 12 }, zeroPosition: 'bottom-left', zZero: 'material-top', safeZ: 12 };
const mk = (type, over = {}) => ({ id: 't1', ...tp.defaultTool('mm'), ...(type === 'vbit' ? { type: 'vbit', diameter: 6, angle: 60 } : {}), ...over });
const shape = (rings, id) => ({ id, name: id, rings: rings.length && 'x' in rings[0] ? [rings] : rings });
const run = (type, shapes, params, tool = mk()) => tp.computeOperation({ job: JOB, tools: [tool], shapes }, { type, shapeIds: shapes.map((s) => s.id), toolId: tool.id, params });
const P = (type, over, tool = mk()) => ({ ...tp.defaultOpParams(type, tool, JOB), ...over });
const rapidLen = (m) => { let L = 0; for (let i = 1; i < m.length; i++) if (m[i].type === 'rapid') L += Math.hypot(m[i].x - m[i - 1].x, m[i].y - m[i - 1].y, m[i].z - m[i - 1].z); return L; };
const liftSum = (m) => { let L = 0; for (let i = 1; i < m.length; i++) if (m[i].type === 'rapid' && m[i].z > m[i - 1].z) L += m[i].z - m[i - 1].z; return L; };
const cutLen = (m) => { let L = 0; for (let i = 1; i < m.length; i++) if (m[i].type !== 'rapid') L += Math.hypot(m[i].x - m[i - 1].x, m[i].y - m[i - 1].y, m[i].z - m[i - 1].z); return L; };

/** Height field after the cutting moves (what the part would look like). */
function carve(moves, tool, cell = 0.5) {
  const f = createField({ minX: -20, minY: -20, maxX: 420, maxY: 320, topZ: 0, bottomZ: -JOB.material.thickness - 1, cell }); const prof = toolProfile(tool);
  for (let i = 1; i < moves.length; i++) if (moves[i].type !== 'rapid') cutSegment(f, prof, moves[i - 1], moves[i]);
  return f;
}
const same = (a, b) => { let worst = 0; for (let i = 0; i < a.z.length; i++) worst = Math.max(worst, Math.abs(a.z[i] - b.z[i])); return worst; };
const scatter = (n, seed, w = 380, h = 280) => { const r = rng(seed); return Array.from({ length: n }, () => ({ x: 10 + r() * w, y: 10 + r() * h })); };

suite('travel: shortest-travel order and lower retracts', () => {
  test('older projects (no optimize/travel keys) keep the original behaviour; new operations get the new defaults', () => {
    const old = completeParams('profile', (({ optimize, travel, ...rest }) => rest)(P('profile', {})), JOB); assert.equal(old.optimize, false); assert.equal(old.travel, 'safe');
    for (const t of ['profile', 'pocket', 'drill', 'engrave', 'vcarve']) { const d = tp.defaultOpParams(t, mk(), JOB); assert.equal(d.optimize, true, t); assert.equal(d.travel, 'clearance', t); }
  });
  test('validation: optimize must be true/false and travel one of clearance/safe', () => {
    assert.ok(tp.validateOpParams('drill', { ...P('drill', {}), optimize: 'yes' }, JOB).some((e) => e.field === 'params.optimize'));
    assert.ok(tp.validateOpParams('drill', { ...P('drill', {}), travel: 'low' }, JOB).some((e) => e.field === 'params.travel'));
    assert.deepEqual(tp.validateOpParams('drill', P('drill', {}), JOB), []);
  });
  test('drilling 70 scattered holes: shorter rapid travel, the same holes, the same depth', () => {
    const pts = scatter(70, 3); const shapes = pts.map((p, i) => shape(circle(p.x, p.y, 1.5), `h${i}`));
    const a = run('drill', shapes, P('drill', { optimize: false, travel: 'safe' })); const b = run('drill', shapes, P('drill', { optimize: true, travel: 'safe' }));
    const ra = rapidLen(a.moves); const rb = rapidLen(b.moves); assert.ok(rb < ra * 0.95, `optimised ${rb.toFixed(0)} vs nearest-first ${ra.toFixed(0)}`);
    assert.approx(cutLen(a.moves), cutLen(b.moves), 1e-6); assert.equal(a.moves.filter((m) => m.type === 'plunge').length, b.moves.filter((m) => m.type === 'plunge').length);
    const key = (r) => r.moves.filter((m) => m.type === 'plunge').map((m) => `${m.x.toFixed(4)},${m.y.toFixed(4)},${m.z}`).sort().join('|'); assert.equal(key(a), key(b), 'every hole drilled to the same depths');
    console.log(`      drill 70 holes: rapid ${ra.toFixed(0)} -> ${rb.toFixed(0)} mm (${(100 * (1 - rb / ra)).toFixed(1)}% less)`);
  });
  test('travel at clearance height: vertical lifting drops, XY rapids never go below surface + clearance', () => {
    const shapes = scatter(40, 5).map((p, i) => shape(circle(p.x, p.y, 1.5), `h${i}`)); const tool = mk();
    const safe = run('drill', shapes, P('drill', { optimize: true, travel: 'safe' })); const low = run('drill', shapes, P('drill', { optimize: true, travel: 'clearance' }));
    assert.ok(liftSum(low.moves) < liftSum(safe.moves) * 0.8, `lift ${liftSum(low.moves).toFixed(0)} vs ${liftSum(safe.moves).toFixed(0)}`);
    const clear = 0 + P('drill', {}).clearance; for (let i = 1; i < low.moves.length; i++) { const a = low.moves[i - 1]; const b = low.moves[i]; if (b.type === 'rapid' && (a.x !== b.x || a.y !== b.y)) assert.ok(a.z >= clear - 1e-9 && b.z >= clear - 1e-9, `XY rapid at ${a.z}->${b.z}`); }
    assert.ok(low.stats.lifts > 0 && low.stats.rapidLength < safe.stats.rapidLength); void tool;
    console.log(`      lifting: ${liftSum(safe.moves).toFixed(0)} -> ${liftSum(low.moves).toFixed(0)} mm; est. time ${safe.stats.minutes.toFixed(2)} -> ${low.stats.minutes.toFixed(2)} min`);
  });
  test('profile of 12 scattered parts (both pass orders): identical cut material, less travel', () => {
    const shapes = scatter(12, 9, 330, 230).map((p, i) => shape(rect(p.x, p.y, 20, 14), `r${i}`));
    for (const order of ['contour', 'level']) {
      const base = { order, depth: 6, stepdown: 3, entry: 'plunge' };
      const a = run('profile', shapes, P('profile', { ...base, optimize: false, travel: 'safe' })); const b = run('profile', shapes, P('profile', { ...base, optimize: true, travel: 'clearance' }));
      assert.ok(a.ok && b.ok); assert.ok(rapidLen(b.moves) < rapidLen(a.moves) * 0.9, `${order}: ${rapidLen(b.moves).toFixed(0)} vs ${rapidLen(a.moves).toFixed(0)}`);
      assert.approx(cutLen(a.moves), cutLen(b.moves), 1e-6); assert.ok(same(carve(a.moves, mk()), carve(b.moves, mk())) < 1e-9, `${order}: the cut material is identical`);
      console.log(`      profile 12 parts, ${order}: rapid ${rapidLen(a.moves).toFixed(0)} -> ${rapidLen(b.moves).toFixed(0)} mm, lifts ${a.stats.lifts} -> ${b.stats.lifts}`);
    }
  });
  test('profile keeps holes before the outline of the same shape when reordering', () => {
    const part = (x, y, i) => shape([rect(x, y, 40, 30), circle(x + 20, y + 15, 5)].map((r) => r), `p${i}`);
    const shapes = scatter(6, 11, 300, 200).map((p, i) => part(p.x, p.y, i)); const r = run('profile', shapes, P('profile', { side: 'outside', depth: 4, stepdown: 4, entry: 'plunge', optimize: true }));
    assert.ok(r.ok);
    // hole loops (tool path radius 5 - 3 = 2 around the part centre) must be cut before that part's outline (at least 20 away)
    for (const [i, p] of scatter(6, 11, 300, 200).entries()) {
      const c = { x: p.x + 20, y: p.y + 15 }; const d = (m) => Math.hypot(m.x - c.x, m.y - c.y);
      const firstHole = r.moves.findIndex((m) => m.type === 'cut' && d(m) < 2.2); const onOutline = (m) => m.x >= p.x - 3.01 && m.x <= p.x + 43.01 && m.y >= p.y - 3.01 && m.y <= p.y + 33.01 && (Math.abs(m.x - (p.x - 3)) < 0.01 || Math.abs(m.x - (p.x + 43)) < 0.01 || Math.abs(m.y - (p.y - 3)) < 0.01 || Math.abs(m.y - (p.y + 33)) < 0.01);
      const firstOutline = r.moves.findIndex((m) => m.type === 'cut' && onOutline(m));
      assert.ok(firstHole >= 0 && firstOutline >= 0 && firstHole < firstOutline, `part ${i}: hole at move ${firstHole}, outline at ${firstOutline}`);
    }
  });
  test('pockets in several shapes: same carved result, shorter travel', () => {
    const shapes = scatter(8, 21, 330, 230).map((p, i) => shape(rect(p.x, p.y, 30, 22), `k${i}`));
    for (const strategy of ['offset', 'raster']) {
      const a = run('pocket', shapes, P('pocket', { depth: 3, stepdown: 3, strategy, optimize: false, travel: 'safe' })); const b = run('pocket', shapes, P('pocket', { depth: 3, stepdown: 3, strategy, optimize: true, travel: 'clearance' }));
      assert.ok(a.ok && b.ok && rapidLen(b.moves) < rapidLen(a.moves), `${strategy}: ${rapidLen(b.moves).toFixed(0)} vs ${rapidLen(a.moves).toFixed(0)}`);
      assert.ok(same(carve(a.moves, mk()), carve(b.moves, mk())) < 1e-9, `${strategy}: identical pocket floors`);
      console.log(`      pocket 8 shapes, ${strategy}: rapid ${rapidLen(a.moves).toFixed(0)} -> ${rapidLen(b.moves).toFixed(0)} mm`);
    }
  });
  test('engraving 25 outlines and open lines: same engraving, shorter travel', () => {
    const r0 = rng(31); const shapes = scatter(25, 33).map((p, i) => (i % 3 ? { id: `e${i}`, name: `e${i}`, rings: [], strokes: [[{ x: p.x, y: p.y }, { x: p.x + 10 + r0() * 20, y: p.y + r0() * 15 }, { x: p.x + 40, y: p.y + 4 }]] } : shape(circle(p.x, p.y, 6), `e${i}`)));
    const vb = mk('vbit'); const a = run('engrave', shapes, P('engrave', { depth: 1, optimize: false, travel: 'safe' }, vb), vb); const b = run('engrave', shapes, P('engrave', { depth: 1, optimize: true, travel: 'clearance' }, vb), vb);
    assert.ok(a.ok && b.ok && rapidLen(b.moves) < rapidLen(a.moves) * 0.95, `${rapidLen(b.moves).toFixed(0)} vs ${rapidLen(a.moves).toFixed(0)}`);
    assert.approx(cutLen(a.moves), cutLen(b.moves), 1e-6, 'same cutting length'); assert.ok(same(carve(a.moves, vb), carve(b.moves, vb)) < 1e-9, 'identical engraving');
    console.log(`      engrave 25 paths: rapid ${rapidLen(a.moves).toFixed(0)} -> ${rapidLen(b.moves).toFixed(0)} mm`);
  });
  test('V-carving several shapes: same carving with the new order and low travel', () => {
    const vb = mk('vbit'); const shapes = scatter(6, 41, 320, 220).map((p, i) => shape(rect(p.x, p.y, 24, 8), `v${i}`));
    const a = run('vcarve', shapes, P('vcarve', { depth: 2, optimize: false, travel: 'safe' }, vb), vb); const b = run('vcarve', shapes, P('vcarve', { depth: 2, optimize: true, travel: 'clearance' }, vb), vb);
    assert.ok(a.ok && b.ok && rapidLen(b.moves) <= rapidLen(a.moves) + 1e-6, `${rapidLen(b.moves).toFixed(0)} vs ${rapidLen(a.moves).toFixed(0)}`);
    assert.ok(same(carve(a.moves, vb), carve(b.moves, vb)) < 1e-9, 'identical V-carving');
  });
  test('a single shape: the order option changes nothing; the first move is still from the safe height', () => {
    const s = [shape(rect(50, 50, 40, 40), 'one')];
    const a = run('profile', s, P('profile', { optimize: false, travel: 'clearance' })); const b = run('profile', s, P('profile', { optimize: true, travel: 'clearance' }));
    assert.equal(JSON.stringify(a.moves), JSON.stringify(b.moves)); assert.equal(b.moves[0].z, JOB.safeZ);
  });
});
