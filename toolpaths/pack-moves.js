/** Compact transfer format for toolpath moves: one byte per move for the type and three doubles for the position. */
const CODE = { rapid: 0, cut: 1, plunge: 2 };
const NAME = ['rapid', 'cut', 'plunge'];

export function packMoves(moves) {
  const types = new Uint8Array(moves.length); const xyz = new Float64Array(moves.length * 3);
  moves.forEach((m, i) => { types[i] = CODE[m.type]; xyz[3 * i] = m.x; xyz[3 * i + 1] = m.y; xyz[3 * i + 2] = m.z; });
  return { types, xyz };
}
export function unpackMoves(p) {
  const out = new Array(p.types.length);
  for (let i = 0; i < out.length; i++) out[i] = { type: NAME[p.types[i]], x: p.xyz[3 * i], y: p.xyz[3 * i + 1], z: p.xyz[3 * i + 2] };
  return out;
}
