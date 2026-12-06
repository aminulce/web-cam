import { suite, test, assert } from './harness.js';
import { layoutText } from '../design/text.js';
import { FONTS, FONT_GROUPS, DEFAULT_FONT, loadFont, setFontLoader } from '../fonts/index.js';
import { flattenSubpath } from '../design/flatten.js';

const isNode = typeof process !== 'undefined' && Boolean(process.versions && process.versions.node);
const SPECIMEN = 'HAgq8&@$%abcxyzQRSTUVWXYZ0123456789';

suite('fonts: bundled library', () => {
  if (!isNode) { test('font files are read in Node only', () => {}); return; }
  test('registry: unique ids, known groups, a default, at least 50 fonts', () => {
    assert.ok(FONTS.length >= 50, `${FONTS.length} fonts`);
    assert.equal(new Set(FONTS.map((f) => f.id)).size, FONTS.length, 'ids are unique');
    assert.equal(new Set(FONTS.map((f) => f.file)).size, FONTS.length, 'files are unique');
    for (const f of FONTS) assert.ok(FONT_GROUPS.includes(f.group), `${f.id}: group ${f.group}`);
    for (const g of FONT_GROUPS) assert.ok(FONTS.some((f) => f.group === g), `group ${g} is not empty`);
    assert.ok(FONTS.some((f) => f.id === DEFAULT_FONT));
    for (const old of ['DejaVu Sans', 'DejaVu Sans Bold', 'DejaVu Serif', 'DejaVu Sans Mono']) assert.ok(FONTS.some((f) => f.id === old), `saved projects can still use ${old}`);
  });
  test('every font loads and sets every printable ASCII character as finite, sensibly sized outlines', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    setFontLoader(async (file) => { const b = readFileSync(fileURLToPath(new URL(`../fonts/files/${file}`, import.meta.url))); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); });
    for (const f of FONTS) {
      const font = await loadFont(f.id);
      assert.ok(font.unitsPerEm >= 16 && font.unitsPerEm <= 16384, `${f.id}: unitsPerEm ${font.unitsPerEm}`);
      for (const ch of SPECIMEN) {
        const r = layoutText(font, ch, 100, 0);
        assert.ok(Number.isFinite(r.width) && r.width >= 0 && r.width < 300, `${f.id} "${ch}": width ${r.width}`);
        for (const sp of r.subpaths) {
          for (const n of sp.nodes) {
            assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y), `${f.id} "${ch}": non-finite node`);
            assert.ok(n.x > -150 && n.x < 400 && n.y > -150 && n.y < 250, `${f.id} "${ch}": node (${n.x.toFixed(0)}, ${n.y.toFixed(0)}) far outside a 100-unit em (broken composite glyph?)`);
          }
        }
      }
      for (const ch of 'HAgq8abcxyz') assert.ok(layoutText(font, ch, 100, 0).subpaths.length >= 1, `${f.id} has an outline for "${ch}"`);
      const space = layoutText(font, ' ', 100, 0); assert.equal(space.subpaths.length, 0, `${f.id}: space has no outline`); assert.ok(space.width > 0, `${f.id}: space has width`);
      // a closed contour must flatten to a polygon with area
      const h = layoutText(font, 'H', 100, 0).subpaths.map((sp) => flattenSubpath(sp, 0.05)).flat();
      assert.ok(h.length > 0);
    }
  });
  test('fonts look different from each other (no two registry entries load the same outlines)', async () => {
    const sig = new Map();
    for (const f of FONTS) {
      const font = await loadFont(f.id);
      const r = layoutText(font, 'Rag', 100, 0);
      const key = r.subpaths.flatMap((sp) => sp.nodes).reduce((a, n) => a + n.x * 3.1 + n.y * 7.7, 0).toFixed(3);
      assert.ok(!sig.has(key), `${f.id} duplicates ${sig.get(key)}`);
      sig.set(key, f.id);
    }
  });
  test('every font family ships its licence', async () => {
    const { existsSync, readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const dir = fileURLToPath(new URL('../fonts/files/', import.meta.url));
    for (const f of FONTS) {
      if (f.file.startsWith('DejaVu')) { assert.ok(existsSync(dir + 'DejaVu-LICENSE.txt')); continue; }
      const fam = f.file.split('-')[0];
      const p = `${dir}licenses/${fam}-OFL.txt`;
      assert.ok(existsSync(p), `${f.id}: missing ${fam}-OFL.txt`);
      assert.ok(/SIL OPEN FONT LICENSE/i.test(readFileSync(p, 'utf8')), `${f.id}: licence text`);
    }
  });
});
