/** Shaded picture of a project relief (3D model) for the editor canvas, cached per record. */
import { decodeRelief, shadeRelief } from '../design/relief.js';

const MAX_SIDE = 2048;
const cache = new WeakMap();

/** @returns {{canvas: HTMLCanvasElement, x:number, y:number, w:number, h:number}} world rectangle (job units) and its picture */
export function reliefPicture(rec) {
  const hit = cache.get(rec); if (hit) return hit;
  const r = decodeRelief(rec);
  const s = Math.max(1, Math.ceil(Math.max(r.cols, r.rows) / MAX_SIDE));
  const cols = Math.ceil(r.cols / s); const rows = Math.ceil(r.rows / s);
  let z = r.z;
  if (s > 1) { // max-pool so thin high features survive the reduction
    z = new Float32Array(cols * rows).fill(NaN);
    for (let j = 0; j < r.rows; j++) { const pj = Math.floor(j / s) * cols; for (let i = 0; i < r.cols; i++) { const v = r.z[j * r.cols + i]; if (v === v) { const k = pj + Math.floor(i / s); const c = z[k]; if (c !== c || v > c) z[k] = v; } } }
  }
  const rgba = shadeRelief({ cols, rows, cell: rec.cell * s, z, zMin: rec.zMin, zMax: rec.zMax });
  const canvas = document.createElement('canvas'); canvas.width = cols; canvas.height = rows;
  canvas.getContext('2d').putImageData(new ImageData(rgba, cols, rows), 0, 0);
  const out = { canvas, x: rec.x, y: rec.y, w: r.cols * rec.cell, h: r.rows * rec.cell };
  cache.set(rec, out);
  return out;
}

/** Draw all reliefs in world space (call with the view transform applied). */
export function drawReliefs(g, reliefs, view, alpha = 0.9) {
  if (!reliefs.length) return;
  const flipped = view.m[0] * view.m[3] - view.m[1] * view.m[2] < 0; // y-up world on a y-down screen
  g.save(); g.imageSmoothingEnabled = true; g.globalAlpha = alpha;
  for (const rec of reliefs) {
    const p = reliefPicture(rec);
    if (flipped) { g.save(); g.translate(p.x, p.y + p.h); g.scale(1, -1); g.drawImage(p.canvas, 0, 0, p.w, p.h); g.restore(); } else g.drawImage(p.canvas, p.x, p.y, p.w, p.h);
  }
  g.restore();
}

export const reliefBounds = (rec) => ({ minX: rec.x, minY: rec.y, maxX: rec.x + rec.cols * rec.cell, maxY: rec.y + rec.rows * rec.cell });
