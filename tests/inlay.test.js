import { suite, test, assert } from './harness.js';
import * as tp from '../toolpaths/index.js';
import { createField, cutPath, heightAt } from '../sim/removal.js';
import { createStore } from '../state/store.js';
import { defaultState } from '../state/schema.js';
import { buildInlay, inlayDefaults } from '../design/inlay.js';

const rect = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const tri = (x, y, s) => [{ x, y }, { x: x + s, y }, { x: x + s / 2, y: y + s * 0.8 }];

function setup(clear = false) {
  const st = createStore({ initialState: defaultState('mm') });
  st.dispatch({ type: 'job/update', patch: { material: { width: 300, height: 200, thickness: 19 } } });
  st.dispatch({ type: 'shapes/add', shapes: [{ name: 'bar', rings: [rect(20, 20, 30, 8)] }, { name: 'tri', rings: [tri(60, 15, 20)] }] });
  st.dispatch({ type: 'tools/add', tool: { type: 'vbit', name: '90° V', diameter: 16, angle: 90, tip: 0 } });
  st.dispatch({ type: 'tools/add', tool: { type: 'endmill', name: '3 mm', diameter: 3 } });
  const s = st.getState();
  const vb = s.tools.find((t) => t.name === '90° V').id; const em = s.tools.find((t) => t.name === '3 mm').id;
  const r = buildInlay(s, s.shapes.map((x) => x.id), { ...inlayDefaults('mm'), toolId: vb, clearToolId: clear ? em : null });
  st.dispatch({ type: 'batch', actions: r.actions });
  return { st, r };
}
function carve(state, ops) {
  const f = createField({ minX: 0, minY: 0, maxX: 200, maxY: 60, topZ: 0, bottomZ: -19, cell: 0.1 });
  for (const op of ops) {
    const r = tp.computeOperation(state, op);
    assert.ok(r.ok, JSON.stringify(r.errors));
    const tool = state.tools.find((t) => t.id === op.toolId);
    const s = { type: tool.type, diameter: tool.diameter, angle: tool.angle, tip: tool.tip };
    for (let i = 1; i < r.moves.length; i++) if (r.moves[i].type !== 'rapid') cutPath(f, s, [r.moves[i - 1], r.moves[i]]);
  }
  return f;
}

suite('V-carve inlay', () => {
  test('creates the pocket, a mirrored plug in a frame, and the plug carve with its start depth', () => {
    const { st, r } = setup();
    const s = st.getState();
    assert.deepEqual(s.operations.map((o) => o.name), ['Inlay pocket', 'Inlay plug']);
    const plug = s.operations[1]; const D = inlayDefaults('mm');
    assert.equal(plug.params.startDepth, D.pocketDepth - D.gap);
    assert.equal(plug.params.flatDepth, D.plugHeight);
    const shape = s.shapes.find((x) => x.id === r.ids.plugShape);
    assert.equal(shape.rings.length, 3, 'frame + the two artwork rings');
    assert.equal(r.warnings.length, 0, r.warnings.join(' '));
  });
  test('the plug, turned over, fits the pocket: no interference, tight walls, the glue gap at the bottom', () => {
    const { st } = setup();
    const s = st.getState();
    const fem = carve(s, [s.operations[0]]); const male = carve(s, [s.operations[1]]);
    const D = inlayDefaults('mm'); const S = D.pocketDepth - D.gap;
    const plugShape = s.shapes.find((x) => x.name.startsWith('Inlay plug'));
    // mirror back: x' = maxX - x + dx, with the frame's left edge at maxX + spacing
    const xs = plugShape.rings[0].map((p) => p.x); const frameL = Math.min(...xs); const frameR = Math.max(...xs);
    const minX = 20; const maxX = 80;
    const margin = (frameR - frameL - (maxX - minX)) / 2; const dx = frameL + margin; // x' = maxX - x + dx
    let worst = -Infinity; let wallGap = 0; let n = 0;
    for (let x = 18; x < 82; x += 0.3) for (let y = 12; y < 34; y += 0.3) {
      const hf = -heightAt(fem, x, y); const zm = heightAt(male, maxX - x + dx, y);
      if (!(zm === zm)) continue;
      const over = S + zm - hf; // > 0: the plug hits the pocket
      worst = Math.max(worst, over);
      if (hf > 0.3 && hf < S - 0.3) { wallGap = Math.max(wallGap, -over); n++; }
    }
    assert.ok(n > 100, 'wall samples');
    assert.ok(worst < 0.2, `interference ${worst}`);
    assert.ok(wallGap < 0.25, `wall gap ${wallGap}`);
  });
  test('with a clearing bit each carve gets its clearing pass first', () => {
    const { st } = setup(true);
    const s = st.getState();
    assert.deepEqual(s.operations.map((o) => o.type), ['pocket', 'vcarve', 'pocket', 'vcarve']);
    const plugClear = s.operations[2];
    const r = tp.computeOperation(s, plugClear);
    assert.ok(r.ok, JSON.stringify(r.errors));
    const D = inlayDefaults('mm');
    assert.ok(Math.abs(Math.min(...r.moves.map((m) => m.z)) + (D.pocketDepth - D.gap + D.plugHeight)) < 1e-6, 'plug clearing goes to start + flat depth');
  });
  test('bad settings are refused', () => {
    const { st } = setup();
    const s = st.getState(); const vb = s.tools.find((t) => t.type === 'vbit').id;
    assert.throws(() => buildInlay(s, [], { ...inlayDefaults('mm'), toolId: vb }));
    assert.throws(() => buildInlay(s, [s.shapes[0].id], { ...inlayDefaults('mm'), toolId: vb, gap: 5 }));
    assert.throws(() => buildInlay(s, [s.shapes[0].id], { ...inlayDefaults('mm'), toolId: s.tools.find((t) => t.type === 'endmill').id }));
  });
});
