import { suite, test, assert } from './harness.js';
import * as tp from '../toolpaths/index.js';
import * as geo from '../geometry/index.js';
import { thinRing } from '../geometry/offset.js';
import { buildSampleProject } from '../io/sample-project.js';
import { createStore } from '../state/store.js';
import { generateGcode } from '../post/generate.js';
import { snapPoint } from '../design/snap.js';
import { hitShape } from '../design/hit.js';
import { serializeProject, parseProject } from '../io/project-file.js';
import { parseGcode } from './gcode-parser.js';

const bumpy = (N, A = 3, B = 0.4) => Array.from({ length: N }, (_, i) => { const a = (i / N) * Math.PI * 2; const r = 90 + A * Math.sin(a * 7) + B * Math.sin(a * 40); return { x: 150 + r * Math.cos(a), y: 150 + r * Math.sin(a) }; });
const timed = (f) => { const t = performance.now(); const r = f(); return [r, performance.now() - t]; };
const area = (r) => { let s = 0; for (let i = 0; i < r.length; i++) { const a = r[i]; const b = r[(i + 1) % r.length]; s += a.x * b.y - b.x * a.y; } return Math.abs(s / 2); };

suite('audit: dense outlines (10,000+ nodes)', () => {
  test('thinRing keeps every dropped vertex within eps of the result and leaves small rings alone', () => {
    const ring = bumpy(12000).map((p) => ({ x: Math.round(p.x * 1000), y: Math.round(p.y * 1000) }));
    const thin = thinRing(ring, 2.5);
    assert.ok(thin.length < ring.length / 4, `thinned to ${thin.length}`);
    const dist = (p, a, b) => { const dx = b.x - a.x; const dy = b.y - a.y; const L2 = dx * dx + dy * dy; const t = L2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2)) : 0; return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy); };
    let worst = 0;
    for (const p of ring) { let best = Infinity; for (let i = 0; i < thin.length; i++) best = Math.min(best, dist(p, thin[i], thin[(i + 1) % thin.length])); worst = Math.max(worst, best); }
    assert.ok(worst <= 2.5 + 1e-9, `worst deviation ${worst}`);
    const small = ring.slice(0, 8); assert.equal(thinRing(small, 50), small);
    assert.equal(thinRing(ring, 0), ring);
  });
  test('offsetting a thinned outline matches the full-resolution area to within the arc tolerance', () => {
    const ring = bumpy(12000);
    const area0 = area(ring);
    for (const d of [-4, 4]) {
      const [out, ms] = timed(() => geo.offset([ring], d));
      assert.equal(out.length, 1);
      const perim = 2 * Math.PI * 90;
      const expected = area0 + d * perim; // first-order area change of a smooth outline
      assert.ok(Math.abs(area(out[0]) - expected) / expected < 0.03, `offset ${d}: area ${area(out[0]).toFixed(0)} vs ~${expected.toFixed(0)}`);
      assert.ok(ms < 3000, `offset ${d} took ${ms.toFixed(0)} ms`);
    }
  });
  test('profile and pocket toolpaths for a 12,000-node outline finish quickly and cut where they should', () => {
    const store = createStore();
    assert.ok(store.tryDispatch({ type: 'shapes/add', shape: { kind: 'path', subpaths: [{ closed: true, nodes: bumpy(12000) }] } }).ok);
    const s = store.getState(); const tool = tp.defaultTool('mm');
    for (const type of ['profile', 'pocket']) {
      const [r, ms] = timed(() => tp.computeOperation({ job: s.job, tools: [tool], shapes: s.shapes }, { type, shapeIds: [s.shapes[0].id], toolId: tool.id, params: tp.defaultOpParams(type, tool, s.job) }));
      assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
      assert.ok(r.moves.length > 1000, `${type}: ${r.moves.length} moves`);
      assert.ok(ms < 8000, `${type} took ${ms.toFixed(0)} ms`);
    }
  });
  test('store, snapping, hit-testing and project files stay fast with 12,000 nodes and with 3,000 shapes', () => {
    const store = createStore();
    const [res, addMs] = timed(() => store.tryDispatch({ type: 'shapes/add', shape: { kind: 'path', subpaths: [{ closed: true, nodes: bumpy(12000) }] } }));
    assert.ok(res.ok); assert.ok(addMs < 500, `add ${addMs.toFixed(0)} ms`);
    const s = store.getState();
    const [, snapMs] = timed(() => { for (let i = 0; i < 100; i++) snapPoint({ x: 100 + i * 0.2, y: 100 }, { shapes: s.shapes, tol: 1 }); });
    assert.ok(snapMs < 1500, `100 snaps ${snapMs.toFixed(0)} ms`);
    const [, hitMs] = timed(() => { for (let i = 0; i < 100; i++) hitShape(s.shapes, { x: 100 + i * 0.2, y: 100 }, 1); });
    assert.ok(hitMs < 1000, `100 hit tests ${hitMs.toFixed(0)} ms`);
    const [back, fileMs] = timed(() => parseProject(serializeProject(s)));
    assert.equal(back.state.shapes[0].subpaths[0].nodes.length, 12000); assert.ok(fileMs < 1000, `save+load ${fileMs.toFixed(0)} ms`);
    const [, undoMs] = timed(() => { store.undo(); store.redo(); }); assert.ok(undoMs < 100);
    const many = createStore();
    const shapes = Array.from({ length: 3000 }, (_, i) => { const cx = (i % 60) * 9; const cy = Math.floor(i / 60) * 9; return { kind: 'path', subpaths: [{ closed: true, nodes: Array.from({ length: 8 }, (_, k) => ({ x: cx + 3 * Math.cos(k * 0.785), y: cy + 3 * Math.sin(k * 0.785) })) }] }; });
    assert.ok(many.tryDispatch({ type: 'shapes/add', shapes }).ok);
    const m = many.getState();
    const [, h2] = timed(() => { for (let i = 0; i < 100; i++) hitShape(m.shapes, { x: i * 3, y: 100 }, 1); }); assert.ok(h2 < 1000, `3000-shape hit tests ${h2.toFixed(0)} ms`);
  });
});

suite('audit: unit conversion', () => {
  const MM = 25.4;
  test('mm -> in -> mm returns the project to within a micron (job, shapes, tools, operations)', () => {
    const store = createStore({ initialState: buildSampleProject() });
    const a = store.getState();
    assert.ok(store.tryDispatch({ type: 'job/setUnits', units: 'in' }).ok);
    const inch = store.getState();
    assert.equal(inch.job.units, 'in');
    assert.ok(Math.abs(inch.job.material.width - a.job.material.width / MM) < 1e-6);
    assert.ok(Math.abs(inch.job.safeZ - a.job.safeZ / MM) < 1e-6);
    assert.ok(Math.abs(inch.tools[0].diameter - a.tools[0].diameter / MM) < 1e-6);
    assert.ok(Math.abs(inch.operations[0].params.depth - a.operations[0].params.depth / MM) < 1e-5, 'operation depth');
    assert.ok(Math.abs(inch.tools[0].feedXY - a.tools[0].feedXY / MM) < 1e-6 && Math.abs(inch.tools[0].feedZ - a.tools[0].feedZ / MM) < 1e-6, 'feed rates are lengths per minute');
    assert.ok(store.tryDispatch({ type: 'job/setUnits', units: 'mm' }).ok);
    const b = store.getState();
    assert.ok(Math.abs(b.job.material.thickness - a.job.material.thickness) < 1e-3);
    for (let i = 0; i < a.shapes.length; i++) {
      const A = a.shapes[i].subpaths; const B = b.shapes[i].subpaths;
      for (let k = 0; k < A.length; k++) for (let n = 0; n < A[k].nodes.length; n++) { assert.ok(Math.abs(A[k].nodes[n].x - B[k].nodes[n].x) < 1e-3 && Math.abs(A[k].nodes[n].y - B[k].nodes[n].y) < 1e-3, `shape ${i} node ${n}`); }
    }
    for (const op of a.operations) { const q = b.operations.find((o) => o.id === op.id); for (const key of ['depth', 'stepdown', 'clearance', 'retractGap']) if (typeof op.params[key] === 'number') assert.ok(Math.abs(op.params[key] - q.params[key]) < Math.max(1e-3, Math.abs(op.params[key]) * 1e-4), `${op.name}.${key}: ${op.params[key]} vs ${q.params[key]}`); }
  });
  test('the same project posts the same physical coordinates in G21 and G20 (and tool numbers, feeds) ', () => {
    const base = buildSampleProject();
    const jobsOf = (st) => st.operations.map((op) => ({ op, tool: st.tools.find((t) => t.id === op.toolId), moves: tp.computeOperation(st, op).moves }));
    const mmText = generateGcode({ state: base, jobs: jobsOf(base), post: 'grbl', options: { date: 'x', decimals: 4 } }).text;
    const store = createStore({ initialState: base }); store.tryDispatch({ type: 'job/setUnits', units: 'in' });
    const inSt = store.getState();
    const inText = generateGcode({ state: inSt, jobs: jobsOf(inSt), post: 'grbl', options: { date: 'x', decimals: 5 } }).text;
    assert.ok(/G21/.test(mmText) && !/G20/.test(mmText)); assert.ok(/G20/.test(inText) && !/G21/.test(inText));
    const A = parseGcode(mmText); const B = parseGcode(inText);
    assert.equal(A.errors.length, 0, JSON.stringify(A.errors.slice(0, 2))); assert.equal(B.errors.length, 0, JSON.stringify(B.errors.slice(0, 2)));
    assert.equal(A.units, 'mm'); assert.equal(B.units, 'in');
    for (const k of ['minX', 'maxX', 'minY', 'maxY', 'minZ', 'maxZ']) assert.ok(Math.abs(A.bounds[k] - B.bounds[k]) < 0.02, `${k}: ${A.bounds[k]} mm vs ${B.bounds[k]} mm`);
    const len = (r, f) => r.motions.reduce((n, m) => n + (m.kind === 'rapid' ? 0 : Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y, m.to.z - m.from.z) * f), 0);
    const la = len(A, 1); const lb = len(B, MM);
    assert.ok(Math.abs(la - lb) / la < 0.01, `cutting length ${la.toFixed(1)} mm vs ${lb.toFixed(1)} mm`);
    const feeds = (t) => [...new Set([...t.matchAll(/F(\d+(?:\.\d+)?)/g)].map((m) => +m[1]))].sort((x, y) => x - y);
    const fa = feeds(mmText); const fb = feeds(inText).map((v) => v * MM);
    for (const f of fa) assert.ok(fb.some((g) => Math.abs(f - g) < Math.max(1, f * 0.02)), `feed ${f} mm/min has no matching inch feed (${fb.map((v) => v.toFixed(1)).join(', ')})`);
  });
  test('G-code output units can be forced independent of the job units', () => {
    const base = buildSampleProject();
    const jobs = base.operations.map((op) => ({ op, tool: base.tools.find((t) => t.id === op.toolId), moves: tp.computeOperation(base, op).moves }));
    const a = generateGcode({ state: base, jobs, post: 'grbl', options: { date: 'x', units: 'in', decimals: 5 } });
    assert.equal(a.units, 'in'); assert.ok(/G20/.test(a.text));
    const parsed = parseGcode(a.text); assert.equal(parsed.errors.length, 0); assert.ok(parsed.motions.length > 10); assert.equal(parsed.units, 'in');
  });
});
