/**
 * PDF file structure reader: objects, cross-reference tables and streams, object streams, stream filters, page tree.
 * Pure and DOM-free (runs in the import worker). It reads vector content only; it does not render. Encrypted files are refused.
 */
import { inflate, InflateError } from './inflate.js';
import { ImportError } from './common.js';

export class Name { constructor(n) { this.name = n; } }
export class Ref { constructor(num, gen) { this.num = num; this.gen = gen; } }
export class PStr { constructor(bytes) { this.bytes = bytes; } }
export class PStream { constructor(dict, raw) { this.dict = dict; this.raw = raw; } }
export class Keyword { constructor(k) { this.k = k; } }
export const isName = (x, n) => x instanceof Name && (n === undefined || x.name === n);

const WS = new Uint8Array(256); for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
const DELIM = new Uint8Array(256); for (const c of '()<>[]{}/%') DELIM[c.charCodeAt(0)] = 1;
const isReg = (c) => !WS[c] && !DELIM[c];
const latin1 = (b, s, e) => { let r = ''; for (let i = s; i < e; i++) r += String.fromCharCode(b[i]); return r; };
const hexVal = (c) => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1);

export class Lexer {
  constructor(bytes, pos = 0, end = bytes.length) { this.b = bytes; this.pos = pos; this.end = end; }
  skipWs() {
    const b = this.b;
    while (this.pos < this.end) {
      const c = b[this.pos];
      if (WS[c]) this.pos++;
      else if (c === 37) { while (this.pos < this.end && b[this.pos] !== 10 && b[this.pos] !== 13) this.pos++; } else break;
    }
  }
  /** Next token: number, Name, PStr, Keyword, or the delimiters '[' ']' '<<' '>>' '{' '}' as Keyword; null at the end. */
  next() {
    this.skipWs(); const b = this.b; if (this.pos >= this.end) return null; const c = b[this.pos];
    if (c === 47) { // name
      let s = ++this.pos; let name = '';
      while (this.pos < this.end && isReg(b[this.pos])) {
        if (b[this.pos] === 35 && this.pos + 2 < this.end && hexVal(b[this.pos + 1]) >= 0 && hexVal(b[this.pos + 2]) >= 0) { name += latin1(b, s, this.pos) + String.fromCharCode(hexVal(b[this.pos + 1]) * 16 + hexVal(b[this.pos + 2])); this.pos += 3; s = this.pos; } else this.pos++;
      }
      return new Name(name + latin1(b, s, this.pos));
    }
    if (c === 40) return this.litString();
    if (c === 60) { if (b[this.pos + 1] === 60) { this.pos += 2; return new Keyword('<<'); } return this.hexString(); }
    if (c === 62) { if (b[this.pos + 1] === 62) { this.pos += 2; return new Keyword('>>'); } this.pos++; return new Keyword('>'); }
    if (c === 91 || c === 93 || c === 123 || c === 125) { this.pos++; return new Keyword(String.fromCharCode(c)); }
    if (c === 41) { this.pos++; return new Keyword(')'); }
    const s = this.pos; while (this.pos < this.end && isReg(b[this.pos])) this.pos++;
    const w = latin1(b, s, this.pos);
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) return Number(w);
    if (/^[+-]{2,}(\d+\.?\d*|\.\d+)$/.test(w)) return (w[0] === '-' ? -1 : 1) * Number(w.replace(/^[+-]+/, '')); // "--5" style quirk written by some producers
    return new Keyword(w);
  }
  litString() {
    const b = this.b; const out = []; let depth = 1; this.pos++;
    while (this.pos < this.end && depth > 0) {
      let c = b[this.pos++];
      if (c === 92) {
        c = b[this.pos++];
        if (c === 110) out.push(10); else if (c === 114) out.push(13); else if (c === 116) out.push(9); else if (c === 98) out.push(8); else if (c === 102) out.push(12);
        else if (c >= 48 && c <= 55) { let v = c - 48; for (let k = 0; k < 2 && b[this.pos] >= 48 && b[this.pos] <= 55; k++) v = v * 8 + b[this.pos++] - 48; out.push(v & 255); } else if (c === 13) { if (b[this.pos] === 10) this.pos++; } else if (c === 10) { /* line continuation */ } else out.push(c);
      } else if (c === 40) { depth++; out.push(c); } else if (c === 41) { depth--; if (depth > 0) out.push(c); } else out.push(c);
    }
    return new PStr(Uint8Array.from(out));
  }
  hexString() {
    const b = this.b; this.pos++; const out = []; let hi = -1;
    while (this.pos < this.end && b[this.pos] !== 62) { const v = hexVal(b[this.pos++]); if (v < 0) continue; if (hi < 0) hi = v; else { out.push(hi * 16 + v); hi = -1; } }
    if (hi >= 0) out.push(hi * 16); this.pos++; return new PStr(Uint8Array.from(out));
  }
}

/** Read one object (numbers, names, strings, arrays, dictionaries, references). Returns the token itself for stray keywords (true / false / null handled). */
export function readObject(lx, first = lx.next(), depth = 0) {
  if (depth > 200) throw new ImportError('The PDF is nested too deeply.');
  const t = first;
  if (t === null) return null;
  if (typeof t === 'number') {
    if (Number.isInteger(t) && t >= 0) { // maybe "N G R"
      const save = lx.pos; const g = lx.next();
      if (typeof g === 'number' && Number.isInteger(g) && g >= 0) { const r = lx.next(); if (r instanceof Keyword && r.k === 'R') return new Ref(t, g); }
      lx.pos = save;
    }
    return t;
  }
  if (t instanceof Keyword) {
    if (t.k === '[') { const a = []; for (;;) { const n = lx.next(); if (n === null || (n instanceof Keyword && n.k === ']')) break; a.push(readObject(lx, n, depth + 1)); } return a; }
    if (t.k === '<<') {
      const d = Object.create(null);
      for (;;) {
        const k = lx.next(); if (k === null || (k instanceof Keyword && k.k === '>>')) break;
        if (!(k instanceof Name)) continue; const vt = lx.next(); if (vt instanceof Keyword && vt.k === '>>') break; d[k.name] = readObject(lx, vt, depth + 1);
      }
      return d;
    }
    if (t.k === 'true') return true; if (t.k === 'false') return false; if (t.k === 'null') return null;
  }
  return t;
}

const find = (b, str, from = 0, to = b.length) => {
  const n = str.length; const c0 = str.charCodeAt(0);
  outer: for (let i = from; i <= to - n; i++) { if (b[i] !== c0) continue; for (let k = 1; k < n; k++) if (b[i + k] !== str.charCodeAt(k)) continue outer; return i; }
  return -1;
};
const findLast = (b, str, from = b.length) => {
  const n = str.length;
  outer: for (let i = Math.min(from, b.length - n); i >= 0; i--) { for (let k = 0; k < n; k++) if (b[i + k] !== str.charCodeAt(k)) continue outer; return i; }
  return -1;
};

export class PdfDoc {
  constructor(bytes) {
    this.b = bytes; this.xref = new Map(); this.cache = new Map(); this.trailer = null; this.objStms = new Map(); this.warnings = []; this.rebuilt = false; this.resolving = new Set();
    if (bytes.length < 8 || find(bytes, '%PDF-', 0, Math.min(bytes.length, 1024)) < 0) throw new ImportError('This does not look like a PDF file (no %PDF header).');
    this.base = find(bytes, '%PDF-', 0, 1024); // some files have junk before the header: offsets are relative to it
    let ok = false;
    try { ok = this.readXrefChain(); } catch (e) { if (e instanceof ImportError) throw e; ok = false; }
    if (!ok || !this.trailer || !this.trailer.Root || !this.rootOk()) { this.rebuild(); }
    if (this.trailer && this.trailer.Encrypt) throw new ImportError('This PDF is encrypted (password protected). Remove the protection (print it to a new PDF, or use Save As without a password) and try again.');
  }
  rootOk() { try { const r = this.get(this.trailer.Root); return r && typeof r === 'object' && this.get(r.Pages) !== undefined && this.get(r.Pages) !== null; } catch { return false; } }
  readXrefChain() {
    const b = this.b; const sx = findLast(b, 'startxref'); if (sx < 0) return false;
    const lx = new Lexer(b, sx + 9); let off = lx.next(); if (typeof off !== 'number') return false;
    const seen = new Set(); let first = true;
    while (off !== undefined && off !== null) {
      if (seen.has(off) || seen.size > 1000) break; seen.add(off);
      const trailer = this.readXrefSection(off + this.base); if (!trailer) return false;
      if (first) { this.trailer = trailer; first = false; } else for (const k of Object.keys(trailer)) if (!(k in this.trailer)) this.trailer[k] = trailer[k];
      if (typeof trailer.XRefStm === 'number') this.readXrefSection(trailer.XRefStm + this.base);
      off = typeof trailer.Prev === 'number' ? trailer.Prev : undefined;
    }
    return true;
  }
  /** One cross-reference section (classic table or stream); entries already set by a newer section are kept. */
  readXrefSection(pos) {
    const b = this.b; const lx = new Lexer(b, pos); const t = lx.next();
    if (t instanceof Keyword && t.k === 'xref') {
      for (;;) {
        const save = lx.pos; const a = lx.next();
        if (a instanceof Keyword && a.k === 'trailer') return readObject(lx);
        if (typeof a !== 'number') { lx.pos = save; return null; }
        const count = lx.next(); if (typeof count !== 'number') return null;
        for (let i = 0; i < count; i++) {
          const o = lx.next(); const g = lx.next(); const f = lx.next();
          if (typeof o !== 'number' || typeof g !== 'number' || !(f instanceof Keyword)) return null;
          const num = a + i; if (f.k === 'n' && !this.xref.has(num)) this.xref.set(num, { type: 1, off: o + this.base, gen: g });
          else if (f.k === 'f' && !this.xref.has(num)) this.xref.set(num, { type: 0 });
        }
      }
    }
    if (typeof t === 'number') { // xref stream: "N G obj << ... >> stream"
      lx.pos = pos; const obj = this.parseIndirectAt(pos); if (!obj || !(obj.value instanceof PStream)) return null;
      const st = obj.value; const d = st.dict; if (!isName(d.Type, 'XRef')) return null;
      const w = d.W; if (!Array.isArray(w) || w.length < 3) return null; const data = this.decodeStream(st); const size = d.Size; const index = d.Index || [0, size];
      const rowLen = w[0] + w[1] + w[2]; let p = 0; const rd = (n) => { let v = 0; for (let k = 0; k < n; k++) v = v * 256 + data[p++]; return v; };
      for (let s = 0; s + 1 < index.length; s += 2) for (let i = 0; i < index[s + 1]; i++) {
        if (p + rowLen > data.length) break; const type = w[0] ? rd(w[0]) : 1; const f2 = rd(w[1]); const f3 = rd(w[2]); const num = index[s] + i; if (this.xref.has(num)) continue;
        if (type === 1) this.xref.set(num, { type: 1, off: f2 + this.base, gen: f3 }); else if (type === 2) this.xref.set(num, { type: 2, stm: f2, idx: f3 }); else this.xref.set(num, { type: 0 });
      }
      return d;
    }
    return null;
  }
  /** Parse "N G obj ... endobj" at a byte offset. */
  parseIndirectAt(pos) {
    const lx = new Lexer(this.b, pos); const num = lx.next(); const gen = lx.next(); const kw = lx.next();
    if (typeof num !== 'number' || typeof gen !== 'number' || !(kw instanceof Keyword) || kw.k !== 'obj') return null;
    const value = readObject(lx);
    if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Name) && !(value instanceof PStr) && !(value instanceof Ref)) {
      const save = lx.pos; const s = lx.next();
      if (s instanceof Keyword && s.k === 'stream') {
        let p = lx.pos; if (this.b[p] === 13) p++; if (this.b[p] === 10) p++;
        let len = value.Length; if (len instanceof Ref) { try { len = this.get(len); } catch { len = null; } }
        let end = -1;
        if (typeof len === 'number' && len >= 0 && p + len <= this.b.length) { const lx2 = new Lexer(this.b, p + len); const e = lx2.next(); if (e instanceof Keyword && e.k === 'endstream') end = p + len; }
        if (end < 0) { const e = find(this.b, 'endstream', p); end = e < 0 ? this.b.length : e; if (end > p && this.b[end - 1] === 10) end--; if (end > p && this.b[end - 1] === 13) end--; }
        return { num, gen, value: new PStream(value, this.b.subarray(p, end)) };
      }
      lx.pos = save;
    }
    return { num, gen, value };
  }
  /** Damaged or missing xref: find every "N G obj" in the file, newest wins; recover object streams and the trailer. */
  rebuild() {
    this.rebuilt = true; this.xref = new Map(); this.cache = new Map(); this.objStms = new Map(); const b = this.b;
    const text = latin1(b, 0, b.length); let m;
    const entries = new Map(); const re2 = /(\d{1,10})\s+(\d{1,5})\s+obj\b/g;
    while ((m = re2.exec(text))) entries.set(Number(m[1]), { type: 1, off: m.index, gen: Number(m[2]) });
    this.xref = entries; let trailer = null;
    const tr = /trailer/g; while ((m = tr.exec(text))) { try { const d = readObject(new Lexer(b, m.index + 7)); if (d && d.Root) trailer = trailer ? { ...trailer, ...d } : d; } catch { /* ignore */ } }
    for (const [num, e] of [...entries]) {
      let o = null; try { o = this.parseIndirectAt(e.off); } catch { continue; }
      if (!o || !(o.value instanceof PStream)) { if (o && o.value && o.value.Type instanceof Name && o.value.Type.name === 'Catalog' && !trailer) trailer = { Root: new Ref(num, e.gen) }; continue; }
      const d = o.value.dict;
      if (isName(d.Type, 'XRef') && d.Root && !trailer) trailer = { ...d };
      if (isName(d.Type, 'ObjStm')) { try { const data = this.decodeStream(o.value); const n = d.N; const lx = new Lexer(data); for (let i = 0; i < n; i++) { const on = lx.next(); lx.next(); if (typeof on === 'number' && !(entries.get(on) && entries.get(on).type === 1 && entries.get(on).off > e.off)) this.xref.set(on, { type: 2, stm: num, idx: i }); } } catch { /* ignore */ } }
    }
    if (!trailer) { for (const [num, e] of this.xref) { if (e.type !== 1) continue; try { const o = this.get(new Ref(num, 0)); if (o && o.Type instanceof Name && o.Type.name === 'Catalog') { trailer = { Root: new Ref(num, 0) }; break; } } catch { /* ignore */ } } }
    if (!trailer || !trailer.Root) throw new ImportError('The PDF is damaged and its page structure could not be recovered.');
    this.trailer = trailer; this.warnings.push('The PDF index was damaged; the file was recovered by scanning it. Check that the result is complete.');
  }
  /** Dereference. Never throws for a missing object (returns null). */
  get(x) {
    let depth = 0;
    while (x instanceof Ref) {
      if (++depth > 50) return null; const key = x.num; if (this.cache.has(key)) { x = this.cache.get(key); continue; }
      if (this.resolving.has(key)) return null; this.resolving.add(key);
      let v = null;
      try {
        const e = this.xref.get(key);
        if (e && e.type === 1) { const o = this.parseIndirectAt(e.off); v = o && o.num === key ? o.value : this.fallbackFind(key); }
        else if (e && e.type === 2) v = this.fromObjStm(e.stm, key, e.idx);
      } finally { this.resolving.delete(key); }
      this.cache.set(key, v); x = v;
    }
    return x === undefined ? null : x;
  }
  fallbackFind(num) { const t = new RegExp(`(?:^|[\\r\\n\\s])${num}\\s+\\d+\\s+obj\\b`); const text = latin1(this.b, 0, this.b.length); const m = t.exec(text); return m ? this.parseIndirectAt(m.index + m[0].search(/\d/)).value : null; }
  fromObjStm(stmNum, num, idx) {
    let st = this.objStms.get(stmNum);
    if (!st) {
      const s = this.get(new Ref(stmNum, 0)); if (!(s instanceof PStream)) return null;
      const data = this.decodeStream(s); const n = s.dict.N; const first = s.dict.First; const lx = new Lexer(data); const list = [];
      for (let i = 0; i < n; i++) { const on = lx.next(); const off = lx.next(); if (typeof on !== 'number' || typeof off !== 'number') break; list.push([on, off]); }
      st = { data, first, list }; this.objStms.set(stmNum, st);
    }
    let i = idx; if (!st.list[i] || st.list[i][0] !== num) i = st.list.findIndex((p) => p[0] === num); if (i < 0) return null;
    return readObject(new Lexer(st.data, st.first + st.list[i][1]));
  }
  /** Stream bytes with all (non-image) filters applied. */
  decodeStream(st) {
    let data = st.raw; let filters = this.get(st.dict.Filter) || st.dict.F; let parms = this.get(st.dict.DecodeParms) || st.dict.DP;
    if (filters === null || filters === undefined) return data;
    if (!Array.isArray(filters)) { filters = [filters]; parms = [parms]; } else parms = Array.isArray(parms) ? parms : [];
    for (let i = 0; i < filters.length; i++) {
      const f = this.get(filters[i]); const name = f instanceof Name ? f.name : ''; const p = this.get(parms[i]) || null;
      if (name === 'FlateDecode' || name === 'Fl') { try { data = inflate(data); } catch (e) { if (e instanceof InflateError) throw new ImportError(`A compressed PDF stream is damaged (${e.message}).`); throw e; } data = this.predictor(data, p); }
      else if (name === 'LZWDecode' || name === 'LZW') { data = this.predictor(lzw(data, p && this.get(p.EarlyChange) === 0 ? 0 : 1), p); }
      else if (name === 'ASCII85Decode' || name === 'A85') data = ascii85(data);
      else if (name === 'ASCIIHexDecode' || name === 'AHx') data = asciiHex(data);
      else if (name === 'RunLengthDecode' || name === 'RL') data = runLength(data);
      else if (name === 'Crypt') continue;
      else throw new ImportError(`A PDF stream uses the "${name}" filter, which is not supported.`);
    }
    return data;
  }
  predictor(data, p) {
    if (!p) return data; const pred = this.get(p.Predictor) || 1; if (pred < 2) return data;
    const colors = this.get(p.Colors) || 1; const bpc = this.get(p.BitsPerComponent) || 8; const cols = this.get(p.Columns) || 1; const bpp = Math.max(1, (colors * bpc + 7) >> 3); const rowBytes = (colors * bpc * cols + 7) >> 3;
    if (pred === 2) { // TIFF (8 bit only)
      if (bpc !== 8) return data; const out = data.slice(); for (let r = 0; r + rowBytes <= out.length; r += rowBytes) for (let i = bpp; i < rowBytes; i++) out[r + i] = (out[r + i] + out[r + i - bpp]) & 255; return out;
    }
    const rows = Math.floor(data.length / (rowBytes + 1)); const out = new Uint8Array(rows * rowBytes); let prev = new Uint8Array(rowBytes);
    for (let r = 0; r < rows; r++) {
      const ft = data[r * (rowBytes + 1)]; const src = data.subarray(r * (rowBytes + 1) + 1, (r + 1) * (rowBytes + 1)); const cur = out.subarray(r * rowBytes, (r + 1) * rowBytes);
      for (let i = 0; i < rowBytes; i++) {
        const left = i >= bpp ? cur[i - bpp] : 0; const up = prev[i]; const ul = i >= bpp ? prev[i - bpp] : 0; let v = src[i];
        if (ft === 1) v += left; else if (ft === 2) v += up; else if (ft === 3) v += (left + up) >> 1;
        else if (ft === 4) { const pa = Math.abs(up - ul); const pb = Math.abs(left - ul); const pc = Math.abs(left + up - 2 * ul); v += pa <= pb && pa <= pc ? left : pb <= pc ? up : ul; }
        cur[i] = v & 255;
      }
      prev = cur;
    }
    return out;
  }
  /** Page objects in order, with inherited attributes resolved: [{dict, resources, mediaBox, cropBox, rotate, userUnit}] */
  pages(limit = 20000) {
    const root = this.get(this.trailer.Root); const out = []; const seen = new Set();
    const walk = (node, inh, depth) => {
      if (out.length >= limit || depth > 64) return; const ref = node; node = this.get(node); if (!node || typeof node !== 'object' || Array.isArray(node) || node instanceof PStream) return;
      if (ref instanceof Ref) { if (seen.has(ref.num)) return; seen.add(ref.num); }
      const here = { ...inh }; for (const k of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) if (node[k] !== undefined) here[k] = node[k];
      const kids = this.get(node.Kids);
      if (Array.isArray(kids) && !isName(node.Type, 'Page')) { for (const k of kids) walk(k, here, depth + 1); return; }
      const num = (a) => (Array.isArray(a) ? a.map((v) => this.get(v)) : null); const box = (a) => { const v = num(this.get(a)); return v && v.length >= 4 && v.every(Number.isFinite) ? [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.max(v[0], v[2]), Math.max(v[1], v[3])] : null; };
      out.push({ dict: node, resources: this.get(here.Resources) || Object.create(null), mediaBox: box(here.MediaBox) || [0, 0, 612, 792], cropBox: box(here.CropBox), rotate: ((Number(this.get(here.Rotate)) || 0) % 360 + 360) % 360, userUnit: Number(this.get(node.UserUnit)) > 0 ? Number(this.get(node.UserUnit)) : 1 });
    };
    walk(root.Pages, {}, 0); return out;
  }
  /** Concatenated, decoded content of a page. */
  pageContent(page) {
    let c = this.get(page.dict.Contents); const parts = [];
    for (const s of Array.isArray(c) ? c : [c]) { const st = this.get(s); if (st instanceof PStream) { try { parts.push(this.decodeStream(st)); } catch (e) { if (e instanceof ImportError) this.warnings.push(e.message); else throw e; } } }
    let n = 0; for (const p of parts) n += p.length + 1; const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; out[o++] = 10; } return out;
  }
}

function asciiHex(d) { const out = []; let hi = -1; for (const c of d) { if (c === 62) break; const v = hexVal(c); if (v < 0) continue; if (hi < 0) hi = v; else { out.push(hi * 16 + v); hi = -1; } } if (hi >= 0) out.push(hi * 16); return Uint8Array.from(out); }
function ascii85(d) {
  const out = []; let tuple = []; for (let i = 0; i < d.length; i++) {
    const c = d[i]; if (WS[c]) continue; if (c === 126) break; if (c === 122 && tuple.length === 0) { out.push(0, 0, 0, 0); continue; } if (c < 33 || c > 117) continue; tuple.push(c - 33);
    if (tuple.length === 5) { let v = 0; for (const t of tuple) v = v * 85 + t; out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); tuple = []; }
  }
  if (tuple.length > 1) { const n = tuple.length; while (tuple.length < 5) tuple.push(84); let v = 0; for (const t of tuple) v = v * 85 + t; const b = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]; out.push(...b.slice(0, n - 1)); }
  return Uint8Array.from(out);
}
function runLength(d) { const out = []; let i = 0; while (i < d.length) { const n = d[i++]; if (n === 128) break; if (n < 128) { for (let k = 0; k <= n && i < d.length; k++) out.push(d[i++]); } else { const v = d[i++]; for (let k = 0; k < 257 - n; k++) out.push(v); } } return Uint8Array.from(out); }
function lzw(d, early) {
  const out = []; let table = []; const reset = () => { table = []; for (let i = 0; i < 256; i++) table.push([i]); table.push(null, null); }; reset();
  let bitBuf = 0; let bitCnt = 0; let size = 9; let prev = null; let pos = 0;
  for (;;) {
    while (bitCnt < size && pos < d.length) { bitBuf = (bitBuf << 8) | d[pos++]; bitCnt += 8; }
    if (bitCnt < size) break; const code = (bitBuf >> (bitCnt - size)) & ((1 << size) - 1); bitCnt -= size; bitBuf &= (1 << bitCnt) - 1;
    if (code === 256) { reset(); size = 9; prev = null; continue; } if (code === 257) break;
    let entry; if (code < table.length) entry = table[code]; else if (prev) entry = [...prev, prev[0]]; else break;
    for (const v of entry) out.push(v); if (prev) table.push([...prev, entry[0]]); prev = entry;
    const n = table.length + early; size = n >= 4096 ? 12 : n >= 2048 ? 12 : n >= 1024 ? 11 : n >= 512 ? 10 : 9;
  }
  return Uint8Array.from(out);
}
