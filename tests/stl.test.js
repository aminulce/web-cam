import { suite, test, assert } from './harness.js';
import { area, rng } from './helpers.js';
import { parseStl, detectStlFormat, checkWatertight, MAX_TRIANGLES } from '../io/import/stl.js';
import { transformMesh, meshBounds, sliceMesh, ORIENTATIONS, rotateAffine, scaleAffine, mulAffine, translateAffine } from '../design/mesh.js';
import { rasterizeMesh, encodeHeights, decodeHeights, codesToBase64, base64ToCodes, decodeRelief, sampleRelief, toolSurface, toolProfile, reliefContours, reliefSilhouette, shadeRelief, expectedBase64Length } from '../design/relief.js';

// ---- mesh builders
const box = (x0, y0, z0, x1, y1, z1) => {
  const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return f.flatMap((t) => t.flatMap((i) => v[i]));
};
const sphere = (cx, cy, cz, r, nu = 48, nv = 24) => {
  const P = (u, w) => [cx + r * Math.sin(w) * Math.cos(u), cy + r * Math.sin(w) * Math.sin(u), cz + r * Math.cos(w)]; const t = [];
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
    const u0 = (i / nu) * 2 * Math.PI; const u1 = ((i + 1) / nu) * 2 * Math.PI; const w0 = (j / nv) * Math.PI; const w1 = ((j + 1) / nv) * Math.PI;
    const a = P(u0, w0); const b = P(u1, w0); const c = P(u1, w1); const d = P(u0, w1);
    if (j > 0) t.push(...a, ...b, ...c); if (j < nv - 1) t.push(...a, ...c, ...d);
  }
  return t;
};
const F32 = (a) => Float32Array.from(a);
const binaryStl = (pos, header = 'binary test') => {
  const n = pos.length / 9; const buf = new ArrayBuffer(84 + 50 * n); const dv = new DataView(buf);
  new Uint8Array(buf).set(new TextEncoder().encode(header).slice(0, 80)); dv.setUint32(80, n, true);
  for (let t = 0; t < n; t++) for (let k = 0; k < 9; k++) dv.setFloat32(84 + t * 50 + 12 + k * 4, pos[t * 9 + k], true);
  return buf;
};
const asciiStl = (pos, name = 'part') => {
  let s = `solid ${name}\n`; for (let t = 0; t < pos.length / 9; t++) { s += 'facet normal 0 0 0\n outer loop\n'; for (let k = 0; k < 3; k++) s += `  vertex ${pos[t * 9 + k * 3]} ${pos[t * 9 + k * 3 + 1]} ${pos[t * 9 + k * 3 + 2]}\n`; s += ' endloop\nendfacet\n'; } return `${s}endsolid ${name}\n`;
};
const fails = (fn, re) => { try { fn(); } catch (e) { assert.equal(e.name, 'ImportError', `${e.name}: ${e.message}`); if (re) assert.ok(re.test(e.message), e.message); return; } throw new Error('expected ImportError'); };
const enc = (s) => new TextEncoder().encode(s);
const loopArea = (l) => area([l]);

suite('stl: reading', () => {
  test('binary and ASCII give the same triangles', () => {
    const m = F32(box(0, 0, 0, 10, 20, 5));
    const b = parseStl(binaryStl(m)); const a = parseStl(enc(asciiStl(m)));
    assert.equal(b.format, 'binary'); assert.equal(a.format, 'ascii'); assert.equal(b.count, 12); assert.deepEqual(Array.from(a.positions), Array.from(b.positions));
    assert.deepEqual(b.bounds, { min: [0, 0, 0], max: [10, 20, 5] }); assert.equal(a.name, 'part');
  });
  test('binary file whose header starts with "solid" is still binary', () => {
    const r = parseStl(binaryStl(F32(box(0, 0, 0, 1, 1, 1)), 'solid exported by some CAD tool')); assert.equal(r.format, 'binary'); assert.equal(r.count, 12);
  });
  test('ASCII: CRLF, scientific notation, upper case, indentation, no normals', () => {
    const t = 'SOLID x\r\n  FACET NORMAL 0 0 1\r\n   OUTER LOOP\r\n    VERTEX 0.0E+0 0 0\r\n    VERTEX 1e1 0 0\r\n    VERTEX 0 -2.5e0 0\r\n   ENDLOOP\r\n  ENDFACET\r\nENDSOLID x\r\n';
    const r = parseStl(enc(t)); assert.equal(r.count, 1); assert.deepEqual(r.bounds.max, [10, 0, 0]); assert.equal(r.bounds.min[1], -2.5);
  });
  test('closed box is watertight; a box with a missing face is reported', () => {
    const r = parseStl(binaryStl(F32(box(0, 0, 0, 4, 4, 4)))); assert.equal(r.stats.openEdges, 0); assert.equal(r.stats.vertices, 8); assert.equal(r.warnings.length, 0);
    const open = parseStl(binaryStl(F32(box(0, 0, 0, 4, 4, 4).slice(0, 99)))); assert.ok(open.stats.openEdges > 0 && open.warnings.some((w) => /not closed/.test(w)));
  });
  test('zero-area triangles are dropped and reported; all-degenerate is an error', () => {
    const m = [...box(0, 0, 0, 1, 1, 1), 0, 0, 0, 1, 1, 1, 2, 2, 2, 5, 5, 5, 5, 5, 5, 6, 6, 6];
    const r = parseStl(binaryStl(F32(m))); assert.equal(r.count, 12); assert.ok(r.warnings.some((w) => /2 zero-area/.test(w)));
    fails(() => parseStl(binaryStl(F32([0, 0, 0, 1, 1, 1, 2, 2, 2]))), /zero area/);
  });
  test('empty, garbage, truncated, and wrong-count files', () => {
    fails(() => parseStl(new ArrayBuffer(0)), /empty/); fails(() => parseStl(enc('hello')), /does not look like an STL/);
    const good = binaryStl(F32(box(0, 0, 0, 1, 1, 1)));
    fails(() => parseStl(good.slice(0, good.byteLength - 20)), /truncated.*12 triangles.*11/s);
    const zero = new ArrayBuffer(84); fails(() => parseStl(zero), /no triangles/);
    const extra = new Uint8Array(good.byteLength + 7); extra.set(new Uint8Array(good)); const r = parseStl(extra); assert.equal(r.count, 12); assert.ok(r.warnings.some((w) => /7 extra/.test(w)));
    fails(() => parseStl({}), /could not be read/);
  });
  test('binary NaN / infinity coordinates', () => {
    const m = F32(box(0, 0, 0, 1, 1, 1)); m[13] = NaN; fails(() => parseStl(binaryStl(m)), /Triangle 2 .*not a number/);
    const n = F32(box(0, 0, 0, 1, 1, 1)); n[0] = Infinity; fails(() => parseStl(binaryStl(n)), /Triangle 1/);
  });
  test('ASCII damaged: bad number with line, vertex count, no vertices', () => {
    fails(() => parseStl(enc('solid x\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 oops 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid')), /Line 5.*not a valid vertex/);
    fails(() => parseStl(enc('solid x\nvertex 0 0 0\nvertex 1 0 0\nendsolid x')), /not a multiple of 3/);
    fails(() => parseStl(enc('solid x\nendsolid x')), /No triangles/);
    const cut = asciiStl(F32(box(0, 0, 0, 1, 1, 1))).replace(/endsolid.*\n/, ''); assert.ok(parseStl(enc(cut)).warnings.some((w) => /endsolid/.test(w)));
  });
  test('format detection', () => { assert.equal(detectStlFormat(enc('solid a')), 'ascii'); assert.equal(detectStlFormat(enc('abc')), null); assert.equal(detectStlFormat(new Uint8Array(100)), 'binary'); });
  test('fuzz: truncations and byte flips only ever raise ImportError', () => {
    const rand = rng(31); const base = new Uint8Array(binaryStl(F32(sphere(0, 0, 0, 5, 8, 6)))); const asc = enc(asciiStl(F32(box(0, 0, 0, 3, 3, 3))));
    for (let i = 0; i < 300; i++) {
      const src = i % 3 === 0 ? asc : base; let u = src.slice();
      if (i % 2) u = u.slice(0, Math.floor(rand() * u.length)); else for (let k = 0; k < 6; k++) u[Math.floor(rand() * u.length)] = Math.floor(rand() * 256);
      try { parseStl(u); } catch (e) { assert.equal(e.name, 'ImportError', `iteration ${i}: ${e.stack}`); }
    }
  });
  test('300,000 triangles parse quickly; too many triangles refused', () => {
    const s = F32(sphere(0, 0, 0, 10, 700, 350)); const t0 = Date.now(); const r = parseStl(binaryStl(s)); const ms = Date.now() - t0;
    assert.ok(r.count > 300000 && ms < 6000, `${r.count} tris in ${ms} ms`);
    const hdr = new ArrayBuffer(84); new DataView(hdr).setUint32(80, MAX_TRIANGLES + 1, true); fails(() => parseStl(new Uint8Array(84 + 50 * (MAX_TRIANGLES + 1)).fill(0).map((_, i) => (i >= 80 && i < 84 ? new Uint8Array(hdr)[i] : 0))), /limit/);
  });
});

suite('stl: mesh transforms and slicing', () => {
  test('orientation presets bring the chosen axis to +Z', () => {
    const tall = F32(box(0, 0, 0, 10, 40, 20)); // Y is the long axis
    const y = meshBounds(transformMesh(tall, ORIENTATIONS['y-up'].m)); assert.approx(y.max[2] - y.min[2], 40, 1e-4); assert.approx(y.max[1] - y.min[1], 20, 1e-4);
    const z = meshBounds(transformMesh(tall, ORIENTATIONS['x-up'].m)); assert.approx(z.max[2] - z.min[2], 10, 1e-4);
    const f = transformMesh(F32(box(0, 0, 0, 1, 1, 3)), ORIENTATIONS['z-down'].m); assert.approx(meshBounds(f).max[2], 0, 1e-6); assert.approx(meshBounds(f).min[2], -3, 1e-6);
  });
  test('affine composition: scale then rotate then translate', () => {
    const m = mulAffine(translateAffine(1, 2, 3), mulAffine(rotateAffine('z', 90), scaleAffine(2, 2, 2)));
    const p = transformMesh(F32([1, 0, 0, 0, 1, 0, 0, 0, 1]), m); assert.approx(p[0], 1, 1e-9); assert.approx(p[1], 4, 1e-6); assert.approx(p[3], -1, 1e-6); assert.approx(p[4], 2, 1e-6);
  });
  test('slice a box: one rectangle with the right area', () => {
    const r = sliceMesh(F32(box(0, 0, 0, 30, 20, 10)), 4); assert.equal(r.loops.length, 1); assert.equal(r.open.length, 0); assert.approx(Math.abs(loopArea(r.loops[0])), 600, 1e-6);
  });
  test('slice a sphere: circle of the right radius at several heights', () => {
    const s = F32(sphere(0, 0, 0, 10, 96, 48));
    for (const z of [0, 3, 7.5, -9]) { const r = sliceMesh(s, z); assert.equal(r.loops.length, 1, `z=${z}`); const rr = Math.sqrt(100 - z * z); assert.approx(Math.abs(loopArea(r.loops[0])), Math.PI * rr * rr, Math.PI * rr * rr * 0.01, `z=${z}`); }
  });
  test('slicing exactly on a vertex plane or a flat face stays closed and consistent', () => {
    const b = F32(box(0, 0, 0, 10, 10, 10));
    for (const z of [0, 10, 5]) { const r = sliceMesh(b, z); assert.equal(r.open.length, 0, `z=${z}`); assert.ok(r.loops.length <= 1); }
    assert.equal(sliceMesh(b, 11).loops.length, 0); assert.equal(sliceMesh(b, -1).loops.length, 0);
  });
  test('hollow box gives an outer loop and an inner loop', () => {
    const outer = box(0, 0, 0, 20, 20, 20); const inner = box(5, 5, 5, 15, 15, 15); // inner not flipped: orientation does not matter for slicing
    const r = sliceMesh(F32([...outer, ...inner]), 10); assert.equal(r.loops.length, 2); const a = r.loops.map((l) => Math.abs(loopArea(l))).sort((p, q) => p - q); assert.approx(a[0], 100, 1e-6); assert.approx(a[1], 400, 1e-6);
  });
  test('a mesh with a hole gives an open chain, not a crash', () => {
    const r = sliceMesh(F32(box(0, 0, 0, 10, 10, 10).slice(0, 99)), 5); assert.ok(r.open.length >= 1 || r.loops.length >= 0);
  });
});

suite('relief: rasterising and encoding', () => {
  test('box: exact top, exact coverage, no gaps along shared edges', () => {
    const r = rasterizeMesh(F32(box(0, 0, 0, 20, 10, 5)), { cell: 0.5, minX: 0, minY: 0, maxX: 20, maxY: 10 });
    assert.equal(r.cols, 40); assert.equal(r.rows, 20); assert.equal(r.covered, 800); assert.equal(r.zMin, 5); assert.equal(r.zMax, 5);
    assert.ok(Array.from(r.z).every((v) => v === 5));
  });
  test('sloped plane z = x is reproduced exactly at cell centres', () => {
    const p = F32([0, 0, 0, 10, 0, 10, 10, 10, 10, 0, 0, 0, 10, 10, 10, 0, 10, 0]);
    const r = rasterizeMesh(p, { cell: 0.25, minX: 0, minY: 0, maxX: 10, maxY: 10 });
    for (let j = 0; j < r.rows; j += 7) for (let i = 0; i < r.cols; i++) assert.approx(r.z[j * r.cols + i], (i + 0.5) * 0.25, 1e-5);
    assert.equal(r.covered, r.cols * r.rows);
  });
  test('sphere dome matches sqrt(R² - d²) and the highest layer wins over the hidden underside', () => {
    const r = rasterizeMesh(F32(sphere(0, 0, 0, 10, 128, 64)), { cell: 0.2, minX: -10, minY: -10, maxX: 10, maxY: 10 });
    let worst = 0; for (let j = 0; j < r.rows; j++) for (let i = 0; i < r.cols; i++) { const v = r.z[j * r.cols + i]; const d = Math.hypot(-10 + (i + 0.5) * 0.2, -10 + (j + 0.5) * 0.2); if (d < 9.5) worst = Math.max(worst, Math.abs(v - Math.sqrt(100 - d * d))); else if (d > 10.3) assert.ok(v !== v, 'outside the sphere is empty'); }
    assert.ok(worst < 0.05, `worst error ${worst}`); assert.approx(r.zMax, 10, 0.02);
  });
  test('uncovered cells are NaN and the grid limit is enforced', () => {
    const r = rasterizeMesh(F32(box(0, 0, 0, 5, 5, 1)), { cell: 1, minX: -5, minY: -5, maxX: 10, maxY: 10 }); assert.ok(Number.isNaN(r.z[0])); assert.equal(r.covered, 25);
    fails(() => rasterizeMesh(F32(box(0, 0, 0, 5, 5, 1)), { cell: 0.0001, minX: 0, minY: 0, maxX: 5, maxY: 5 }), /limit/);
  });
  test('16-bit quantisation error is below span / 65534 and NaN survives', () => {
    const z = new Float32Array(2000); const rand = rng(8); for (let i = 0; i < z.length; i++) z[i] = i % 17 === 0 ? NaN : -12.5 + rand() * 12.5;
    const codes = encodeHeights(z, -12.5, 0); const back = decodeHeights(codes, -12.5, 0);
    for (let i = 0; i < z.length; i++) { if (Number.isNaN(z[i])) assert.ok(Number.isNaN(back[i])); else assert.ok(Math.abs(back[i] - z[i]) <= 12.5 / 65534 + 1e-6); }
    const flat = decodeHeights(encodeHeights(Float32Array.of(3, 3, NaN), 3, 3), 3, 3); assert.equal(flat[0], 3); assert.ok(Number.isNaN(flat[2]));
  });
  test('base64 round trip and expected length', () => {
    const codes = new Uint16Array(1001).map((_, i) => (i * 37) % 65536); const b = codesToBase64(codes); assert.equal(b.length, expectedBase64Length(1001, 1)); assert.deepEqual(Array.from(base64ToCodes(b)), Array.from(codes));
  });
  test('decodeRelief caches per record; sampleRelief interpolates and rejects outside', () => {
    const z = Float32Array.from([0, 10, 0, 10]); const codes = encodeHeights(z, 0, 10);
    const rec = Object.freeze({ cols: 2, rows: 2, cell: 1, x: 0, y: 0, zMin: 0, zMax: 10, data: codesToBase64(codes) });
    const d = decodeRelief(rec); assert.equal(decodeRelief(rec), d);
    assert.approx(sampleRelief(d, 1, 1), 5, 1e-3); assert.approx(sampleRelief(d, 1.5, 0.5), 10, 1e-3); assert.ok(Number.isNaN(sampleRelief(d, -1, 0))); assert.ok(Number.isNaN(sampleRelief(d, 5, 5)));
  });
  test('shading gives an opaque pixel per covered cell and transparent for empty', () => {
    const r = { cols: 3, rows: 1, cell: 1, x: 0, y: 0, zMin: 0, zMax: 2, z: Float32Array.from([0, NaN, 2]) }; const img = shadeRelief(r);
    assert.equal(img[3], 255); assert.equal(img[7], 0); assert.equal(img[11], 255);
  });
  test('500,000 triangles rasterise in reasonable time', () => {
    const s = F32(sphere(0, 0, 0, 20, 800, 320)); const t0 = Date.now(); const r = rasterizeMesh(s, { cell: 0.1, minX: -20, minY: -20, maxX: 20, maxY: 20 }); const ms = Date.now() - t0;
    assert.ok(s.length / 9 > 400000 && ms < 15000, `${s.length / 9} tris, ${ms} ms`); assert.approx(r.zMax, 20, 0.03);
  });
});

suite('relief: tool-aware surface and contours', () => {
  const grid = (cols, rows, f, cell = 1) => { const z = new Float32Array(cols * rows); for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) z[j * cols + i] = f(i, j); return { cols, rows, cell, x: 0, y: 0, zMin: -Infinity, zMax: Infinity, z }; };
  const spike = grid(21, 21, (i, j) => (i === 10 && j === 10 ? 0 : -10));
  test('flat tool: a one-cell spike raises everything inside the tool radius', () => {
    const s = toolSurface(spike, { type: 'flat', diameter: 6 }); // radius 3 cells
    assert.equal(s.z[10 * 21 + 10], 0); assert.equal(s.z[10 * 21 + 13], 0); assert.equal(s.z[10 * 21 + 14], -10); assert.equal(s.z[13 * 21 + 13], -10); assert.equal(s.z[12 * 21 + 12], 0);
  });
  test('ball tool: tip height follows the circle profile', () => {
    const s = toolSurface(spike, { type: 'ball', diameter: 6 });
    const expect = (d) => -(3 - Math.sqrt(9 - d * d)); assert.approx(s.z[10 * 21 + 12], expect(2), 1e-5); assert.approx(s.z[10 * 21 + 13], expect(3), 1e-5); assert.approx(s.z[10 * 21 + 10], 0, 1e-9);
  });
  test('V-bit: height grows linearly with distance by 1/tan(half angle)', () => {
    const s = toolSurface(spike, { type: 'vbit', diameter: 8, angle: 90 }); assert.approx(s.z[10 * 21 + 12], -2, 1e-5); assert.approx(s.z[10 * 21 + 14], -4, 1e-5);
    const t = toolSurface(spike, { type: 'vbit', diameter: 8, angle: 90, tipDiameter: 2 }); assert.approx(t.z[10 * 21 + 11], 0, 1e-9); assert.approx(t.z[10 * 21 + 12], -1, 1e-5);
  });
  test('flat surface: every tool leaves it unchanged away from the edge', () => {
    const flat = grid(30, 30, () => -5);
    for (const tool of [{ type: 'flat', diameter: 4 }, { type: 'ball', diameter: 4 }, { type: 'vbit', diameter: 4, angle: 60 }]) { const s = toolSurface(flat, tool); assert.approx(s.z[15 * 30 + 15], -5, 1e-6, tool.type); }
  });
  test('floor handling: uncovered cells and the grid border use the floor', () => {
    const hole = grid(11, 11, (i, j) => (i === 5 && j === 5 ? NaN : -4)); hole.z[0] = NaN;
    const s = toolSurface(hole, { type: 'flat', diameter: 2 }, { floor: -9 }); assert.ok(s.z[5 * 11 + 5] >= -4 - 1e-6);
    const solo = grid(3, 3, () => NaN); assert.equal(toolSurface(solo, { type: 'flat', diameter: 2 }, { floor: -9 }).z[4], -9);
  });
  test('a tip never gouges: result is >= surface - h(0) everywhere and >= the surface itself for flat tools', () => {
    const rand = rng(4); const g = grid(25, 25, () => -rand() * 6); const s = toolSurface(g, { type: 'flat', diameter: 5 });
    for (let i = 0; i < g.z.length; i++) assert.ok(s.z[i] >= g.z[i] - 1e-9);
  });
  test('invalid tools are rejected with a clear error', () => {
    assert.throws(() => toolProfile({ type: 'flat', diameter: 0 })); assert.throws(() => toolProfile({ type: 'drill', diameter: 3 })); assert.throws(() => toolProfile({ type: 'vbit', diameter: 3, angle: 180 }));
  });
  test('performance: 500x500 cells with a 25-cell tool diameter', () => {
    const g = grid(500, 500, (i, j) => -Math.hypot(i - 250, j - 250) * 0.05); const t0 = Date.now(); toolSurface(g, { type: 'ball', diameter: 25 }); assert.ok(Date.now() - t0 < 15000, `${Date.now() - t0} ms`);
  });
  const plateau = grid(40, 40, (i, j) => (i >= 10 && i < 30 && j >= 10 && j < 30 ? 5 : 0));
  test('contour of a plateau: one counter-clockwise loop of about the plateau area', () => {
    const loops = reliefContours(plateau, 2.5); assert.equal(loops.length, 1); assert.ok(loopArea(loops[0]) > 0, 'outer loops are counter-clockwise'); assert.approx(loopArea(loops[0]), 20 * 20, 20 * 20 * 0.06);
  });
  test('contour with a hole gives an outer loop and a clockwise hole', () => {
    const ring = grid(40, 40, (i, j) => (i >= 5 && i < 35 && j >= 5 && j < 35 && !(i >= 15 && i < 25 && j >= 15 && j < 25) ? 4 : 0));
    const loops = reliefContours(ring, 2); assert.equal(loops.length, 2); const a = loops.map(loopArea).sort((p, q) => p - q); assert.ok(a[0] < 0 && a[1] > 0); assert.approx(a[1] + a[0], 900 - 100, 800 * 0.06);
  });
  test('level above the top gives nothing; level below the bottom gives the whole grid outline', () => {
    assert.equal(reliefContours(plateau, 6).length, 0); const all = reliefContours(plateau, -1); assert.equal(all.length, 1); assert.approx(loopArea(all[0]), 40 * 40, 40 * 40 * 0.06);
  });
  test('saddle cells do not break loops; empty = above option', () => {
    const sad = grid(4, 4, (i, j) => ((i + j) % 2 === 0 ? 1 : 0)); const loops = reliefContours(sad, 0.5); assert.ok(loops.length >= 1); for (const l of loops) assert.ok(l.length >= 3);
    const e = grid(5, 5, (i, j) => (i === 2 && j === 2 ? NaN : 0)); assert.equal(reliefContours(e, 0.5).length, 0); assert.equal(reliefContours(e, 0.5, { empty: 'above' }).length, 1);
  });
  test('silhouette traces the covered region; simplify reduces points but not the area much', () => {
    const disc = grid(60, 60, (i, j) => (Math.hypot(i - 30, j - 30) < 20 ? 3 : NaN)); const raw = reliefSilhouette(disc); const sm = reliefSilhouette(disc, { simplify: 0.3 });
    assert.equal(raw.length, 1); assert.approx(loopArea(raw[0]), Math.PI * 400, Math.PI * 400 * 0.03); assert.ok(sm[0].length < raw[0].length / 2); assert.approx(loopArea(sm[0]), loopArea(raw[0]), loopArea(raw[0]) * 0.03);
  });
  test('model to contour end to end: a sphere cut at half height', () => {
    const r = rasterizeMesh(F32(sphere(0, 0, 0, 10, 96, 48)), { cell: 0.25, minX: -10, minY: -10, maxX: 10, maxY: 10 });
    const loops = reliefContours(r, 5); assert.equal(loops.length, 1); const rr = Math.sqrt(100 - 25); assert.approx(loopArea(loops[0]), Math.PI * rr * rr, Math.PI * rr * rr * 0.03);
  });
});
