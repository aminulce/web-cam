/**
 * SVG writer. The page is the bounding box of the exported shapes, in job units (mm or in). SVG is y-down, so
 * y' = height - (y - minY). `data-cam-origin` records where the page corner sits in the job (mm) so that re-importing
 * puts everything back in the same place. Curves are written as exact cubic Beziers.
 */
import { ExportError, fmt, selectShapes, contentBounds, mmPerUnit } from './common.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

export function exportSvg(state, { ids = null, decimals = 5 } = {}) {
  const units = state.job.units;
  const shapes = selectShapes(state, ids);
  const b = contentBounds(shapes, units);
  if (![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) throw new ExportError('The shapes have no measurable extent.');
  const W = Math.max(b.maxX - b.minX, 0.001); const H = Math.max(b.maxY - b.minY, 0.001); // a perfectly flat drawing still needs a valid page
  const F = (v) => fmt(v, decimals);
  const X = (x) => F(x - b.minX); const Y = (y) => F(H - (y - b.minY));
  const out = [];
  const u = units === 'in' ? 'in' : 'mm';
  const mm = mmPerUnit(units);
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${F(W)}${u}" height="${F(H)}${u}" viewBox="0 0 ${F(W)} ${F(H)}" data-cam-origin="${fmt(b.minX * mm, 6)} ${fmt(b.minY * mm, 6)}" data-cam-units="${u}">`);
  let subpaths = 0; let nodes = 0;
  for (const s of shapes) {
    const d = [];
    for (const sp of s.subpaths) {
      const n = sp.nodes.length;
      if (n < 2) continue;
      subpaths++; nodes += n;
      d.push(`M${X(sp.nodes[0].x)} ${Y(sp.nodes[0].y)}`);
      const segs = sp.closed ? n : n - 1;
      for (let i = 0; i < segs; i++) {
        const a = sp.nodes[i]; const c = sp.nodes[(i + 1) % n];
        if (a.b || c.a) { const p1 = a.b || a; const p2 = c.a || c; d.push(`C${X(p1.x)} ${Y(p1.y)} ${X(p2.x)} ${Y(p2.y)} ${X(c.x)} ${Y(c.y)}`); }
        else d.push(`L${X(c.x)} ${Y(c.y)}`); // the closing line is written out so Z never hides a gap
      }
      if (sp.closed) d.push('Z');
    }
    if (!d.length) continue;
    out.push(`  <path data-name="${esc(s.name || 'Shape')}" fill="none" stroke="#000000" stroke-width="1" vector-effect="non-scaling-stroke" fill-rule="${s.fill === 'nonzero' ? 'nonzero' : 'evenodd'}" d="${d.join(' ')}"/>`);
  }
  out.push('</svg>');
  return { text: `${out.join('\n')}\n`, mime: 'image/svg+xml', ext: '.svg', stats: { shapes: shapes.length, subpaths, nodes, width: W, height: H } };
}
