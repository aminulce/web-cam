/**
 * Pocket toolpaths: clear the inside of a shape with concentric offset passes.
 * Holes in the shape are islands that are never cut. The cutter centre stays inside the shape
 * offset by (tool radius + allowance), so the tool never leaves the pocket or touches an island.
 *
 * Strategies: 'offset' (concentric rings, below) and 'raster' (parallel zig-zag lines at any angle, then a finishing pass
 * around the boundary and every island).
 *
 * Coverage: rings are spaced by `stepover` (<= one tool diameter), so the band between two rings
 * is cut by both. When the offset collapses while the region is still deeper than one tool radius,
 * a final ring along the medial axis (found by bisection) clears the remaining ridge.
 */
import * as geo from '../geometry/index.js';
import { orderShapes } from './sequence.js';
import { hop, PathBuilder, nearestIndex, rotate, cutRing, roundZ, fitSlack, ringStartingAt, dist } from './emit.js';
import { surfaceZ, zLevels, approachLoop, enterAndCut } from './profile.js';

const MAX_RINGS = 5000;

/**
 * Concentric region levels for one shape.
 * @returns {{regions: object[][][], base: object[][]}|null} regions[k] is the ring set of offset k
 *   (engine orientation); base = regions[0]; null if the tool does not fit.
 */
/**
 * True if material that the tool can reach is left uncut between ring set `cur` and ring set `next`.
 * `curInner` is cur offset inward by one tool radius: the part of cur not swept by cur's own pass.
 * Whatever of it lies more than one radius from next's pass is a gap; gaps thinner than
 * 2 x eps (a scallop of at most eps = 1% of the diameter) are tolerated.
 * (When the spacing is at most one radius, curInner lies inside next, so there can be no gap and
 * the caller skips this test.)
 */
function hasGap(curInner, next, r, eps, units) {
  if (!curInner.length) return false;
  const gaps = geo.subtract(curInner, geo.offset(next, r, { units }), { units });
  return gaps.length > 0 && geo.offset(gaps, -eps, { units }).length > 0;
}

/**
 * Concentric region levels for one shape.
 * Ring spacing is `stepover x diameter`, reduced where needed (sharp corners) so that no scallop
 * thicker than 2% of the diameter is left between passes.
 * @returns {{regions: object[][][], base: object[][]}|null} regions[k] is the ring set of offset k
 *   (engine orientation); base = regions[0]; null if the tool does not fit.
 */
export function pocketRegions(shapeRings, tool, params, units) {
  const r = tool.diameter / 2;
  let base = geo.offset(shapeRings, -(r + params.allowance), { units });
  if (!base.length && params.allowance === 0) {
    // a tool exactly as wide as the slot still fits: allow a hair of oversize
    base = geo.offset(shapeRings, -(r - fitSlack(units)), { units });
  }
  if (!base.length) return null;
  const step = params.stepover * tool.diameter;
  const eps = 0.01 * tool.diameter;
  const minStep = step * 0.1;
  const regions = [base];
  let cur = base;
  // With spacing <= one radius nothing deeper than a radius can survive a collapsing offset, so curInner is only needed for wider steps.
  const wide = step > r;
  let curInner = wide ? geo.offset(cur, -r, { units }) : [];
  for (let guard = 0; guard < MAX_RINGS; guard++) {
    // Largest spacing (<= step) that leaves no scallop, found by shrinking 20 % at a time.
    // If the offset collapses while something deeper than one radius is still unswept, a smaller
    // spacing is tried too: it reaches the remaining ridge.
    let s = step;
    let next = null;
    for (let tries = 0; tries < 40; tries++) {
      const cand = geo.offset(cur, -s, { units });
      if (!cand.length) {
        if (!curInner.length) break; // nothing the tool could still reach: done
      } else {
        next = cand;
        if (s <= r || !hasGap(curInner, cand, r, eps, units)) break; // spacing <= radius cannot leave a gap
      }
      if (s <= minStep) break;
      s = Math.max(minStep, s * 0.8);
    }
    if (!next) {
      if (curInner.length) {
        // unreachable by shrinking (a hairline ridge): a final pass at the deepest offset
        let lo = 0;
        let hi = minStep;
        let best = null;
        for (let i = 0; i < 12; i++) {
          const mid = (lo + hi) / 2;
          const o = geo.offset(cur, -mid, { units });
          if (o.length) { best = o; lo = mid; } else hi = mid;
        }
        if (best) regions.push(best);
      }
      break;
    }
    regions.push(next);
    cur = next;
    curInner = wide ? geo.offset(cur, -r, { units }) : [];
  }
  return { regions, base };
}

function segmentsCross(p, q, a, b) {
  const o = (s, t, u) => (t.x - s.x) * (u.y - s.y) - (t.y - s.y) * (u.x - s.x);
  const o1 = o(p, q, a);
  const o2 = o(p, q, b);
  const o3 = o(a, b, p);
  const o4 = o(a, b, q);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

/** True if the straight link p->q stays inside the region (so the cutter centre never leaves it). */
function linkInside(p, q, regionRings, edges) {
  for (const [a, b] of edges) if (segmentsCross(p, q, a, b)) return false;
  for (const t of [0.25, 0.5, 0.75]) {
    if (!geo.pointInRings(p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t, regionRings)) return false;
  }
  return true;
}

export function pocketToolpath({ shapes, tool, job, params }, ctx = {}) {
  if (params.strategy === 'raster') return rasterPocket({ shapes, tool, job, params }, ctx);
  const progress = ctx.progress || (() => {});
  const warnings = [];
  const levels = zLevels(job, params);
  const top = roundZ(surfaceZ(job) - params.startDepth); // where cutting begins (above it is already clear)
  const climb = params.direction === 'climb'; // climb -> reverse the engine orientation (outer CW, islands CCW)
  const pb = new PathBuilder();

  orderShapes(shapes, params.optimize === true).forEach((shape) => {
    const si = shapes.indexOf(shape);
    const plan = pocketRegions(shape.rings, tool, params, job.units);
    if (!plan) {
      warnings.push({ code: 'empty', message: `${shape.name || `Shape ${si + 1}`}: the tool (plus allowance) is too large to fit in this pocket; nothing was generated.` });
      return;
    }
    const edges = [];
    for (const ring of plan.base) for (let i = 0; i < ring.length; i++) edges.push([ring[i], ring[(i + 1) % ring.length]]);

    const order = plan.regions.map((_, i) => i);
    if (params.clearOrder === 'inside-out') order.reverse();

    let startZ = top;
    let levelNo = 0;
    for (const z of levels) {
      progress(Math.min(1, (si + levelNo / levels.length) / shapes.length)); levelNo++;
      let first = true;
      for (const k of order) {
        const queue = plan.regions[k].map((ring) => ({ ring: climb ? ring.slice().reverse() : ring.slice() }));
        while (queue.length) {
          // nearest ring first within one offset level
          let bi = 0;
          if (pb.x !== null) {
            let bd = Infinity;
            queue.forEach((l, i) => {
              const v = l.ring[nearestIndex(l.ring, pb.x, pb.y)];
              const d = Math.hypot(v.x - pb.x, v.y - pb.y);
              if (d < bd) { bd = d; bi = i; }
            });
          }
          const loop = queue.splice(bi, 1)[0];
          if (first) {
            approachLoop(pb, job, loop, startZ, params.clearance, null, params.travel);
            enterAndCut(pb, loop, startZ, z, params, warnings);
            first = false;
            continue;
          }
          loop.ring = rotate(loop.ring, nearestIndex(loop.ring, pb.x, pb.y));
          const p = loop.ring[0];
          if (linkInside({ x: pb.x, y: pb.y }, p, plan.base, edges)) {
            pb.cut(p.x, p.y, z); // stay down: the link is inside the pocket
            cutRing(pb, loop.ring, z);
          } else {
            approachLoop(pb, job, loop, startZ, params.clearance, null, params.travel);
            enterAndCut(pb, loop, startZ, z, params, warnings);
          }
        }
      }
      startZ = z;
    }
  });
  pb.liftTo(job.safeZ);
  return { moves: pb.moves, warnings, passes: levels.length };
}


// ---------------------------------------------------------------- raster strategy

/** Region the cutter centre may occupy (shape shrunk by tool radius + allowance), or null when the tool does not fit. */
function pocketBase(shapeRings, tool, params, units) {
  const r = tool.diameter / 2;
  let base = geo.offset(shapeRings, -(r + params.allowance), { units });
  if (!base.length && params.allowance === 0) base = geo.offset(shapeRings, -(r - fitSlack(units)), { units });
  return base.length ? base : null;
}

/**
 * Parallel scan lines through a region (even-odd, so islands are skipped), `spacing` apart, at `angleDeg` to the X axis.
 * Lines are centred in the region's extent across the lines. Returns lines in order across, each a list of segments
 * [{a, b}] sorted along the line.
 */
export function rasterLines(rings, spacing, angleDeg) {
  const a = (angleDeg * Math.PI) / 180; const c = Math.cos(a); const s = Math.sin(a);
  const to = (p) => ({ x: p.x * c + p.y * s, y: -p.x * s + p.y * c });
  const back = (x, y) => ({ x: x * c - y * s, y: x * s + y * c });
  const rr = rings.map((ring) => ring.map(to));
  let ymin = Infinity; let ymax = -Infinity;
  for (const ring of rr) for (const p of ring) { if (p.y < ymin) ymin = p.y; if (p.y > ymax) ymax = p.y; }
  const span = ymax - ymin;
  const n = span < 1e-9 ? 1 : Math.max(1, Math.ceil(span / spacing - 1e-9) + (span / spacing - Math.floor(span / spacing) < 1e-9 ? 0 : 0));
  const step = n > 1 ? span / n : 0;
  const lines = [];
  for (let k = 0; k < Math.max(n, 1); k++) {
    const y = n > 1 ? ymin + step * (k + 0.5) : ymin + span / 2;
    const xs = [];
    for (const ring of rr) {
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i]; const q = ring[(i + 1) % ring.length];
        if ((p.y <= y) !== (q.y <= y)) xs.push(p.x + ((y - p.y) / (q.y - p.y)) * (q.x - p.x));
      }
    }
    xs.sort((u, v) => u - v);
    const segs = [];
    for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > 1e-9) segs.push({ a: back(xs[i], y), b: back(xs[i + 1], y) });
    if (segs.length) lines.push(segs);
  }
  return lines;
}

/** Closest point of a ring to p. */
function nearestOnRing(ring, p) {
  let best = null; let bd = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]; const b = ring[(i + 1) % ring.length];
    const dx = b.x - a.x; const dy = b.y - a.y; const l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    const q = { x: a.x + t * dx, y: a.y + t * dy }; const d = Math.hypot(p.x - q.x, p.y - q.y);
    if (d < bd) { bd = d; best = q; }
  }
  return { point: best, d: bd };
}

/** Ramp down along a segment by zig-zagging, then cut the whole segment at depth. Returns the end point, or null (too short). */
function rampSegment(pb, a, b, z0, z1, angleDeg, maxLegs = 40) {
  const L = dist(a, b);
  if (!(L > 1e-9)) return null;
  const need = (z0 - z1) / Math.tan((angleDeg * Math.PI) / 180);
  if (need / L > maxLegs) return null;
  let at = a; let to = b; let used = 0;
  while (used + L < need - 1e-12) {
    used += L;
    pb.cut(to.x, to.y, roundZ(z0 - (used / need) * (z0 - z1)));
    [at, to] = [to, at];
  }
  const t = (need - used) / L;
  const mid = { x: at.x + (to.x - at.x) * t, y: at.y + (to.y - at.y) * t };
  pb.cut(mid.x, mid.y, z1);
  pb.cut(to.x, to.y, z1);
  pb.cut(at.x, at.y, z1); // the whole segment is now cut at depth
  return at;
}

export function rasterPocket({ shapes, tool, job, params }, ctx = {}) {
  const progress = ctx.progress || (() => {});
  const warnings = [];
  const levels = zLevels(job, params);
  const top = roundZ(surfaceZ(job) - params.startDepth);
  const climb = params.direction === 'climb';
  const pb = new PathBuilder();
  const units = job.units;
  const spacing = params.stepover * tool.diameter;
  let rampWarned = false;
  const stepWork = shapes.length * levels.length;
  let steps = 0;

  orderShapes(shapes, params.optimize === true).forEach((shape) => {
    const si = shapes.indexOf(shape);
    const base = pocketBase(shape.rings, tool, params, units);
    if (!base) {
      warnings.push({ code: 'empty', message: `${shape.name || `Shape ${si + 1}`}: the tool (plus allowance) is too large to fit in this pocket; nothing was generated.` });
      return;
    }
    const edges = [];
    for (const ring of base) for (let i = 0; i < ring.length; i++) edges.push([ring[i], ring[(i + 1) % ring.length]]);
    const lines = rasterLines(base, spacing, params.rasterAngle || 0);
    // zig-zag order: every other line runs the other way
    const order = [];
    lines.forEach((segs, i) => { const l = i % 2 ? segs.slice().reverse().map((g) => ({ a: g.b, b: g.a })) : segs; for (const g of l) order.push(g); });
    let startZ = top;
    let reverseNext = false;
    for (const z of levels) {
      const seq = reverseNext ? order.slice().reverse().map((g) => ({ a: g.b, b: g.a })) : order;
      reverseNext = !reverseNext;
      const enter = (pt, otherEnd) => {
        hop(pb, job, pt.x, pt.y, Math.min(job.safeZ, Math.max(startZ, surfaceZ(job)) + params.clearance), params);
        if (pb.z > startZ) pb.plunge(startZ);
        if (params.entry === 'ramp' && otherEnd) {
          const end = rampSegment(pb, pt, otherEnd, startZ, z, params.rampAngle);
          if (end) return end;
          if (!rampWarned) { rampWarned = true; warnings.push({ code: 'ramp-too-long', message: 'A cutting line is too short for the ramp angle; plunging there instead.' }); }
        }
        pb.plunge(z);
        return pt;
      };
      for (const g of seq) {
        if (pb.x !== null && pb.z <= z + 1e-9 && linkInside({ x: pb.x, y: pb.y }, g.a, base, edges)) {
          pb.cut(g.a.x, g.a.y, z); pb.cut(g.b.x, g.b.y, z);
        } else {
          const end = enter(g.a, g.b);
          if (end === g.a) pb.cut(g.b.x, g.b.y, z); // plunged at a: cut across to b
          else if (end === g.b || (end.x === g.b.x && end.y === g.b.y)) { /* ramp finished at the far end */ } else { pb.cut(g.b.x, g.b.y, z); }
        }
      }
      // finishing pass around the boundary and every island
      const rings = base.map((ring) => (climb ? ring.slice().reverse() : ring.slice()));
      const queue = rings.slice();
      while (queue.length) {
        let bi = 0;
        if (pb.x !== null) {
          let bd = Infinity;
          queue.forEach((ring, i) => { const n = nearestOnRing(ring, { x: pb.x, y: pb.y }); if (n.d < bd) { bd = n.d; bi = i; } });
        }
        let ring = queue.splice(bi, 1)[0];
        const near = pb.x !== null ? nearestOnRing(ring, { x: pb.x, y: pb.y }).point : ring[0];
        if (pb.x !== null && pb.z <= z + 1e-9 && linkInside({ x: pb.x, y: pb.y }, near, base, edges)) {
          ring = ringStartingAt(ring, near);
          pb.cut(near.x, near.y, z); cutRing(pb, ring, z);
        } else {
          const loop = { ring };
          const start = ring[nearestIndex(ring, pb.x ?? 0, pb.y ?? 0)];
          loop.ring = rotate(ring, nearestIndex(ring, start.x, start.y));
          const p = loop.ring[0];
          hop(pb, job, p.x, p.y, Math.min(job.safeZ, Math.max(startZ, surfaceZ(job)) + params.clearance), params);
          if (pb.z > startZ) pb.plunge(startZ);
          pb.plunge(z);
          cutRing(pb, loop.ring, z);
        }
      }
      startZ = z;
      progress(Math.min(1, ++steps / stepWork));
    }
  });
  pb.liftTo(job.safeZ);
  return { moves: pb.moves, warnings, passes: levels.length };
}
