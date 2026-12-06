/** Builds a text shape definition (for shapes/add and shapes/setText) from a parsed font. Pure. */
import { layoutText } from './text.js';
import { transformSubpaths } from './flatten.js';

export const MAX_TEXT_CHARS = 2000;

/**
 * @param font parsed font (fonts/ttf.js)
 * @param {{content:string, font:string, size:number, spacing?:number}} settings size = em height in job units
 * @param {number[]} matrix placement of the text origin (baseline start of the first line); default identity
 */
export function buildTextDef(font, settings, matrix = [1, 0, 0, 1, 0, 0]) {
  const { content, size, spacing = 0 } = settings;
  if (typeof content !== 'string' || content.trim() === '') throw new RangeError('text must not be empty');
  if (content.length > MAX_TEXT_CHARS) throw new RangeError(`text is limited to ${MAX_TEXT_CHARS} characters`);
  if (!Number.isFinite(size) || size <= 0) throw new RangeError('text size must be a positive number');
  if (!Number.isFinite(spacing)) throw new RangeError('letter spacing must be a number');
  const lay = layoutText(font, content, size, spacing);
  if (lay.subpaths.length === 0) throw new RangeError('this text has no visible characters in the chosen font');
  const text = { content, font: settings.font, size, spacing, matrix: matrix.slice() };
  return { kind: 'text', text, subpaths: transformSubpaths(matrix, lay.subpaths), name: `Text "${content.split('\n')[0].slice(0, 24)}"`, layout: { width: lay.width, height: lay.height } };
}
