/** Shared pieces of the drawing importers. Pure and DOM-free so they run in a web worker. */
import { transformSubpaths } from '../../design/flatten.js';
import { coordLimit, MAX_SUBPATHS } from '../../state/shape.js';

/** A problem with the file itself; the message is meant for the user. */
export class ImportError extends Error {
  constructor(message) { super(message); this.name = 'ImportError'; }
}

/** Millimetres per unit. */
export const MM_PER = Object.freeze({ mm: 1, cm: 10, dm: 100, m: 1000, km: 1e6, in: 25.4, ft: 304.8, yd: 914.4, mi: 1609344, mil: 0.0254, um: 0.001, px: 25.4 / 96, pt: 25.4 / 72, pc: 25.4 / 6 });
export const UNIT_LABELS = Object.freeze({ mm: 'millimetres', cm: 'centimetres', dm: 'decimetres', m: 'metres', km: 'kilometres', in: 'inches', ft: 'feet', yd: 'yards', mi: 'miles', mil: 'thousandths of an inch', um: 'micrometres', px: 'pixels (96 per inch)', pt: 'points (72 per inch)', pc: 'picas' });
export const MAX_IMPORT_BYTES = 150 * 1024 * 1024;
const EPS = 1e-9;

export const IMPORT_DEFAULTS = Object.freeze({
  sourceUnits: 'auto', targetUnits: 'mm', scale: 1, join: true, joinTolerance: null, grouping: null, place: 'keep', material: null, name: 'Imported', maxElements: 5000,
});

/** Builds subpaths from SVG-style drawing commands. Handles are absolute (see state/shape.js). */
export class PathBuilder {
  constructor() { this.subpaths = []; this.cur = null; this.start = null; this.x = 0; this.y = 0; }
  moveTo(x, y) { this._push(); this.cur = { closed: false, nodes: [{ x, y }] }; this.start = { x, y }; this.x = x; this.y = y; }
  _ensure() { if (!this.cur) { const s = this.start || { x: this.x, y: this.y }; this.cur = { closed: false, nodes: [{ x: s.x, y: s.y }] }; this.start = { x: s.x, y: s.y }; } }
  lineTo(x, y) {
    this._ensure();
    const n = this.cur.nodes;
    const l = n[n.length - 1];
    if (Math.abs(l.x - x) > EPS || Math.abs(l.y - y) > EPS) n.push({ x, y });
    this.x = x; this.y = y;
  }
  cubicTo(c1x, c1y, c2x, c2y, x, y) {
    this._ensure();
    const n = this.cur.nodes;
    const l = n[n.length - 1];
    const flat = Math.abs(c1x - l.x) < EPS && Math.abs(c1y - l.y) < EPS && Math.abs(c2x - x) < EPS && Math.abs(c2y - y) < EPS;
    if (flat) { this.lineTo(x, y); return; }
    l.b = { x: c1x, y: c1y };
    n.push({ x, y, a: { x: c2x, y: c2y } });
    this.x = x; this.y = y;
  }
  quadTo(qx, qy, x, y) {
    const x0 = this.x; const y0 = this.y;
    this.cubicTo(x0 + (2 / 3) * (qx - x0), y0 + (2 / 3) * (qy - y0), x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), x, y);
  }
  /** Append a list of cubic pieces {c1,c2,p} starting at the current point. */
  pieces(list) { for (const p of list) this.cubicTo(p.c1x, p.c1y, p.c2x, p.c2y, p.x, p.y); }
  close() {
    if (!this.cur) return;
    const n = this.cur.nodes;
    if (n.length >= 2) {
      const f = n[0]; const l = n[n.length - 1];
      if (Math.abs(f.x - l.x) < EPS && Math.abs(f.y - l.y) < EPS) { if (l.a) f.a = l.a; n.pop(); }
      this.cur.closed = true;
    }
    this._push();
    this.x = this.start.x; this.y = this.start.y;
  }
  _push() { if (this.cur && this.cur.nodes.length >= 2) this.subpaths.push(this.cur); this.cur = null; }
  done() { this._push(); return this.subpaths; }
}

/** Cubic pieces for an elliptical arc given by centre, radii, rotation and parametric start/sweep angles (radians). */
export function arcPieces(cx, cy, rx, ry, phi, t0, dt) {
  const n = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9));
  const d = dt / n;
  const k = (4 / 3) * Math.tan(d / 4);
  const cp = Math.cos(phi); const sp = Math.sin(phi);
  const P = (t) => { const ex = rx * Math.cos(t); const ey = ry * Math.sin(t); return [cx + cp * ex - sp * ey, cy + sp * ex + cp * ey]; };
  const D = (t) => { const ex = -rx * Math.sin(t); const ey = ry * Math.cos(t); return [cp * ex - sp * ey, sp * ex + cp * ey]; };
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = t0 + i * d; const b = a + d;
    const p0 = P(a); const p1 = P(b); const d0 = D(a); const d1 = D(b);
    out.push({ c1x: p0[0] + k * d0[0], c1y: p0[1] + k * d0[1], c2x: p1[0] - k * d1[0], c2y: p1[1] - k * d1[1], x: p1[0], y: p1[1] });
  }
  return out;
}

/** SVG endpoint-parameterised arc -> cubic pieces. Returns [] when the arc degenerates to a line. */
export function svgArcPieces(x1, y1, rxIn, ryIn, rotDeg, large, sweep, x2, y2) {
  let rx = Math.abs(rxIn); let ry = Math.abs(ryIn);
  if ((x1 === x2 && y1 === y2) || rx === 0 || ry === 0) return null;
  const phi = (rotDeg * Math.PI) / 180;
  const c = Math.cos(phi); const s = Math.sin(phi);
  const dx = (x1 - x2) / 2; const dy = (y1 - y2) / 2;
  const x1p = c * dx + s * dy; const y1p = -s * dx + c * dy;
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) { const f = Math.sqrt(lam); rx *= f; ry *= f; }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  let co = den === 0 ? 0 : Math.sqrt(Math.max(0, num / den));
  if (large === sweep) co = -co;
  const cxp = (co * rx * y1p) / ry; const cyp = (-co * ry * x1p) / rx;
  const cx = c * cxp - s * cyp + (x1 + x2) / 2; const cy = s * cxp + c * cyp + (y1 + y2) / 2;
  const ang = (ux, uy, vx, vy) => { const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy); return a; };
  const ux = (x1p - cxp) / rx; const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx; const vy = (-y1p - cyp) / ry;
  const t0 = ang(1, 0, ux, uy);
  let dt = ang(ux, uy, vx, vy);
  if (!sweep && dt > 0) dt -= 2 * Math.PI; else if (sweep && dt < 0) dt += 2 * Math.PI;
  return arcPieces(cx, cy, rx, ry, phi, t0, dt);
}

export const countNodes = (subpaths) => subpaths.reduce((n, sp) => n + sp.nodes.length, 0);

const cloneNode = (n) => { const o = { x: n.x, y: n.y }; if (n.a) o.a = { x: n.a.x, y: n.a.y }; if (n.b) o.b = { x: n.b.x, y: n.b.y }; return o; };
const reversedNodes = (nodes) => nodes.slice().reverse().map((n) => { const o = { x: n.x, y: n.y }; if (n.b) o.a = n.b; if (n.a) o.b = n.a; return o; });

/**
 * Join open subpaths whose end points are within `tol` of each other (spatial hash, O(n)), and close paths whose
 * ends meet. Closed subpaths pass through unchanged. Input nodes are not modified.
 */
export function joinEndpoints(subpaths, tol) {
  const out = [];
  const open = [];
  for (const sp of subpaths) { if (sp.closed) out.push(sp); else open.push({ nodes: sp.nodes.map(cloneNode), used: false }); }
  if (!(tol > 0) || open.length < 2) {
    // still close single paths whose ends meet
    for (const p of open) out.push(maybeClose(p.nodes, tol));
    return out;
  }
  const cell = tol * 2;
  const key = (x, y) => `${Math.round(x / cell)},${Math.round(y / cell)}`;
  const grid = new Map();
  const add = (p, end) => {
    const n = end === 0 ? p.nodes[0] : p.nodes[p.nodes.length - 1];
    const k = key(n.x, n.y);
    let l = grid.get(k); if (!l) { l = []; grid.set(k, l); }
    l.push({ p, end });
  };
  open.forEach((p) => { add(p, 0); add(p, 1); });
  const near = (x, y, self) => {
    let best = null; let bd = tol;
    const cx = Math.round(x / cell); const cy = Math.round(y / cell);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const l = grid.get(`${cx + i},${cy + j}`);
      if (!l) continue;
      for (const e of l) {
        if (e.p.used || e.p === self) continue;
        const n = e.end === 0 ? e.p.nodes[0] : e.p.nodes[e.p.nodes.length - 1];
        const d = Math.hypot(n.x - x, n.y - y);
        if (d <= bd) { bd = d; best = e; }
      }
    }
    return best;
  };
  for (const p of open) {
    if (p.used) continue;
    p.used = true;
    let nodes = p.nodes;
    // extend the tail, then the head
    for (const side of ['tail', 'head']) {
      if (side === 'head') nodes = reversedNodes(nodes);
      for (;;) {
        const t = nodes[nodes.length - 1];
        const e = near(t.x, t.y, p);
        if (!e) break;
        e.p.used = true;
        const nn = e.end === 0 ? e.p.nodes : reversedNodes(e.p.nodes);
        const first = nn[0];
        if (first.b) t.b = first.b; else delete t.b;
        for (let i = 1; i < nn.length; i++) nodes.push(nn[i]);
      }
      if (side === 'head') nodes = reversedNodes(nodes);
    }
    out.push(maybeClose(nodes, tol));
  }
  return out;
}

function maybeClose(nodes, tol) {
  if (nodes.length >= 3 && tol > 0) {
    const f = nodes[0]; const l = nodes[nodes.length - 1];
    if (Math.hypot(f.x - l.x, f.y - l.y) <= tol) {
      if (l.a) f.a = l.a; else delete f.a;
      nodes = nodes.slice(0, -1);
      return { closed: true, nodes };
    }
  }
  return { closed: false, nodes };
}

function dedupe(sp, tol) {
  const out = [];
  for (const n of sp.nodes) {
    const l = out[out.length - 1];
    if (l && Math.abs(l.x - n.x) <= tol && Math.abs(l.y - n.y) <= tol && !(l.b && n.a)) { if (n.b) l.b = n.b; continue; }
    out.push(n);
  }
  if (sp.closed && out.length > 1) { const f = out[0]; const l = out[out.length - 1]; if (Math.abs(l.x - f.x) <= tol && Math.abs(l.y - f.y) <= tol && !l.b && !f.a) out.pop(); }
  return { closed: sp.closed, nodes: out };
}

const usable = (sp) => sp.nodes.length >= 2 && (!sp.closed || sp.nodes.length >= 3 || sp.nodes.some((n) => n.a || n.b));

export function boundsOf(subpaths) {
  let b = null;
  for (const sp of subpaths) for (const n of sp.nodes) for (const p of [n, n.a, n.b]) {
    if (!p) continue;
    if (!b) b = { minX: p.x, maxX: p.x, minY: p.y, maxY: p.y };
    else { if (p.x < b.minX) b.minX = p.x; if (p.x > b.maxX) b.maxX = p.x; if (p.y < b.minY) b.minY = p.y; if (p.y > b.maxY) b.maxY = p.y; }
  }
  return b;
}

/**
 * Raw parser output -> import result: scale to job units, join, clean, group, place and split into shapes.
 * @param raw {items:[{name, subpaths, fill?}], mmPerUnit:number|null, unitsHow:string, warnings:[], stats:{}}
 */
export function finishImport(raw, options = {}, onProgress = () => {}) {
  const o = { ...IMPORT_DEFAULTS, ...options };
  const warnings = raw.warnings.slice();
  const targetMm = MM_PER[o.targetUnits];
  if (!targetMm) throw new ImportError(`Unknown job unit "${o.targetUnits}".`);
  let mmPerUnit; let how;
  if (o.sourceUnits !== 'auto') {
    mmPerUnit = MM_PER[o.sourceUnits];
    if (!mmPerUnit) throw new ImportError(`Unknown source unit "${o.sourceUnits}".`);
    how = 'chosen';
  } else if (raw.mmPerUnit) { mmPerUnit = raw.mmPerUnit; how = raw.unitsHow; } else { mmPerUnit = targetMm; how = 'assumed'; }
  if (!(o.scale > 0) || !Number.isFinite(o.scale)) throw new ImportError('The scale must be a number greater than zero.');
  const f = (mmPerUnit / targetMm) * o.scale;
  const tol = o.joinTolerance ?? (o.targetUnits === 'in' ? 0.0004 : 0.01);
  const dupTol = o.targetUnits === 'in' ? 4e-6 : 1e-4;
  const limit = coordLimit(o.targetUnits);
  // files written by this program carry the world position of their page corner so coordinates survive a round trip
  const ox = raw.originMm && raw.mmPerUnit ? raw.originMm.x / raw.mmPerUnit : 0;
  const oy = raw.originMm && raw.mmPerUnit ? raw.originMm.y / raw.mmPerUnit : 0;
  const matrix = [f, 0, 0, f, f * ox, f * oy];

  let items = raw.items.map((it) => ({ ...it, subpaths: transformSubpaths(matrix, it.subpaths) }));
  // optionally merge everything into one shape
  const grouping = o.grouping || raw.defaultGrouping || 'element';
  if (grouping === 'single') items = [{ name: o.name, fill: items[0] && items[0].fill, subpaths: items.flatMap((i) => i.subpaths) }];
  else if (grouping === 'layer') {
    const by = new Map();
    for (const it of items) { const k = it.layer ?? it.name; if (!by.has(k)) by.set(k, { name: k === '0' || k === '' ? o.name : String(k), fill: it.fill, subpaths: [] }); by.get(k).subpaths.push(...it.subpaths); }
    items = [...by.values()];
  } else if (items.length > o.maxElements) {
    warnings.push(`The file has ${items.length} separate objects; they were merged into one shape per layer or group to keep the project responsive.`);
    const by = new Map();
    for (const it of items) { const k = it.layer ?? it.groupName ?? ''; if (!by.has(k)) by.set(k, { name: k ? String(k) : o.name, fill: it.fill, subpaths: [] }); by.get(k).subpaths.push(...it.subpaths); }
    items = [...by.values()];
  }

  let joined = 0;
  const shapes = [];
  let done = 0;
  for (const it of items) {
    let sps = it.subpaths;
    if (o.join && grouping !== 'element') { const before = sps.filter((s) => !s.closed).length; sps = joinEndpoints(sps, tol); joined += Math.max(0, before - sps.filter((s) => !s.closed).length); }
    else if (o.join) sps = joinEndpoints(sps, tol); // close paths whose ends meet; joins parts of one object
    sps = sps.map((s) => dedupe(s, dupTol)).filter(usable);
    done++;
    if (done % 200 === 0) onProgress(0.8 + 0.2 * (done / items.length));
    if (!sps.length) continue;
    for (let i = 0; i < sps.length; i += MAX_SUBPATHS) {
      const part = sps.slice(i, i + MAX_SUBPATHS);
      const suffix = sps.length > MAX_SUBPATHS ? ` (part ${i / MAX_SUBPATHS + 1})` : '';
      const base = String(it.name ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 150) || o.name || 'Imported';
      shapes.push({ name: base + suffix, kind: 'path', fill: it.fill === 'nonzero' ? 'nonzero' : 'evenodd', subpaths: part });
    }
  }
  if (!shapes.length) {
    throw new ImportError(raw.warnings.length ? `Nothing could be imported. ${raw.warnings[0]}` : 'The file contains no drawable geometry (lines, curves, circles, arcs or polylines).');
  }
  // placement
  let b = boundsOf(shapes.flatMap((s) => s.subpaths));
  let dx = 0; let dy = 0;
  if (o.place === 'origin') { dx = -b.minX; dy = -b.minY; }
  else if (o.place === 'center' && o.material) { dx = o.material.width / 2 - (b.minX + b.maxX) / 2; dy = o.material.height / 2 - (b.minY + b.maxY) / 2; }
  if (dx || dy) { const m = [1, 0, 0, 1, dx, dy]; for (const s of shapes) s.subpaths = transformSubpaths(m, s.subpaths); b = boundsOf(shapes.flatMap((s) => s.subpaths)); }
  if (Math.max(Math.abs(b.minX), Math.abs(b.maxX), Math.abs(b.minY), Math.abs(b.maxY)) > limit) {
    throw new ImportError(`After scaling, the drawing reaches ${Math.round(Math.max(Math.abs(b.minX), Math.abs(b.maxX), Math.abs(b.minY), Math.abs(b.maxY)))} ${o.targetUnits} from the origin, which is outside the supported area (±${Math.floor(limit)} ${o.targetUnits}). The source units are probably wrong — currently "${how === 'assumed' ? o.targetUnits : (o.sourceUnits !== 'auto' ? o.sourceUnits : raw.unitsLabel || '?')}"; pick the correct unit or a smaller scale.`);
  }
  const nodes = shapes.reduce((n, s) => n + countNodes(s.subpaths), 0);
  const w = b.maxX - b.minX; const h = b.maxY - b.minY;
  onProgress(1);
  return {
    shapes,
    warnings,
    units: { how, mmPerUnit, source: o.sourceUnits !== 'auto' ? o.sourceUnits : raw.unitsLabel || null, target: o.targetUnits, factor: f },
    stats: { ...raw.stats, shapes: shapes.length, subpaths: shapes.reduce((n, s) => n + s.subpaths.length, 0), nodes, joined, width: w, height: h, bounds: b },
  };
}

/** Throttled progress reporter. */
export function makeProgress(onProgress, total, from = 0, to = 0.8) {
  let last = 0;
  return (done) => { if (done - last >= Math.max(1, total / 100)) { last = done; onProgress(from + (to - from) * Math.min(1, done / Math.max(1, total))); } };
}

/** Move already-imported shapes: 'origin' puts their lower-left corner at (0,0), 'center' centres them on the material. */
export function placeShapes(shapes, place, material) {
  const b = boundsOf(shapes.flatMap((s) => s.subpaths));
  let dx = 0; let dy = 0;
  if (place === 'origin') { dx = -b.minX; dy = -b.minY; }
  else if (place === 'center' && material) { dx = material.width / 2 - (b.minX + b.maxX) / 2; dy = material.height / 2 - (b.minY + b.maxY) / 2; }
  if (!dx && !dy) return shapes;
  const m = [1, 0, 0, 1, dx, dy];
  return shapes.map((s) => ({ ...s, subpaths: transformSubpaths(m, s.subpaths) }));
}
