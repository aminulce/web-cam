/**
 * A drawable model of the cutting tool for the 3D preview: a surface of revolution about the vertical axis, tip at (x, y, z).
 *   buildToolMesh({ type, diameter, angle?, tip? }, { x, y, z }, { segments, length }) -> { positions, normals, height, indices, vertexCount, triangleCount, tint }
 * The cutter follows the same profile the simulation cuts with (flat end mill, ball nose, V-bit with optional flat tip, drill point),
 * then a plain shank and a wider holder, so the picture shows what is removing material. Millimetres, Z up.
 */
const TAU = Math.PI * 2;

/** Profile from the tip upward as segments {a:[r,z], b:[r,z], na:[nr,nz], nb:[nr,nz]}; normals are outward in the (r, z) half plane. */
export function toolProfileSegments(tool, length = 40) {
  const R = Math.max(tool.diameter / 2, 0.05); const segs = [];
  const flat = (a, b) => { const dr = b[0] - a[0]; const dz = b[1] - a[1]; const l = Math.hypot(dr, dz) || 1; const n = [dz / l, -dr / l]; segs.push({ a, b, na: n, nb: n }); };
  let top = [R, 0];
  if (tool.type === 'ball') {
    const steps = 14; let prev = [0, 0]; let pn = [0, -1];
    for (let i = 1; i <= steps; i++) { const t = (i / steps) * (Math.PI / 2); const pt = [R * Math.sin(t), R - R * Math.cos(t)]; const nn = [Math.sin(t), -Math.cos(t)]; segs.push({ a: prev, b: pt, na: pn, nb: nn }); prev = pt; pn = nn; }
    top = [R, R];
  } else if (tool.type === 'vbit' || tool.type === 'drill') {
    const half = ((tool.angle || (tool.type === 'drill' ? 118 : 90)) * Math.PI) / 360; const k = 1 / Math.tan(half); const t = tool.type === 'vbit' ? Math.min((tool.tip || 0) / 2, R) : 0;
    if (t > 1e-9) flat([0, 0], [t, 0]);
    const h = (R - t) * k; flat([t, 0], [R, h]); top = [R, h];
  } else flat([0, 0], [R, 0]);
  const shaftTop = Math.max(top[1] + Math.min(25, Math.max(R * 4, 8)), length * 0.55); // cutter and shank
  flat(top, [R, shaftTop]);
  const hr = Math.max(R * 1.7, 4); flat([R, shaftTop], [hr, shaftTop]); flat([hr, shaftTop], [hr, length]); flat([hr, length], [0, length]);
  return segs;
}

export function buildToolMesh(tool, at, { segments = 40, length = 40 } = {}) {
  const segs = toolProfileSegments(tool, length); const n = segments;
  const vertexCount = segs.length * 2 * (n + 1); const positions = new Float32Array(vertexCount * 3); const normals = new Float32Array(vertexCount * 3); const height = new Float32Array(vertexCount).fill(0.5);
  const indices = new Uint32Array(segs.length * n * 6); let v = 0; let t = 0;
  segs.forEach((s) => {
    const base = v;
    for (const [p, nn] of [[s.a, s.na], [s.b, s.nb]]) for (let i = 0; i <= n; i++) {
      const a = (i / n) * TAU; const c = Math.cos(a); const sn = Math.sin(a);
      positions[v * 3] = at.x + p[0] * c; positions[v * 3 + 1] = at.y + p[0] * sn; positions[v * 3 + 2] = at.z + p[1];
      normals[v * 3] = nn[0] * c; normals[v * 3 + 1] = nn[0] * sn; normals[v * 3 + 2] = nn[1]; v++;
    }
    for (let i = 0; i < n; i++) { const a0 = base + i; const a1 = a0 + 1; const b0 = base + n + 1 + i; const b1 = b0 + 1; indices[t++] = a0; indices[t++] = a1; indices[t++] = b1; indices[t++] = a0; indices[t++] = b1; indices[t++] = b0; }
  });
  return { positions, normals, height, indices, vertexCount, triangleCount: t / 3, tint: [0.62, 0.66, 0.72] };
}
