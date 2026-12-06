/**
 * The heavy file operations (import and trace return geometry in the packed form of io/pack.js; export accepts a packed state), as plain functions of (payload, onProgress). The web worker and the main-thread fallback
 * both call runTask, so behaviour is identical whichever one runs.
 */
import { importDrawing } from './import/index.js';
import { traceBitmap, otsuThreshold } from './trace.js';
import { exportDrawing } from './export/index.js';
import { packShapes, unpackState, bufferList } from './pack.js';
import { stlLoad, stlBuild, stlTransfer } from './stl-task.js';

export const OPS = Object.freeze(['import', 'trace', 'otsu', 'export', 'stl-load', 'stl-build']);

export function runTask(op, payload, onProgress = () => {}) {
  switch (op) {
    case 'import': { const r = importDrawing(payload.bytes || payload.text, payload.filename, payload.options || {}, onProgress); return { ...r, shapes: packShapes(r.shapes) }; }
    case 'trace': { const r = traceBitmap(payload.bitmap, payload.options || {}, onProgress); return { ...r, shapes: packShapes(r.shapes) }; }
    case 'otsu': return { threshold: otsuThreshold(payload.bitmap) };
    case 'export': return exportDrawing(unpackState(payload.state), payload.format, payload.options || {});
    case 'stl-load': return stlLoad(payload, onProgress);
    case 'stl-build': return stlBuild(payload, onProgress);
    default: { const e = new Error(`Unknown task "${op}".`); e.name = 'ImportError'; throw e; }
  }
}

/** Errors whose message is written for the user. Anything else is reported generically (details go to the console). */
export const isUserError = (e) => Boolean(e) && (e.name === 'ImportError' || e.name === 'ExportError');
export const GENERIC_ERROR = 'Something went wrong while processing the file. It may be damaged or too large to handle.';

/** Buffers to transfer (not copy) when posting a result. */
export const transferOf = (result) => (result && (result.kind === 'relief' || result.kind === 'shapes') ? stlTransfer(result) : result && Array.isArray(result.shapes) ? bufferList(result.shapes) : []);
