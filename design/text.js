/** Text layout: string -> editable subpaths, using a parsed font (fonts/ttf.js). */
import { contourToSubpath } from '../fonts/ttf.js';

export const LINE_HEIGHT = 1.2;

/**
 * Lay out `content` with its baseline of the first line at y = 0 and its left edge at x = 0
 * (y up). `size` is the em size in job units; `spacing` is extra advance per character.
 * @returns {{subpaths: object[], width: number, height: number, lines: number}}
 */
export function layoutText(font, content, size, spacing = 0) {
  const s = size / font.unitsPerEm;
  const subpaths = [];
  const lines = String(content).split(/\r\n|\r|\n/);
  let width = 0;
  lines.forEach((line, li) => {
    let x = 0;
    const baseY = -li * LINE_HEIGHT * size;
    let prev = null;
    for (const ch of line) {
      const g = font.glyphIndex(ch.codePointAt(0));
      if (prev !== null) x += font.kerning(prev, g) * s;
      if (font.subpaths) subpaths.push(...font.subpaths(g, [s, s, x, baseY]));
      else for (const c of font.contours(g)) {
        const sp = contourToSubpath(c, [s, s, x, baseY]);
        if (sp) subpaths.push(sp);
      }
      x += font.advance(g) * s + spacing;
      prev = g;
    }
    width = Math.max(width, x - (line.length ? spacing : 0));
  });
  return { subpaths, width, height: lines.length * LINE_HEIGHT * size, lines: lines.length };
}
