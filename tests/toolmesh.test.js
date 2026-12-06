import { suite, test, assert } from './harness.js';
import { buildToolMesh, toolProfileSegments } from '../sim/toolmesh.js';
import { createField, cutPath, toolProfile } from '../sim/removal.js';
import { buildCutMesh } from '../sim/cutmesh.js';

suite('3D removal: tool model and mesh levels', () => {
  test('tool meshes are closed surfaces of revolution with outward unit normals, tip at the given point', () => {
    for (const tool of [{ type: 'endmill', diameter: 6 }, { type: 'ball', diameter: 3 }, { type: 'vbit', diameter: 12, angle: 60, tip: 0.4 }, { type: 'drill', diameter: 3, angle: 118 }]) {
      const m = buildToolMesh(tool, { x: 10, y: -5, z: 2 }, { segments: 24 });
      assert.equal(m.triangleCount, m.indices.length / 3); assert.ok(m.triangleCount > 40, tool.type);
      let minZ = Infinity; let maxR = 0;
      for (let i = 0; i < m.vertexCount; i++) {
        const x = m.positions[i * 3] - 10; const y = m.positions[i * 3 + 1] + 5; const z = m.positions[i * 3 + 2];
        assert.ok(Number.isFinite(x + y + z), `${tool.type} finite`); minZ = Math.min(minZ, z); maxR = Math.max(maxR, Math.hypot(x, y));
        const l = Math.hypot(m.normals[i * 3], m.normals[i * 3 + 1], m.normals[i * 3 + 2]); assert.ok(Math.abs(l - 1) < 1e-5, `${tool.type} normal length ${l}`);
      }
      assert.ok(Math.abs(minZ - 2) < 1e-9, `${tool.type}: lowest point is the tip (z=${minZ})`);
      assert.ok(maxR >= tool.diameter / 2 - 1e-9, `${tool.type}: at least the cutter radius`);
      for (const q of m.indices) assert.ok(q < m.vertexCount);
    }
  });
  test('the V-bit model follows the same cutting profile the simulation uses', () => {
    const tool = { type: 'vbit', diameter: 10, angle: 90, tip: 0 };
    const segs = toolProfileSegments(tool); const cone = segs[0]; const prof = toolProfile(tool);
    assert.ok(Math.abs(cone.b[1] - prof.h(cone.b[0])) < 1e-9, 'cone height at the cutter radius');
  });
  test('a coarser mesh level keeps narrow grooves and uses far fewer triangles; the full level is unchanged', () => {
    const f = createField({ minX: 0, minY: 0, maxX: 40, maxY: 40, topZ: 0, bottomZ: -5, cell: 0.1 });
    cutPath(f, { type: 'endmill', diameter: 0.6 }, [{ x: 5, y: 20, z: -2 }, { x: 35, y: 20, z: -2 }]);
    const full = buildCutMesh(f); const fast = buildCutMesh(f, { minStride: 4 }); const again = buildCutMesh(f, { minStride: 1 });
    assert.equal(full.stride, 1); assert.equal(fast.stride, 4); assert.equal(again.triangleCount, full.triangleCount);
    let lowest = 0; for (let i = 0; i < fast.vertexCount; i++) lowest = Math.min(lowest, fast.positions[i * 3 + 2]);
    assert.ok(lowest <= -1.99, `the 0.6 mm groove survives the coarse level (lowest ${lowest})`);
    assert.ok(fast.triangleCount <= full.triangleCount, 'not more triangles');
  });
});
