/**
 * Pure node-editing operations on subpaths. Every function returns NEW subpaths and never mutates its input.
 * A node reference is {sp, i}.
 */
import { cloneSubpaths, segmentCount, segmentPoints, isCurve } from './flatten.js';

const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
const len = (v) => Math.hypot(v.x, v.y);
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const fail = (msg) => { throw new RangeError(msg); };

function nodeAt(out, ref) {
  const sp = out[ref.sp];
  const n = sp && sp.nodes[ref.i];
  if (!n) fail(`no node ${ref.sp}/${ref.i}`);
  return n;
}

/** Move the listed nodes (with their handles) by (dx, dy). */
export function moveNodes(subpaths, refs, dx, dy) {
  const out = cloneSubpaths(subpaths);
  const done = new Set();
  for (const r of refs) {
    const key = `${r.sp}/${r.i}`;
    if (done.has(key)) continue;
    done.add(key);
    const n = nodeAt(out, r);
    n.x += dx; n.y += dy;
    if (n.a) { n.a.x += dx; n.a.y += dy; }
    if (n.b) { n.b.x += dx; n.b.y += dy; }
  }
  return out;
}

/**
 * Move one handle to (x, y). Smooth nodes keep the opposite handle collinear (its length is kept);
 * symmetric nodes mirror it exactly. `independent` (e.g. Alt held) treats the node as a cusp for this move.
 */
export function moveHandle(subpaths, ref, which, x, y, { independent = false } = {}) {
  if (which !== 'a' && which !== 'b') fail('handle must be "a" or "b"');
  const out = cloneSubpaths(subpaths);
  const n = nodeAt(out, ref);
  n[which] = { x, y };
  const other = which === 'a' ? 'b' : 'a';
  if (!independent && n[other] && (n.type === 'smooth' || n.type === 'symmetric')) {
    const v = sub(n[which], n);
    const l = len(v);
    if (l > 0) {
      const ol = n.type === 'symmetric' ? l : len(sub(n[other], n));
      n[other] = { x: n.x - (v.x / l) * ol, y: n.y - (v.y / l) * ol };
    }
  }
  return out;
}

/** Remove a handle (the adjacent segment becomes straighter / a line if both ends have none). */
export function removeHandle(subpaths, ref, which) {
  const out = cloneSubpaths(subpaths);
  const n = nodeAt(out, ref);
  delete n[which];
  if (!n.a && !n.b) delete n.type;
  return out;
}

/** Split segment `seg` of subpath `spIdx` at parameter t (0..1), keeping the outline identical. Returns {subpaths, index}. */
export function insertNode(subpaths, spIdx, seg, t) {
  if (!(t > 0 && t < 1)) fail('t must be strictly between 0 and 1');
  const out = cloneSubpaths(subpaths);
  const sp = out[spIdx];
  if (!sp || seg < 0 || seg >= segmentCount(sp)) fail('no such segment');
  const n0 = sp.nodes[seg];
  const n1i = (seg + 1) % sp.nodes.length;
  const n1 = sp.nodes[n1i];
  let mid;
  if (isCurve(n0, n1)) {
    const { p0, p1, p2, p3 } = segmentPoints(sp, seg);
    const q0 = lerp(p0, p1, t); const q1 = lerp(p1, p2, t); const q2 = lerp(p2, p3, t);
    const r0 = lerp(q0, q1, t); const r1 = lerp(q1, q2, t);
    const s = lerp(r0, r1, t);
    n0.b = q0;
    n1.a = q2;
    mid = { x: s.x, y: s.y, a: r0, b: r1, type: 'smooth' };
  } else mid = { ...lerp(n0, n1, t) };
  const at = seg + 1;
  sp.nodes.splice(at, 0, mid);
  return { subpaths: out, index: at };
}

/** Delete nodes. Subpaths left with fewer than 2 nodes disappear. */
export function deleteNodes(subpaths, refs) {
  const out = cloneSubpaths(subpaths);
  const bySp = new Map();
  for (const r of refs) { nodeAt(out, r); (bySp.get(r.sp) || bySp.set(r.sp, new Set()).get(r.sp)).add(r.i); }
  for (const [s, idx] of bySp) out[s].nodes = out[s].nodes.filter((_, i) => !idx.has(i));
  return out.filter((sp) => sp.nodes.length >= 2);
}

/** Turn segment `seg` into a straight line or a default curve. */
export function setSegmentType(subpaths, spIdx, seg, kind) {
  const out = cloneSubpaths(subpaths);
  const sp = out[spIdx];
  if (!sp || seg < 0 || seg >= segmentCount(sp)) fail('no such segment');
  const n0 = sp.nodes[seg];
  const n1 = sp.nodes[(seg + 1) % sp.nodes.length];
  if (kind === 'line') {
    delete n0.b; delete n1.a;
    if (!n0.a && !n0.b) delete n0.type;
    if (!n1.a && !n1.b) delete n1.type;
  } else if (kind === 'curve') {
    if (!n0.b) n0.b = lerp(n0, n1, 1 / 3);
    if (!n1.a) n1.a = lerp(n0, n1, 2 / 3);
  } else fail('kind must be "line" or "curve"');
  return out;
}

/** Set node type. 'smooth'/'symmetric' also make sure the node has two collinear handles. */
export function setNodeType(subpaths, refs, type) {
  if (!['cusp', 'smooth', 'symmetric'].includes(type)) fail('unknown node type');
  const out = cloneSubpaths(subpaths);
  for (const r of refs) {
    const sp = out[r.sp];
    const n = nodeAt(out, r);
    if (type === 'cusp') { n.type = 'cusp'; continue; }
    const cnt = sp.nodes.length;
    const prev = sp.closed || r.i > 0 ? sp.nodes[(r.i - 1 + cnt) % cnt] : null;
    const next = sp.closed || r.i < cnt - 1 ? sp.nodes[(r.i + 1) % cnt] : null;
    if (!prev && !next) continue;
    const ref = sub(next || n, prev || n); // tangent direction
    const tl = len(ref);
    if (!(tl > 0)) continue;
    const dir = { x: ref.x / tl, y: ref.y / tl };
    const lenA = prev ? len(sub(n, prev)) / 3 : 0;
    const lenB = next ? len(sub(next, n)) / 3 : 0;
    const keep = n.a && n.b ? len(sub(n.a, n)) : null;
    const la = type === 'symmetric' ? (keep ?? Math.min(lenA || lenB, lenB || lenA)) : (keep ?? lenA);
    const lb = type === 'symmetric' ? la : (n.b ? len(sub(n.b, n)) : lenB);
    if (prev) n.a = { x: n.x - dir.x * la, y: n.y - dir.y * la };
    if (next) n.b = { x: n.x + dir.x * lb, y: n.y + dir.y * lb };
    n.type = type;
  }
  return out;
}

/** Close an open subpath (a segment from its last node to its first is added). */
export function closeSubpath(subpaths, spIdx) {
  const out = cloneSubpaths(subpaths);
  const sp = out[spIdx];
  if (!sp) fail('no such subpath');
  if (sp.nodes.length < 3) fail('a closed path needs at least 3 nodes');
  sp.closed = true;
  return out;
}

/**
 * Open a subpath at node i. Closed: becomes one open path starting and ending at that node.
 * Open: split into two open paths there.
 */
export function breakAtNode(subpaths, spIdx, i) {
  const out = cloneSubpaths(subpaths);
  const sp = out[spIdx];
  if (!sp || i < 0 || i >= sp.nodes.length) fail('no such node');
  const n = sp.nodes.length;
  if (sp.closed) {
    const rot = [];
    for (let k = 0; k < n; k++) rot.push(sp.nodes[(i + k) % n]);
    const first = rot[0];
    const lastCopy = { x: first.x, y: first.y };
    if (first.a) { lastCopy.a = first.a; delete first.a; }
    if (!first.b) delete first.type;
    delete first.type;
    delete lastCopy.type;
    rot.push(lastCopy);
    out[spIdx] = { closed: false, nodes: rot };
    return out;
  }
  if (i === 0 || i === n - 1) fail('cannot split an open path at its end');
  const left = sp.nodes.slice(0, i + 1);
  const right = sp.nodes.slice(i);
  const nodeL = left[left.length - 1];
  const nodeR = { x: nodeL.x, y: nodeL.y, ...(nodeL.b ? { b: nodeL.b } : {}) };
  delete nodeL.b; delete nodeL.type;
  right[0] = nodeR;
  out.splice(spIdx, 1, { closed: false, nodes: left }, { closed: false, nodes: right });
  return out;
}

/**
 * Join open subpaths whose end points lie within `tol` of each other. A chain whose two ends meet is closed.
 * Returns {subpaths, joined} where joined counts the joins made.
 */
export function joinOpenSubpaths(subpaths, tol) {
  const paths = cloneSubpaths(subpaths);
  const open = paths.filter((p) => !p.closed && p.nodes.length >= 2);
  const closed = paths.filter((p) => p.closed || p.nodes.length < 2);
  let joined = 0;
  const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) <= tol;
  const rev = (p) => { p.nodes.reverse(); for (const n of p.nodes) { const t = n.a; if (n.b) n.a = n.b; else delete n.a; if (t) n.b = t; else delete n.b; } };
  let progress = true;
  while (progress) {
    progress = false;
    for (let i = 0; i < open.length && !progress; i++) {
      const p = open[i];
      for (let j = 0; j < open.length && !progress; j++) {
        if (i === j) continue;
        const q = open[j];
        const pe = p.nodes[p.nodes.length - 1];
        // p.end ~ q.start ; p.end ~ q.end (reverse q)
        if (near(pe, q.nodes[0]) || near(pe, q.nodes[q.nodes.length - 1])) {
          if (!near(pe, q.nodes[0])) rev(q);
          const q0 = q.nodes[0];
          if (q0.b) pe.b = q0.b;
          p.nodes.push(...q.nodes.slice(1));
          open.splice(j, 1);
          joined++;
          progress = true;
        }
      }
    }
  }
  const result = [...closed];
  for (const p of open) {
    const f = p.nodes[0];
    const l = p.nodes[p.nodes.length - 1];
    if (p.nodes.length >= 4 && near(f, l)) {
      if (l.a) f.a = l.a;
      p.nodes.pop();
      p.closed = true;
      joined++;
    }
    result.push(p);
  }
  return { subpaths: result, joined };
}

/** Reverse the direction of a subpath. */
export function reverseSubpath(subpaths, spIdx) {
  const out = cloneSubpaths(subpaths);
  const sp = out[spIdx];
  if (!sp) fail('no such subpath');
  sp.nodes.reverse();
  for (const n of sp.nodes) {
    const a = n.a; const b = n.b;
    if (b) n.a = b; else delete n.a;
    if (a) n.b = a; else delete n.b;
  }
  return out;
}

/** Find the segment of subpath nearest to p (by flattened distance). Returns {seg, t, dist} or null. */
export function nearestOnSubpath(sp, p, samples = 24) {
  let best = null;
  const segs = segmentCount(sp);
  for (let s = 0; s < segs; s++) {
    const seg = segmentPoints(sp, s);
    const curve = isCurve(seg.p0, seg.p3);
    const n = curve ? samples : 1;
    let prev = seg.p0;
    for (let k = 1; k <= n; k++) {
      const t1 = k / n;
      const u = 1 - t1;
      const cur = curve
        ? {
          x: u * u * u * seg.p0.x + 3 * u * u * t1 * seg.p1.x + 3 * u * t1 * t1 * seg.p2.x + t1 * t1 * t1 * seg.p3.x,
          y: u * u * u * seg.p0.y + 3 * u * u * t1 * seg.p1.y + 3 * u * t1 * t1 * seg.p2.y + t1 * t1 * t1 * seg.p3.y,
        }
        : seg.p3;
      const dx = cur.x - prev.x;
      const dy = cur.y - prev.y;
      const l2 = dx * dx + dy * dy;
      const f = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - prev.x) * dx + (p.y - prev.y) * dy) / l2));
      const d = Math.hypot(p.x - (prev.x + dx * f), p.y - (prev.y + dy * f));
      if (!best || d < best.dist) best = { seg: s, t: ((k - 1) + f) / n, dist: d };
      prev = cur;
    }
  }
  return best;
}
