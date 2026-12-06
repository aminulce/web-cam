/**
 * Compact transfer format for geometry. Posting hundreds of thousands of {x,y} objects between the page and a worker
 * costs more main-thread time than parsing the file; typed arrays are transferred without copying.
 *
 * packed = { counts: Uint32Array (nodes per subpath), closed: Uint8Array, flags: Uint8Array (per node: 1 = has `a`, 2 = has `b`),
 *            coords: Float64Array (6 per node: x, y, ax, ay, bx, by) }
 */
export function packSubpaths(subpaths) {
  let total = 0; for (const sp of subpaths) total += sp.nodes.length;
  const counts = new Uint32Array(subpaths.length); const closed = new Uint8Array(subpaths.length);
  const flags = new Uint8Array(total); const coords = new Float64Array(total * 6);
  let k = 0;
  subpaths.forEach((sp, i) => {
    counts[i] = sp.nodes.length; closed[i] = sp.closed ? 1 : 0;
    for (const n of sp.nodes) {
      const o = k * 6; coords[o] = n.x; coords[o + 1] = n.y;
      let f = 0;
      if (n.a) { f |= 1; coords[o + 2] = n.a.x; coords[o + 3] = n.a.y; }
      if (n.b) { f |= 2; coords[o + 4] = n.b.x; coords[o + 5] = n.b.y; }
      flags[k++] = f;
    }
  });
  return { counts, closed, flags, coords };
}

export function unpackSubpaths(p) {
  const out = new Array(p.counts.length); let k = 0;
  for (let i = 0; i < p.counts.length; i++) {
    const nodes = new Array(p.counts[i]);
    for (let j = 0; j < nodes.length; j++, k++) {
      const o = k * 6; const f = p.flags[k];
      const n = { x: p.coords[o], y: p.coords[o + 1] };
      if (f & 1) n.a = { x: p.coords[o + 2], y: p.coords[o + 3] };
      if (f & 2) n.b = { x: p.coords[o + 4], y: p.coords[o + 5] };
      nodes[j] = n;
    }
    out[i] = { closed: p.closed[i] === 1, nodes };
  }
  return out;
}

/** shapes with `subpaths` -> shapes with `packed` (everything else is kept). */
export const packShapes = (shapes) => shapes.map(({ subpaths, ...rest }) => ({ ...rest, packed: packSubpaths(subpaths) }));
export const unpackShapes = (shapes) => shapes.map(({ packed, ...rest }) => ({ ...rest, subpaths: unpackSubpaths(packed) }));
export const isPacked = (shapes) => shapes.length > 0 && Boolean(shapes[0].packed);
export const bufferList = (shapes) => shapes.flatMap((s) => (s.packed ? [s.packed.counts.buffer, s.packed.closed.buffer, s.packed.flags.buffer, s.packed.coords.buffer] : []));

/** A project state for the worker: derived rings/strokes are dropped (they duplicate the geometry) and subpaths are packed. */
export function packState(state) {
  const shapes = state.shapes.map(({ rings, strokes, subpaths, ...rest }) => ({ ...rest, packed: packSubpaths(subpaths) }));
  return { state: { ...state, shapes, shapesPacked: true }, transfer: bufferList(shapes) };
}
export function unpackState(state) {
  if (!state || !state.shapesPacked) return state;
  const { shapesPacked, ...rest } = state;
  return { ...rest, shapes: unpackShapes(state.shapes) };
}
