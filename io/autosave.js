/**
 * Debounced autosave of the store into a Storage object (localStorage in the browser).
 * Storage failures (quota, private mode, disabled storage) never break the app: they
 * are reported through onStatus and the in-memory state stays authoritative.
 */
import { serializeProject, parseProject, ProjectFileError } from './project-file.js';

export const AUTOSAVE_KEY = 'web-cam:autosave:v1';
export const CORRUPT_SUFFIX = ':corrupt';

/** In-memory Storage stand-in (also used when localStorage is unavailable). */
export function createMemoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    clear: () => m.clear(),
  };
}

/** Return window.localStorage if it really works, otherwise an in-memory fallback. */
export function getStorage(root = globalThis) {
  try {
    const s = root.localStorage;
    if (!s) throw new Error('no localStorage');
    const probe = '__web_cam_probe__';
    s.setItem(probe, '1');
    s.removeItem(probe);
    return { storage: s, persistent: true };
  } catch {
    return { storage: createMemoryStorage(), persistent: false };
  }
}

/**
 * Read the autosaved project.
 * @returns {null | {state:object, savedAt:number|null} | {state:null, error:string}}
 *   null = nothing stored. A corrupt record is moved to `${key}:corrupt` and reported.
 */
export function loadAutosave(storage, key = AUTOSAVE_KEY) {
  let raw;
  try {
    raw = storage.getItem(key);
  } catch (err) {
    return { state: null, error: `Storage is not readable: ${err.message}` };
  }
  if (raw === null || raw === undefined) return null;
  try {
    return parseProject(raw);
  } catch (err) {
    if (!(err instanceof ProjectFileError)) throw err;
    try {
      storage.setItem(key + CORRUPT_SUFFIX, raw);
      storage.removeItem(key);
    } catch {
      /* best effort */
    }
    return { state: null, error: err.message };
  }
}

/**
 * @param {object} o
 * @param {object} o.store
 * @param {Storage} o.storage
 * @param {number} [o.delayMs=500]
 * @param {function} [o.setTimer] / [o.clearTimer] injectable for tests
 * @param {function} [o.now]
 * @param {function} [o.onStatus] called with {ok, savedAt?, error?}
 */
export function createAutosave({ store, storage, key = AUTOSAVE_KEY, delayMs = 500, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now, onStatus = () => {} }) {
  let timer = null;
  let pendingState = null;
  let status = { ok: true, savedAt: null, error: null };
  let disposed = false;

  const report = (s) => {
    status = { ok: s.ok, savedAt: s.savedAt ?? status.savedAt, error: s.error ?? null };
    try { onStatus({ ...status }); } catch { /* listener errors must not break saving */ }
  };

  const write = () => {
    timer = null;
    if (pendingState === null) return status;
    const state = pendingState;
    pendingState = null;
    const savedAt = now();
    let text;
    try {
      text = serializeProject(state, { savedAt });
    } catch (err) {
      report({ ok: false, error: `Could not serialise project: ${err.message}` });
      return status;
    }
    try {
      storage.setItem(key, text);
    } catch (firstErr) {
      try {
        storage.removeItem(key + CORRUPT_SUFFIX); // free space held by an old backup, then retry once
        storage.setItem(key, text);
      } catch {
        // 3D models are large; keep the drawing safe even when they do not fit into browser storage.
        if (state.reliefs && state.reliefs.length) {
          try {
            storage.setItem(key, serializeProject({ ...state, reliefs: [] }, { savedAt }));
            report({ ok: false, savedAt, error: 'Drawing autosaved, but 3D models are too large for browser storage and were not. Use Save to keep them.' });
            return status;
          } catch { /* fall through to the general failure */ }
        }
        report({ ok: false, error: `Autosave failed: ${firstErr.message || firstErr.name}` });
        return status;
      }
    }
    report({ ok: true, savedAt });
    return status;
  };

  const unsubscribe = store.subscribe((state) => {
    if (disposed) return;
    pendingState = state;
    if (timer !== null) clearTimer(timer);
    timer = setTimer(write, delayMs);
  });

  return {
    /** Write immediately if a change is pending (use on pagehide / visibilitychange). */
    flush() {
      if (timer !== null) {
        clearTimer(timer);
        timer = null;
      }
      return write();
    },
    status: () => ({ ...status }),
    hasPending: () => pendingState !== null,
    dispose() {
      disposed = true;
      unsubscribe();
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
    /** Remove the autosave record (after an explicit "New project"). */
    clear() {
      pendingState = null;
      if (timer !== null) { clearTimer(timer); timer = null; }
      try { storage.removeItem(key); } catch { /* ignore */ }
    },
  };
}
