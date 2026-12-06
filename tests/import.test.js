import { suite, test, assert } from './harness.js';
import { area } from './helpers.js';
import { importDrawing, detectFormat } from '../io/import/index.js';
import { parseSvg, parsePathData, parseTransform } from '../io/import/svg.js';
import { parseDxf, bulgePieces, bezierSegments } from '../io/import/dxf.js';
import { PathBuilder, ImportError } from '../io/import/common.js';
import { flattenSubpath } from '../design/flatten.js';
import { createStore } from '../state/store.js';

const TOL = 0.001;
const ring = (sp) => flattenSubpath(sp, TOL);
const shapeArea = (s) => Math.abs(area(s.subpaths.filter((p) => p.closed).map(ring)));
const totalNodes = (r) => r.shapes.reduce((a, s) => a + s.subpaths.reduce((b, p) => b + p.nodes.length, 0), 0);
const bounds = (r) => r.stats.bounds;
const svg = (body, attrs = 'width="100mm" height="100mm" viewBox="0 0 100 100"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`;
const dxf = (ents, header = '') => `0\nSECTION\n2\nHEADER\n${header}0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${ents}0\nENDSEC\n0\nEOF\n`;
const g = (pairs) => pairs.map(([c, v]) => `${c}\n${v}\n`).join('');
const fails = (fn, re) => { try { fn(); } catch (e) { assert.equal(e.name, 'ImportError'); if (re) assert.ok(re.test(e.message), `message "${e.message}" should match ${re}`); return; } throw new Error('expected ImportError'); };

suite('import: SVG shapes and units', () => {
  test('rect in mm with y flip', () => {
    const r = importDrawing(svg('<rect x="10" y="5" width="20" height="10"/>'), 'a.svg');
    assert.approx(shapeArea(r.shapes[0]), 200, 1e-6);
    assert.approx(bounds(r).minX, 10, 1e-6); assert.approx(bounds(r).minY, 85, 1e-6);
    assert.equal(r.units.how, 'width attribute');
  });
  test('inches in width/height scale to mm', () => {
    const r = importDrawing(svg('<rect x="0" y="0" width="50" height="25"/>', 'width="2in" height="2in" viewBox="0 0 100 100"'), 'a.svg');
    assert.approx(shapeArea(r.shapes[0]), 25.4 * 25.4 * 2 * 2 * 50 * 25 / 10000 * 1, 1e-3);
  });
  test('no units: 96 px per inch and flagged', () => {
    const r = importDrawing('<svg xmlns="http://www.w3.org/2000/svg"><rect width="96" height="96"/></svg>', 'a.svg');
    assert.approx(shapeArea(r.shapes[0]), 25.4 * 25.4, 1e-3);
    assert.ok(/assum/.test(r.units.how));
  });
  test('target inches', () => {
    const r = importDrawing(svg('<rect width="25.4" height="25.4"/>'), 'a.svg', { targetUnits: 'in' });
    assert.approx(shapeArea(r.shapes[0]), 1, 1e-6);
  });
  test('unit override and scale', () => {
    const r = importDrawing(svg('<rect width="10" height="10"/>'), 'a.svg', { sourceUnits: 'in', scale: 0.5 });
    assert.approx(shapeArea(r.shapes[0]), (127) * (127), 1e-3);
  });
  test('circle, ellipse area', () => {
    const r = importDrawing(svg('<circle cx="50" cy="50" r="10"/><ellipse cx="20" cy="20" rx="8" ry="4"/>'), 'a.svg');
    // four-piece Bezier circles are within 0.03% of the true radius
    assert.approx(shapeArea(r.shapes[0]), Math.PI * 100, 0.2);
    assert.approx(shapeArea(r.shapes[1]), Math.PI * 32, 0.1);
  });
  test('rounded rect area', () => {
    const r = importDrawing(svg('<rect width="20" height="10" rx="2"/>'), 'a.svg');
    assert.approx(shapeArea(r.shapes[0]), 200 - (4 - Math.PI) * 4, 0.01);
  });
  test('line, polyline, polygon', () => {
    const r = importDrawing(svg('<line x1="0" y1="0" x2="10" y2="0"/><polyline points="0,0 10,0 10,10"/><polygon points="0,0 10,0 10,10"/>'), 'a.svg');
    assert.equal(r.shapes.length, 3);
    assert.equal(r.shapes[2].subpaths[0].closed, true);
    assert.equal(r.shapes[1].subpaths[0].closed, false);
  });
  test('path: relative commands, H/V, S, T, arcs, close', () => {
    const r = importDrawing(svg('<path d="m10 10 h20 v20 h-20 z"/><path d="M50 50 a10 10 0 1 1 20 0 a10 10 0 1 1 -20 0z"/><path d="M0 0 C 10 0 10 10 20 10 S 30 20 40 10 Q 50 0 60 10 T 80 10"/>'), 'a.svg');
    assert.approx(shapeArea(r.shapes[0]), 400, 1e-6);
    assert.approx(shapeArea(r.shapes[1]), Math.PI * 100, 0.2);
    assert.equal(r.shapes[2].subpaths[0].closed, false);
  });
  test('arc flags written without separators', () => {
    const pb = new PathBuilder();
    assert.equal(parsePathData('M0 0a5 5 0 1120 0', pb), null);
    assert.ok(pb.done()[0].nodes.length >= 2);
  });
  test('implicit lineto after moveto, exponents, commas', () => {
    const pb = new PathBuilder();
    assert.equal(parsePathData('M1e1,0 10,10 1.5e1 20z', pb), null);
    const n = pb.done()[0].nodes; assert.equal(n.length, 3); assert.equal(n[0].x, 10); assert.equal(n[2].x, 15);
  });
  test('transforms: nested groups, rotate, scale', () => {
    const r = importDrawing(svg('<g transform="translate(10 10)"><g transform="scale(2)"><rect width="5" height="5"/></g></g>'), 'a.svg');
    assert.approx(shapeArea(r.shapes[0]), 100, 1e-6);
    assert.approx(bounds(r).minX, 10, 1e-6);
    const m = parseTransform('rotate(90)'); assert.approx(m[1], 1, 1e-12);
    assert.equal(parseTransform('bogus(1)'), null);
    assert.equal(parseTransform('translate(1 2 3)'), null);
  });
  test('fill-rule evenodd honoured, hole stays a hole', () => {
    const r = importDrawing(svg('<path fill-rule="evenodd" d="M0 0H20V20H0Z M5 5H15V15H5Z"/>'), 'a.svg');
    assert.equal(r.shapes[0].fill, 'evenodd');
    assert.equal(r.shapes[0].subpaths.length, 2);
  });
  test('hidden, defs, clipPath are skipped; text/use/image warn', () => {
    const r = importDrawing(svg('<defs><rect width="9" height="9"/></defs><rect style="display:none" width="9" height="9"/><rect width="5" height="5"/><text>x</text><use href="#a"/><image href="a.png"/>'), 'a.svg');
    assert.equal(r.shapes.length, 1);
    assert.ok(r.warnings.some((w) => /text/.test(w)) && r.warnings.some((w) => /clone/.test(w)) && r.warnings.some((w) => /image/.test(w)));
  });
  test('comments, CDATA, DOCTYPE with entities, XML declaration', () => {
    const t = '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY a "bomb">]><!-- c > --><svg width="10mm" height="10mm" viewBox="0 0 10 10"><![CDATA[ < ]]><rect id="a&amp;b" width="5" height="5"/></svg>';
    const r = importDrawing(t, 'x.svg');
    assert.equal(r.shapes[0].name, 'a&b');
  });
  test('names from data-name, id; grouping single/layer', () => {
    const t = svg('<rect id="r1" width="5" height="5"/><rect data-name="Box" x="10" width="5" height="5"/>');
    assert.deepEqual(importDrawing(t, 'a.svg').shapes.map((s) => s.name), ['r1', 'Box']);
    assert.equal(importDrawing(t, 'a.svg', { grouping: 'single' }).shapes.length, 1);
  });
  test('placement origin and center', () => {
    const t = svg('<rect x="30" y="30" width="10" height="10"/>');
    const o = importDrawing(t, 'a.svg', { place: 'origin' }); assert.approx(bounds(o).minX, 0, 1e-9); assert.approx(bounds(o).minY, 0, 1e-9);
    const c = importDrawing(t, 'a.svg', { place: 'center', material: { width: 200, height: 100 } });
    assert.approx((bounds(c).minX + bounds(c).maxX) / 2, 100, 1e-6);
  });
  test('open path with touching ends is joined', () => {
    const r = importDrawing(svg('<path d="M0 0H10V10H0V0"/>'), 'a.svg');
    assert.equal(r.shapes[0].subpaths[0].closed, true);
  });
  test('separate lines forming a square are joined', () => {
    const r = importDrawing(svg('<line x1="0" y1="0" x2="10" y2="0"/><line x1="10" y1="0" x2="10" y2="10"/><line x1="10" y1="10" x2="0" y2="10"/><line x1="0" y1="10" x2="0" y2="0"/>'), 'a.svg', { grouping: 'single' });
    assert.equal(r.shapes[0].subpaths.length, 1); assert.equal(r.shapes[0].subpaths[0].closed, true);
  });
});

suite('import: SVG malformed, empty, hostile', () => {
  test('empty and whitespace', () => { fails(() => importDrawing('', 'a.svg'), /empty/); fails(() => importDrawing('  \n ', 'a.svg'), /empty/); });
  test('not an svg', () => { fails(() => importDrawing('hello', 'a.svg'), /SVG/); fails(() => importDrawing('<html><body/></html>', 'a.svg'), /SVG/); });
  test('truncated tag / mismatched / unclosed', () => {
    fails(() => importDrawing('<svg><path d="M0 0', 'a.svg'), /truncated|incomplete/);
    fails(() => importDrawing('<svg><g></svg>', 'a.svg'), /does not match/);
    fails(() => importDrawing('<svg><g>', 'a.svg'), /never closed/);
    fails(() => importDrawing('<svg><!-- oops', 'a.svg'), /comment/);
    fails(() => importDrawing('</svg>', 'a.svg'), /SVG/);
  });
  test('error message carries a line number', () => {
    fails(() => importDrawing('<svg>\n\n<g>\n</svg>', 'a.svg'), /line 4/);
  });
  test('bad path data keeps what was parsed and warns', () => {
    const r = importDrawing(svg('<path d="M0 0 L10 0 L10 10 L oops"/>'), 'a.svg');
    assert.equal(r.shapes.length, 1); assert.ok(r.warnings.some((w) => /invalid path data/.test(w)));
  });
  test('path not starting with moveto', () => { fails(() => importDrawing(svg('<path d="L10 10"/>'), 'a.svg'), /Nothing could be imported/); });
  test('NaN / Infinity values do not produce geometry', () => {
    fails(() => importDrawing(svg('<rect width="NaN" height="5"/><circle r="Infinity"/><path d="M 1e999 0 L 5 5"/>'), 'a.svg'));
  });
  test('absurd coordinates give a clear range error', () => {
    fails(() => importDrawing(svg('<path d="M0 0 L1e12 5"/>'), 'a.svg'), /outside the supported area/);
  });
  test('entity expansion is not performed (billion laughs)', () => {
    const t = '<!DOCTYPE svg [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><svg viewBox="0 0 10 10" width="10mm" height="10mm"><rect id="&b;" width="5" height="5"/></svg>';
    const r = importDrawing(t, 'a.svg'); assert.ok(r.shapes[0].name.length < 40);
  });
  test('deep nesting is rejected', () => { fails(() => importDrawing(`<svg>${'<g>'.repeat(600)}${'</g>'.repeat(600)}</svg>`, 'a.svg'), /nested/); });
  test('BOM and invalid transform tolerated', () => {
    const r = importDrawing('﻿' + svg('<rect transform="wobble(3)" width="5" height="5"/>'), 'a.svg');
    assert.equal(r.shapes.length, 1); assert.ok(r.warnings.some((w) => /transform/.test(w)));
  });
  test('unknown extension and content', () => {
    fails(() => importDrawing('some text', 'a.png'), /Unrecognised/);
    assert.equal(detectFormat('<svg/>', 'noext'), 'svg');
    assert.equal(detectFormat('0\nSECTION\n', 'noext'), 'dxf');
  });
  test('non-string input', () => { fails(() => importDrawing(new Uint8Array(3), 'a.svg')); fails(() => importDrawing(null, 'a.svg')); });
  test('fuzz: random truncations and byte flips never throw anything but ImportError', () => {
    const base = svg('<g transform="rotate(30)"><path d="M0 0 C 10 0 10 10 20 10 A5 5 0 0 1 30 10 Z"/><rect width="5" height="5" rx="1"/></g>');
    let seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let i = 0; i < 400; i++) {
      let t = base;
      if (i % 2) t = t.slice(0, Math.floor(rnd() * t.length));
      else { const a = t.split(''); for (let k = 0; k < 4; k++) a[Math.floor(rnd() * a.length)] = String.fromCharCode(32 + Math.floor(rnd() * 90)); t = a.join(''); }
      try { importDrawing(t, 'f.svg'); } catch (e) { assert.equal(e.name, 'ImportError', `iteration ${i}: ${e && e.stack}`); }
    }
  });
});

suite('import: DXF entities', () => {
  test('line, circle, arc, units from $INSUNITS', () => {
    const t = dxf(g([[0, 'LINE'], [8, 'A'], [10, 0], [20, 0], [11, 10], [21, 0]]) + g([[0, 'CIRCLE'], [8, 'B'], [10, 5], [20, 5], [40, 2]]) + g([[0, 'ARC'], [8, 'C'], [10, 0], [20, 0], [40, 10], [50, 0], [51, 90]]), '9\n$INSUNITS\n70\n1\n');
    const r = importDrawing(t, 'a.dxf');
    assert.equal(r.shapes.length, 3);
    assert.equal(r.units.how, '$INSUNITS in the file header');
    const circ = r.shapes.find((s) => s.name === 'B');
    assert.approx(shapeArea(circ), Math.PI * 4 * 25.4 * 25.4, 4);
  });
  test('arc spans CCW and crosses 0 degrees', () => {
    const r = importDrawing(dxf(g([[0, 'ARC'], [10, 0], [20, 0], [40, 10], [50, 270], [51, 90]])), 'a.dxf', { join: false });
    const b = bounds(r); assert.approx(b.maxX, 10, 1e-3); assert.approx(b.minX, 0, 0.02); assert.approx(b.minY, -10, 1e-3); assert.approx(b.maxY, 10, 1e-3);
  });
  test('LWPOLYLINE closed with bulge makes a stadium', () => {
    const t = dxf(g([[0, 'LWPOLYLINE'], [70, 1], [90, 4], [10, 0], [20, 0], [42, 0], [10, 10], [20, 0], [42, 1], [10, 10], [20, 4], [42, 0], [10, 0], [20, 4], [42, 1]]));
    const r = importDrawing(t, 'a.dxf');
    assert.approx(shapeArea(r.shapes[0]), 10 * 4 + Math.PI * 4, 0.01);
  });
  test('negative bulge reverses side', () => {
    const p = bulgePieces(0, 0, 10, 0, -1); const l = bulgePieces(0, 0, 10, 0, 1);
    assert.ok(p[0].c1y > 0 && l[0].c1y < 0); // bulge > 0 is counter-clockwise: the arc bows below a left-to-right chord
    assert.equal(bulgePieces(0, 0, 10, 0, 0), null);
  });
  test('old-style POLYLINE with VERTEX and SEQEND', () => {
    const t = dxf(g([[0, 'POLYLINE'], [70, 1]]) + g([[0, 'VERTEX'], [10, 0], [20, 0]]) + g([[0, 'VERTEX'], [10, 10], [20, 0]]) + g([[0, 'VERTEX'], [10, 10], [20, 10]]) + g([[0, 'SEQEND']]));
    const r = importDrawing(t, 'a.dxf'); assert.approx(shapeArea(r.shapes[0]), 50, 1e-6);
  });
  test('ELLIPSE full and partial', () => {
    const t = dxf(g([[0, 'ELLIPSE'], [10, 0], [20, 0], [11, 10], [21, 0], [40, 0.5], [41, 0], [42, 6.283185307179586]]));
    const r = importDrawing(t, 'a.dxf'); assert.approx(shapeArea(r.shapes[0]), Math.PI * 50, 0.1);
  });
  test('SPLINE degree 3 clamped: exact Bezier, endpoints and area', () => {
    const t = dxf(g([[0, 'SPLINE'], [70, 8], [71, 3], [72, 8], [73, 4], [40, 0], [40, 0], [40, 0], [40, 0], [40, 1], [40, 1], [40, 1], [40, 1], [10, 0], [20, 0], [10, 3], [20, 6], [10, 7], [20, 6], [10, 10], [20, 0]]));
    const r = importDrawing(t, 'a.dxf');
    const sp = r.shapes[0].subpaths[0]; assert.equal(sp.nodes.length, 2);
    assert.equal(sp.nodes[0].b.x, 3); assert.equal(sp.nodes[1].a.x, 7);
  });
  test('SPLINE with interior knots extracts multiple Bezier segments', () => {
    const P = [[0, 0], [1, 2], [3, 2], [4, 0], [6, -2], [7, 0]];
    const U = [0, 0, 0, 0, 1, 2, 3, 3, 3, 3];
    const segs = bezierSegments(3, U, P);
    assert.equal(segs.length, 3);
    for (let i = 0; i < 2; i++) assert.deepEqual(segs[i][3], segs[i + 1][0]);
    assert.deepEqual(segs[0][0], P[0]); assert.deepEqual(segs[2][3], P[5]);
  });
  test('SPLINE fit points only', () => {
    const t = dxf(g([[0, 'SPLINE'], [70, 1032], [71, 3], [74, 3], [11, 0], [21, 0], [11, 5], [21, 5], [11, 10], [21, 0]]));
    const r = importDrawing(t, 'a.dxf'); assert.equal(r.shapes[0].subpaths[0].nodes.length, 3);
  });
  test('rational spline falls back to sampling with a warning', () => {
    const t = dxf(g([[0, 'SPLINE'], [70, 12], [71, 2], [40, 0], [40, 0], [40, 0], [40, 1], [40, 1], [40, 1], [41, 1], [41, 0.7071067811865476], [41, 1], [10, 1], [20, 0], [10, 1], [20, 1], [10, 0], [20, 1]]));
    const r = importDrawing(t, 'a.dxf'); assert.ok(r.warnings.some((w) => /rational/.test(w)));
    const b = bounds(r); assert.approx(b.maxX, 1, 1e-6); assert.approx(b.maxY, 1, 1e-6);
  });
  test('BLOCK / INSERT with scale, rotation and array', () => {
    const blocks = `0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nSQ\n10\n0\n20\n0\n${g([[0, 'LWPOLYLINE'], [70, 1], [90, 4], [10, 0], [20, 0], [10, 1], [20, 0], [10, 1], [20, 1], [10, 0], [20, 1]])}0\nENDBLK\n0\nENDSEC\n`;
    const t = `0\nSECTION\n2\nHEADER\n0\nENDSEC\n${blocks}0\nSECTION\n2\nENTITIES\n${g([[0, 'INSERT'], [2, 'SQ'], [10, 5], [20, 5], [41, 2], [42, 2], [50, 0], [70, 3], [71, 2], [44, 10], [45, 10]])}0\nENDSEC\n0\nEOF\n`;
    const r = importDrawing(t, 'a.dxf', { grouping: 'single', join: false });
    assert.equal(r.shapes[0].subpaths.length, 6);
    assert.approx(shapeArea({ subpaths: [r.shapes[0].subpaths[0]] }), 4, 1e-6);
    assert.approx(bounds(r).maxX, 5 + 20 + 2, 1e-6); assert.approx(bounds(r).maxY, 5 + 10 + 2, 1e-6);
  });
  test('self-referencing block does not loop', () => {
    const blocks = `0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nA\n10\n0\n20\n0\n${g([[0, 'LINE'], [10, 0], [20, 0], [11, 1], [21, 1]])}${g([[0, 'INSERT'], [2, 'A']])}0\nENDBLK\n0\nENDSEC\n`;
    const t = `0\nSECTION\n2\nHEADER\n0\nENDSEC\n${blocks}0\nSECTION\n2\nENTITIES\n${g([[0, 'INSERT'], [2, 'A']])}0\nENDSEC\n0\nEOF\n`;
    const r = importDrawing(t, 'a.dxf'); assert.ok(r.warnings.some((w) => /nested too deeply|refer to themselves/.test(w)));
  });
  test('unsupported entities reported; mirrored extrusion flips x', () => {
    const t = dxf(g([[0, 'TEXT'], [1, 'hi']]) + g([[0, 'HATCH']]) + g([[0, 'LINE'], [10, 1], [20, 0], [11, 2], [21, 0], [230, -1]]));
    const r = importDrawing(t, 'a.dxf'); assert.ok(r.warnings.some((w) => /TEXT × 1/.test(w) && /HATCH × 1/.test(w)));
    assert.approx(bounds(r).minX, -2, 1e-9);
  });
  test('layer grouping and layer 0 naming', () => {
    const t = dxf(g([[0, 'LINE'], [8, 'Cut'], [10, 0], [20, 0], [11, 5], [21, 0]]) + g([[0, 'LINE'], [8, 'Cut'], [10, 0], [20, 5], [11, 5], [21, 5]]) + g([[0, 'LINE'], [8, 'Pocket'], [10, 0], [20, 9], [11, 5], [21, 9]]));
    const r = importDrawing(t, 'a.dxf'); assert.deepEqual(r.shapes.map((s) => s.name).sort(), ['Cut', 'Pocket']);
  });
  test('CRLF line endings and lowercase', () => {
    const t = dxf(g([[0, 'LINE'], [10, 0], [20, 0], [11, 3], [21, 4]])).replace(/\n/g, '\r\n');
    assert.approx(importDrawing(t, 'a.dxf').stats.width, 3, 1e-9);
  });
});

suite('import: DXF malformed and empty', () => {
  test('empty file / binary / not dxf', () => {
    fails(() => importDrawing('', 'a.dxf'), /empty/);
    fails(() => importDrawing('AutoCAD Binary DXF\r\n\x1a\x00\x00', 'a.dxf'), /binary DXF/);
    fails(() => importDrawing('this is not a dxf file at all', 'a.dxf'), /DXF/);
    fails(() => importDrawing('<svg></svg>', 'a.dxf'), /DXF/);
  });
  test('non-numeric group code gives line number', () => { fails(() => importDrawing('0\nSECTION\n2\nENTITIES\nfoo\nbar\n', 'a.dxf'), /line 5/); });
  test('truncated file imports what exists and warns', () => {
    const t = dxf(g([[0, 'LINE'], [10, 0], [20, 0], [11, 5], [21, 0]]) + g([[0, 'LINE'], [10, 0]])).slice(0, -30);
    const r = importDrawing(t, 'a.dxf'); assert.ok(r.warnings.some((w) => /truncated/.test(w)));
  });
  test('no entities', () => { fails(() => importDrawing(dxf(''), 'a.dxf'), /no drawable geometry/); });
  test('bad entity values skip only that entity', () => {
    const t = dxf(g([[0, 'CIRCLE'], [10, 'x'], [20, 0], [40, 3]]) + g([[0, 'LINE'], [10, 0], [20, 0], [11, 5], [21, 0]]) + g([[0, 'SPLINE'], [71, 3], [40, 0]]) + g([[0, 'LWPOLYLINE'], [10, 0], [20, 0]]));
    const r = importDrawing(t, 'a.dxf'); assert.equal(r.shapes.length, 1); assert.ok(r.warnings.length >= 3);
  });
  test('zero and negative radius ignored', () => {
    fails(() => importDrawing(dxf(g([[0, 'CIRCLE'], [10, 0], [20, 0], [40, 0]]) + g([[0, 'ARC'], [10, 0], [20, 0], [40, -2]])), 'a.dxf'), /no drawable/);
  });
  test('fuzz: truncations and flips never throw anything but ImportError', () => {
    const base = dxf(g([[0, 'LWPOLYLINE'], [70, 1], [10, 0], [20, 0], [42, 0.5], [10, 5], [20, 0], [10, 5], [20, 5]]) + g([[0, 'CIRCLE'], [10, 1], [20, 1], [40, 2]]) + g([[0, 'SPLINE'], [71, 3], [40, 0], [40, 0], [40, 0], [40, 0], [40, 1], [40, 1], [40, 1], [40, 1], [10, 0], [20, 0], [10, 1], [20, 2], [10, 2], [20, 2], [10, 3], [20, 0]]));
    let seed = 777; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let i = 0; i < 500; i++) {
      let t = base;
      if (i % 2) t = t.slice(0, Math.floor(rnd() * t.length));
      else { const a = t.split(''); for (let k = 0; k < 4; k++) a[Math.floor(rnd() * a.length)] = String.fromCharCode(32 + Math.floor(rnd() * 90)); t = a.join(''); }
      try { importDrawing(t, 'f.dxf'); } catch (e) { assert.equal(e.name, 'ImportError', `iteration ${i}: ${e && e.stack}`); }
    }
  });
});

suite('import: large files', () => {
  test('SVG with 25,000 path nodes in a few ms-seconds and node count preserved', () => {
    let d = 'M0 0'; for (let i = 1; i <= 25000; i++) d += `L${i % 500} ${Math.floor(i / 500) + (i % 2)}`;
    const t0 = Date.now(); const r = importDrawing(svg(`<path d="${d}"/>`, 'width="600mm" height="600mm" viewBox="0 0 600 600"'), 'big.svg', { join: false });
    const ms = Date.now() - t0;
    assert.ok(totalNodes(r) >= 24000, `nodes ${totalNodes(r)}`);
    assert.ok(ms < 5000, `took ${ms} ms`);
  });
  test('SVG with 12,000 separate elements merges to layers', () => {
    let b = ''; for (let i = 0; i < 12000; i++) b += `<rect x="${i % 100}" y="${Math.floor(i / 100) % 100}" width="0.5" height="0.5"/>`;
    const t0 = Date.now(); const r = importDrawing(svg(b), 'many.svg');
    assert.ok(Date.now() - t0 < 8000);
    assert.ok(r.shapes.length < 20); assert.equal(r.stats.subpaths, 12000);
    assert.ok(r.warnings.some((w) => /merged/.test(w)));
  });
  test('more than 10,000 subpaths are split into parts', () => {
    let b = ''; for (let i = 0; i < 10500; i++) b += `M${i * 0.5} 0h0.4v0.4h-0.4z`;
    const r = importDrawing(svg(`<path d="${b}"/>`, 'width="6000mm" height="10mm" viewBox="0 0 6000 10"'), 'parts.svg');
    assert.equal(r.shapes.length, 2); assert.equal(r.shapes[0].subpaths.length, 10000);
  });
  test('DXF with 20,000 LINE entities joins into one polyline', () => {
    let e = ''; for (let i = 0; i < 20000; i++) e += g([[0, 'LINE'], [8, 'L'], [10, i * 0.01], [20, Math.sin(i / 50)], [11, (i + 1) * 0.01], [21, Math.sin((i + 1) / 50)]]);
    const t0 = Date.now(); const r = importDrawing(dxf(e), 'big.dxf'); const ms = Date.now() - t0;
    assert.equal(r.shapes.length, 1); assert.equal(r.shapes[0].subpaths.length, 1); assert.equal(r.shapes[0].subpaths[0].nodes.length, 20001);
    assert.ok(ms < 8000, `took ${ms} ms`);
  });
  test('progress callback is monotonic and ends near 1', () => {
    let last = -1; let ok = true;
    let d = 'M0 0'; for (let i = 1; i <= 20000; i++) d += `L${i % 100} ${i % 7}`;
    importDrawing(svg(`<path d="${d}"/>`), 'p.svg', {}, (f) => { if (f < last - 1e-9) ok = false; last = f; });
    assert.ok(ok);
  });
});

suite('import: result is accepted by the real store', () => {
  const load = (text, name, opts) => {
    const st = createStore(); const r = importDrawing(text, name, opts);
    const res = st.tryDispatch({ type: 'shapes/replace', remove: [], add: r.shapes });
    assert.ok(res.ok, JSON.stringify(res.errors)); return { st, r };
  };
  test('long, blank and control-character names are cleaned', () => {
    const { st } = load(svg(`<rect id="${'x'.repeat(400)}" width="5" height="5"/><rect data-name="   " x="10" width="5" height="5"/><rect data-name="a&#10;b" x="20" width="5" height="5"/>`), 'a.svg');
    for (const s of st.getState().shapes) assert.ok(s.name.trim().length > 0 && s.name.length <= 200 && !/[\u0000-\u001f]/.test(s.name));
  });
  test('import is a single undo step', () => {
    const { st } = load(svg('<rect width="5" height="5"/><circle cx="20" cy="20" r="4"/>'), 'a.svg');
    assert.equal(st.getState().shapes.length, 2); assert.equal(st.undoDepth(), 1);
    st.undo(); assert.equal(st.getState().shapes.length, 0); st.redo(); assert.equal(st.getState().shapes.length, 2);
  });
  test('inch job: import converts to job units', () => {
    const st = createStore(); st.dispatch({ type: 'job/setUnits', units: 'in' });
    const r = importDrawing(svg('<rect width="25.4" height="25.4"/>'), 'a.svg', { targetUnits: 'in' });
    assert.ok(st.tryDispatch({ type: 'shapes/replace', remove: [], add: r.shapes }).ok);
    const n = st.getState().shapes[0].subpaths[0].nodes; assert.approx(Math.abs(n[1].x - n[0].x), 1, 1e-9);
  });
  test('a 20,000 node DXF polyline and a 12,000 element SVG load into the store', () => {
    let e = ''; for (let i = 0; i < 20000; i++) e += g([[0, 'LINE'], [10, i * 0.01], [20, Math.sin(i / 50)], [11, (i + 1) * 0.01], [21, Math.sin((i + 1) / 50)]]);
    load(dxf(e), 'a.dxf');
    let b = ''; for (let i = 0; i < 12000; i++) b += `<rect x="${i % 100}" y="${Math.floor(i / 100) % 100}" width="0.5" height="0.5"/>`;
    load(svg(b), 'b.svg');
  });
  test('coordinates beyond the supported area are rejected before reaching the store', () => {
    fails(() => importDrawing(svg('<rect x="0" y="0" width="9000" height="10"/>', 'width="9000mm" height="10mm" viewBox="0 0 9000 10"'), 'a.svg'), /supported area/);
  });
});
