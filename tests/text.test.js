import { suite, test, assert } from './harness.js';
import { area, bounds as ringBounds } from './helpers.js';
import { parseFont, FontError } from '../fonts/ttf.js';
import { layoutText, LINE_HEIGHT } from '../design/text.js';
import { FONTS, loadFont, setFontLoader } from '../fonts/index.js';
import { flattenSubpath } from '../design/flatten.js';
import { createStore } from '../state/store.js';
import { translate, scale, mul } from '../design/matrix.js';
import { ValidationError } from '../state/job.js';
import { validateState } from '../state/schema.js';

const isNode = typeof process !== 'undefined' && Boolean(process.versions && process.versions.node);
const fs = isNode ? await import('node:fs') : null; // the browser runner has no file system
const root = new URL('../fonts/files/', import.meta.url);
const bytes = (file) => { const b = fs.readFileSync(new URL(file, root)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };

suite('fonts: TrueType reader', () => {
  if (!isNode) return; // the browser runner exercises fonts through the UI check
  const sans = parseFont(bytes('DejaVuSans.ttf'));
  test('header metrics', () => {
    assert.equal(sans.unitsPerEm, 2048);
    assert.equal(sans.numGlyphs, 6253);
    assert.ok(sans.ascender > 0 && sans.descender < 0);
  });
  // Oracle values computed independently with fontTools (AreaPen / BoundsPen) from the same file.
  const ORACLE = {
    O: { adv: 1612, area: 785709.6, b: [115, -29, 1497, 1520] },
    H: { adv: 1540, area: 727952.0, b: [201, 0, 1339, 1493] },
    i: { adv: 569, area: 248952.0, b: [193, 0, 377, 1556] },
    'é': { adv: 1260, area: 635586.8, b: [113, -29, 1151, 1638] }, // composite glyph
    a: { adv: 1255, area: 569550.8, b: [123, -29, 1069, 1147] },
    '%': { adv: 1946, area: 821731.6, b: [113, -29, 1833, 1520] },
    g: { adv: 1300, area: 732244.2, b: [113, -426, 1114, 1147] },
    8: { adv: 1303, area: 770151.7, b: [139, -29, 1163, 1520] },
  };
  for (const [ch, o] of Object.entries(ORACLE)) {
    test(`glyph "${ch}" matches fontTools: advance, bounds and area`, () => {
      const g = sans.glyphIndex(ch.codePointAt(0));
      assert.ok(g > 0);
      assert.equal(sans.advance(g), o.adv);
      const r = layoutText(sans, ch, sans.unitsPerEm, 0); // size = unitsPerEm -> font units
      const rings = r.subpaths.map((sp) => flattenSubpath(sp, 0.05));
      const b = ringBounds(rings);
      assert.approx(b.minX, o.b[0], 0.6); assert.approx(b.minY, o.b[1], 0.6);
      assert.approx(b.maxX, o.b[2], 0.6); assert.approx(b.maxY, o.b[3], 0.6);
      const sum = rings.reduce((s, ring) => s + area([ring]), 0);
      assert.approx(Math.abs(sum), o.area, o.area * 0.003, 'net area with holes subtracted');
    });
  }
  test('space has no outline but advances; unknown characters map to the .notdef glyph', () => {
    const sp = sans.glyphIndex(32);
    assert.deepEqual(sans.contours(sp), []);
    assert.equal(sans.advance(sp), 651);
    assert.equal(sans.glyphIndex(0x10ffff), 0);
    assert.ok(sans.contours(0).length > 0);
  });
  test('layout: width is the sum of advances (with kerning), spacing adds per character, size scales', () => {
    const w = (t, size = 2048, sp = 0) => layoutText(sans, t, size, sp).width;
    const adv = (c) => sans.advance(sans.glyphIndex(c.codePointAt(0)));
    assert.approx(w('HH') - (sans.kerning(sans.glyphIndex(72), sans.glyphIndex(72))), adv('H') * 2, 1e-9);
    assert.approx(w('HH', 1024), w('HH') / 2, 1e-9);
    assert.approx(w('HH', 2048, 10), w('HH') + 10, 1e-9);
    assert.equal(w(''), 0);
  });
  test('multiline text stacks lines by the line height and measures the widest line', () => {
    const one = layoutText(sans, 'AB', 100, 0);
    const two = layoutText(sans, 'AB\nABCD', 100, 0);
    assert.equal(two.lines, 2);
    assert.approx(two.height, 2 * LINE_HEIGHT * 100, 1e-9);
    assert.ok(two.width > one.width);
    const ys = two.subpaths.map((sp) => sp.nodes[0].y);
    assert.ok(Math.min(...ys) < -LINE_HEIGHT * 100 + 100, 'second line sits below the first');
  });
  test('all four bundled fonts load and lay out text', async () => {
    setFontLoader(async (file) => bytes(file));
    for (const f of FONTS) {
      const font = await loadFont(f.id);
      const r = layoutText(font, 'Wg8', 20, 0);
      assert.ok(r.subpaths.length >= 5 && r.width > 20, f.id);
    }
    assert.equal(await loadFont('DejaVu Sans'), await loadFont('DejaVu Sans'), 'cached');
    let threw = false;
    try { await loadFont('Comic Nope'); } catch { threw = true; }
    assert.ok(threw);
  });
  test('bad font files are rejected with a clear error, never a crash', () => {
    assert.throws(() => parseFont(new ArrayBuffer(4)), FontError);
    assert.throws(() => parseFont(new Uint8Array(64).buffer), FontError);
    const trunc = bytes('DejaVuSans.ttf').slice(0, 3000);
    assert.throws(() => parseFont(trunc), FontError);
    const otf = new Uint8Array(32); otf.set([0x4f, 0x54, 0x54, 0x4f]);
    assert.throws(() => parseFont(otf.buffer), /CFF/);
  });
});

suite('text shapes in the store', () => {
  if (!isNode) return;
  const font = parseFont(bytes('DejaVuSans.ttf'));
  const textDef = (content, size = 20, m = translate(10, 10), spacing = 0) => {
    const lay = layoutText(font, content, size, spacing);
    const sp = lay.subpaths.map((s) => ({ closed: s.closed, nodes: s.nodes.map((n) => ({ ...n, ...(n.a ? { a: { ...n.a } } : {}), ...(n.b ? { b: { ...n.b } } : {}) })) }));
    return { name: `Text "${content}"`, kind: 'text', text: { content, font: 'DejaVu Sans', size, spacing, matrix: m }, subpaths: sp.map((s) => ({ closed: s.closed, nodes: s.nodes.map((n) => { const o = { x: n.x + m[4], y: n.y + m[5] }; if (n.a) o.a = { x: n.a.x + m[4], y: n.a.y + m[5] }; if (n.b) o.b = { x: n.b.x + m[4], y: n.b.y + m[5] }; return o; }) })) };
  };
  test('a text shape is a nonzero-filled path whose rings have holes in letters like O', () => {
    const st = createStore();
    st.dispatch({ type: 'shapes/add', shape: textDef('O', 100) });
    const s = st.getState().shapes[0];
    assert.equal(s.kind, 'text');
    assert.equal(s.fill, 'nonzero');
    assert.equal(s.rings.length, 2, 'outer ring + counter');
    const areas = s.rings.map((r) => area([r]));
    assert.ok(areas.some((a) => a > 0) && areas.some((a) => a < 0), 'outer CCW, hole CW');
    assert.ok(validateState(st.getState()).ok);
  });
  test('moving and scaling a text shape keeps its text settings in sync with its geometry', () => {
    const st = createStore();
    st.dispatch({ type: 'shapes/add', shape: textDef('Hi', 20) });
    st.dispatch({ type: 'shapes/transform', ids: ['s1'], matrix: translate(5, 7) });
    assert.deepEqual(st.getState().shapes[0].text.matrix.slice(4), [15, 17]);
    st.dispatch({ type: 'shapes/transform', ids: ['s1'], matrix: scale(2, 2, 0, 0) });
    const m = st.getState().shapes[0].text.matrix;
    assert.deepEqual(m, [2, 0, 0, 2, 30, 34]);
    // regenerating from the settings reproduces the stored outline
    const regen = layoutText(font, 'Hi', 20, 0).subpaths;
    const stored = st.getState().shapes[0].subpaths;
    assert.equal(regen.length, stored.length);
    const p = regen[0].nodes[0];
    const q = stored[0].nodes[0];
    assert.approx(q.x, m[0] * p.x + m[2] * p.y + m[4], 1e-9);
    assert.approx(q.y, m[1] * p.x + m[3] * p.y + m[5], 1e-9);
  });
  test('setText replaces content and outline in one undoable step; converting to curves (setPath) drops the text settings', () => {
    const st = createStore();
    st.dispatch({ type: 'shapes/add', shape: textDef('Hi', 20) });
    const before = st.getState();
    const next = textDef('Hello', 20);
    st.dispatch({ type: 'shapes/setText', id: 's1', text: next.text, subpaths: next.subpaths });
    assert.equal(st.getState().shapes[0].text.content, 'Hello');
    assert.ok(st.getState().shapes[0].subpaths.length > before.shapes[0].subpaths.length);
    st.undo();
    assert.equal(st.getState(), before);
    st.redo();
    st.dispatch({ type: 'shapes/setPath', id: 's1', subpaths: st.getState().shapes[0].subpaths });
    assert.equal(st.getState().shapes[0].kind, 'path');
    assert.equal(st.getState().shapes[0].text, undefined);
    assert.throws(() => st.dispatch({ type: 'shapes/setText', id: 's1', text: next.text, subpaths: next.subpaths }), ValidationError);
  });
  test('text settings are validated', () => {
    const st = createStore();
    const bad = (mut) => { const d = textDef('Hi'); mut(d.text); return st.tryDispatch({ type: 'shapes/add', shape: d }).ok; };
    assert.equal(bad((t) => { t.content = ''; }), false);
    assert.equal(bad((t) => { t.size = 0; }), false);
    assert.equal(bad((t) => { t.size = NaN; }), false);
    assert.equal(bad((t) => { t.matrix = [1, 2, 3]; }), false);
    assert.equal(bad((t) => { t.font = '<script>'; }), false);
    assert.equal(bad((t) => { t.spacing = Infinity; }), false);
    assert.equal(bad(() => {}), true);
  });
  test('switching units converts the text size and placement', () => {
    const st = createStore();
    st.dispatch({ type: 'shapes/add', shape: textDef('Hi', 25.4, translate(25.4, 50.8)) });
    st.dispatch({ type: 'job/setUnits', units: 'in' });
    const t = st.getState().shapes[0].text;
    assert.approx(t.size, 1, 1e-6);
    assert.approx(t.matrix[4], 1, 1e-6);
    assert.approx(t.matrix[5], 2, 1e-6);
    assert.ok(validateState(st.getState()).ok);
  });
});
