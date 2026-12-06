/**
 * Integer polygon boolean engine.
 *
 * Pipeline (all on an integer grid, so predicates are exact):
 *  1. Collect directed edges of both operand sets as normalised segments
 *     (p < q lexicographically) carrying signed weights per set.
 *  2. Node: split every segment at every intersection / touch point
 *     (snap-rounded; repeated until no intersections remain).
 *  3. Merge coincident segments (weights add; zero-weight segments vanish).
 *  4. Sweep line over x computes the winding number of both sets on each
 *     side of every segment.
 *  5. A segment is on the result boundary iff the boolean result differs
 *     across it. It is directed so the result lies on its left.
 *  6. Boundary segments are chained into rings (leftmost-turn rule, so
 *     pinch points yield separate rings, not figure-eights).
 *
 * Output: outer rings counter-clockwise (area > 0), holes clockwise (area < 0).
 */
import { GeometryError } from './errors.js';
import { MAX_COORD } from './tolerance.js';

export const OPS = Object.freeze(['union', 'intersect', 'difference', 'xor']);
export const FILL_RULES = Object.freeze(['evenodd', 'nonzero', 'positive', 'negative']);

const MAX_NODING_PASSES = 64;

const inside = (w, rule) => {
  switch (rule) {
    case 'evenodd': return (w & 1) !== 0;
    case 'nonzero': return w !== 0;
    case 'positive': return w > 0;
    default: return w < 0; // 'negative'
  }
};

const orient = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

// ---------------------------------------------------------------- segments

function pushSegment(list, ax, ay, bx, by, ws, wc) {
  if (ax === bx && ay === by) return;
  if (ax < bx || (ax === bx && ay < by)) {
    list.push({ px: ax, py: ay, qx: bx, qy: by, ws, wc });
  } else {
    list.push({ px: bx, py: by, qx: ax, qy: ay, ws: -ws, wc: -wc });
  }
}

function collect(rings, isClip, list) {
  for (const ring of rings) {
    const n = ring.length;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % n];
      if (Math.abs(a.x) > MAX_COORD || Math.abs(a.y) > MAX_COORD) {
        throw new GeometryError('Coordinate exceeds the engine range');
      }
      pushSegment(list, a.x, a.y, b.x, b.y, isClip ? 0 : 1, isClip ? 1 : 0);
    }
  }
}

const cmpSeg = (a, b) => a.px - b.px || a.py - b.py || a.qx - b.qx || a.qy - b.qy;

function mergeSegments(segs) {
  segs.sort(cmpSeg);
  const out = [];
  for (const s of segs) {
    const last = out[out.length - 1];
    if (last && last.px === s.px && last.py === s.py && last.qx === s.qx && last.qy === s.qy) {
      last.ws += s.ws;
      last.wc += s.wc;
    } else {
      out.push({ px: s.px, py: s.py, qx: s.qx, qy: s.qy, ws: s.ws, wc: s.wc });
    }
  }
  return out.filter((s) => s.ws !== 0 || s.wc !== 0);
}

// ----------------------------------------------------------------- noding

function findSplits(segs) {
  const splits = new Map();
  const add = (i, x, y) => {
    const s = segs[i];
    if ((x === s.px && y === s.py) || (x === s.qx && y === s.qy)) return;
    let l = splits.get(i);
    if (!l) splits.set(i, (l = []));
    l.push(x, y);
  };

  const active = [];
  for (let j = 0; j < segs.length; j++) {
    const b = segs[j];
    let w = 0;
    for (let k = 0; k < active.length; k++) {
      if (segs[active[k]].qx >= b.px) active[w++] = active[k];
    }
    active.length = w;

    const bMinY = Math.min(b.py, b.qy);
    const bMaxY = Math.max(b.py, b.qy);
    for (let k = 0; k < active.length; k++) {
      const i = active[k];
      const a = segs[i];
      if (Math.max(a.py, a.qy) < bMinY || Math.min(a.py, a.qy) > bMaxY) continue;

      const d1 = orient(a.px, a.py, a.qx, a.qy, b.px, b.py);
      const d2 = orient(a.px, a.py, a.qx, a.qy, b.qx, b.qy);
      const d3 = orient(b.px, b.py, b.qx, b.qy, a.px, a.py);
      const d4 = orient(b.px, b.py, b.qx, b.qy, a.qx, a.qy);

      if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
        const t = d3 / (d3 - d4);
        const x = Math.round(a.px + (a.qx - a.px) * t);
        const y = Math.round(a.py + (a.qy - a.py) * t);
        add(i, x, y);
        add(j, x, y);
        continue;
      }
      if (d1 === 0 && inBox(a, b.px, b.py)) add(i, b.px, b.py);
      if (d2 === 0 && inBox(a, b.qx, b.qy)) add(i, b.qx, b.qy);
      if (d3 === 0 && inBox(b, a.px, a.py)) add(j, a.px, a.py);
      if (d4 === 0 && inBox(b, a.qx, a.qy)) add(j, a.qx, a.qy);
    }
    active.push(j);
  }
  return splits;
}

const inBox = (s, x, y) =>
  x >= Math.min(s.px, s.qx) && x <= Math.max(s.px, s.qx) && y >= Math.min(s.py, s.qy) && y <= Math.max(s.py, s.qy);

function applySplits(segs, splits) {
  const out = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const flat = splits.get(i);
    if (!flat) {
      out.push(s);
      continue;
    }
    const dx = s.qx - s.px;
    const dy = s.qy - s.py;
    const len2 = dx * dx + dy * dy;
    const pts = [];
    for (let k = 0; k < flat.length; k += 2) {
      const t = (flat[k] - s.px) * dx + (flat[k + 1] - s.py) * dy;
      if (t > 0 && t < len2) pts.push({ x: flat[k], y: flat[k + 1], t });
    }
    pts.sort((u, v) => u.t - v.t);
    let cx = s.px;
    let cy = s.py;
    for (const p of pts) {
      pushSegment(out, cx, cy, p.x, p.y, s.ws, s.wc);
      cx = p.x;
      cy = p.y;
    }
    pushSegment(out, cx, cy, s.qx, s.qy, s.ws, s.wc);
  }
  return out;
}

function nodeAll(segs) {
  let cur = mergeSegments(segs);
  for (let pass = 0; pass < MAX_NODING_PASSES; pass++) {
    const splits = findSplits(cur);
    if (splits.size === 0) return cur;
    cur = mergeSegments(applySplits(cur, splits));
  }
  throw new GeometryError('Boolean noding did not converge; input is too degenerate');
}

// ------------------------------------------------------- winding via sweep

function computeWindings(segs) {
  const nonVert = [];
  const vert = [];
  segs.forEach((s, i) => {
    s.done = false;
    (s.px === s.qx ? vert : nonVert).push(i);
  });
  const starts = nonVert.slice().sort((a, b) => segs[a].px - segs[b].px);
  const ends = nonVert.slice().sort((a, b) => segs[a].qx - segs[b].qx);
  // `vert` already in (px,py) order because segs are sorted.

  let active = [];
  let si = 0;
  let ei = 0;
  let vi = 0;

  // true if segment e starts above segment a (a is active, spans e.px)
  const above = (a, e) => {
    const c = orient(a.px, a.py, a.qx, a.qy, e.px, e.py);
    if (c !== 0) return c > 0;
    if (a.px !== e.px || a.py !== e.py) throw new GeometryError('Noding invariant violated (point on segment interior)');
    const cr = (a.qx - a.px) * (e.qy - e.py) - (a.qy - a.py) * (e.qx - e.px);
    if (cr === 0) throw new GeometryError('Noding invariant violated (overlapping segments)');
    return cr > 0;
  };

  while (si < starts.length || ei < ends.length || vi < vert.length) {
    let X = Infinity;
    if (si < starts.length) X = Math.min(X, segs[starts[si]].px);
    if (ei < ends.length) X = Math.min(X, segs[ends[ei]].qx);
    if (vi < vert.length) X = Math.min(X, segs[vert[vi]].px);

    if (ei < ends.length && segs[ends[ei]].qx === X) {
      const gone = new Set();
      while (ei < ends.length && segs[ends[ei]].qx === X) gone.add(ends[ei++]);
      active = active.filter((id) => !gone.has(id));
    }

    let inserted = false;
    while (si < starts.length && segs[starts[si]].px === X) {
      const id = starts[si++];
      const e = segs[id];
      let lo = 0;
      let hi = active.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (above(segs[active[mid]], e)) lo = mid + 1;
        else hi = mid;
      }
      active.splice(lo, 0, id);
      inserted = true;
    }
    if (inserted) {
      let sS = 0;
      let sC = 0;
      for (const id of active) {
        const s = segs[id];
        if (!s.done) {
          s.rS = sS;
          s.rC = sC;
          s.done = true;
        }
        sS += s.ws;
        sC += s.wc;
      }
    }

    while (vi < vert.length && segs[vert[vi]].px === X) {
      const v = segs[vert[vi++]];
      let sS = 0;
      let sC = 0;
      for (const id of active) {
        const a = segs[id];
        if (orient(a.px, a.py, a.qx, a.qy, X, v.py) >= 0) {
          sS += a.ws;
          sC += a.wc;
        }
      }
      v.rS = sS;
      v.rC = sC;
      v.done = true;
    }
  }
}

// ------------------------------------------------------------ ring assembly

function cwHalf(ref, v) {
  const cr = ref.x * v.y - ref.y * v.x;
  if (cr < 0) return 0;
  if (cr > 0) return 1;
  return ref.x * v.x + ref.y * v.y < 0 ? 1 : 2;
}

function cwCompare(ref, a, b) {
  const ha = cwHalf(ref, a);
  const hb = cwHalf(ref, b);
  if (ha !== hb) return ha - hb;
  const cr = a.x * b.y - a.y * b.x;
  return cr < 0 ? -1 : cr > 0 ? 1 : 0;
}

function assemble(edges) {
  const outgoing = new Map();
  const key = (x, y) => `${x},${y}`;
  for (const e of edges) {
    const k = key(e.ax, e.ay);
    let l = outgoing.get(k);
    if (!l) outgoing.set(k, (l = []));
    l.push(e);
  }

  const pickNext = (cur) => {
    const cands = outgoing.get(key(cur.bx, cur.by));
    if (!cands) return null;
    if (cands.length === 1) return cands[0];
    const back = { x: cur.ax - cur.bx, y: cur.ay - cur.by };
    let best = null;
    let bestDir = null;
    for (const c of cands) {
      const dir = { x: c.bx - c.ax, y: c.by - c.ay };
      if (!best || cwCompare(back, dir, bestDir) < 0) {
        best = c;
        bestDir = dir;
      }
    }
    return best;
  };

  const rings = [];
  for (const start of edges) {
    if (start.used) continue;
    const ring = [];
    let cur = start;
    let guard = edges.length + 1;
    do {
      if (cur.used && cur !== start) throw new GeometryError('Ring assembly failed (non-manifold boundary)');
      cur.used = true;
      ring.push({ x: cur.ax, y: cur.ay });
      cur = pickNext(cur);
      if (!cur || --guard < 0) throw new GeometryError('Ring assembly failed (open boundary)');
    } while (cur !== start);
    rings.push(ring);
  }
  return rings;
}

/** Twice the signed area (exact for integer rings inside the engine range). */
export function ringArea2(ring) {
  const n = ring.length;
  if (n < 3) return 0;
  const x0 = ring[0].x;
  const y0 = ring[0].y;
  let s = 0;
  for (let i = 1; i < n - 1; i++) {
    s += (ring[i].x - x0) * (ring[i + 1].y - y0) - (ring[i].y - y0) * (ring[i + 1].x - x0);
  }
  return s;
}

/** Remove exactly-collinear vertices (and duplicates) from an integer ring. */
export function simplifyIntRing(ring) {
  let pts = ring.slice();
  let changed = true;
  while (changed && pts.length >= 3) {
    changed = false;
    const out = [];
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[(i + n - 1) % n];
      const b = pts[i];
      const c = pts[(i + 1) % n];
      if (b.x === a.x && b.y === a.y) { changed = true; continue; }
      const cr = orient(a.x, a.y, b.x, b.y, c.x, c.y);
      const dot = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y);
      if (cr === 0 && dot > 0) { changed = true; continue; }
      out.push(b);
    }
    if (changed) {
      // removing several vertices in one pass is safe only because each test used the
      // original neighbours; re-run until stable to be certain.
      pts = out;
    }
  }
  return pts.length >= 3 ? pts : [];
}

// ------------------------------------------------------------------ driver

/**
 * @param {'union'|'intersect'|'difference'|'xor'} op
 * @param {{x:number,y:number}[][]} subject integer rings
 * @param {{x:number,y:number}[][]} clip integer rings
 * @param {{subjectFill?:string, clipFill?:string}} [opts]
 * @returns {{x:number,y:number}[][]} integer rings (outer CCW, holes CW)
 */
export function booleanInt(op, subject, clip, opts = {}) {
  if (!OPS.includes(op)) throw new GeometryError(`Unknown boolean op "${op}"`);
  const subjectFill = opts.subjectFill || 'evenodd';
  const clipFill = opts.clipFill || 'evenodd';
  if (!FILL_RULES.includes(subjectFill) || !FILL_RULES.includes(clipFill)) {
    throw new GeometryError('Unknown fill rule');
  }
  if ((op === 'intersect' && (!subject.length || !clip.length)) || (op === 'difference' && !subject.length)) return [];

  const raw = [];
  collect(subject, false, raw);
  collect(clip, true, raw);
  if (raw.length === 0) return [];

  const segs = nodeAll(raw);
  if (segs.length === 0) return [];
  computeWindings(segs);

  const result = (inS, inC) => {
    switch (op) {
      case 'union': return inS || inC;
      case 'intersect': return inS && inC;
      case 'difference': return inS && !inC;
      default: return inS !== inC;
    }
  };

  const edges = [];
  for (const s of segs) {
    const rightS = s.rS;
    const rightC = s.rC;
    const leftS = rightS + s.ws;
    const leftC = rightC + s.wc;
    const resLeft = result(inside(leftS, subjectFill), inside(leftC, clipFill));
    const resRight = result(inside(rightS, subjectFill), inside(rightC, clipFill));
    if (resLeft === resRight) continue;
    if (resLeft) edges.push({ ax: s.px, ay: s.py, bx: s.qx, by: s.qy, used: false });
    else edges.push({ ax: s.qx, ay: s.qy, bx: s.px, by: s.py, used: false });
  }
  if (edges.length === 0) return [];

  return assemble(edges)
    .map(simplifyIntRing)
    .filter((r) => r.length >= 3 && ringArea2(r) !== 0);
}

// ---------------------------------------------------------------- grouping

/** 1 inside, 0 on boundary, -1 outside; coordinates doubled so midpoints stay integral. */
function classifyPoint2(px2, py2, ring) {
  let crossings = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const ax = ring[i].x * 2;
    const ay = ring[i].y * 2;
    const bx = ring[(i + 1) % n].x * 2;
    const by = ring[(i + 1) % n].y * 2;
    const c = orient(ax, ay, bx, by, px2, py2);
    if (c === 0 && px2 >= Math.min(ax, bx) && px2 <= Math.max(ax, bx) && py2 >= Math.min(ay, by) && py2 <= Math.max(ay, by)) return 0;
    if ((ay <= py2) !== (by <= py2)) {
      if (c > 0 === by > ay) crossings++;
    }
  }
  return crossings & 1 ? 1 : -1;
}

/**
 * Group oriented integer rings into polygons with holes.
 * @returns {{outer:object[], holes:object[][]}[]}
 */
export function groupInt(rings) {
  const outers = [];
  const holes = [];
  for (const r of rings) (ringArea2(r) > 0 ? outers : holes).push(r);
  const polys = outers
    .map((outer) => ({ outer, holes: [], a2: ringArea2(outer) }))
    .sort((a, b) => a.a2 - b.a2);
  for (const hole of holes) {
    const probes = [];
    for (let i = 0; i < hole.length; i++) {
      const a = hole[i];
      const b = hole[(i + 1) % hole.length];
      probes.push([a.x * 2, a.y * 2], [a.x + b.x, a.y + b.y]);
    }
    for (const poly of polys) {
      let state = 0;
      for (const [x2, y2] of probes) {
        state = classifyPoint2(x2, y2, poly.outer);
        if (state !== 0) break;
      }
      if (state === 1) {
        poly.holes.push(hole);
        break;
      }
    }
  }
  return polys.map(({ outer, holes: h }) => ({ outer, holes: h }));
}
