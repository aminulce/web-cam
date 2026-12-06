import { suite, test, assert } from './harness.js';
import { createStore } from '../state/store.js';
import { createTools } from '../ui/editor/index.js';
import { snapPoint } from '../design/snap.js';
import { shapeBounds } from '../design/hit.js';
import { hitShape } from '../design/hit.js';
import { rectSubpaths, circleSubpaths } from '../design/builders.js';

const SCALE = 2; // px per world unit -> wpp 0.5

function setup({ grid = null, snapObjects = false } = {}) {
  const store = createStore();
  let selection = [];
  const msgs = [];
  const texts = [];
  let toolId = 'select';
  const ctx = {
    store,
    getSelection: () => selection,
    setSelection: (ids) => { const ex = new Set(store.getState().shapes.map((s) => s.id)); selection = ids.filter((i) => ex.has(i)); },
    wpp: () => 1 / SCALE,
    gridSize: () => grid,
    snap: (p, o = {}) => snapPoint(p, { shapes: store.getState().shapes, grid: grid ? { size: grid } : null, nodes: snapObjects, mids: snapObjects, tol: 5 / SCALE, skip: o.skip || null }),
    say: (t, bad) => msgs.push({ t, bad: !!bad }),
    setTool: (id) => { toolId = id; },
    requestText: (r) => texts.push(r),
    options: { sides: 6, star: false, starRatio: 0.5 },
  };
  ctx.hitShape = (p) => hitShape(store.getState().shapes, p, 6 / SCALE);
  const tools = createTools(ctx);
  const E = (x, y, m = {}) => ({ x, y, sx: x * SCALE, sy: -y * SCALE, shift: false, alt: false, ctrl: false, ...m });
  const h = {
    store, ctx, tools, msgs, texts, E,
    get tool() { return toolId; },
    get sel() { return selection; },
    shapes: () => store.getState().shapes,
    add: (name, subpaths, extra) => { store.dispatch({ type: 'shapes/add', shape: { name, kind: 'path', subpaths, ...extra } }); const s = store.getState().shapes; return s[s.length - 1].id; },
    click(id, x, y, m) { const t = tools[id]; t.down(E(x, y, m)); t.up(E(x, y, m)); },
    drag(id, a, b, m = {}, steps = 4) {
      const t = tools[id]; t.down(E(a[0], a[1], m));
      for (let i = 1; i <= steps; i++) t.move(E(a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps, m));
      t.up(E(b[0], b[1], m));
    },
    hover(id, x, y) { tools[id].move(E(x, y)); },
    b: (id) => shapeBounds(store.getState().shapes.find((s) => s.id === id)),
  };
  return h;
}
const near = (a, b, e = 1e-6) => assert.approx(a, b, e);

suite('editor: select tool', () => {
  test('click selects the topmost shape, empty space clears, Shift toggles', () => {
    const h = setup();
    const a = h.add('a', rectSubpaths(0, 0, 50, 50)); const b = h.add('b', rectSubpaths(100, 0, 150, 50));
    h.click('select', 25, 25); assert.deepEqual(h.sel, [a]);
    h.click('select', 120, 20, { shift: true }); assert.deepEqual(h.sel, [a, b]);
    h.click('select', 25, 25, { shift: true }); assert.deepEqual(h.sel, [b]);
    h.click('select', 300, 300); assert.deepEqual(h.sel, []);
    assert.equal(h.store.undoDepth(), 2, 'selecting never creates undo steps');
  });
  test('selecting a grouped shape selects the whole group', () => {
    const h = setup();
    const a = h.add('a', rectSubpaths(0, 0, 10, 10)); const b = h.add('b', rectSubpaths(20, 0, 30, 10)); h.add('c', rectSubpaths(60, 0, 70, 10));
    h.store.dispatch({ type: 'shapes/group', ids: [a, b] });
    h.click('select', 5, 5); assert.deepEqual(h.sel, [a, b]);
  });
  test('marquee: left-to-right needs full containment, right-to-left crosses; Shift adds', () => {
    const h = setup();
    const a = h.add('a', rectSubpaths(0, 0, 50, 50)); const b = h.add('b', rectSubpaths(100, 0, 150, 50));
    h.drag('select', [-10, -10], [60, 60]); assert.deepEqual(h.sel, [a]);
    h.drag('select', [130, 60], [-10, 40]); assert.deepEqual(h.sel, [a, b], 'crossing');
    h.drag('select', [-20, -20], [20, 20]); assert.deepEqual(h.sel, [], 'window not containing anything');
    h.drag('select', [-10, -10], [60, 60]); h.drag('select', [90, -10], [160, 60], { shift: true });
    assert.deepEqual(h.sel, [a, b]);
  });
  test('dragging a shape moves it in ONE undoable step; tiny drags do nothing; Esc cancels', () => {
    const h = setup();
    const a = h.add('a', rectSubpaths(0, 0, 50, 50));
    const before = h.store.getState();
    h.drag('select', [25, 25], [75, 45]);
    assert.deepEqual([h.b(a).minX, h.b(a).minY], [50, 20]);
    assert.equal(h.store.undoDepth(), 2);
    h.store.undo(); assert.equal(h.store.getState().shapes[0], before.shapes[0]);
    h.store.redo();
    const d = h.store.undoDepth();
    h.tools.select.down(h.E(75, 45)); h.tools.select.move(h.E(75.5, 45)); h.tools.select.up(h.E(75.5, 45));
    assert.equal(h.store.undoDepth(), d, 'movement under the drag threshold is a click');
    h.tools.select.down(h.E(75, 45)); h.tools.select.move(h.E(200, 200)); assert.ok(h.tools.select.preview().ghost.length === 1, 'ghost preview while dragging');
    assert.ok(h.tools.select.key({ key: 'Escape' })); h.tools.select.up(h.E(200, 200));
    assert.equal(h.store.undoDepth(), d, 'cancelled');
    assert.deepEqual([h.b(a).minX, h.b(a).minY], [50, 20]);
  });
  test('Shift constrains the drag to an axis; Alt-drag copies; snapping to the grid applies to the bounds corner', () => {
    const h = setup({ grid: 10 });
    const a = h.add('a', rectSubpaths(0, 0, 50, 50));
    const T = h.tools.select; // modifiers are pressed after the drag has started
    T.down(h.E(25, 25)); T.move(h.E(60, 29, { shift: true })); T.move(h.E(87, 33, { shift: true })); T.up(h.E(87, 33, { shift: true }));
    assert.deepEqual([h.b(a).minX, h.b(a).minY], [60, 0], 'x only, snapped to the 10 grid');
    T.down(h.E(85, 25)); T.move(h.E(85, 60, { alt: true })); T.up(h.E(85, 105, { alt: true }));
    assert.equal(h.shapes().length, 2, 'Alt-drag leaves a copy behind');
  });
  test('scale handle resizes about the opposite corner, Shift keeps proportions; rotate handle turns about the centre', () => {
    const h = setup();
    const a = h.add('a', rectSubpaths(0, 0, 100, 50));
    h.click('select', 50, 25);
    h.drag('select', [100, 50], [200, 50]); // ne corner dragged right only
    near(h.b(a).maxX, 200); near(h.b(a).maxY, 50); near(h.b(a).minX, 0);
    h.drag('select', [200, 50], [400, 400], { shift: true });
    const bb = h.b(a); near((bb.maxX - bb.minX) / (bb.maxY - bb.minY), 4, 1e-6);
    const c = [(bb.minX + bb.maxX) / 2, (bb.minY + bb.maxY) / 2];
    const rot = [c[0], bb.maxY + 26 * (1 / SCALE)];
    h.drag('select', rot, [c[0] + 100, c[1]], { shift: false });
    const after = h.b(a); near((after.maxX - after.minX) < (bb.maxX - bb.minX) ? 1 : 0, 1);
    near((after.minX + after.maxX) / 2, c[0], 1e-6);
    assert.ok(h.store.undoDepth() >= 4);
  });
  test('arrow keys nudge by the grid (Shift x10) and consecutive nudges are one undo step', () => {
    const h = setup({ grid: 2 });
    const a = h.add('a', rectSubpaths(0, 0, 10, 10)); h.click('select', 5, 5);
    const d = h.store.undoDepth();
    h.tools.select.key({ key: 'ArrowRight' }); h.tools.select.key({ key: 'ArrowRight' }); h.tools.select.key({ key: 'ArrowUp', shift: true });
    assert.deepEqual([h.b(a).minX, h.b(a).minY], [4, 0 + 20 - 0 - 0 + 0].map((v, i) => (i ? 20 : v)));
    assert.equal(h.store.undoDepth(), d + 1);
    h.store.undo(); assert.deepEqual([h.b(a).minX, h.b(a).minY], [0, 0]);
    assert.equal(h.tools.select.key({ key: 'ArrowLeft' }), true);
  });
  test('double-click switches a path to the node tool; on text it requests the text editor', () => {
    const h = setup();
    const a = h.add('a', rectSubpaths(0, 0, 10, 10));
    h.tools.select.dblclick(h.E(5, 5)); assert.equal(h.tool, 'node'); assert.deepEqual(h.sel, [a]);
  });
});

suite('editor: transform tools', () => {
  test('move: click-click and drag, Alt copies, undo restores', () => {
    const h = setup();
    const a = h.add('a', rectSubpaths(0, 0, 10, 10)); h.click('select', 5, 5);
    h.click('move', 0, 0); h.click('move', 30, 40);
    assert.deepEqual([h.b(a).minX, h.b(a).minY], [30, 40]);
    h.drag('move', [0, 0], [10, 0], { alt: true });
    assert.equal(h.shapes().length, 2); assert.equal(h.sel.length, 1); assert.notEqual(h.sel[0], a, 'copy is selected');
    h.store.undo(); assert.equal(h.shapes().length, 1);
    h.store.undo(); assert.deepEqual([h.b(a).minX, h.b(a).minY], [0, 0]);
  });
  test('with nothing selected, the tool picks the shape under the cursor or explains', () => {
    const h = setup(); const a = h.add('a', rectSubpaths(0, 0, 10, 10));
    h.click('move', 100, 100); assert.ok(h.msgs.some((m) => m.bad && /Select something/.test(m.t)));
    h.click('move', 5, 5); assert.deepEqual(h.sel, [a]);
  });
  test('rotate about the selection centre (90 deg) and Shift snaps to 15', () => {
    const h = setup(); const a = h.add('a', rectSubpaths(0, 0, 40, 20)); h.click('select', 10, 10);
    h.click('rotate', 50, 10); h.click('rotate', 20, 40); // centre (20,10): from +x to +y = 90deg
    const b = h.b(a); near(b.maxX - b.minX, 20, 1e-6); near(b.maxY - b.minY, 40, 1e-6); near((b.minX + b.maxX) / 2, 20, 1e-6);
    const h2 = setup(); const c = h2.add('c', rectSubpaths(0, 0, 40, 20)); h2.click('select', 10, 10);
    h2.click('rotate', 50, 10); h2.click('rotate', 50, 12, { shift: true });
    assert.deepEqual(h2.store.undoDepth(), 1, 'a 8-degree move snaps to 0 -> no transform');
    assert.equal(h2.shapes().length, 1); void c;
  });
  test('scale by distance ratio about the centre', () => {
    const h = setup(); const a = h.add('a', rectSubpaths(0, 0, 20, 20)); h.click('select', 10, 10);
    h.click('scale', 20, 10); h.click('scale', 30, 10); // centre (10,10): 10 -> 20 = x2
    const b = h.b(a); near(b.maxX - b.minX, 40); near((b.minX + b.maxX) / 2, 10);
    h.click('scale', 10, 10); h.click('scale', 10, 10); assert.ok(h.msgs.some((m) => m.bad));
  });
  test('mirror across a line; Alt keeps the original', () => {
    const h = setup(); const a = h.add('a', rectSubpaths(10, 0, 30, 10)); h.click('select', 20, 5);
    h.click('mirror', 0, -10); h.click('mirror', 0, 10); // y axis
    near(h.b(a).minX, -30); near(h.b(a).maxX, -10);
    h.click('mirror', 0, -10, { alt: true }); h.click('mirror', 0, 10, { alt: true });
    assert.equal(h.shapes().length, 2);
    const orig = h.shapes()[0]; const copy = h.shapes()[1];
    near(shapeBounds(copy).minX, 10); void orig;
  });
});

suite('editor: drawing tools', () => {
  test('line, with Shift constraining to 45 degrees; zero-length lines are refused', () => {
    const h = setup(); h.click('line', 0, 0); h.click('line', 30, 10, { shift: true });
    const sp = h.shapes()[0].subpaths[0].nodes;
    near(sp[1].x, Math.hypot(30, 10) * Math.cos(Math.PI / 4 * Math.round(Math.atan2(10, 30) / (Math.PI / 4))), 1e-9);
    assert.equal(h.shapes()[0].subpaths[0].closed, false);
    h.click('line', 5, 5); h.click('line', 5, 5); assert.equal(h.shapes().length, 1); assert.ok(h.msgs.some((m) => m.bad));
    h.tools.line.cancel(); assert.equal(h.tools.line.active, false);
  });
  test('rectangle by drag and by click-click; Shift = square, Alt = from centre; snaps to grid', () => {
    const h = setup({ grid: 5 });
    h.drag('rect', [0, 0], [51, 29]); let b = h.b(h.shapes()[0].id); assert.deepEqual([b.minX, b.minY, b.maxX, b.maxY], [0, 0, 50, 30]);
    h.click('rect', 100, 100); h.click('rect', 120, 110, { shift: true }); b = h.b(h.shapes()[1].id);
    assert.deepEqual([b.maxX - b.minX, b.maxY - b.minY], [20, 20]);
    h.drag('rect', [200, 200], [210, 220], { alt: true }); b = h.b(h.shapes()[2].id);
    assert.deepEqual([b.minX, b.minY, b.maxX, b.maxY], [190, 180, 210, 220]);
    h.click('rect', 0, 0); h.click('rect', 0, 50); assert.equal(h.shapes().length, 3, 'zero width refused');
    assert.equal(h.shapes()[0].name, 'Rectangle 1'); assert.equal(h.shapes()[2].name, 'Rectangle 3');
  });
  test('circle (centre + radius) and ellipse (bounding box, Alt = from centre, Shift = circle)', () => {
    const h = setup(); h.click('circle', 10, 10); h.click('circle', 40, 10);
    let b = h.b(h.shapes()[0].id); near(b.maxX - b.minX, 60, 0.05); near((b.minX + b.maxX) / 2, 10, 1e-6);
    h.click('ellipse', 0, 0); h.click('ellipse', 80, 40); b = h.b(h.shapes()[1].id); near(b.maxX - b.minX, 80, 0.1); near(b.maxY - b.minY, 40, 0.1);
    h.click('ellipse', 0, 100, { alt: true }); h.click('ellipse', 20, 110, { alt: true }); b = h.b(h.shapes()[2].id); near((b.minX + b.maxX) / 2, 0, 1e-6);
    h.click('ellipse', 0, 300); h.click('ellipse', 30, 310, { shift: true }); b = h.b(h.shapes()[3].id); near(b.maxX - b.minX, b.maxY - b.minY, 0.05);
  });
  test('polygon and star use the options; invalid sides are reported, not drawn', () => {
    const h = setup(); h.click('polygon', 0, 0); h.click('polygon', 20, 0);
    assert.equal(h.shapes()[0].subpaths[0].nodes.length, 6); assert.equal(h.shapes()[0].name, 'Polygon 1');
    h.ctx.options.star = true; h.ctx.options.sides = 5; h.click('polygon', 100, 0); h.click('polygon', 120, 0);
    assert.equal(h.shapes()[1].subpaths[0].nodes.length, 10); assert.equal(h.shapes()[1].name, 'Star 1');
    h.ctx.options.sides = 2; h.click('polygon', 0, 100); h.click('polygon', 20, 100);
    assert.equal(h.shapes().length, 2); assert.ok(h.msgs.some((m) => m.bad && /sides/.test(m.t)));
  });
  test('polyline: Enter finishes, first-point click closes, Backspace removes, dblclick finishes, Esc cancels', () => {
    const h = setup(); const t = h.tools.polyline;
    [[0, 0], [20, 0], [20, 20]].forEach(([x, y]) => h.click('polyline', x, y));
    t.key({ key: 'Backspace' }); h.click('polyline', 40, 0); assert.ok(t.key({ key: 'Enter' }));
    let sp = h.shapes()[0].subpaths[0]; assert.equal(sp.closed, false); assert.equal(sp.nodes.length, 3); assert.equal(sp.nodes[2].x, 40);
    [[0, 100], [30, 100], [30, 130]].forEach(([x, y]) => h.click('polyline', x, y)); h.click('polyline', 0, 100);
    sp = h.shapes()[1].subpaths[0]; assert.equal(sp.closed, true); assert.equal(sp.nodes.length, 3);
    h.click('polyline', 0, 200); h.click('polyline', 10, 200); t.down(h.E(10, 200)); t.up(h.E(10, 200)); t.dblclick(h.E(10, 200));
    assert.equal(h.shapes()[2].subpaths[0].nodes.length, 2, 'dblclick adds no duplicate point');
    h.click('polyline', 0, 300); assert.ok(t.key({ key: 'Escape' })); assert.equal(t.active, false); assert.equal(h.shapes().length, 3);
    assert.equal(t.key({ key: 'x' }), false);
  });
  test('bezier: click-drag pulls symmetric handles, clicking the first node closes', () => {
    const h = setup(); const t = h.tools.bezier;
    h.drag('bezier', [0, 0], [10, 20]);
    h.click('bezier', 50, 0);
    h.drag('bezier', [50, 50], [60, 50]);
    h.click('bezier', 0, 0);
    const sp = h.shapes()[0].subpaths[0];
    assert.equal(sp.closed, true); assert.equal(sp.nodes.length, 3);
    assert.deepEqual(sp.nodes[0].b, { x: 10, y: 20 }); assert.equal(sp.nodes[0].a, undefined);
    assert.deepEqual(sp.nodes[2].a, { x: 40, y: 50 }); assert.deepEqual(sp.nodes[2].b, { x: 60, y: 50 });
    assert.equal(t.active, false);
    h.click('bezier', 0, 100); h.click('bezier', 30, 130); t.key({ key: 'Enter' });
    assert.equal(h.shapes()[1].subpaths[0].closed, false);
    h.click('bezier', 0, 0); t.key({ key: 'Escape' }); assert.equal(t.active, false);
  });
  test('3-point arc passes through the middle point', () => {
    const h = setup(); h.click('arc', 0, 0); h.click('arc', 10, 10); h.click('arc', 20, 0);
    const nodes = h.shapes()[0].subpaths[0].nodes;
    assert.ok(nodes.length >= 3);
    near(nodes[0].x, 0); near(nodes[nodes.length - 1].x, 20);
    const mid = nodes.find((n) => Math.abs(n.x - 10) < 1e-9);
    assert.ok(mid && Math.abs(mid.y - 10) < 1e-9, 'a node sits at the pass-through point');
  });
  test('text tool reports the click position, or the text shape clicked', () => {
    const h = setup(); h.click('text', 12, 34);
    assert.deepEqual(h.texts[0], { x: 12, y: 34 });
    const id = h.add('T', rectSubpaths(0, 100, 50, 120), { kind: 'path' });
    h.click('text', 10, 110); assert.deepEqual(h.texts[1], { x: 10, y: 110 }, 'a plain path is not editable text');
    void id;
  });
});

suite('editor: node edit tool', () => {
  const sq = () => { const h = setup(); const id = h.add('sq', rectSubpaths(0, 0, 100, 100)); h.ctx.setSelection([id]); return { h, id }; };
  test('drag a node moves it (one undo step); shift-click multi-selects; marquee selects nodes', () => {
    const { h, id } = sq(); const t = h.tools.node;
    h.drag('node', [100, 100], [120, 130]);
    const n = h.shapes()[0].subpaths[0].nodes;
    assert.ok(n.some((p) => p.x === 120 && p.y === 130));
    assert.equal(h.store.undoDepth(), 2); h.store.undo(); assert.equal(h.b(id).maxX, 100); h.store.redo();
    h.click('node', 0, 0); h.click('node', 0, 100, { shift: true }); assert.equal(t.selectedNodes.length, 2);
    h.drag('node', [-10, -10], [110, 10]); assert.equal(t.selectedNodes.length, 2, 'bottom edge nodes');
  });
  test('dragging a handle reshapes the curve; Alt breaks symmetry', () => {
    const h = setup(); const id = h.add('c', circleSubpaths(0, 0, 50)); h.ctx.setSelection([id]);
    const nd = h.shapes()[0].subpaths[0].nodes.find((p) => p.x === 50 && Math.abs(p.y) < 1e-9);
    h.click('node', nd.x, nd.y);
    const hb = h.shapes()[0].subpaths[0].nodes.find((p) => p.x === 50).b;
    h.drag('node', [hb.x, hb.y], [hb.x + 10, hb.y + 30], { alt: true });
    const after = h.shapes()[0].subpaths[0].nodes.find((p) => p.x === 50);
    near(after.b.x, hb.x + 10, 1e-9); near(after.a.y, -hb.y, 0.5);
  });
  test('double-click inserts a node on a segment (and selects it); double-click a node toggles smooth/corner', () => {
    const { h } = sq(); const t = h.tools.node;
    h.tools.node.dblclick(h.E(50, 0));
    assert.equal(h.shapes()[0].subpaths[0].nodes.length, 5);
    assert.equal(t.selectedNodes.length, 1);
    h.tools.node.dblclick(h.E(100, 100));
    const c = h.shapes()[0].subpaths[0].nodes.find((p) => p.x === 100 && p.y === 100);
    assert.equal(c.type, 'smooth'); assert.ok(c.a && c.b);
    h.tools.node.dblclick(h.E(100, 100));
    assert.equal(h.shapes()[0].subpaths[0].nodes.find((p) => p.x === 100 && p.y === 100).type, 'cusp');
  });
  test('delete, line/curve toggling, close, break, join, reverse, via apply()', () => {
    const { h } = sq(); const t = h.tools.node;
    h.click('node', 0, 0); assert.equal(t.apply('delete'), true); assert.equal(h.shapes()[0].subpaths[0].nodes.length, 3);
    h.click('node', 100, 0); h.click('node', 100, 100, { shift: true });
    assert.equal(t.apply('curve'), true);
    assert.ok(h.shapes()[0].subpaths[0].nodes.some((n) => n.b || n.a));
    t.apply('line'); assert.ok(h.shapes()[0].subpaths[0].nodes.every((n) => !n.a && !n.b));
    h.click('node', 100, 100); t.apply('break'); assert.equal(h.shapes()[0].subpaths[0].closed, false);
    h.click('node', 100, 100); assert.equal(t.apply('close'), true); assert.equal(h.shapes()[0].subpaths[0].closed, true);
    assert.equal(t.apply('close'), false); assert.ok(h.msgs.at(-1).bad);
    h.click('node', 100, 100); t.apply('reverse');
    t.cancel();
    const h2 = setup(); const id = h2.add('o', [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }, { closed: false, nodes: [{ x: 10.2, y: 10 }, { x: 0, y: 10 }] }]);
    h2.ctx.setSelection([id]); assert.equal(h2.tools.node.apply('join'), true); assert.equal(h2.shapes()[0].subpaths.length, 1);
    assert.equal(h2.tools.node.apply('delete'), false, 'needs selected nodes'); assert.ok(h2.msgs.at(-1).bad);
    assert.equal(h2.tools.node.apply('bogus'), false);
  });
  test('Delete key removes selected nodes; deleting every node is refused', () => {
    const { h } = sq(); const t = h.tools.node;
    h.click('node', 0, 0); assert.ok(t.key({ key: 'Delete' })); assert.equal(h.shapes()[0].subpaths[0].nodes.length, 3);
    t.key({ key: 'a', ctrl: true }); assert.equal(t.selectedNodes.length, 3);
    t.key({ key: 'Delete' }); assert.ok(h.msgs.at(-1).bad); assert.equal(h.shapes()[0].subpaths[0].nodes.length, 3);
  });
  test('editing a text shape converts it to a plain path', () => {
    const h = setup();
    h.store.dispatch({ type: 'shapes/add', shape: { name: 'T', kind: 'text', text: { content: 'I', font: 'DejaVu Sans', size: 10, spacing: 0, matrix: [1, 0, 0, 1, 0, 0] }, subpaths: rectSubpaths(0, 0, 4, 10) } });
    h.ctx.setSelection(['s1']); h.drag('node', [4, 10], [6, 12]);
    assert.equal(h.shapes()[0].kind, 'path'); assert.ok(h.msgs.some((m) => /converted to curves/.test(m.t)));
  });
});

suite('editor: undo/redo consistency', () => {
  test('a mixed editing session undoes step by step to the exact earlier states and redoes to the same references', () => {
    const h = setup({ grid: 5 });
    const states = [h.store.getState()];
    const snap = () => states.push(h.store.getState());
    h.drag('rect', [0, 0], [60, 40]); snap();
    h.click('circle', 100, 20); h.click('circle', 120, 20); snap();
    h.drag('select', [30, 20], [50, 70]); snap();
    h.drag('select', [-10, -10], [140, 100]); assert.equal(h.sel.length, 2);
    h.click('rotate', 100, 45); h.click('rotate', 70, 80); snap(); assert.notEqual(states[4], states[3], 'rotate really changed something');
    h.click('mirror', 0, -10, { alt: true }); h.click('mirror', 0, 10, { alt: true }); snap();
    h.ctx.setSelection(h.shapes().map((s) => s.id)); h.store.dispatch({ type: 'shapes/group', ids: h.ctx.getSelection() }); snap();
    h.store.dispatch({ type: 'shapes/remove', ids: [h.shapes()[0].id] }); snap();
    const final = h.store.getState();
    for (let i = states.length - 2; i >= 0; i--) { h.store.undo(); assert.equal(h.store.getState(), states[i], `undo to step ${i}`); }
    assert.equal(h.store.canUndo(), false);
    for (let i = 1; i < states.length; i++) { h.store.redo(); assert.equal(h.store.getState(), states[i], `redo to step ${i}`); }
    assert.equal(h.store.getState(), final); assert.equal(h.store.canRedo(), false);
  });
  test('a failed edit changes nothing and leaves no undo entry', () => {
    const h = setup(); const id = h.add('a', rectSubpaths(0, 0, 10, 10)); h.ctx.setSelection([id]);
    h.store.dispatch({ type: 'tools/add', tool: {} });
    h.store.dispatch({ type: 'ops/add', op: { type: 'profile', shapeIds: [id], toolId: h.store.getState().tools[0].id } });
    const before = h.store.getState(); const d = h.store.undoDepth();
    h.ctx.setSelection([id]); h.tools.node.apply('break');
    h.click('node', 0, 0); h.tools.node.apply('break'); // opens the path the profile op needs closed
    assert.equal(h.store.getState(), before); assert.equal(h.store.undoDepth(), d);
    assert.ok(h.msgs.at(-1).bad);
  });
});

suite('editor: shortcuts', () => {
  test('tool hotkeys are unique and do not collide with the global view/snapping keys', async () => {
    const { TOOL_DEFS } = await import('../ui/editor/index.js');
    const keys = TOOL_DEFS.map((d) => d.key);
    assert.equal(new Set(keys).size, keys.length, 'duplicate tool hotkey');
    for (const reserved of ['h', 'q', 'w', 'd', 'f']) assert.ok(!keys.includes(reserved), `${reserved} is reserved`);
    assert.ok(keys.every((k) => /^[a-z]$/.test(k)));
  });
  test('the help list covers every tool exactly once', async () => {
    const { SHORTCUTS, TOOL_LABELS } = await import('../ui/editor-ui.js');
    const { TOOL_DEFS } = await import('../ui/editor/index.js');
    for (const d of TOOL_DEFS) assert.equal(SHORTCUTS.filter((s) => s.what === `${TOOL_LABELS[d.id]} tool`).length, 1, d.id);
    assert.equal(new Set(SHORTCUTS.map((s) => `${s.group}|${s.keys}`)).size, SHORTCUTS.length, 'no duplicate help rows');
  });
});

suite('dynamic input: typed dimensions while drawing', async () => {
  const { parseNumber } = await import('../design/dyninput.js');
  const pts = (h, i = 0) => h.shapes()[i].subpaths[0].nodes.map((n) => [+n.x.toFixed(6), +n.y.toFixed(6)]);
  test('parseNumber: decimals, comma decimals, expressions, rejects junk', () => {
    const ok = { '12.5': 12.5, '12,5': 12.5, ' -3 ': -3, '2*25.4': 50.8, '(10+5)/3': 5, '1e2': 100, '.5': 0.5, '45°': 45, '10-2-3': 5, '2*-3': -6 };
    for (const [k, v] of Object.entries(ok)) assert.equal(parseNumber(k), v, k);
    for (const bad of ['', 'abc', '1/0', '(1', '1+', '--', '1 2', '1..2', 'alert(1)', '9'.repeat(100)]) assert.equal(parseNumber(bad), null, JSON.stringify(bad));
  });
  test('line: typed length and angle give exactly that line, whatever the pointer did', () => {
    const h = setup(); const t = h.tools.line;
    assert.equal(t.dyn.fields(), null, 'nothing to show before the first click');
    t.down(h.E(10, 20)); t.up(h.E(10, 20)); t.move(h.E(50, 25));
    const f = t.dyn.fields(); assert.deepEqual(f.map((x) => x.id), ['length', 'angle']);
    near(f[0].value, Math.hypot(40, 5)); near(f[1].value, Math.atan2(5, 40) * 180 / Math.PI, 1e-9); assert.ok(!f[0].locked);
    assert.ok(t.dyn.lock('length', 100)); assert.ok(t.dyn.lock('angle', 30));
    t.move(h.E(-300, 99)); // pointer wanders: typed values still rule
    assert.ok(t.dyn.fields().every((x) => x.locked)); near(t.dyn.fields()[0].value, 100); near(t.dyn.fields()[1].value, 30, 1e-9);
    const pv = t.preview().rubber[0].nodes; near(pv[1].x, 10 + 100 * Math.cos(Math.PI / 6)); near(pv[1].y, 20 + 50);
    assert.ok(t.dyn.accept()); const [a, b] = pts(h); assert.deepEqual(a, [10, 20]); near(b[0], 96.60254, 1e-5); near(b[1], 70, 1e-9); assert.equal(t.active, false); assert.equal(h.store.undoDepth(), 1);
  });
  test('line: typing only the length keeps the pointer direction; only the angle keeps the length; clearing releases', () => {
    const h = setup(); const t = h.tools.line; t.down(h.E(0, 0)); t.up(h.E(0, 0)); t.move(h.E(30, 40));
    t.dyn.lock('length', 10); let f = t.dyn.fields(); near(f[0].value, 10); near(f[1].value, Math.atan2(40, 30) * 180 / Math.PI, 1e-9);
    t.move(h.E(0, 50)); f = t.dyn.fields(); near(f[1].value, 90, 1e-9); near(f[0].value, 10);
    t.dyn.lock('length', null); t.dyn.lock('angle', 180); t.move(h.E(0, 50)); f = t.dyn.fields(); near(f[0].value, 50); near(f[1].value, 180, 1e-9);
    t.dyn.lock('angle', -90); near(t.dyn.fields()[1].value, 270, 1e-9); t.dyn.lock('angle', 450); near(t.dyn.fields()[1].value, 90, 1e-9);
  });
  test('invalid typed values are refused and change nothing; Esc forgets typed values for the next line', () => {
    const h = setup(); const t = h.tools.line; t.down(h.E(0, 0)); t.up(h.E(0, 0)); t.move(h.E(10, 0));
    for (const bad of [0, -5, NaN, Infinity, 1e9]) assert.equal(t.dyn.lock('length', bad), false, String(bad));
    assert.equal(t.dyn.lock('angle', NaN), false); assert.equal(t.dyn.lock('nonsense', 5), false); assert.ok(!t.dyn.fields()[0].locked);
    t.dyn.lock('length', 77); t.cancel(); assert.equal(t.dyn.fields(), null);
    t.down(h.E(0, 0)); t.up(h.E(0, 0)); t.move(h.E(10, 0)); assert.ok(!t.dyn.fields()[0].locked); near(t.dyn.fields()[0].value, 10);
    t.dyn.lock('length', 5); t.dyn.lock('length', 0.0000001); t.dyn.lock('length', 0); // 0 is refused, the 1e-7 line is below the minimum
    t.dyn.lock('length', 1e-7); assert.equal(t.dyn.accept(), false, 'too short to draw'); assert.equal(h.shapes().length, 0); assert.ok(h.msgs.some((m) => m.bad));
  });
  test('typing then clicking commits the typed geometry, not the click position', () => {
    const h = setup(); const t = h.tools.line; t.down(h.E(0, 0)); t.up(h.E(0, 0)); t.move(h.E(10, 10)); t.dyn.lock('length', 25); t.dyn.lock('angle', 0);
    t.down(h.E(500, 500)); t.up(h.E(500, 500)); assert.deepEqual(pts(h), [[0, 0], [25, 0]]);
  });
  test('rectangle: width and height keep the drag direction; Alt = centred; Shift is ignored when typing', () => {
    let h = setup(); let t = h.tools.rect; t.down(h.E(100, 100)); t.up(h.E(100, 100)); t.move(h.E(60, 90));
    let f = t.dyn.fields(); near(f[0].value, 40); near(f[1].value, 10);
    t.dyn.lock('width', 80); t.dyn.lock('height', 30); t.dyn.accept(); let b = h.b(h.shapes()[0].id);
    near(b.minX, 20); near(b.maxX, 100); near(b.minY, 70); near(b.maxY, 100);
    h = setup(); t = h.tools.rect; t.down(h.E(0, 0)); t.up(h.E(0, 0)); t.move(h.E(5, 3, { alt: true }));
    t.dyn.lock('width', 40); t.dyn.lock('height', 20); t.move(h.E(5, 3, { alt: true })); f = t.dyn.fields(); near(f[0].value, 40); near(f[1].value, 20);
    t.dyn.accept(); b = h.b(h.shapes()[0].id); near(b.minX, -20); near(b.maxX, 20); near(b.minY, -10); near(b.maxY, 10);
    h = setup(); t = h.tools.rect; t.down(h.E(0, 0)); t.up(h.E(0, 0)); t.move(h.E(50, 10, { shift: true })); near(t.dyn.fields()[0].value, 50); near(t.dyn.fields()[1].value, 50);
    t.dyn.lock('height', 20); t.move(h.E(50, 10, { shift: true })); near(t.dyn.fields()[0].value, 50); near(t.dyn.fields()[1].value, 20); t.dyn.accept(); b = h.b(h.shapes()[0].id); near(b.maxX - b.minX, 50); near(b.maxY - b.minY, 20);
  });
  test('circle: radius or diameter (typing one releases the other)', () => {
    const h = setup(); const t = h.tools.circle; t.down(h.E(10, 10)); t.up(h.E(10, 10)); t.move(h.E(13, 14));
    let f = t.dyn.fields(); assert.deepEqual(f.map((x) => x.id), ['radius', 'diameter']); near(f[0].value, 5); near(f[1].value, 10);
    t.dyn.lock('diameter', 40); f = t.dyn.fields(); near(f[0].value, 20); assert.ok(f[1].locked && !f[0].locked);
    t.dyn.lock('radius', 7); f = t.dyn.fields(); assert.ok(f[0].locked && !f[1].locked); near(f[1].value, 14);
    t.dyn.accept(); const b = h.b(h.shapes()[0].id); near(b.maxX - b.minX, 14, 1e-6); near((b.minX + b.maxX) / 2, 10); near((b.minY + b.maxY) / 2, 10);
  });
  test('ellipse and polygon take typed sizes too', () => {
    let h = setup(); let t = h.tools.ellipse; t.down(h.E(0, 0)); t.up(h.E(0, 0)); t.move(h.E(30, 20)); t.dyn.lock('width', 100); t.dyn.lock('height', 40); t.dyn.accept();
    let b = h.b(h.shapes()[0].id); near(b.maxX - b.minX, 100, 1e-6); near(b.maxY - b.minY, 40, 1e-6);
    h = setup(); t = h.tools.polygon; h.ctx.options.sides = 4; t.down(h.E(50, 50)); t.up(h.E(50, 50)); t.move(h.E(60, 55)); t.dyn.lock('length', 30); t.dyn.lock('angle', 90); t.dyn.accept();
    const n = pts(h)[0]; near(n[0], 50, 1e-5); near(n[1], 80, 1e-5); assert.equal(h.shapes()[0].subpaths[0].nodes.length, 4);
  });
  test('polyline: each segment can be typed; Enter with nothing typed finishes', () => {
    const h = setup(); const t = h.tools.polyline; t.down(h.E(0, 0)); t.up(h.E(0, 0)); t.move(h.E(5, 5));
    t.dyn.lock('length', 10); t.dyn.lock('angle', 0); assert.ok(t.dyn.accept()); assert.equal(t.active, true);
    t.move(h.E(11, 1)); assert.ok(!t.dyn.fields()[0].locked, 'typed values are used up by the point they made');
    t.dyn.lock('length', 10); t.dyn.lock('angle', 90); assert.ok(t.key({ key: 'Enter' }));
    t.move(h.E(0, 20)); t.dyn.lock('length', 5); t.dyn.lock('angle', 180); t.down(h.E(900, 900)); t.up(h.E(900, 900));
    assert.ok(t.key({ key: 'Enter' }), 'nothing typed now: Enter finishes'); assert.deepEqual(pts(h), [[0, 0], [10, 0], [10, 10], [5, 10]]);
  });
  test('tools without typed input expose none, and the pointer-only flow still works unchanged', () => {
    const h = setup(); assert.equal(h.tools.arc.dyn, undefined); assert.equal(h.tools.bezier.dyn, undefined); assert.equal(h.tools.select.dyn, undefined);
    h.drag('line', [0, 0], [30, 40]); assert.deepEqual(pts(h), [[0, 0], [30, 40]]);
  });
});
