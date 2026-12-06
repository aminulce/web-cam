import { suite, test, assert } from './harness.js';
import { createStore } from '../state/store.js';
import { exportDrawing, ExportError } from '../io/export/index.js';
import { exportDxf, asCircle, layerNames } from '../io/export/dxf.js';
import { importDrawing } from '../io/import/index.js';
import { parseProject } from '../io/project-file.js';
import { flattenSubpath } from '../design/flatten.js';
import { rectSubpaths, circleSubpaths, ellipseSubpaths, polygonSubpaths, polylineSubpaths, lineSubpaths, arcSubpaths } from '../design/builders.js';
import { parseFont } from '../fonts/ttf.js';
import { layoutText } from '../design/text.js';
import { translate } from '../design/matrix.js';

const isNode = typeof process !== 'undefined' && Boolean(process.versions && process.versions.node);
const fs = isNode ? await import('node:fs') : null;

const ringArea = (sp) => { const r = flattenSubpath(sp, 0.0005); let s = 0; for (let i = 0; i < r.length; i++) { const a = r[i]; const b = r[(i + 1) % r.length]; s += a.x * b.y - b.x * a.y; } return s / 2; };
const absArea = (shape) => shape.subpaths.filter((p) => p.closed).reduce((a, p) => a + Math.abs(ringArea(p)), 0);
const nodeCount = (shape) => shape.subpaths.reduce((a, p) => a + p.nodes.length, 0);
const bbox = (shape) => { let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity; for (const sp of shape.subpaths) for (const p of flattenSubpath(sp, 0.0005)) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); } return { x0, y0, x1, y1 }; };
const sub = (closed, pts) => ({ closed, nodes: pts.map(([x, y]) => ({ x, y })) });

const blob = () => ({ closed: true, nodes: [
  { x: 10, y: 10, b: { x: 18, y: 8 } }, { x: 30, y: 20, a: { x: 24, y: 8 }, b: { x: 34, y: 28 } },
  { x: 20, y: 34, a: { x: 32, y: 34 }, b: { x: 14, y: 34 } }, { x: 8, y: 22, a: { x: 8, y: 30 } }] });
const mixed = () => ({ closed: true, nodes: [
  { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 30, y: 10, a: { x: 26, y: 0 }, b: { x: 30, y: 4 } },
  { x: 30, y: 20 }, { x: 10, y: 20 }, { x: 0, y: 12 }] });

function projectOf(units, defs) {
  const st = createStore();
  if (units !== 'mm') st.dispatch({ type: 'job/setUnits', units });
  for (const d of defs) st.dispatch({ type: 'shapes/add', shape: d });
  return st;
}
const def = (name, subpaths, fill) => ({ name, kind: 'path', subpaths, ...(fill ? { fill } : {}) });
const CASES = () => [
  def('Rect', rectSubpaths(5, 5, 45, 35)), def('Circle', circleSubpaths(80, 20, 12)), def('Ellipse', ellipseSubpaths(120, 20, 15, 8, 0.4)),
  def('Blob', [blob()]), def('Mixed', [mixed()].map((s) => ({ ...s, nodes: s.nodes.map((n) => ({ ...n, x: n.x + 150 })) }))),
  def('Plate with holes', [...rectSubpaths(0, 60, 60, 100), ...circleSubpaths(15, 80, 6), ...circleSubpaths(45, 80, 6)]),
  def('Star', polygonSubpaths(100, 80, 20, 5, 0.3, 0.45)), def('Open poly', polylineSubpaths([{ x: 130, y: 60 }, { x: 150, y: 100 }, { x: 170, y: 65 }, { x: 190, y: 95 }])),
  def('One line', lineSubpaths({ x: 0, y: 110 }, { x: 40, y: 125 })),
];

function roundTrip(units, format, cases = CASES()) {
  const st = projectOf(units, cases);
  const state = st.getState();
  const ex = exportDrawing(state, format);
  const back = importDrawing(ex.text, `x${ex.ext}`, { targetUnits: units, grouping: format === 'svg' ? 'element' : 'layer' });
  return { state, ex, back };
}
function compare(state, back, tolPos, tolArea) {
  for (const orig of state.shapes) {
    const got = back.shapes.find((s) => s.name === orig.name);
    assert.ok(got, `shape "${orig.name}" missing after round trip (have ${back.shapes.map((s) => s.name).join(', ')})`);
    const a0 = absArea(orig); const a1 = absArea(got);
    assert.approx(a1, a0, Math.max(tolArea, a0 * 1e-4), `${orig.name} area`);
    const b0 = bbox(orig); const b1 = bbox(got);
    for (const k of ['x0', 'y0', 'x1', 'y1']) assert.approx(b1[k], b0[k], tolPos, `${orig.name} bounds ${k}`);
    assert.equal(got.subpaths.length, orig.subpaths.length, `${orig.name} subpath count`);
    assert.equal(got.subpaths.filter((p) => p.closed).length, orig.subpaths.filter((p) => p.closed).length, `${orig.name} closed count`);
  }
}

suite('export: SVG round trip', () => {
  for (const units of ['mm', 'in']) {
    test(`geometry survives export -> import in ${units}`, () => {
      const cases = units === 'in' ? CASES().map((d) => ({ ...d, subpaths: d.subpaths.map((s) => ({ ...s, nodes: s.nodes.map((n) => ({ x: n.x / 25.4, y: n.y / 25.4, ...(n.a ? { a: { x: n.a.x / 25.4, y: n.a.y / 25.4 } } : {}), ...(n.b ? { b: { x: n.b.x / 25.4, y: n.b.y / 25.4 } } : {}) })) })) })) : CASES();
      const { state, back, ex } = roundTrip(units, 'svg', cases);
      assert.equal(back.units.how, 'width attribute');
      compare(state, back, units === 'in' ? 2e-5 : 5e-4, units === 'in' ? 1e-4 : 0.01);
      assert.ok(ex.text.includes(units === 'in' ? 'in"' : 'mm"'));
    });
  }
  test('curves keep their exact node count and handles', () => {
    const { back } = roundTrip('mm', 'svg', [def('Blob', [blob()])]);
    const sp = back.shapes[0].subpaths[0]; assert.equal(sp.nodes.length, 4); assert.equal(sp.closed, true);
    const o = blob();
    for (let i = 0; i < 4; i++) { assert.approx(sp.nodes[i].x, o.nodes[i].x, 1e-4); if (o.nodes[i].b) assert.approx(sp.nodes[i].b.y, o.nodes[i].b.y, 1e-4); }
  });
  test('shape fill rule round-trips (text-like nonzero vs evenodd)', () => {
    const { back } = roundTrip('mm', 'svg', [def('A', rectSubpaths(0, 0, 10, 10), 'nonzero'), def('B', rectSubpaths(20, 0, 30, 10), 'evenodd')]);
    assert.equal(back.shapes.find((s) => s.name === 'A').fill, 'nonzero'); assert.equal(back.shapes.find((s) => s.name === 'B').fill, 'evenodd');
  });
  test('double round trip is stable (export of an import equals the first export)', () => {
    const st = projectOf('mm', CASES());
    const e1 = exportDrawing(st.getState(), 'svg');
    const imp = importDrawing(e1.text, 'a.svg', { grouping: 'element' });
    const st2 = createStore(); for (const s of imp.shapes) st2.dispatch({ type: 'shapes/add', shape: s });
    const e2 = exportDrawing(st2.getState(), 'svg');
    const strip = (t) => t.replace(/ d="[^"]*"/g, '');
    assert.equal(strip(e2.text), strip(e1.text));
    const nums = (t) => (t.match(/-?\d+\.?\d*/g) || []).map(Number);
    const n1 = nums(e1.text.match(/ d="[^"]*"/g).join('')); const n2 = nums(e2.text.match(/ d="[^"]*"/g).join(''));
    assert.equal(n1.length, n2.length);
    n1.forEach((v, i) => assert.approx(n2[i], v, 2e-5));
  });
  test('names with markup characters are escaped and restored', () => {
    const { ex, back } = roundTrip('mm', 'svg', [def('A & B <"x">', rectSubpaths(0, 0, 5, 5))]);
    assert.ok(!ex.text.includes('<"x">')); assert.equal(back.shapes[0].name, 'A & B <"x">');
  });
  test('a shape far from the origin keeps its world position (data-cam-origin)', () => {
    const { back } = roundTrip('mm', 'svg', [def('Far', rectSubpaths(1200, 900, 1250, 950))]);
    assert.approx(back.stats.bounds.minX, 1200, 1e-4); assert.approx(back.stats.bounds.minY, 900, 1e-4);
  });
  test('negative coordinates', () => {
    const { back } = roundTrip('mm', 'svg', [def('Neg', rectSubpaths(-50, -30, -10, -5))]);
    assert.approx(back.stats.bounds.minX, -50, 1e-4); assert.approx(back.stats.bounds.maxY, -5, 1e-4);
  });
  test('a single horizontal line (zero height) is exportable and importable', () => {
    const { back } = roundTrip('mm', 'svg', [def('Flat', lineSubpaths({ x: 0, y: 5 }, { x: 10, y: 5 }))]);
    assert.approx(back.stats.width, 10, 1e-6); assert.approx(back.stats.bounds.minY, 5, 1e-4);
  });
});

suite('export: DXF round trip', () => {
  for (const units of ['mm', 'in']) {
    test(`geometry survives export -> import in ${units}`, () => {
      const cases = units === 'in' ? CASES().map((d) => ({ ...d, subpaths: d.subpaths.map((s) => ({ ...s, nodes: s.nodes.map((n) => ({ x: n.x / 25.4, y: n.y / 25.4, ...(n.a ? { a: { x: n.a.x / 25.4, y: n.a.y / 25.4 } } : {}), ...(n.b ? { b: { x: n.b.x / 25.4, y: n.b.y / 25.4 } } : {}) })) })) })) : CASES();
      const { state, back, ex } = roundTrip(units, 'dxf', cases);
      assert.equal(back.units.how, '$INSUNITS in the file header');
      compare(state, back, units === 'in' ? 2e-5 : 5e-4, units === 'in' ? 1e-4 : 0.01);
      assert.ok(ex.stats.circles >= 2 && ex.stats.splines >= 2 && ex.stats.polylines >= 2 && ex.stats.lines >= 1, JSON.stringify(ex.stats));
    });
  }
  test('mixed straight/curved subpath is rejoined into one closed subpath', () => {
    const { back } = roundTrip('mm', 'dxf', [def('Mixed', [mixed()])]);
    assert.equal(back.shapes[0].subpaths.length, 1); assert.equal(back.shapes[0].subpaths[0].closed, true);
    assert.approx(Math.abs(ringArea(back.shapes[0].subpaths[0])), Math.abs(ringArea(mixed())), 0.01);
  });
  test('4-node Bezier circle is written as a CIRCLE and recognised even when rotated', () => {
    const rot = ellipseSubpaths(10, 10, 5, 5, 0.7);
    assert.ok(asCircle(rot[0]));
    assert.equal(asCircle(ellipseSubpaths(10, 10, 5, 3, 0)[0]), null);
    assert.equal(asCircle(rectSubpaths(0, 0, 4, 4)[0]), null);
    const squashed = circleSubpaths(0, 0, 5)[0]; squashed.nodes[1].b = { x: squashed.nodes[1].b.x, y: squashed.nodes[1].b.y + 1 };
    assert.equal(asCircle(squashed), null);
  });
  test('circle hole in a plate stays a hole', () => {
    const { back } = roundTrip('mm', 'dxf', [def('Plate', [...rectSubpaths(0, 0, 60, 40), ...circleSubpaths(30, 20, 8)])]);
    assert.equal(back.shapes[0].subpaths.length, 2);
  });
  test('layer names are sanitised and unique', () => {
    const names = layerNames([{ name: 'a<b>' }, { name: 'A<B>' }, { name: '0' }, { name: '' }, { name: 'x' + 'y'.repeat(400) }]);
    assert.equal(new Set(names.map((n) => n.toUpperCase())).size, 5);
    assert.ok(names.every((n) => !/[<>/\\":;?*|=`]/.test(n) && n.length <= 210 && n !== '0'));
  });
  test('file structure: numeric group codes, unique handles below HANDSEED, EOF last', () => {
    const st = projectOf('mm', CASES());
    const { text } = exportDrawing(st.getState(), 'dxf');
    const lines = text.split('\n'); assert.equal(lines.pop(), ''); assert.equal(lines.length % 2, 0);
    for (let i = 0; i < lines.length; i += 2) assert.ok(/^-?\d+$/.test(lines[i].trim()), `line ${i + 1}: "${lines[i]}"`);
    assert.deepEqual(lines.slice(-4), ['0', 'ENDSEC', '0', 'EOF']);
    assert.deepEqual(lines.slice(0, 4), ['0', 'SECTION', '2', 'HEADER']);
    const handles = []; for (let i = lines.indexOf('TABLES') - 1; i < lines.length; i += 2) if (lines[i] === '5') handles.push(parseInt(lines[i + 1], 16));
    assert.equal(new Set(handles).size, handles.length, 'handles are unique');
    const seed = parseInt(lines[lines.indexOf('$HANDSEED') + 2], 16); assert.ok(handles.every((h) => h < seed));
    const layerTable = lines.slice(lines.indexOf('LAYER')); // first occurrence is the TABLE name
    assert.ok(text.includes('AcDbLayerTableRecord'));
    // all entity layers are defined in the layer table
    const defined = new Set(); for (let i = 0; i < lines.length; i += 2) if (lines[i] === '0' && lines[i + 1] === 'LAYER') { let j = i + 2; while (lines[j] !== '2') j += 2; defined.add(lines[j + 1]); }
    const ents = lines.indexOf('ENTITIES') - 1;
    for (let i = ents; i < lines.length; i += 2) if (lines[i] === '8') assert.ok(defined.has(lines[i + 1]), `undefined layer ${lines[i + 1]}`);
    void layerTable;
  });
  test('many layers do not collide handles', () => {
    const defs = []; for (let i = 0; i < 300; i++) defs.push(def(`L${i}`, rectSubpaths(i, 0, i + 0.5, 1)));
    const { text } = exportDrawing(projectOf('mm', defs).getState(), 'dxf');
    const lines = text.split('\n'); const handles = []; for (let i = 0; i < lines.length - 1; i += 2) if (lines[i] === '5') handles.push(lines[i + 1]);
    assert.equal(new Set(handles).size, handles.length);
  });
  test('arc (3-point) shape round trips', () => {
    const arc = arcSubpaths({ x: 0, y: 0 }, { x: 10, y: 6 }, { x: 20, y: 0 });
    const { state, back } = roundTrip('mm', 'dxf', [def('Arc', arc)]);
    compare(state, back, 5e-4, 0.01);
  });
});

suite('export: text outlines and selection', () => {
  if (!isNode) return;
  const font = parseFont((() => { const b = fs.readFileSync(new URL('../fonts/files/DejaVuSans.ttf', import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); })());
  const textDef = (content) => {
    const lay = layoutText(font, content, 30, 0); const m = translate(10, 10);
    return { name: `Text ${content}`, kind: 'text', text: { content, font: 'DejaVu Sans', size: 30, spacing: 0, matrix: m }, subpaths: lay.subpaths.map((s) => ({ closed: s.closed, nodes: s.nodes.map((n) => { const o = { x: n.x + 10, y: n.y + 10 }; if (n.a) o.a = { x: n.a.x + 10, y: n.a.y + 10 }; if (n.b) o.b = { x: n.b.x + 10, y: n.b.y + 10 }; return o; }) })) };
  };
  for (const format of ['svg', 'dxf']) {
    test(`text outlines round trip via ${format}`, () => {
      const st = createStore(); st.dispatch({ type: 'shapes/add', shape: textDef('Rg&8') });
      const state = st.getState(); const ex = exportDrawing(state, format);
      const back = importDrawing(ex.text, `t.${format}`, {});
      const orig = state.shapes[0]; const got = back.shapes[0];
      assert.equal(got.subpaths.length, orig.subpaths.length);
      assert.approx(absArea(got), absArea(orig), absArea(orig) * 1e-3);
      const b0 = bbox(orig); const b1 = bbox(got); assert.approx(b1.x1, b0.x1, 1e-3); assert.approx(b1.y0, b0.y0, 1e-3);
    });
  }
  test('selection limits what is exported (all formats)', () => {
    const st = projectOf('mm', CASES()); const state = st.getState();
    const pick = [state.shapes[0].id, state.shapes[3].id];
    for (const f of ['svg', 'dxf', 'json']) {
      const ex = exportDrawing(state, f, { ids: pick });
      if (f === 'json') assert.equal(parseProject(ex.text).state.shapes.length, 2);
      else assert.equal(importDrawing(ex.text, `a.${f}`, { grouping: f === 'svg' ? 'element' : 'layer' }).shapes.length, 2);
    }
  });
});

suite('export: project JSON and errors', () => {
  test('project JSON round trip is lossless', () => {
    const st = projectOf('mm', CASES()); const ex = exportDrawing(st.getState(), 'json');
    assert.ok(ex.ext === '.camproj.json');
    const { state } = parseProject(ex.text);
    assert.equal(state.shapes.length, st.getState().shapes.length);
    state.shapes.forEach((s, i) => assert.deepEqual(s.subpaths, st.getState().shapes[i].subpaths));
    assert.deepEqual(state.job, st.getState().job);
  });
  test('json export of a selection drops operations that could refer to missing shapes', () => {
    const st = projectOf('mm', CASES()); const ids = st.getState().shapes.map((s) => s.id);
    const r = st.tryDispatch({ type: 'tools/add', tool: { name: 'T', type: 'flat', diameter: 6, feed: 1000, plunge: 400, rpm: 12000, stepover: 0.4 } });
    void r;
    const ex = exportDrawing(st.getState(), 'json', { ids: [ids[0]] });
    assert.equal(parseProject(ex.text).state.operations.length, 0);
  });
  test('empty project and empty selection', () => {
    const st = createStore();
    for (const f of ['svg', 'dxf']) { try { exportDrawing(st.getState(), f); throw new Error('no error'); } catch (e) { assert.equal(e.name, 'ExportError'); assert.ok(/nothing to export/.test(e.message)); } }
    const st2 = projectOf('mm', CASES());
    try { exportDrawing(st2.getState(), 'svg', { ids: ['s9999'] }); throw new Error('no error'); } catch (e) { assert.equal(e.name, 'ExportError'); }
  });
  test('unknown format, missing state, non-finite coordinate', () => {
    const st = projectOf('mm', CASES());
    for (const bad of [() => exportDrawing(st.getState(), 'pdf'), () => exportDrawing(null, 'svg'), () => exportDrawing({ job: { units: 'mm' }, shapes: [{ id: 's1', name: 'x', subpaths: [{ closed: false, nodes: [{ x: 0, y: 0 }, { x: NaN, y: 1 }] }] }] }, 'dxf')]) {
      try { bad(); throw new Error('no error'); } catch (e) { assert.equal(e.name, 'ExportError', e.message); }
    }
  });
  test('large export: 20,000 nodes in one shape, both formats, quickly', () => {
    const nodes = []; for (let i = 0; i < 20000; i++) nodes.push({ x: i * 0.02, y: Math.sin(i / 40) * 10 });
    const st = projectOf('mm', [def('Wave', [{ closed: false, nodes }])]);
    for (const f of ['svg', 'dxf']) {
      const t0 = Date.now(); const ex = exportDrawing(st.getState(), f); const back = importDrawing(ex.text, `w.${f}`, {});
      assert.equal(back.shapes[0].subpaths[0].nodes.length, 20000, f); assert.ok(Date.now() - t0 < 8000, `${f} took ${Date.now() - t0} ms`);
    }
  });
});
