/**
 * Test helpers. The oracles here are deliberately independent of the geometry
 * library (own winding / distance code) so they can catch library bugs.
 */

export const rect = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];

export const circle = (cx, cy, r, n = 64) =>
  Array.from({ length: n }, (_, i) => ({ x: cx + r * Math.cos((2 * Math.PI * i) / n), y: cy + r * Math.sin((2 * Math.PI * i) / n) }));

export const poly = (...xy) => xy.map(([x, y]) => ({ x, y }));

/** Deterministic PRNG (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  next.range = (lo, hi) => lo + next() * (hi - lo);
  return next;
}

/** Shoelace sum over rings (independent of library ringArea). */
export function area(rings) {
  let s = 0;
  for (const r of rings) {
    for (let i = 0; i < r.length; i++) {
      const a = r[i];
      const b = r[(i + 1) % r.length];
      s += a.x * b.y - b.x * a.y;
    }
  }
  return s / 2;
}

export const ringAreaOf = (r) => area([r]);

/** Winding number of point p w.r.t. all rings (sum). */
export function winding(p, rings) {
  let w = 0;
  for (const r of rings) {
    for (let i = 0; i < r.length; i++) {
      const a = r[i];
      const b = r[(i + 1) % r.length];
      if (a.y <= p.y) {
        if (b.y > p.y && (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y) > 0) w++;
      } else if (b.y <= p.y && (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y) < 0) w--;
    }
  }
  return w;
}

export function inside(p, rings, rule) {
  const w = winding(p, rings);
  switch (rule) {
    case 'nonzero': return w !== 0;
    case 'positive': return w > 0;
    case 'negative': return w < 0;
    default: return (w & 1) !== 0;
  }
}

/** Distance from p to the nearest edge of any ring. */
export function distToEdges(p, rings) {
  let best = Infinity;
  for (const r of rings) {
    for (let i = 0; i < r.length; i++) {
      const a = r[i];
      const b = r[(i + 1) % r.length];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const l2 = dx * dx + dy * dy;
      let t = l2 === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
      t = Math.max(0, Math.min(1, t));
      best = Math.min(best, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
    }
  }
  return best;
}

export function bounds(rings) {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const r of rings) for (const p of r) {
    b.minX = Math.min(b.minX, p.x); b.maxX = Math.max(b.maxX, p.x);
    b.minY = Math.min(b.minY, p.y); b.maxY = Math.max(b.maxY, p.y);
  }
  return b;
}

/** Star-shaped simple polygon with random radii. */
export function randomStar(rand, cx, cy, rMin, rMax, n) {
  const angles = Array.from({ length: n }, () => rand() * 2 * Math.PI).sort((a, b) => a - b);
  return angles.map((a) => {
    const r = rand.range(rMin, rMax);
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });
}

/** Random (usually self-intersecting) polyline polygon. */
export const randomScribble = (rand, n, size) =>
  Array.from({ length: n }, () => ({ x: +rand.range(0, size).toFixed(3), y: +rand.range(0, size).toFixed(3) }));

/** Polygon on a coarse integer grid: lots of collinear / coincident edges. */
export const randomGridPoly = (rand, n, g) => Array.from({ length: n }, () => ({ x: rand.int(0, g), y: rand.int(0, g) }));

/** Fake timers for autosave tests. */
export function fakeTimers() {
  let t = 0;
  let id = 0;
  const pending = new Map();
  return {
    setTimer(fn, ms) { const i = ++id; pending.set(i, { fn, at: t + ms }); return i; },
    clearTimer(i) { pending.delete(i); },
    advance(ms) {
      t += ms;
      for (const [i, p] of [...pending]) if (p.at <= t) { pending.delete(i); p.fn(); }
    },
    pendingCount: () => pending.size,
    now: () => 1_700_000_000_000 + t,
  };
}

/** Total edge length of a set of rings (bounds the area change caused by 1-micron snapping). */
export function perimeter(rings) {
  let s = 0;
  for (const r of rings) for (let i = 0; i < r.length; i++) s += Math.hypot(r[i].x - r[(i + 1) % r.length].x, r[i].y - r[(i + 1) % r.length].y);
  return s;
}
/** Snap-rounding moves a vertex by at most 0.5/scale per axis (0.00071 mm at the mm grid). */
export const snapAreaTol = (rings) => perimeter(rings) * 0.0008 + 1e-6;

/** A raw (file-style) v3 shape with polygon subpaths; `rings` are closed polygons. */
export const rawShape = (id, name, rings, extra = {}) => ({
  id, name, kind: 'path', fill: 'evenodd', group: null,
  subpaths: rings.map((r) => ({ closed: true, nodes: r.map((p) => ({ ...p })) })), ...extra,
});
