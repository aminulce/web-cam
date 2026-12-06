/**
 * View transform: world (y up, job units) <-> screen (CSS pixels, y down), with zoom and rotation.
 * Views are immutable; every operation returns a new view.
 *
 *   screen = translate(tx, ty) . scale(s, -s) . rotate(rot) . world
 */
import { compose, translate, scale as scaleM, rotate as rotateM, invert, apply } from './matrix.js';

export const MIN_SCALE = 1e-4;
export const MAX_SCALE = 1e5;
const clampScale = (s) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));

export function createView({ scale = 1, rot = 0, tx = 0, ty = 0 } = {}) {
  if (![scale, rot, tx, ty].every(Number.isFinite) || !(scale > 0)) throw new RangeError('invalid view');
  const s = clampScale(scale);
  const m = compose(translate(tx, ty), scaleM(s, -s), rotateM(rot));
  const inv = invert(m);
  return Object.freeze({
    scale: s, rot, tx, ty, m, inv,
    toScreen: (x, y) => { const p = apply(m, { x, y }); return [p.x, p.y]; },
    toWorld: (sx, sy) => { const p = apply(inv, { x: sx, y: sy }); return [p.x, p.y]; },
  });
}

/** World units per screen pixel. */
export const worldPerPixel = (v) => 1 / v.scale;

/** Zoom by `factor` keeping the world point under screen (sx, sy) fixed. */
export function zoomAt(v, sx, sy, factor) {
  if (!(factor > 0) || !Number.isFinite(factor)) throw new RangeError('zoom factor must be positive');
  const [wx, wy] = v.toWorld(sx, sy);
  const s = clampScale(v.scale * factor);
  return anchor(createView({ scale: s, rot: v.rot, tx: 0, ty: 0 }), wx, wy, sx, sy);
}

/** Rotate the view by dRot radians about the screen point (sx, sy). */
export function rotateAt(v, sx, sy, dRot) {
  const [wx, wy] = v.toWorld(sx, sy);
  return anchor(createView({ scale: v.scale, rot: v.rot + dRot, tx: 0, ty: 0 }), wx, wy, sx, sy);
}

export function panBy(v, dx, dy) {
  return createView({ scale: v.scale, rot: v.rot, tx: v.tx + dx, ty: v.ty + dy });
}

/** Adjust translation so world point (wx, wy) lands on screen (sx, sy). */
function anchor(v, wx, wy, sx, sy) {
  const [cx, cy] = v.toScreen(wx, wy);
  return createView({ scale: v.scale, rot: v.rot, tx: v.tx + (sx - cx), ty: v.ty + (sy - cy) });
}

/** Fit world bounds into a w x h screen with padding, keeping the rotation. */
export function fitBounds(v, b, w, h, pad = 40) {
  const corners = [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]];
  const probe = createView({ scale: 1, rot: v.rot, tx: 0, ty: 0 });
  const pts = corners.map(([x, y]) => probe.toScreen(x, y));
  const minX = Math.min(...pts.map((p) => p[0])); const maxX = Math.max(...pts.map((p) => p[0]));
  const minY = Math.min(...pts.map((p) => p[1])); const maxY = Math.max(...pts.map((p) => p[1]));
  const bw = Math.max(maxX - minX, 1e-9);
  const bh = Math.max(maxY - minY, 1e-9);
  const s = clampScale(Math.min((w - 2 * pad) / bw, (h - 2 * pad) / bh));
  return createView({ scale: s, rot: v.rot, tx: w / 2 - s * ((minX + maxX) / 2), ty: h / 2 - s * ((minY + maxY) / 2) });
}

/** Axis-aligned world bounds of the visible screen rectangle. */
export function visibleBounds(v, w, h) {
  const pts = [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => v.toWorld(x, y));
  return { minX: Math.min(...pts.map((p) => p[0])), maxX: Math.max(...pts.map((p) => p[0])), minY: Math.min(...pts.map((p) => p[1])), maxY: Math.max(...pts.map((p) => p[1])) };
}

/** 1-2-5 step at least `minWorld` long. */
export function niceStep(minWorld) {
  const pow = 10 ** Math.floor(Math.log10(minWorld));
  for (const m of [1, 2, 5, 10]) if (pow * m >= minWorld) return pow * m;
  return pow * 10;
}

/** Grid spacing (world units) shown at this zoom: at least `minPx` pixels apart. */
export const gridStep = (v, minPx = 24) => niceStep(minPx / v.scale);
