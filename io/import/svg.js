/**
 * SVG reader without a DOM (works in a web worker). Supports path (all commands, arcs, relative forms), line,
 * polyline, polygon, rect (rounded), circle, ellipse, g and nested transforms, display:none, and unit detection from
 * width/height + viewBox. Not imported (reported as warnings): text, image, use, clip paths, gradients, CSS classes.
 */
import { ImportError, PathBuilder, svgArcPieces, MM_PER, makeProgress } from './common.js';
import { transformSubpaths } from '../../design/flatten.js';
import { mul } from '../../design/matrix.js';

const MAX_DEPTH = 512;
const SKIP_CONTAINERS = new Set(['defs', 'clippath', 'mask', 'symbol', 'pattern', 'marker', 'metadata', 'title', 'desc', 'style', 'script', 'lineargradient', 'radialgradient', 'filter', 'foreignobject', 'switch']);
const PX_PER = { px: 1, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, pt: 96 / 72, pc: 16 };

const lineAt = (text, pos) => { let n = 1; for (let i = text.indexOf('\n'); i !== -1 && i < pos; i = text.indexOf('\n', i + 1)) n++; return n; };

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) => (s.indexOf('&') === -1 ? s : s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e) => {
  if (e[0] === '#') { const c = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(c) && c > 0 && c < 0x110000 ? String.fromCodePoint(c) : ''; }
  return ENT[e] ?? m; // custom entities are never expanded
}));

/** Read a tag starting at text[i] === '<'. Quotes may contain '>'. */
function readTag(text, i) {
  let j = i + 1; const n = text.length;
  let close = false;
  if (text[j] === '/') { close = true; j++; }
  const nameStart = j;
  while (j < n && !/[\s/>]/.test(text[j])) j++;
  const name = text.slice(nameStart, j);
  const attrs = {};
  let selfClose = false;
  for (;;) {
    while (j < n && /\s/.test(text[j])) j++;
    if (j >= n) return null;
    const c = text[j];
    if (c === '>') { j++; break; }
    if (c === '/') { selfClose = true; j++; continue; }
    const ks = j;
    while (j < n && !/[\s=/>]/.test(text[j])) j++;
    const key = text.slice(ks, j);
    while (j < n && /\s/.test(text[j])) j++;
    if (text[j] === '=') {
      j++;
      while (j < n && /\s/.test(text[j])) j++;
      const q = text[j];
      if (q === '"' || q === "'") {
        const e = text.indexOf(q, j + 1);
        if (e === -1) return null;
        attrs[key] = decode(text.slice(j + 1, e)); j = e + 1;
      } else { const vs = j; while (j < n && !/[\s>]/.test(text[j])) j++; attrs[key] = decode(text.slice(vs, j)); }
    } else if (key) attrs[key] = '';
    else j++;
  }
  return { name, attrs, close, selfClose, end: j };
}

function lengthPx(v, fallback = NaN) {
  if (v === undefined || v === null || v === '') return fallback;
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(px|mm|cm|in|pt|pc|)\s*$/i.exec(v);
  if (!m) return NaN;
  return Number(m[1]) * PX_PER[m[2].toLowerCase() || 'px'];
}

function parseStyle(s) {
  const o = {};
  if (!s) return o;
  for (const part of s.split(';')) { const k = part.indexOf(':'); if (k > 0) o[part.slice(0, k).trim().toLowerCase()] = part.slice(k + 1).trim(); }
  return o;
}

/** transform="..." -> matrix, or null when invalid. */
export function parseTransform(str) {
  let m = [1, 0, 0, 1, 0, 0];
  if (!str || !str.trim()) return m;
  const re = /\s*([a-zA-Z]+)\s*\(([^)]*)\)\s*,?/y;
  let i = 0;
  while (i < str.length) {
    re.lastIndex = i;
    const t = re.exec(str);
    if (!t) return null;
    i = re.lastIndex;
    const a = t[2].trim() === '' ? [] : t[2].split(/[\s,]+/).filter(Boolean).map(Number);
    if (a.some((v) => !Number.isFinite(v))) return null;
    let n;
    switch (t[1]) {
      case 'matrix': if (a.length !== 6) return null; n = a; break;
      case 'translate': if (a.length < 1 || a.length > 2) return null; n = [1, 0, 0, 1, a[0], a[1] || 0]; break;
      case 'scale': if (a.length < 1 || a.length > 2) return null; n = [a[0], 0, 0, a.length === 2 ? a[1] : a[0], 0, 0]; break;
      case 'rotate': {
        if (a.length !== 1 && a.length !== 3) return null;
        const r = (a[0] * Math.PI) / 180; const c = Math.cos(r); const s = Math.sin(r); const cx = a[1] || 0; const cy = a[2] || 0;
        n = [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy]; break;
      }
      case 'skewX': if (a.length !== 1) return null; n = [1, 0, Math.tan((a[0] * Math.PI) / 180), 1, 0, 0]; break;
      case 'skewY': if (a.length !== 1) return null; n = [1, Math.tan((a[0] * Math.PI) / 180), 0, 1, 0, 0]; break;
      default: return null;
    }
    m = mul(m, n);
  }
  return m;
}

const NUM = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const ARGS = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };

/** Parse path data into the builder. Returns an error string (the part before the error is kept) or null. */
export function parsePathData(d, pb) {
  const n = d.length; let i = 0; let cmd = null;
  let cx = 0; let cy = 0; let sx = 0; let sy = 0; let lcx = 0; let lcy = 0; let lastType = '';
  const skip = () => { while (i < n) { const c = d.charCodeAt(i); if (c === 32 || c === 44 || (c >= 9 && c <= 13)) i++; else break; } };
  const num = () => { skip(); NUM.lastIndex = i; const m = NUM.exec(d); if (!m) return NaN; i = NUM.lastIndex; const v = Number(m[0]); return Number.isFinite(v) ? v : NaN; };
  const flag = () => { skip(); const c = d[i]; if (c === '0' || c === '1') { i++; return c === '1'; } return null; };
  const bad = (what) => `invalid path data (${what} near "${d.slice(Math.max(0, i - 8), i + 12).trim()}")`;
  for (;;) {
    skip();
    if (i >= n) return null;
    const ch = d[i];
    if (/[MmLlHhVvCcSsQqTtAaZz]/.test(ch)) { cmd = ch; i++; if (ch === 'Z' || ch === 'z') { pb.close(); cx = sx; cy = sy; lastType = 'z'; continue; } if (!pb.cur && !pb.subpaths.length && cmd.toLowerCase() !== 'm') return 'path data must start with a moveto (M)'; }
    else if (cmd === null) return 'path data must start with a moveto (M)';
    else if (cmd === 'Z' || cmd === 'z') return bad('number after closepath');
    else if (!/[+\-.\d]/.test(ch)) return bad(`unexpected "${ch}"`);
    const lc = cmd.toLowerCase(); const rel = cmd !== cmd.toUpperCase();
    const k = ARGS[lc];
    const a = [];
    if (lc === 'a') {
      const rx = num(); const ry = num(); const rot = num(); const large = flag(); const sweep = flag(); const x = num(); const y = num();
      if ([rx, ry, rot, x, y].some(Number.isNaN) || large === null || sweep === null) return bad('arc arguments');
      a.push(rx, ry, rot, large, sweep, x, y);
    } else for (let q = 0; q < k; q++) { const v = num(); if (Number.isNaN(v)) return bad('missing number'); a.push(v); }
    const ox = rel ? cx : 0; const oy = rel ? cy : 0;
    switch (lc) {
      case 'm': cx = a[0] + ox; cy = a[1] + oy; sx = cx; sy = cy; pb.moveTo(cx, cy); cmd = rel ? 'l' : 'L'; lastType = 'm'; break;
      case 'l': cx = a[0] + ox; cy = a[1] + oy; pb.lineTo(cx, cy); lastType = 'l'; break;
      case 'h': cx = a[0] + ox; pb.lineTo(cx, cy); lastType = 'l'; break;
      case 'v': cy = a[0] + (rel ? cy : 0); pb.lineTo(cx, cy); lastType = 'l'; break;
      case 'c': { const x1 = a[0] + ox; const y1 = a[1] + oy; const x2 = a[2] + ox; const y2 = a[3] + oy; cx = a[4] + ox; cy = a[5] + oy; pb.cubicTo(x1, y1, x2, y2, cx, cy); lcx = x2; lcy = y2; lastType = 'c'; break; }
      case 's': { const x1 = lastType === 'c' ? 2 * cx - lcx : cx; const y1 = lastType === 'c' ? 2 * cy - lcy : cy; const x2 = a[0] + ox; const y2 = a[1] + oy; cx = a[2] + ox; cy = a[3] + oy; pb.cubicTo(x1, y1, x2, y2, cx, cy); lcx = x2; lcy = y2; lastType = 'c'; break; }
      case 'q': { const qx = a[0] + ox; const qy = a[1] + oy; cx = a[2] + ox; cy = a[3] + oy; pb.quadTo(qx, qy, cx, cy); lcx = qx; lcy = qy; lastType = 'q'; break; }
      case 't': { const qx = lastType === 'q' ? 2 * cx - lcx : cx; const qy = lastType === 'q' ? 2 * cy - lcy : cy; cx = a[0] + ox; cy = a[1] + oy; pb.quadTo(qx, qy, cx, cy); lcx = qx; lcy = qy; lastType = 'q'; break; }
      case 'a': {
        const x = a[5] + ox; const y = a[6] + oy;
        const pcs = svgArcPieces(cx, cy, a[0], a[1], a[2], a[3], a[4], x, y);
        if (pcs) pb.pieces(pcs); else pb.lineTo(x, y);
        cx = x; cy = y; lastType = 'a'; break;
      }
      default: return bad('command');
    }
  }
}

function pointsList(str) {
  const a = (str || '').trim().split(/[\s,]+/).filter(Boolean).map(Number);
  if (a.some((v) => !Number.isFinite(v))) return null;
  return a;
}

/** Shape element -> subpaths in its own coordinates, or {error}. */
function elementPath(tag, at) {
  const pb = new PathBuilder();
  const L = (k, d = 0) => lengthPx(at[k], d);
  switch (tag) {
    case 'path': { const err = parsePathData(at.d || '', pb); return { subpaths: pb.done(), error: err }; }
    case 'line': pb.moveTo(L('x1'), L('y1')); pb.lineTo(L('x2'), L('y2')); return { subpaths: pb.done() };
    case 'polyline': case 'polygon': {
      const a = pointsList(at.points);
      if (!a) return { subpaths: [], error: 'invalid points list' };
      for (let i = 0; i + 1 < a.length; i += 2) { if (i === 0) pb.moveTo(a[0], a[1]); else pb.lineTo(a[i], a[i + 1]); }
      if (tag === 'polygon') pb.close();
      return { subpaths: pb.done(), error: a.length % 2 ? 'odd number of coordinates in points (last value ignored)' : null };
    }
    case 'rect': {
      const x = L('x'); const y = L('y'); const w = L('width'); const h = L('height');
      if (!(w > 0) || !(h > 0)) return { subpaths: [] };
      let rx = lengthPx(at.rx, NaN); let ry = lengthPx(at.ry, NaN);
      if (Number.isNaN(rx) && Number.isNaN(ry)) { rx = 0; ry = 0; } else if (Number.isNaN(rx)) rx = ry; else if (Number.isNaN(ry)) ry = rx;
      rx = Math.min(Math.abs(rx), w / 2); ry = Math.min(Math.abs(ry), h / 2);
      const d = rx > 0 && ry > 0
        ? `M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`
        : `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
      parsePathData(d, pb); return { subpaths: pb.done() };
    }
    case 'circle': case 'ellipse': {
      const cx = L('cx'); const cy = L('cy');
      const rx = tag === 'circle' ? L('r') : L('rx'); const ry = tag === 'circle' ? rx : L('ry');
      if (!(rx > 0) || !(ry > 0)) return { subpaths: [] };
      parsePathData(`M${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}Z`, pb); return { subpaths: pb.done() };
    }
    default: return { subpaths: [] };
  }
}

/**
 * @returns raw import data (coordinates in SVG user units, y up) for io/import/common.finishImport
 */
export function parseSvg(text, options = {}, onProgress = () => {}) {
  if (typeof text !== 'string') throw new ImportError('The SVG data could not be read as text.');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (text.trim() === '') throw new ImportError('The file is empty.');
  if (text.indexOf('<svg') === -1) throw new ImportError('This does not look like an SVG file (no <svg> element found). If it is a DXF or an image, check the file type.');
  const warnings = []; const warnOnce = new Set();
  const warn = (m) => { if (!warnOnce.has(m)) { warnOnce.add(m); warnings.push(m); } };
  const counts = { text: 0, image: 0, use: 0 };
  const stats = { elements: 0 };
  const items = [];
  const stack = [];
  const progress = makeProgress(onProgress, text.length);
  let root = null; let pos = 0; let rootVb = null; let seq = 0;
  const n = text.length;

  while (pos < n) {
    const lt = text.indexOf('<', pos);
    if (lt === -1) break;
    progress(lt);
    if (text.startsWith('<!--', lt)) { const e = text.indexOf('-->', lt + 4); if (e === -1) throw new ImportError(`Malformed SVG: a comment starting on line ${lineAt(text, lt)} is never closed.`); pos = e + 3; continue; }
    if (text.startsWith('<![CDATA[', lt)) { const e = text.indexOf(']]>', lt); if (e === -1) throw new ImportError(`Malformed SVG: a CDATA block on line ${lineAt(text, lt)} is never closed.`); pos = e + 3; continue; }
    if (text.startsWith('<?', lt)) { const e = text.indexOf('?>', lt); if (e === -1) throw new ImportError(`Malformed SVG: the XML declaration on line ${lineAt(text, lt)} is never closed.`); pos = e + 2; continue; }
    if (text.startsWith('<!', lt)) {
      let e = text.indexOf('>', lt); const br = text.indexOf('[', lt);
      if (br !== -1 && br < e) { const e2 = text.indexOf(']', br); e = e2 === -1 ? -1 : text.indexOf('>', e2); }
      if (e === -1) throw new ImportError(`Malformed SVG: the declaration on line ${lineAt(text, lt)} is never closed.`);
      pos = e + 1; continue;
    }
    const tag = readTag(text, lt);
    if (!tag || !tag.name) throw new ImportError(`Malformed SVG: the tag on line ${lineAt(text, lt)} is incomplete${tag ? '' : ' (the file looks truncated)'}.`);
    pos = tag.end;
    const name = tag.name.replace(/^.*:/, '').toLowerCase();
    if (tag.close) {
      const top = stack.pop();
      if (!top) throw new ImportError(`Malformed SVG: unexpected closing tag </${tag.name}> on line ${lineAt(text, lt)}.`);
      if (top.name !== name) throw new ImportError(`Malformed SVG: </${tag.name}> on line ${lineAt(text, lt)} does not match the open <${top.rawName}>.`);
      continue;
    }
    if (stack.length >= MAX_DEPTH) throw new ImportError(`Malformed SVG: elements are nested more than ${MAX_DEPTH} levels deep.`);
    const parent = stack[stack.length - 1];
    const at = tag.attrs;
    const style = at.style ? parseStyle(at.style) : null;
    const hidden = (style && style.display === 'none') || at.display === 'none';
    const rec = { name, rawName: tag.name, matrix: parent ? parent.matrix : [1, 0, 0, 1, 0, 0], skip: parent ? parent.skip : false, fillRule: parent ? parent.fillRule : 'nonzero', groupName: parent ? parent.groupName : '' };
    if (!root) {
      if (name !== 'svg') throw new ImportError(`This is not an SVG file: the first element is <${tag.name}>, not <svg>.`);
      root = rec;
      let vb = null;
      if (at.viewBox !== undefined) {
        const a = pointsList(at.viewBox);
        if (!a || a.length !== 4 || !(a[2] > 0) || !(a[3] > 0)) warn('The viewBox attribute is invalid and was ignored.'); else vb = a;
      }
      const wm = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([a-z%]*)\s*$/i.exec(at.width || '');
      const hm = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([a-z%]*)\s*$/i.exec(at.height || '');
      const physical = (m) => (m && PX_PER[(m[2] || 'px').toLowerCase()] && Number(m[1]) > 0 ? { value: Number(m[1]), unit: (m[2] || 'px').toLowerCase() } : null);
      const w = physical(wm); const h = physical(hm);
      let mmPerUnit = null; let how = 'assumed'; let label = 'px';
      if (vb) {
        if (w && w.unit !== 'px') { mmPerUnit = (w.value * MM_PER[w.unit]) / vb[2]; how = 'width attribute'; label = w.unit; }
        else if (h && h.unit !== 'px') { mmPerUnit = (h.value * MM_PER[h.unit]) / vb[3]; how = 'height attribute'; label = h.unit; }
        else if (w && h) { mmPerUnit = (w.value * MM_PER.px) / vb[2]; how = 'width in pixels'; label = 'px'; }
        else { mmPerUnit = MM_PER.px; how = 'no size given: assuming 96 pixels per inch'; }
      } else { mmPerUnit = MM_PER.px; how = w && w.unit === 'px' ? 'pixels' : 'no viewBox: assuming 96 pixels per inch'; }
      rootVb = vb || (w && h ? [0, 0, w.value * PX_PER[w.unit], h.value * PX_PER[h.unit]] : null);
      root.mmPerUnit = mmPerUnit; root.how = how; root.label = label;
    } else if (hidden || SKIP_CONTAINERS.has(name)) rec.skip = true;
    else if (name === 'svg' && !tag.close) warn('Nested <svg> elements were treated as plain groups.');

    if (parent || root === rec) {
      if (at.transform && root !== rec) {
        const t = parseTransform(at.transform);
        if (!t) { warn(`An invalid transform ("${at.transform.slice(0, 40)}") was ignored on <${tag.name}>.`); } else rec.matrix = mul(rec.matrix, t);
      }
      const fr = (style && style['fill-rule']) || at['fill-rule'];
      if (fr === 'evenodd' || fr === 'nonzero') rec.fillRule = fr;
      if (name === 'g' && (at.id || at['data-name'])) rec.groupName = at['data-name'] || at.id;
    }

    // drawable?
    if (!rec.skip && root !== rec) {
      if (name === 'text' || name === 'tspan') { if (name === 'text') counts.text++; }
      else if (name === 'image') counts.image++;
      else if (name === 'use') counts.use++;
      else if (['path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse'].includes(name)) {
        stats.elements++;
        const r = elementPath(name, at);
        const label = at.id ? `<${name} id="${at.id}">` : `<${name}> on line ${lineAt(text, lt)}`;
        if (r.error) warn(`${label}: ${r.error}.`);
        if (r.subpaths.length) {
          seq++;
          items.push({ name: at['data-name'] || at.id || `${name === 'polygon' ? 'Polygon' : name[0].toUpperCase() + name.slice(1)} ${seq}`, groupName: rec.groupName, fill: rec.fillRule, subpaths: transformSubpaths(rec.matrix, r.subpaths) });
        }
      }
    }
    if (!tag.selfClose) stack.push(rec);
  }
  if (stack.length) throw new ImportError(`Unexpected end of file: <${stack[stack.length - 1].rawName}> is never closed. The file may be truncated or damaged.`);
  if (!root) throw new ImportError('No <svg> element found.');
  if (counts.text) warn(`${counts.text} text object(s) were skipped. Convert text to paths in your drawing program first (Inkscape: Path > Object to Path).`);
  if (counts.image) warn(`${counts.image} embedded image(s) were skipped. Use Import > Trace bitmap for images.`);
  if (counts.use) warn(`${counts.use} <use> clone(s) were skipped. Unlink or ungroup clones in your drawing program first.`);

  // flip y (SVG is y-down) about the page height; without a page height use the content's own extent
  let flipH;
  let vbx = 0; let vby = 0;
  if (rootVb) { vbx = rootVb[0]; vby = rootVb[1]; flipH = rootVb[1] + rootVb[3]; }
  else {
    let lo = Infinity; let hi = -Infinity;
    for (const it of items) for (const sp of it.subpaths) for (const nd of sp.nodes) { if (nd.y < lo) lo = nd.y; if (nd.y > hi) hi = nd.y; }
    flipH = Number.isFinite(lo) ? lo + hi : 0;
  }
  const flip = [1, 0, 0, -1, -vbx, flipH];
  for (const it of items) it.subpaths = transformSubpaths(flip, it.subpaths);
  const originAttr = pointsList(root ? text.slice(text.indexOf('<svg'), text.indexOf('>', text.indexOf('<svg')) + 1).match(/data-cam-origin\s*=\s*"([^"]*)"/)?.[1] : '');
  const result = { items, mmPerUnit: root.mmPerUnit, unitsHow: root.how, unitsLabel: root.label, warnings, stats: { ...stats, format: 'svg', skippedText: counts.text, skippedImages: counts.image, skippedUse: counts.use }, defaultGrouping: 'element' };
  if (originAttr && originAttr.length === 2) result.originMm = { x: originAttr[0], y: originAttr[1] };
  return result;
}
