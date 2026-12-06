/**
 * Project file format (JSON):
 *   { "format": "web-cam-project", "schemaVersion": <n>, "savedAt": <ms epoch, optional>, "state": { ... } }
 * Loading validates everything and rebuilds a clean state; nothing from the file is trusted.
 */
import { SCHEMA_VERSION, sanitizeState } from '../state/schema.js';
import { ValidationError } from '../state/job.js';
import { migrateState } from '../state/migrate.js';

export const FILE_FORMAT = 'web-cam-project';

export class ProjectFileError extends Error {
  constructor(message, errors = []) {
    super(message);
    this.name = 'ProjectFileError';
    this.errors = errors;
  }
}

/** @returns {string} JSON text */
export function serializeProject(state, { savedAt, pretty = false } = {}) {
  const doc = { format: FILE_FORMAT, schemaVersion: SCHEMA_VERSION };
  if (savedAt !== undefined) doc.savedAt = savedAt;
  // rings and strokes are derived from the subpaths; they are rebuilt on load
  doc.state = { ...state, shapes: state.shapes.map(({ rings, strokes, ...rest }) => rest) };
  return JSON.stringify(doc, null, pretty ? 2 : 0);
}

/**
 * Parse and validate project JSON text.
 * @returns {{state: object, savedAt: number|null}} state is clean and deeply frozen
 * @throws {ProjectFileError}
 */
export function parseProject(text) {
  if (typeof text !== 'string' || text.trim() === '') throw new ProjectFileError('The file is empty.');
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    throw new ProjectFileError(`The file is not valid JSON (${err.message}).`);
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) throw new ProjectFileError('The file is not a project document.');
  if (doc.format !== FILE_FORMAT) throw new ProjectFileError(`Not a ${FILE_FORMAT} file.`);
  if (!Number.isInteger(doc.schemaVersion) || doc.schemaVersion < 1) throw new ProjectFileError('The file has an invalid schemaVersion.');
  if (doc.schemaVersion > SCHEMA_VERSION) {
    throw new ProjectFileError(`The file was saved by a newer version (schema ${doc.schemaVersion}; this app supports up to ${SCHEMA_VERSION}).`);
  }
  if (doc.state === null || typeof doc.state !== 'object' || Array.isArray(doc.state)) throw new ProjectFileError('The file has no project state.');
  if (doc.state.schemaVersion !== doc.schemaVersion) {
    throw new ProjectFileError(`The file is inconsistent: document schema ${doc.schemaVersion} but state schema ${doc.state.schemaVersion}.`);
  }
  try {
    const state = sanitizeState(migrateState(doc.state, doc.schemaVersion));
    const savedAt = Number.isFinite(doc.savedAt) ? doc.savedAt : null;
    return { state, savedAt };
  } catch (err) {
    if (err instanceof ValidationError) {
      throw new ProjectFileError(`The project data is invalid: ${err.message}`, err.errors);
    }
    throw err;
  }
}
