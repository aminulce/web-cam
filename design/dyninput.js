/**
 * Pure logic for typing exact values while drawing (dynamic input): number/expression parsing, polar and box solving.
 * No DOM. Angles are degrees counter-clockwise from +X with Y up (the drawing's own axes), lengths are in job units.
 */

/** Parse "12.5", "12,5", "2*25.4", "(10+5)/3", "-3". Returns a finite number or null. */
export function parseNumber(text) {
  if (/[\d.]\s+[\d.]/.test(String(text ?? '').trim())) return null; // "1 2" is not 12
  const s = String(text ?? '').trim().replace(/,/g, '.').replace(/\s+/g, '').replace(/[×x]/gi, '*').replace(/÷/g, '/').replace(/[°]$/u, '');
  if (s === '' || s.length > 80 || !/^[0-9+\-*/().eE]+$/.test(s)) return null;
  let i = 0;
  const peek = () => s[i];
  function expr() { let v = term(); while (peek() === '+' || peek() === '-') { const op = s[i++]; const r = term(); if (r === null || v === null) return null; v = op === '+' ? v + r : v - r; } return v; }
  function term() { let v = unary(); while (peek() === '*' || peek() === '/') { const op = s[i++]; const r = unary(); if (r === null || v === null) return null; v = op === '*' ? v * r : v / r; } return v; }
  function unary() { if (peek() === '-') { i++; const v = unary(); return v === null ? null : -v; } if (peek() === '+') { i++; return unary(); } return atom(); }
  function atom() {
    if (peek() === '(') { i++; const v = expr(); if (peek() !== ')') return null; i++; return v; }
    const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(s.slice(i)); if (!m) return null; i += m[0].length; return Number(m[0]);
  }
  const v = expr();
  return v !== null && i === s.length && Number.isFinite(v) ? v : null;
}

export const DEG = Math.PI / 180;
/** Normalise degrees to [0, 360). */
export const normDeg = (d) => { const r = ((d % 360) + 360) % 360; return r >= 359.9999995 ? 0 : r; };
/** Round away float noise for display (4 decimals for lengths, 3 for angles are applied by the UI; this just kills 1e-15). */
export const clean = (v, digits = 6) => { const r = +v.toFixed(digits); return Object.is(r, -0) ? 0 : r; };

/** Point at `length` and `angleDeg` from `base`. */
export const polarPoint = (base, length, angleDeg) => ({ x: base.x + length * Math.cos(angleDeg * DEG), y: base.y + length * Math.sin(angleDeg * DEG) });

/** {length, angle} of `p` as seen from `base`. */
export function toPolar(base, p) { const dx = p.x - base.x; const dy = p.y - base.y; return { length: Math.hypot(dx, dy), angle: normDeg(Math.atan2(dy, dx) / DEG) }; }

/** Replace length and/or angle of the vector base->raw by typed values. */
export function solvePolar(base, raw, typed) {
  const p = toPolar(base, raw);
  const length = typed.length !== undefined ? typed.length : typed.radius !== undefined ? typed.radius : typed.diameter !== undefined ? typed.diameter / 2 : p.length;
  const angle = typed.angle !== undefined ? typed.angle : p.angle;
  return polarPoint(base, length, angle);
}

/** Replace the width and/or height of the box base->raw (signs follow the pointer; `centered` doubles the half-extents). */
export function solveBox(base, raw, typed, centered = false) {
  let dx = raw.x - base.x; let dy = raw.y - base.y;
  const sx = dx < 0 ? -1 : 1; const sy = dy < 0 ? -1 : 1; const k = centered ? 2 : 1;
  if (typed.width !== undefined) dx = (sx * typed.width) / k;
  if (typed.height !== undefined) dy = (sy * typed.height) / k;
  return { x: base.x + dx, y: base.y + dy };
}

/** Validate a typed value for a field kind. Returns the value to store, or null when it is not acceptable. */
export function acceptValue(kind, v) {
  if (v === null || !Number.isFinite(v)) return null;
  if (kind === 'angle') return v;
  return v > 0 && v < 1e7 ? v : null;
}
