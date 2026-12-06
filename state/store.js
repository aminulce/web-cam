/**
 * Single state store with undo/redo.
 *
 * - State is immutable (deep-frozen). History keeps references, not copies, so
 *   hundreds of steps are cheap thanks to structural sharing.
 * - dispatch(action, {coalesceKey}) merges consecutive dispatches with the same key
 *   into one undo step (e.g. typing in a field).
 * - Reducers that change nothing return the same state, which records no history.
 */
import { reduce } from './reducers.js';
import { defaultState, sanitizeState } from './schema.js';

export const DEFAULT_HISTORY_LIMIT = 500;

export function createStore({ initialState, historyLimit = DEFAULT_HISTORY_LIMIT, onListenerError } = {}) {
  if (!Number.isInteger(historyLimit) || historyLimit < 1) throw new RangeError('historyLimit must be an integer >= 1');

  let present = initialState ? sanitizeState(initialState) : defaultState();
  let savedState = present;
  let past = [];
  let future = [];
  let lastKey = null;
  const listeners = new Set();

  const notify = (type) => {
    for (const fn of [...listeners]) {
      try {
        fn(present, { type });
      } catch (err) {
        (onListenerError || ((e) => console.error('store listener failed', e)))(err);
      }
    }
  };

  const api = {
    getState: () => present,

    /** Apply an action. Throws ValidationError (state unchanged) on invalid input. */
    dispatch(action, { coalesceKey = null } = {}) {
      const next = reduce(present, action);
      if (next === present) return present;
      if (coalesceKey && coalesceKey === lastKey && past.length > 0) {
        // merge into the previous undo step
      } else {
        past.push(present);
        if (past.length > historyLimit) past.splice(0, past.length - historyLimit);
      }
      present = next;
      future = [];
      lastKey = coalesceKey;
      notify('dispatch');
      return present;
    },

    /** Like dispatch but returns {ok:true,state} | {ok:false,errors} instead of throwing validation errors. */
    tryDispatch(action, opts) {
      try {
        return { ok: true, state: api.dispatch(action, opts) };
      } catch (err) {
        if (err && err.name === 'ValidationError') return { ok: false, errors: err.errors };
        throw err;
      }
    },

    undo() {
      if (!past.length) return false;
      future.push(present);
      present = past.pop();
      lastKey = null;
      notify('undo');
      return true;
    },

    redo() {
      if (!future.length) return false;
      past.push(present);
      present = future.pop();
      lastKey = null;
      notify('redo');
      return true;
    },

    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
    undoDepth: () => past.length,
    redoDepth: () => future.length,
    historyLimit,

    /** Replace the whole state (e.g. opening a file). Validates, clears history, marks clean. */
    load(state) {
      const clean = sanitizeState(state);
      present = clean;
      savedState = clean;
      past = [];
      future = [];
      lastKey = null;
      notify('load');
      return present;
    },

    /** Mark the current state as saved (clean). */
    markSaved() {
      savedState = present;
    },
    isDirty: () => present !== savedState,

    /** Number of active subscribers (used by leak tests). */
    get subscriberCount() { return listeners.size; },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  return api;
}
