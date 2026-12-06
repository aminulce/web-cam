/**
 * Entry point for drawing import. Detects SVG vs DXF from the file name and content, parses, then normalises
 * (units, scale, grouping, joining, placement). Every failure is an ImportError with a readable message.
 */
import { ImportError, finishImport, MAX_IMPORT_BYTES } from './common.js';
import { parseSvg } from './svg.js';
import { parseDxf } from './dxf.js';
import { parsePdf } from './pdf.js';

export const isBinaryInput = (x) => x instanceof Uint8Array || x instanceof ArrayBuffer || (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(x));
const isPdfBytes = (u) => { const n = Math.min(u.length, 1024); for (let i = 0; i + 4 < n; i++) if (u[i] === 37 && u[i + 1] === 80 && u[i + 2] === 68 && u[i + 3] === 70 && u[i + 4] === 45) return true; return false; };

export function detectFormat(text, filename = '') {
  const ext = (/\.([a-z0-9]+)$/i.exec(filename) || [])[1]?.toLowerCase();
  if (ext === 'svg') return 'svg';
  if (ext === 'dxf') return 'dxf';
  if (ext === 'pdf') return 'pdf';
  if (typeof text === 'string' && text.startsWith('%PDF-')) return 'pdf';
  const head = text.slice(0, 4096);
  if (/<svg[\s>/]/i.test(head) || /<\?xml/i.test(head)) return 'svg';
  if (/^\s*0\s*\r?\n\s*SECTION/i.test(head) || head.startsWith('AutoCAD Binary DXF')) return 'dxf';
  return null;
}

export function importDrawing(input, filename = '', options = {}, onProgress = () => {}) {
  try {
    let text = input; let bytes = null;
    if (isBinaryInput(input)) {
      bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
      if (bytes.length > MAX_IMPORT_BYTES) throw new ImportError(`The file is too large (limit ${Math.round(MAX_IMPORT_BYTES / 1048576)} MB).`);
      if (bytes.length === 0) throw new ImportError('The file is empty.');
      if (isPdfBytes(bytes) || /\.pdf$/i.test(filename)) {
        const raw = parsePdf(bytes, options, (f) => onProgress(f * 0.6));
        const res = finishImport(raw, options, (f) => onProgress(Math.min(1, f))); res.format = 'pdf'; return res;
      }
      text = new TextDecoder('utf-8').decode(bytes);
    }
    if (typeof text !== 'string') throw new ImportError('The file could not be read as text.');
    if (text.length > MAX_IMPORT_BYTES) throw new ImportError(`The file is too large (limit ${Math.round(MAX_IMPORT_BYTES / 1048576)} MB).`);
    if (text.trim() === '') throw new ImportError('The file is empty.');
    const fmt = detectFormat(text, filename);
    if (fmt === 'pdf') throw new ImportError('PDF files must be read as binary data.');
    if (!fmt) throw new ImportError('Unrecognised file type. Import supports .svg, .dxf and .pdf files.');
    const raw = fmt === 'svg' ? parseSvg(text, options, (f) => onProgress(f * 0.6)) : parseDxf(text, options, (f) => onProgress(f * 0.6));
    const res = finishImport(raw, options, (f) => onProgress(Math.min(1, f)));
    res.format = fmt;
    return res;
  } catch (err) {
    if (err instanceof ImportError || err?.name === 'ImportError') throw err;
    throw new ImportError(`The file could not be imported (${err && err.message ? err.message : 'unexpected error'}). It may be damaged or use features this importer does not support.`);
  }
}
