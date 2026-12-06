/**
 * Dimension annotations for the 2D window: pure geometry (no canvas). Items are described in world coordinates; offsets are in
 * screen pixels so labels stay readable at any zoom.
 *   {type:'linear', a, b, side, text}   dimension line parallel to a-b, pushed off to `side` (+1 / -1 of the left-hand normal)
 *   {type:'radial', c, p, text}         diameter/radius line from the centre through p
 *   {type:'angle',  c, from, to, text}  arc at c from direction `from` to direction `to` (radians)
 */
import { shapeBounds, unionBounds } from './hit.js';
import { clean } from './dyninput.js';

export const fmtLen = (v, units) => `${clean(v, units === 'in' ? 4 : 3)}`;
export const fmtAngle = (deg) => `${clean(deg, 2)}°`;

const near = (a, b, t = 1e-9) => Math.abs(a - b) <= t * Math.max(1, Math.abs(a), Math.abs(b));
const straight = (sp) => sp.nodes.every((n) => !n.a && !n.b);

export const linear = (a, b, side, text) => ({ type: 'linear', a, b, side, text });

/** Dimensions of the rectangle with these corners (width along the bottom, height on the right). */
export function boxDimensions(x0, y0, x1, y1, units, labels = {}) {
  const w = Math.abs(x1 - x0); const h = Math.abs(y1 - y0); const items = [];
  const lx = Math.min(x0, x1); const hx = Math.max(x0, x1); const ly = Math.min(y0, y1); const hy = Math.max(y0, y1);
  if (w > 1e-9) items.push(linear({ x: lx, y: ly }, { x: hx, y: ly }, -1, `${labels.w || ''}${fmtLen(w, units)}`));
  if (h > 1e-9) items.push(linear({ x: hx, y: ly }, { x: hx, y: hy }, -1, `${labels.h || ''}${fmtLen(h, units)}`));
  return items;
}

/** Length (and, for a single line, angle) of every straight segment of a polyline/polygon. */
function segmentDimensions(sp, units) {
  const n = sp.nodes; const items = []; const cnt = sp.closed ? n.length : n.length - 1;
  // closed polygons are labelled outside: the side follows the winding
  let area = 0; if (sp.closed) for (let i = 0; i < n.length; i++) { const p = n[i]; const q = n[(i + 1) % n.length]; area += p.x * q.y - q.x * p.y; }
  const side = sp.closed ? (area > 0 ? -1 : 1) : 1;
  for (let i = 0; i < cnt; i++) {
    const a = n[i]; const b = n[(i + 1) % n.length]; const l = Math.hypot(b.x - a.x, b.y - a.y); if (l < 1e-9) continue;
    items.push(linear({ x: a.x, y: a.y }, { x: b.x, y: b.y }, side, fmtLen(l, units)));
  }
  if (!sp.closed && n.length === 2) { const a = n[0]; const b = n[1]; let ang = Math.atan2(b.y - a.y, b.x - a.x); if (ang < 0) ang += 2 * Math.PI; items.push({ type: 'angle', c: { x: a.x, y: a.y }, from: 0, to: ang, text: fmtAngle((ang * 180) / Math.PI) }); }
  return items;
}

/** Dimensions worth showing for the selected shapes. */
export function shapeDimensions(shapes, units, { maxSegments = 16 } = {}) {
  if (!shapes.length) return [];
  if (shapes.length === 1) {
    const s = shapes[0]; const sps = s.subpaths || [];
    if (sps.length === 1) {
      const sp = sps[0]; const n = sp.nodes;
      if (straight(sp) && n.length >= 2 && n.length - (sp.closed ? 0 : 1) <= maxSegments) {
        if (sp.closed && n.length === 4 && near(n[0].y, n[1].y) && near(n[1].x, n[2].x) && near(n[2].y, n[3].y) && near(n[3].x, n[0].x)) { const b = shapeBounds(s); return boxDimensions(b.minX, b.minY, b.maxX, b.maxY, units); }
        return segmentDimensions(sp, units);
      }
      if (sp.closed && n.length === 4 && n.every((p) => p.a && p.b)) { // circle / ellipse built from four Bezier nodes
        const b = shapeBounds(s); const w = b.maxX - b.minX; const h = b.maxY - b.minY; const c = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
        if (near(w, h, 1e-6)) return [{ type: 'radial', c, p: { x: b.maxX, y: c.y }, text: `Ø${fmtLen(w, units)}` }];
        return boxDimensions(b.minX, b.minY, b.maxX, b.maxY, units);
      }
    }
  }
  const b = unionBounds(shapes.map(shapeBounds)); if (!b) return [];
  return boxDimensions(b.minX, b.minY, b.maxX, b.maxY, units);
}

/** Dimension items for a drawing gesture in progress: `kind` is the tool id. */
export function gestureDimensions(kind, base, cur, units, extra = {}) {
  if (!base || !cur) return [];
  const dx = cur.x - base.x; const dy = cur.y - base.y; const L = Math.hypot(dx, dy);
  if (kind === 'line' || kind === 'polyline' || kind === 'polygon') {
    if (L < 1e-9) return [];
    let ang = Math.atan2(dy, dx); if (ang < 0) ang += 2 * Math.PI;
    return [linear(base, cur, 1, `${kind === 'polygon' ? 'R ' : ''}${fmtLen(L, units)}`), { type: 'angle', c: base, from: 0, to: ang, text: fmtAngle((ang * 180) / Math.PI) }];
  }
  if (kind === 'circle') return L < 1e-9 ? [] : [{ type: 'radial', c: base, p: cur, text: `R ${fmtLen(L, units)} · Ø ${fmtLen(2 * L, units)}` }];
  if (kind === 'rect' || kind === 'ellipse') {
    const ox = extra.centered ? base.x - dx : base.x; const oy = extra.centered ? base.y - dy : base.y;
    return boxDimensions(ox, oy, cur.x, cur.y, units);
  }
  return [];
}

/**
 * Geometry of tab markers: a bar along the cut line `width` long centred on each tab. Returns, per tab, its end points.
 * @param tabs [{x,y,tx,ty}] from the profile toolpath result
 */
export function tabMarkers(tabs, width) {
  const hw = Math.max(0, width) / 2;
  return tabs.map((t) => ({ c: { x: t.x, y: t.y }, a: { x: t.x - t.tx * hw, y: t.y - t.ty * hw }, b: { x: t.x + t.tx * hw, y: t.y + t.ty * hw }, t: { x: t.tx, y: t.ty } }));
}

export const tabLabel = (width, height, units) => `Tab ${fmtLen(width, units)} wide × ${fmtLen(height, units)} thick`;
