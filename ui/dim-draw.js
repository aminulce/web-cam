/** Canvas drawing of dimension items (design/dimensions.js) and profile tab markers. Screen-space; `S(x, y)` maps world to screen. */
const FONT = '11px system-ui, sans-serif';

function label(g, text, x, y, color, bg, box = null) {
  g.font = FONT; const w = g.measureText(text).width + 8; const h = 15;
  if (box) { x = Math.max(w / 2 + 4, Math.min(box.w - w / 2 - 4, x)); y = Math.max(h / 2 + 4, Math.min(box.h - h / 2 - 4, y)); }
  g.fillStyle = bg; g.globalAlpha = 0.88; g.fillRect(x - w / 2, y - h / 2, w, h); g.globalAlpha = 1;
  g.fillStyle = color; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, x, y + 0.5);
  g.textAlign = 'start'; g.textBaseline = 'alphabetic';
  return { x: x - w / 2, y: y - h / 2, w, h };
}
function arrow(g, x, y, ux, uy, size = 7) {
  g.beginPath(); g.moveTo(x, y); g.lineTo(x - ux * size + uy * size * 0.35, y - uy * size - ux * size * 0.35); g.lineTo(x - ux * size - uy * size * 0.35, y - uy * size + ux * size * 0.35); g.closePath(); g.fill();
}
const unit = (dx, dy) => { const l = Math.hypot(dx, dy) || 1; return [dx / l, dy / l]; };

export function drawDimensionItems(g, items, { S, wpp, color, bg, box = null }) {
  g.save(); g.strokeStyle = color; g.fillStyle = color; g.lineWidth = 1; g.setLineDash([]);
  for (const it of items) {
    if (it.type === 'linear') {
      const A = S(it.a.x, it.a.y); const B = S(it.b.x, it.b.y); const wl = Math.hypot(it.b.x - it.a.x, it.b.y - it.a.y) || 1;
      const eps = 10 * wpp; const An = S(it.a.x - ((it.b.y - it.a.y) / wl) * eps, it.a.y + ((it.b.x - it.a.x) / wl) * eps);
      const [nx, ny] = unit(An[0] - A[0], An[1] - A[1]); const off = it.side * 26;
      const A2 = [A[0] + nx * off, A[1] + ny * off]; const B2 = [B[0] + nx * off, B[1] + ny * off]; const [ux, uy] = unit(B2[0] - A2[0], B2[1] - A2[1]);
      const ext = Math.sign(off) * 5;
      g.beginPath(); g.moveTo(A[0] + nx * Math.sign(off) * 3, A[1] + ny * Math.sign(off) * 3); g.lineTo(A2[0] + nx * ext, A2[1] + ny * ext); g.moveTo(B[0] + nx * Math.sign(off) * 3, B[1] + ny * Math.sign(off) * 3); g.lineTo(B2[0] + nx * ext, B2[1] + ny * ext); g.moveTo(A2[0], A2[1]); g.lineTo(B2[0], B2[1]); g.stroke();
      if (Math.hypot(B2[0] - A2[0], B2[1] - A2[1]) > 18) { arrow(g, A2[0], A2[1], -ux, -uy); arrow(g, B2[0], B2[1], ux, uy); }
      label(g, it.text, (A2[0] + B2[0]) / 2, (A2[1] + B2[1]) / 2, color, bg, box);
    } else if (it.type === 'radial') {
      const C = S(it.c.x, it.c.y); const P = S(it.p.x, it.p.y); const Q = [2 * C[0] - P[0], 2 * C[1] - P[1]]; const [ux, uy] = unit(P[0] - C[0], P[1] - C[1]);
      g.beginPath(); g.moveTo(Q[0], Q[1]); g.lineTo(P[0], P[1]); g.stroke(); arrow(g, P[0], P[1], ux, uy); arrow(g, Q[0], Q[1], -ux, -uy);
      label(g, it.text, C[0] + uy * 14, C[1] - ux * 14, color, bg, box);
    } else if (it.type === 'angle') {
      const C = S(it.c.x, it.c.y); const r = 30; let to = it.to; if (to < it.from) to += 2 * Math.PI;
      if (to - it.from < 1e-6) continue;
      const dir = (a) => { const q = S(it.c.x + Math.cos(a) * wpp, it.c.y + Math.sin(a) * wpp); return Math.atan2(q[1] - C[1], q[0] - C[0]); };
      const sa = dir(it.from); const mid = (it.from + to) / 2; const ea = dir(to); const sm = dir(mid);
      g.setLineDash([3, 3]); g.beginPath(); g.moveTo(C[0], C[1]); g.lineTo(C[0] + Math.cos(sa) * (r + 10), C[1] + Math.sin(sa) * (r + 10)); g.stroke(); g.setLineDash([]);
      g.beginPath(); g.arc(C[0], C[1], r, sa, ea, true); g.stroke();
      label(g, it.text, C[0] + Math.cos(sm) * (r + 22), C[1] + Math.sin(sm) * (r + 22), color, bg, box);
    }
  }
  g.restore();
}

/** Draw tab markers and (on the first tab of each operation) the "W × T" label. Returns hit boxes [{x,y,w,h,opId}]. */
export function drawTabMarkers(g, entries, { S, wpp, color, bg, box = null }) {
  const hits = []; g.save(); g.lineCap = 'butt';
  for (const { opId, markers, text, active } of entries) {
    markers.forEach((m, i) => {
      const A = S(m.a.x, m.a.y); const B = S(m.b.x, m.b.y); const C = S(m.c.x, m.c.y); const [ux, uy] = unit(B[0] - A[0], B[1] - A[1]);
      const px = [-uy, ux];
      g.strokeStyle = color; g.fillStyle = color; g.lineWidth = active ? 6 : 4; g.globalAlpha = active ? 0.9 : 0.6; g.beginPath(); g.moveTo(A[0], A[1]); g.lineTo(B[0], B[1]); g.stroke(); g.globalAlpha = 1;
      g.lineWidth = 1.5; g.beginPath(); for (const P of [A, B]) { g.moveTo(P[0] - px[0] * 8, P[1] - px[1] * 8); g.lineTo(P[0] + px[0] * 8, P[1] + px[1] * 8); } g.stroke();
      const pad = 9; const x0 = Math.min(A[0], B[0]) - pad; const y0 = Math.min(A[1], B[1]) - pad;
      hits.push({ x: x0, y: y0, w: Math.abs(A[0] - B[0]) + 2 * pad, h: Math.abs(A[1] - B[1]) + 2 * pad, opId });
      if (i === 0 && text) { const r = label(g, text, C[0], C[1] - 24, color, bg, box); hits.push({ ...r, opId }); }
    });
  }
  g.restore(); return hits;
}
