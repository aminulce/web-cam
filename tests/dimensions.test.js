import { suite, test, assert } from './harness.js';
import * as tp from '../toolpaths/index.js';
import { createStore } from '../state/store.js';
import { rect, circle } from './helpers.js';
import { shapeDimensions, gestureDimensions, tabMarkers, tabLabel, boxDimensions, fmtLen } from '../design/dimensions.js';
import { rectSubpaths, circleSubpaths, polylineSubpaths, lineSubpaths, ellipseSubpaths } from '../design/builders.js';

const JOB = { units: 'mm', material: { width: 300, height: 300, thickness: 18 }, zeroPosition: 'bottom-left', zZero: 'material-top', safeZ: 8 };
const EM = { id: 'em', ...tp.defaultTool('mm'), diameter: 6, stepdown: 3 };
const sh = (subpaths) => { const st = createStore(); st.dispatch({ type: 'shapes/add', shape: { name: 's', kind: 'path', subpaths } }); return st.getState().shapes[0]; };
const near = (a, b, e = 1e-6) => assert.approx(a, b, e);

suite('dimensions: what is shown for a selection', () => {
  test('rectangle: width and height; circle: diameter; line: length and angle; polygon: every side', () => {
    let d = shapeDimensions([sh(rectSubpaths(10, 20, 110, 70))], 'mm'); assert.deepEqual(d.map((x) => x.text), ['100', '50']);
    d = shapeDimensions([sh(circleSubpaths(50, 50, 12.5))], 'mm'); assert.equal(d.length, 1); assert.equal(d[0].type, 'radial'); assert.equal(d[0].text, 'Ø25');
    d = shapeDimensions([sh(lineSubpaths({ x: 0, y: 0 }, { x: 30, y: 40 }))], 'mm'); assert.deepEqual(d.map((x) => x.text), ['50', '53.13°']); assert.equal(d[1].type, 'angle');
    d = shapeDimensions([sh(polylineSubpaths([{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 40 }], true))], 'mm'); assert.deepEqual(d.map((x) => x.text), ['30', '40', '50']);
    d = shapeDimensions([sh(ellipseSubpaths(0, 0, 20, 10))], 'mm'); assert.deepEqual(d.map((x) => x.text), ['40', '20']);
  });
  test('several shapes: overall width and height; nothing selected: nothing; inches use 4 decimals', () => {
    const d = shapeDimensions([sh(rectSubpaths(0, 0, 10, 10)), sh(rectSubpaths(90, 40, 100, 50))], 'mm'); assert.deepEqual(d.map((x) => x.text), ['100', '50']);
    assert.deepEqual(shapeDimensions([], 'mm'), []);
    assert.equal(fmtLen(1.234567, 'in'), '1.2346'); assert.equal(fmtLen(1.23456, 'mm'), '1.235'); assert.equal(fmtLen(-0, 'mm'), '0');
  });
  test('curves and long polylines fall back to the overall size (no label clutter)', () => {
    const pts = Array.from({ length: 40 }, (_, i) => ({ x: i * 3, y: (i % 2) * 5 })); const d = shapeDimensions([sh(polylineSubpaths(pts, false))], 'mm'); assert.equal(d.length, 2);
  });
  test('gesture dimensions follow the tool (line, circle, rectangle centred or not)', () => {
    let d = gestureDimensions('line', { x: 0, y: 0 }, { x: 0, y: 25 }, 'mm'); assert.deepEqual(d.map((x) => x.text), ['25', '90°']);
    d = gestureDimensions('circle', { x: 0, y: 0 }, { x: 3, y: 4 }, 'mm'); assert.equal(d[0].text, 'R 5 · Ø 10');
    d = gestureDimensions('rect', { x: 0, y: 0 }, { x: 20, y: 10 }, 'mm', { centered: true }); assert.deepEqual(d.map((x) => x.text), ['40', '20']);
    assert.deepEqual(gestureDimensions('line', { x: 1, y: 1 }, { x: 1, y: 1 }, 'mm'), []); assert.deepEqual(gestureDimensions('bezier', { x: 0, y: 0 }, { x: 1, y: 1 }, 'mm'), []);
    assert.equal(boxDimensions(0, 0, 0, 5, 'mm').length, 1, 'zero width has no width dimension');
  });
});

suite('profile tabs: positions for the 2D window', () => {
  const run = (over, shapes = [{ id: 'a', name: 'a', rings: [rect(0, 0, 100, 50)] }]) => tp.computeOperation({ job: JOB, tools: [EM], shapes }, { type: 'profile', shapeIds: shapes.map((s) => s.id), toolId: 'em', params: { ...tp.defaultOpParams('profile', EM, JOB), side: 'outside', depth: 10, stepdown: 5, entry: 'plunge', ...over } });
  test('result.tabs lists every tab with its centre on the cut line and a unit tangent', () => {
    const r = run({ tabs: true, tabCount: 4, tabWidth: 6, tabHeight: 3 }); assert.equal(r.tabs.length, 4);
    for (const t of r.tabs) { near(Math.hypot(t.tx, t.ty), 1, 1e-6); const dx = Math.min(Math.abs(t.x - -3), Math.abs(t.x - 103)); const dy = Math.min(Math.abs(t.y - -3), Math.abs(t.y - 53)); const onLine = (t.x >= -3 - 1e-6 && t.x <= 103 + 1e-6 && Math.abs(dy) < 0.05) || (t.y >= -3 - 1e-6 && t.y <= 53 + 1e-6 && Math.abs(dx) < 0.05); assert.ok(onLine, `${t.x},${t.y} lies on the offset contour (tool radius 3)`); }
    assert.deepEqual(run({ tabs: false }).tabs, [], 'no tabs when the option is off');
  });
  test('tab markers have the typed width; the label states width and thickness', () => {
    const r = run({ tabs: true, tabCount: 2, tabWidth: 8, tabHeight: 2.5 }); const m = tabMarkers(r.tabs, 8); assert.equal(m.length, 2);
    for (const k of m) near(Math.hypot(k.b.x - k.a.x, k.b.y - k.a.y), 8, 1e-6);
    assert.equal(tabLabel(8, 2.5, 'mm'), 'Tab 8 wide × 2.5 thick');
  });
  test('changing width or thickness changes the cut, and a contour too short for tabs reports fewer markers', () => {
    const a = run({ tabs: true, tabCount: 4, tabWidth: 6, tabHeight: 3 }); const b = run({ tabs: true, tabCount: 4, tabWidth: 12, tabHeight: 5 });
    assert.ok(JSON.stringify(a.moves) !== JSON.stringify(b.moves), 'different tab size, different toolpath');
    const small = run({ tabs: true, tabCount: 8, tabWidth: 10, tabHeight: 4 }, [{ id: 'a', name: 'a', rings: [rect(0, 0, 30, 30)] }]); assert.ok(small.tabs.length < 8); assert.ok(small.warnings.some((w) => w.code === 'tabs-fewer' || w.code === 'tabs-none'));
  });
  test('circles and holes: tabs only on the outer contour', () => {
    const r = run({ tabs: true, tabCount: 3, tabWidth: 6, tabHeight: 2 }, [{ id: 'c', name: 'c', rings: [circle(100, 100, 30)] }]); assert.equal(r.tabs.length, 3);
    for (const t of r.tabs) near(Math.hypot(t.x - 100, t.y - 100), 33, 0.05);
  });
});
