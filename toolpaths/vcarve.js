/**
 * V-carving. The cutter's centre follows the medial axis of the shape (the points equidistant from two or more edges);
 * at each point the tip goes down until the cone just touches both edges:
 *
 *     depth = (r - tip/2) / tan(angle/2)        r = distance to the outline
 *
 * capped by `depth` (max), the bit's own reach, and - with a flat depth - by `flatDepth`. Where a cap applies the
 * floor is flat: the wide parts of the shape beyond the capped cone are cleared with offset rings (clearFlat).
 *
 * The medial axis is read off a Delaunay triangulation of points sampled along the outline: Voronoi edges between
 * samples that are not neighbours on the same outline, with both ends inside the shape. Islands are handled by
 * the even-odd rule.
 */
import * as geo from '../geometry/index.js';
import { createDelaunay } from '../geometry/delaunay.js';
import { makeBoundary } from './spatial.js';
import { hop, PathBuilder, roundZ, fitSlack } from './emit.js';
import { orderShapes } from './sequence.js';
import { surfaceZ, approachZ } from './profile.js';
import { halfAngleTan, vbitMaxDepth } from './tool.js';

const MAX_SITES = 60000;

/** Resample a closed ring so no gap exceeds `step`; original vertices are kept. */
function densify(ring, step) {
  const out = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]; const b = ring[(i + 1) % ring.length];
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
    for (let k = 0; k < n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return out;
}

/** Deepest allowed cut for this tool/params, and the radius at which the flat floor starts (Infinity when never). */
export function depthModel(tool, params) {
  const t = halfAngleTan(tool);
  const tipR = (tool.tip || 0) / 2;
  const start = params.startDepth || 0; // an inlay plug: the carve starts this far down; the depths below are measured from there
  const reach = Math.max(0, vbitMaxDepth(tool) - start); // the cone's own length, less what the start depth uses
  const maxDepth = Math.min(params.depth, reach);
  const flat = params.flatDepth > 0 ? Math.min(params.flatDepth, maxDepth) : maxDepth;
  return {
    t, tipR, maxDepth, flat, start,
    depthAt: (r) => Math.max(0, Math.min(flat, (r - tipR) / t)),
    radiusAtDepth: (d) => tipR + d * t,
    reach,
  };
}

/** Medial-axis graph of a shape: {nodes:[{x,y,r}], edges:[[i,j]]}. */
export function medialAxis(shape, tolerance, units, ctx = {}) {
  const rings = shape.rings.filter((r) => r.length >= 3);
  const boundary = makeBoundary(rings);
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity; let per = 0;
  for (const ring of rings) for (let i = 0; i < ring.length; i++) {
    const p = ring[i]; const q = ring[(i + 1) % ring.length];
    per += Math.hypot(q.x - p.x, q.y - p.y);
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x; if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
  }
  const step = Math.max(tolerance * 2, per / (MAX_SITES * 0.8), 1e-4);
  const dt = createDelaunay(minX, minY, maxX, maxY);
  const scale = Math.max(maxX - minX, maxY - minY, 1e-6);
  const info = []; // per site (index - 3): [ring, position, ringLength]
  const seen = new Map();
  let seed = 12345;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  rings.forEach((ring, ri) => {
    const pts = densify(ring, step);
    pts.forEach((p, pi) => {
      const jx = p.x + rnd() * scale * 1e-9; const jy = p.y + rnd() * scale * 1e-9;
      const idx = dt.insert(jx, jy);
      if (idx - 3 === info.length) info.push([ri, pi, pts.length]);
      seen.set(idx, 1);
    });
  });
  const adjacent = (a, b) => {
    const x = info[a - 3]; const y = info[b - 3];
    if (!x || !y || x[0] !== y[0]) return false;
    const d = Math.abs(x[1] - y[1]);
    return d <= 1 || d >= x[2] - 1;
  };
  const { xs, ys, V, A } = dt;
  const T = dt.triCount;
  // circumcentre of every triangle that has only real sites
  const cc = new Array(T);
  const nodeOf = new Int32Array(T).fill(-1);
  const nodes = [];
  const nodeFor = (t) => {
    if (nodeOf[t] >= 0) return nodeOf[t];
    const a = V[3 * t]; const b = V[3 * t + 1]; const c = V[3 * t + 2];
    if (a < 3 || b < 3 || c < 3) { nodeOf[t] = -2; return -2; }
    const ax = xs[a]; const ay = ys[a]; const bx = xs[b] - ax; const by = ys[b] - ay; const cx = xs[c] - ax; const cy = ys[c] - ay;
    const d = 2 * (bx * cy - by * cx);
    if (Math.abs(d) < 1e-18) { nodeOf[t] = -2; return -2; }
    const ux = (cy * (bx * bx + by * by) - by * (cx * cx + cy * cy)) / d;
    const uy = (bx * (cx * cx + cy * cy) - cx * (bx * bx + by * by)) / d;
    const x = ax + ux; const y = ay + uy;
    if (!boundary.inside(x, y)) { nodeOf[t] = -2; return -2; }
    const r = boundary.distance(x, y);
    nodeOf[t] = nodes.length; nodes.push({ x, y, r });
    return nodeOf[t];
  };
  const edges = [];
  for (let t = 0; t < T; t++) {
    for (let i = 0; i < 3; i++) {
      const u = A[3 * t + i];
      if (u < t) continue; // also skips -1
      const a = V[3 * t + ((i + 1) % 3)]; const b = V[3 * t + ((i + 2) % 3)];
      if (a < 3 || b < 3 || adjacent(a, b)) continue;
      const n = nodeFor(t); const m = nodeFor(u);
      if (n >= 0 && m >= 0 && n !== m) edges.push([n, m]);
    }
    if ((t & 4095) === 0 && ctx.progress) ctx.progress(0.5 * (t / T));
  }
  return { nodes, edges, boundary };
}

/** Douglas-Peucker in 3D on [{x,y,z}] with tolerance tol. */
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = 1; keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [lo, hi] = stack.pop();
    const a = pts[lo]; const b = pts[hi];
    const dx = b.x - a.x; const dy = b.y - a.y; const dz = b.z - a.z; const l2 = dx * dx + dy * dy + dz * dz;
    let bi = -1; let bd = tol;
    for (let i = lo + 1; i < hi; i++) {
      const p = pts[i];
      const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy + (p.z - a.z) * dz) / l2));
      const d = Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy), p.z - (a.z + t * dz));
      if (d > bd) { bd = d; bi = i; }
    }
    if (bi >= 0) { keep[bi] = 1; stack.push([lo, bi], [bi, hi]); }
  }
  return pts.filter((_, i) => keep[i]);
}

export function vcarveToolpath({ shapes, tool, job, params, rest = null }, ctx = {}) {
  const clearBit = rest && rest.op && rest.op.type === 'pocket' ? rest.tool : null; // another bit clears the level area
  const progress = ctx.progress || (() => {});
  const warnings = [];
  const units = job.units;
  const model = depthModel(tool, params);
  const top = surfaceZ(job);
  const zOf = (r) => roundZ(top - model.start - model.depthAt(r));
  const pb = new PathBuilder();
  const clear = approachZ(job, top, params.clearance);
  const eps = units === 'in' ? 1e-5 : 2e-4;
  const minR = model.tipR + eps; // narrower than the tip: nothing to cut
  if (params.depth > model.reach + 1e-9) {
    warnings.push({ code: 'bit-reach', message: model.start ? `The ${tool.angle}° bit only reaches ${+(model.reach + model.start).toFixed(3)} ${units} deep at its full width; with the start depth that leaves ${+model.reach.toFixed(3)} ${units}, and the maximum depth is limited to that.` : `The ${tool.angle}° bit only reaches ${+model.reach.toFixed(3)} ${units} deep at its full width; the maximum depth is limited to that.` });
  }
  let limited = false; let narrow = 0; let emptyShapes = 0;

  orderShapes(shapes, params.optimize === true).forEach((shape) => {
    const si = shapes.indexOf(shape);
    const label = shape.name || `Shape ${si + 1}`;
    const sub = (f) => progress((si + f) / shapes.length);
    if (!shape.rings || !shape.rings.length) { emptyShapes++; return; }
    const { nodes, edges } = medialAxis(shape, params.tolerance, units, { progress: (f) => sub(f * 0.6) });
    // graph over nodes whose radius the tip can follow
    const usable = nodes.map((n) => n.r > minR);
    const adj = nodes.map(() => []);
    const used = [];
    edges.forEach(([a, b]) => {
      if (!usable[a] && !usable[b]) { narrow++; return; }
      if (!usable[a] || !usable[b]) {
        // clip the edge where the radius crosses the tip radius
        const na = nodes[a]; const nb = nodes[b];
        const ra = na.r - minR; const rb = nb.r - minR;
        const t = ra / (ra - rb);
        const hit = { x: na.x + (nb.x - na.x) * t, y: na.y + (nb.y - na.y) * t, r: minR };
        const hi = nodes.push(hit) - 1; usable.push(true); adj.push([]);
        const [good, far] = usable[a] ? [a, b] : [b, a];
        void far;
        const id = used.length; used.push([good, hi]); adj[good].push([hi, id]); adj[hi].push([good, id]);
        return;
      }
      const id = used.length; used.push([a, b]); adj[a].push([b, id]); adj[b].push([a, id]);
    });
    if (!used.length) { warnings.push({ code: 'empty', message: `${label}: nothing is wide enough for the bit tip (${+(model.tipR * 2).toFixed(3)} ${units}) - no V-carve generated.` }); return; }
    if (!params.clearFlat && !clearBit && nodes.some((n) => n.r > model.radiusAtDepth(model.flat) + eps)) limited = true;

    // visit edges: chains from leaves first, then everything else; link chains through already-cut edges
    const done = new Uint8Array(used.length);
    let remaining = used.length;
    const degree = (n) => adj[n].length;
    const startNodes = () => { const leaves = []; const others = []; for (let n = 0; n < adj.length; n++) if (adj[n].some(([, id]) => !done[id])) (degree(n) === 1 ? leaves : others).push(n); return leaves.length ? leaves : others; };
    const nodeZ = (n) => zOf(nodes[n].r);
    let at = -1; // node the cutter currently sits on (and is cut)
    const emit = (chain) => {
      const pts = simplify(chain.map((n) => ({ x: nodes[n].x, y: nodes[n].y, z: nodeZ(n) })), Math.max(params.tolerance * 0.5, eps));
      for (let k = 1; k < pts.length; k++) pb.cut(roundXY(pts[k].x), roundXY(pts[k].y), pts[k].z);
    };
    const bfsTo = (from) => { // shortest path (in hops) over any edge to a node with an unused edge
      const prev = new Map([[from, -1]]); const q = [from];
      for (let h = 0; h < q.length; h++) {
        const n = q[h];
        if (n !== from && adj[n].some(([, id]) => !done[id])) { const path = []; for (let c = n; c !== -1; c = prev.get(c)) path.push(c); return path.reverse(); }
        for (const [m] of adj[n]) if (!prev.has(m)) { prev.set(m, n); q.push(m); }
      }
      return null;
    };
    let guard = 0;
    while (remaining > 0 && guard++ < used.length * 4 + 10) {
      let start;
      if (at >= 0) {
        if (adj[at].some(([, id]) => !done[id])) start = at;
        else {
          const path = bfsTo(at);
          if (path) { emit(path); start = path.at(-1); } // travel along cut channels
        }
      }
      if (start === undefined) {
        const cands = startNodes();
        let best = cands[0]; let bd = Infinity;
        if (pb.x !== null) for (const n of cands) { const d = Math.hypot(nodes[n].x - pb.x, nodes[n].y - pb.y); if (d < bd) { bd = d; best = n; } }
        start = best;
        const sx = roundXY(nodes[start].x); const sy = roundXY(nodes[start].y);
        hop(pb, job, sx, sy, clear, params);
        pb.plunge(nodeZ(start));
      }
      // walk greedily along unused edges, preferring the straightest continuation
      const chain = [start]; let cur = start; let prevDir = null;
      for (;;) {
        let pick = null; let bs = -Infinity;
        for (const [m, id] of adj[cur]) {
          if (done[id]) continue;
          const dx = nodes[m].x - nodes[cur].x; const dy = nodes[m].y - nodes[cur].y; const l = Math.hypot(dx, dy) || 1;
          const score = prevDir ? (dx * prevDir[0] + dy * prevDir[1]) / l : 0;
          if (score > bs) { bs = score; pick = [m, id, dx / l, dy / l]; }
        }
        if (!pick) break;
        done[pick[1]] = 1; remaining--;
        chain.push(pick[0]); prevDir = [pick[2], pick[3]]; cur = pick[0];
      }
      emit(chain);
      at = cur;
      sub(0.6 + 0.4 * (1 - remaining / used.length));
    }

    // flat floor: clear the area deeper than the flat cone would reach
    if (params.clearFlat || clearBit) {
      const rFlat = model.radiusAtDepth(model.flat);
      let region = [];
      try { region = geo.offset(shape.rings, -(rFlat + eps), { units }); } catch { region = []; }
      if (region.length) {
        const stepover = Math.max(model.tipR * 1.8, tool.diameter * 0.15, eps * 10);
        const flatZ = roundZ(top - model.start - model.flat);
        let ringsLeft = region;
        let guard2 = 0;
        const list = [];
        if (clearBit) {
          // the clearing bit empties the level area; the V-bit cuts its edge (that makes the sloped walls) and the corners
          // the clearing bit is too big to reach
          list.push(...region);
          const R = clearBit.diameter / 2;
          let reach = [];
          try { reach = geo.offset(geo.offset(region, -R, { units }), R - eps, { units }); } catch { reach = []; }
          let left = [];
          try { left = reach.length ? geo.subtract(region, reach, { units }) : region; } catch { left = []; }
          ringsLeft = left.length ? geo.offset(left, -stepover / 2, { units }) : [];
        }
        while (ringsLeft.length && guard2++ < 2000) {
          list.push(...ringsLeft);
          ringsLeft = geo.offset(ringsLeft, -stepover, { units });
        }
        const queue = list.slice();
        while (queue.length) {
          let bi = 0; let bd = Infinity;
          if (pb.x !== null) queue.forEach((ring, i) => { for (const p of ring) { const d = Math.hypot(p.x - pb.x, p.y - pb.y); if (d < bd) { bd = d; bi = i; } } });
          const ring = queue.splice(bi, 1)[0];
          let k = 0; bd = Infinity;
          ring.forEach((p, i) => { const d = pb.x === null ? i : Math.hypot(p.x - pb.x, p.y - pb.y); if (d < bd) { bd = d; k = i; } });
          const r = ring.slice(k).concat(ring.slice(0, k));
          hop(pb, job, roundXY(r[0].x), roundXY(r[0].y), clear, params);
          pb.plunge(flatZ);
          for (let i = 1; i < r.length; i++) pb.cut(roundXY(r[i].x), roundXY(r[i].y), flatZ);
          pb.cut(roundXY(r[0].x), roundXY(r[0].y), flatZ);
        }
        if (!clearBit) warnings.push({ code: 'flat-clearing', message: `${label}: the flat floor is cleared with the bit tip; it can leave ridges of up to ${+(stepover / 2 / model.t).toFixed(3)} ${units}. Use a pocket with an end mill first for a smooth floor.` });
      }
    }
  });
  pb.liftTo(job.safeZ);
  if (narrow) warnings.push({ code: 'narrower-than-tip', message: `${narrow} very narrow section(s) are thinner than the bit tip (${+(model.tipR * 2).toFixed(3)} ${units}) and were skipped.` });
  if (emptyShapes) warnings.push({ code: 'empty', message: `${emptyShapes} shape(s) had no outline to carve.` });
  if (limited) warnings.push({ code: 'depth-limited', message: `Some areas are wider than the bit can carve at the maximum depth (${+model.maxDepth.toFixed(3)} ${units}); a strip of uncut material remains there. Increase the depth or set a flat depth with floor clearing.` });
  void fitSlack;
  return { moves: pb.moves, warnings, passes: 1 };
}

const roundXY = (v) => Math.round(v * 1e6) / 1e6;
