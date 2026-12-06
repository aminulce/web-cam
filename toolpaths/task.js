/**
 * Toolpath computation as a worker task: payload {state:{job,tools,shapes}, op} -> result with packed moves.
 * The same function runs in the web worker and (when workers are unavailable) on the main thread.
 */
import { computeOperation } from './index.js';
import { packMoves } from './pack-moves.js';

export function runToolpathTask(opName, payload, onProgress = () => {}) {
  if (opName !== 'toolpath') { const e = new Error(`Unknown task "${opName}".`); e.name = 'ImportError'; throw e; }
  const r = computeOperation(payload.state, payload.op, { progress: onProgress });
  return { ...r, moves: packMoves(r.moves) };
}
export const transferOfToolpath = (result) => (result && result.moves && result.moves.types ? [result.moves.types.buffer, result.moves.xyz.buffer] : []);
