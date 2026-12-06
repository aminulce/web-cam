/** Module web worker: computes one toolpath at a time off the UI thread. Protocol: see io/worker-client.js. */
import { runToolpathTask, transferOfToolpath } from '../task.js';

self.addEventListener('message', (ev) => {
  const { id, op, payload } = ev.data || {};
  if (typeof id !== 'number') return;
  let last = -1;
  const progress = (v) => { const p = Math.max(0, Math.min(1, v)); if (p - last >= 0.02 || p === 1) { last = p; self.postMessage({ id, type: 'progress', value: p }); } };
  try {
    const result = runToolpathTask(op, payload, progress);
    self.postMessage({ id, type: 'done', result }, transferOfToolpath(result));
  } catch (err) {
    console.error('[toolpath-worker]', err);
    self.postMessage({ id, type: 'error', name: 'Error', message: `Toolpath failed: ${err && err.message ? err.message : err}`, code: null });
  }
});
self.postMessage({ type: 'ready' });
