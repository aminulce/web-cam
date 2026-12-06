/**
 * Break apart: split one shape's subpaths into separate pieces, e.g. the letters of text that an SVG stores as a single <path>.
 * Every outer outline becomes one piece together with the holes directly inside it (the counter of an "o" stays with the "o");
 * an outline inside a hole (an island) starts a piece of its own; every open subpath is its own piece.
 * Nesting is found by even-odd containment of flattened outlines, so it does not depend on the direction the outlines run.
 * Pure code, no DOM.
 */
import { flattenSubpath } from './flatten.js';
import { pointInRings } from '../geometry/path.js';

const area = (r) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j].x + r[i].x) * (r[j].y - r[i].y); return Math.abs(s) / 2; };

/** A point that is inside the ring and not on its edge: the midpoint of a short chord across a corner, else the first vertex. */
function probe(r) {
  for (let i = 0; i < r.length; i++) {
    const a = r[(i + r.length - 1) % r.length]; const b = r[i]; const c = r[(i + 1) % r.length];
    const p = { x: b.x + ((a.x - b.x) + (c.x - b.x)) * 0.01, y: b.y + ((a.y - b.y) + (c.y - b.y)) * 0.01 };
    if (pointInRings(p.x, p.y, [r])) return p;
  }
  return r[0];
}

/**
 * @param subpaths the shape's subpaths
 * @param tol flattening tolerance (job units)
 * @returns array of subpath arrays, one per piece, in reading order (left to right, then top to bottom)
 */
export function breakApart(subpaths, tol) {
  const closed = []; const pieces = [];
  subpaths.forEach((sp) => {
    if (!sp.closed) { pieces.push({ subs: [sp], ring: flattenSubpath(sp, tol) }); return; }
    const ring = flattenSubpath(sp, tol);
    if (ring.length < 3) { pieces.push({ subs: [sp], ring }); return; }
    closed.push({ sp, ring, area: area(ring), pt: probe(ring) });
  });
  // parent = the smallest outline that contains this one; depth = how many outlines contain it
  for (const c of closed) {
    c.depth = 0; c.parent = null;
    for (const o of closed) {
      if (o === c || o.area <= c.area || !pointInRings(c.pt.x, c.pt.y, [o.ring])) continue;
      c.depth++;
      if (!c.parent || o.area < c.parent.area) c.parent = o;
    }
  }
  const outers = new Map();
  for (const c of closed) if (c.depth % 2 === 0) { const p = { subs: [c.sp], ring: c.ring }; outers.set(c, p); pieces.push(p); }
  for (const c of closed) if (c.depth % 2 === 1) { const o = outers.get(c.parent); if (o) o.subs.push(c.sp); else pieces.push({ subs: [c.sp], ring: c.ring }); } // overlapping (not nested) outlines: keep it on its own
  // reading order: rows of pieces that overlap vertically (top row first), left to right within a row
  const box = (r) => { let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity; for (const p of r) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); } return { x0, y0, x1, y1 }; };
  const items = pieces.map((p) => ({ subs: p.subs, b: box(p.ring) })).sort((a, b) => b.b.y1 - a.b.y1);
  const rows = [];
  for (const it of items) {
    const r = rows[rows.length - 1];
    if (r && it.b.y0 < r.y1 && it.b.y1 > r.y0) { r.items.push(it); r.y0 = Math.min(r.y0, it.b.y0); } else rows.push({ y0: it.b.y0, y1: it.b.y1, items: [it] });
  }
  return rows.flatMap((r) => r.items.sort((a, b) => a.b.x0 - b.b.x0)).map((it) => it.subs);
}
