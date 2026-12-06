/** Spatial queries on closed rings: exact distance to the outline and inside/outside tests, both grid-accelerated. */

export function makeBoundary(rings) {
  const segs = [];
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]; const b = ring[(i + 1) % ring.length];
      segs.push([a.x, a.y, b.x, b.y]);
      for (const p of [a, b]) { if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x; if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y; }
    }
  }
  const w = Math.max(maxX - minX, 1e-9); const h = Math.max(maxY - minY, 1e-9);
  const G = Math.max(8, Math.min(512, Math.round(Math.sqrt(segs.length) * 1.5)));
  const cw = w / G; const ch = h / G; const cell = Math.max(cw, ch);
  const gx = Math.max(1, Math.ceil(w / cell)); const gy = Math.max(1, Math.ceil(h / cell));
  const grid = new Map();
  const put = (i, j, id) => { const k = i * 100003 + j; let l = grid.get(k); if (!l) grid.set(k, l = []); l.push(id); };
  segs.forEach((s, id) => {
    const len = Math.hypot(s[2] - s[0], s[3] - s[1]); const n = Math.max(1, Math.ceil(len / cell));
    for (let k = 0; k < n; k++) {
      const x0 = s[0] + ((s[2] - s[0]) * k) / n; const y0 = s[1] + ((s[3] - s[1]) * k) / n;
      const x1 = s[0] + ((s[2] - s[0]) * (k + 1)) / n; const y1 = s[1] + ((s[3] - s[1]) * (k + 1)) / n;
      const i0 = Math.floor((Math.min(x0, x1) - minX) / cell); const i1 = Math.floor((Math.max(x0, x1) - minX) / cell);
      const j0 = Math.floor((Math.min(y0, y1) - minY) / cell); const j1 = Math.floor((Math.max(y0, y1) - minY) / cell);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) put(i, j, id);
    }
  });
  const slabs = Math.max(8, Math.min(2048, segs.length));
  const sh = h / slabs;
  const slab = Array.from({ length: slabs }, () => []);
  segs.forEach((s, id) => {
    const lo = Math.max(0, Math.floor((Math.min(s[1], s[3]) - minY) / sh)); const hi = Math.min(slabs - 1, Math.floor((Math.max(s[1], s[3]) - minY) / sh));
    for (let k = lo; k <= hi; k++) slab[k].push(id);
  });
  const segDist = (s, x, y) => {
    const dx = s[2] - s[0]; const dy = s[3] - s[1]; const l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - s[0]) * dx + (y - s[1]) * dy) / l2));
    return Math.hypot(x - (s[0] + t * dx), y - (s[1] + t * dy));
  };
  return {
    segments: segs.length,
    /** Exact distance from (x, y) to the nearest outline segment. */
    distance(x, y) {
      const ci = Math.floor((x - minX) / cell); const cj = Math.floor((y - minY) / cell);
      let best = Infinity;
      const maxK = Math.max(gx, gy) + Math.max(Math.abs(ci), Math.abs(cj)) + 2;
      for (let k = 0; k <= maxK; k++) {
        for (let i = ci - k; i <= ci + k; i++) {
          for (let j = cj - k; j <= cj + k; j++) {
            if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) !== k) continue;
            const l = grid.get(i * 100003 + j); if (!l) continue;
            for (const id of l) { const d = segDist(segs[id], x, y); if (d < best) best = d; }
          }
        }
        if (best <= k * cell) break;
      }
      return best;
    },
    /** Even-odd test against all rings. */
    inside(x, y) {
      if (x < minX || x > maxX || y < minY || y > maxY) return false;
      const k = Math.min(slabs - 1, Math.max(0, Math.floor((y - minY) / sh)));
      let c = false;
      for (const id of slab[k]) {
        const s = segs[id];
        if ((s[1] <= y) !== (s[3] <= y) && x < s[0] + ((y - s[1]) / (s[3] - s[1])) * (s[2] - s[0])) c = !c;
      }
      return c;
    },
  };
}
