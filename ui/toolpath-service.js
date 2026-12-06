/**
 * Toolpath computation for the UI, off the main thread.
 *
 *  - getToolpath(state, op) stays synchronous: it returns the finished result, or a placeholder {pending:true, progress}
 *    while a worker is computing, and subscribers are told when something finishes.
 *  - Results are memoised per operation object and stay valid while the operation, its tool, the job and its shapes are
 *    the same objects (state is immutable and structurally shared).
 *  - Changing an operation cancels its running computation (the worker is stopped and replaced); cancelOperation() does
 *    the same on request and leaves the operation marked cancelled until it changes.
 *  - A small pool of workers computes several operations at once. Without workers (or with ?noworker) the same code runs
 *    on the main thread, one at a time.
 */
import { createWorkerClient } from '../io/worker-client.js';
import { runToolpathTask } from '../toolpaths/task.js';
import { unpackMoves } from '../toolpaths/pack-moves.js';
import { MODEL_OPS, linkedOp, opTool } from '../toolpaths/params.js';
import { toolpathStats } from '../toolpaths/emit.js';

const WORKER_URL = new URL('../toolpaths/worker/toolpath-worker.js', import.meta.url);
const cache = new WeakMap();
const lastById = new Map(); // operation id -> {op, entry}: an edit of only the feeds keeps the calculated moves
const FEEDS = ['feedXY', 'feedZ', 'rpm'];
const sansFeeds = (op) => JSON.stringify({ ...op, params: Object.fromEntries(Object.entries(op.params || {}).filter(([k]) => !FEEDS.includes(k))) });
const listeners = new Set();
let pool = null;
let forceMain = false;
let size = 2;
let manual = false; // true: no operation is calculated until asked (the app's Calculate buttons, G-code)
let notifyTimer = null;

const idle = (o) => ({ ok: false, pending: true, progress: 0, moves: [], warnings: [], errors: [], passes: 0, stats: null, ...o });

function getPool() {
  if (pool) return pool;
  const n = forceMain || typeof Worker === 'undefined' ? 1 : size;
  pool = Array.from({ length: n }, () => ({ client: createWorkerClient({ workerUrl: WORKER_URL, forceMain, runner: runToolpathTask, userErrors: true }), load: 0 }));
  return pool;
}

function notify() {
  if (notifyTimer) return;
  notifyTimer = setTimeout(() => { notifyTimer = null; for (const fn of listeners) { try { fn(); } catch (err) { console.error(err); } } }, 30);
}

function start(state, op, entry) {
  const tool = state.tools.find((t) => t.id === op.toolId);
  const shapes = entry.shapes.filter(Boolean);
  const payload = { state: { job: state.job, tools: [tool, entry.restTool].filter(Boolean), shapes, reliefs: entry.relief ? [entry.relief] : [], operations: entry.restOp ? [entry.restOp] : [] }, op };
  const slot = getPool().reduce((a, b) => (b.load < a.load ? b : a));
  slot.load++;
  const ctl = new AbortController();
  entry.controller = ctl;
  entry.status = 'pending';
  entry.result = idle({ progress: 0 });
  slot.client.run('toolpath', payload, { signal: ctl.signal, onProgress: (v) => { entry.result = idle({ progress: v }); notify(); } })
    .then((r) => { entry.result = { ...r, moves: unpackMoves(r.moves) }; entry.status = 'ready'; })
    .catch((err) => {
      if (err && err.name === 'AbortError') { if (entry.status === 'pending') { entry.status = 'cancelled'; entry.result = idle({ pending: false, cancelled: true, warnings: [{ code: 'cancelled', message: 'Toolpath calculation was cancelled.' }] }); } }
      else { entry.status = 'ready'; const e = { code: 'error', message: err && err.message ? err.message : String(err) }; entry.result = { ok: false, moves: [], warnings: [e], errors: [e], passes: 0, stats: null }; }
    })
    .finally(() => { slot.load--; entry.controller = null; notify(); });
}

/**
 * The toolpath of `op` (a pending result while it is calculated). 3D model operations (and, with `manual`, every operation)
 * are not calculated until asked: they return {waiting: true} until getToolpath(state, op, {run: true}) (the Calculate button, G-code).
 */
export function getToolpath(state, op, { run = false } = {}) {
  const tool = state.tools.find((t) => t.id === op.toolId);
  const relief = op.reliefId ? (state.reliefs || []).find((r) => r.id === op.reliefId) || null : null;
  const restOp = linkedOp(state.operations, op); // roughing before this finish, the V-carve a clearing belongs to, a V-carve's clearing
  const ids = restOp ? [...new Set([...op.shapeIds, ...restOp.shapeIds])] : op.shapeIds;
  const shapes = ids.map((id) => state.shapes.find((s) => s.id === id));
  const restTool = restOp ? state.tools.find((t) => t.id === restOp.toolId) || null : null;
  let e = cache.get(op);
  const same = e && e.tool === tool && e.job === state.job && e.relief === relief && e.restOp === restOp && e.restTool === restTool && e.shapes.length === shapes.length && e.shapes.every((s, i) => s === shapes[i]);
  if (same) {
    if (run && e.status === 'waiting') start(state, op, e);
    return e.result;
  }
  if (e && e.controller) e.controller.abort();
  const prev = !e && lastById.get(op.id);
  if (prev && prev.op !== op && prev.entry.status === 'ready' && prev.entry.result && prev.entry.result.ok) {
    const p = prev.entry;
    if (p.tool === tool && p.job === state.job && p.relief === relief && p.restOp === restOp && p.restTool === restTool && p.shapes.length === shapes.length && p.shapes.every((x, i) => x === shapes[i]) && sansFeeds(prev.op) === sansFeeds(op)) {
      e = { ...p, controller: null, result: { ...p.result, stats: toolpathStats(p.result.moves, opTool(op, tool)) } };
      cache.set(op, e); lastById.set(op.id, { op, entry: e });
      return e.result;
    }
  }
  e = { tool, job: state.job, shapes, relief, restOp, restTool, status: 'pending', result: null, controller: null };
  cache.set(op, e); lastById.set(op.id, { op, entry: e });
  if (!run && (manual || MODEL_OPS.includes(op.type))) { e.status = 'waiting'; e.result = idle({ pending: false, waiting: true }); return e.result; }
  start(state, op, e);
  return e.result;
}

/** Forget the result for this operation (cancelling any run) so the next getToolpath calculates it again. */
/** Calculate this operation's toolpath now (a 3D operation waiting for the Calculate button, or a cancelled one). */
export function calculateOperation(state, op) { const e = cache.get(op); if (e && e.status === 'cancelled') cache.delete(op); return getToolpath(state, op, { run: true }); }
export function recomputeOperation(op) { const e = cache.get(op); if (e && e.controller) e.controller.abort(); cache.delete(op); lastById.delete(op.id); notify(); }

/** Stop calculating this operation's toolpath. It stays cancelled until the operation, tool, job or shapes change. */
export function cancelOperation(op) { const e = cache.get(op); if (e && e.controller) e.controller.abort(); }
export const isPending = (op) => { const e = cache.get(op); return Boolean(e && e.status === 'pending'); };
/** Calls fn (soon, batched) whenever any toolpath finishes, is cancelled, or reports progress. Returns an unsubscribe function. */
export function onToolpathChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
/** Resolves when no calculation is running. */
export function toolpathsIdle(timeoutMs = 30 * 60000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const check = () => { if (!pool || pool.every((s) => s.load === 0)) resolve(); else if (Date.now() - t0 > timeoutMs) reject(new Error('timeout')); else setTimeout(check, 20); };
    check();
  });
}
/** Settings: { manual } any time; { noWorker, poolSize } before the first calculation. */
export function configureToolpathService(o = {}) { if (o.manual !== undefined) manual = Boolean(o.manual); if (pool) return; if (o.noWorker !== undefined) forceMain = Boolean(o.noWorker); if (o.poolSize) size = o.poolSize; }
export function disposeToolpathService() { if (pool) for (const s of pool) s.client.dispose(); pool = null; }
