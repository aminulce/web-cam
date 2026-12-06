/** WOFF (1.0) web fonts: unpacked back to a plain TrueType / OpenType file (the tables are zlib-compressed). */
import { FontError } from './ttf.js';

async function inflate(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new FontError('This browser cannot unpack WOFF fonts; use the .ttf or .otf file.');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** @param {ArrayBuffer} buffer @returns {Promise<ArrayBuffer>} the sfnt (or the input when it is not a WOFF file) */
export async function unwrapFont(buffer) {
  const dv = new DataView(buffer);
  if (dv.byteLength < 4) throw new FontError('The font file is too small.');
  const sig = dv.getUint32(0);
  if (sig === 0x774f4632) throw new FontError('WOFF2 web fonts are not supported; use the .ttf, .otf or .woff file.');
  if (sig !== 0x774f4646) return buffer;
  if (dv.byteLength < 44) throw new FontError('The WOFF file is damaged.');
  const flavor = dv.getUint32(4); const n = dv.getUint16(12);
  const tables = [];
  for (let i = 0; i < n; i++) {
    const o = 44 + i * 20;
    const tag = dv.getUint32(o); const off = dv.getUint32(o + 4); const comp = dv.getUint32(o + 8); const orig = dv.getUint32(o + 12); const sum = dv.getUint32(o + 16);
    if (off + comp > dv.byteLength) throw new FontError('The WOFF file is damaged (table past the end).');
    const raw = new Uint8Array(buffer, off, comp);
    const data = comp < orig ? await inflate(raw) : raw.slice();
    if (data.length !== orig) throw new FontError('The WOFF file is damaged (table size).');
    tables.push({ tag, sum, data });
  }
  let size = 12 + 16 * n; for (const t of tables) size += (t.data.length + 3) & ~3;
  const out = new Uint8Array(size); const w = new DataView(out.buffer);
  let p2 = 1; let e = 0; while (p2 * 2 <= n) { p2 *= 2; e++; }
  w.setUint32(0, flavor); w.setUint16(4, n); w.setUint16(6, p2 * 16); w.setUint16(8, e); w.setUint16(10, n * 16 - p2 * 16);
  let at = 12 + 16 * n;
  tables.forEach((t, i) => {
    const o = 12 + i * 16; w.setUint32(o, t.tag); w.setUint32(o + 4, t.sum); w.setUint32(o + 8, at); w.setUint32(o + 12, t.data.length);
    out.set(t.data, at); at += (t.data.length + 3) & ~3;
  });
  return out.buffer;
}
