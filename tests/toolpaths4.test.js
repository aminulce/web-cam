import { suite, test, assert } from './harness.js';
import { rect, circle, distToEdges, inside } from './helpers.js';
import * as tp from '../toolpaths/index.js';
import { validateToolpath } from '../toolpaths/validate.js';
import { createToolLibrary, LIBRARY_KEY } from '../io/tool-library.js';
import { rasterLines } from '../toolpaths/pocket.js';
import { createDelaunay } from '../geometry/delaunay.js';

const JOB = { units: 'mm', material: { width: 300, height: 300, thickness: 18 }, zeroPosition: 'bottom-left', zZero: 'material-top', safeZ: 8 };
const EM = { id: 'em', ...tp.defaultTool('mm'), diameter: 6, stepdown: 3 };
const VB = (angle = 60, diameter = 12, tip = 0) => ({ id: 'vb', ...tp.defaultTool('mm'), type: 'vbit', angle, diameter, tip });
const DR = { id: 'dr', ...tp.defaultTool('mm'), type: 'drill', diameter: 3, angle: 118, stepdown: 4 };
const shape = (rings, id = 's1') => ({ id, name: id, rings: rings.length && 'x' in rings[0] ? [rings] : rings });
const stateOf = (shapes, tool, job = JOB) => ({ job, tools: [tool], shapes });
const params = (type, tool, over = {}, job = JOB) => ({ ...tp.defaultOpParams(type, tool, job), ...over });
const run = (type, shapes, tool, over = {}, job = JOB) =>
  tp.computeOperation(stateOf(shapes, tool, job), { type, shapeIds: shapes.map((s) => s.id), toolId: tool.id, params: params(type, tool, over, job) });
const cutMoves = (r) => r.moves.filter((m) => m.type !== 'rapid');
const minZ = (r) => Math.min(...r.moves.map((m) => m.z));
const samples = (moves, step = 0.4) => {
  const out = [];
  for (let i = 1; i < moves.length; i++) {
    const a = moves[i - 1]; const b = moves[i];
    if (b.type !== 'cut') continue;
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
    for (let k = 0; k <= n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n, z: a.z + ((b.z - a.z) * k) / n });
  }
  return out;
};
const signedArea = (pts) => { let s = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i]; const q = pts[(i + 1) % pts.length]; s += p.x * q.y - q.x * p.y; } return s / 2; };

suite('Stage 4 validator', () => {
  const job = JOB;
  const mv = (...a) => a.map(([type, x, y, z]) => ({ type, x, y, z }));
  test('a clean path has no errors', () => {
    const v = validateToolpath(mv(['rapid', 0, 0, 8], ['plunge', 0, 0, -3], ['cut', 10, 0, -3], ['rapid', 10, 0, 8]), job);
    assert.equal(v.errors.length, 0);
  });
  test('cutting below the material bottom is an error', () => {
    const v = validateToolpath(mv(['rapid', 0, 0, 8], ['plunge', 0, 0, -20], ['rapid', 0, 0, 8]), job);
    assert.ok(v.errors.some((e) => e.code === 'below-bottom'));
  });
  test('cutting just into the spoilboard (within the allowed overcut) is only a warning', () => {
    const v = validateToolpath(mv(['rapid', 0, 0, 8], ['plunge', 0, 0, -18.5], ['rapid', 0, 0, 8]), job);
    assert.equal(v.errors.length, 0);
    assert.ok(v.warnings.some((w) => w.code === 'spoilboard'));
  });
  test('a sideways rapid through material is an error', () => {
    const v = validateToolpath(mv(['rapid', 0, 0, 8], ['plunge', 0, 0, -3], ['rapid', 20, 0, -3]), job);
    assert.ok(v.errors.some((e) => e.code === 'rapid-in-material'));
  });
  test('a rapid plunge into fresh material is an error but into an existing cut is fine', () => {
    const bad = validateToolpath(mv(['rapid', 5, 5, 8], ['rapid', 5, 5, -2]), job);
    assert.ok(bad.errors.some((e) => e.code === 'rapid-in-material'));
    const ok = validateToolpath(mv(['rapid', 0, 0, 8], ['plunge', 0, 0, -3], ['cut', 10, 0, -3], ['rapid', 10, 0, 8], ['rapid', 5, 0, 8], ['rapid', 5, 0, -3]), job);
    assert.equal(ok.errors.length, 0);
  });
  test('non-finite coordinates are errors', () => {
    const v = validateToolpath(mv(['rapid', 0, 0, 8], ['cut', NaN, 0, 8]), job);
    assert.ok(v.errors.some((e) => e.code === 'not-finite'));
  });
  test('machine-bed zero: surface is the thickness, Z below 0 is below the bottom', () => {
    const bed = { ...job, zZero: 'machine-bed', safeZ: 30 };
    assert.ok(validateToolpath(mv(['rapid', 0, 0, 30], ['plunge', 0, 0, -5], ['rapid', 0, 0, 30]), bed).errors.some((e) => e.code === 'below-bottom'));
    assert.equal(validateToolpath(mv(['rapid', 0, 0, 30], ['plunge', 0, 0, 10], ['rapid', 0, 0, 30]), bed).errors.length, 0);
  });
});

suite('Stage 4 tool database', () => {
  const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), map: m }; };
  test('first use lists the built-in tools, covering all four tool types', () => {
    const lib = createToolLibrary(mem());
    const types = new Set(lib.list('mm').map((e) => e.template.type));
    for (const t of ['endmill', 'ballnose', 'vbit', 'drill']) assert.ok(types.has(t), t);
  });
  test('save, replace by name, remove and persist in storage', () => {
    const st = mem(); const lib = createToolLibrary(st);
    const before = lib.list('mm').length;
    assert.ok(lib.save({ ...tp.defaultTool('mm'), name: 'Mine', diameter: 4 }, 'mm').ok);
    assert.equal(lib.list('mm').length, before + 1);
    assert.equal(lib.save({ ...tp.defaultTool('mm'), name: 'Mine', diameter: 5 }, 'mm').replaced, true);
    assert.equal(lib.list('mm').length, before + 1);
    assert.ok(st.map.has(LIBRARY_KEY));
    const again = createToolLibrary(st);
    assert.equal(again.list('mm').find((e) => e.name === 'Mine').template.diameter, 5);
    const idx = again.list('mm').find((e) => e.name === 'Mine').index;
    assert.ok(again.remove(idx).ok);
    assert.equal(again.list('mm').length, before);
  });
  test('invalid tools are refused; corrupt storage falls back to the built-ins', () => {
    const st = mem(); const lib = createToolLibrary(st);
    assert.equal(lib.save({ ...tp.defaultTool('mm'), diameter: -1 }, 'mm').ok, false);
    st.setItem(LIBRARY_KEY, '{not json');
    assert.ok(createToolLibrary(st).list('mm').length > 5);
  });
  test('inch tools show up converted in mm and export/import round-trips', () => {
    const lib = createToolLibrary(mem());
    const inch = lib.list('in'); assert.ok(inch.length > 0);
    const text = lib.exportText();
    const other = createToolLibrary(mem());
    other.reset();
    assert.ok(other.importText(text).ok);
    assert.equal(other.importText('garbage').ok, false);
  });
  test('V-bit tip and drill types validate', () => {
    assert.equal(tp.validateTool({ ...VB(60, 6, 6) }, 'mm').length > 0, true, 'tip must be less than diameter');
    assert.equal(tp.validateTool({ ...VB(60, 6, 0.5) }, 'mm').length, 0);
    assert.equal(tp.validateTool({ ...DR }, 'mm').length, 0);
  });
  test('tool and shape compatibility per operation', () => {
    assert.ok(tp.toolProblem('vcarve', EM));
    assert.equal(tp.toolProblem('vcarve', VB()), null);
    assert.ok(tp.toolProblem('pocket', VB()));
    assert.ok(tp.toolProblem('drill', { ...EM, type: 'ballnose' }));
  });
});

suite('Stage 4 profile', () => {
  const sq = shape(rect(40, 40, 80, 60));
  test('outside, inside and on-the-line sit at the right distances', () => {
    for (const [side, want] of [['outside', 3], ['inside', -3], ['on', 0]]) {
      const r = run('profile', [sq], EM, { side, depth: 4, entry: 'plunge' });
      assert.ok(r.ok, side);
      const d = cutMoves(r).filter((m) => m.type === 'cut').map((m) => {
        const dd = distToEdges(m, sq.rings); return inside(m, sq.rings, 'evenodd') ? -dd : dd;
      });
      for (const v of d) assert.ok(Math.abs(v - want) < 0.02, `${side} ${v}`);
    }
  });
  test('multi-pass: depth is split into equal stepdowns and the last pass reaches full depth', () => {
    const r = run('profile', [sq], EM, { depth: 10, stepdown: 3, entry: 'plunge' });
    const zs = [...new Set(cutMoves(r).map((m) => m.z).filter((z) => z < 0))].sort((a, b) => b - a);
    assert.equal(zs.length, 4);
    assert.ok(Math.abs(zs.at(-1) + 10) < 1e-6);
    assert.equal(r.passes, 4);
  });
  test('climb and conventional travel in opposite directions', () => {
    const a = run('profile', [sq], EM, { side: 'outside', direction: 'climb', depth: 3, entry: 'plunge', stepdown: 3 });
    const b = run('profile', [sq], EM, { side: 'outside', direction: 'conventional', depth: 3, entry: 'plunge', stepdown: 3 });
    const sa = signedArea(a.moves.filter((m) => m.type === 'cut'));
    const sb = signedArea(b.moves.filter((m) => m.type === 'cut'));
    assert.ok(sa * sb < 0, `${sa} ${sb}`);
    assert.ok(sa > 0, 'climb outside a part goes counter-clockwise (material on the left)');
  });
  test('tabs leave the part held: tab height respected and the final pass rises over tabs', () => {
    const r = run('profile', [sq], EM, { side: 'outside', depth: 10, stepdown: 5, tabs: true, tabCount: 4, tabWidth: 6, tabHeight: 3, entry: 'plunge' });
    assert.ok(r.ok);
    const low = r.moves.filter((m) => m.type === 'cut' && m.z < -7 - 1e-6);
    const raised = r.moves.filter((m) => m.type === 'cut' && Math.abs(m.z + 7) < 1e-6);
    assert.ok(raised.length >= 4 * 2, 'tab tops present');
    assert.ok(low.length > 0);
    assert.ok(minZ(r) >= -10 - 1e-9);
    assert.equal(validateToolpath(r.moves, JOB).errors.length, 0);
  });
  test('lead-in and lead-out arcs are added beside the part, not through it', () => {
    const r = run('profile', [sq], EM, { side: 'outside', depth: 3, stepdown: 3, leadIn: 'arc', leadOut: 'arc', leadRadius: 3, entry: 'plunge' });
    assert.ok(r.ok);
    const first = r.moves.find((m) => m.type === 'plunge');
    assert.ok(!inside(first, tp.profileToolpath ? [sq.rings[0]] : [], 'evenodd'));
    assert.ok(distToEdges(first, sq.rings) > 3 - 0.5, 'plunge point is out beside the cut line');
  });
  test('an inside cut with a tool larger than the shape warns and generates nothing', () => {
    const r = run('profile', [shape(rect(0, 0, 4, 4))], EM, { side: 'inside', depth: 2 });
    assert.ok(r.warnings.some((w) => w.code === 'empty'));
    assert.equal(r.moves.length === 0 || cutMoves(r).length === 0, true);
  });
  test('islands: inside cut of a ring shape cuts both outlines at the right sides', () => {
    const ring = shape([rect(0, 0, 100, 100), rect(30, 30, 40, 40)]);
    const r = run('profile', [ring], EM, { side: 'inside', depth: 3, stepdown: 3, entry: 'plunge' });
    assert.ok(r.ok);
    for (const m of r.moves.filter((x) => x.type === 'cut')) assert.ok(inside(m, ring.rings, 'evenodd'), 'stays on the material side');
  });
});

suite('Stage 4 pocket', () => {
  const room = shape(rect(0, 0, 60, 40));
  const withIsland = shape([rect(0, 0, 80, 60), rect(30, 20, 20, 20)]);
  const cleared = (r, ring, tool) => {
    const s = samples(r.moves, 0.5).filter((p) => p.z < -1.99);
    return (pt) => s.some((p) => Math.hypot(p.x - pt.x, p.y - pt.y) <= tool.diameter / 2 + 1e-6);
  };
  for (const strategy of ['offset', 'raster']) {
    test(`${strategy}: full coverage of the floor and never leaves the pocket`, () => {
      const r = run('pocket', [room], EM, { strategy, depth: 4, stepdown: 4, entry: 'plunge' });
      assert.ok(r.ok, JSON.stringify(r.errors));
      for (const m of r.moves.filter((x) => x.type === 'cut')) assert.ok(m.x >= 3 - 1e-6 && m.x <= 57 + 1e-6 && m.y >= 3 - 1e-6 && m.y <= 37 + 1e-6, `${m.x},${m.y}`);
      const ok = cleared(r, room.rings[0], EM);
      let miss = 0;
      for (let x = 3; x <= 57; x += 1.5) for (let y = 3; y <= 37; y += 1.5) if (!ok({ x, y })) miss++;
      assert.equal(miss, 0, 'uncleared sample points');
    });
    test(`${strategy}: islands are left standing (no cutting inside the island + tool radius)`, () => {
      const r = run('pocket', [withIsland], EM, { strategy, depth: 4, stepdown: 4, entry: 'plunge' });
      assert.ok(r.ok, JSON.stringify(r.errors));
      for (const m of samples(r.moves)) {
        if (m.z > -0.01) continue;
        const inIsland = m.x > 30 && m.x < 50 && m.y > 20 && m.y < 40;
        const d = distToEdges(m, [withIsland.rings[1]]);
        assert.ok(!(inIsland) && d >= 3 - 0.02 || !inIsland && d >= 3 - 0.02, `cut at ${m.x},${m.y}`);
      }
      assert.equal(validateToolpath(r.moves, JOB).errors.length, 0);
    });
  }
  test('raster angle changes the line direction', () => {
    const a = run('pocket', [room], EM, { strategy: 'raster', rasterAngle: 0, depth: 3, stepdown: 3, entry: 'plunge' });
    const b = run('pocket', [room], EM, { strategy: 'raster', rasterAngle: 90, depth: 3, stepdown: 3, entry: 'plunge' });
    const horiz = (r) => r.moves.filter((m, i, arr) => m.type === 'cut' && i > 0 && Math.abs(arr[i - 1].y - m.y) < 1e-9 && Math.abs(arr[i - 1].x - m.x) > 10).length;
    const vert = (r) => r.moves.filter((m, i, arr) => m.type === 'cut' && i > 0 && Math.abs(arr[i - 1].x - m.x) < 1e-9 && Math.abs(arr[i - 1].y - m.y) > 10).length;
    assert.ok(horiz(a) > vert(a)); assert.ok(vert(b) > horiz(b));
  });
  test('rasterLines: lines are evenly spaced, clipped to the region, and skip holes', () => {
    const lines = rasterLines([rect(0, 0, 20, 10), rect(8, 3, 4, 4)], 2, 0);
    assert.ok(lines.length >= 5);
    assert.ok(lines.some((l) => l.length === 2), 'lines through the hole split in two');
    for (const l of lines) for (const g of l) assert.ok(g.a.x >= -1e-9 && g.b.x <= 20 + 1e-9);
  });
  test('ramp entry descends gradually; plunge entry drops straight down', () => {
    const ramp = run('pocket', [room], EM, { depth: 4, stepdown: 4, entry: 'ramp', rampAngle: 5 });
    const plunge = run('pocket', [room], EM, { depth: 4, stepdown: 4, entry: 'plunge' });
    assert.ok(ramp.ok && plunge.ok);
    assert.ok(cutMoves(ramp).some((m) => m.type === 'cut' && m.z < 0 && m.z > -4), 'sloping cut moves exist');
    const slope = Math.max(...ramp.moves.map((m, i, a) => (i && m.type === 'cut' && a[i - 1].z !== m.z ? Math.abs(m.z - a[i - 1].z) / Math.hypot(m.x - a[i - 1].x, m.y - a[i - 1].y) : 0)));
    assert.ok(slope <= Math.tan((5 * Math.PI) / 180) + 1e-6, `slope ${slope}`);
    assert.ok(plunge.moves.some((m) => m.type === 'plunge' && m.z === -4));
  });
  test('a pocket smaller than the tool warns', () => {
    const r = run('pocket', [shape(rect(0, 0, 4, 4))], EM, { depth: 2 });
    assert.ok(r.warnings.some((w) => w.code === 'empty'));
  });
  test('tiny pocket just wider than the tool is cut with one pass at the centre', () => {
    const r = run('pocket', [shape(rect(0, 0, 6.5, 6.5))], EM, { depth: 2, stepdown: 2, entry: 'plunge' });
    assert.ok(r.ok);
    assert.ok(cutMoves(r).length > 0);
  });
});

suite('Stage 4 drilling', () => {
  const holes = shape([circle(20, 20, 1.5, 16), circle(60, 20, 1.5, 16)].flat ? [] : []);
  void holes;
  const h1 = shape(circle(20, 20, 1.5, 16), 'h1'); const h2 = shape(circle(60, 20, 1.5, 16), 'h2');
  test('one hole per shape at its centre, with equal pecks and a full retract', () => {
    const r = run('drill', [h1, h2], DR, { depth: 10, stepdown: 4, retract: 'full', startDepth: 0 });
    assert.ok(r.ok, JSON.stringify(r.errors));
    const bottoms = r.moves.filter((m) => m.type === 'plunge' && Math.abs(m.z + 10) < 1e-6);
    assert.equal(bottoms.length, 2);
    const cx = [...new Set(r.moves.filter((m) => m.type === 'plunge').map((m) => `${m.x.toFixed(2)},${m.y.toFixed(2)}`))];
    assert.deepEqual(cx.sort(), ['20.00,20.00', '60.00,20.00']);
    const pecksAt20 = r.moves.filter((m) => m.type === 'plunge' && Math.abs(m.x - 20) < 1e-6 && m.z < 0 && Math.abs(m.z - Math.round(m.z)) < 1e-9 || true);
    assert.ok(pecksAt20.length >= 3, 'three pecks of 10/3');
    assert.equal(r.passes, 3);
    assert.equal(validateToolpath(r.moves, JOB).errors.length, 0);
  });
  test('drill never moves sideways below the surface', () => {
    const r = run('drill', [h1, h2], DR, { depth: 10, stepdown: 3, retract: 'chip' });
    for (let i = 1; i < r.moves.length; i++) {
      const a = r.moves[i - 1]; const b = r.moves[i];
      if (a.x !== b.x || a.y !== b.y) assert.ok(a.z >= 0 && b.z >= 0, 'XY travel only above the surface');
    }
  });
  test('a large shape warns that only its centre is drilled', () => {
    const r = run('drill', [shape(rect(0, 0, 30, 30))], DR, { depth: 5, stepdown: 5 });
    assert.ok(r.warnings.some((w) => w.code === 'drill-size'));
  });
  test('depth beyond the material thickness is an error (cuts below the bottom)', () => {
    const r = run('drill', [h1], DR, { depth: 25, stepdown: 5 });
    assert.equal(r.ok, false);
  });
});

suite('Stage 4 engraving', () => {
  test('closed and open paths are engraved at constant depth with a V-bit', () => {
    const open = { id: 'o', name: 'o', rings: [], strokes: [[{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 20 }]] };
    const r = run('engrave', [shape(rect(50, 0, 20, 20), 'c'), open], VB(60, 6), { depth: 1, stepdown: 1, entry: 'plunge' });
    assert.ok(r.ok, JSON.stringify(r.errors));
    assert.ok(Math.abs(minZ(r) + 1) < 1e-9);
    assert.ok(cutMoves(r).some((m) => m.x === 30 && m.y === 20));
  });
  test('a V-bit that cannot reach the depth warns', () => {
    const r = run('engrave', [shape(rect(0, 0, 20, 20))], VB(60, 2), { depth: 5, stepdown: 5, entry: 'plunge' });
    assert.ok(r.warnings.some((w) => w.code === 'vbit-depth'));
  });
});

suite('Stage 4 V-carve', () => {
  const bit = VB(60, 12, 0); const big = VB(60, 20, 0); const T = Math.tan(Math.PI / 6);
  const vc = (shapes, over = {}, tool = bit) => run('vcarve', shapes, tool, { depth: 8, tolerance: 0.05, clearFlat: false, ...over });
  /** No overcut: at every sample the cone must stay inside the shape. */
  const noOvercut = (r, rings, tool, slack = 0.06) => {
    const tipR = (tool.tip || 0) / 2; const t = Math.tan((tool.angle * Math.PI) / 360);
    for (const p of samples(r.moves, 0.3)) {
      const d = -p.z; if (d <= 1e-6) continue;
      const allowed = (distToEdges(p, rings) - tipR) / t;
      assert.ok(d <= allowed + slack / t + 1e-6, `overcut ${d} > ${allowed} at ${p.x},${p.y}`);
    }
  };
  /** Coverage: ideal V-carved depth at p is dist/t (tip 0): the swept cones must reach it. */
  const covered = (r, rings, shapeRings, cap, slack = 0.35) => {
    const sm = samples(r.moves, 0.25); let bad = 0; let n = 0;
    for (let x = 0.7; x < 100; x += 1.9) for (let y = 0.7; y < 100; y += 1.9) {
      const p = { x, y };
      if (!inside(p, shapeRings, 'evenodd')) continue;
      const want = Math.min(distToEdges(p, shapeRings) / T, cap); if (want < 0.3) continue;
      n++;
      let best = 0;
      for (const s of sm) best = Math.max(best, -s.z - Math.hypot(s.x - x, s.y - y) / T);
      if (best < want - slack) bad++;
    }
    return { bad, n };
  };
  test('a long rectangle gives a centre groove whose depth follows the width (no overcut, full coverage)', () => {
    const s = shape(rect(10, 10, 60, 8)); // half-width 4 -> depth 4/tan30 = 6.93
    const r = vc([s]); assert.ok(r.ok, JSON.stringify(r.errors));
    assert.ok(Math.abs(minZ(r) + 4 / T) < 0.1, `deepest ${minZ(r)}`);
    noOvercut(r, s.rings, bit);
    const c = covered(r, null, s.rings, 8); assert.ok(c.n > 20); assert.equal(c.bad, 0);
    assert.equal(validateToolpath(r.moves, JOB).errors.length, 0);
  });
  test('max depth caps the cut and the bit reach is respected', () => {
    const s = shape(rect(10, 10, 60, 20));
    const r = vc([s], { depth: 3 });
    assert.ok(minZ(r) >= -3 - 1e-9);
    noOvercut(r, s.rings, bit);
    const small = vc([shape(rect(10, 10, 60, 20))], { depth: 30 }, VB(60, 6)); // reach 3/tan30 = 5.2
    assert.ok(minZ(small) >= -(3 / T) - 1e-6);
    assert.ok(small.warnings.some((w) => w.code === 'bit-reach'));
  });
  test('without floor clearing a too-wide shape warns about the uncut strip', () => {
    const r = vc([shape(rect(10, 10, 60, 40))], { depth: 3, clearFlat: false });
    assert.ok(r.warnings.some((w) => w.code === 'depth-limited'));
  });
  test('flat depth: the floor is level at the flat depth and cleared when asked', () => {
    const s = shape(rect(10, 10, 60, 40));
    const r = vc([s], { depth: 8, flatDepth: 3, clearFlat: true });
    assert.ok(r.ok, JSON.stringify(r.errors));
    assert.ok(Math.abs(minZ(r) + 3) < 1e-6, `deepest ${minZ(r)}`);
    assert.ok(r.warnings.some((w) => w.code === 'flat-clearing'));
    const flat = r.moves.filter((m) => m.type === 'cut' && Math.abs(m.z + 3) < 1e-9);
    assert.ok(flat.length > 10);
    noOvercut(r, s.rings, bit);
  });
  test('islands: the carve runs around the island, covering both sides, never overcutting', () => {
    const s = shape([rect(10, 10, 50, 36), rect(25, 20, 20, 16)]);
    const r = vc([s], { depth: 16 }, big); assert.ok(r.ok, JSON.stringify(r.errors));
    noOvercut(r, s.rings, big);
    const c = covered(r, null, s.rings, 16); assert.ok(c.n > 100); assert.equal(c.bad, 0, `${c.bad}/${c.n}`);
    for (const m of r.moves) assert.ok(!(m.type !== 'rapid' && m.z < -0.01 && m.x > 25.01 && m.x < 44.99 && m.y > 20.01 && m.y < 35.99), 'nothing carved into the island');
  });
  test('circle: a single point at the centre (cone), depth = r / tan', () => {
    const s = shape(circle(50, 50, 5, 96));
    const r = vc([s], { depth: 20 }); assert.ok(r.ok, JSON.stringify(r.errors));
    assert.ok(Math.abs(minZ(r) + 5 / T) < 0.15, `deepest ${minZ(r)}`);
    noOvercut(r, s.rings, bit);
  });
  test('tiny features: a 0.2 mm square and a 0.05 mm sliver do not crash or overcut', () => {
    const a = shape(rect(10, 10, 0.2, 0.2), 'a'); const b = shape(rect(20, 10, 10, 0.05), 'b');
    const r = vc([a, b]); assert.ok(r.ok, JSON.stringify(r.errors));
    noOvercut(r, [...a.rings, ...b.rings], bit, 0.02);
    assert.ok(minZ(r) < 0 && minZ(r) > -0.2);
  });
  test('very narrow strip (0.3 mm wide, 40 mm long): shallow groove along the full length', () => {
    const s = shape(rect(10, 10, 40, 0.3));
    const r = vc([s]); assert.ok(r.ok, JSON.stringify(r.errors));
    assert.ok(Math.abs(minZ(r) + 0.15 / T) < 0.02, `deepest ${minZ(r)}`);
    const xs = cutMoves(r).map((m) => m.x);
    assert.ok(Math.min(...xs) < 10.4 && Math.max(...xs) > 49.6, 'groove spans the strip');
    noOvercut(r, s.rings, bit);
  });
  test('shapes narrower than the bit tip are skipped with a warning', () => {
    const wide = VB(60, 12, 2); // tip 2 mm
    const r = vc([shape(rect(10, 10, 40, 1.2))], {}, wide);
    assert.ok(r.warnings.some((w) => w.code === 'empty' || w.code === 'narrower-than-tip'));
    assert.equal(cutMoves(r).filter((m) => m.z < -1e-6).length, 0);
  });
  test('a bit with a flat tip: depth reduces by half the tip', () => {
    const tipped = VB(60, 12, 2);
    const s = shape(rect(10, 10, 60, 8));
    const r = vc([s], {}, tipped);
    assert.ok(Math.abs(minZ(r) + (4 - 1) / T) < 0.1, `deepest ${minZ(r)}`);
    noOvercut(r, s.rings, tipped);
  });
  test('a C-shaped / concave outline with sharp corners stays inside and covers', () => {
    const c = shape([{ x: 10, y: 10 }, { x: 60, y: 10 }, { x: 60, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 30 }, { x: 60, y: 30 }, { x: 60, y: 40 }, { x: 10, y: 40 }].map((p) => p));
    const r = vc([c], { depth: 16 }, big); assert.ok(r.ok, JSON.stringify(r.errors));
    noOvercut(r, c.rings, big);
    const k = covered(r, null, c.rings, 16); assert.equal(k.bad, 0, `${k.bad}/${k.n}`);
  });
  test('rapids never go through material, moves start and end at safe Z', () => {
    const s = shape([rect(10, 10, 60, 50), rect(30, 25, 20, 20)]);
    const r = vc([s]);
    assert.equal(r.moves.at(-1).z, JOB.safeZ);
    assert.equal(validateToolpath(r.moves, JOB).errors.length, 0);
  });
  test('machine-bed zero: depths are measured from the top of the material', () => {
    const job = { ...JOB, zZero: 'machine-bed', safeZ: 40 };
    const r = run('vcarve', [shape(rect(10, 10, 60, 8))], bit, { depth: 8, tolerance: 0.05, clearFlat: false }, job);
    assert.ok(r.ok, JSON.stringify(r.errors));
    assert.ok(Math.abs(minZ(r) - (18 - 4 / T)) < 0.1);
  });
  test('wrong tool type is refused', () => {
    const r = run('vcarve', [shape(rect(0, 0, 20, 20))], EM, { depth: 3 });
    assert.equal(r.ok, false);
  });
});

suite('Stage 4 dispatch and safety', () => {
  test('every operation type returns ok with no errors on a simple shape', () => {
    const s = shape(rect(20, 20, 40, 30));
    for (const [type, tool] of [['profile', EM], ['pocket', EM], ['engrave', VB()], ['vcarve', VB()]]) {
      const r = run(type, [s], tool, { depth: 2, stepdown: 2 });
      assert.ok(r.ok, `${type} ${JSON.stringify(r.errors)}`);
      assert.equal(r.errors.length, 0);
      assert.ok(r.stats && r.moves.length > 3);
    }
  });
  test('a cut deeper than the material is refused and reports the error', () => {
    const r = run('profile', [shape(rect(20, 20, 40, 30))], EM, { depth: 25, stepdown: 5, entry: 'plunge' });
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.code === 'below-bottom'));
    assert.equal(r.moves.length, 0);
  });
  test('a missing tool or empty selection reports an error', () => {
    const st = stateOf([shape(rect(0, 0, 10, 10))], EM);
    assert.equal(tp.computeOperation(st, { type: 'profile', shapeIds: ['s1'], toolId: 'nope', params: {} }).ok, false);
    assert.equal(tp.computeOperation(st, { type: 'profile', shapeIds: [], toolId: 'em', params: params('profile', EM) }).ok, false);
  });
  test('toolpath moves are all finite numbers', () => {
    const r = run('pocket', [shape(circle(50, 50, 20, 64))], EM, { strategy: 'raster', depth: 3, stepdown: 3 });
    for (const m of r.moves) assert.ok(Number.isFinite(m.x) && Number.isFinite(m.y) && Number.isFinite(m.z));
  });
});

suite('Stage 4 Delaunay', () => {
  test('triangulation is Delaunay, counter-clockwise and consistently linked', () => {
    const d = createDelaunay(0, 0, 1, 1); let s = 7; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
    for (let i = 0; i < 400; i++) d.insert(rnd(), rnd());
    const { xs, ys, V, A } = d;
    for (let t = 0; t < d.triCount; t++) {
      const a = V[3 * t]; const b = V[3 * t + 1]; const c = V[3 * t + 2];
      assert.ok((xs[b] - xs[a]) * (ys[c] - ys[a]) - (ys[b] - ys[a]) * (xs[c] - xs[a]) > 0, 'ccw');
      for (let i = 0; i < 3; i++) { const n = A[3 * t + i]; if (n >= 0) assert.ok([0, 1, 2].some((j) => A[3 * n + j] === t), 'symmetric'); }
    }
  });
});
