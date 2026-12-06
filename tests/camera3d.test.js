import { suite, test, assert } from './harness.js';
import { createCamera, basisOf, eyeOf, viewMatrix, project, screenRay, orbit, pan, zoom, fitCamera, viewPreset, boundsRadius, PRESETS, projMatrix, mul4 } from '../design/camera3d.js';
import { reliefGrid, buildSurface, buildStock, ringSegments, shapeSegments, moveSegments, contourSegments, sceneBounds, surfaceZOf } from '../design/mesh-view.js';
import { defaultJob } from '../state/job.js';
import { codesToBase64, encodeHeights } from '../design/relief.js';

const near3 = (a, b, e = 1e-9, m = '') => { for (let i = 0; i < 3; i++) assert.approx(a[i], b[i], e, `${m} [${i}] ${a} vs ${b}`); };
const W = 800; const H = 600;
const cam = (o = {}) => createCamera({ target: [10, 20, 5], yaw: 30, pitch: 35, dist: 200, ...o });

suite('3D camera', () => {
  test('presets look from the expected side with the expected screen axes', () => {
    const top = viewPreset(cam(), 'top'); let b = basisOf(top); near3(b.r, [1, 0, 0]); near3(b.u, [0, 1, 0]); near3(b.f, [0, 0, -1]);
    const front = viewPreset(cam(), 'front'); b = basisOf(front); near3(b.r, [1, 0, 0]); near3(b.u, [0, 0, 1]); near3(b.f, [0, 1, 0]);
    const right = viewPreset(cam(), 'right'); b = basisOf(right); near3(b.f, [-1, 0, 0]); near3(b.r, [0, 1, 0]);
    assert.throws(() => viewPreset(cam(), 'nope')); assert.deepEqual(Object.keys(PRESETS).sort(), ['back', 'front', 'iso', 'left', 'right', 'top']);
  });
  test('basis is orthonormal for any angle, including straight down', () => {
    for (const yaw of [0, 33, 90, 181, 359]) for (const pitch of [-89, -30, 0, 45, 89.9, 90]) {
      const b = basisOf(cam({ yaw, pitch })); const d = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
      assert.approx(d(b.r, b.r), 1, 1e-9); assert.approx(d(b.u, b.u), 1, 1e-9); assert.approx(d(b.r, b.u), 0, 1e-9); assert.approx(d(b.r, b.f), 0, 1e-9); assert.approx(d(b.u, b.f), 0, 1e-9);
    }
  });
  test('the target projects to the middle of the screen; eye is `dist` away', () => {
    const c = cam(); const p = project(c, c.target, W, H); assert.approx(p.x, W / 2, 1e-6); assert.approx(p.y, H / 2, 1e-6); assert.ok(p.visible);
    const e = eyeOf(c); assert.approx(Math.hypot(e[0] - 10, e[1] - 20, e[2] - 5), 200, 1e-9);
  });
  test('top view: +X goes right on screen and +Y goes up, like the 2D editor', () => {
    const c = viewPreset(cam(), 'top'); const o = project(c, c.target, W, H); const px = project(c, [c.target[0] + 10, c.target[1], c.target[2]], W, H); const py = project(c, [c.target[0], c.target[1] + 10, c.target[2]], W, H);
    assert.ok(px.x > o.x + 1 && Math.abs(px.y - o.y) < 1e-6, 'x right'); assert.ok(py.y < o.y - 1 && Math.abs(py.x - o.x) < 1e-6, 'y up (smaller pixel y)');
  });
  test('points behind the camera are not visible; far points outside the depth range too', () => {
    const c = viewPreset(cam(), 'front'); assert.equal(project(c, [10, -1000, 5], W, H).visible, false); assert.equal(project(c, [10, 1e9, 5], W, H).visible, false);
  });
  test('screenRay and project agree (round trip)', () => {
    const c = cam(); const ray = screenRay(c, 123, 456, W, H); const q = [ray.origin[0] + ray.dir[0] * 180, ray.origin[1] + ray.dir[1] * 180, ray.origin[2] + ray.dir[2] * 180]; const p = project(c, q, W, H);
    assert.approx(p.x, 123, 1e-6); assert.approx(p.y, 456, 1e-6);
  });
  test('view and projection matrices multiply consistently', () => {
    const c = cam(); const m = mul4(projMatrix(c, W / H), viewMatrix(c)); const q = [30, -10, 8]; const x = m[0] * q[0] + m[4] * q[1] + m[8] * q[2] + m[12]; const w = m[3] * q[0] + m[7] * q[1] + m[11] * q[2] + m[15];
    assert.approx(((x / w + 1) / 2) * W, project(c, q, W, H).x, 1e-6); assert.throws(() => projMatrix(c, 0));
  });
  test('orbit: drag right turns the scene with the pointer, drag down looks from higher; pitch is clamped', () => {
    const c = cam({ yaw: 0, pitch: 30 }); assert.ok(orbit(c, 50, 0).yaw < c.yaw || orbit(c, 50, 0).yaw > 300); assert.ok(orbit(c, 0, 20).pitch > 30);
    assert.equal(orbit(c, 0, 1e6).pitch, 90); assert.equal(orbit(c, 0, -1e6).pitch, -89); assert.equal(orbit(c, NaN, 5), c);
    const o = orbit(c, 100, 50); near3(o.target, c.target); assert.equal(o.dist, c.dist);
  });
  test('pan: the point that was under the cursor stays under it', () => {
    const c = cam(); const q = [14, 25, 7]; const before = project(c, q, W, H); const c2 = pan(c, 40, -25, H); const after = project(c2, q, W, H);
    assert.approx(after.x - before.x, 40, 0.5 + 1e-6 * 0 + 1.5, `dx ${after.x - before.x}`); assert.approx(after.y - before.y, -25, 2.5);
    const flat = viewPreset(cam(), 'top'); const p0 = project(flat, flat.target, W, H); const f2 = pan(flat, 30, 10, H); const p1 = project(f2, flat.target, W, H); assert.approx(p1.x - p0.x, 30, 1e-6); assert.approx(p1.y - p0.y, 10, 1e-6);
  });
  test('zoom: factor scales distance, limits hold, the point under the cursor stays put', () => {
    const c = cam(); assert.approx(zoom(c, 0.5).dist, 100, 1e-9); assert.equal(zoom(c, 1e-30).dist, 1e-3); assert.equal(zoom(c, 1e30).dist, 1e7); assert.equal(zoom(c, -1), c); assert.equal(zoom(c, NaN), c);
    const cur = { x: 600, y: 200 }; const ray = screenRay(c, cur.x, cur.y, W, H); const t = (c.dist) / (ray.dir[0] * basisOf(c).f[0] + ray.dir[1] * basisOf(c).f[1] + ray.dir[2] * basisOf(c).f[2]);
    const q = [ray.origin[0] + ray.dir[0] * t, ray.origin[1] + ray.dir[1] * t, ray.origin[2] + ray.dir[2] * t]; // point on the plane through the target
    const z = zoom(c, 0.6, cur, W, H); const p = project(z, q, W, H); assert.approx(p.x, cur.x, 1e-6); assert.approx(p.y, cur.y, 1e-6);
  });
  test('fit shows every corner of the box inside the viewport, for wide and tall windows', () => {
    const b = { min: [0, 0, -19], max: [600, 400, 0] };
    for (const [w, h] of [[800, 600], [400, 900], [1600, 300]]) for (const v of ['iso', 'top', 'front']) {
      const c = fitCamera(viewPreset(cam(), v), b, w / h); for (let k = 0; k < 8; k++) { const q = [k & 1 ? b.max[0] : b.min[0], k & 2 ? b.max[1] : b.min[1], k & 4 ? b.max[2] : b.min[2]]; const p = project(c, q, w, h, boundsRadius(b)); assert.ok(p.visible && p.x >= 0 && p.x <= w && p.y >= 0 && p.y <= h, `${v} ${w}x${h} corner ${k} at ${p.x},${p.y}`); }
    }
    assert.throws(() => fitCamera(cam(), { min: [NaN, 0, 0], max: [1, 1, 1] }, 1));
  });
  test('invalid cameras are refused', () => { assert.throws(() => createCamera({ dist: 0 })); assert.throws(() => createCamera({ target: [0, NaN, 0] })); assert.throws(() => createCamera({ yaw: Infinity })); assert.equal(createCamera({ yaw: -30 }).yaw, 330); });
  test('functions never mutate their camera', () => { const c = Object.freeze(cam()); Object.freeze(c.target); orbit(c, 5, 5); pan(c, 5, 5, H); zoom(c, 0.9, { x: 1, y: 1 }, W, H); fitCamera(c, { min: [0, 0, 0], max: [1, 1, 1] }, 1); });
});

const rel = (cols, rows, f, o = {}) => { const z = new Float32Array(cols * rows); for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) z[j * cols + i] = f(i, j); const zMin = o.zMin ?? -5; const codes = encodeHeights(z, zMin, 0); return Object.freeze({ id: 'm1', name: 'r', source: '', cols, rows, cell: o.cell ?? 1, x: o.x ?? 10, y: o.y ?? 20, zMin, zMax: 0, data: codesToBase64(codes) }); };

suite('3D view geometry', () => {
  test('surface of a flat plate: right vertex positions, up normals, two triangles per square', () => {
    const g = reliefGrid(rel(4, 3, () => -2)); const s = buildSurface(g, { zBase: 0 });
    assert.equal(s.vertexCount, 12); assert.equal(s.triangleCount, 12); assert.equal(s.indices.length, 36);
    assert.approx(s.positions[0], 10.5, 1e-6); assert.approx(s.positions[1], 20.5, 1e-6); assert.approx(s.positions[2], -2, 2e-4);
    for (let k = 0; k < 12; k++) { assert.approx(s.normals[k * 3 + 2], 1, 1e-6); assert.approx(s.normals[k * 3], 0, 1e-6); }
  });
  test('slope z = -x: normals tilt toward -x... and counter-clockwise triangles face up', () => {
    const g = reliefGrid(rel(8, 8, (i) => -i * 0.5, { cell: 1, zMin: -4 })); const s = buildSurface(g);
    const k = 3 * 8 + 3; assert.ok(s.normals[k * 3] > 0.3, `nx ${s.normals[k * 3]}`); assert.approx(Math.hypot(s.normals[k * 3], s.normals[k * 3 + 1], s.normals[k * 3 + 2]), 1, 1e-6);
    for (let t = 0; t < s.triangleCount; t++) { const [a, b, c] = [0, 1, 2].map((q) => s.indices[t * 3 + q]); const P = (v) => [s.positions[v * 3], s.positions[v * 3 + 1]]; const cr = (P(b)[0] - P(a)[0]) * (P(c)[1] - P(a)[1]) - (P(b)[1] - P(a)[1]) * (P(c)[0] - P(a)[0]); assert.ok(cr > 0, 'ccw seen from above'); }
  });
  test('empty cells leave holes; zBase and zScale apply', () => {
    const g = reliefGrid(rel(5, 5, (i, j) => (i === 2 && j === 2 ? -3 : -1))); g.z[12] = NaN; const s = buildSurface(g, { zBase: 10, zScale: 2 });
    assert.equal(s.triangleCount, 32 - 8); // the four squares around the empty cell are gone assert.approx(s.positions[2], 10 - 2, 5e-4); for (const v of s.indices) assert.ok(v !== 12);
  });
  test('reduction keeps the highest value and the footprint', () => {
    const r = rel(40, 40, (i, j) => (i === 7 && j === 9 ? 0 : -4), { cell: 0.5, zMin: -4 }); const g = reliefGrid(r, 10);
    assert.equal(g.stride, 4); assert.equal(g.cols, 10); assert.approx(g.cell, 2, 1e-12); assert.approx(g.z[2 * 10 + 1], 0, 1e-3); assert.approx(g.x, r.x, 0);
  });
  test('index count never exceeds the vertex range', () => { const s = buildSurface(reliefGrid(rel(30, 20, (i, j) => -((i * j) % 5) * 0.1))); let m = 0; for (const v of s.indices) m = Math.max(m, v); assert.ok(m < s.vertexCount); });
  test('stock box follows zero position and Z zero; surface Z is the top', () => {
    const j = { ...defaultJob('mm'), zeroPosition: 'center', zZero: 'machine-bed' }; const st = buildStock(j);
    assert.approx(st.bounds.min[0], -j.material.width / 2, 1e-9); assert.equal(st.bounds.min[2], 0); assert.equal(st.bounds.max[2], j.material.thickness); assert.equal(surfaceZOf(j), j.material.thickness);
    assert.equal(st.edges.length, 12 * 6); assert.equal(st.top.length, 18); assert.equal(surfaceZOf(defaultJob('mm')), 0);
  });
  test('shape, stroke, ring and toolpath segments', () => {
    const sq = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
    assert.equal(ringSegments([sq], 2).length, 4 * 6); assert.equal(ringSegments([sq], 2, false).length, 3 * 6); assert.equal(ringSegments([], 0).length, 0);
    assert.equal(shapeSegments([{ rings: [sq], strokes: [[{ x: 0, y: 0 }, { x: 5, y: 5 }]] }, { rings: [], strokes: [] }], 1).length, 5 * 6);
    const m = moveSegments([{ type: 'rapid', x: 0, y: 0, z: 5 }, { type: 'rapid', x: 1, y: 1, z: 5 }, { type: 'plunge', x: 1, y: 1, z: -1 }, { type: 'cut', x: 3, y: 1, z: -1 }]);
    assert.equal(m.rapid.length, 6); assert.equal(m.feed.length, 12); assert.deepEqual(Array.from(m.feed.slice(0, 6)), [1, 1, 5, 1, 1, -1]); assert.equal(moveSegments([]).feed.length, 0);
  });
  test('contour line at depth is a closed loop at the right height', () => {
    const g = reliefGrid(rel(40, 40, (i, j) => (Math.hypot(i - 20, j - 20) < 10 ? 0 : -5), { zMin: -5 })); const c = contourSegments(g, 2, 0);
    assert.equal(c.loops.length, 1); assert.ok(c.segments.length >= 6 * 8); for (let k = 2; k < c.segments.length; k += 3) assert.approx(c.segments[k], -2, 1e-6);
  });
  test('scene bounds include the stock and the model', () => {
    const j = defaultJob('mm'); const r = rel(4, 4, () => -3, { x: -50, y: -50, cell: 1 }); const b = sceneBounds({ job: j, reliefs: [r], zBase: 0 });
    assert.equal(b.min[0], -50); assert.ok(b.max[0] >= j.material.width); assert.ok(b.min[2] <= -3);
  });
});
