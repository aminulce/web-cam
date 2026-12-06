/**
 * Holding tabs for profile cuts. A tab is a bridge of material left standing on the contour: on every pass below the tab top
 * the cutter rises over the tab at 45 degrees, crosses it at the tab top height and drops back down.
 */
import { dist, roundZ } from './emit.js';

/** Cumulative arc length at each vertex of a closed ring, and the total length. */
export function arcTable(ring) {
  const cum = [0];
  for (let i = 1; i < ring.length; i++) cum.push(cum[i - 1] + dist(ring[i - 1], ring[i]));
  return { cum, length: cum[ring.length - 1] + dist(ring[ring.length - 1], ring[0]) };
}

/** Point at arc length s (0 <= s < length) of a closed ring. */
export function pointAt(ring, table, s) {
  const { cum, length } = table;
  s = ((s % length) + length) % length;
  let lo = 0; let hi = ring.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (cum[mid] <= s) lo = mid; else hi = mid - 1; }
  const a = ring[lo]; const b = ring[(lo + 1) % ring.length];
  const e = (lo + 1 < ring.length ? cum[lo + 1] : length) - cum[lo];
  const t = e > 0 ? (s - cum[lo]) / e : 0;
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** Arc length of the point of the ring nearest to p. */
export function arcPosition(ring, table, p) {
  const { cum, length } = table;
  let best = 0; let bd = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]; const b = ring[(i + 1) % ring.length];
    const dx = b.x - a.x; const dy = b.y - a.y; const l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    const d = Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
    if (d < bd) { bd = d; best = cum[i] + t * Math.sqrt(l2); }
  }
  return Math.min(best, length);
}

const circ = (a, b, length) => { const d = Math.abs(a - b) % length; return Math.min(d, length - d); };

/**
 * Tab centres for one closed contour. Tabs are spaced evenly; there are never more than fit with room for the two 45-degree
 * shoulders (`reach` = half the tab width plus the tab height on each side) and a gap of the same size between tabs.
 * @returns {{points:{x:number,y:number}[], count:number, wanted:number}}
 */
export function tabCenters(ring, count, halfWidth, tabHeight) {
  const table = arcTable(ring);
  const reach = halfWidth + tabHeight;
  const fit = Math.floor(table.length / (2.5 * reach));
  const n = Math.max(0, Math.min(count, fit));
  const points = [];
  for (let k = 0; k < n; k++) points.push(pointAt(ring, table, ((k + 0.5) * table.length) / n));
  return { points, count: n, wanted: count };
}

/** True when the ring point `p` lies where a tab (including its shoulders) can be: unsafe as a place to plunge or start a pass. */
export function inTabZone(ring, table, p, centers, reach) {
  if (!centers.length) return false;
  const s = arcPosition(ring, table, p);
  return centers.some((c) => circ(s, arcPosition(ring, table, c), table.length) < reach + 1e-9);
}

/**
 * Cut once around the ring at depth z, rising over the tabs to `tabTop`. Precondition: the cutter is at ring[0] at depth z,
 * and ring[0] is outside every tab zone.
 */
export function cutRingWithTabs(pb, ring, z, centers, halfWidth, tabTop) {
  const table = arcTable(ring);
  const L = table.length;
  const h = tabTop - z;
  const cs = centers.map((c) => arcPosition(ring, table, c));
  const zAt = (s) => {
    let up = 0;
    for (const c of cs) {
      const d = circ(s, c, L);
      const v = d <= halfWidth ? h : d <= halfWidth + h ? h - (d - halfWidth) : 0;
      if (v > up) up = v;
    }
    return roundZ(z + up);
  };
  const marks = new Set(table.cum);
  for (const c of cs) for (const off of [-halfWidth - h, -halfWidth, halfWidth, halfWidth + h]) marks.add(((c + off) % L + L) % L);
  const sorted = [...marks].filter((s) => s >= 0 && s < L).sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i++) {
    const p = pointAt(ring, table, sorted[i]);
    pb.cut(p.x, p.y, zAt(sorted[i]));
  }
  pb.cut(ring[0].x, ring[0].y, zAt(0));
}
