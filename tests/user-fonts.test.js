import { suite, test, assert } from './harness.js';
import { parseCFF, cubicToSubpath } from '../fonts/cff.js';
import { parseFont } from '../fonts/ttf.js';
import { unwrapFont } from '../fonts/woff.js';
import { addUserFont, removeUserFont, listUserFonts, isUserFont, loadFont, fontIdFor, setFontStorage } from '../fonts/index.js';
import { layoutText } from '../design/text.js';

const isNode = typeof process !== 'undefined' && Boolean(process.versions && process.versions.node);
async function fontBytes(file) {
  if (isNode) { const fs = await import('node:fs'); const b = fs.readFileSync(new URL(`../fonts/files/${file}`, import.meta.url)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }
  return (await fetch(new URL(`../fonts/files/${file}`, import.meta.url))).arrayBuffer();
}

// ---- a tiny CFF table built by hand
const num = (v) => (v >= -107 && v <= 107 ? [v + 139] : [28, (v >> 8) & 255, v & 255]);
const int32 = (v) => [29, (v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
function index(items) {
  if (!items.length) return [0, 0];
  const offs = [1]; for (const it of items) offs.push(offs.at(-1) + it.length);
  const offSize = offs.at(-1) > 255 ? 2 : 1;
  const out = [(items.length >> 8) & 255, items.length & 255, offSize];
  for (const o of offs) { if (offSize === 2) out.push((o >> 8) & 255); out.push(o & 255); }
  for (const it of items) out.push(...it);
  return out;
}
function buildCFF() {
  const glyphs = [
    [14], // .notdef
    // width 500; a square from (100,100) to (400,300): hlineto, a local subr (vlineto), a global subr (rlineto), then a curve back
    [...num(500), ...num(100), ...num(100), 21, ...num(300), 6, ...num(-107), 10, ...num(-107), 29, ...num(0), ...num(-50), ...num(0), ...num(-100), ...num(0), ...num(-50), 8, 14],
    // width 600, a stem hint and a hint mask, then a 50 x 50 box at (10,10)
    [...num(600), ...num(0), ...num(50), 1, 19, 0x80, ...num(10), ...num(10), 21, ...num(50), 6, ...num(50), 7, ...num(-50), 6, 14],
  ];
  const local = [[...num(200), 7, 11]]; const global = [[...num(-300), ...num(0), 5, 11]];
  const header = [1, 0, 4, 1]; const name = index([[65]]); const strings = index([]); const gsubrs = index(global);
  const topLen = int32(0).length * 3 + 1 + 1; // CharStrings offset (17), Private size + offset (18)
  const topIndexLen = index([new Array(topLen).fill(0)]).length;
  const csStart = header.length + name.length + topIndexLen + strings.length + gsubrs.length;
  const cs = index(glyphs);
  const privStart = csStart + cs.length;
  const priv = [...int32(0), 19]; priv.splice(0, 5, ...int32(priv.length)); // Subrs right after the private dict
  const top = [...int32(csStart), 17, ...int32(priv.length), ...int32(privStart), 18];
  return new Uint8Array([...header, ...name, ...index([top]), ...strings, ...gsubrs, ...cs, ...priv, ...index(local)]);
}

/** Pack a TrueType file into WOFF 1.0 (zlib tables) the way a web font would be. */
async function toWoff(buffer) {
  const dv = new DataView(buffer); const n = dv.getUint16(4); const flavor = dv.getUint32(0);
  const tables = [];
  for (let i = 0; i < n; i++) {
    const o = 12 + i * 16; const tag = dv.getUint32(o); const sum = dv.getUint32(o + 4); const off = dv.getUint32(o + 8); const len = dv.getUint32(o + 12);
    const raw = new Uint8Array(buffer, off, len);
    const z = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
    tables.push({ tag, sum, orig: raw, data: z.length < len ? z : raw });
  }
  let size = 44 + 20 * n; for (const t of tables) size += (t.data.length + 3) & ~3;
  const out = new Uint8Array(size); const w = new DataView(out.buffer);
  w.setUint32(0, 0x774f4646); w.setUint32(4, flavor); w.setUint32(8, size); w.setUint16(12, n);
  let at = 44 + 20 * n;
  tables.forEach((t, i) => { const o = 44 + i * 20; w.setUint32(o, t.tag); w.setUint32(o + 4, at); w.setUint32(o + 8, t.data.length); w.setUint32(o + 12, t.orig.length); w.setUint32(o + 16, t.sum); out.set(t.data, at); at += (t.data.length + 3) & ~3; });
  return out.buffer;
}

suite('fonts: your own fonts', () => {
  test('CFF (.otf) outlines: moves, lines, curves, subroutines, hints and the width are read', () => {
    const cff = parseCFF(buildCFF());
    assert.equal(cff.numGlyphs, 3);
    assert.deepEqual(cff.outline(0), []);
    const [c] = cff.outline(1);
    assert.deepEqual(c.start, { x: 100, y: 100 });
    assert.deepEqual(c.segs.slice(0, 3), [{ x: 400, y: 100 }, { x: 400, y: 300 }, { x: 100, y: 300 }]);
    assert.deepEqual(c.segs[3], { x1: 100, y1: 250, x2: 100, y2: 150, x: 100, y: 100 });
    const sp = cubicToSubpath(c, [0.1, 0.1, 5, 0]);
    assert.equal(sp.nodes.length, 4, 'the closing point joins the start');
    assert.deepEqual(sp.nodes[0].a, { x: 15, y: 15 }); assert.deepEqual(sp.nodes[3].b, { x: 15, y: 25 });
    const [box] = cff.outline(2);
    assert.deepEqual(box.start, { x: 10, y: 10 }, 'the width before the hints is skipped, the mask bytes too');
    assert.deepEqual(box.segs, [{ x: 60, y: 10 }, { x: 60, y: 60 }, { x: 10, y: 60 }]);
  });
  test('damaged or unsupported files are refused with a reason', async () => {
    assert.throws(() => parseCFF(new Uint8Array([2, 0, 5, 0])), 'FontError');
    assert.throws(() => parseFont(new ArrayBuffer(8)));
    let msg = '';
    try { await unwrapFont(new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0, 0, 0, 0]).buffer); } catch (e) { msg = e.message; }
    assert.ok(/WOFF2/.test(msg), msg);
    try { await addUserFont(new ArrayBuffer(100), 'junk.ttf'); assert.ok(false, 'should refuse'); } catch (e) { assert.ok(/font/i.test(e.message), e.message); }
  });
  test('names: the font\'s full name becomes its id, never a bundled one', async () => {
    const f = parseFont(await fontBytes('Lora-Bold.ttf'));
    assert.equal(f.name.family, 'Lora'); assert.ok(/Bold/.test(f.name.full));
    assert.equal(fontIdFor({ name: { full: 'Lora' } }), 'Lora (mine)');
    assert.equal(fontIdFor({ name: { full: 'Fancy Script™ Pro!' } }), 'Fancy ScriptTM Pro');
    assert.equal(fontIdFor({ name: {} }, 'cool-font.ttf'), 'cool-font');
  });
  test('add a font (also as WOFF), lay text out with it, remove it', async () => {
    setFontStorage(null); // memory only in tests
    const ttf = await fontBytes('Tektur-Regular.ttf');
    const woff = await toWoff(ttf);
    const back = await unwrapFont(woff);
    assert.equal(parseFont(back).numGlyphs, parseFont(ttf).numGlyphs, 'WOFF unpacks to the same font');
    const r = await addUserFont(woff, 'tektur.woff');
    assert.ok(/Tektur/.test(r.id) && r.id !== 'Tektur', r.id);
    assert.ok(isUserFont(r.id)); assert.ok(listUserFonts().some((f) => f.id === r.id && f.group === 'My fonts'));
    const font = await loadFont(r.id);
    const lay = layoutText(font, 'Hi', 10);
    assert.ok(lay.subpaths.length >= 3 && lay.width > 5);
    const again = await addUserFont(ttf, 'tektur.ttf'); assert.equal(again.id, r.id); assert.ok(again.replaced);
    assert.ok(await removeUserFont(r.id)); assert.ok(!isUserFont(r.id));
    let msg = ''; try { await loadFont(r.id); } catch (e) { msg = e.message; }
    assert.ok(/not on this computer/.test(msg), msg);
  });
});
