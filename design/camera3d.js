/**
 * Orbit camera for the 3D view. Pure maths, no DOM. World is Z-up like the machine.
 *   cam = { target:[x,y,z], yaw, pitch, dist, fov }   (angles in degrees, fov = vertical field of view)
 * yaw 0 / pitch 0 looks along +Y from the front (X to the right); pitch 90 looks straight down with X right and Y up
 * on screen, the same picture as the 2D editor. All functions return new cameras; none mutate.
 * Matrices are column-major Float64Array(16), ready for WebGL.
 */
const RAD = Math.PI / 180;
export const MIN_PITCH = -89; export const MAX_PITCH = 90; export const MIN_FOV = 10; export const MAX_FOV = 90;
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

export function createCamera({ target = [0, 0, 0], yaw = 30, pitch = 35, dist = 100, fov = 35 } = {}) {
  if (!Array.isArray(target) || target.length !== 3 || !target.every(fin)) throw new Error('camera target must be three finite numbers');
  if (![yaw, pitch, dist, fov].every(fin) || dist <= 0) throw new Error('camera angles and distance must be finite, distance above zero');
  return { target: [...target], yaw: ((yaw % 360) + 360) % 360, pitch: clamp(pitch, MIN_PITCH, MAX_PITCH), dist, fov: clamp(fov, MIN_FOV, MAX_FOV) };
}

/** Camera axes: right, up and forward (the direction the camera looks). */
export function basisOf(cam) {
  const y = cam.yaw * RAD; const p = cam.pitch * RAD;
  const eyeDir = [Math.sin(y) * Math.cos(p), -Math.cos(y) * Math.cos(p), Math.sin(p)];
  const f = [-eyeDir[0], -eyeDir[1], -eyeDir[2]];
  const u = [-Math.sin(y) * Math.sin(p), Math.cos(y) * Math.sin(p), Math.cos(p)];
  return { r: norm(cross(f, u)), u: norm(u), f, eyeDir };
}
export function eyeOf(cam) { const { eyeDir } = basisOf(cam); return [cam.target[0] + eyeDir[0] * cam.dist, cam.target[1] + eyeDir[1] * cam.dist, cam.target[2] + eyeDir[2] * cam.dist]; }

export function viewMatrix(cam) {
  const { r, u, f } = basisOf(cam); const e = eyeOf(cam); const m = new Float64Array(16);
  m[0] = r[0]; m[4] = r[1]; m[8] = r[2]; m[12] = -dot(r, e);
  m[1] = u[0]; m[5] = u[1]; m[9] = u[2]; m[13] = -dot(u, e);
  m[2] = -f[0]; m[6] = -f[1]; m[10] = -f[2]; m[14] = dot(f, e);
  m[15] = 1; return m;
}
export const clipRange = (cam, radius) => ({ near: Math.max(cam.dist * 0.01, 1e-6), far: (cam.dist + Math.max(radius, 0)) * 4 });
export function projMatrix(cam, aspect, radius = 0) {
  if (!(aspect > 0)) throw new Error('aspect must be above zero');
  const { near, far } = clipRange(cam, radius); const t = 1 / Math.tan((cam.fov * RAD) / 2); const m = new Float64Array(16);
  m[0] = t / aspect; m[5] = t; m[10] = (far + near) / (near - far); m[11] = -1; m[14] = (2 * far * near) / (near - far); return m;
}
export function mul4(a, b) { const o = new Float64Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; }
export const viewProj = (cam, aspect, radius = 0) => mul4(projMatrix(cam, aspect, radius), viewMatrix(cam));

/** World point -> pixel. `visible` is false behind the camera or outside the depth range. */
export function project(cam, p, w, h, radius = 0) {
  const m = viewProj(cam, w / h, radius); const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]; const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
  const z = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]; const wv = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
  if (!(wv > 0)) return { x: NaN, y: NaN, depth: Infinity, visible: false };
  return { x: ((x / wv + 1) / 2) * w, y: ((1 - y / wv) / 2) * h, depth: wv, visible: z / wv >= -1 && z / wv <= 1 };
}
/** Pixel -> ray from the eye through it. */
export function screenRay(cam, px, py, w, h) {
  const { r, u, f } = basisOf(cam); const th = Math.tan((cam.fov * RAD) / 2); const nx = (px / w) * 2 - 1; const ny = 1 - (py / h) * 2;
  const dir = norm([f[0] + r[0] * nx * th * (w / h) + u[0] * ny * th, f[1] + r[1] * nx * th * (w / h) + u[1] * ny * th, f[2] + r[2] * nx * th * (w / h) + u[2] * ny * th]);
  return { origin: eyeOf(cam), dir };
}

export function orbit(cam, dxPx, dyPx, degPerPx = 0.4) {
  if (!fin(dxPx) || !fin(dyPx)) return cam;
  return createCamera({ ...cam, yaw: cam.yaw - dxPx * degPerPx, pitch: cam.pitch + dyPx * degPerPx });
}
/** Drag the scene with the pointer: the point under the cursor stays under it. */
export function pan(cam, dxPx, dyPx, viewportHeightPx) {
  if (!fin(dxPx) || !fin(dyPx) || !(viewportHeightPx > 0)) return cam;
  const { r, u } = basisOf(cam); const s = (2 * cam.dist * Math.tan((cam.fov * RAD) / 2)) / viewportHeightPx;
  return { ...cam, target: [cam.target[0] - r[0] * dxPx * s + u[0] * dyPx * s, cam.target[1] - r[1] * dxPx * s + u[1] * dyPx * s, cam.target[2] - r[2] * dxPx * s + u[2] * dyPx * s] };
}
/** Zoom by a factor (>1 = further away). With a cursor position the point under the cursor stays put. */
export function zoom(cam, factor, cursor = null, w = 0, h = 0, limits = { min: 1e-3, max: 1e7 }) {
  if (!(factor > 0) || !fin(factor)) return cam;
  const dist = clamp(cam.dist * factor, limits.min, limits.max); const next = { ...cam, dist };
  if (!cursor || !(w > 0 && h > 0)) return next;
  const { r, u } = basisOf(cam); const th = Math.tan((cam.fov * RAD) / 2); const nx = (cursor.x / w) * 2 - 1; const ny = 1 - (cursor.y / h) * 2; const asp = w / h;
  const dh = th * (cam.dist - dist); const dw = dh * asp;
  next.target = [cam.target[0] + r[0] * nx * dw + u[0] * ny * dh, cam.target[1] + r[1] * nx * dw + u[1] * ny * dh, cam.target[2] + r[2] * nx * dw + u[2] * ny * dh];
  return next;
}

export const PRESETS = Object.freeze({ top: { yaw: 0, pitch: 90 }, front: { yaw: 0, pitch: 0 }, back: { yaw: 180, pitch: 0 }, right: { yaw: 90, pitch: 0 }, left: { yaw: 270, pitch: 0 }, iso: { yaw: 35, pitch: 32 } });
export function boundsRadius(b) { return Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) / 2; }
/** Look at the middle of the box from the current angles, far enough away to see all of it. */
export function fitCamera(cam, b, aspect) {
  if (!b || !b.min.every(fin) || !b.max.every(fin)) throw new Error('bounds must be finite');
  const radius = Math.max(boundsRadius(b), 1e-6); const tv = Math.tan((cam.fov * RAD) / 2); const th = tv * Math.max(aspect, 0.05); const t = Math.min(tv, th);
  return { ...cam, target: [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2], dist: (radius / t) * 1.08 };
}
export const viewPreset = (cam, name) => { const p = PRESETS[name]; if (!p) throw new Error(`unknown view "${name}"`); return createCamera({ ...cam, yaw: p.yaw, pitch: p.pitch }); };
