import { suite, test, assert } from './harness.js';
import { rect, circle } from './helpers.js';
import * as tp from '../toolpaths/index.js';
import { createStore } from '../state/store.js';
import { defaultState } from '../state/schema.js';
import { defaultTool } from '../toolpaths/tool.js';
import { serializeProject, parseProject } from '../io/project-file.js';
import { nestShapes } from '../design/nest.js';
import { planNesting } from '../ui/nest-dialog.js';
import { reduce } from '../state/reducers.js';
import { hitShapesAll } from '../design/hit.js';
import { checkStock } from '../sim/stock-check.js';
import { pointInRings } from '../geometry/index.js';

const base = (w = 300, h = 200) => { const s = defaultState('mm'); return { ...s, job: { ...s.job, material: { ...s.job.material, width: w, height: h, thickness: 12 } } }; };
const EM6 = { ...defaultTool('mm'), name: '6 mm end mill', type: 'endmill', diameter: 6, stepdown: 2, stepover: 0.4 };
const EM2 = { ...defaultTool('mm'), name: '2 mm end mill', type: 'endmill', diameter: 2, stepdown: 1, stepover: 0.4 };

function segDist(a, b, c, d) { // distance between segments ab and cd (no crossing test needed for non-overlapping parts: checked separately)
  const pd = (p, q, r) => { const dx = r.x - q.x; const dy = r.y - q.y; const l = dx * dx + dy * dy; const t = l ? Math.max(0, Math.min(1, ((p.x - q.x) * dx + (p.y - q.y) * dy) / l)) : 0; return Math.hypot(p.x - q.x - t * dx, p.y - q.y - t * dy); };
  return Math.min(pd(a, c, d), pd(b, c, d), pd(c, a, b), pd(d, a, b));
}
function ringsDist(A, B) {
  let best = Infinity;
  for (const ra of A) for (let i = 0; i < ra.length; i++) for (const rb of B) for (let j = 0; j < rb.length; j++) best = Math.min(best, segDist(ra[i], ra[(i + 1) % ra.length], rb[j], rb[(j + 1) % rb.length]));
  return best;
}

suite('layers: order, hide, lock', () => {
  test('reorder front / back / forward / backward, groups move together', () => {
    const st = createStore({ initialState: base() });
    st.dispatch({ type: 'shapes/add', shapes: ['A', 'B', 'C', 'D'].map((n, i) => ({ name: n, rings: [rect(i * 10, 0, 8, 8)] })) });
    const names = () => st.getState().shapes.map((s) => s.name).join('');
    const id = (n) => st.getState().shapes.find((s) => s.name === n).id;
    st.dispatch({ type: 'shapes/reorder', ids: [id('A')], to: 'front' }); assert.equal(names(), 'BCDA');
    st.dispatch({ type: 'shapes/reorder', ids: [id('A')], to: 'back' }); assert.equal(names(), 'ABCD');
    st.dispatch({ type: 'shapes/reorder', ids: [id('A')], to: 'forward' }); assert.equal(names(), 'BACD');
    st.dispatch({ type: 'shapes/reorder', ids: [id('D')], to: 'backward' }); assert.equal(names(), 'BADC');
    const before = st.getState(); st.dispatch({ type: 'shapes/reorder', ids: [id('C')], to: 'front' }); assert.equal(st.getState(), before, 'already on top: no change');
    st.dispatch({ type: 'shapes/group', ids: [id('B'), id('A')] });
    st.dispatch({ type: 'shapes/reorder', ids: [id('B')], to: 'front' }); assert.equal(names(), 'DCBA', 'the whole group moved');
    st.undo(); assert.equal(names(), 'BADC');
    assert.throws(() => st.dispatch({ type: 'shapes/reorder', ids: [id('B')], to: 'up' }));
  });
  test('hide and lock: stored only when set, saved and loaded, validated', () => {
    const st = createStore({ initialState: base() });
    st.dispatch({ type: 'shapes/add', shapes: [{ name: 'A', rings: [rect(0, 0, 10, 10)] }, { name: 'B', rings: [rect(5, 5, 10, 10)] }] });
    const [a, b] = st.getState().shapes;
    assert.ok(!('hidden' in a) && !('locked' in a));
    st.dispatch({ type: 'shapes/setFlags', ids: [b.id], hidden: true, locked: true });
    const back = parseProject(serializeProject(st.getState())).state.shapes;
    assert.equal(back[1].hidden, true); assert.equal(back[1].locked, true); assert.ok(!('hidden' in back[0]));
    st.dispatch({ type: 'shapes/setFlags', ids: [b.id], hidden: false });
    assert.ok(!('hidden' in st.getState().shapes[1]) && st.getState().shapes[1].locked === true);
    // moving keeps the flags
    st.dispatch({ type: 'shapes/transform', ids: [b.id], matrix: [1, 0, 0, 1, 5, 0] }); assert.equal(st.getState().shapes[1].locked, true);
    assert.throws(() => st.dispatch({ type: 'shapes/setFlags', ids: [a.id], hidden: 'yes' }));
    assert.throws(() => parseProject(JSON.stringify({ ...JSON.parse(serializeProject(st.getState())), shapes: [{ ...JSON.parse(serializeProject(st.getState())).shapes[0], hidden: 1 }] })));
  });
  test('every shape under a point, top first (for Alt+click and the menu)', () => {
    const shapes = [{ id: 'a', rings: [rect(0, 0, 20, 20)] }, { id: 'b', rings: [rect(5, 5, 10, 10)] }, { id: 'c', rings: [rect(50, 50, 5, 5)] }];
    assert.deepEqual(hitShapesAll(shapes, { x: 8, y: 8 }, 0.1).map((s) => s.id), ['b', 'a']);
    assert.deepEqual(hitShapesAll(shapes, { x: 30, y: 30 }, 0.1), []);
  });
});

suite('nesting', () => {
  test('parts fit on the sheet, never closer than the spacing, and not on top of other shapes', () => {
    const st = createStore({ initialState: base(300, 200) });
    const parts = [rect(0, 0, 100, 50), rect(0, 0, 100, 50), rect(0, 0, 60, 60), circle(0, 0, 25), [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 0, y: 60 }], rect(0, 0, 30, 120)];
    st.dispatch({ type: 'shapes/add', shapes: [...parts.map((r, i) => ({ name: `P${i}`, rings: [r] })), { name: 'Keep out', rings: [rect(0, 0, 40, 40)] }] });
    const s0 = st.getState(); const ids = s0.shapes.slice(0, parts.length).map((s) => s.id);
    const res = nestShapes(s0, ids, { spacing: 7, margin: 7, rotations: 4 });
    assert.equal(res.placed, parts.length); assert.equal(res.unplaced.length, 0);
    st.dispatch({ type: 'shapes/transformEach', items: res.items });
    const s1 = st.getState(); const placed = s1.shapes.slice(0, parts.length); const keep = s1.shapes.at(-1);
    for (const p of placed) for (const ring of p.rings) for (const q of ring) assert.ok(q.x >= 7 - 1e-6 && q.y >= 7 - 1e-6 && q.x <= 293 + 1e-6 && q.y <= 193 + 1e-6, `${p.name} inside the margin: ${q.x}, ${q.y}`);
    const all = [...placed, keep];
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const d = ringsDist(all[i].rings, all[j].rings);
      const inside = pointInRings(all[i].rings[0][0].x, all[i].rings[0][0].y, all[j].rings) || pointInRings(all[j].rings[0][0].x, all[j].rings[0][0].y, all[i].rings);
      assert.ok(d >= 7 - 1e-6 && !inside, `${all[i].name} and ${all[j].name}: ${d.toFixed(3)} apart${inside ? ', overlapping' : ''}`);
    }
    // sizes are kept (rotation only)
    assert.approx(Math.abs(placed[0].rings[0].reduce((a, p, k, r) => a + p.x * r[(k + 1) % r.length].y - r[(k + 1) % r.length].x * p.y, 0) / 2), 5000, 1e-6);
  });
  test('a small part goes into the hole of a big one; too big parts are reported', () => {
    const st = createStore({ initialState: base(120, 120) });
    st.dispatch({ type: 'shapes/add', shapes: [{ name: 'Frame', rings: [rect(0, 0, 100, 100), rect(15, 15, 70, 70)] }, { name: 'Small', rings: [rect(200, 200, 40, 40)] }, { name: 'Huge', rings: [rect(0, 300, 200, 20)] }] });
    const s0 = st.getState();
    const res = nestShapes(s0, s0.shapes.map((s) => s.id), { spacing: 4, margin: 2, rotations: 1 });
    assert.equal(res.placed, 2); assert.equal(res.unplaced.length, 1); assert.equal(res.unplaced[0][0], s0.shapes[2].id);
    st.dispatch({ type: 'shapes/transformEach', items: res.items });
    const small = st.getState().shapes[1].rings[0]; const cx = small.reduce((a, p) => a + p.x, 0) / 4; const cy = small.reduce((a, p) => a + p.y, 0) / 4;
    const frame = st.getState().shapes[0].rings; assert.ok(pointInRings(cx, cy, [frame[1]]), 'inside the frame\'s hole');
  });
  test('copies: added to the same operations, nested as one undo step, groups stay together', () => {
    const s = base(400, 300);
    let st = reduce(s, { type: 'tools/add', tool: EM6 });
    st = reduce(st, { type: 'shapes/add', shapes: [{ name: 'Leg', rings: [rect(0, 0, 30, 80)] }, { name: 'Peg', rings: [circle(100, 100, 6)] }, { name: 'Peg2', rings: [circle(120, 100, 6)] }] });
    const [leg, p1, p2] = st.shapes;
    st = reduce(st, { type: 'shapes/group', ids: [p1.id, p2.id] });
    st = reduce(st, { type: 'ops/add', op: { type: 'profile', name: 'Cut out', shapeIds: [leg.id, p1.id], toolId: st.tools[0].id, params: { ...tp.defaultOpParams('profile', st.tools[0], st.job), side: 'outside' } } });
    const store = createStore({ initialState: st });
    const plan = planNesting(st, [leg.id, p1.id, p2.id], { copies: 3, spacing: 7, margin: 5, rotations: 4 });
    assert.equal(plan.result.parts, 6, '3 legs and 3 peg groups'); assert.equal(plan.result.placed, 6);
    const r = store.tryDispatch({ type: 'batch', actions: plan.actions }); assert.ok(r.ok, JSON.stringify(r.errors));
    const after = store.getState();
    assert.equal(after.shapes.length, 9);
    assert.equal(after.operations[0].shapeIds.length, 6, 'the copies of the leg and of the first peg were added to the profile');
    const groups = new Set(after.shapes.filter((x) => x.group).map((x) => x.group)); assert.equal(groups.size, 3);
    for (const gid of groups) { const m = after.shapes.filter((x) => x.group === gid); const c = (x) => x.rings[0].reduce((a, p) => ({ x: a.x + p.x / x.rings[0].length, y: a.y + p.y / x.rings[0].length }), { x: 0, y: 0 }); assert.approx(Math.hypot(c(m[0]).x - c(m[1]).x, c(m[0]).y - c(m[1]).y), 20, 1e-6, 'group members keep their distance'); }
    store.undo(); assert.equal(store.getState().shapes.length, 3, 'one undo step');
  });
});

suite('rest machining (2D)', () => {
  const project = (shape, restTool = EM2) => {
    let st = base();
    st = reduce(st, { type: 'tools/add', tool: EM6 }); st = reduce(st, { type: 'tools/add', tool: restTool });
    st = reduce(st, { type: 'shapes/add', shapes: [{ name: 'Pocket', rings: shape }] });
    const [big, small] = st.tools; const sid = st.shapes[0].id;
    st = reduce(st, { type: 'ops/add', op: { type: 'pocket', name: 'Rough', shapeIds: [sid], toolId: big.id, params: { ...tp.defaultOpParams('pocket', big, st.job), depth: 4 } } });
    st = reduce(st, { type: 'ops/add', op: { type: 'pocket', name: 'Rest', shapeIds: [sid], toolId: small.id, params: { ...tp.defaultOpParams('pocket', small, st.job), depth: 4, restFrom: st.operations[0].id } } });
    return st;
  };
  test('only the corners are cut; the stock check finds the corners before and nothing after', () => {
    const st = project([rect(50, 50, 60, 40)]);
    const [rough, rest] = st.operations;
    const r = tp.computeOperation(st, rest); assert.ok(r.ok, JSON.stringify(r.errors));
    const cuts = r.moves.filter((m) => m.type !== 'rapid' && m.z < -0.01);
    assert.ok(cuts.length > 4);
    const corners = [[50, 50], [110, 50], [110, 90], [50, 90]];
    for (const m of cuts) assert.ok(Math.min(...corners.map(([x, y]) => Math.hypot(m.x - x, m.y - y))) < 9, `cut near a corner: ${m.x.toFixed(2)}, ${m.y.toFixed(2)}`);
    for (const [x, y] of corners) assert.ok(cuts.some((m) => Math.hypot(m.x - x, m.y - y) < 2.5), `reaches the corner ${x}, ${y}`);
    const big = tp.computeOperation(st, rough);
    const length = (moves) => moves.reduce((a, m, i) => a + (i && m.type !== 'rapid' ? Math.hypot(m.x - moves[i - 1].x, m.y - moves[i - 1].y) : 0), 0);
    assert.ok(length(r.moves) < length(big.moves) / 3, 'much less cutting than a full pocket');
    const tool = (o) => st.tools.find((t) => t.id === o.toolId);
    const one = checkStock(st, [{ op: rough, tool: tool(rough), moves: big.moves }], { cell: 0.1 });
    assert.equal(one.spots.left.length, 4, `four corners left: ${one.spots.left.map((s) => `${s.x.toFixed(1)},${s.y.toFixed(1)}`).join(' ')}`);
    assert.ok(one.spots.left.every((s) => s.op.id === rough.id && s.amount > 3.9));
    assert.equal(one.spots.gouge.length, 0);
    const two = checkStock(st, [{ op: rough, tool: tool(rough), moves: big.moves }, { op: rest, tool: tool(rest), moves: r.moves }], { cell: 0.1 });
    assert.ok(two.spots.left.every((s) => s.area < 1.5), `only the tiny 2 mm corner radius stays: ${two.spots.left.map((s) => s.area.toFixed(2)).join(', ')}`);
    assert.equal(two.spots.gouge.length, 0);
  });
  test('nothing to do for a round pocket; a rest tool must be smaller; links are kept valid', () => {
    const st = project([circle(80, 80, 30)]);
    const r = tp.computeOperation(st, st.operations[1]); assert.ok(r.ok); assert.equal(r.moves.length, 0); assert.equal(r.warnings[0].code, 'nothing');
    const big = project([rect(0, 0, 50, 50)], { ...EM6, name: '8 mm', diameter: 8 });
    const bad = tp.computeOperation(big, big.operations[1]); assert.ok(!bad.ok); assert.equal(bad.errors[0].code, 'rest-tool');
    const store = createStore({ initialState: st });
    assert.ok(!store.tryDispatch({ type: 'ops/update', id: st.operations[1].id, patch: { params: { restFrom: st.operations[1].id } } }).ok, 'not its own rest');
    store.dispatch({ type: 'ops/remove', ids: [st.operations[0].id] });
    assert.equal(store.getState().operations[0].params.restFrom, '', 'the link goes when the first pocket goes');
  });
});

suite('stock check', () => {
  test('a profile on the wrong side shows as cut too deep; a shallow one as left over', () => {
    let st = base(200, 150);
    st = reduce(st, { type: 'tools/add', tool: EM6 });
    st = reduce(st, { type: 'shapes/add', shapes: [{ name: 'Part', rings: [rect(40, 40, 80, 60)] }] });
    const t = st.tools[0];
    st = reduce(st, { type: 'ops/add', op: { type: 'profile', name: 'Cut out', shapeIds: [st.shapes[0].id], toolId: t.id, params: { ...tp.defaultOpParams('profile', t, st.job), side: 'outside', depth: 12.5, tabs: false } } });
    const op = st.operations[0];
    const good = tp.computeOperation(st, op); assert.ok(good.ok);
    const ok = checkStock(st, [{ op, tool: t, moves: good.moves }], { cell: 0.25 });
    assert.equal(ok.spots.left.length + ok.spots.gouge.length, 0, JSON.stringify(ok.spots).slice(0, 300));
    const wrong = { ...op, params: { ...op.params, side: 'inside' } };
    const wm = tp.computeOperation({ ...st, operations: [wrong] }, wrong).moves;
    const bad = checkStock(st, [{ op, tool: t, moves: wm }], { cell: 0.25 });
    assert.ok(bad.spots.gouge.length >= 1 && bad.spots.gouge[0].op.id === op.id, 'cut into the part');
    assert.ok(bad.spots.left.length >= 1, 'and the outside was not separated');
    const shallow = tp.computeOperation(st, { ...op, params: { ...op.params, depth: 6 } }).moves;
    const sh = checkStock(st, [{ op, tool: t, moves: shallow }], { cell: 0.25 });
    assert.ok(sh.spots.left.length >= 1 && sh.spots.left[0].amount > 6, 'not through');
  });
});
