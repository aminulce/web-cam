/**
 * Polygon offsetting on the integer grid (Clipper-style).
 *
 * Outward offset: every ring is offset to its right-hand side by `d`, joins are
 * generated at convex corners (round / miter / square), reflex corners get the
 * original vertex inserted, and the raw loops are cleaned by a union with the
 * "positive" fill rule.
 *
 * Inward offset is computed as the complement trick:
 *     S inset d  =  Box - ( (Box - S) outset d )
 * which reuses the (well-tested) outward path for every join type.
 */
import { GeometryError } from './errors.js';
import { MAX_COORD } from './tolerance.js';
import { booleanInt } from './engine.js';

export const JOIN_TYPES = Object.freeze(['round', 'miter', 'square']);

function dedupe(ring) {
  const out = [];
  for (const p of ring) {
    const last = out[out.length - 1];
    if (!last || last.x !== p.x || last.y !== p.y) out.push(p);
  }
  while (out.length > 1 && out[0].x === out[out.length - 1].x && out[0].y === out[out.length - 1].y) out.pop();
  return out;
}

/**
 * Outward (positive) offset of normalised rings (outer CCW, holes CW).
 * @param {{x:number,y:number}[][]} rings integer rings
 * @param {number} d offset distance in grid units, > 0
 */
/**
 * Douglas-Peucker thinning of a closed integer ring: every dropped vertex lies within `eps` grid units of the kept outline.
 * Dense rings (traced images, finely flattened curves) otherwise make every offset join cross dozens of neighbours.
 */
export function thinRing(pts, eps) {
  const n = pts.length;
  if (n < 12 || !(eps > 0)) return pts;
  // anchors: the first point and the point farthest from it
  let far = 0; let fd = -1;
  for (let i = 1; i < n; i++) { const d = (pts[i].x - pts[0].x) ** 2 + (pts[i].y - pts[0].y) ** 2; if (d > fd) { fd = d; far = i; } }
  if (far === 0) return pts;
  const keep = new Uint8Array(n); keep[0] = 1; keep[far] = 1;
  const e2 = eps * eps;
  const stack = [[0, far], [far, n]]; // the second span closes back to index 0
  while (stack.length) {
    const [lo, hi] = stack.pop();
    const a = pts[lo]; const b = pts[hi % n];
    const dx = b.x - a.x; const dy = b.y - a.y; const L2 = dx * dx + dy * dy;
    let worst = -1; let wd = e2;
    for (let i = lo + 1; i < hi; i++) {
      const p = pts[i]; let d;
      if (L2 === 0) d = (p.x - a.x) ** 2 + (p.y - a.y) ** 2;
      else { const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2)); d = (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2; }
      if (d > wd) { wd = d; worst = i; }
    }
    if (worst >= 0) { keep[worst] = 1; stack.push([lo, worst], [worst, hi]); }
  }
  const out = []; for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i]);
  return out.length >= 3 ? out : pts;
}

export function offsetOutwardInt(rings, d, { join = 'round', miterLimit = 2, arcTolerance = 5 } = {}) {
  if (!(d > 0)) throw new GeometryError('Internal: outward offset needs d > 0');
  if (!JOIN_TYPES.includes(join)) throw new GeometryError(`Unknown join type "${join}"`);
  if (!(miterLimit >= 1) || !Number.isFinite(miterLimit)) throw new GeometryError('miterLimit must be a finite number >= 1');

  const miterThreshold = 2 / (miterLimit * miterLimit);
  const y = Math.min(arcTolerance > 0 ? arcTolerance : 0.25, d * 0.25);
  let stepsPerCircle = Math.PI / Math.acos(1 - y / d);
  stepsPerCircle = Math.max(3, Math.min(stepsPerCircle, d * Math.PI));
  const stepSin = Math.sin((2 * Math.PI) / stepsPerCircle);
  const stepCos = Math.cos((2 * Math.PI) / stepsPerCircle);
  const stepsPerRad = stepsPerCircle / (2 * Math.PI);

  const dest = [];
  for (const raw of rings) {
    const pts = thinRing(dedupe(raw), Math.max(1, Math.min(arcTolerance, d) * 0.5));
    const n = pts.length;
    if (n < 3) continue;

    const normals = new Array(n);
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      normals[i] = { x: dy / len, y: -dx / len };
    }

    const out = [];
    const add = (x, y) => out.push({ x: Math.round(x), y: Math.round(y) });

    const square = (p, nk, nj, sinA) => {
      const dx = Math.tan(Math.atan2(sinA, nk.x * nj.x + nk.y * nj.y) / 4);
      add(p.x + d * (nk.x - nk.y * dx), p.y + d * (nk.y + nk.x * dx));
      add(p.x + d * (nj.x + nj.y * dx), p.y + d * (nj.y - nj.x * dx));
    };

    let k = n - 1;
    for (let j = 0; j < n; j++) {
      const p = pts[j];
      const nk = normals[k];
      const nj = normals[j];
      let sinA = nk.x * nj.y - nj.x * nk.y;
      const cosA = nk.x * nj.x + nk.y * nj.y;

      if (Math.abs(sinA * d) < 1) {
        if (cosA > 0) {
          add(p.x + nk.x * d, p.y + nk.y * d); // practically straight
          k = j;
          continue;
        }
        // ~180 degree reversal: fall through to the generic code
      }
      if (sinA > 1) sinA = 1;
      else if (sinA < -1) sinA = -1;

      if (sinA < 0) {
        // reflex w.r.t. the offset side: keep the vertex, the union removes the loop
        add(p.x + nk.x * d, p.y + nk.y * d);
        out.push({ x: p.x, y: p.y });
        add(p.x + nj.x * d, p.y + nj.y * d);
      } else if (join === 'round') {
        const a = Math.atan2(sinA, cosA);
        const steps = Math.max(Math.round(stepsPerRad * Math.abs(a)), 1);
        let X = nk.x;
        let Y = nk.y;
        for (let i = 0; i < steps; i++) {
          add(p.x + X * d, p.y + Y * d);
          const X2 = X;
          X = X * stepCos - stepSin * Y;
          Y = X2 * stepSin + Y * stepCos;
        }
        add(p.x + nj.x * d, p.y + nj.y * d);
      } else if (join === 'miter') {
        const r = 1 + cosA;
        if (r >= miterThreshold) {
          const q = d / r;
          add(p.x + (nk.x + nj.x) * q, p.y + (nk.y + nj.y) * q);
        } else {
          square(p, nk, nj, sinA);
        }
      } else {
        square(p, nk, nj, sinA);
      }
      k = j;
    }
    for (const q of out) {
      if (Math.abs(q.x) > MAX_COORD || Math.abs(q.y) > MAX_COORD) {
        throw new GeometryError('Offset result exceeds the supported coordinate range');
      }
    }
    dest.push(out);
  }
  return booleanInt('union', dest, [], { subjectFill: 'positive' });
}

/**
 * Offset normalised integer rings by a signed distance in grid units.
 * delta > 0 grows the shape, delta < 0 shrinks it.
 */
export function offsetInt(rings, delta, opts = {}) {
  if (rings.length === 0 || delta === 0) return rings;
  if (delta > 0) return offsetOutwardInt(rings, delta, opts);

  const m = -delta;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rings) {
    for (const p of r) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const pad = Math.ceil(2 * m + 16);
  const box = [[
    { x: minX - pad, y: minY - pad },
    { x: maxX + pad, y: minY - pad },
    { x: maxX + pad, y: maxY + pad },
    { x: minX - pad, y: maxY + pad },
  ]];
  const fills = { subjectFill: 'nonzero', clipFill: 'nonzero' };
  const complement = booleanInt('difference', box, rings, fills);
  const grown = offsetOutwardInt(complement, m, opts);
  return booleanInt('difference', box, grown, fills);
}
