/**
 * Minimal TrueType (glyf) font reader: cmap (formats 4 and 12), head, hhea, hmtx, maxp, loca, glyf
 * (simple and composite glyphs) and kern (format 0). It exposes glyph outlines as editable subpaths.
 *
 * Why this exists instead of opentype.js: the build environment had no network access, so opentype.js
 * could not be fetched. The surface used by the app is small (glyph lookup, advance, outline), and
 * fonts/index.js is the only place that would change to use opentype.js instead.
 * OpenType fonts with CFF outlines (.otf) are read by fonts/cff.js.
 * Limits: no CFF2 (variable) outlines, no GPOS kerning, no ligatures, no vertical layout.
 */
import { parseCFF, cubicToSubpath } from './cff.js';

export class FontError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FontError';
  }
}

const MAX_COMPOSITE_DEPTH = 8;

function tableDirectory(dv) {
  if (dv.byteLength < 12) throw new FontError('The font file is too small.');
  const tag = dv.getUint32(0);
  if (tag === 0x74746366) throw new FontError('Font collections (.ttc) are not supported.');
  if (tag === 0x774f4646 || tag === 0x774f4632) throw new FontError('This is a web font (WOFF); add it through "Add font…", which unpacks it.');
  if (tag !== 0x00010000 && tag !== 0x74727565 && tag !== 0x4f54544f) throw new FontError('Not a TrueType or OpenType font.');
  const n = dv.getUint16(4);
  const tables = {};
  for (let i = 0; i < n; i++) {
    const o = 12 + i * 16;
    if (o + 16 > dv.byteLength) throw new FontError('The font table directory is truncated.');
    const name = String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
    const offset = dv.getUint32(o + 8);
    const length = dv.getUint32(o + 12);
    if (offset + length > dv.byteLength) throw new FontError(`Table "${name}" extends past the end of the file.`);
    tables[name] = { offset, length };
  }
  return tables;
}

function parseCmap(dv, t) {
  const n = dv.getUint16(t.offset + 2);
  let best = null;
  for (let i = 0; i < n; i++) {
    const o = t.offset + 4 + i * 8;
    const platform = dv.getUint16(o);
    const enc = dv.getUint16(o + 2);
    const off = t.offset + dv.getUint32(o + 4);
    const format = dv.getUint16(off);
    const rank = format === 12 && (platform === 3 && enc === 10 || platform === 0) ? 3 : format === 4 && (platform === 3 && enc === 1 || platform === 0) ? 2 : 0;
    if (rank && (!best || rank > best.rank)) best = { rank, off, format };
  }
  if (!best) throw new FontError('The font has no usable Unicode character map.');
  const { off, format } = best;
  if (format === 12) {
    const groups = dv.getUint32(off + 12);
    return (cp) => {
      let lo = 0;
      let hi = groups - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const g = off + 16 + mid * 12;
        const start = dv.getUint32(g);
        const end = dv.getUint32(g + 4);
        if (cp < start) hi = mid - 1;
        else if (cp > end) lo = mid + 1;
        else return dv.getUint32(g + 8) + (cp - start);
      }
      return 0;
    };
  }
  const segX2 = dv.getUint16(off + 6);
  const seg = segX2 / 2;
  const endO = off + 14;
  const startO = endO + segX2 + 2;
  const deltaO = startO + segX2;
  const rangeO = deltaO + segX2;
  return (cp) => {
    if (cp > 0xffff) return 0;
    for (let i = 0; i < seg; i++) {
      if (cp > dv.getUint16(endO + i * 2)) continue;
      const start = dv.getUint16(startO + i * 2);
      if (cp < start) return 0;
      const delta = dv.getInt16(deltaO + i * 2);
      const range = dv.getUint16(rangeO + i * 2);
      if (range === 0) return (cp + delta) & 0xffff;
      const at = rangeO + i * 2 + range + (cp - start) * 2;
      if (at + 2 > dv.byteLength) return 0;
      const g = dv.getUint16(at);
      return g === 0 ? 0 : (g + delta) & 0xffff;
    }
    return 0;
  };
}

function parseKern(dv, t) {
  const pairs = new Map();
  if (!t) return pairs;
  const nTables = dv.getUint16(t.offset + 2);
  let o = t.offset + 4;
  for (let i = 0; i < nTables; i++) {
    const length = dv.getUint16(o + 2);
    const coverage = dv.getUint16(o + 4);
    if ((coverage >> 8) === 0 && (coverage & 1)) {
      const nPairs = dv.getUint16(o + 6);
      for (let k = 0; k < nPairs; k++) {
        const p = o + 14 + k * 6;
        pairs.set((dv.getUint16(p) << 16) | dv.getUint16(p + 2), dv.getInt16(p + 4));
      }
    }
    o += length;
  }
  return pairs;
}

/** Parse a TrueType font from an ArrayBuffer (or typed array). */
/** The font's names: {family, subfamily, full} (Windows Unicode names first, then Mac Roman). */
function parseName(dv, t) {
  const out = {};
  if (!t) return out;
  try {
    const count = dv.getUint16(t.offset + 2); const strings = t.offset + dv.getUint16(t.offset + 4);
    const found = {};
    for (let i = 0; i < count; i++) {
      const r = t.offset + 6 + i * 12;
      const platform = dv.getUint16(r); const enc = dv.getUint16(r + 2); const lang = dv.getUint16(r + 4); const id = dv.getUint16(r + 6); const len = dv.getUint16(r + 8); const off = dv.getUint16(r + 10);
      if (![1, 2, 4, 16, 17].includes(id)) continue;
      let text = '';
      if (platform === 3 || platform === 0) { for (let k = 0; k + 1 < len; k += 2) text += String.fromCharCode(dv.getUint16(strings + off + k)); }
      else if (platform === 1 && enc === 0) { for (let k = 0; k < len; k++) text += String.fromCharCode(dv.getUint8(strings + off + k)); }
      else continue;
      const score = (platform === 3 ? 2 : 1) + (lang === 0x409 || lang === 0 ? 1 : 0);
      if (!found[id] || found[id].score < score) found[id] = { text, score };
    }
    const get = (id) => (found[id] ? found[id].text.trim() : '');
    out.family = get(16) || get(1); out.subfamily = get(17) || get(2); out.full = get(4) || [out.family, out.subfamily].filter(Boolean).join(' ');
  } catch { /* names are optional */ }
  return out;
}

export function parseFont(buffer) {
  const dv = buffer instanceof ArrayBuffer ? new DataView(buffer) : new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const tables = tableDirectory(dv);
  const cffTable = tables['CFF '];
  if (!cffTable && tables.CFF2) throw new FontError('CFF2 (variable OpenType) fonts are not supported.');
  for (const need of ['head', 'maxp', 'hhea', 'hmtx', 'cmap', ...(cffTable ? [] : ['loca', 'glyf'])]) if (!tables[need]) throw new FontError(`The font has no "${need}" table.`);
  const unitsPerEm = dv.getUint16(tables.head.offset + 18);
  if (!unitsPerEm) throw new FontError('The font has an invalid unitsPerEm.');
  const longLoca = dv.getInt16(tables.head.offset + 50) === 1;
  const numGlyphs = dv.getUint16(tables.maxp.offset + 4);
  const ascender = dv.getInt16(tables.hhea.offset + 4);
  const descender = dv.getInt16(tables.hhea.offset + 6);
  const lineGap = dv.getInt16(tables.hhea.offset + 8);
  const numHMetrics = dv.getUint16(tables.hhea.offset + 34);
  const lookup = parseCmap(dv, tables.cmap);
  const kern = parseKern(dv, tables.kern);

  const locaAt = (i) => (longLoca ? dv.getUint32(tables.loca.offset + i * 4) : dv.getUint16(tables.loca.offset + i * 2) * 2);
  const advance = (g) => dv.getUint16(tables.hmtx.offset + 4 * Math.min(g, numHMetrics - 1));

  /** Contours of a glyph in font units: arrays of {x, y, on}. */
  function contours(g, depth = 0) {
    if (g < 0 || g >= numGlyphs) return [];
    if (depth > MAX_COMPOSITE_DEPTH) throw new FontError('Composite glyph nesting is too deep.');
    const start = locaAt(g);
    const end = locaAt(g + 1);
    if (end <= start) return []; // empty glyph (space)
    let o = tables.glyf.offset + start;
    const nContours = dv.getInt16(o);
    o += 10;
    if (nContours >= 0) {
      const endPts = [];
      for (let i = 0; i < nContours; i++) { endPts.push(dv.getUint16(o)); o += 2; }
      const nPts = nContours ? endPts[nContours - 1] + 1 : 0;
      o += 2 + dv.getUint16(o); // instructions
      const flags = [];
      while (flags.length < nPts) {
        const f = dv.getUint8(o++);
        flags.push(f);
        if (f & 8) { let r = dv.getUint8(o++); while (r-- > 0 && flags.length < nPts) flags.push(f); }
      }
      const xs = [];
      let x = 0;
      for (let i = 0; i < nPts; i++) {
        const f = flags[i];
        if (f & 2) { const d = dv.getUint8(o++); x += f & 16 ? d : -d; } else if (!(f & 16)) { x += dv.getInt16(o); o += 2; }
        xs.push(x);
      }
      const ys = [];
      let y = 0;
      for (let i = 0; i < nPts; i++) {
        const f = flags[i];
        if (f & 4) { const d = dv.getUint8(o++); y += f & 32 ? d : -d; } else if (!(f & 32)) { y += dv.getInt16(o); o += 2; }
        ys.push(y);
      }
      const out = [];
      let s = 0;
      for (const e of endPts) {
        const c = [];
        for (let i = s; i <= e; i++) c.push({ x: xs[i], y: ys[i], on: Boolean(flags[i] & 1) });
        out.push(c);
        s = e + 1;
      }
      return out;
    }
    // composite glyph
    const out = [];
    for (let more = true; more;) {
      const flags = dv.getUint16(o);
      const idx = dv.getUint16(o + 2);
      o += 4;
      let dx = 0;
      let dy = 0;
      if (flags & 1) { if (flags & 2) { dx = dv.getInt16(o); dy = dv.getInt16(o + 2); } o += 4; } else { if (flags & 2) { dx = dv.getInt8(o); dy = dv.getInt8(o + 1); } o += 2; }
      let a = 1; let b = 0; let c = 0; let d = 1;
      const f2 = (v) => v / 16384;
      if (flags & 8) { a = d = f2(dv.getInt16(o)); o += 2; } else if (flags & 0x40) { a = f2(dv.getInt16(o)); d = f2(dv.getInt16(o + 2)); o += 4; } else if (flags & 0x80) {
        a = f2(dv.getInt16(o)); b = f2(dv.getInt16(o + 2)); c = f2(dv.getInt16(o + 4)); d = f2(dv.getInt16(o + 6)); o += 8;
      }
      for (const contour of contours(idx, depth + 1)) out.push(contour.map((p) => ({ x: a * p.x + c * p.y + dx, y: b * p.x + d * p.y + dy, on: p.on })));
      more = Boolean(flags & 0x20);
    }
    return out;
  }

  const name = parseName(dv, tables.name);
  if (cffTable) {
    const cff = parseCFF(new Uint8Array(dv.buffer, dv.byteOffset + cffTable.offset, cffTable.length));
    return {
      unitsPerEm, ascender, descender, lineGap, numGlyphs, name, outlines: 'cff',
      glyphIndex: (cp) => lookup(cp), advance, kerning: (l, r) => kern.get((l << 16) | r) || 0,
      contours: () => [],
      subpaths: (g, m) => cff.outline(g).map((c) => cubicToSubpath(c, m)).filter(Boolean),
    };
  }
  return {
    unitsPerEm, ascender, descender, lineGap, numGlyphs, name, outlines: 'truetype',
    glyphIndex: (cp) => lookup(cp),
    advance,
    kerning: (l, r) => kern.get((l << 16) | r) || 0,
    contours,
    subpaths: (g, m) => contours(g).map((c) => contourToSubpath(c, m)).filter(Boolean),
  };
}

/**
 * Convert a TrueType contour (quadratic, off-curve points implied) to a closed cubic subpath.
 * `m` = [sx, sy, ox, oy]: x' = ox + sx*x, y' = oy + sy*y.
 */
export function contourToSubpath(contour, [sx, sy, ox, oy]) {
  const pts = contour.map((p) => ({ x: ox + sx * p.x, y: oy + sy * p.y, on: p.on }));
  if (pts.length < 2) return null;
  // Expand so that the sequence starts on an on-curve point and consecutive off-curve points get a midpoint.
  let first = pts.findIndex((p) => p.on);
  let seq;
  if (first < 0) {
    const mid = { x: (pts[0].x + pts[pts.length - 1].x) / 2, y: (pts[0].y + pts[pts.length - 1].y) / 2, on: true };
    seq = [mid, ...pts];
  } else seq = pts.slice(first).concat(pts.slice(0, first));
  const anchors = []; // {x, y, ctrl} ctrl = off-curve point leading INTO the next anchor, or null
  let i = 0;
  while (i < seq.length) {
    const p = seq[i];
    const next = seq[(i + 1) % seq.length];
    if (!p.on) { i++; continue; }
    if (next.on || i + 1 >= seq.length) { anchors.push({ x: p.x, y: p.y, ctrl: null }); i++; continue; }
    // p on, next off
    const after = seq[(i + 2) % seq.length];
    anchors.push({ x: p.x, y: p.y, ctrl: { x: next.x, y: next.y } });
    if (!after.on) {
      const mid = { x: (next.x + after.x) / 2, y: (next.y + after.y) / 2 };
      // implied on-curve point between two off-curve points; it carries the second control
      seq.splice(i + 2, 0, { x: mid.x, y: mid.y, on: true });
    }
    i += 2;
  }
  const nodes = anchors.map((a) => ({ x: a.x, y: a.y }));
  const n = nodes.length;
  for (let k = 0; k < n; k++) {
    const a0 = anchors[k];
    if (!a0.ctrl) continue;
    const p1 = anchors[(k + 1) % n];
    nodes[k].b = { x: a0.x + (2 / 3) * (a0.ctrl.x - a0.x), y: a0.y + (2 / 3) * (a0.ctrl.y - a0.y) };
    const tgt = nodes[(k + 1) % n];
    tgt.a = { x: p1.x + (2 / 3) * (a0.ctrl.x - p1.x), y: p1.y + (2 / 3) * (a0.ctrl.y - p1.y) };
  }
  // drop repeated anchors
  const clean = nodes.filter((p, k) => { const q = nodes[(k + 1) % n]; return !(n > 1 && p.x === q.x && p.y === q.y && !p.b && !q.a); });
  return clean.length >= 3 || clean.some((p) => p.a || p.b) ? { closed: true, nodes: clean } : null;
}
