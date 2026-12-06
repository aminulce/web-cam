/** Module web worker: runs import / trace / export off the UI thread. Protocol: see io/worker-client.js. */
import { runTask, isUserError, GENERIC_ERROR, transferOf } from '../tasks.js';

self.addEventListener('message', (ev) => {
  const { id, op, payload } = ev.data || {};
  if (typeof id !== 'number') return;
  let last = -1;
  const progress = (v) => { const p = Math.max(0, Math.min(1, v)); if (p - last >= 0.01 || p === 1) { last = p; self.postMessage({ id, type: 'progress', value: p }); } };
  try {
    const result = runTask(op, payload, progress);
    self.postMessage({ id, type: 'done', result }, transferOf(result));
  } catch (err) {
    if (!isUserError(err)) console.error('[io-worker]', err);
    self.postMessage({ id, type: 'error', name: isUserError(err) ? err.name : 'Error', message: isUserError(err) ? err.message : GENERIC_ERROR, code: isUserError(err) && err.code ? err.code : null });
  }
});
self.postMessage({ type: 'ready' });
