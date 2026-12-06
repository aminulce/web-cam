/**
 * Safety checks on a finished move list (independent of how it was generated):
 *  - no move goes below the material bottom plus the allowed overcut (error); going below the bottom at all is a warning;
 *  - no rapid move passes through material: a rapid may stay above the material top, move straight up, or move straight down
 *    into a hole the cutter has already made at that spot (error otherwise);
 *  - plunge moves are vertical, every coordinate is a finite number, and the path ends clear of the work (warning).
 */
import { surfaceZ } from './profile.js';
import { overcutLimit } from './params.js';

const EPS = 1e-6;

/** Grid of the cut segments seen so far: answers "how deep has the cutter already been at this XY?". */
class CutIndex {
  constructor(cell, tol) { this.cell = cell; this.tol = tol; this.cells = new Map(); this.segs = []; }
  key(i, j) { return `${i},${j}`; }
  add(a, b) {
    const id = this.segs.length; this.segs.push([a, b]);
    const len = Math.hypot(b.x - a.x, b.y - a.y); const n = Math.max(1, Math.ceil(len / this.cell));
    const seen = new Set();
    for (let k = 0; k <= n; k++) {
      const x = a.x + ((b.x - a.x) * k) / n; const y = a.y + ((b.y - a.y) * k) / n;
      const k2 = this.key(Math.floor(x / this.cell), Math.floor(y / this.cell));
      if (!seen.has(k2)) { seen.add(k2); let l = this.cells.get(k2); if (!l) this.cells.set(k2, l = []); l.push(id); }
    }
  }
  /** Lowest Z of any recorded segment that passes within tol of (x, y); Infinity when none does. */
  depthAt(x, y) {
    const ci = Math.floor(x / this.cell); const cj = Math.floor(y / this.cell);
    let best = Infinity;
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
      const l = this.cells.get(this.key(ci + di, cj + dj)); if (!l) continue;
      for (const id of l) {
        const [a, b] = this.segs[id];
        const dx = b.x - a.x; const dy = b.y - a.y; const l2 = dx * dx + dy * dy;
        const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2));
        if (Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy)) <= this.tol) best = Math.min(best, l2 === 0 ? Math.min(a.z, b.z) : a.z + (b.z - a.z) * t);
      }
    }
    return best;
  }
}

/**
 * @param {{type:string,x:number,y:number,z:number}[]} moves
 * @param {object} job
 * @returns {{errors:{code:string,message:string,index?:number}[], warnings:{code:string,message:string}[]}}
 */
export function validateToolpath(moves, job) {
  const errors = []; const warnings = [];
  const units = job.units; const u = units === 'in' ? 'in' : 'mm';
  const top = surfaceZ(job);
  const bottom = job.zZero === 'material-top' ? -job.material.thickness : 0;
  const lowest = bottom - overcutLimit(units);
  const idx = new CutIndex(units === 'in' ? 0.04 : 1, units === 'in' ? 0.0004 : 0.01);
  let minZ = Infinity;
  const seen = new Set();
  const once = (list, code, message, index) => { if (!seen.has(code)) { seen.add(code); list.push({ code, message, ...(index !== undefined ? { index } : {}) }); } };

  let prev = null;
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    if (!Number.isFinite(m.x) || !Number.isFinite(m.y) || !Number.isFinite(m.z)) { once(errors, 'not-finite', `Move ${i + 1} has a coordinate that is not a number.`, i); prev = null; continue; }
    if (m.z < minZ) minZ = m.z;
    if (m.z < lowest - EPS) once(errors, 'below-bottom', `The toolpath goes ${(bottom - m.z).toFixed(3)} ${u} below the material bottom (move ${i + 1}); at most ${overcutLimit(units)} ${u} is allowed.`, i);
    else if (m.z < bottom - EPS) once(warnings, 'spoilboard', `The toolpath cuts ${(bottom - m.z).toFixed(3)} ${u} below the bottom of the material (into the spoilboard).`, i);
    if (prev) {
      const vertical = Math.abs(m.x - prev.x) < EPS && Math.abs(m.y - prev.y) < EPS;
      if (m.type === 'plunge' && !vertical) once(errors, 'bad-plunge', `Move ${i + 1} is a plunge that also moves sideways.`, i);
      if (m.type === 'rapid') {
        const low = Math.min(prev.z, m.z);
        if (low < top - EPS) {
          const up = vertical && m.z >= prev.z - EPS;
          const intoHole = vertical && m.z >= idx.depthAt(m.x, m.y) - EPS;
          if (!up && !intoHole) once(errors, 'rapid-in-material', `Move ${i + 1} is a rapid that passes through material (Z ${low.toFixed(3)} is below the material top ${top.toFixed(3)}).`, i);
        }
      } else idx.add(prev, m);
    }
    prev = m;
  }
  if (moves.length && moves[moves.length - 1].z < job.safeZ - EPS) once(warnings, 'no-retract', 'The toolpath does not end at the safe height.');
  return { errors, warnings, minZ: moves.length ? minZ : null };
}
