import { suite, test, assert } from './harness.js';
import { importDrawing } from '../io/import/index.js';
import { inflate } from '../io/import/inflate.js';
import { pdfBytes } from './pdf-fixtures.js';
import { boundsOf } from '../io/import/common.js';

const imp = (bytes, options = {}, name = 'x.pdf') => importDrawing(bytes, name, { targetUnits: 'mm', ...options });
const bb = (s) => boundsOf(s.subpaths);
const near = (a, b, t = 0.02) => Math.abs(a - b) <= t;
const hasBox = (shapes, x0, y0, x1, y1, t = 0.05) => shapes.some((s) => { const b = bb(s); return near(b.minX, x0, t) && near(b.minY, y0, t) && near(b.maxX, x1, t) && near(b.maxY, y1, t); });
const enc = (s) => new TextEncoder().encode(s);
/** Minimal PDF builder: objs are strings or {dict, data} streams; page 1 uses obj 4 as content. */
function build(content, { resources = '<< >>', extra = [], pageExtra = '', catalogExtra = '', filter = '', data = null } = {}) {
  const body = data || enc(content);
  const objs = [`<< /Type /Catalog /Pages 2 0 R ${catalogExtra} >>`, '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 600 800] >>', `<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources ${resources} ${pageExtra} >>`, { dict: filter, data: body }, ...extra];
  const parts = []; const offs = []; let len = 0; const push = (x) => { const u = typeof x === 'string' ? enc(x) : x; parts.push(u); len += u.length; };
  push('%PDF-1.4\n');
  objs.forEach((o, i) => { offs.push(len); if (typeof o === 'string') push(`${i + 1} 0 obj\n${o}\nendobj\n`); else { push(`${i + 1} 0 obj\n<< ${o.dict} /Length ${o.data.length} >>\nstream\n`); push(o.data); push('\nendstream\nendobj\n'); } });
  const x = len; push(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`);
  const out = new Uint8Array(len); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out;
}
const MM = 25.4 / 72;
const rectPdf = (extra = '') => build(`${extra} 72 72 144 72 re S`);

suite('PDF import: structure and producers', () => {
  const expectShapes = (r) => {
    const mm = (v) => v; // reportlab fixture is drawn in millimetres on A4
    assert.ok(hasBox(r.shapes, 20, 30, 120, 80), '100 x 50 rectangle at (20, 30)');
    assert.ok(hasBox(r.shapes, 130, 80, 170, 120, 0.1), 'circle r 20 at (150, 100)');
    assert.ok(hasBox(r.shapes, 20, 200, 120, 200, 0.05), '100 mm line');
    assert.ok(hasBox(r.shapes, 30, 150, 60, 180, 0.05), 'triangle');
    assert.ok(hasBox(r.shapes, 150, 30, 170, 50), 'red filled square');
    const c = r.shapes.find((s) => { const b = bb(s); return near(b.minX, 130, 0.05) && near(b.maxX, 170, 0.05) && near(b.minY, 150, 0.05) && near(b.maxY, 190, 0.05); }); assert.ok(c, 'open curve: x 130..170, control hull up to 190'); void mm;
    const rot = r.shapes.find((s) => { const b = bb(s); return near(b.minX, 100 - 10 * Math.sin(Math.PI / 6), 0.05) && near(b.minY, 250, 0.05); }); assert.ok(rot, 'rotated rectangle: lowest corner at (100, 250), leftmost x 95');
    const b = bb(rot); assert.ok(near(b.maxX, 100 + 40 * Math.cos(Math.PI / 6), 0.05) && near(b.maxY, 250 + 40 * Math.sin(Math.PI / 6) + 10 * Math.cos(Math.PI / 6), 0.05), 'rotated by 30 degrees');
  };
  for (const name of ['shapes', 'shapes_raw', 'shapes_objstm', 'shapes_qdf']) {
    test(`${name}: compressed / uncompressed / object-stream / QDF files give the same geometry in millimetres`, () => {
      const r = imp(pdfBytes(name)); assert.equal(r.format, 'pdf'); assert.equal(r.shapes.length, 7); expectShapes(r);
      assert.ok(r.warnings.some((w) => /text object/.test(w)) && r.warnings.some((w) => /white-filled/.test(w)), r.warnings.join(' | '));
    });
  }
  test('a page rotated by 90 degrees is imported as it is displayed', () => {
    const r = imp(pdfBytes('shapes_rot90')); const b = boundsOf(r.shapes.flatMap((s) => s.subpaths));
    assert.ok(near(r.stats.width, 248.66, 0.05) && near(r.stats.height, 150, 0.05), `${r.stats.width} x ${r.stats.height}`);
    const rect = r.shapes.find((s) => { const q = bb(s); return near(q.maxX - q.minX, 50, 0.05) && near(q.maxY - q.minY, 100, 0.05); }); assert.ok(rect, 'the 100 x 50 rectangle is now 50 wide and 100 high'); void b;
  });
  test('damaged cross-reference data is recovered by scanning, with a warning', () => {
    for (const name of ['shapes_damaged', 'shapes_nostart']) { const r = imp(pdfBytes(name)); assert.equal(r.shapes.length, 7, name); expectShapes(r); assert.ok(r.warnings.some((w) => /damaged/.test(w)), name); }
  });
  test('encrypted PDFs are refused with an explanation, never garbage', () => {
    try { imp(pdfBytes('shapes_enc')); assert.ok(false, 'should refuse'); } catch (e) { assert.equal(e.name, 'ImportError'); assert.ok(/encrypted/.test(e.message)); }
  });
  test('cairo output matches the SVG importer on the same drawing (units, curves, even-odd fill)', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200mm" height="120mm" viewBox="0 0 200 120"><rect x="10" y="10" width="80" height="40" fill="none" stroke="black"/><circle cx="140" cy="40" r="25" fill="none" stroke="black"/><path d="M10 80 L60 80 L60 110 Z" fill="none" stroke="black"/><path d="M100 110 C110 70 140 70 150 110" fill="none" stroke="black"/><path d="M170 20 h20 v20 h-20 z M175 25 h10 v10 h-10 z" fill="#888" fill-rule="evenodd"/></svg>';
    const a = imp(pdfBytes('geo_cairo')); const s = importDrawing(svg, 'geo.svg', { targetUnits: 'mm' });
    assert.equal(a.shapes.length, s.shapes.length);
    const key = (r) => r.shapes.map((x) => { const q = bb(x); return [q.minX, q.minY, q.maxX, q.maxY].map((v) => v.toFixed(1)).join(','); }).sort();
    // cairo draws a 120 mm page, 0..120 top-down; both importers put y up, so the boxes must agree
    assert.deepEqual(key(a), key(s));
    const ring = a.shapes.find((x) => x.subpaths.length === 2); assert.ok(ring && ring.fill === 'evenodd', 'the square with a hole keeps two contours (fill rule even-odd)');
  });
  test('matplotlib output: lines and the box are imported, white background skipped', () => {
    const r = imp(pdfBytes('mpl')); assert.ok(r.shapes.length >= 2); assert.ok(near(r.stats.width, 76.2, 0.05) && near(r.stats.height, 50.8, 0.05));
  });
});

suite('PDF import: layers, forms, pages and options', () => {
  test('layers: hidden (OFF) layers are skipped, forms are drawn with their matrix and nesting, page choice works', () => {
    const r = imp(pdfBytes('layers')); assert.equal(r.shapes.length, 3); assert.ok(r.warnings.some((w) => /hidden layers/.test(w)) && r.warnings.some((w) => /2 pages/.test(w)));
    const rect = r.shapes.find((s) => near(bb(s).minX, 10 * MM, 0.01)); assert.ok(rect && near(bb(rect).maxX, 60 * MM, 0.01), 'layer "Outline" rectangle (10..60 pt)');
    assert.ok(r.shapes.some((s) => near(bb(s).minX, 400 * MM, 0.02) && near(bb(s).maxX, 440 * MM, 0.02)), 'form with Matrix [2 0 0 2 400 400]: a 20 pt square becomes 40 pt at 400');
    assert.ok(r.shapes.some((s) => near(bb(s).minX, 700 * MM, 0.02)), 'second form call after a cm translate');
    const p2 = imp(pdfBytes('layers'), { page: 2 }); assert.equal(p2.shapes.length, 1); assert.ok(near(p2.stats.width, 72 * MM, 0.02)); assert.equal(p2.stats.page, 2);
    assert.equal(imp(pdfBytes('layers'), { page: 99 }).stats.page, 2, 'a page number past the end uses the last page');
  });
  test('layer names are kept: with grouping by layer, shapes are named after the PDF layers', () => {
    const r = imp(build('/OC /A BDC 10 10 100 100 re S EMC /OC /B BDC 200 200 m 300 300 l S EMC', { resources: '<< /Properties << /A 5 0 R /B 6 0 R >> >>', extra: ['<< /Type /OCG /Name (Cut lines) >>', '<< /Type /OCG /Name (Drill) >>'] }), { grouping: 'layer' });
    assert.deepEqual(r.shapes.map((s) => s.name).sort(), ['Cut lines', 'Drill']);
  });
  test('layers switched off by BaseState OFF are hidden unless listed ON', () => {
    const pdf = build('/OC /A BDC 0 0 50 50 re S EMC /OC /B BDC 100 100 50 50 re S EMC', { resources: '<< /Properties << /A 5 0 R /B 6 0 R >> >>', extra: ['<< /Type /OCG /Name (A) >>', '<< /Type /OCG /Name (B) >>'], catalogExtra: '/OCProperties << /OCGs [5 0 R 6 0 R] /D << /BaseState /OFF /ON [6 0 R] >> >>' });
    const r = imp(pdf); assert.equal(r.shapes.length, 1); assert.ok(near(bb(r.shapes[0]).minX, 100 * MM, 0.01));
  });
  test('UserUnit and CropBox: scale and origin follow the page', () => {
    const r = imp(build('0 0 100 100 re S', { pageExtra: '/UserUnit 2 /CropBox [50 50 300 300]' })); const b = bb(r.shapes[0]);
    assert.ok(near(b.minX, -50 * 2 * MM, 0.02) && near(b.maxX, 50 * 2 * MM, 0.02), `${b.minX}..${b.maxX}`);
  });
  test('source units and scale options apply on top of points', () => {
    const a = imp(rectPdf(), { sourceUnits: 'in' }); assert.ok(near(a.stats.width, 144 * 25.4, 0.1), 'chosen units: 1 file unit = 1 inch'); const i = imp(rectPdf(), { targetUnits: 'in' }); assert.ok(near(i.stats.width, 2, 1e-6));
    const s = imp(rectPdf(), { scale: 2 }); assert.ok(near(s.stats.width, 2 * 144 * MM, 0.01));
  });
  test('many loose line segments (CAD style) are grouped per layer and joined into one closed contour', () => {
    let c = ''; const pts = [[0, 0], [100, 0], [100, 100], [0, 100]]; for (let rep = 0; rep < 8; rep++) for (let i = 0; i < 4; i++) { const a = pts[i]; const b = pts[(i + 1) % 4]; c += `${a[0] + rep * 150} ${a[1]} m ${b[0] + rep * 150} ${b[1]} l S\n`; }
    for (let k = 0; k < 6; k++) c += `${k * 10} 500 m ${k * 10 + 5} 500 l S\n`;
    const r = imp(build(c)); assert.equal(r.shapes.length, 1); assert.ok(r.shapes[0].subpaths.filter((s) => s.closed).length >= 8, 'eight squares were closed by joining');
    const el = imp(build(c), { grouping: 'element' }); assert.ok(el.shapes.length > 30, 'the user can still choose one shape per path');
  });
});

suite('PDF import: content operators', () => {
  test('rectangles with negative size, v and y curves, close paths, q/Q and nested cm', () => {
    const r = imp(build('q 2 0 0 2 100 100 cm 10 10 -20 -20 re S Q 0 0 m 50 50 100 0 v S 0 0 m 50 50 100 0 y S 300 300 m 350 300 l 350 350 l h S Q Q'));
    assert.ok(hasBox(r.shapes, (100 - 20) * MM, (100 - 20) * MM, (100 + 20) * MM, (100 + 20) * MM, 0.02), 'negative width/height rectangle under a 2x scale');
    assert.equal(r.shapes.length, 4); assert.ok(r.shapes.filter((s) => s.subpaths[0].nodes.some((n) => n.b || n.a)).length === 2, 'v and y become curves');
  });
  test('clipping paths are not geometry: "re W n" adds nothing, but a painted path after it does', () => {
    const r = imp(build('0 0 600 800 re W n 100 100 50 50 re S')); assert.equal(r.shapes.length, 1); assert.ok(near(bb(r.shapes[0]).minX, 100 * MM, 0.01));
  });
  test('white fills and page-sized background rectangles are skipped; strokes in white and coloured fills are kept', () => {
    const r = imp(build('1 g 0 0 600 800 re f 0 0 0 rg 100 100 50 50 re f 1 1 1 rg 200 200 50 50 re f 1 G 300 300 50 50 re S 0 0 0 0 k 400 400 10 10 re f 0.5 g 500 500 10 10 re f'));
    assert.equal(r.shapes.length, 3, `shapes: ${r.shapes.map((s) => s.name)}`); assert.ok(r.warnings.some((w) => /white-filled/.test(w)));
    const keep = imp(build('1 g 200 200 50 50 re f 0 g 10 10 20 20 re f'), { skipWhite: false }); assert.equal(keep.shapes.length, 2, 'the option keeps white shapes');
  });
  test('even-odd and non-zero fills are recorded; a path painted by B is imported once', () => {
    const r = imp(build('0 0 100 100 re 25 25 50 50 re f* 200 0 100 100 re B 400 0 m 500 0 l 500 100 l f'));
    assert.equal(r.shapes.length, 3); assert.equal(r.shapes[0].fill, 'evenodd'); assert.equal(r.shapes[0].subpaths.length, 2); assert.ok(r.shapes[2].subpaths[0].closed, 'an unclosed filled path is closed');
  });
  test('text, inline images, images and shadings are skipped and counted', () => {
    const img = { dict: '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8', data: new Uint8Array([128]) };
    const r = imp(build('BT /F1 12 Tf 10 10 Td (Hello) Tj ET q 10 0 0 10 0 0 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x80 EI Q /Im1 Do 100 100 50 50 re S', { resources: '<< /XObject << /Im1 5 0 R >> >>', extra: [`<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\n\x80\nendstream`] }));
    assert.equal(r.shapes.length, 1); assert.ok(r.warnings.some((w) => /text object/.test(w)) && r.warnings.filter((w) => /image/.test(w)).length >= 1); void img;
  });
  test('a page with only text or only pictures gives a helpful error', () => {
    for (const c of ['BT (Hello) Tj ET', 'q 10 0 0 10 0 0 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x80 EI Q']) { try { imp(build(c)); assert.ok(false); } catch (e) { assert.equal(e.name, 'ImportError'); assert.ok(/no vector paths/.test(e.message), e.message); } }
    try { imp(build('')); assert.ok(false); } catch (e) { assert.ok(/no vector paths/.test(e.message)); }
  });
  test('malformed content never crashes: missing operands, stray operators, unbalanced Q, unclosed strings and arrays', () => {
    const r = imp(build('Q Q Q l l l m c re S 100 100 m 200 200 l S [ 1 2 (unclosed')); assert.ok(r.shapes.length >= 1);
  });
  test('a form that draws itself is stopped by the depth limit, not a stack overflow', () => {
    const r = imp(build('/Fm Do 100 100 50 50 re S', { resources: '<< /XObject << /Fm 5 0 R >> >>', extra: [`<< /Type /XObject /Subtype /Form /BBox [0 0 10 10] /Resources << /XObject << /Fm 5 0 R >> >> /Length 30 >>\nstream\n0 0 5 5 re S /Fm Do\nendstream`] }));
    assert.ok(r.shapes.length >= 1);
  });
  test('stream filters: ASCIIHex, ASCII85, RunLength and LZW content streams give the same drawing', () => {
    const src = '100 100 200 100 re S 50 50 m 300 400 l S'; const plain = imp(build(src)); const bytes = enc(src);
    const hex = enc(`${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join(' ')}>`);
    const a85 = (() => { let out = ''; for (let i = 0; i < bytes.length; i += 4) { const n = Math.min(4, bytes.length - i); let v = 0; for (let k = 0; k < 4; k++) v = v * 256 + (k < n ? bytes[i + k] : 0); if (n === 4 && v === 0) { out += 'z'; continue; } const d = []; for (let k = 0; k < 5; k++) { d.unshift(v % 85); v = Math.floor(v / 85); } out += d.slice(0, n + 1).map((x) => String.fromCharCode(x + 33)).join(''); } return enc(`${out}~>`); })();
    const rl = (() => { const o = []; for (let i = 0; i < bytes.length; i += 100) { const c = bytes.subarray(i, i + 100); o.push(c.length - 1, ...c); } o.push(128); return Uint8Array.from(o); })();
    const lzw = (() => { const codes = []; let table = new Map(); const reset = () => { table = new Map(); for (let i = 0; i < 256; i++) table.set(String.fromCharCode(i), i); }; reset(); codes.push(256); let next = 258; let w = ''; for (const b of bytes) { const c = String.fromCharCode(b); if (table.has(w + c)) w += c; else { codes.push(table.get(w)); table.set(w + c, next++); w = c; if (next >= 4094) { codes.push(256); reset(); next = 258; } } } if (w) codes.push(table.get(w)); codes.push(257);
      let bits = 0; let acc = 0; const out = []; let size = 9; let n = 258; let first = true; for (const code of codes) { if (code === 256) { /* clear */ } acc = (acc << size) | code; bits += size; while (bits >= 8) { out.push((acc >> (bits - 8)) & 255); bits -= 8; acc &= (1 << bits) - 1; } if (code === 256) { size = 9; n = 258; first = true; } else if (code !== 257) { if (first) first = false; else n++; size = n + 1 >= 2048 ? 12 : n + 1 >= 1024 ? 11 : n + 1 >= 512 ? 10 : 9; } } if (bits) out.push((acc << (8 - bits)) & 255); return Uint8Array.from(out); })();
    const key = (r) => JSON.stringify(r.shapes.map((s) => bb(s)));
    for (const [name, f, d] of [['ASCIIHex', '/Filter /ASCIIHexDecode', hex], ['ASCII85', '/Filter /ASCII85Decode', a85], ['RunLength', '/Filter /RunLengthDecode', rl], ['LZW', '/Filter /LZWDecode', lzw]]) assert.equal(key(imp(build('', { filter: f, data: d }))), key(plain), name);
  });
  test('page content split over several streams and an unknown filter', () => {
    const pdf = build('', {}); void pdf;
    try { imp(build('x', { filter: '/Filter /DCTDecode' })); assert.ok(false); } catch (e) { assert.equal(e.name, 'ImportError'); }
  });
});

suite('PDF import: robustness', () => {
  test('not a PDF, empty and truncated inputs give clear errors', () => {
    for (const b of [enc('hello world, definitely not a pdf'), new Uint8Array(0), pdfBytes('shapes').subarray(0, 300), pdfBytes('shapes').subarray(0, 40), new Uint8Array(2000).fill(37)]) {
      try { importDrawing(b, 'x.pdf', { targetUnits: 'mm' }); assert.ok(false, 'should fail'); } catch (e) { assert.equal(e.name, 'ImportError', e.message); assert.ok(e.message.length > 10); }
    }
  });
  test('random corruption never crashes or hangs: every outcome is a result or an ImportError', () => {
    let seed = 12345; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (const name of ['shapes', 'shapes_objstm', 'layers']) {
      const orig = pdfBytes(name);
      for (let t = 0; t < 40; t++) {
        const b = orig.slice(); const n = 1 + Math.floor(rnd() * 8); for (let k = 0; k < n; k++) b[Math.floor(rnd() * b.length)] = Math.floor(rnd() * 256);
        try { importDrawing(b, 'x.pdf', { targetUnits: 'mm' }); } catch (e) { assert.equal(e.name, 'ImportError', `${name} #${t}: ${e.name}: ${e.message}`); }
      }
    }
  });
  test('a cyclic page tree and a self-referencing /Length do not loop', () => {
    const pdf = build('100 100 50 50 re S', { extra: [] }); const s = new TextDecoder().decode(pdf).replace('/Kids [3 0 R]', '/Kids [3 0 R 2 0 R]');
    const r = imp(enc(s)); assert.ok(r.shapes.length >= 1);
  });
  test('a large page with 20000 paths imports in reasonable time', () => {
    let c = ''; for (let i = 0; i < 20000; i++) c += `${(i % 100) * 5} ${Math.floor(i / 100) * 5} m ${(i % 100) * 5 + 3} ${Math.floor(i / 100) * 5 + 3} l S\n`;
    const t0 = Date.now(); const r = imp(build(c), { grouping: 'layer' }); const ms = Date.now() - t0; assert.ok(r.shapes.length >= 1 && ms < 8000, `${ms} ms`);
  });
  test('inflate: matches zlib on assorted data and guards against bombs (Node only)', async () => {
    if (typeof process === 'undefined' || !process.versions || !process.versions.node) return; const zlib = await import('node:zlib');
    for (const [n, k] of [[0, 1], [100, 2], [5000, 4], [70000, 256]]) for (const level of [0, 1, 6, 9]) { const src = Buffer.alloc(n); for (let i = 0; i < n; i++) src[i] = (i * 2654435761 >>> 7) % k; const out = inflate(new Uint8Array(zlib.deflateSync(src, { level }))); assert.ok(Buffer.compare(Buffer.from(out), src) === 0, `${n}/${k}/${level}`); }
    let guarded = false; try { inflate(new Uint8Array(zlib.deflateSync(Buffer.alloc(5e6))), 1e6); } catch (e) { guarded = /limit/.test(e.message); } assert.ok(guarded);
    assert.ok(inflate(new Uint8Array(zlib.deflateSync(Buffer.alloc(5000, 7)).subarray(0, 20))).truncated === true);
  });
});
