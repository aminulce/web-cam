/**
 * Engraving: the cutter centre follows the lines of the shapes exactly (closed outlines and open paths), at a constant depth.
 * Use a V-bit or ball nose for line work. Several depth passes alternate direction on open paths so the cutter never has to lift.
 */
import { orderItems, samplePoints } from './sequence.js';
import { hop, PathBuilder, roundZ, cutRing, rampRing, ringStartingAt, perimeter, dist } from './emit.js';
import { surfaceZ, zLevels, approachZ } from './profile.js';
import { vbitMaxDepth } from './tool.js';

export function engraveToolpath({ shapes, tool, job, params }, ctx = {}) {
  const progress = ctx.progress || (() => {});
  const warnings = [];
  const levels = zLevels(job, params);
  const top = roundZ(surfaceZ(job) - params.startDepth);
  const paths = [];
  shapes.forEach((shape) => {
    for (const r of shape.rings) paths.push({ pts: r, closed: true });
    for (const s of shape.strokes || []) paths.push({ pts: s, closed: false });
  });
  const pb = new PathBuilder();
  const clear = approachZ(job, top, params.clearance);
  if (tool.type === 'vbit') {
    const limit = vbitMaxDepth(tool);
    const depth = params.depth;
    if (depth > limit + 1e-9) warnings.push({ code: 'vbit-depth', message: `This V-bit is only ${+tool.diameter.toFixed(3)} ${job.units} wide: it cannot cut deeper than ${+limit.toFixed(3)} ${job.units}.` });
  }
  // optimised: all lines in shortest-travel order up front (each line is still entered at whichever end is nearer)
  const fixed = params.optimize === true && paths.length > 1;
  const left = fixed ? orderItems(paths.map((p) => ({ pts: p.closed ? samplePoints(p.pts, 24) : [p.pts[0], p.pts[p.pts.length - 1]] })), { start: null }).map((i) => paths[i]) : paths.slice();
  let n = 0;
  let rampWarned = false;
  while (left.length) {
    let bi = 0; let bd = Infinity; let flip = false;
    if (fixed) {
      const p = left[0]; if (pb.x !== null && !p.closed) { const a = p.pts[0]; const b = p.pts[p.pts.length - 1]; flip = Math.hypot(b.x - pb.x, b.y - pb.y) < Math.hypot(a.x - pb.x, a.y - pb.y); }
    } else if (pb.x !== null) {
      left.forEach((p, i) => {
        const a = p.pts[0]; const b = p.pts[p.pts.length - 1];
        const da = Math.hypot(a.x - pb.x, a.y - pb.y); const db = p.closed ? Infinity : Math.hypot(b.x - pb.x, b.y - pb.y);
        if (da < bd) { bd = da; bi = i; flip = false; }
        if (db < bd) { bd = db; bi = i; flip = true; }
      });
    }
    const item = left.splice(bi, 1)[0];
    let pts = flip ? item.pts.slice().reverse() : item.pts;
    hop(pb, job, pts[0].x, pts[0].y, clear, params);
    pb.plunge(top);
    if (item.closed) {
      let ring = pts;
      let startZ = top;
      for (const z of levels) {
        let done = false;
        if (params.entry === 'ramp') {
          const end = rampRing(pb, ring, startZ, z, params.rampAngle);
          if (end) { ring = ringStartingAt(ring, end); done = true; } else if (!rampWarned) { rampWarned = true; warnings.push({ code: 'ramp-too-long', message: 'An outline is too short for the ramp angle; plunging there instead.' }); }
        }
        if (!done) { pb.plunge(z); cutRing(pb, ring, z); }
        startZ = z;
      }
    } else {
      // open path: forward at each level, then back, so the cutter stays down
      let startZ = top;
      const total = pts.reduce((s, p, i) => (i ? s + dist(pts[i - 1], p) : 0), 0);
      levels.forEach((z, k) => {
        if (k > 0) { pb.plunge(z); pts = pts.slice().reverse(); } else if (params.entry === 'ramp' && total > 0) {
          // ramp down along the path itself, then cut on at depth
          const need = (startZ - z) / Math.tan((params.rampAngle * Math.PI) / 180);
          if (need < total) {
            let acc = 0;
            for (let i = 1; i < pts.length; i++) {
              const e = dist(pts[i - 1], pts[i]);
              if (acc + e >= need) {
                const t = (need - acc) / e; pb.cut(pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t, z);
                for (let j = i; j < pts.length; j++) pb.cut(pts[j].x, pts[j].y, z);
                break;
              }
              acc += e; pb.cut(pts[i].x, pts[i].y, roundZ(startZ - (acc / need) * (startZ - z)));
            }
            if (levels.length === 1) for (let j = pts.length - 2; j >= 0; j--) pb.cut(pts[j].x, pts[j].y, z); // return so the start is at depth too
            startZ = z; return;
          }
          if (!rampWarned) { rampWarned = true; warnings.push({ code: 'ramp-too-long', message: 'A path is too short for the ramp angle; plunging there instead.' }); }
          pb.plunge(z);
        } else pb.plunge(z);
        for (let i = 1; i < pts.length; i++) pb.cut(pts[i].x, pts[i].y, z);
        startZ = z;
      });
    }
    progress(++n / paths.length);
    void perimeter;
  }
  if (pb.z !== null) pb.liftTo(job.safeZ);
  if (!paths.length) warnings.push({ code: 'empty', message: 'There were no lines to engrave.' });
  return { moves: pb.moves, warnings, passes: levels.length };
}
