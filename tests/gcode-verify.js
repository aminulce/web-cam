/** Compares parsed G-code (tests/gcode-parser.js) with the toolpaths it was made from. Independent of post/. */
import { samplePath } from './gcode-parser.js';

const CELL = 2;
function grid(segs) {
  const g = new Map();
  segs.forEach((s, id) => {
    const x0 = Math.min(s[0], s[3]); const x1 = Math.max(s[0], s[3]); const y0 = Math.min(s[1], s[4]); const y1 = Math.max(s[1], s[4]);
    for (let i = Math.floor(x0 / CELL) - 1; i <= Math.floor(x1 / CELL) + 1; i++) for (let j = Math.floor(y0 / CELL) - 1; j <= Math.floor(y1 / CELL) + 1; j++) { const k = `${i},${j}`; let l = g.get(k); if (!l) g.set(k, l = []); l.push(id); }
  });
  return g;
}
function dist3(p, s) {
  const dx = s[3] - s[0]; const dy = s[4] - s[1]; const dz = s[5] - s[2]; const l2 = dx * dx + dy * dy + dz * dz;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - s[0]) * dx + (p[1] - s[1]) * dy + (p[2] - s[2]) * dz) / l2));
  return Math.hypot(p[0] - (s[0] + t * dx), p[1] - (s[1] + t * dy), p[2] - (s[2] + t * dz));
}
const nearest = (g, segs, p) => { let best = Infinity; for (const id of g.get(`${Math.floor(p[0] / CELL)},${Math.floor(p[1] / CELL)}`) || []) best = Math.min(best, dist3(p, segs[id])); return best; };
function along(segs, step) { const out = []; for (const s of segs) { const L = Math.hypot(s[3] - s[0], s[4] - s[1], s[5] - s[2]); const n = Math.max(1, Math.ceil(L / step)); for (let i = 0; i <= n; i++) out.push([s[0] + ((s[3] - s[0]) * i) / n, s[1] + ((s[4] - s[1]) * i) / n, s[2] + ((s[5] - s[2]) * i) / n]); } return out; }

/** Cutting segments of a toolpath in mm: [x0,y0,z0,x1,y1,z1]. */
export function toolpathSegments(moves, jobUnits) {
  const k = jobUnits === 'in' ? 25.4 : 1; const out = [];
  for (let i = 1; i < moves.length; i++) { const a = moves[i - 1]; const b = moves[i]; if (b.type !== 'rapid') out.push([a.x * k, a.y * k, a.z * k, b.x * k, b.y * k, b.z * k]); }
  return out;
}
export function gcodeSegments(parsed, from = 0, to = Infinity) {
  const k = parsed.units === 'in' ? 25.4 : 1; const out = [];
  parsed.motions.forEach((mo, i) => {
    if (i < from || i >= to || mo.kind === 'rapid') return;
    const pts = samplePath(mo, 0.002 / k);
    for (let j = 1; j < pts.length; j++) out.push([pts[j - 1].x * k, pts[j - 1].y * k, pts[j - 1].z * k, pts[j].x * k, pts[j].y * k, pts[j].z * k]);
  });
  return out;
}
export const rapidTargets = (moves, jobUnits) => { const k = jobUnits === 'in' ? 25.4 : 1; return moves.filter((m) => m.type === 'rapid').map((m) => [m.x * k, m.y * k, m.z * k]); };

/** Maximum distance either way between the cutting paths, in mm, plus the length difference. */
export function comparePaths(orig, gcode) {
  const go = grid(orig); const gg = grid(gcode);
  let worst = 0; let where = null;
  for (const p of along(orig, 0.5)) { const d = nearest(gg, gcode, p); if (d > worst) { worst = d; where = { side: 'toolpath point not on the G-code', p }; } }
  for (const p of along(gcode, 0.5)) { const d = nearest(go, orig, p); if (d > worst) { worst = d; where = { side: 'G-code point not on the toolpath', p }; } }
  const len = (s) => s.reduce((a, b) => a + Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]), 0);
  const lo = len(orig); const lg = len(gcode);
  return { worst, where, lengthOriginal: lo, lengthGcode: lg, lengthRatio: lo ? lg / lo : 1 };
}
