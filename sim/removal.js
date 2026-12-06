/**
 * Material-removal simulation on a height field (a "dexel" grid: one top height per cell).
 * Pure code, no DOM, so it can be tested in Node. All lengths are millimetres.
 *
 *   const f = createField({ minX, minY, maxX, maxY, topZ, bottomZ, cell })
 *   cutPath(f, tool, points)   // points: [{x,y,z}] polyline of the tool tip; stamps the tool along it
 *   volumeRemoved(f)           // mm^3
 *
 * A tool is { type: 'endmill'|'ball'|'vbit'|'drill', diameter, angle?, tip? }. The height of the cutting surface above the
 * tip at distance d from the axis is: flat 0, ball R-sqrt(R^2-d^2), V (d-tip/2)/tan(angle/2), drill cone d/tan(angle/2).
 * Material is only removed down to bottomZ (the spoilboard is not modelled).
 */
export function toolProfile(tool) {
  const R = tool.diameter / 2;
  switch (tool.type) {
    case 'ball': return { R, kind: 'ball', h: (d) => R - Math.sqrt(Math.max(0, R * R - d * d)) };
    case 'vbit': { const t = (tool.tip || 0) / 2; const k = 1 / Math.tan(((tool.angle || 90) * Math.PI) / 360); return { R, kind: 'v', k, t, h: (d) => (d <= t ? 0 : (d - t) * k) }; }
    case 'drill': { const k = 1 / Math.tan(((tool.angle || 118) * Math.PI) / 360); return { R, kind: 'v', k, t: 0, h: (d) => d * k }; }
    default: return { R, kind: 'flat', h: () => 0 };
  }
}

export function createField({ minX, minY, maxX, maxY, topZ, bottomZ, cell }) {
  if (!(cell > 0) || !(maxX > minX) || !(maxY > minY) || !(topZ > bottomZ)) throw new Error('bad stock for the simulation');
  const cols = Math.max(1, Math.ceil((maxX - minX) / cell)); const rows = Math.max(1, Math.ceil((maxY - minY) / cell));
  if (cols * rows > 4e6) throw new Error('simulation grid too large; use a larger cell');
  return { minX, minY, maxX, maxY, topZ, bottomZ, cell, cols, rows, z: new Float32Array(cols * rows).fill(topZ) };
}
export const resetField = (f) => { f.z.fill(f.topZ); };

/** Lower the field under the tool placed with its tip at (x, y, z). */
export function stamp(f, prof, x, y, z) {
  const { R, h } = prof; const c = f.cell;
  const i0 = Math.max(0, Math.floor((x - R - f.minX) / c)); const i1 = Math.min(f.cols - 1, Math.floor((x + R - f.minX) / c));
  const j0 = Math.max(0, Math.floor((y - R - f.minY) / c)); const j1 = Math.min(f.rows - 1, Math.floor((y + R - f.minY) / c));
  for (let j = j0; j <= j1; j++) {
    const cy = f.minY + (j + 0.5) * c - y;
    for (let i = i0; i <= i1; i++) {
      const cx = f.minX + (i + 0.5) * c - x; const d = Math.hypot(cx, cy); if (d > R) continue;
      let zz = z + h(d); if (zz < f.bottomZ) zz = f.bottomZ; const k = j * f.cols + i; if (zz < f.z[k]) f.z[k] = zz;
    }
  }
}

/**
 * Sweep the tool along one straight move exactly: for every cell centre near the move, find where along the move the tool
 * surface is lowest over that cell, and lower the cell to it. No stepping, so no scalloping between stamps. On a level move
 * that is the closest point; on a sloped move it lies further down the slope (worked out exactly for flat, ball, V and drill
 * profiles). A move with no XY length (a plunge) lowers the cells under the tool to the lowest tip height.
 */
export function cutSegment(f, prof, a, b) {
  const { R, h } = prof; const c = f.cell; const dx = b.x - a.x; const dy = b.y - a.y; const L2 = dx * dx + dy * dy;
  const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - R - f.minX) / c)); const i1 = Math.min(f.cols - 1, Math.floor((Math.max(a.x, b.x) + R - f.minX) / c));
  const j0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - R - f.minY) / c)); const j1 = Math.min(f.rows - 1, Math.floor((Math.max(a.y, b.y) + R - f.minY) / c));
  const R2 = R * R; const flat = L2 < 1e-12; const zLow = Math.min(a.z, b.z); const dz = b.z - a.z; const bottom = f.bottomZ; const zs = f.z;
  const L = Math.sqrt(L2); const m = flat ? 0 : dz / L; const kind = !flat && Math.abs(dz) > 1e-12 ? prof.kind : null; // m: Z change per XY length
  const down = m > 0 ? -1 : 1; // which way along the move Z goes down
  const at = (px, py, s) => { // tool surface height over (px, py) with the tip at distance s along the move
    const u = s < 0 ? 0 : s > L ? L : s; const qx = px - (a.x + (dx * u) / L); const qy = py - (a.y + (dy * u) / L); const d2 = qx * qx + qy * qy;
    return d2 > R2 ? Infinity : a.z + m * u + h(Math.sqrt(d2));
  };
  for (let j = j0; j <= j1; j++) {
    const py = f.minY + (j + 0.5) * c; const row = j * f.cols;
    for (let i = i0; i <= i1; i++) {
      const px = f.minX + (i + 0.5) * c; let t = 0;
      if (!flat) { t = ((px - a.x) * dx + (py - a.y) * dy) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t; }
      const qx = px - (a.x + dx * t); const qy = py - (a.y + dy * t); const d2 = qx * qx + qy * qy; if (d2 > R2) continue;
      let zz = (flat ? zLow : a.z + dz * t) + h(Math.sqrt(d2));
      if (kind) { // sloped: the lowest point of the swept surface over this cell (e2: squared distance to the line of the move)
        const s0 = t * L; const e2 = d2; let u;
        if (kind === 'v') {
          const e = Math.sqrt(e2); u = Math.abs(m) < prof.k ? (-m * e) / Math.sqrt(prof.k * prof.k - m * m) : down * L;
          if (prof.t > 0 && e2 < prof.t * prof.t) { const z2 = at(px, py, s0 + down * Math.sqrt(prof.t * prof.t - e2)); if (z2 < zz) zz = z2; } // on the flat tip
        } else if (kind === 'ball') u = (-m * Math.sqrt(Math.max(0, R2 - e2))) / Math.sqrt(1 + m * m);
        else u = down * Math.sqrt(Math.max(0, R2 - e2));
        const z1 = at(px, py, s0 + u); if (z1 < zz) zz = z1;
      }
      if (zz < bottom) zz = bottom; const k = row + i; if (zz < zs[k]) zs[k] = zz;
    }
  }
}

/** Sweep the tool along a polyline of tip positions. */
export function cutPath(f, tool, pts, prof = toolProfile(tool)) {
  if (!pts.length) return;
  if (pts.length === 1) { stamp(f, prof, pts[0].x, pts[0].y, pts[0].z); return; }
  for (let q = 1; q < pts.length; q++) cutSegment(f, prof, pts[q - 1], pts[q]);
}

export function volumeRemoved(f) { let s = 0; for (let i = 0; i < f.z.length; i++) s += f.topZ - f.z[i]; return s * f.cell * f.cell; }
export const heightAt = (f, x, y) => { const i = Math.floor((x - f.minX) / f.cell); const j = Math.floor((y - f.minY) / f.cell); return i < 0 || j < 0 || i >= f.cols || j >= f.rows ? NaN : f.z[j * f.cols + i]; };

/**
 * Cuts from parsed G-code motions, in order. `tools` maps the tool number in force to its description; each motion carries the tool
 * that was active (`motion.tool`), or `fallback` is used. Rapids move the tool without cutting (a rapid that goes below the top
 * is reported through the returned `collisions` count: the safety check should make it zero).
 */
export function runMotions(f, motions, toolOf, sampleArc, onProgress = null) {
  let cuts = 0; let collisions = 0; const profiles = new Map();
  for (let m = 0; m < motions.length; m++) {
    const mo = motions[m]; const tool = toolOf(mo); if (!tool) continue;
    let prof = profiles.get(tool); if (!prof) { prof = toolProfile(tool); profiles.set(tool, prof); }
    const k = mo.units === 'in' ? 25.4 : 1;
    const pts = (mo.kind === 'arc' ? sampleArc(mo, 0.005) : [mo.from, mo.to]).map((p) => ({ x: p.x * k, y: p.y * k, z: p.z * k }));
    if (mo.kind === 'rapid') { // a rapid must not push the tool tip into material (tolerance: the tool surface height at one cell from the axis)
      const a = pts[0]; const b = pts[1]; const tol = prof.h(f.cell) + 1e-6; const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / f.cell));
      for (let s = 0; s <= n; s++) { const t = s / n; const z = a.z + (b.z - a.z) * t; if (z < f.topZ - 1e-6 && heightAt(f, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t) > Math.max(z, f.bottomZ) + tol) { collisions++; break; } }
      continue;
    }
    cutPath(f, tool, pts, prof); cuts++;
    if (onProgress && m % 200 === 0) onProgress(m / motions.length);
  }
  return { cuts, collisions };
}
