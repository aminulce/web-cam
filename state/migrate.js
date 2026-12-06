/**
 * Project schema migrations. Each step upgrades exactly one version and never trusts the input:
 * the result is still run through sanitizeState() by the caller.
 */
export const LATEST = 4;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * @param {object} state raw state from a file
 * @param {number} fromVersion schemaVersion declared by the file
 */
export function migrateState(state, fromVersion) {
  let s = state;
  let v = fromVersion;
  if (v === 1 && isObject(s)) {
    // v1 -> v2: tools and operations were added.
    s = { ...s, schemaVersion: 2, tools: [], operations: [] };
    v = 2;
  }
  if (v === 2 && isObject(s) && Array.isArray(s.shapes)) {
    // v2 -> v3: shapes become editable subpaths (line nodes); rings are re-derived by sanitizeState.
    s = {
      ...s,
      schemaVersion: 3,
      shapes: s.shapes.map((sh) => (isObject(sh) && Array.isArray(sh.rings)
        ? {
          id: sh.id,
          name: sh.name,
          kind: 'path',
          fill: 'evenodd',
          group: null,
          subpaths: sh.rings.map((r) => ({ closed: true, nodes: Array.isArray(r) ? r.map((p) => (isObject(p) ? { x: p.x, y: p.y } : p)) : r })),
        }
        : sh)),
    };
    v = 3;
  }
  if (v === 3 && isObject(s)) {
    // v3 -> v4: 3D model height maps were added.
    s = { ...s, schemaVersion: 4, reliefs: [] };
    v = 4;
  }
  return s;
}
