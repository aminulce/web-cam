import { suite, test, assert } from './harness.js';
import { rect, area, rng, bounds as ringBounds } from './helpers.js';
import * as M from '../design/matrix.js';
import { flattenSubpath, subpathsBounds, transformSubpaths, cloneSubpaths, segmentCount } from '../design/flatten.js';
import * as B from '../design/builders.js';
import * as E from '../design/path-edit.js';
import { breakApart } from '../design/break-apart.js';
import { parseSvg as parseSvgForBreak } from '../io/import/svg.js';
import { finishImport as finishForBreak } from '../io/import/common.js';
import { createStore } from '../state/store.js';
import { validateState } from '../state/schema.js';
import { ValidationError } from '../state/job.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);
const nearPt = (p, q, eps = 1e-9) => { near(p.x, q.x, eps); near(p.y, q.y, eps); };
const ringsOf = (sps, tol = 0.005) => sps.filter((s) => s.closed).map((s) => flattenSubpath(s, tol));

suite('design: matrices', () => {
  test('translate, rotate, scale and mirror map points correctly', () => {
    nearPt(M.apply(M.translate(3, -2), { x: 1, y: 1 }), { x: 4, y: -1 });
    nearPt(M.apply(M.rotate(Math.PI / 2), { x: 1, y: 0 }), { x: 0, y: 1 });
    nearPt(M.apply(M.rotate(Math.PI / 2, 10, 10), { x: 11, y: 10 }), { x: 10, y: 11 });
    nearPt(M.apply(M.scale(2, 3, 1, 1), { x: 2, y: 2 }), { x: 3, y: 4 });
    nearPt(M.apply(M.scale(2, 3, 1, 1), { x: 1, y: 1 }), { x: 1, y: 1 }, 1e-12);
    nearPt(M.apply(M.flipX(5), { x: 7, y: 3 }), { x: 3, y: 3 });
    nearPt(M.apply(M.flipY(5), { x: 7, y: 3 }), { x: 7, y: 7 });
    nearPt(M.apply(M.mirrorAcross({ x: 0, y: 0 }, { x: 1, y: 1 }), { x: 4, y: 0 }), { x: 0, y: 4 });
    nearPt(M.apply(M.mirrorAcross({ x: 0, y: 2 }, { x: 5, y: 2 }), { x: 3, y: 5 }), { x: 3, y: -1 });
    assert.throws(() => M.mirrorAcross({ x: 1, y: 1 }, { x: 1, y: 1 }), RangeError);
  });
  test('mul applies the right matrix first; invert round-trips; det sign flags mirroring', () => {
    const A = M.translate(10, 0);
    const R = M.rotate(Math.PI / 2);
    nearPt(M.apply(M.mul(A, R), { x: 1, y: 0 }), { x: 10, y: 1 }); // rotate, then translate
    nearPt(M.apply(M.mul(R, A), { x: 1, y: 0 }), { x: 0, y: 11 }); // translate, then rotate
    const rand = rng(5);
    for (let i = 0; i < 50; i++) {
      const m = M.compose(M.translate(rand.range(-9, 9), rand.range(-9, 9)), M.rotate(rand.range(-3, 3)), M.scale(rand.range(0.2, 4), rand.range(0.2, 4)));
      const p = { x: rand.range(-50, 50), y: rand.range(-50, 50) };
      nearPt(M.apply(M.invert(m), M.apply(m, p)), p, 1e-9);
    }
    assert.ok(M.det(M.flipX(0)) < 0 && M.det(M.rotate(1)) > 0);
    assert.throws(() => M.invert([1, 2, 2, 4, 0, 0]), RangeError);
    near(M.det(M.rotate(0.7)), 1, 1e-12);
  });
});

suite('design: flattening and builders', () => {
  test('a line-only subpath flattens to exactly its nodes', () => {
    const sp = B.rectSubpaths(0, 0, 10, 5)[0];
    assert.deepEqual(flattenSubpath(sp, 0.005), rect(0, 0, 10, 5));
    const open = B.polylineSubpaths([{ x: 0, y: 0 }, { x: 3, y: 4 }, { x: 6, y: 0 }])[0];
    assert.equal(flattenSubpath(open, 0.005).length, 3);
    assert.equal(segmentCount(open), 2);
    assert.equal(segmentCount(B.rectSubpaths(0, 0, 1, 1)[0]), 4);
  });
  test('circle: radial error is within the Bezier approximation bound and the area matches', () => {
    for (const r of [1, 10, 50]) {
      const pts = flattenSubpath(B.circleSubpaths(3, -4, r)[0], 0.005);
      let worst = 0;
      for (const p of pts) worst = Math.max(worst, Math.abs(Math.hypot(p.x - 3, p.y + 4) - r));
      assert.ok(worst <= 0.005 + 0.0003 * r, `r=${r} err=${worst}`);
      assert.approx(Math.abs(area([pts])), Math.PI * r * r, 2 * Math.PI * r * 0.005 + Math.PI * r * r * 0.002); // inscribed polygon loses about perimeter * tolerance
    }
  });
  test('flatten tolerance controls the point count and the chord error', () => {
    const sp = B.circleSubpaths(0, 0, 40)[0];
    const coarse = flattenSubpath(sp, 0.5);
    const fine = flattenSubpath(sp, 0.001);
    assert.ok(fine.length > coarse.length * 5);
    let worst = 0;
    for (const p of coarse) worst = Math.max(worst, Math.abs(Math.hypot(p.x, p.y) - 40));
    assert.ok(worst < 0.5 + 0.02);
  });
  test('ellipse with rotation keeps its area and rotates its axes', () => {
    const sp = B.ellipseSubpaths(0, 0, 20, 10, Math.PI / 2);
    const pts = flattenSubpath(sp[0], 0.005);
    const b = ringBounds([pts]);
    assert.approx(b.maxX, 10, 0.01);
    assert.approx(b.maxY, 20, 0.01);
    assert.approx(Math.abs(area([pts])), Math.PI * 200, 2);
  });
  test('polygon has the requested number of vertices on the circle; stars alternate radii; sides < 3 throw', () => {
    const hex = B.polygonSubpaths(5, 5, 10, 6, 0)[0];
    assert.equal(hex.nodes.length, 6);
    for (const n of hex.nodes) near(Math.hypot(n.x - 5, n.y - 5), 10, 1e-9);
    nearPt(hex.nodes[0], { x: 15, y: 5 });
    const star = B.polygonSubpaths(0, 0, 10, 5, Math.PI / 2, 0.4)[0];
    assert.equal(star.nodes.length, 10);
    near(Math.hypot(star.nodes[1].x, star.nodes[1].y), 4, 1e-9);
    assert.throws(() => B.polygonSubpaths(0, 0, 1, 2), RangeError);
  });
  test('three-point arc passes through the middle point, ends at the end points and has the right sweep', () => {
    const rand = rng(9);
    for (let i = 0; i < 60; i++) {
      const c = { x: rand.range(-20, 20), y: rand.range(-20, 20) };
      const r = rand.range(2, 30);
      const a0 = rand.range(0, 6.28);
      const sweep = rand.range(0.3, 5.8) * (rand() < 0.5 ? 1 : -1);
      const at = (t) => ({ x: c.x + r * Math.cos(a0 + sweep * t), y: c.y + r * Math.sin(a0 + sweep * t) });
      const sp = B.arcSubpaths(at(0), at(0.5), at(1))[0];
      assert.equal(sp.closed, false);
      nearPt(sp.nodes[0], at(0), 1e-9);
      nearPt(sp.nodes[sp.nodes.length - 1], at(1), 1e-9);
      assert.equal(sp.nodes.length, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9) + 1, 'segments are at most 90 degrees');
      const pts = flattenSubpath(sp, 0.002);
      for (const p of pts) assert.ok(Math.abs(Math.hypot(p.x - c.x, p.y - c.y) - r) < 0.002 + r * 3e-4, 'points lie on the circle');
      let closest = Infinity;
      for (const p of pts) closest = Math.min(closest, Math.hypot(p.x - at(0.5).x, p.y - at(0.5).y));
      assert.ok(closest < 0.2 + r * 0.02, `arc passes near the through-point (${closest})`);
    }
  });
  test('collinear arc points degrade to a line; circleThrough rejects collinear input', () => {
    const sp = B.arcSubpaths({ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 })[0];
    assert.equal(sp.nodes.length, 2);
    assert.equal(B.circleThrough({ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 5, y: 5 }), null);
    const c = B.circleThrough({ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 });
    near(c.cx, 0, 1e-12); near(c.cy, 0, 1e-12); near(c.r, 1, 1e-12);
  });
  test('transformSubpaths moves handles with their nodes and does not mutate the input', () => {
    const sp = B.circleSubpaths(0, 0, 10);
    const copy = JSON.stringify(sp);
    const t = transformSubpaths(M.translate(5, 5), sp);
    assert.equal(JSON.stringify(sp), copy);
    nearPt(t[0].nodes[0].b, { x: sp[0].nodes[0].b.x + 5, y: sp[0].nodes[0].b.y + 5 });
    const b1 = subpathsBounds(sp);
    const b2 = subpathsBounds(t);
    near(b2.minX - b1.minX, 5, 1e-9);
    assert.equal(subpathsBounds([]), null);
  });
});

suite('design: node editing', () => {
  const pathOf = () => B.polylineSubpaths([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], true);
  test('moveNodes moves nodes and their handles, ignores duplicates and does not mutate', () => {
    const c = B.circleSubpaths(0, 0, 10);
    const before = JSON.stringify(c);
    const moved = E.moveNodes(c, [{ sp: 0, i: 0 }, { sp: 0, i: 0 }], 3, -2);
    assert.equal(JSON.stringify(c), before);
    nearPt(moved[0].nodes[0], { x: 13, y: -2 });
    nearPt(moved[0].nodes[0].b, { x: c[0].nodes[0].b.x + 3, y: c[0].nodes[0].b.y - 2 });
    nearPt(moved[0].nodes[1], c[0].nodes[1]);
    assert.throws(() => E.moveNodes(c, [{ sp: 0, i: 9 }], 1, 1), RangeError);
  });
  test('moving a handle of a smooth node keeps the other handle collinear; symmetric mirrors length; cusp / Alt do not', () => {
    const c = B.circleSubpaths(0, 0, 10); // nodes are 'symmetric'
    let out = E.moveHandle(c, { sp: 0, i: 0 }, 'b', 10, 8);
    const n = out[0].nodes[0];
    nearPt({ x: n.x - n.a.x, y: n.y - n.a.y }, { x: n.b.x - n.x, y: n.b.y - n.y });
    out = E.moveHandle(c, { sp: 0, i: 0 }, 'b', 10, 8, { independent: true });
    nearPt(out[0].nodes[0].a, c[0].nodes[0].a);
    const smooth = E.setNodeType(c, [{ sp: 0, i: 0 }], 'smooth');
    out = E.moveHandle(smooth, { sp: 0, i: 0 }, 'b', 10, 8);
    const s = out[0].nodes[0];
    const la = Math.hypot(s.a.x - s.x, s.a.y - s.y);
    near(la, Math.hypot(smooth[0].nodes[0].a.x - 10, smooth[0].nodes[0].a.y), 1e-9); // length kept
    near((s.b.x - s.x) * (s.a.y - s.y) - (s.b.y - s.y) * (s.a.x - s.x), 0, 1e-9); // collinear
    const cusp = E.setNodeType(c, [{ sp: 0, i: 0 }], 'cusp');
    out = E.moveHandle(cusp, { sp: 0, i: 0 }, 'b', 10, 8);
    nearPt(out[0].nodes[0].a, c[0].nodes[0].a);
    assert.throws(() => E.moveHandle(c, { sp: 0, i: 0 }, 'z', 0, 0), RangeError);
  });
  test('inserting a node on a curve keeps the outline identical; on a line it lands on the line', () => {
    const c = B.circleSubpaths(0, 0, 10);
    const { subpaths, index } = E.insertNode(c, 0, 1, 0.37);
    assert.equal(subpaths[0].nodes.length, 5);
    assert.equal(index, 2);
    const a = flattenSubpath(c[0], 0.0005);
    const b = flattenSubpath(subpaths[0], 0.0005);
    for (const p of b) {
      let d = Infinity;
      for (let i = 0; i < a.length; i++) {
        const q = a[i]; const r = a[(i + 1) % a.length];
        const dx = r.x - q.x; const dy = r.y - q.y; const l2 = dx * dx + dy * dy;
        const t = Math.max(0, Math.min(1, ((p.x - q.x) * dx + (p.y - q.y) * dy) / l2));
        d = Math.min(d, Math.hypot(p.x - q.x - t * dx, p.y - q.y - t * dy));
      }
      assert.ok(d < 0.002, `outline moved by ${d}`);
    }
    near(Math.abs(area([a])), Math.abs(area([b])), 0.05);
    const line = E.insertNode(pathOf(), 0, 0, 0.25).subpaths;
    nearPt(line[0].nodes[1], { x: 2.5, y: 0 });
    assert.throws(() => E.insertNode(c, 0, 1, 0), RangeError);
    assert.throws(() => E.insertNode(c, 0, 9, 0.5), RangeError);
  });
  test('deleting nodes; a subpath left with one node disappears', () => {
    const p = E.deleteNodes(pathOf(), [{ sp: 0, i: 1 }]);
    assert.equal(p[0].nodes.length, 3);
    assert.equal(E.deleteNodes(B.lineSubpaths({ x: 0, y: 0 }, { x: 1, y: 1 }), [{ sp: 0, i: 0 }]).length, 0);
  });
  test('line <-> curve segment conversion', () => {
    const curved = E.setSegmentType(pathOf(), 0, 0, 'curve');
    assert.ok(curved[0].nodes[0].b && curved[0].nodes[1].a);
    assert.ok(flattenSubpath(curved[0], 0.005).length >= 4);
    const back = E.setSegmentType(curved, 0, 0, 'line');
    assert.ok(!back[0].nodes[0].b && !back[0].nodes[1].a);
    assert.deepEqual(flattenSubpath(back[0], 0.005), rect(0, 0, 10, 10));
    assert.throws(() => E.setSegmentType(pathOf(), 0, 0, 'wiggly'), RangeError);
  });
  test('smooth node creation makes collinear handles along the neighbours', () => {
    const s = E.setNodeType(pathOf(), [{ sp: 0, i: 1 }], 'smooth');
    const n = s[0].nodes[1];
    assert.ok(n.a && n.b && n.type === 'smooth');
    near((n.b.x - n.x) * (n.a.y - n.y) - (n.b.y - n.y) * (n.a.x - n.x), 0, 1e-9);
  });
  test('closing, breaking and joining paths', () => {
    const open = B.polylineSubpaths([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]);
    const closed = E.closeSubpath(open, 0);
    assert.equal(closed[0].closed, true);
    assert.throws(() => E.closeSubpath(B.lineSubpaths({ x: 0, y: 0 }, { x: 1, y: 1 }), 0), RangeError);
    const broken = E.breakAtNode(closed, 0, 2);
    assert.equal(broken[0].closed, false);
    assert.equal(broken[0].nodes.length, 5);
    nearPt(broken[0].nodes[0], { x: 10, y: 10 });
    nearPt(broken[0].nodes[4], { x: 10, y: 10 });
    const split = E.breakAtNode(open, 0, 1);
    assert.equal(split.length, 2);
    assert.throws(() => E.breakAtNode(open, 0, 0), RangeError);
    const pieces = [
      { closed: false, nodes: [{ x: 0, y: 0 }, { x: 10, y: 0 }] },
      { closed: false, nodes: [{ x: 10, y: 10 }, { x: 10, y: 0.004 }] }, // end meets the first piece's end (reversed)
      { closed: false, nodes: [{ x: 10, y: 10 }, { x: 0, y: 10 }, { x: 0, y: 0.003 }] },
    ];
    const j = E.joinOpenSubpaths(pieces, 0.01);
    assert.equal(j.subpaths.length, 1);
    assert.equal(j.subpaths[0].closed, true);
    assert.ok(j.joined >= 3);
    assert.approx(Math.abs(area([flattenSubpath(j.subpaths[0], 0.01)])), 100, 0.2);
    const far = E.joinOpenSubpaths([pieces[0], { closed: false, nodes: [{ x: 50, y: 50 }, { x: 60, y: 60 }] }], 0.01);
    assert.equal(far.subpaths.length, 2);
    assert.equal(far.joined, 0);
  });
  test('reverseSubpath swaps direction and handles; the outline is unchanged', () => {
    const arc = B.arcSubpaths({ x: 10, y: 0 }, { x: 0, y: 10 }, { x: -10, y: 0 });
    const r = E.reverseSubpath(arc, 0);
    nearPt(r[0].nodes[0], { x: -10, y: 0 });
    const a = flattenSubpath(arc[0], 0.002);
    const b = flattenSubpath(r[0], 0.002).reverse();
    assert.equal(a.length, b.length);
    a.forEach((p, i) => nearPt(p, b[i], 1e-9));
  });
  test('nearestOnSubpath finds the segment and parameter', () => {
    const sp = pathOf()[0];
    const h = E.nearestOnSubpath(sp, { x: 10.5, y: 4 });
    assert.equal(h.seg, 1);
    near(h.t, 0.4, 1e-9);
    near(h.dist, 0.5, 1e-9);
  });
  test('node editing is pure on random sequences (inputs never change)', () => {
    const rand = rng(31);
    let sp = B.circleSubpaths(0, 0, 10);
    for (let i = 0; i < 40; i++) {
      const before = JSON.stringify(sp);
      const n = sp[0].nodes.length;
      const pick = rand.int(0, 3);
      let next;
      if (pick === 0) next = E.moveNodes(sp, [{ sp: 0, i: rand.int(0, n - 1) }], rand.range(-2, 2), rand.range(-2, 2));
      else if (pick === 1) next = E.insertNode(sp, 0, rand.int(0, segmentCount(sp[0]) - 1), rand.range(0.1, 0.9)).subpaths;
      else if (pick === 2 && n > 3) next = E.deleteNodes(sp, [{ sp: 0, i: rand.int(0, n - 1) }]);
      else next = E.setNodeType(sp, [{ sp: 0, i: rand.int(0, n - 1) }], ['cusp', 'smooth', 'symmetric'][rand.int(0, 2)]);
      assert.equal(JSON.stringify(sp), before);
      sp = next;
      assert.ok(sp[0].nodes.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y)));
    }
    assert.ok(cloneSubpaths(sp)[0] !== sp[0]);
  });
});

suite('state v3: shapes as editable paths', () => {
  const make = () => {
    const st = createStore();
    st.dispatch({ type: 'shapes/add', shape: { name: 'Disc', subpaths: B.circleSubpaths(100, 100, 20) } });
    st.dispatch({ type: 'shapes/add', shape: { name: 'Box', rings: [rect(200, 100, 30, 30)] } });
    return st;
  };
  test('a path shape carries subpaths and derived rings; polygons added as rings become line subpaths', () => {
    const s = make().getState();
    assert.equal(s.shapes[0].subpaths[0].nodes.length, 4);
    assert.ok(s.shapes[0].rings[0].length > 40);
    assert.equal(s.shapes[1].subpaths[0].nodes.length, 4);
    assert.deepEqual(s.shapes[1].rings[0], rect(200, 100, 30, 30));
    assert.ok(validateState(s).ok);
  });
  test('open paths produce strokes but no rings; closing them produces a ring', () => {
    const st = createStore();
    st.dispatch({ type: 'shapes/add', shape: { name: 'L', subpaths: B.polylineSubpaths([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]) } });
    let sh = st.getState().shapes[0];
    assert.equal(sh.rings.length, 0);
    assert.equal(sh.strokes.length, 1);
    st.dispatch({ type: 'shapes/setPath', id: sh.id, subpaths: E.closeSubpath(sh.subpaths, 0) });
    sh = st.getState().shapes[0];
    assert.equal(sh.rings.length, 1);
    assert.equal(sh.strokes.length, 0);
    st.undo();
    assert.equal(st.getState().shapes[0].rings.length, 0);
  });
  test('transform applies a matrix to nodes, handles and derived rings; undo restores the exact previous state', () => {
    const st = make();
    const before = st.getState();
    st.dispatch({ type: 'shapes/transform', ids: ['s1'], matrix: M.compose(M.translate(50, 0), M.rotate(Math.PI / 2, 100, 100)) });
    const after = st.getState().shapes[0];
    nearPt(after.subpaths[0].nodes[0], { x: 50 + 100, y: 100 + 20 }, 1e-9);
    const b = ringBounds(after.rings);
    assert.approx((b.minX + b.maxX) / 2, 150, 0.01);
    assert.equal(st.getState().shapes[1], before.shapes[1], 'untouched shapes keep their reference');
    st.undo();
    assert.equal(st.getState(), before);
    st.redo();
    assert.deepEqual(st.getState().shapes[0], after);
  });
  test('transform rejects bad matrices and unknown ids; an identity matrix is a no-op without a history entry', () => {
    const st = make();
    const depth = st.undoDepth();
    for (const m of [[1, 0, 0, 1, NaN, 0], [0, 0, 0, 0, 1, 1], [1, 2, 2, 4, 0, 0], [1, 2, 3], 'x', null]) {
      assert.throws(() => st.dispatch({ type: 'shapes/transform', ids: ['s1'], matrix: m }), ValidationError);
    }
    assert.throws(() => st.dispatch({ type: 'shapes/transform', ids: ['nope'], matrix: M.translate(1, 1) }), ValidationError);
    st.dispatch({ type: 'shapes/transform', ids: ['s1'], matrix: M.IDENTITY.slice() });
    assert.equal(st.undoDepth(), depth);
    assert.throws(() => st.dispatch({ type: 'shapes/transform', ids: ['s1'], matrix: M.translate(1e9, 0) }), ValidationError);
  });
  test('translate keeps working and equals a translation matrix', () => {
    const a = make();
    const b = make();
    a.dispatch({ type: 'shapes/translate', ids: ['s1', 's2'], dx: 7.5, dy: -3 });
    b.dispatch({ type: 'shapes/transform', ids: ['s1', 's2'], matrix: M.translate(7.5, -3) });
    assert.deepEqual(a.getState(), b.getState());
  });
  test('transformEach moves each item differently in one undo step, and rejects overlapping items', () => {
    const st = make();
    const d = st.undoDepth();
    st.dispatch({ type: 'shapes/transformEach', items: [{ ids: ['s1'], matrix: M.translate(1, 0) }, { ids: ['s2'], matrix: M.translate(0, 5) }] });
    assert.equal(st.undoDepth(), d + 1);
    nearPt(st.getState().shapes[0].subpaths[0].nodes[0], { x: 121, y: 100 });
    assert.equal(st.getState().shapes[1].rings[0][0].y, 105);
    assert.throws(() => st.dispatch({ type: 'shapes/transformEach', items: [{ ids: ['s1'], matrix: M.translate(1, 0) }, { ids: ['s1'], matrix: M.translate(2, 0) }] }), ValidationError);
    st.undo();
    assert.equal(st.getState().shapes[1].rings[0][0].y, 100);
  });
  test('mirroring flips the outline; transforming twice by an involution returns the original geometry', () => {
    const st = make();
    const orig = st.getState().shapes[1].rings[0];
    const m = M.flipX(215);
    st.dispatch({ type: 'shapes/transform', ids: ['s2'], matrix: m });
    st.dispatch({ type: 'shapes/transform', ids: ['s2'], matrix: m });
    const back = st.getState().shapes[1].rings[0];
    back.forEach((p, i) => nearPt(p, orig[i], 1e-9));
  });
  test('copy creates new shapes with new ids, the matrix applied, one undo step; groups are copied as new groups', () => {
    const st = make();
    st.dispatch({ type: 'shapes/group', ids: ['s1', 's2'] });
    const g = st.getState().shapes[0].group;
    assert.ok(/^g\d+$/.test(g));
    const d = st.undoDepth();
    st.dispatch({ type: 'shapes/copy', items: [{ ids: ['s1', 's2'], matrix: M.translate(0, 100) }, { ids: ['s2'], matrix: M.translate(0, 200) }] });
    const s = st.getState();
    assert.equal(st.undoDepth(), d + 1);
    assert.equal(s.shapes.length, 5);
    const ids = s.shapes.map((x) => x.id);
    assert.equal(new Set(ids).size, 5);
    const copyA = s.shapes.slice(2, 4);
    assert.equal(copyA[0].group, copyA[1].group);
    assert.notEqual(copyA[0].group, g);
    assert.equal(s.shapes[4].group !== g && s.shapes[4].group !== copyA[0].group, true);
    assert.equal(s.shapes[3].rings[0][0].y, 200);
    assert.ok(validateState(s).ok);
    st.undo();
    assert.equal(st.getState().shapes.length, 2);
    st.redo();
    assert.deepEqual(st.getState().shapes.map((x) => x.id), ids, 'redo reproduces identical ids');
  });
  test('group and ungroup: merging groups, refusing single shapes, no-op ungroup, undo', () => {
    const st = make();
    st.dispatch({ type: 'shapes/add', shape: { name: 'C', rings: [rect(0, 0, 5, 5)] } });
    assert.throws(() => st.dispatch({ type: 'shapes/group', ids: ['s1'] }), ValidationError);
    st.dispatch({ type: 'shapes/group', ids: ['s1', 's2'] });
    st.dispatch({ type: 'shapes/group', ids: ['s2', 's3'] }); // s1 comes along through its group
    const groups = new Set(st.getState().shapes.map((s) => s.group));
    assert.equal(groups.size, 1);
    st.dispatch({ type: 'shapes/ungroup', ids: ['s3'] });
    assert.ok(st.getState().shapes.every((s) => s.group === null));
    const depth = st.undoDepth();
    st.dispatch({ type: 'shapes/ungroup', ids: ['s1'] });
    assert.equal(st.undoDepth(), depth, 'ungrouping ungrouped shapes records nothing');
    st.undo();
    assert.equal(new Set(st.getState().shapes.map((s) => s.group)).size, 1);
  });
  test('setPath validates and replaces geometry; operations on a shape that loses its outline refuse the edit', () => {
    const st = make();
    st.dispatch({ type: 'tools/add', tool: {} });
    st.dispatch({ type: 'ops/add', op: { type: 'profile', shapeIds: ['s1'], toolId: 't3' } });
    const sh = st.getState().shapes[0];
    const opened = E.breakAtNode(sh.subpaths, 0, 0);
    const err = assert.throws(() => st.dispatch({ type: 'shapes/setPath', id: 's1', subpaths: opened }), ValidationError);
    assert.ok(/closed outline/.test(err.message), err.message);
    assert.equal(st.getState().shapes[0], sh, 'refused edit leaves the state alone');
    assert.throws(() => st.dispatch({ type: 'shapes/setPath', id: 's1', subpaths: [{ closed: true, nodes: [{ x: NaN, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 0 }] }] }), ValidationError);
    assert.throws(() => st.dispatch({ type: 'shapes/setPath', id: 's1', subpaths: [] }), ValidationError);
    assert.throws(() => st.dispatch({ type: 'shapes/setPath', id: 'zzz', subpaths: sh.subpaths }), ValidationError);
    st.dispatch({ type: 'shapes/setPath', id: 's1', subpaths: E.moveNodes(sh.subpaths, [{ sp: 0, i: 0 }], 5, 0) });
    assert.notEqual(st.getState().shapes[0].rings, sh.rings);
  });
  test('shape definitions are validated: node types, groups, handles, kinds and counts', () => {
    const st = createStore();
    const add = (shape) => st.tryDispatch({ type: 'shapes/add', shape }).ok;
    const good = { name: 'a', subpaths: B.rectSubpaths(0, 0, 5, 5) };
    assert.equal(add(good), true);
    assert.equal(add({ ...good, kind: 'weird' }), false);
    assert.equal(add({ ...good, fill: 'both' }), false);
    assert.equal(add({ ...good, group: 'x1' }), false);
    assert.equal(add({ ...good, group: 'g99' }), false, 'group ids must stay below nextId');
    assert.equal(add({ ...good, text: { content: 'x' } }), false);
    assert.equal(add({ ...good, kind: 'text' }), false, 'text shapes need text settings');
    assert.equal(add({ name: 'a', subpaths: [{ closed: true, nodes: [{ x: 0, y: 0 }, { x: 1, y: 0 }] }] }), false, 'closed needs 3 nodes');
    assert.equal(add({ name: 'a', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }] }] }), false);
    assert.equal(add({ name: 'a', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 1, y: 1, b: { x: NaN, y: 0 } }] }] }), false);
    assert.equal(add({ name: 'a', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 1, y: 1, type: 'wavy' }] }] }), false);
    assert.equal(add({ name: 'a', subpaths: [{ closed: 'yes', nodes: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }] }), false);
    assert.equal(add({ name: 'a', subpaths: 'nope' }), false);
    assert.equal(add({ name: 'a', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 1e9, y: 1 }] }] }), false);
    assert.equal(st.getState().shapes.length, 1);
  });
  test('unit conversion converts subpaths and handles and re-derives rings', () => {
    const st = make();
    st.dispatch({ type: 'job/setUnits', units: 'in' });
    const s = st.getState().shapes[0];
    near(s.subpaths[0].nodes[0].x, 120 / 25.4, 1e-6);
    near(s.subpaths[0].nodes[0].b.y, (100 + 20 * B.KAPPA) / 25.4, 1e-6);
    const b = ringBounds(s.rings);
    near(b.maxX - b.minX, 40 / 25.4, 0.001);
    assert.ok(validateState(st.getState()).ok);
    st.undo();
    near(st.getState().shapes[0].subpaths[0].nodes[0].x, 120, 1e-9);
  });
  test('v2 project files (polygons only) load as editable paths with identical rings', () => {
    const v2 = {
      schemaVersion: 2, projectName: 'Old', nextId: 2,
      job: { units: 'mm', material: { width: 300, height: 200, thickness: 12 }, zeroPosition: 'bottom-left', zZero: 'material-top', safeZ: 8 },
      shapes: [{ id: 's1', name: 'Box', rings: [rect(5, 5, 20, 10)] }], tools: [], operations: [],
    };
    return import('../io/project-file.js').then(({ parseProject }) => {
      const { state } = parseProject(JSON.stringify({ format: 'web-cam-project', schemaVersion: 2, state: v2 }));
      assert.equal(state.schemaVersion, 4);
      assert.deepEqual(state.shapes[0].rings[0], rect(5, 5, 20, 10));
      assert.equal(state.shapes[0].subpaths[0].nodes.length, 4);
    });
  });
  test('save/load round trip preserves curves, handles, groups and node types exactly', () => {
    const st = make();
    st.dispatch({ type: 'shapes/group', ids: ['s1', 's2'] });
    st.dispatch({ type: 'shapes/add', shape: { name: 'Arc', subpaths: B.arcSubpaths({ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 0 }) } });
    return import('../io/project-file.js').then(({ serializeProject, parseProject }) => {
      const text = serializeProject(st.getState());
      assert.ok(!text.includes('"rings"'), 'derived geometry is not stored');
      assert.deepEqual(parseProject(text).state, st.getState());
    });
  });
});

suite('design: break apart', () => {
  const sp = (pts, closed = true) => ({ closed, nodes: pts.map((p) => ({ x: p.x, y: p.y })) });
  test('separate letters with their holes, an island inside a hole on its own, open paths on their own', () => {
    const O = [sp(rect(0, 0, 10, 10)), sp(rect(3, 3, 4, 4))]; // "O" with its counter
    const B = [sp(rect(20, 0, 10, 10)), sp(rect(22, 2, 2, 2)), sp(rect(22, 6, 2, 2))]; // two counters, holes run either way
    B[2].nodes.reverse();
    const ring = [sp(rect(40, 0, 20, 20)), sp(rect(42, 2, 16, 16)), sp(rect(45, 5, 4, 4))]; // island inside the hole
    const line = [sp([{ x: 0, y: -5 }, { x: 60, y: -5 }], false)];
    const parts = breakApart([...B, ...line, ...ring, ...O], 0.01);
    assert.equal(parts.length, 5);
    assert.deepEqual(parts.map((p) => p.length), [2, 3, 2, 1, 1], 'reading order: O, B, ring+hole, island, then the lower line');
    assert.equal(parts[0][0], O[0]); assert.equal(parts[0][1], O[1]);
    assert.equal(parts[3][0], ring[2]);
    assert.equal(parts[4][0], line[0]);
  });
  test('one outline stays one piece', () => {
    assert.equal(breakApart([sp(rect(0, 0, 5, 5)), sp(rect(1, 1, 1, 1))], 0.01).length, 1);
  });
  test('an SVG word stored as one <path> breaks into its letters through the store', () => {
    // "lo i": l, o (with hole), i stem and i dot, all in one path element
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="20mm" viewBox="0 0 100 20"><path d="M0 0H3V15H0Z M10 5H20V15H10Z M13 8V12H17V8Z M30 5H33V15H30Z M30 0H33V3H30Z"/></svg>';
    const res = finishForBreak(parseSvgForBreak(svg), { targetUnits: 'mm' });
    assert.equal(res.shapes.length, 1, 'imported as a single shape');
    const st = createStore();
    st.dispatch({ type: 'shapes/replace', remove: [], add: res.shapes });
    const s = st.getState().shapes[0];
    const parts = breakApart(s.subpaths, 0.01);
    assert.deepEqual(parts.map((p) => p.length), [1, 2, 1, 1], 'l, o (with its hole), i stem, i dot');
    st.dispatch({ type: 'shapes/replace', remove: [s.id], add: parts.map((subpaths, i) => ({ name: `${s.name} ${i + 1}`, kind: 'path', fill: s.fill, subpaths })) });
    assert.equal(st.getState().shapes.length, 4);
    const o = st.getState().shapes.find((x) => x.subpaths.length === 2);
    assert.equal(o.rings.length, 2, 'the o is still a ring with a hole');
  });
});
