/**
 * 3D carve: cut a 2.5D model (an imported height map) with a V-bit, ball nose or end mill by following its surface in parallel
 * raster passes, the way relief carving works in VCarve / Aspire.
 *
 *   1. Drop-cutter: at every point of the path, the lowest Z the tool TIP can reach without cutting into any model cell under
 *      the tool (the cutter's real shape is used, so a V-bit or ball does not gouge steep sides).
 *   2. Raster lines `pitch` apart at `rasterAngle`, sampled every model cell; the tip follows that surface.
 *   3. Deep models are roughed in levels `stepdown` apart, on a wider stepover: each pass cuts down to max(surface, level)
 *      only where material is still left above the surface; the last pass finishes the whole surface at the chosen stepover.
 *
 * Model heights are stored with the model's top at 0 and lower points negative. The model's top sits `startDepth` below the
 * material top and nothing is cut deeper than `depth` below the material top. Areas the model does not cover are either left
 * at the material top ('keep') or cut down to the model's lowest point ('cut').
 */
import { decodeRelief, toolProfile, sampleRelief } from '../design/relief.js';
import { surfaceZ } from './profile.js';
import { PathBuilder, hop, roundZ } from './emit.js';

const RELIEF_TOOL = { endmill: 'flat', ballnose: 'ball', vbit: 'vbit' };

/** Douglas-Peucker on a run of samples {s, x, y, z}, measuring the error in Z along the line (the plan position is a straight line). */
function simplifyRun(pts, tol) {
  if (pts.length <= 2 || !(tol > 0)) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = 1; keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); const A = pts[a]; const B = pts[b]; const ds = B.s - A.s;
    let worst = -1; let wi = -1;
    for (let i = a + 1; i < b; i++) {
      const t = ds !== 0 ? (pts[i].s - A.s) / ds : 0;
      const e = Math.abs(pts[i].z - (A.z + (B.z - A.z) * t));
      if (e > worst) { worst = e; wi = i; }
    }
    if (worst > tol) { keep[wi] = 1; stack.push([a, wi], [wi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/**
 * Exact drop-cutter over the model `r` for `tool`: returns tipAt(x, y), the lowest the tool tip can go there relative to the
 * model's top (0 = top) without cutting into any model cell under the tool. `params` gives startDepth and background.
 */
function dropCutter(r, tool, params) {
  const keep = params.background !== 'cut';
  const floorRel = keep ? params.startDepth : r.zMin; // 'keep': uncovered areas stand at the material top and block the tool
  const rtool = { type: RELIEF_TOOL[tool.type], diameter: tool.diameter, angle: tool.angle, tipDiameter: tool.tip || 0 };
  // The grid the tool sees: uncovered cells filled in, plus a border one tool radius wide at the material top, so the tool
  // never cuts outside the model's rectangle.
  const pad = Math.ceil(tool.diameter / 2 / r.cell) + 1;
  const pc = r.cols + 2 * pad; const pr = r.rows + 2 * pad;
  const pz = new Float32Array(pc * pr).fill(params.startDepth);
  for (let j = 0; j < r.rows; j++) for (let i = 0; i < r.cols; i++) { const v = r.z[j * r.cols + i]; pz[(j + pad) * pc + i + pad] = v === v ? v : floorRel; }
  const padded = { cols: pc, rows: pr, cell: r.cell, x: r.x - pad * r.cell, y: r.y - pad * r.cell, zMin: r.zMin, zMax: r.zMax, z: pz };
  const lowest = Math.min(r.zMin, floorRel); // every cell is at least this high
  // Exact drop-cutter at any point: the highest the tip must stay over every model cell under the tool. Parts of the tool higher
  // above the tip than the model's whole height range can never touch it, so the search stops at that radius.
  const prof = toolProfile(rtool);
  let reachR = prof.radius; const range = Math.max(params.startDepth, 0) - lowest + 1e-9;
  if (prof.h(prof.radius) > range) { let lo = 0; let hi = prof.radius; for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (prof.h(m) > range) hi = m; else lo = m; } reachR = hi; }
  const R2 = reachR * reachR; const rc = reachR / r.cell; const c = r.cell; const h = prof.h;
  // Highest cell of every BxB block: a whole block is skipped when even its highest cell, at the block's nearest point,
  // could not lift the tool above the best height found so far. Blocks are visited nearest first.
  const B = 8; const nbx = Math.ceil(pc / B); const nby = Math.ceil(pr / B);
  const bmax = new Float32Array(nbx * nby).fill(-Infinity);
  for (let j = 0; j < pr; j++) { const bj = (j / B) | 0; const row = j * pc; for (let i = 0; i < pc; i++) { const k = bj * nbx + ((i / B) | 0); const v = pz[row + i]; if (v > bmax[k]) bmax[k] = v; } }
  const rb = Math.ceil(rc / B) + 1; const ring = [];
  for (let q = -rb; q <= rb; q++) for (let p = -rb; p <= rb; p++) ring.push([p, q, Math.max(0, Math.abs(p) - 1) ** 2 + Math.max(0, Math.abs(q) - 1) ** 2]);
  ring.sort((u, v) => u[2] - v[2]);
  const tipAt = (x, y) => {
    const fx = (x - padded.x) / c - 0.5; const fy = (y - padded.y) / c - 0.5; // position in cell-centre units
    // the surface right under the axis (interpolated between cells), so a pointed tip cannot slip down between the cells
    const under = sampleRelief(padded, x, y);
    let best = under === under && under > lowest ? under : lowest;
    const cbi = Math.floor(fx / B); const cbj = Math.floor(fy / B);
    for (let n = 0; n < ring.length; n++) {
      const bi = cbi + ring[n][0]; const bj = cbj + ring[n][1];
      if (bi < 0 || bj < 0 || bi >= nbx || bj >= nby) continue;
      const top = bmax[bj * nbx + bi]; if (top <= best) continue;
      const ci0 = bi * B; const cj0 = bj * B; const ci1 = Math.min(pc, ci0 + B) - 1; const cj1 = Math.min(pr, cj0 + B) - 1;
      const ex = fx < ci0 ? ci0 - fx : fx > ci1 ? fx - ci1 : 0; const ey = fy < cj0 ? cj0 - fy : fy > cj1 ? fy - cj1 : 0;
      const dmin2 = (ex * ex + ey * ey) * c * c; if (dmin2 > R2) continue;
      if (top - h(Math.sqrt(dmin2)) <= best) continue;
      const i0 = Math.max(ci0, Math.ceil(fx - rc)); const i1 = Math.min(ci1, Math.floor(fx + rc));
      const j0 = Math.max(cj0, Math.ceil(fy - rc)); const j1 = Math.min(cj1, Math.floor(fy + rc));
      for (let j = j0; j <= j1; j++) {
        const ddy = (j - fy) * c; const dy2 = ddy * ddy; if (dy2 > R2) continue;
        const row = j * pc;
        for (let i = i0; i <= i1; i++) {
          const zc = pz[row + i]; if (zc <= best) continue; // cannot win: h >= 0
          const ddx = (i - fx) * c; const d2 = ddx * ddx + dy2; if (d2 > R2) continue;
          const v = zc - h(Math.sqrt(d2)); if (v > best) best = v;
        }
      }
    }
    return best;
  };
  return tipAt;
}

export function carve3dToolpath({ relief, tool, job, params, rest = null }, ctx = {}) {
  const progress = ctx.progress || (() => {});
  const warnings = [];
  const pass = params.pass || 'both';
  const r = decodeRelief(relief);
  const u = job.units;
  const top = surfaceZ(job);
  const modelTop = top - params.startDepth;
  const floorZ = top - params.depth;
  const eps = u === 'in' ? 4e-5 : 1e-3;
  const modelHeight = r.zMax - r.zMin;
  if (params.startDepth + modelHeight > params.depth + eps) {
    warnings.push({ code: 'clipped', message: `The model is ${+modelHeight.toFixed(3)} ${u} tall but the cut stops at ${+params.depth.toFixed(3)} ${u} below the surface: everything deeper is cut flat at that depth.` });
  }
  if (params.pitch > tool.diameter) warnings.push({ code: 'pitch', message: `The stepover (${params.pitch} ${u}) is wider than the tool (${tool.diameter} ${u}): material will be left between the passes.` });
  if (pass !== 'rough' && tool.type === 'vbit' && params.pitch > tool.diameter * 0.25) warnings.push({ code: 'pitch-coarse', message: 'With a V-bit the ridges between passes are as deep as the stepover allows; a stepover of 0.1–0.3 mm gives a smooth finish.' });

  // 1. where the tip may go
  const tipAt = dropCutter(r, tool, params);
  const allow = pass === 'rough' ? params.allowance || 0 : 0; // roughing stays this far above the surface
  const zAt = (x, y) => Math.max(modelTop + tipAt(x, y) + allow, floorZ);
  // finishing after a roughing operation: the material that one leaves, so only what is still deep gets depth passes
  let restAt = null;
  if (pass === 'finish' && rest) {
    const rp = rest.params; const rTip = dropCutter(r, rest.tool, rp);
    const rTop = top - rp.startDepth; const rFloor = top - rp.depth; const ra = rp.pass === 'rough' ? rp.allowance || 0 : 0;
    restAt = (x, y) => Math.min(top, Math.max(rTop + rTip(x, y) + ra, rFloor));
  }
  if (pass === 'finish' && !rest && params.stepdown < params.startDepth + Math.min(modelHeight, params.depth)) {
    warnings.push({ code: 'no-rough', message: 'Finishing only, with no roughing operation chosen: the tool cuts the full depth in one pass. Choose the roughing operation under "After roughing".' });
  }
  progress(0.05);

  // 2. raster lines across the model's rectangle
  const x0 = r.x; const y0 = r.y; const x1 = r.x + r.cols * r.cell; const y1 = r.y + r.rows * r.cell;
  const inset = r.cell * 1e-3;
  const a = (params.rasterAngle * Math.PI) / 180; const dx = Math.cos(a); const dy = Math.sin(a); const nx = -dy; const ny = dx;
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const offs = corners.map(([x, y]) => x * nx + y * ny);
  const oMin = Math.min(...offs); const oMax = Math.max(...offs);
  const step = Math.max(r.cell, params.pitch / 2); // along a pass: every model cell, but no finer than half the stepover
  const tol = params.tolerance;
  const lines = [];
  let deepest = top;
  const nLines = Math.max(1, Math.floor((oMax - oMin) / params.pitch + 1e-9) + 1);
  const first = oMin + ((oMax - oMin) - (nLines - 1) * params.pitch) / 2; // centre the pattern on the model
  for (let k = 0; k < nLines; k++) {
    const o = first + k * params.pitch;
    // clip the infinite line {o*n + s*d} to the rectangle
    let s0 = -Infinity; let s1 = Infinity;
    const px = o * nx; const py = o * ny;
    for (const [p, d, lo, hi] of [[px, dx, x0 + inset, x1 - inset], [py, dy, y0 + inset, y1 - inset]]) {
      if (Math.abs(d) < 1e-12) { if (p < lo || p > hi) { s0 = 1; s1 = 0; } continue; }
      let t0 = (lo - p) / d; let t1 = (hi - p) / d; if (t0 > t1) [t0, t1] = [t1, t0];
      s0 = Math.max(s0, t0); s1 = Math.min(s1, t1);
    }
    if (!(s1 > s0)) continue;
    const n = Math.max(1, Math.ceil((s1 - s0) / step));
    const S = []; const Z = [];
    const at = (t) => zAt(px + t * dx, py + t * dy);
    // where the surface bends between two samples the straight cut between them would dip into it: add midpoints there
    const refine = (sa, za, sb, zb, depth) => {
      const sm = (sa + sb) / 2; const zm = at(sm);
      if (depth >= 4 || zm <= (za + zb) / 2 + tol * 0.5) return;
      refine(sa, za, sm, zm, depth + 1); S.push(sm); Z.push(zm); refine(sm, zm, sb, zb, depth + 1);
    };
    let ls = s0; let lz = at(s0); S.push(ls); Z.push(lz);
    for (let i = 1; i <= n; i++) { const t = s0 + ((s1 - s0) * i) / n; const zt = at(t); refine(ls, lz, t, zt, 0); S.push(t); Z.push(zt); ls = t; lz = zt; }
    let low = Infinity; for (const v of Z) if (v < low) low = v;
    if (low < deepest) deepest = low;
    lines.push({ px, py, s: Float64Array.from(S), z: Float32Array.from(Z), mat: restAt ? Float32Array.from(S, (t) => restAt(px + t * dx, py + t * dy)) : null });
    if ((k & 7) === 0) progress(0.05 + 0.65 * (k / nLines));
  }

  // 3. levels: down from the material top by stepdown; the last level is the finish (no limit above the surface)
  const levels = [];
  // finishing alone (no roughing to follow) is one pass over the surface
  if (params.stepdown > 0 && !(pass === 'finish' && !rest)) for (let z = top - params.stepdown; z > deepest + eps; z -= params.stepdown) levels.push(z);
  levels.push(-Infinity);

  const pb = new PathBuilder();
  const clear = top + params.clearance;
  let passes = 0;
  // Rough + finish / finishing: the depth passes are roughing and use every m-th line, as far apart as the tool allows while
  // leaving ridges no higher than one stepdown; the last pass finishes every line over the whole model at the chosen stepover.
  // Roughing only: every pass at the chosen (coarse) stepover, the last one following the surface plus the allowance.
  const roughStep = Math.min(tool.diameter * 0.4, tool.type === 'vbit' ? 2 * params.stepdown * Math.tan(((tool.angle || 90) * Math.PI) / 360) : Infinity);
  const every = pass === 'rough' ? 1 : Math.max(1, Math.floor(roughStep / params.pitch + 1e-9));
  levels.forEach((level, li) => {
    const last = level === -Infinity;
    const finish = last && pass !== 'rough'; // the finishing pass covers the whole surface
    const prev = finish || li === 0 ? top : levels[li - 1];
    const m = last ? 1 : every;
    let cutThisLevel = false;
    lines.forEach((ln, k) => {
      if (k % m !== 0) return;
      const N = ln.z.length; const rev = params.zigzag && Math.floor(k / m) % 2 === 1;
      const idx = (q) => (rev ? N - 1 - q : q);
      // runs of samples where there is material left above the surface at this level (plus one sample on each side)
      // material is left where the cut at this level is below what earlier passes (and the roughing operation) left
      const need = (q) => {
        const n = idx(q); const z = ln.z[n];
        if (finish) return z < top - eps;
        if (!ln.mat) return Math.max(z, level) < Math.max(z, prev) - eps;
        // after a roughing operation, depth passes only where more is left than the finishing pass should take in one go
        const left = Math.min(ln.mat[n], Math.max(z, prev));
        return Math.max(z, level) < left - eps && left - z > params.stepdown + eps;
      };
      let i = 0;
      while (i < N) {
        if (!need(i)) { i++; continue; }
        let j = i; while (j + 1 < N && need(j + 1)) j++;
        const run = [];
        for (let q = Math.max(0, i - 1); q <= Math.min(N - 1, j + 1); q++) {
          const m = idx(q); const sv = ln.s[m];
          run.push({ s: rev ? -sv : sv, x: ln.px + sv * dx, y: ln.py + sv * dy, z: roundZ(Math.max(ln.z[m], level)) });
        }
        const path = simplifyRun(run, tol);
        const st = path[0];
        // join the previous run with a short cut across when the way there stays in material at this level, else hop over
        const near = pb.z !== null && pb.z < top - eps && Math.hypot(st.x - pb.x, st.y - pb.y) <= params.pitch * m * 1.5 + step;
        let joined = false;
        if (near) {
          const n = Math.max(1, Math.ceil(Math.hypot(st.x - pb.x, st.y - pb.y) / step));
          const link = [];
          let ok = true;
          for (let q = 1; q < n; q++) { const x = pb.x + ((st.x - pb.x) * q) / n; const y = pb.y + ((st.y - pb.y) * q) / n; const z = zAt(x, y); if (!(z < prev - eps)) { ok = false; break; } link.push({ x, y, z: roundZ(Math.max(z, level)) }); }
          if (ok) { for (const p of link) pb.cut(p.x, p.y, p.z); pb.cut(st.x, st.y, st.z); joined = true; }
        }
        if (!joined) { hop(pb, job, st.x, st.y, clear, params); pb.plunge(st.z); }
        for (let q = 1; q < path.length; q++) pb.cut(path[q].x, path[q].y, path[q].z);
        cutThisLevel = true;
        i = j + 1;
      }
      if ((k & 31) === 0) progress(0.7 + 0.3 * ((li + k / lines.length) / levels.length));
    });
    if (cutThisLevel) passes++;
  });
  pb.liftTo(job.safeZ);
  if (!pb.moves.length) warnings.push({ code: 'nothing', message: 'Nothing to cut: the model does not reach below the material top here.' });
  return { moves: pb.moves, warnings, passes };
}
