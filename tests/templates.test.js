import { suite, test, assert } from './harness.js';
import * as tp from '../toolpaths/index.js';
import { createStore } from '../state/store.js';
import { defaultState } from '../state/schema.js';
import { TEMPLATES, templateById, templateDefaults, buildTemplate, dogbone } from '../design/templates.js';
import { makeBoundary } from '../toolpaths/spatial.js';
import * as geo from '../geometry/index.js';

function project(units = 'mm') {
  const st = createStore({ initialState: defaultState(units) });
  const mm = units === 'mm';
  st.dispatch({ type: 'job/update', patch: { material: { width: mm ? 1200 : 48, height: mm ? 800 : 32, thickness: mm ? 12 : 0.5 } } });
  st.dispatch({ type: 'tools/add', tool: mm ? { type: 'endmill', name: '3 mm', diameter: 3, stepdown: 3 } : { type: 'endmill', name: '1/8"', diameter: 0.125, stepdown: 0.12 } });
  return st;
}

suite('ready-made projects', () => {
  for (const t of TEMPLATES) {
    test(`${t.name}: builds, adds its parts and operations, and every toolpath calculates`, () => {
      const st = project(); const s = st.getState(); const tool = s.tools.at(-1);
      const r = buildTemplate(s, t.id, templateDefaults(t, 'mm'), { toolId: tool.id });
      assert.equal(r.warnings.length, 0, r.warnings.join(' '));
      st.dispatch({ type: 'batch', actions: r.actions });
      const after = st.getState();
      assert.ok(after.operations.length >= 1 && after.operations.length === r.ops);
      const M = after.job.material;
      for (const sh of after.shapes) for (const ring of [...sh.rings, ...sh.strokes]) for (const p of ring) assert.ok(p.x >= 0 && p.y >= 0 && p.x <= M.width && p.y <= M.height, `${sh.name} inside the material`);
      for (const op of after.operations) {
        const res = tp.computeOperation(after, op);
        assert.ok(res.ok && res.moves.length, `${op.name}: ${JSON.stringify(res.errors)}`);
      }
      const outline = after.operations.find((o) => o.params.side === 'outside');
      assert.ok(outline && outline === after.operations.at(-1), 'parts are cut out last');
    });
  }
  test('a second project goes below the first', () => {
    const st = project(); const tool = st.getState().tools.at(-1).id;
    st.dispatch({ type: 'batch', actions: buildTemplate(st.getState(), 'coasters', templateDefaults(templateById('coasters'), 'mm'), { toolId: tool }).actions });
    const firstMax = Math.max(...st.getState().shapes.flatMap((x) => x.rings.flat().map((p) => p.y)));
    const n = st.getState().shapes.length;
    st.dispatch({ type: 'batch', actions: buildTemplate(st.getState(), 'tray', templateDefaults(templateById('tray'), 'mm'), { toolId: tool }).actions });
    const second = st.getState().shapes.slice(n);
    assert.ok(Math.min(...second.flatMap((x) => x.rings.flat().map((p) => p.y))) > firstMax);
  });
  test('inch projects build too', () => {
    const st = project('in'); const s = st.getState();
    for (const t of TEMPLATES) { const r = buildTemplate(s, t.id, templateDefaults(t, 'in'), { toolId: s.tools.at(-1).id }); assert.ok(r.actions.length > 1, t.id); }
  });
  test('box: every finger fills the recess of the panel it meets (no gaps, no overlaps)', () => {
    const T = 12; const p = { ...templateDefaults(templateById('box'), 'mm'), lid: 'closed', fit: 0 };
    const parts = templateById('box').build(p, { T, r: 1.5, k: 1, units: 'mm' });
    const by = Object.fromEntries(parts.map((x) => [x.name, makeBoundary(x.pieces[0].rings)]));
    const W = p.width; const D = p.depth; const H = p.height;
    let checked = 0;
    for (let x = 0.5; x < W; x += 1) { // the front's bottom strip against the bottom's front strip
      const a = by.Front.inside(x, T / 2); const b = by.Bottom.inside(x, T / 2);
      if (x > T && x < W - T) { assert.ok(a !== b, `front/bottom at x ${x}`); checked++; }
    }
    for (let y = 0.5; y < H; y += 1) { // the front's left strip against the left side's front strip
      const a = by.Front.inside(T / 2, y); const b = by['Left side'].inside(T / 2, y);
      if (y > T && y < H - T) { assert.ok(a !== b, `front/side at y ${y}`); checked++; }
    }
    for (let x = 0.5; x < D; x += 1) {
      const a = by['Left side'].inside(x, T / 2); const b = by.Bottom.inside(T / 2, x);
      if (x > T && x < D - T) { assert.ok(a !== b, `side/bottom at ${x}`); checked++; }
    }
    // each outside corner cube belongs to exactly one panel: the front / back
    assert.ok(by.Front.inside(T / 2, T / 2) && !by.Bottom.inside(T / 2, T / 2) && !by['Left side'].inside(T / 2, T / 2), `corner: front ${by.Front.inside(T / 2, T / 2)} bottom ${by.Bottom.inside(T / 2, T / 2)} side ${by['Left side'].inside(T / 2, T / 2)}`);
    assert.ok(checked > 200);
  });
  test('dog-bones: a slot gets round reliefs at its inner corners only', () => {
    const slotted = geo.subtract([[{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 30 }, { x: 0, y: 30 }]], [[{ x: 20, y: -5 }, { x: 32, y: -5 }, { x: 32, y: 15 }, { x: 20, y: 15 }]], { units: 'mm' });
    const out = dogbone(slotted, 3, 'mm');
    const b = makeBoundary(out);
    assert.ok(!b.inside(20.3, 14.7) && !b.inside(31.7, 14.7), 'the inner corners are relieved');
    assert.ok(b.inside(1, 1) && b.inside(49, 29) && b.inside(15, 10), 'the rest is untouched');
    assert.ok(b.inside(20.5, 5) === false && b.inside(19.5, 5), 'the slot is still there');
  });
  test('bad sizes are refused', () => {
    const st = project(); const s = st.getState();
    assert.throws(() => buildTemplate(s, 'box', { ...templateDefaults(templateById('box'), 'mm'), width: 20 }, { toolId: s.tools.at(-1).id }));
    assert.throws(() => buildTemplate(s, 'coasters', { ...templateDefaults(templateById('coasters'), 'mm'), count: 2.5 }, { toolId: s.tools.at(-1).id }));
    assert.throws(() => buildTemplate(s, 'tray', templateDefaults(templateById('tray'), 'mm'), { toolId: 'nope' }));
  });
});
