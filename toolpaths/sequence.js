/**
 * Cutting order: which feature to visit next so the total rapid travel is small (fewer, shorter hops, and so fewer lifts).
 * This is the "open travelling-salesman path with neighbourhoods" problem. Each feature offers a few candidate connection points
 * (a hole centre; sampled vertices of a closed outline that can be entered anywhere; the two ends of an open line) and the travel
 * between two features is the shortest gap between their candidate points.
 *   up to 10 features: exact (Held-Karp dynamic programming)
 *   more:              nearest-neighbour start, then 2-opt and Or-opt improvement until nothing improves or the time budget is used
 * The result is never longer than the nearest-neighbour order (the improvement steps only accept shorter paths).
 */

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** At most `n` points of `pts`, evenly spaced, always including the first and last. */
export function samplePoints(pts, n) {
  if (pts.length <= n) return pts;
  const out = []; for (let i = 0; i < n; i++) out.push(pts[Math.round((i * (pts.length - 1)) / (n - 1))]);
  return out;
}

function gap(A, B) {
  let best = Infinity;
  for (const a of A) for (const b of B) { const d = (a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y); if (d < best) best = d; }
  return Math.sqrt(best);
}

/** Total length of visiting items in `order` (indices into `items`) from `start` (or from the first item when start is null). */
export function pathLength(items, order, start = null) {
  let L = 0; let prev = start ? [start] : null;
  for (const i of order) { if (prev) L += gap(prev, items[i].pts); prev = items[i].pts; }
  return L;
}

/** Nearest-neighbour order (what the generators did before), for comparison and as the starting point. */
export function greedyOrder(items, start = null) {
  const left = items.map((_, i) => i); const order = []; let prev = start ? [start] : null;
  while (left.length) {
    let bi = 0; let bd = Infinity;
    if (prev) left.forEach((j, k) => { const d = gap(prev, items[j].pts); if (d < bd) { bd = d; bi = k; } });
    const j = left.splice(bi, 1)[0]; order.push(j); prev = items[j].pts;
  }
  return order;
}

function heldKarp(D, d0, n) {
  const FULL = 1 << n; const dp = new Float64Array(FULL * n).fill(Infinity); const par = new Int8Array(FULL * n).fill(-1);
  for (let j = 0; j < n; j++) dp[(1 << j) * n + j] = d0[j];
  for (let m = 1; m < FULL; m++) for (let j = 0; j < n; j++) {
    const cur = dp[m * n + j]; if (!(cur < Infinity) || !(m & (1 << j))) continue;
    for (let k = 0; k < n; k++) { if (m & (1 << k)) continue; const nm = m | (1 << k); const v = cur + D[j][k]; if (v < dp[nm * n + k] - 1e-12) { dp[nm * n + k] = v; par[nm * n + k] = j; } }
  }
  let bj = 0; let bv = Infinity; for (let j = 0; j < n; j++) if (dp[(FULL - 1) * n + j] < bv) { bv = dp[(FULL - 1) * n + j]; bj = j; }
  const order = []; let m = FULL - 1; let j = bj; while (j >= 0) { order.push(j); const p = par[m * n + j]; m &= ~(1 << j); j = p; }
  return order.reverse();
}

/**
 * @param items [{pts:[{x,y}...]}]  candidate connection points per feature
 * @param opts  {start:{x,y}|null, budgetMs:number, exactUpTo:number}  start: where the tool is now (null = free choice of the first feature)
 * @returns {number[]} the visiting order (indices into items)
 */
export function orderItems(items, { start = null, budgetMs = 150, exactUpTo = 10 } = {}) {
  const n = items.length; if (n <= 1) return items.map((_, i) => i);
  const t0 = now();
  const S = n <= 40 ? 24 : n <= 150 ? 10 : n <= 500 ? 5 : 3;
  const P = items.map((it) => samplePoints(it.pts, S));
  const d0 = P.map((p) => (start ? gap([start], p) : 0));
  const big = n > 1200; // beyond this a full matrix is too large: keep the greedy order
  if (big) return greedyOrder(items.map((it, i) => ({ pts: P[i] })), start);
  const D = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { const d = gap(P[i], P[j]); D[i][j] = d; D[j][i] = d; }
  if (n <= exactUpTo) return heldKarp(D, d0, n);

  // nearest neighbour
  const order = []; const used = new Uint8Array(n); let cur = -1;
  for (let k = 0; k < n; k++) {
    let bi = -1; let bd = Infinity;
    for (let j = 0; j < n; j++) { if (used[j]) continue; const d = cur < 0 ? d0[j] : D[cur][j]; if (d < bd) { bd = d; bi = j; } }
    order.push(bi); used[bi] = 1; cur = bi;
  }
  const timeUp = () => now() - t0 > budgetMs;
  let improved = true; let rounds = 0;
  while (improved && !timeUp() && rounds++ < 60) {
    improved = false;
    // 2-opt on the open path: reverse order[i..j]
    for (let i = 0; i < n - 1 && !timeUp(); i++) {
      for (let j = i + 1; j < n; j++) {
        const a = i === 0 ? -1 : order[i - 1]; const b = order[i]; const c = order[j]; const d = j === n - 1 ? -1 : order[j + 1];
        const before = (a < 0 ? d0[b] : D[a][b]) + (d < 0 ? 0 : D[c][d]);
        const after = (a < 0 ? d0[c] : D[a][c]) + (d < 0 ? 0 : D[b][d]);
        if (after < before - 1e-9) { for (let l = i, r = j; l < r; l++, r--) { const t = order[l]; order[l] = order[r]; order[r] = t; } improved = true; }
      }
    }
    // Or-opt: move a run of 1-3 items elsewhere (either orientation), evaluated with edge deltas
    const edge = (u, v) => (v < 0 ? 0 : u < 0 ? d0[v] : D[u][v]);
    for (let len = 1; len <= 3 && !timeUp(); len++) {
      for (let i = 0; i + len <= n && !timeUp(); i++) {
        const seg = order.slice(i, i + len); const rest = order.slice(0, i).concat(order.slice(i + len));
        const a = i === 0 ? -1 : order[i - 1]; const b = i + len >= n ? -1 : order[i + len];
        const removeGain = edge(a, seg[0]) + edge(seg[len - 1], b) - edge(a, b);
        let bestD = -1e-9; let bp = -1; let brev = false;
        for (let p = 0; p <= rest.length; p++) {
          const l = p === 0 ? -1 : rest[p - 1]; const r = p === rest.length ? -1 : rest[p];
          const base = edge(l, r);
          const fwd = edge(l, seg[0]) + edge(seg[len - 1], r) - base - removeGain; if (fwd < bestD) { bestD = fwd; bp = p; brev = false; }
          const rev = edge(l, seg[len - 1]) + edge(seg[0], r) - base - removeGain; if (rev < bestD) { bestD = rev; bp = p; brev = true; }
        }
        if (bp >= 0) { const cand = rest.slice(0, bp).concat(brev ? seg.slice().reverse() : seg, rest.slice(bp)); for (let k = 0; k < n; k++) order[k] = cand[k]; improved = true; }
      }
    }
  }
  return order;
}

/** Shapes in shortest-travel order (only when `enabled`); the input array is not modified. */
export function orderShapes(shapes, enabled, start = null) {
  if (!enabled || shapes.length < 2) return shapes;
  const items = shapes.map((s) => ({ pts: samplePoints(s.rings.flat(), 24) }));
  if (items.some((it) => !it.pts.length)) return shapes;
  return orderItems(items, { start }).map((i) => shapes[i]);
}
