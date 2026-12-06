import { suite, test, assert } from './harness.js';
import { rect, circle, rng, winding, distToEdges, randomStar, bounds } from './helpers.js';
import * as tp from '../toolpaths/index.js';
import { ValidationError } from '../state/job.js';

const JOB = { units: 'mm', material: { width: 600, height: 400, thickness: 19 }, zeroPosition: 'bottom-left', zZero: 'material-top', safeZ: 10 };
const TOOL = { id: 't1', ...tp.defaultTool('mm') }; // 6 mm, stepdown 2.5, stepover 0.4
const R = TOOL.diameter / 2;
/** Accepts a single ring or a list of rings. */
const shape = (rings, id = 's1') => ({ id, name: id, rings: rings.length && 'x' in rings[0] ? [rings] : rings });
const stateOf = (shapes, { job = JOB, tool = TOOL } = {}) => ({ job, tools: [tool], shapes });
const profParams = (over = {}, job = JOB, tool = TOOL) => ({ ...tp.defaultOpParams('profile', tool, job), depth: 10, ...over });
const pockParams = (over = {}, job = JOB, tool = TOOL) => ({ ...tp.defaultOpParams('pocket', tool, job), depth: 6, ...over });
const run = (type, shapes, params, opts = {}) => {
  const tool = opts.tool || TOOL;
  const job = opts.job || JOB;
  return tp.computeOperation(stateOf(shapes, { job, tool }), { type, shapeIds: shapes.map((s) => s.id), toolId: tool.id, params });
};

/** Cutting vertices (cut / plunge endpoints) as points. */
const cutPoints = (moves) => moves.filter((m) => m.type !== 'rapid').map((m) => ({ x: m.x, y: m.y }));
/** Densely sampled points along every XY-moving cut segment. */
function cutSamples(moves, step = 0.5) {
  const out = [];
  for (let i = 1; i < moves.length; i++) {
    const a = moves[i - 1];
    const b = moves[i];
    if (b.type !== 'cut') continue;
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
    for (let k = 0; k <= n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n, z: a.z + ((b.z - a.z) * k) / n });
  }
  return out;
}
/** Signed area of the XY polyline made of consecutive cut moves at constant z == z. */
function lapAt(moves, z) {
  const pts = [];
  for (const m of moves) if (m.type === 'cut' && Math.abs(m.z - z) < 1e-9) pts.push({ x: m.x, y: m.y });
  return pts;
}
const signedArea = (r) => r.reduce((s, a, i) => s + (a.x * r[(i + 1) % r.length].y - r[(i + 1) % r.length].x * a.y), 0) / 2;
const distToPolylines = (p, segs) => {
  let best = Infinity;
  for (const [a, b] of segs) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    best = Math.min(best, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
  }
  return best;
};
/** Segments of consecutive cut moves lying at depth z. */
function segmentsAt(moves, z) {
  const segs = [];
  for (let i = 1; i < moves.length; i++) {
    const a = moves[i - 1];
    const b = moves[i];
    if (b.type === 'cut' && Math.abs(a.z - z) < 1e-9 && Math.abs(b.z - z) < 1e-9) segs.push([a, b]);
  }
  return segs;
}
const SCALLOP = 0.01 * TOOL.diameter; // pockets tolerate scallops up to 1% of the diameter
const ARC_TOL = 0.02; // round joins are inscribed within 0.005 mm; the oracle allows a little more

suite('toolpaths: tool model', () => {
  test('default tools are valid in both unit systems', () => {
    assert.deepEqual(tp.validateTool({ id: 'a', ...tp.defaultTool('mm') }, 'mm'), []);
    assert.deepEqual(tp.validateTool({ id: 'a', ...tp.defaultTool('in') }, 'in'), []);
  });
  test('rejects NaN, negatives, zero, infinity and wrong types in every numeric field', () => {
    for (const f of ['diameter', 'flutes', 'angle', 'stepdown', 'stepover', 'feedXY', 'feedZ', 'rpm']) {
      for (const bad of [NaN, -1, 0, Infinity, '3', null, undefined, -0]) {
        const errs = tp.validateTool({ id: 'a', ...tp.defaultTool('mm'), [f]: bad }, 'mm');
        assert.ok(errs.some((e) => e.field === f), `${f}=${String(bad)} should be rejected`);
      }
    }
  });
  test('range limits: diameter, stepover fraction, angle < 180, whole flutes and rpm', () => {
    const t = (o) => tp.validateTool({ id: 'a', ...tp.defaultTool('mm'), ...o }, 'mm').map((e) => e.field);
    assert.ok(t({ diameter: 0.01 }).includes('diameter'));
    assert.ok(t({ diameter: 51 }).includes('diameter'));
    assert.deepEqual(t({ diameter: 0.05 }), []);
    assert.ok(t({ stepover: 1.01 }).includes('stepover'));
    assert.deepEqual(t({ stepover: 1 }), []);
    assert.ok(t({ angle: 180 }).includes('angle'));
    assert.ok(t({ flutes: 2.5 }).includes('flutes'));
    assert.ok(t({ rpm: 100001 }).includes('rpm'));
    assert.ok(t({ type: 'laser' }).includes('type'));
    assert.ok(t({ name: '  ' }).includes('name'));
    assert.ok(t({ id: 'bad id!' }).includes('id'));
  });
  test('inch limits differ from mm limits', () => {
    assert.ok(tp.validateTool({ id: 'a', ...tp.defaultTool('in'), diameter: 3 }, 'in').some((e) => e.field === 'diameter'));
    assert.deepEqual(tp.validateTool({ id: 'a', ...tp.defaultTool('mm'), diameter: 3 }, 'mm'), []);
  });
  test('sanitizeTool throws ValidationError, drops unknown keys, and freezes', () => {
    assert.throws(() => tp.sanitizeTool({ id: 'a', ...tp.defaultTool('mm'), diameter: NaN }, 'mm'), ValidationError);
    const t = tp.sanitizeTool({ id: 'a', ...tp.defaultTool('mm'), evil: 1, __proto__: { x: 1 } }, 'mm');
    assert.ok(!('evil' in t));
    assert.ok(Object.isFrozen(t));
    assert.throws(() => tp.sanitizeTool(null, 'mm'), ValidationError);
  });
});

suite('toolpaths: operation parameters', () => {
  test('defaults validate for both operation types', () => {
    for (const type of tp.OP_TYPES) assert.deepEqual(tp.validateOpParams(type, tp.defaultOpParams(type, TOOL, JOB), JOB), [], type);
  });
  test('depth must be positive, within thickness + overcut, and below startDepth', () => {
    const v = (o) => tp.validateOpParams('profile', profParams(o), JOB).map((e) => e.field);
    assert.ok(v({ depth: 0 }).includes('params.depth'));
    assert.ok(v({ depth: -2 }).includes('params.depth'));
    assert.ok(v({ depth: NaN }).includes('params.depth'));
    assert.deepEqual(v({ depth: 20 }), []); // thickness 19 + 1 mm overcut
    assert.ok(v({ depth: 20.01 }).includes('params.depth'));
    assert.ok(v({ startDepth: 10 }).includes('params.startDepth'));
    assert.ok(v({ startDepth: -1 }).includes('params.startDepth'));
  });
  test('enums, ramp angle and stepover are checked per type', () => {
    const p = (o) => tp.validateOpParams('profile', profParams(o), JOB).map((e) => e.field);
    assert.ok(p({ side: 'left' }).includes('params.side'));
    assert.ok(p({ direction: 'up' }).includes('params.direction'));
    assert.ok(p({ entry: 'dive' }).includes('params.entry'));
    assert.ok(p({ order: 'x' }).includes('params.order'));
    assert.ok(p({ rampAngle: 0 }).includes('params.rampAngle'));
    assert.ok(p({ rampAngle: 46 }).includes('params.rampAngle'));
    assert.ok(p({ stepdown: 0 }).includes('params.stepdown'));
    assert.ok(p({ allowance: -0.1 }).includes('params.allowance'));
    const k = (o) => tp.validateOpParams('pocket', pockParams(o), JOB).map((e) => e.field);
    assert.ok(k({ stepover: 0 }).includes('params.stepover'));
    assert.ok(k({ stepover: 1.2 }).includes('params.stepover'));
    assert.ok(k({ clearOrder: 'zigzag' }).includes('params.clearOrder'));
    assert.deepEqual(k({ stepover: 1 }), []);
  });
  test('unknown type and non-object params are rejected', () => {
    assert.ok(tp.validateOpParams('laser', {}, JOB).length > 0);
    assert.ok(tp.validateOpParams('profile', null, JOB).length > 0);
    assert.ok(tp.validateOpParams('profile', [], JOB).length > 0);
    assert.throws(() => tp.defaultOpParams('laser', TOOL, JOB), ValidationError);
  });
  test('sanitizeOpParams keeps only keys of its type', () => {
    const p = tp.sanitizeOpParams('pocket', { ...pockParams(), side: 'inside', junk: 1 }, JOB);
    assert.ok(!('side' in p) && !('junk' in p) && 'stepover' in p);
    assert.ok(Object.isFrozen(p));
  });
  test('unit conversion round-trips lengths and leaves angles/fractions alone', () => {
    const mm = profParams({ depth: 12.7, allowance: 0.5 });
    const inch = tp.convertOpParams(mm, 'mm', 'in');
    assert.approx(inch.depth, 0.5, 1e-9);
    assert.equal(inch.rampAngle, mm.rampAngle);
    assert.approx(tp.convertOpParams(inch, 'in', 'mm').depth, 12.7, 1e-6);
    const t = tp.convertTool(TOOL, 'mm', 'in');
    assert.approx(t.diameter, 6 / 25.4, 1e-9);
    assert.equal(t.stepover, TOOL.stepover);
    assert.equal(t.rpm, TOOL.rpm);
  });
});

suite('toolpaths: depth passes', () => {
  test('equal split, last pass exactly at final depth (material-top)', () => {
    assert.deepEqual(tp.zLevels(JOB, { depth: 10, startDepth: 0, stepdown: 2.5 }), [-2.5, -5, -7.5, -10]);
    assert.deepEqual(tp.zLevels(JOB, { depth: 10, startDepth: 0, stepdown: 3 }), [-2.5, -5, -7.5, -10]); // ceil(10/3)=4 equal passes
    assert.deepEqual(tp.zLevels(JOB, { depth: 5, startDepth: 0, stepdown: 10 }), [-5]);
    assert.deepEqual(tp.zLevels(JOB, { depth: 10, startDepth: 4, stepdown: 3 }), [-7, -10]);
  });
  test('no floating-point creep: 0.3 depth in 0.1 steps gives exactly 3 passes', () => {
    const lv = tp.zLevels(JOB, { depth: 0.3, startDepth: 0, stepdown: 0.1 });
    assert.deepEqual(lv, [-0.1, -0.2, -0.3]);
  });
  test('machine-bed zero measures Z from the bottom of the material', () => {
    const job = { ...JOB, zZero: 'machine-bed', safeZ: 30 };
    assert.deepEqual(tp.zLevels(job, { depth: 19, startDepth: 0, stepdown: 9.5 }), [9.5, 0]);
    const r = run('profile', [shape(rect(10, 10, 50, 40))], profParams({ depth: 19 }, job), { job });
    assert.ok(r.ok);
    assert.equal(r.stats.bounds.minZ, 0);
    assert.equal(r.stats.bounds.maxZ, job.safeZ);
  });
  test('safeZ below the surface is impossible by validation, so cuts never start above safeZ', () => {
    const r = run('profile', [shape(rect(0, 0, 50, 40))], profParams());
    assert.ok(r.moves.every((m) => m.z <= JOB.safeZ + 1e-12));
  });
  test('a through cut deeper than the material raises a spoilboard warning', () => {
    const r = run('profile', [shape(rect(0, 0, 50, 40))], profParams({ depth: 19.5 }));
    assert.ok(r.warnings.some((w) => w.code === 'spoilboard'));
    const r2 = run('profile', [shape(rect(0, 0, 50, 40))], profParams({ depth: 19 }));
    assert.ok(!r2.warnings.some((w) => w.code === 'spoilboard'));
  });
});

suite('toolpaths: profile', () => {
  const sq = shape(rect(0, 0, 100, 60));
  test('outside profile follows the shape offset by the tool radius (0 allowance)', () => {
    const r = run('profile', [sq], profParams({ entry: 'plunge' }));
    assert.ok(r.ok && r.warnings.length === 0);
    for (const p of cutPoints(r.moves)) {
      assert.ok(winding(p, sq.rings) === 0, 'outside the shape');
      assert.approx(distToEdges(p, sq.rings), R, ARC_TOL, `at ${p.x},${p.y}`);
    }
    const b = r.stats.bounds;
    assert.approx(b.minX, -R, 1e-6); assert.approx(b.maxX, 100 + R, 1e-6);
    assert.approx(b.minY, -R, 1e-6); assert.approx(b.maxY, 60 + R, 1e-6);
  });
  test('allowance pushes the outside path further out and the inside path further in', () => {
    const o = run('profile', [sq], profParams({ allowance: 1, entry: 'plunge' }));
    assert.approx(o.stats.bounds.minX, -(R + 1), 1e-6);
    const i = run('profile', [sq], profParams({ side: 'inside', allowance: 1, entry: 'plunge' }));
    assert.approx(i.stats.bounds.minX, R + 1, 1e-6);
    assert.approx(i.stats.bounds.maxX, 100 - R - 1, 1e-6);
  });
  test('inside profile keeps the tool within the shape, one radius from the edge', () => {
    const r = run('profile', [sq], profParams({ side: 'inside', entry: 'plunge' }));
    for (const p of cutPoints(r.moves)) {
      assert.ok(winding(p, sq.rings) !== 0);
      assert.ok(distToEdges(p, sq.rings) >= R - ARC_TOL);
    }
  });
  test('on-line profile cuts exactly along the shape edge', () => {
    const r = run('profile', [sq], profParams({ side: 'on', entry: 'plunge' }));
    for (const p of cutPoints(r.moves)) assert.approx(distToEdges(p, sq.rings), 0, 1e-6);
  });
  test('climb direction: outside is counter-clockwise, inside clockwise; conventional reverses', () => {
    const area = (p) => signedArea(lapAt(run('profile', [sq], profParams(p)).moves, -10));
    assert.ok(area({ side: 'outside', direction: 'climb', entry: 'plunge' }) > 0, 'outside climb CCW');
    assert.ok(area({ side: 'outside', direction: 'conventional', entry: 'plunge' }) < 0, 'outside conventional CW');
    assert.ok(area({ side: 'inside', direction: 'climb', entry: 'plunge' }) < 0, 'inside climb CW');
    assert.ok(area({ side: 'inside', direction: 'conventional', entry: 'plunge' }) > 0, 'inside conventional CCW');
    assert.ok(area({ side: 'on', direction: 'climb', entry: 'plunge' }) > 0);
  });
  test('climb keeps material on the left of travel (checked with an independent probe)', () => {
    const r = run('profile', [sq], profParams({ entry: 'plunge' }));
    const segs = segmentsAt(r.moves, -10);
    assert.ok(segs.length > 0);
    for (const [a, b] of segs) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) continue;
      const left = { x: (a.x + b.x) / 2 - (dy / len) * (R + 0.5), y: (a.y + b.y) / 2 + (dx / len) * (R + 0.5) };
      assert.ok(winding(left, sq.rings) !== 0, 'material is to the left');
    }
  });
  test('holes are cut before the outer boundary for outside profiles', () => {
    const withHole = shape([rect(0, 0, 100, 60), rect(40, 20, 20, 20).slice().reverse()]);
    const r = run('profile', [withHole], profParams({ entry: 'plunge', depth: 5 }));
    const moves = r.moves.filter((m) => m.type !== 'rapid');
    const firstHoleIdx = moves.findIndex((m) => m.x > 30 && m.x < 70 && m.y > 10 && m.y < 50);
    const firstOuterIdx = moves.findIndex((m) => m.x < 0 || m.x > 100);
    assert.ok(firstHoleIdx >= 0 && firstOuterIdx >= 0 && firstHoleIdx < firstOuterIdx);
    const hole = lapAt(r.moves, -5).filter((p) => p.x > 30 && p.x < 70 && p.y > 10 && p.y < 50);
    assert.ok(hole.every((p) => winding(p, [rect(40, 20, 20, 20)]) !== 0 && distToEdges(p, [rect(40, 20, 20, 20)]) >= R - ARC_TOL), 'hole contour is inside the hole, one radius off its edge');
  });
  test('contour order does every depth of a loop before the next; level order does every loop per depth', () => {
    const two = [shape(rect(0, 0, 30, 30), 'a'), shape(rect(100, 0, 30, 30), 'b')];
    const zOf = (r, cond) => r.moves.filter((m) => m.type !== 'rapid' && cond(m)).map((m) => m.z);
    const c = run('profile', two, profParams({ order: 'contour', entry: 'plunge', depth: 6, stepdown: 3, optimize: false }));
    const fb = c.moves.findIndex((m) => m.type !== 'rapid' && m.x > 60);
    assert.ok(zOf(c, (m) => m.x < 60).every((z) => z <= 0) && c.moves.slice(0, fb).filter((m) => m.type !== 'rapid').some((m) => m.z === -6), 'first loop reaches full depth before the second starts');
    const l = run('profile', two, profParams({ order: 'level', entry: 'plunge', depth: 6, stepdown: 3, optimize: false }));
    const fb2 = l.moves.findIndex((m) => m.type !== 'rapid' && m.x > 60);
    assert.ok(!l.moves.slice(0, fb2).some((m) => m.type !== 'rapid' && m.z === -6), 'level order moves on to the next loop at the first depth');
  });
  test('plunge entry plunges vertically; ramp entry never descends steeper than the ramp angle', () => {
    const p = run('profile', [sq], profParams({ entry: 'plunge' }));
    assert.ok(p.moves.some((m) => m.type === 'plunge'));
    const ang = 5;
    const r = run('profile', [sq], profParams({ entry: 'ramp', rampAngle: ang }));
    let worst = 0;
    for (let i = 1; i < r.moves.length; i++) {
      const a = r.moves[i - 1];
      const b = r.moves[i];
      if (b.type !== 'cut' || b.z >= a.z) continue;
      const slope = Math.atan2(a.z - b.z, Math.hypot(b.x - a.x, b.y - a.y)) * (180 / Math.PI);
      worst = Math.max(worst, slope);
    }
    assert.ok(worst > 0 && worst <= ang + 0.01, `steepest ramp ${worst}`);
    // each depth ends with a full flat lap, so the ramped section is cleaned up
    assert.ok(lapAt(r.moves, -10).length >= 5);
  });
  test('a contour too short for the ramp angle falls back to plunging with a warning', () => {
    const tiny = shape(rect(0, 0, 4, 4));
    const r = run('profile', [tiny], profParams({ entry: 'ramp', rampAngle: 0.5, depth: 15, stepdown: 15 }));
    assert.ok(r.ok);
    assert.ok(r.warnings.some((w) => w.code === 'ramp-too-long'));
    assert.ok(r.moves.some((m) => m.type === 'plunge' && m.z === -15));
  });
  test('inside cut with a tool bigger than the shape produces nothing and warns', () => {
    const r = run('profile', [shape(rect(0, 0, 5, 5))], profParams({ side: 'inside' }));
    assert.ok(r.ok);
    assert.equal(r.moves.length, 0);
    assert.ok(r.warnings.some((w) => w.code === 'empty'));
  });
  test('moves start and end at safe Z and every plunge/cut lies at or below the surface', () => {
    const r = run('profile', [sq], profParams());
    assert.equal(r.moves[0].z, JOB.safeZ);
    assert.equal(r.moves.at(-1).z, JOB.safeZ);
    assert.equal(r.moves.at(-1).type, 'rapid');
    for (const m of r.moves) if (m.type !== 'rapid') assert.ok(m.z <= 1e-9 + 0, `cut above surface at z=${m.z}`);
  });
  test('with full retracts, rapids never move in XY below the safe height', () => {
    const two = [shape(rect(0, 0, 30, 30), 'a'), shape(rect(100, 0, 30, 30), 'b')];
    const r = run('profile', two, profParams({ depth: 6, travel: 'safe' }));
    for (let i = 1; i < r.moves.length; i++) {
      const a = r.moves[i - 1];
      const b = r.moves[i];
      if (b.type === 'rapid' && (a.x !== b.x || a.y !== b.y)) assert.ok(a.z >= JOB.safeZ - 1e-9 && b.z >= JOB.safeZ - 1e-9, 'XY rapid at safe height');
    }
  });
  test('startDepth begins cutting at that depth', () => {
    const r = run('profile', [sq], profParams({ startDepth: 4, depth: 10, entry: 'plunge', stepdown: 3 }));
    const cutZ = r.moves.filter((m) => m.type !== 'rapid').map((m) => m.z);
    assert.equal(Math.max(...cutZ), -4);
    assert.equal(Math.min(...cutZ), -10);
  });
  test('empty and degenerate shapes give a warning, never an exception', () => {
    const r = run('profile', [shape([])], profParams());
    assert.ok(r.ok && r.moves.length === 0 && r.warnings.length === 1);
    const line = run('profile', [shape([[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }]])], profParams());
    assert.ok(line.ok && line.moves.length === 0);
  });
  test('missing tool or shapes are reported as failures, not thrown', () => {
    const st = stateOf([shape(rect(0, 0, 10, 10))]);
    const a = tp.computeOperation(st, { type: 'profile', shapeIds: ['s1'], toolId: 'nope', params: profParams() });
    assert.ok(!a.ok && a.warnings[0].code === 'missing-tool');
    const b = tp.computeOperation(st, { type: 'profile', shapeIds: ['zzz'], toolId: 't1', params: profParams() });
    assert.ok(!b.ok && b.warnings[0].code === 'no-shapes');
  });
  test('inch jobs work: radius is applied in inches', () => {
    const job = { ...JOB, units: 'in', material: { width: 24, height: 16, thickness: 0.75 }, safeZ: 0.4 };
    const tool = { id: 't1', ...tp.defaultTool('in') };
    const s = shape(rect(1, 1, 4, 3));
    const r = run('profile', [s], profParams({ entry: 'plunge', depth: 0.3 }, job, tool), { job, tool });
    assert.ok(r.ok);
    assert.approx(r.stats.bounds.minX, 1 - 0.125, 1e-9);
  });
});

suite('toolpaths: pocket', () => {
  const sq = shape(rect(0, 0, 100, 60));
  /** Oracle: the cutter centre never leaves the pocket and never enters the margin of an island. */
  function assertSafe(r, rings, allowance = 0) {
    for (const p of cutSamples(r.moves).filter((q) => q.z < 0)) {
      assert.ok(winding(p, rings) !== 0 && (winding(p, rings) & 1) === 1, `centre left the pocket at ${p.x.toFixed(3)},${p.y.toFixed(3)}`);
      assert.ok(distToEdges(p, rings) >= R + allowance - ARC_TOL, `gouge: centre ${distToEdges(p, rings).toFixed(4)} from edge at ${p.x.toFixed(3)},${p.y.toFixed(3)}`);
    }
  }
  /** Oracle: every point the tool can reach is swept by the cutter at final depth. */
  function assertCovered(r, rings, z, tool = TOOL, extra = 0) {
    const segs = segmentsAt(r.moves, z);
    const rr = tool.diameter / 2 + extra + SCALLOP + 1e-6;
    const bb = bounds(rings);
    let checked = 0;
    for (let x = bb.minX; x <= bb.maxX; x += 1.3) {
      for (let y = bb.minY; y <= bb.maxY; y += 1.3) {
        const p = { x, y };
        if ((winding(p, rings) & 1) === 0) continue;
        if (distToEdges(p, rings) < rr + 0.05) continue; // centre-feasible region only
        checked++;
        assert.ok(distToPolylines(p, segs) <= rr, `uncut material at ${x.toFixed(2)},${y.toFixed(2)}: ${distToPolylines(p, segs).toFixed(3)} from path`);
      }
    }
    return checked;
  }
  test('rectangle: safe, fully covered, and reaches the wall (centre one radius from the edge)', () => {
    const r = run('pocket', [sq], pockParams({ entry: 'plunge' }));
    assert.ok(r.ok && r.warnings.length === 0);
    assertSafe(r, sq.rings);
    assert.ok(assertCovered(r, sq.rings, -6) > 500);
    assert.approx(r.stats.bounds.minX, R, 1e-6);
    assert.approx(r.stats.bounds.maxX, 100 - R, 1e-6);
  });
  test('stepover of 1.0 still leaves no uncut centre-feasible area', () => {
    const r = run('pocket', [sq], pockParams({ stepover: 1, entry: 'plunge' }));
    assertSafe(r, sq.rings);
    assertCovered(r, sq.rings, -6);
  });
  test('when the offset collapses with room left, a medial-axis pass clears the ridge', () => {
    // 100 x 14 slot, 90 % stepover: after the first pass 8 mm remain, but the next ring would collapse
    const slot = shape(rect(0, 0, 100, 14));
    const r = run('pocket', [slot], pockParams({ stepover: 0.9, entry: 'plunge' }));
    assert.ok(r.ok);
    assertSafe(r, slot.rings);
    assertCovered(r, slot.rings, -6);
    const mid = segmentsAt(r.moves, -6).filter(([a, b]) => Math.abs(a.y - 7) < 1 && Math.abs(b.y - 7) < 1 && Math.abs(a.x - b.x) > 20);
    assert.ok(mid.length > 0, 'a pass runs along the centre line');
  });
  test('slot exactly as wide as the tool is cut along its centre; narrower than the tool warns', () => {
    const exact = run('pocket', [shape(rect(0, 0, 60, 6))], pockParams({ entry: 'plunge' }));
    assert.ok(exact.ok && exact.moves.length > 0);
    for (const p of cutPoints(exact.moves)) assert.approx(p.y, 3, 0.01);
    const narrow = run('pocket', [shape(rect(0, 0, 60, 5.9))], pockParams({ entry: 'plunge' }));
    assert.equal(narrow.moves.length, 0);
    assert.ok(narrow.warnings.some((w) => w.code === 'empty'));
  });
  test('islands (holes) are never cut and are surrounded by a one-radius margin', () => {
    const rings = [rect(0, 0, 100, 80), rect(30, 25, 40, 30).slice().reverse()];
    const s = shape(rings);
    const r = run('pocket', [s], pockParams({ entry: 'plunge' }));
    assertSafe(r, rings);
    assertCovered(r, rings, -6);
  });
  test('circular pocket with disconnected rings: links never cross outside the region', () => {
    const rings = [circle(50, 50, 40, 96)];
    const r = run('pocket', [shape(rings)], pockParams({ entry: 'plunge' }));
    assertSafe(r, rings);
    assertCovered(r, rings, -6);
  });
  test('allowance leaves stock on the walls', () => {
    const r = run('pocket', [sq], pockParams({ allowance: 0.5, entry: 'plunge' }));
    assertSafe(r, sq.rings, 0.5);
    assert.approx(r.stats.bounds.minX, R + 0.5, 1e-6);
  });
  test('climb pocket is clockwise on the outer ring, conventional counter-clockwise', () => {
    const outerLap = (dir) => {
      const r = run('pocket', [sq], pockParams({ direction: dir, entry: 'plunge', depth: 3, stepdown: 3 }));
      const pts = lapAt(r.moves, -3).filter((p) => Math.abs(p.x - R) < 1e-6 || Math.abs(p.x - (100 - R)) < 1e-6 || Math.abs(p.y - R) < 1e-6 || Math.abs(p.y - (60 - R)) < 1e-6);
      // the first lap is the outermost ring (outside-in); its 4+ corners define the direction
      return signedArea(pts.slice(0, 5));
    };
    assert.ok(outerLap('climb') < 0, 'climb CW');
    assert.ok(outerLap('conventional') > 0, 'conventional CCW');
  });
  test('outside-in starts at the wall; inside-out starts in the middle', () => {
    const first = (order) => run('pocket', [sq], pockParams({ clearOrder: order, entry: 'plunge' })).moves.find((m) => m.type === 'plunge');
    const out = first('outside-in');
    const inn = first('inside-out');
    assert.ok(distToEdges(out, sq.rings) < distToEdges(inn, sq.rings));
  });
  test('more depth passes cover the same area each time', () => {
    const r = run('pocket', [sq], pockParams({ entry: 'plunge', depth: 9, stepdown: 3 }));
    for (const z of [-3, -6, -9]) assertCovered(r, sq.rings, z);
  });
  test('ramped pocket never descends faster than the ramp angle', () => {
    const r = run('pocket', [sq], pockParams({ entry: 'ramp', rampAngle: 4 }));
    for (let i = 1; i < r.moves.length; i++) {
      const a = r.moves[i - 1];
      const b = r.moves[i];
      if (b.type === 'cut' && b.z < a.z) assert.ok(Math.atan2(a.z - b.z, Math.hypot(b.x - a.x, b.y - a.y)) * (180 / Math.PI) <= 4 + 0.01);
    }
    assertSafe(r, sq.rings);
    assertCovered(r, sq.rings, -6);
  });
  test('tool larger than the pocket warns and emits nothing', () => {
    const r = run('pocket', [shape(rect(0, 0, 4, 4))], pockParams());
    assert.ok(r.ok && r.moves.length === 0 && r.warnings[0].code === 'empty');
  });
  test('only the shape that is too small is skipped when several are selected', () => {
    const r = run('pocket', [shape(rect(0, 0, 4, 4), 'a'), shape(rect(50, 0, 40, 40), 'b')], pockParams({ entry: 'plunge' }));
    assert.ok(r.moves.length > 0);
    assert.equal(r.warnings.filter((w) => w.code === 'empty').length, 1);
    assert.ok(cutPoints(r.moves).every((p) => p.x > 50));
  });
  test('moves start and end at safe Z; XY rapids happen at safe height', () => {
    const r = run('pocket', [sq], pockParams({ travel: 'safe' }));
    assert.equal(r.moves[0].z, JOB.safeZ);
    assert.equal(r.moves.at(-1).z, JOB.safeZ);
    for (let i = 1; i < r.moves.length; i++) {
      const a = r.moves[i - 1];
      const b = r.moves[i];
      if (b.type === 'rapid' && (a.x !== b.x || a.y !== b.y)) assert.ok(a.z >= JOB.safeZ - 1e-9);
    }
  });
  test('large pocket stays fast enough for interactive use', () => {
    const t0 = Date.now();
    const big = shape(rect(0, 0, 400, 300));
    const r = run('pocket', [big], pockParams({ entry: 'plunge' }));
    assert.ok(r.ok && r.moves.length > 200);
    assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
  });
});

suite('toolpaths: statistics', () => {
  test('lengths, bounds and time add up on a known path', () => {
    const moves = [
      { type: 'rapid', x: 0, y: 0, z: 10 },
      { type: 'rapid', x: 30, y: 40, z: 10 }, // 50 rapid
      { type: 'plunge', x: 30, y: 40, z: 0 }, // 10 plunge
      { type: 'cut', x: 30, y: 0, z: 0 }, // 40 cut
      { type: 'cut', x: 0, y: 0, z: 0 }, // 30 cut
    ];
    const s = tp.toolpathStats(moves, { feedXY: 700, feedZ: 100 }, { rapidRate: 1000 });
    assert.equal(s.rapidLength, 50);
    assert.equal(s.plungeLength, 10);
    assert.equal(s.cutLength, 70);
    assert.approx(s.minutes, 70 / 700 + 10 / 100 + 50 / 1000, 1e-12);
    assert.deepEqual(s.bounds, { minX: 0, minY: 0, minZ: 0, maxX: 30, maxY: 40, maxZ: 10 });
    assert.equal(s.moves, 5);
  });
  test('empty move list yields null bounds and zero time', () => {
    const s = tp.toolpathStats([], TOOL);
    assert.equal(s.bounds, null);
    assert.equal(s.minutes, 0);
  });
});

suite('toolpaths: randomised safety (independent oracle)', () => {
  test('outside / inside profiles of random star polygons keep exactly one radius from the shape', () => {
    const rand = rng(2024);
    let checked = 0;
    for (let i = 0; i < 40; i++) {
      const star = randomStar(rand, 50, 50, 15, 45, rand.int(5, 14));
      const s = shape([star]);
      for (const side of ['outside', 'inside']) {
        const r = run('profile', [s], profParams({ side, entry: 'plunge', depth: 3, stepdown: 3 }));
        assert.ok(r.ok, `iteration ${i}`);
        for (const p of cutSamples(r.moves)) {
          checked++;
          const inside = winding(p, s.rings) !== 0;
          assert.ok(side === 'outside' ? !inside : inside, `${side} #${i}: wrong side at ${p.x},${p.y}`);
          assert.ok(distToEdges(p, s.rings) >= R - ARC_TOL, `${side} #${i}: ${distToEdges(p, s.rings)} from edge`);
          assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));
        }
      }
    }
    assert.ok(checked > 5000);
  });
  test('pockets of random star polygons: safe, covered, Z always within [final depth, safe Z], never NaN', () => {
    const rand = rng(77);
    for (let i = 0; i < 30; i++) {
      const star = randomStar(rand, 60, 60, 25, 55, rand.int(6, 16));
      const rings = [star];
      const r = run('pocket', [shape(rings)], pockParams({ entry: rand() < 0.5 ? 'ramp' : 'plunge', stepover: [0.25, 0.4, 0.75, 1][rand.int(0, 3)], depth: 5, stepdown: 2.5 }));
      assert.ok(r.ok, `iteration ${i}`);
      for (const m of r.moves) {
        assert.ok(Number.isFinite(m.x) && Number.isFinite(m.y) && Number.isFinite(m.z), 'finite');
        assert.ok(m.z >= -5 - 1e-9 && m.z <= JOB.safeZ + 1e-9, `z out of range: ${m.z}`);
      }
      for (const p of cutSamples(r.moves, 1)) {
        assert.ok((winding(p, rings) & 1) === 1 || distToEdges(p, rings) < 1e-6, `#${i} left the pocket`);
        assert.ok(distToEdges(p, rings) >= R - ARC_TOL, `#${i} gouge ${distToEdges(p, rings)}`);
      }
      const segs = segmentsAt(r.moves, -5);
      const bb = bounds(rings);
      for (let x = bb.minX; x <= bb.maxX; x += 2.7) {
        for (let y = bb.minY; y <= bb.maxY; y += 2.7) {
          const p = { x, y };
          if ((winding(p, rings) & 1) === 0 || distToEdges(p, rings) < R + 0.05) continue;
          assert.ok(distToPolylines(p, segs) <= R + SCALLOP + 1e-6, `#${i}: uncut at ${x.toFixed(1)},${y.toFixed(1)} (${distToPolylines(p, segs).toFixed(3)})`);
        }
      }
    }
  });
  test('mutation check: the coverage oracle really fails when passes are removed', () => {
    const sq2 = shape(rect(0, 0, 100, 60));
    const r = run('pocket', [sq2], pockParams({ entry: 'plunge' }));
    const segs = segmentsAt(r.moves, -6).filter(([a, b]) => !(a.x > 25 && a.x < 75 && a.y > 15 && a.y < 45 && b.x > 25 && b.x < 75 && b.y > 15 && b.y < 45)); // drop the central passes
    let uncut = 0;
    for (let x = 6; x <= 94; x += 2) for (let y = 6; y <= 54; y += 2) if (distToPolylines({ x, y }, segs) > R + SCALLOP) uncut++;
    assert.ok(uncut > 0, 'oracle must detect a gap');
  });
  test('mutation check: the safety oracle detects a path that gouges the wall', () => {
    const sq2 = shape(rect(0, 0, 100, 60));
    const r = run('profile', [sq2], profParams({ entry: 'plunge' }));
    const bad = r.moves.map((m) => (m.type === 'cut' ? { ...m, x: m.x + 1 } : m));
    assert.ok(cutPoints(bad).some((p) => distToEdges(p, sq2.rings) < R - ARC_TOL || winding(p, sq2.rings) !== 0), 'oracle must detect the bad path');
  });
});
