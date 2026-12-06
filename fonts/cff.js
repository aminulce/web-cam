/**
 * CFF outlines (the "CFF " table of an OpenType .otf font): Type 2 charstrings, including subroutines and CID-keyed fonts
 * (FDArray / FDSelect). Glyph outlines come out as cubic contours: {start:{x,y}, segs:[{x,y} | {x1,y1,x2,y2,x,y}]}.
 * Hints are skipped; widths come from the font's hmtx table, not from the charstrings. CFF2 (variable fonts) is not read.
 */
import { FontError } from './ttf.js';

function readIndex(b, pos) {
  const count = (b[pos] << 8) | b[pos + 1];
  if (count === 0) return { items: [], end: pos + 2 };
  const offSize = b[pos + 2];
  if (offSize < 1 || offSize > 4) throw new FontError('The CFF table is damaged (INDEX offset size).');
  const off = (i) => { let v = 0; const o = pos + 3 + i * offSize; for (let k = 0; k < offSize; k++) v = v * 256 + b[o + k]; return v; };
  const base = pos + 2 + (count + 1) * offSize; // offsets count from 1
  const items = [];
  for (let i = 0; i < count; i++) {
    const s = base + off(i); const e = base + off(i + 1);
    if (e < s || e > b.length) throw new FontError('The CFF table is damaged (INDEX data).');
    items.push(b.subarray(s, e));
  }
  return { items, end: base + off(count) };
}

function readDict(d) {
  const out = {}; let ops = []; let i = 0;
  while (i < d.length) {
    const b0 = d[i];
    if (b0 <= 21) { let op = b0; i++; if (b0 === 12) { op = 1200 + d[i]; i++; } out[op] = ops; ops = []; continue; }
    if (b0 === 28) { ops.push(((d[i + 1] << 24) >> 16) | d[i + 2]); i += 3; continue; }
    if (b0 === 29) { ops.push((d[i + 1] << 24) | (d[i + 2] << 16) | (d[i + 3] << 8) | d[i + 4]); i += 5; continue; }
    if (b0 === 30) { // real number, as nibbles
      let s = ''; i++;
      const map = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', 'E', 'E-', '', '-'];
      for (;;) { const v = d[i++]; const hi = v >> 4; const lo = v & 15; if (hi === 15) break; s += map[hi]; if (lo === 15) break; s += map[lo]; }
      ops.push(parseFloat(s)); continue;
    }
    if (b0 >= 32 && b0 <= 246) { ops.push(b0 - 139); i++; continue; }
    if (b0 >= 247 && b0 <= 250) { ops.push((b0 - 247) * 256 + d[i + 1] + 108); i += 2; continue; }
    if (b0 >= 251 && b0 <= 254) { ops.push(-(b0 - 251) * 256 - d[i + 1] - 108); i += 2; continue; }
    i++; // reserved
  }
  return out;
}

const bias = (n) => (n < 1240 ? 107 : n < 33900 ? 1131 : 32768);

/** @param {Uint8Array} b the CFF table; @returns {{numGlyphs, outline(g) -> contours}} */
export function parseCFF(b) {
  if (b.length < 4 || b[0] !== 1) throw new FontError(b[0] === 2 ? 'CFF2 (variable OpenType) fonts are not supported.' : 'The CFF table is damaged (header).');
  const names = readIndex(b, b[2]);
  const top = readIndex(b, names.end);
  const strings = readIndex(b, top.end);
  const gsubrs = readIndex(b, strings.end).items;
  if (!top.items.length) throw new FontError('The CFF table has no font.');
  const td = readDict(top.items[0]);
  if (!td[17]) throw new FontError('The CFF font has no CharStrings.');
  const charStrings = readIndex(b, td[17][0]).items;
  const privateSubrs = (p) => {
    if (!p || p.length < 2) return [];
    const [size, off] = p; const pd = readDict(b.subarray(off, off + size));
    return pd[19] ? readIndex(b, off + pd[19][0]).items : [];
  };
  let subrsFor = () => privateSubrs(td[18]);
  if (td[1236]) { // CID-keyed: each glyph has a font dict with its own private subroutines
    const fds = readIndex(b, td[1236][0]).items.map((x) => privateSubrs(readDict(x)[18]));
    const sel = td[1237][0]; const fmt = b[sel]; const nG = charStrings.length; const fdOf = new Uint8Array(nG);
    if (fmt === 0) for (let g = 0; g < nG; g++) fdOf[g] = b[sel + 1 + g];
    else if (fmt === 3) {
      const nR = (b[sel + 1] << 8) | b[sel + 2];
      for (let r = 0; r < nR; r++) {
        const o = sel + 3 + r * 3; const first = (b[o] << 8) | b[o + 1]; const fd = b[o + 2]; const next = (b[o + 3] << 8) | b[o + 4];
        for (let g = first; g < next && g < nG; g++) fdOf[g] = fd;
      }
    } else throw new FontError(`CFF FDSelect format ${fmt} is not supported.`);
    subrsFor = (g) => fds[fdOf[g]] || [];
  }

  function outline(g) {
    if (g < 0 || g >= charStrings.length) return [];
    const subrs = subrsFor(g); const lbias = bias(subrs.length); const gbias = bias(gsubrs.length);
    const contours = []; let cur = null; let x = 0; let y = 0; let stack = []; let nStems = 0; let haveWidth = false; let depth = 0; let done = false;
    const close = () => { if (cur && cur.segs.length) contours.push(cur); cur = null; };
    const moveTo = () => { close(); cur = { start: { x, y }, segs: [] }; };
    const line = (dx, dy) => { x += dx; y += dy; if (!cur) moveTo(); cur.segs.push({ x, y }); };
    const curve = (a, b2, c, d, e, f) => { const x1 = x + a; const y1 = y + b2; const x2 = x1 + c; const y2 = y1 + d; x = x2 + e; y = y2 + f; if (!cur) { cur = { start: { x: x1, y: y1 }, segs: [] }; } cur.segs.push({ x1, y1, x2, y2, x, y }); };
    const width = (n) => { if (!haveWidth) { haveWidth = true; if (stack.length > n) stack.shift(); } };
    const stems = () => { if (!haveWidth) { haveWidth = true; if (stack.length % 2) stack.shift(); } nStems += stack.length >> 1; stack = []; };
    function run(code) {
      if (++depth > 12) throw new FontError('CFF subroutines nest too deeply.');
      let i = 0;
      while (i < code.length && !done) {
        const b0 = code[i];
        if (b0 >= 32 || b0 === 28) {
          if (b0 === 28) { stack.push(((code[i + 1] << 24) >> 16) | code[i + 2]); i += 3; }
          else if (b0 <= 246) { stack.push(b0 - 139); i++; }
          else if (b0 <= 250) { stack.push((b0 - 247) * 256 + code[i + 1] + 108); i += 2; }
          else if (b0 <= 254) { stack.push(-(b0 - 251) * 256 - code[i + 1] - 108); i += 2; }
          else { stack.push(((code[i + 1] << 24) | (code[i + 2] << 16) | (code[i + 3] << 8) | code[i + 4]) / 65536); i += 5; }
          continue;
        }
        i++;
        const s = stack;
        switch (b0) {
          case 1: case 3: case 18: case 23: stems(); break;
          case 19: case 20: stems(); i += (nStems + 7) >> 3; break;
          case 21: width(2); x += s[0]; y += s[1]; moveTo(); stack = []; break;
          case 22: width(1); x += s[0]; moveTo(); stack = []; break;
          case 4: width(1); y += s[0]; moveTo(); stack = []; break;
          case 5: for (let k = 0; k + 1 < s.length; k += 2) line(s[k], s[k + 1]); stack = []; break;
          case 6: case 7: { let h = b0 === 6; for (let k = 0; k < s.length; k++) { if (h) line(s[k], 0); else line(0, s[k]); h = !h; } stack = []; break; }
          case 8: for (let k = 0; k + 5 < s.length; k += 6) curve(s[k], s[k + 1], s[k + 2], s[k + 3], s[k + 4], s[k + 5]); stack = []; break;
          case 24: { let k = 0; for (; k + 5 < s.length - 2; k += 6) curve(s[k], s[k + 1], s[k + 2], s[k + 3], s[k + 4], s[k + 5]); line(s[k], s[k + 1]); stack = []; break; }
          case 25: { let k = 0; for (; k + 1 < s.length - 6; k += 2) line(s[k], s[k + 1]); curve(s[k], s[k + 1], s[k + 2], s[k + 3], s[k + 4], s[k + 5]); stack = []; break; }
          case 26: { let k = 0; let dx1 = 0; if (s.length % 2) { dx1 = s[0]; k = 1; } for (; k + 3 < s.length; k += 4) { curve(dx1, s[k], s[k + 1], s[k + 2], 0, s[k + 3]); dx1 = 0; } stack = []; break; }
          case 27: { let k = 0; let dy1 = 0; if (s.length % 2) { dy1 = s[0]; k = 1; } for (; k + 3 < s.length; k += 4) { curve(s[k], dy1, s[k + 1], s[k + 2], s[k + 3], 0); dy1 = 0; } stack = []; break; }
          case 30: case 31: { // vhcurveto / hvcurveto: alternating; a single extra value at the end bends the last one
            let h = b0 === 31; let k = 0;
            while (k + 3 < s.length) {
              const last = s.length - k === 5 ? s[k + 4] : 0;
              if (h) curve(s[k], 0, s[k + 1], s[k + 2], last, s[k + 3]); else curve(0, s[k], s[k + 1], s[k + 2], s[k + 3], last);
              k += 4; h = !h;
            }
            stack = []; break;
          }
          case 10: case 29: { const sub = b0 === 10 ? subrs : gsubrs; const idx = s.pop() + (b0 === 10 ? lbias : gbias); if (!sub[idx]) throw new FontError('The CFF font calls a missing subroutine.'); run(sub[idx]); break; }
          case 11: depth--; return;
          case 14: width(0); close(); done = true; break;
          case 12: {
            const op = code[i++];
            if (op === 35) { curve(s[0], s[1], s[2], s[3], s[4], s[5]); curve(s[6], s[7], s[8], s[9], s[10], s[11]); }
            else if (op === 34) { const y0 = y; curve(s[0], 0, s[1], s[2], s[3], 0); curve(s[4], 0, s[5], y0 - y, s[6], 0); }
            else if (op === 36) { const y0 = y; curve(s[0], s[1], s[2], s[3], s[4], 0); curve(s[5], 0, s[6], s[7], s[8], y0 - y - s[7]); }
            else if (op === 37) {
              const x0 = x; const y0 = y; let dx = 0; let dy = 0; for (let k = 0; k < 10; k += 2) { dx += s[k]; dy += s[k + 1]; }
              curve(s[0], s[1], s[2], s[3], s[4], s[5]);
              const horiz = Math.abs(dx) > Math.abs(dy);
              const ex = horiz ? s[10] : x0 - (x + s[6] + s[8]); const ey = horiz ? y0 - (y + s[7] + s[9]) : s[10];
              curve(s[6], s[7], s[8], s[9], horiz ? ex : ex, horiz ? ey : ey);
            }
            stack = []; break;
          }
          default: stack = []; // hint or unknown operator
        }
      }
      depth--;
    }
    run(charStrings[g]);
    close();
    return contours;
  }
  return { numGlyphs: charStrings.length, outline };
}

/** A cubic contour to an editable closed subpath; m = [sx, sy, ox, oy]. */
export function cubicToSubpath(c, [sx, sy, ox, oy]) {
  const P = (x, y) => ({ x: ox + sx * x, y: oy + sy * y });
  const nodes = [P(c.start.x, c.start.y)];
  for (const s of c.segs) {
    const n = P(s.x, s.y);
    if (s.x1 !== undefined) { nodes[nodes.length - 1].b = P(s.x1, s.y1); n.a = P(s.x2, s.y2); }
    nodes.push(n);
  }
  const first = nodes[0]; const last = nodes[nodes.length - 1];
  if (nodes.length > 1 && Math.abs(first.x - last.x) < 1e-9 && Math.abs(first.y - last.y) < 1e-9) { if (last.a) first.a = last.a; nodes.pop(); }
  return nodes.length >= 3 || nodes.some((p) => p.a || p.b) ? { closed: true, nodes } : null;
}
