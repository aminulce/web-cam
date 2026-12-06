/**
 * Runs file tasks in a module web worker so the UI never freezes, with these guarantees:
 *  - one task at a time, queued in order;
 *  - cancel (AbortSignal) terminates the worker and starts a fresh one for the next task; a `soft` task is instead
 *    abandoned (its answer is dropped) so the worker keeps what it holds in memory, and a newer queued task of the same op replaces older ones;
 *  - if workers are unavailable (no Worker, blocked, module workers unsupported) the same code runs on the main
 *    thread instead; `client.mode` says which ('worker' | 'main');
 *  - a crashed worker rejects the running task with a readable message and is replaced.
 */
import { runTask, isUserError, GENERIC_ERROR } from './tasks.js';

export class TaskError extends Error {
  constructor(name, message, code = null) { super(message); this.name = name; this.code = code; }
}
export const abortError = () => new TaskError('AbortError', 'Cancelled.');

/**
 * @param {object} [o]
 * @param {URL} [o.workerUrl] module worker script (default: the file I/O worker)
 * @param {function} [o.runner] (op, payload, onProgress) => result; used on the main thread when no worker runs (default: file tasks)
 * @param {boolean} [o.userErrors] report every error message to the user (toolpath tasks write their own)
 */
export function createWorkerClient({ workerUrl = new URL('./worker/io-worker.js', import.meta.url), forceMain = false, runner = runTask, userErrors = false } = {}) {
  let worker = null;
  let nextId = 1;
  let mode = forceMain || typeof Worker === 'undefined' ? 'main' : 'worker';
  let disposed = false;
  let current = null; // {id, resolve, reject, onProgress, cleanup}
  const queue = [];

  function spawn() {
    let w;
    try { w = new Worker(workerUrl, { type: 'module' }); } catch (err) { mode = 'main'; return null; }
    let heard = false;
    w.addEventListener('message', (ev) => {
      heard = true;
      const m = ev.data || {};
      if (m.type === 'ready' || !current || m.id !== current.id) return;
      if (m.type === 'progress') { try { current.onProgress(m.value); } catch { /* UI callback errors must not break the task */ } return; }
      const job = current; current = null; job.cleanup();
      if (job.dead) { pump(); return; }
      if (m.type === 'done') job.resolve(m.result); else job.reject(new TaskError(m.name || 'Error', m.message || GENERIC_ERROR, m.code || null));
      pump();
    });
    w.addEventListener('error', (ev) => {
      ev.preventDefault && ev.preventDefault();
      if (w !== worker) return;
      worker = null; try { w.terminate(); } catch { /* already gone */ }
      if (!heard) { mode = 'main'; pump(true); return; } // it never started: use the main thread from now on
      if (current) { const job = current; current = null; job.cleanup(); job.reject(new TaskError('Error', 'The background worker stopped unexpectedly (the file may be too large for this browser). Try a smaller file.')); }
      pump();
    });
    w.addEventListener('messageerror', () => { /* data could not be cloned; the task's own error path reports it */ });
    return w;
  }

  function killWorker() { if (worker) { try { worker.terminate(); } catch { /* ignore */ } worker = null; } }

  async function runOnMain(job) {
    try {
      await new Promise((r) => setTimeout(r, 0)); // let the UI paint "working…" first
      const result = runner(job.op, job.payload, (v) => { try { job.onProgress(v); } catch { /* ignore */ } });
      if (job.signal && job.signal.aborted) throw abortError();
      current = null; job.cleanup(); job.resolve(result);
    } catch (err) {
      current = null; job.cleanup();
      if (err && err.name === 'AbortError') job.reject(err);
      else {
        if (!isUserError(err) && !userErrors) console.error('[io]', err);
        job.reject(new TaskError(isUserError(err) ? err.name : 'Error', isUserError(err) || userErrors ? err.message : GENERIC_ERROR, err && err.code ? err.code : null));
      }
    }
    pump();
  }

  function pump(retryCurrent = false) {
    if (disposed) return;
    if (current && !retryCurrent) return;
    const job = retryCurrent && current ? current : queue.shift();
    if (!job) return;
    current = job;
    if (job.signal && job.signal.aborted) { current = null; job.cleanup(); job.reject(abortError()); pump(); return; }
    if (mode === 'main') { runOnMain(job); return; }
    if (!worker) worker = spawn();
    if (!worker) { runOnMain(job); return; }
    try { worker.postMessage({ id: job.id, op: job.op, payload: job.payload }, job.transfer || []); } catch (err) {
      current = null; job.cleanup(); job.reject(new TaskError('Error', 'The data could not be sent to the background worker.')); pump();
    }
  }

  /** @returns {Promise<any>} resolves with the task result; rejects with TaskError (name 'ImportError' | 'ExportError' | 'AbortError' | 'Error') */
  function run(op, payload, { onProgress = () => {}, signal = null, transfer = [], soft = false } = {}) {
    if (disposed) return Promise.reject(new TaskError('Error', 'The file service has been shut down.'));
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const job = { id, op, payload, onProgress, signal, transfer, soft, dead: false, resolve, reject, cleanup: () => { if (signal) signal.removeEventListener('abort', onAbort); } };
      function onAbort() {
        const qi = queue.indexOf(job);
        if (qi >= 0) { queue.splice(qi, 1); job.cleanup(); reject(abortError()); return; }
        if (current === job && job.soft && mode === 'worker' && worker) {
          // soft cancel: the worker keeps its in-memory data (an STL model); its late answer is dropped
          job.dead = true; job.cleanup(); reject(abortError()); return;
        }
        if (current === job) {
          current = null; job.cleanup(); reject(abortError());
          if (mode === 'worker') { killWorker(); pump(); } // a main-thread task cannot be interrupted; its result is discarded
        }
      }
      if (signal) { if (signal.aborted) { reject(abortError()); return; } signal.addEventListener('abort', onAbort); }
      if (soft) for (let i = queue.length - 1; i >= 0; i--) if (queue[i].soft && queue[i].op === op) { const old = queue.splice(i, 1)[0]; old.cleanup(); old.reject(abortError()); }
      queue.push(job);
      pump();
    });
  }

  return {
    run,
    get mode() { return mode; },
    dispose() { disposed = true; killWorker(); for (const j of queue.splice(0)) { j.cleanup(); j.reject(abortError()); } if (current) { const j = current; current = null; j.cleanup(); j.reject(abortError()); } },
  };
}
