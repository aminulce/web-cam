/**
 * Arc fitting: turns runs of short straight cuts (at one Z) into circular arcs for G2/G3.
 *
 * A run is accepted as one arc when
 *  - at least `minSegments` consecutive cut moves turn the same way,
 *  - every vertex lies within `tol` of one circle through the run's first and last points,
 *  - the straight chords stay within `tol` of that circle (so the arc does not wander from the original path by more than 2·tol),
 *  - the sweep is below `maxSweep`, and the radius is neither tiny nor huge.
 * The centre is placed on the perpendicular bisector of the chord, so the start and end are exactly the same distance from it
 * (controllers refuse arcs whose start and end radii differ).
 */
const TWO_PI = Math.PI * 2;

/** Best arc for points[0..n-1] (n >= 3) or null. Returns {cx, cy, r, cw, sweep}. */
export function fitArc(pts, tol, { maxSweep = Math.PI, minRadius = 10 * tol, maxRadius = 1e5 } = {}) {
  const n = pts.length;
  const a = pts[0]; const b = pts[n - 1];
  const dx = b.x - a.x; const dy = b.y - a.y; const chord = Math.hypot(dx, dy);
  if (chord < 1e-9) return null; // closed loops are split by the caller
  // Kasa least-squares circle for the centre direction
  let sx = 0; let sy = 0; for (const p of pts) { sx += p.x; sy += p.y; }
  const mx = sx / n; const my = sy / n;
  let suu = 0; let svv = 0; let suv = 0; let suuu = 0; let svvv = 0; let suvv = 0; let svuu = 0;
  for (const p of pts) { const u = p.x - mx; const v = p.y - my; suu += u * u; svv += v * v; suv += u * v; suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u; }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-12 * Math.max(1, suu * svv)) return null; // collinear
  const uc = (svv * (suuu + suvv) - suv * (svvv + svuu)) / (2 * det);
  const vc = (suu * (svvv + svuu) - suv * (suuu + suvv)) / (2 * det);
  // centre constrained to the chord's perpendicular bisector
  const nx = -dy / chord; const ny = dx / chord; const midx = (a.x + b.x) / 2; const midy = (a.y + b.y) / 2;
  const h = (mx + uc - midx) * nx + (my + vc - midy) * ny;
  const cx = midx + nx * h; const cy = midy + ny * h;
  const r = Math.hypot(a.x - cx, a.y - cy);
  if (!(r >= minRadius && r <= maxRadius)) return null;
  for (const p of pts) if (Math.abs(Math.hypot(p.x - cx, p.y - cy) - r) > tol) return null;
  // direction and sweep
  let cross = 0; let sweep = 0; let prev = Math.atan2(a.y - cy, a.x - cx);
  for (let i = 1; i < n; i++) {
    const ang = Math.atan2(pts[i].y - cy, pts[i].x - cx); let d = ang - prev;
    while (d > Math.PI) d -= TWO_PI; while (d < -Math.PI) d += TWO_PI;
    if (i === 1) cross = Math.sign(d); else if (Math.sign(d) !== cross || d === 0) return null; // must keep turning the same way
    sweep += d; prev = ang;
    // chord sag between consecutive vertices
    const c = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (r - Math.sqrt(Math.max(0, r * r - (c / 2) * (c / 2))) > tol) return null;
  }
  if (Math.abs(sweep) > maxSweep || Math.abs(sweep) < 1e-6) return null;
  return { cx, cy, r, cw: sweep < 0, sweep };
}

/**
 * @param {{type:string,x:number,y:number,z:number}[]} moves a toolpath
 * @returns {object[]} the same path with runs of cuts replaced by {type:'arc', cw, x, y, z, cx, cy} (cx, cy absolute centre)
 */
export function fitArcs(moves, tol, { minSegments = 4 } = {}) {
  const out = [];
  let i = 0;
  const flat = (m) => m.type === 'cut';
  while (i < moves.length) {
    const m = moves[i];
    const prev = i > 0 ? moves[i - 1] : null;
    if (!flat(m) || !prev || prev.z !== m.z) { out.push(m); i++; continue; }
    // collect the maximal run of same-Z cuts starting from `prev`
    let j = i; while (j + 1 < moves.length && flat(moves[j + 1]) && moves[j + 1].z === m.z) j++;
    // greedily take arcs from the run [i-1 .. j]
    let s = i - 1;
    while (s < j) {
      let best = null; let bestEnd = -1;
      // grow the candidate while it stays a valid arc; allow one miss-free extension at a time
      let e = s + minSegments;
      while (e <= j) {
        const fit = fitArc(moves.slice(s, e + 1), tol);
        if (fit) { best = fit; bestEnd = e; e++; } else if (bestEnd >= 0) break; else e++; if (bestEnd < 0 && e > s + minSegments + 2) break;
      }
      if (best) { const end = moves[bestEnd]; out.push({ type: 'arc', cw: best.cw, x: end.x, y: end.y, z: end.z, cx: best.cx, cy: best.cy }); s = bestEnd; }
      else { out.push(moves[s + 1]); s++; }
    }
    i = j + 1;
  }
  return out;
}
