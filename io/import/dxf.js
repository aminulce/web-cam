/**
 * ASCII DXF reader (worker-safe). Entities: LINE, CIRCLE, ARC, ELLIPSE, LWPOLYLINE and 2D POLYLINE (with bulges),
 * SPLINE (cubic/quadratic B-splines become exact Bezier segments; other splines are sampled), INSERT of BLOCKs
 * (nested, scaled, rotated, arrayed). Units come from $INSUNITS. Other entities are counted and reported.
 */
import { ImportError, PathBuilder, arcPieces, makeProgress } from './common.js';
import { transformSubpaths } from '../../design/flatten.js';
import { compose, translate, rotate, scale } from '../../design/matrix.js';

const INSUNITS = { 1: 'in', 2: 'ft', 3: 'mi', 4: 'mm', 5: 'cm', 6: 'm', 7: 'km', 9: 'mil', 10: 'yd', 13: 'um', 14: 'dm' };
const IGNORED = new Set(['TEXT', 'MTEXT', 'HATCH', 'DIMENSION', 'POINT', 'SOLID', 'TRACE', '3DFACE', 'IMAGE', 'LEADER', 'MLEADER', 'ATTRIB', 'ATTDEF', 'VIEWPORT', 'RAY', 'XLINE', '3DSOLID', 'BODY', 'REGION', 'MESH', 'OLE2FRAME', 'WIPEOUT', 'TOLERANCE', 'SHAPE', 'MLINE', 'ACAD_PROXY_ENTITY', 'UNDERLAY', 'PDFUNDERLAY', 'LIGHT', 'SURFACE']);
const MAX_INSERT_DEPTH = 8;
const MAX_INSERT_COPIES = 10000;
const TWO_PI = Math.PI * 2;
const DEG = Math.PI / 180;

/** Cubic pieces for the arc a bulge value describes between p0 and p1, or null for a straight segment. */
export function bulgePieces(x0, y0, x1, y1, bulge) {
  if (!Number.isFinite(bulge) || Math.abs(bulge) < 1e-12) return null;
  const dx = x1 - x0; const dy = y1 - y0; const c = Math.hypot(dx, dy);
  if (c < 1e-12) return null;
  const theta = 4 * Math.atan(bulge);
  const half = theta / 2;
  const off = c / 2 / Math.tan(half);
  const cx = (x0 + x1) / 2 + (-dy / c) * off; const cy = (y0 + y1) / 2 + (dx / c) * off;
  const r = Math.hypot(x0 - cx, y0 - cy);
  const pcs = arcPieces(cx, cy, r, r, 0, Math.atan2(y0 - cy, x0 - cx), theta);
  const last = pcs[pcs.length - 1]; last.x = x1; last.y = y1; // land exactly on the end vertex
  return pcs;
}

function sampleSpline(p, U, P, W, perSpan = 16) {
  const n = P.length - 1;
  const lo = U[p]; const hi = U[n + 1];
  const eval1 = (u) => {
    let k = p; while (k < n && u >= U[k + 1]) k++;
    const d = []; for (let j = 0; j <= p; j++) { const w = W ? W[k - p + j] : 1; d.push([P[k - p + j][0] * w, P[k - p + j][1] * w, w]); }
    for (let r = 1; r <= p; r++) for (let j = p; j >= r; j--) {
      const den = U[k + 1 + j - r] - U[k - p + j]; const al = den === 0 ? 0 : (u - U[k - p + j]) / den;
      d[j] = [(1 - al) * d[j - 1][0] + al * d[j][0], (1 - al) * d[j - 1][1] + al * d[j][1], (1 - al) * d[j - 1][2] + al * d[j][2]];
    }
    return [d[p][0] / d[p][2], d[p][1] / d[p][2]];
  };
  const out = [];
  for (let k = p; k <= n; k++) {
    if (!(U[k + 1] > U[k])) continue;
    for (let s = 0; s < perSpan; s++) out.push(eval1(U[k] + ((U[k + 1] - U[k]) * s) / perSpan));
  }
  out.push(eval1(hi - (hi - lo) * 1e-12));
  out[out.length - 1] = eval1(hi) ;
  return out;
}

/** Piegl & Tiller A5.6: clamped B-spline -> Bezier segments (arrays of p+1 points). */
export function bezierSegments(p, U, P) {
  const n = P.length - 1; const m = n + p + 1;
  const segs = [];
  let a = p; let b = p + 1;
  let cur = []; for (let i = 0; i <= p; i++) cur[i] = P[i];
  const alphas = new Array(p);
  while (b < m) {
    const i0 = b;
    while (b < m && U[b + 1] === U[b]) b++;
    const mult = b - i0 + 1;
    let next = null;
    if (mult < p) {
      const numer = U[b] - U[a];
      for (let j = p; j > mult; j--) alphas[j - mult - 1] = numer / (U[a + j] - U[a]);
      const r = p - mult;
      next = new Array(p + 1);
      cur = cur.slice();
      for (let j = 1; j <= r; j++) {
        const save = r - j; const s = mult + j;
        for (let k = p; k >= s; k--) { const al = alphas[k - s]; cur[k] = [al * cur[k][0] + (1 - al) * cur[k - 1][0], al * cur[k][1] + (1 - al) * cur[k - 1][1]]; }
        if (b < m) next[save] = cur[p];
      }
    }
    segs.push(cur);
    if (b < m) {
      if (!next) next = new Array(p + 1);
      for (let i = p - mult; i <= p; i++) next[i] = P[b - p + i];
      cur = next; a = b; b++;
    }
  }
  return segs;
}

function splinePaths(e, warn) {
  const { codes } = e;
  const flags = Number(e.get(70) || 0);
  const degree = Number(e.get(71) || 3);
  const knots = []; const weights = []; const ctrl = []; const fit = [];
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i][0]; const v = codes[i][1];
    if (c === 40) knots.push(Number(v));
    else if (c === 41) weights.push(Number(v));
    else if (c === 10) ctrl.push([Number(v), Number((codes[i + 1] && codes[i + 1][0] === 20) ? codes[i + 1][1] : NaN)]);
    else if (c === 11) fit.push([Number(v), Number((codes[i + 1] && codes[i + 1][0] === 21) ? codes[i + 1][1] : NaN)]);
  }
  const bad = (pts) => pts.some((q) => !Number.isFinite(q[0]) || !Number.isFinite(q[1]));
  const closed = (flags & 1) === 1;
  const pb = new PathBuilder();
  if (ctrl.length >= 2) {
    if (bad(ctrl) || knots.some((k) => !Number.isFinite(k))) throw new Error('has non-numeric control points or knots');
    if (!(degree >= 1 && degree <= 25) || degree >= ctrl.length) throw new Error(`has an unusable degree (${degree}) for ${ctrl.length} control points`);
    if (knots.length !== ctrl.length + degree + 1) throw new Error(`has ${knots.length} knots but needs ${ctrl.length + degree + 1}`);
    for (let i = 1; i < knots.length; i++) if (knots[i] < knots[i - 1]) throw new Error('has knots that are not in ascending order');
    const rational = weights.length === ctrl.length && weights.some((w) => Math.abs(w - weights[0]) > 1e-12);
    const clamped = knots.slice(0, degree + 1).every((k) => k === knots[0]) && knots.slice(-degree - 1).every((k) => k === knots[knots.length - 1]);
    if (degree === 1) { ctrl.forEach((q, i) => (i ? pb.lineTo(q[0], q[1]) : pb.moveTo(q[0], q[1]))); }
    else if ((degree === 2 || degree === 3) && clamped && !rational) {
      const segs = bezierSegments(degree, knots, ctrl);
      pb.moveTo(segs[0][0][0], segs[0][0][1]);
      for (const s of segs) {
        if (degree === 3) pb.cubicTo(s[1][0], s[1][1], s[2][0], s[2][1], s[3][0], s[3][1]);
        else pb.quadTo(s[1][0], s[1][1], s[2][0], s[2][1]);
      }
    } else {
      const pts = sampleSpline(degree, knots, ctrl, rational ? weights : null, rational ? 24 : 16);
      pts.forEach((q, i) => (i ? pb.lineTo(q[0], q[1]) : pb.moveTo(q[0], q[1])));
      warn(rational ? 'A rational spline was approximated by line segments.' : 'A spline that is not a clamped cubic or quadratic was approximated by line segments.');
    }
  } else if (fit.length >= 2) {
    if (bad(fit)) throw new Error('has non-numeric fit points');
    const n = fit.length;
    const P = (i) => (closed ? fit[((i % n) + n) % n] : fit[Math.min(n - 1, Math.max(0, i))]);
    pb.moveTo(fit[0][0], fit[0][1]);
    const segs = closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const a = P(i); const b = P(i + 1); const pm = P(i - 1); const pn = P(i + 2);
      pb.cubicTo(a[0] + (b[0] - pm[0]) / 6, a[1] + (b[1] - pm[1]) / 6, b[0] - (pn[0] - a[0]) / 6, b[1] - (pn[1] - a[1]) / 6, b[0], b[1]);
    }
  } else throw new Error('has no control or fit points');
  if (closed) pb.close();
  else {
    // a spline whose ends coincide is closed in practice
    const sp = pb.subpaths.length ? pb.subpaths[0] : pb.cur;
    if (sp && sp.nodes.length > 3) { const f = sp.nodes[0]; const l = sp.nodes[sp.nodes.length - 1]; if (Math.hypot(f.x - l.x, f.y - l.y) < 1e-9) pb.close(); }
  }
  return pb.done();
}

/** Group-code view of one entity. */
function makeEntity(type, codes, line) {
  const first = new Map();
  for (const [c, v] of codes) if (!first.has(c)) first.set(c, v);
  return { type, codes, line, vertices: null, get: (c) => first.get(c), num: (c, d) => { const v = first.get(c); if (v === undefined) return d; const x = Number(v); return x; } };
}

function entityToPaths(e, warn, ctx) {
  const N = (c, d) => { const v = e.num(c, d); if (Number.isNaN(v)) throw new Error(`has a non-numeric value for group code ${c}`); return v; };
  const nz = e.num(230, 0);
  const mirror = nz < 0;
  if ((Math.abs(e.num(210, 0)) > 1e-9 || Math.abs(e.num(220, 0)) > 1e-9) && !ctx.tiltWarned) { ctx.tiltWarned = true; warn('Some entities lie in tilted planes; they were flattened onto the drawing plane.'); }
  const pb = new PathBuilder();
  switch (e.type) {
    case 'LINE': pb.moveTo(N(10), N(20)); pb.lineTo(N(11), N(21)); break;
    case 'CIRCLE': { const cx = N(10); const cy = N(20); const r = N(40); if (!(r > 0)) return []; pb.moveTo(cx + r, cy); pb.pieces(arcPieces(cx, cy, r, r, 0, 0, TWO_PI)); pb.close(); break; }
    case 'ARC': {
      const cx = N(10); const cy = N(20); const r = N(40); const a0 = N(50, 0); const a1 = N(51, 360);
      if (!(r > 0)) return [];
      let sweep = (((a1 - a0) % 360) + 360) % 360; if (sweep === 0) sweep = 360;
      const t0 = a0 * DEG;
      pb.moveTo(cx + r * Math.cos(t0), cy + r * Math.sin(t0));
      pb.pieces(arcPieces(cx, cy, r, r, 0, t0, sweep * DEG));
      if (sweep === 360) pb.close();
      break;
    }
    case 'ELLIPSE': {
      const cx = N(10); const cy = N(20); const mx = N(11); const my = N(21); const ratio = N(40, 1);
      const rx = Math.hypot(mx, my); const ry = rx * ratio;
      if (!(rx > 0) || !(ry > 0)) return [];
      const phi = Math.atan2(my, mx); const t0 = N(41, 0); const t1 = N(42, TWO_PI);
      let sweep = (((t1 - t0) % TWO_PI) + TWO_PI) % TWO_PI; if (sweep < 1e-12) sweep = TWO_PI;
      const c = Math.cos(phi); const s = Math.sin(phi);
      pb.moveTo(cx + c * rx * Math.cos(t0) - s * ry * Math.sin(t0), cy + s * rx * Math.cos(t0) + c * ry * Math.sin(t0));
      pb.pieces(arcPieces(cx, cy, rx, ry, phi, t0, sweep));
      if (sweep >= TWO_PI - 1e-9) pb.close();
      break;
    }
    case 'LWPOLYLINE': {
      const flags = e.num(70, 0); const vs = [];
      for (const [c, v] of e.codes) {
        if (c === 10) vs.push({ x: Number(v), y: NaN, b: 0 });
        else if (c === 20 && vs.length) vs[vs.length - 1].y = Number(v);
        else if (c === 42 && vs.length) vs[vs.length - 1].b = Number(v);
      }
      polyline(pb, vs, (flags & 1) === 1);
      break;
    }
    case 'POLYLINE': {
      const flags = e.num(70, 0);
      if (flags & (16 | 64)) throw new Error('is a mesh, which cannot be imported');
      const vs = (e.vertices || []).filter((v) => !(v.num(70, 0) & 16)).map((v) => ({ x: v.num(10, NaN), y: v.num(20, NaN), b: v.num(42, 0) }));
      polyline(pb, vs, (flags & 1) === 1);
      break;
    }
    case 'SPLINE': return splinePaths(e, (m) => warn(m));
    default: return [];
  }
  const out = pb.done();
  return mirror ? transformSubpaths([-1, 0, 0, 1, 0, 0], out) : out;
}

function polyline(pb, vs, closed) {
  if (vs.length < 2) throw new Error('has fewer than two vertices');
  if (vs.some((v) => !Number.isFinite(v.x) || !Number.isFinite(v.y))) throw new Error('has a vertex with a missing or non-numeric coordinate');
  pb.moveTo(vs[0].x, vs[0].y);
  const seg = (a, b) => { const p = bulgePieces(a.x, a.y, b.x, b.y, a.b); if (p) pb.pieces(p); else pb.lineTo(b.x, b.y); };
  for (let i = 0; i + 1 < vs.length; i++) seg(vs[i], vs[i + 1]);
  if (closed) { seg(vs[vs.length - 1], vs[0]); pb.close(); }
}

/**
 * @returns raw import data for io/import/common.finishImport
 */
export function parseDxf(text, options = {}, onProgress = () => {}) {
  if (typeof text !== 'string') throw new ImportError('The DXF data could not be read as text.');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (text.trim() === '') throw new ImportError('The file is empty.');
  if (text.startsWith('AutoCAD Binary DXF')) throw new ImportError('This is a binary DXF file. Save it as an ASCII DXF (in most CAD programs: Save As > DXF > ASCII, or an older version such as R12 or 2000) and import that.');
  const lines = text.split(/\r\n|\n|\r/);
  const warnings = []; const warnSeen = new Set();
  const warn = (m) => { if (!warnSeen.has(m)) { warnSeen.add(m); warnings.push(m); } };
  const total = lines.length;
  const progress = makeProgress(onProgress, total);
  let p = 0;
  const bad = (what) => new ImportError(`This does not look like a valid ASCII DXF file: ${what} (line ${p + 1}).`);
  const readCode = () => {
    while (p < total && lines[p].trim() === '' && p + 1 >= total) p++;
    if (p >= total) return null;
    const c = lines[p].trim();
    if (!/^-?\d{1,4}$/.test(c)) throw bad(`expected a numeric group code but found "${c.slice(0, 30)}"`);
    return Number(c);
  };
  // Read the next code/value pair, or null at the end.
  const pair = () => {
    const c = readCode();
    if (c === null) return null;
    if (p + 1 >= total) { warn('The file ends in the middle of a data pair (it may be truncated).'); p = total; return null; }
    const v = lines[p + 1].trim();
    const at = p; p += 2;
    return [c, v, at + 1];
  };

  // ---- sections
  const header = {}; const blocks = new Map(); const entitiesTop = [];
  let sawSection = false; let sawEof = false;
  let cur = pair();
  if (!cur || (cur[0] !== 0 && cur[0] !== 999)) throw new ImportError('This does not look like a DXF file (it does not start with a "0 / SECTION" pair). If it is an SVG or an image, check the file type.');
  const nextEntity = () => { // reads one entity starting at `cur` (code 0), leaves cur on the next code 0
    const type = cur[1].toUpperCase(); const line = cur[2]; const codes = [];
    for (;;) {
      cur = pair();
      if (cur === null || cur[0] === 0) break;
      codes.push([cur[0], cur[1]]);
    }
    return makeEntity(type, codes, line);
  };
  const readEntityList = (stopTypes) => {
    const list = [];
    while (cur !== null && !(cur[0] === 0 && stopTypes.includes(cur[1].toUpperCase()))) {
      if (cur[0] !== 0) { cur = pair(); continue; }
      const e = nextEntity();
      if (e.type === 'VERTEX' || e.type === 'SEQEND') {
        const owner = list[list.length - 1];
        if (owner && owner.type === 'POLYLINE' && e.type === 'VERTEX') (owner.vertices ||= []).push(e);
        continue;
      }
      list.push(e);
      progress(p);
    }
    return list;
  };
  while (cur !== null) {
    if (cur[0] === 999) { cur = pair(); continue; }
    if (cur[0] === 0 && cur[1].toUpperCase() === 'EOF') { sawEof = true; break; }
    if (!(cur[0] === 0 && cur[1].toUpperCase() === 'SECTION')) { cur = pair(); continue; }
    const nm = pair();
    if (!nm || nm[0] !== 2) throw bad('a SECTION has no name');
    sawSection = true;
    const name = nm[1].toUpperCase();
    cur = pair();
    if (name === 'HEADER') {
      let key = null;
      while (cur !== null && !(cur[0] === 0 && cur[1].toUpperCase() === 'ENDSEC')) {
        if (cur[0] === 9) { key = cur[1]; if (!(key in header)) header[key] = null; } else if (key && header[key] === null) header[key] = cur[1];
        cur = pair();
      }
    } else if (name === 'BLOCKS') {
      while (cur !== null && !(cur[0] === 0 && cur[1].toUpperCase() === 'ENDSEC')) {
        if (cur[0] === 0 && cur[1].toUpperCase() === 'BLOCK') {
          const b = nextEntity();
          const ents = readEntityList(['ENDBLK', 'ENDSEC']);
          if (cur && cur[0] === 0 && cur[1].toUpperCase() === 'ENDBLK') cur = (nextEntity(), cur);
          blocks.set(b.get(2) || '', { base: { x: b.num(10, 0), y: b.num(20, 0) }, entities: ents, layer: b.get(8) || '0' });
        } else cur = pair();
      }
    } else if (name === 'ENTITIES') {
      entitiesTop.push(...readEntityList(['ENDSEC']));
    } else {
      while (cur !== null && !(cur[0] === 0 && cur[1].toUpperCase() === 'ENDSEC')) cur = pair();
    }
    if (cur === null) { warn(`The ${name} section is not closed (the file may be truncated).`); break; }
    cur = pair(); // past ENDSEC
  }
  if (!sawSection) throw new ImportError('This does not look like a DXF file (no SECTION found).');
  if (!sawEof) warn('The file does not end with an EOF marker (it may be truncated).');

  // ---- units
  const ins = header.$INSUNITS !== undefined && header.$INSUNITS !== null ? Number(header.$INSUNITS) : NaN;
  let unit = null; let how = 'the file does not say what units it uses; assuming the job units';
  if (Number.isFinite(ins) && INSUNITS[ins]) { unit = INSUNITS[ins]; how = '$INSUNITS in the file header'; }
  else if (Number.isFinite(ins) && ins !== 0) how = `unsupported unit code ${ins}; assuming the job units`;

  // ---- entities -> items
  const items = []; const counts = {}; const ignored = {}; let seq = 0;
  const ctx = { tiltWarned: false };
  const emitEntities = (list, matrix, layerOverride, depth, stack) => {
    for (const e of list) {
      const layer = e.get(8) || '0';
      const useLayer = layerOverride && layer === '0' ? layerOverride : layer;
      if (e.type === 'INSERT') {
        const name = e.get(2) || '';
        const blk = blocks.get(name);
        if (!blk) { warn(`A block "${name}" is used but not defined; it was skipped.`); continue; }
        if (depth >= MAX_INSERT_DEPTH || stack.includes(name)) { warn(`Blocks are nested too deeply or refer to themselves ("${name}"); some geometry was skipped.`); continue; }
        const sx = e.num(41, 1); const sy = e.num(42, 1); const rot = e.num(50, 0) * DEG;
        const cols = Math.max(1, Math.floor(e.num(70, 1))); const rows = Math.max(1, Math.floor(e.num(71, 1)));
        const dx = e.num(44, 0); const dy = e.num(45, 0);
        const ix = e.num(10, 0); const iy = e.num(20, 0);
        if (![sx, sy, rot, ix, iy, dx, dy].every(Number.isFinite) || sx === 0 || sy === 0) { warn(`An INSERT of "${name}" has invalid numbers and was skipped.`); continue; }
        let copies = cols * rows;
        if (copies > MAX_INSERT_COPIES) { warn(`An array of "${name}" has ${copies} copies; only the first ${MAX_INSERT_COPIES} were imported.`); copies = MAX_INSERT_COPIES; }
        counts.INSERT = (counts.INSERT || 0) + 1;
        for (let k = 0; k < copies; k++) {
          const c = k % cols; const r = Math.floor(k / cols);
          const ox = ix + Math.cos(rot) * c * dx - Math.sin(rot) * r * dy; const oy = iy + Math.sin(rot) * c * dx + Math.cos(rot) * r * dy;
          const m = compose(matrix, translate(ox, oy), rotate(rot, 0, 0), scale(sx, sy, 0, 0), translate(-blk.base.x, -blk.base.y));
          emitEntities(blk.entities, m, useLayer, depth + 1, [...stack, name]);
        }
        continue;
      }
      if (IGNORED.has(e.type)) { ignored[e.type] = (ignored[e.type] || 0) + 1; continue; }
      if (!['LINE', 'CIRCLE', 'ARC', 'ELLIPSE', 'LWPOLYLINE', 'POLYLINE', 'SPLINE'].includes(e.type)) { ignored[e.type] = (ignored[e.type] || 0) + 1; continue; }
      counts[e.type] = (counts[e.type] || 0) + 1;
      let sps;
      try { sps = entityToPaths(e, warn, ctx); } catch (err) { warn(`${e.type} on line ${e.line} ${err.message}; it was skipped.`); continue; }
      if (!sps.length) continue;
      seq++;
      items.push({ name: `${e.type[0]}${e.type.slice(1).toLowerCase()} ${seq}`, layer: useLayer, subpaths: matrix === IDENT ? sps : transformSubpaths(matrix, sps) });
    }
  };
  const IDENT = [1, 0, 0, 1, 0, 0];
  emitEntities(entitiesTop, IDENT, null, 0, []);
  const ig = Object.entries(ignored);
  if (ig.length) warn(`Skipped unsupported objects: ${ig.map(([k, v]) => `${k} × ${v}`).join(', ')}.`);
  return { items, mmPerUnit: unit ? { in: 25.4, ft: 304.8, mi: 1609344, mm: 1, cm: 10, m: 1000, km: 1e6, mil: 0.0254, yd: 914.4, um: 0.001, dm: 100 }[unit] : null, unitsHow: how, unitsLabel: unit, warnings, stats: { format: 'dxf', entities: counts, skipped: ignored, blocks: blocks.size }, defaultGrouping: 'layer' };
}
