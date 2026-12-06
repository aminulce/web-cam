/**
 * Bitmap -> vector tracing (worker-safe, no DOM). Pixels darker than the threshold are "ink". The boundary between ink
 * and background is followed exactly along pixel edges, then speckles are dropped and the staircase is simplified
 * (Douglas-Peucker). Output is closed polylines (outer loops and holes, even-odd) scaled to a requested width.
 */
import { ImportError, MM_PER, finishImport, makeProgress } from './import/common.js';

export const TRACE_MAX_SIDE = 2048;
export const TRACE_MAX_EDGES = 3_000_000;
export const TRACE_DEFAULTS = Object.freeze({ threshold: 128, invert: false, minArea: 4, simplify: 0.75, targetWidth: null, targetUnits: 'mm', name: 'Trace' });

function checkBitmap(bm) {
  if (!bm || !Number.isInteger(bm.width) || !Number.isInteger(bm.height) || bm.width < 1 || bm.height < 1) throw new ImportError('The image has no pixels.');
  if (bm.width > TRACE_MAX_SIDE || bm.height > TRACE_MAX_SIDE) throw new ImportError(`The image is ${bm.width}×${bm.height} pixels; tracing supports at most ${TRACE_MAX_SIDE} pixels per side. Reduce its size first.`);
  if (!bm.data || bm.data.length !== bm.width * bm.height * 4) throw new ImportError('The image data is incomplete or damaged.');
}

/** Luminance 0..255 with transparency composited on white. */
export function luminance(bm) {
  checkBitmap(bm);
  const n = bm.width * bm.height; const out = new Uint8Array(n); const d = bm.data;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const a = d[j + 3] / 255;
    const l = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
    out[i] = Math.round(l * a + 255 * (1 - a));
  }
  return out;
}

/** Otsu's method: the threshold that best separates dark from light. */
export function otsuThreshold(bm) {
  const lum = luminance(bm); const hist = new Float64Array(256);
  for (let i = 0; i < lum.length; i++) hist[lum[i]]++;
  const total = lum.length; let sum = 0; for (let t = 0; t < 256; t++) sum += t * hist[t];
  let wB = 0; let sB = 0; let best = -1; let thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (wB === 0) continue;
    const wF = total - wB; if (wF === 0) break;
    sB += t * hist[t];
    const mB = sB / wB; const mF = (sum - sB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > best) { best = v; thr = t; }
  }
  // pixels with lum <= thr are one class; ink is "< threshold", so move one above
  return Math.min(255, thr + 1);
}

/** Douglas-Peucker for a closed loop of [x, y] points (also used for slice and contour outlines). */
export function simplifyClosed(pts, tol) {
  const n = pts.length;
  if (n <= 4 || tol <= 0) return pts;
  // anchor on the point farthest from the first one, then simplify both halves
  let far = 0; let fd = -1;
  for (let i = 1; i < n; i++) { const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2; if (d > fd) { fd = d; far = i; } }
  const keep = new Uint8Array(n); keep[0] = 1; keep[far] = 1;
  const stack = [[0, far], [far, n]]; // second half wraps to index n === 0
  const at = (i) => pts[i % n];
  const t2 = tol * tol;
  while (stack.length) {
    const [lo, hi] = stack.pop();
    if (hi - lo < 2) continue;
    const a = at(lo); const b = at(hi);
    const dx = b[0] - a[0]; const dy = b[1] - a[1]; const len2 = dx * dx + dy * dy;
    let md = -1; let mi = -1;
    for (let i = lo + 1; i < hi; i++) {
      const p = at(i);
      let d2;
      if (len2 === 0) d2 = (p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2;
      else { const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)); d2 = (p[0] - a[0] - t * dx) ** 2 + (p[1] - a[1] - t * dy) ** 2; }
      if (d2 > md) { md = d2; mi = i; }
    }
    if (md > t2) { keep[mi % n] = 1; stack.push([lo, mi], [mi, hi]); }
  }
  const out = []; for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i]);
  return out;
}

/**
 * @param {{width:number,height:number,data:Uint8ClampedArray|Uint8Array}} bitmap RGBA
 * @param {object} options see TRACE_DEFAULTS
 * @returns same shape as finishImport
 */
export function traceBitmap(bitmap, options = {}, onProgress = () => {}) {
  const o = { ...TRACE_DEFAULTS, ...options };
  if (!Number.isFinite(o.threshold) || o.threshold < 0 || o.threshold > 255) throw new ImportError('The threshold must be a number from 0 to 255.');
  if (!Number.isFinite(o.minArea) || o.minArea < 0) throw new ImportError('The speckle size must be zero or more.');
  if (!Number.isFinite(o.simplify) || o.simplify < 0) throw new ImportError('The smoothing tolerance must be zero or more.');
  if (o.targetWidth !== null && o.targetWidth !== undefined && !(o.targetWidth > 0 && Number.isFinite(o.targetWidth))) throw new ImportError('The output width must be a number greater than zero.');
  if (!MM_PER[o.targetUnits]) throw new ImportError(`Unknown unit "${o.targetUnits}".`);
  const lum = luminance(bitmap);
  const W = bitmap.width; const H = bitmap.height;
  const ink = new Uint8Array(W * H); let inkCount = 0;
  for (let i = 0; i < ink.length; i++) { const dark = lum[i] < o.threshold; const v = (o.invert ? !dark : dark) ? 1 : 0; ink[i] = v; inkCount += v; }
  if (inkCount === 0) throw new ImportError(o.invert ? 'Nothing to trace: every pixel is below the threshold when inverted. Lower the threshold.' : 'Nothing to trace: no pixel is darker than the threshold. Raise the threshold, or tick Invert for a light drawing on a dark background.');
  const progress = makeProgress(onProgress, 4);

  // --- edges. Direction 0=E 1=S 2=W 3=N (y grows down). Ink is always on the right-hand side.
  const VW = W + 1;
  const out = new Uint8Array(VW * (H + 1)); let edges = 0;
  const px = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? ink[y * W + x] : 0);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!ink[y * W + x]) continue;
      if (!px(x, y - 1)) { out[y * VW + x] |= 1; edges++; }
      if (!px(x + 1, y)) { out[y * VW + x + 1] |= 2; edges++; }
      if (!px(x, y + 1)) { out[(y + 1) * VW + x + 1] |= 4; edges++; }
      if (!px(x - 1, y)) { out[(y + 1) * VW + x] |= 8; edges++; }
    }
    if (edges > TRACE_MAX_EDGES) throw new ImportError(`This image has too much detail to trace (more than ${TRACE_MAX_EDGES.toLocaleString()} edge segments). Raise the speckle size, change the threshold, or use a smaller or cleaner image.`);
    if ((y & 63) === 0) progress(y / H);
  }
  const DX = [1, 0, -1, 0]; const DY = [0, 1, 0, -1];
  const loops = [];
  for (let v0 = 0; v0 < out.length; v0++) {
    while (out[v0]) {
      // pick any outgoing edge at v0
      let d = 0; while (!(out[v0] & (1 << d))) d++;
      const pts = [];
      let v = v0; let dir = d; let steps = 0;
      for (;;) {
        out[v] &= ~(1 << dir);
        const x = v % VW; const y = (v - x) / VW;
        pts.push([x, y, dir]);
        const nx = x + DX[dir]; const ny = y + DY[dir];
        v = ny * VW + nx;
        if (++steps > edges + 4) throw new ImportError('The trace could not be completed (internal inconsistency).');
        // choose next: right turn, straight, left turn
        const r = (dir + 1) % 4; const l = (dir + 3) % 4;
        let nd;
        if (out[v] & (1 << r)) nd = r; else if (out[v] & (1 << dir)) nd = dir; else if (out[v] & (1 << l)) nd = l; else break; // the loop is closed: every edge leaving this vertex has been used
        dir = nd;
      }
      // keep only corner vertices
      const corner = [];
      for (let i = 0; i < pts.length; i++) { const prev = pts[(i + pts.length - 1) % pts.length]; if (prev[2] !== pts[i][2]) corner.push([pts[i][0], pts[i][1]]); }
      if (corner.length >= 3) loops.push(corner);
    }
  }
  progress(2);

  // --- speckles, simplify, orient (y flipped)
  const warnings = [];
  const subpaths = []; let removed = 0;
  for (let k = 0; k < loops.length; k++) {
    let l = loops[k]; let A = 0;
    for (let i = 0; i < l.length; i++) { const a = l[i]; const b = l[(i + 1) % l.length]; A += a[0] * b[1] - b[0] * a[1]; }
    A /= 2;
    if (Math.abs(A) < o.minArea) { removed++; continue; }
    l = simplifyClosed(l, o.simplify);
    if (l.length < 3) { removed++; continue; }
    // image rows run downwards, so after the flip the walk is reversed to give outer loops counter-clockwise, holes clockwise
    subpaths.push({ closed: true, nodes: l.map((p) => ({ x: p[0], y: H - p[1] })).reverse() });
    if ((k & 1023) === 0) progress(2 + (k / loops.length));
  }
  if (!subpaths.length) throw new ImportError('Nothing is left after removing speckles. Lower the speckle size or change the threshold.');
  if (removed) warnings.push(`${removed} speckle(s) smaller than ${o.minArea} pixel² were removed.`);
  if (inkCount === W * H) warnings.push('Every pixel is ink at this threshold; the result is just the image outline. Lower the threshold.');

  const targetMm = MM_PER[o.targetUnits];
  const widthMm = o.targetWidth ? o.targetWidth * targetMm : W * MM_PER.px;
  const raw = {
    items: [{ name: o.name, fill: 'evenodd', subpaths }], mmPerUnit: widthMm / W, unitsHow: o.targetWidth ? 'requested width' : 'image pixels at 96 per inch',
    warnings, stats: { format: 'trace', imageWidth: W, imageHeight: H, inkPixels: inkCount, loops: loops.length, speckles: removed }, defaultGrouping: 'single',
  };
  const res = finishImport(raw, { targetUnits: o.targetUnits, sourceUnits: 'auto', grouping: 'single', join: false, place: options.place || 'origin', name: o.name, material: options.material || null }, () => {});
  res.format = 'trace';
  progress(4);
  return res;
}
