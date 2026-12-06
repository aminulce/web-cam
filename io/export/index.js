import { ExportError, selectShapes } from './common.js';
import { exportSvg } from './svg.js';
import { exportDxf } from './dxf.js';
import { serializeProject } from '../project-file.js';

export { ExportError };
export const EXPORT_FORMATS = Object.freeze(['svg', 'dxf', 'json']);

/** @returns {{text, mime, ext, stats}} for the given format. Never throws anything but ExportError. */
export function exportDrawing(state, format, options = {}) {
  try {
    if (!state || !state.job || !Array.isArray(state.shapes)) throw new ExportError('There is no project to export.');
    if (format === 'svg') return exportSvg(state, options);
    if (format === 'dxf') return exportDxf(state, options);
    if (format === 'json') {
      if (options.ids && options.ids.length) {
        const keep = new Set(selectShapes(state, options.ids).map((s) => s.id));
        state = { ...state, shapes: state.shapes.filter((s) => keep.has(s.id)), operations: [] }; // operations may refer to shapes that are left out
      }
      const text = serializeProject(state, { savedAt: Date.now(), pretty: true });
      return { text, mime: 'application/json', ext: '.camproj.json', stats: { shapes: state.shapes.length, bytes: text.length } };
    }
    throw new ExportError(`Unknown export format "${format}".`);
  } catch (err) {
    if (err && err.name === 'ExportError') throw err;
    throw new ExportError(`The file could not be written (${err && err.message ? err.message : 'unexpected error'}).`);
  }
}
