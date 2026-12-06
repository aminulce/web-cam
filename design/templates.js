/**
 * Ready-made projects: parametric parts (a finger-jointed box, toys, a tray ...) laid out on the material, with the operations
 * that cut them. Pure: buildTemplate returns the store actions (one batch, one undo step).
 *
 * A template's build(p, ctx) returns parts in their own coordinates; each part is a list of pieces:
 *   {role: 'outline'}   the part's outside, cut out (profile outside, through, with tabs)
 *   {role: 'hole'}      a through hole or slot (profile inside, or a drill when it is a round hole about the size of the bit)
 *   {role: 'pocket', depth}  a recess
 *   {role: 'engrave', depth, strokes}  open lines cut on the line (puzzle cuts)
 * ctx = {T: material thickness, r: bit radius, k: unit scale (1 for mm, 1/25.4 for inches), units}.
 * Slots and finger joints get dog-bone corners (round reliefs) so they fit although the bit leaves round inside corners.
 */
import * as geo from '../geometry/index.js';

const rect = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
function circle(cx, cy, r, n = 64) { const out = []; for (let i = 0; i < n; i++) { const a = (2 * Math.PI * i) / n; out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }); } return out; }
function roundRect(x, y, w, h, r, n = 10) {
  r = Math.min(r, w / 2, h / 2); const out = [];
  const corner = (cx, cy, a0) => { for (let i = 0; i <= n; i++) { const a = a0 + (Math.PI / 2) * (i / n); out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }); } };
  corner(x + w - r, y + r, -Math.PI / 2); corner(x + w - r, y + h - r, 0); corner(x + r, y + h - r, Math.PI / 2); corner(x + r, y + r, Math.PI);
  return out;
}
const stadium = (cx, cy, len, w, vertical = false) => (vertical ? roundRect(cx - w / 2, cy - len / 2, w, len, w / 2) : roundRect(cx - len / 2, cy - w / 2, len, w, w / 2));
function regular(cx, cy, r, n, rot = Math.PI / 2) { const out = []; for (let i = 0; i < n; i++) { const a = rot + (2 * Math.PI * i) / n; out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }); } return out; }
const move = (rings, dx, dy) => rings.map((r) => r.map((p) => ({ x: p.x + dx, y: p.y + dy })));
const U = (k) => (v) => v * k; // a fixed size given in mm, in the job's units

/**
 * Dog-bones: at every inside corner of the material (a right turn with the material on the left, sharper than ~30°),
 * remove a circle of the bit's radius whose edge passes through the corner, so a round bit reaches it.
 */
export function dogbone(material, r, units) {
  const rings = geo.normalize(material, { units });
  const cuts = [];
  for (const ring of rings) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const p = ring[(i + n - 1) % n]; const v = ring[i]; const q = ring[(i + 1) % n];
      let ax = v.x - p.x; let ay = v.y - p.y; let bx = q.x - v.x; let by = q.y - v.y;
      const la = Math.hypot(ax, ay); const lb = Math.hypot(bx, by); if (la < 1e-9 || lb < 1e-9) continue;
      ax /= la; ay /= la; bx /= lb; by /= lb;
      const cross = ax * by - ay * bx; const turn = Math.atan2(-cross, ax * bx + ay * by); // > 0: right turn
      if (turn < Math.PI / 6) continue;
      let nx = bx - ax; let ny = by - ay; const ln = Math.hypot(nx, ny); nx /= ln; ny /= ln; // into the free side
      cuts.push(circle(v.x + nx * r, v.y + ny * r, r * 1.03, 24));
    }
  }
  return cuts.length ? geo.subtract(rings, cuts, { units, clipFill: 'nonzero' }) : rings;
}

// ---------------------------------------------------------------- finger-jointed box
/** The recessed ("in") intervals of a finger edge of length L: an odd number of equal fingers, the end ones out or in. */
function inIntervals(L, fw, endsOut) {
  let n = Math.max(3, Math.floor(L / fw)); if (n % 2 === 0) n -= 1;
  const s = L / n; const out = [];
  for (let i = 0; i < n; i++) { const isOut = endsOut ? i % 2 === 0 : i % 2 === 1; if (!isOut) out.push([i * s, (i + 1) * s]); }
  return out;
}
/** A panel w x h with finger edges [bottom, right, top, left]: null (plain) or endsOut (true / false). */
function fingerPanel(w, h, edges, T, fw, fit, units) {
  let mat = [rect(0, 0, w, h)]; const c = fit / 4; const notches = [];
  edges.forEach((e, k) => {
    if (e === null) return;
    const L = k % 2 === 0 ? w : h;
    for (let [a, b] of inIntervals(L, fw, e)) {
      a = a <= 1e-9 ? -T : a - c; b = b >= L - 1e-9 ? L + T : b + c;
      if (k === 0) notches.push(rect(a, -T, b - a, 2 * T));
      if (k === 1) notches.push(rect(w - T, a, 2 * T, b - a));
      if (k === 2) notches.push(rect(a, h - T, b - a, 2 * T));
      if (k === 3) notches.push(rect(-T, a, 2 * T, b - a));
    }
  });
  if (notches.length) mat = geo.subtract(mat, notches, { units, clipFill: 'nonzero' }); // notches overlap at the corners
  return mat;
}

export const TEMPLATES = [
  {
    id: 'box', name: 'Finger-jointed box', icon: 'box',
    description: 'Six (or five, open-top) panels with finger joints that fit together. Outside sizes; the joints use the material thickness.',
    params: [
      { key: 'width', label: 'Width (outside)', mm: 150 }, { key: 'depth', label: 'Depth (outside)', mm: 100 }, { key: 'height', label: 'Height (outside)', mm: 80 },
      { key: 'finger', label: 'Finger width', mm: 20 }, { key: 'fit', label: 'Joint clearance', mm: 0.15 },
      { key: 'lid', label: 'Lid', options: [['closed', 'Closed (6 panels)'], ['open', 'Open top (5 panels)']], value: 'open' },
    ],
    build(p, { T, units }) {
      const lid = p.lid === 'closed';
      const W = p.width; const D = p.depth; const H = p.height;
      if (Math.min(W, D, H) < 4 * T) throw new Error('The box is too small for this material thickness.');
      const fb = (name) => ({ name, pieces: [{ role: 'outline', rings: fingerPanel(W, H, [true, true, lid ? true : null, true], T, p.finger, p.fit, units), joint: true }] });
      const side = (name) => ({ name, pieces: [{ role: 'outline', rings: fingerPanel(D, H, [true, false, lid ? true : null, false], T, p.finger, p.fit, units), joint: true }] });
      const flat = (name) => ({ name, pieces: [{ role: 'outline', rings: fingerPanel(W, D, [false, false, false, false], T, p.finger, p.fit, units), joint: true }] });
      return [flat('Bottom'), fb('Front'), fb('Back'), side('Left side'), side('Right side'), ...(lid ? [flat('Lid')] : [])];
    },
  },
  {
    id: 'car', name: 'Toy car', icon: 'car',
    description: 'A chunky car cut from thick stock, window recesses, four wheels and axle holes for dowels.',
    params: [
      { key: 'length', label: 'Length', mm: 150 }, { key: 'height', label: 'Height', mm: 60 }, { key: 'wheel', label: 'Wheel diameter', mm: 40 },
      { key: 'axle', label: 'Axle (dowel) hole', mm: 8 }, { key: 'window', label: 'Window recess depth', mm: 3 },
    ],
    build(p, { units }) {
      const L = p.length; const H = p.height;
      let body = geo.union([roundRect(0, 0.1 * H, L, 0.5 * H, 0.12 * H)], [[{ x: 0.24 * L, y: 0.55 * H }, { x: 0.38 * L, y: H }, { x: 0.68 * L, y: H }, { x: 0.82 * L, y: 0.55 * H }]], { units });
      const cy = 0.26 * H;
      const win = [[{ x: 0.31 * L, y: 0.62 * H }, { x: 0.41 * L, y: 0.9 * H }, { x: 0.51 * L, y: 0.9 * H }, { x: 0.51 * L, y: 0.62 * H }], [{ x: 0.55 * L, y: 0.62 * H }, { x: 0.55 * L, y: 0.9 * H }, { x: 0.65 * L, y: 0.9 * H }, { x: 0.74 * L, y: 0.62 * H }]];
      body = geo.normalize(body, { units });
      const wheel = (i) => ({ name: `Wheel ${i}`, pieces: [{ role: 'outline', rings: [circle(p.wheel / 2, p.wheel / 2, p.wheel / 2)] }, { role: 'hole', rings: [circle(p.wheel / 2, p.wheel / 2, p.axle / 2)], circleD: p.axle }] });
      return [
        { name: 'Car body', pieces: [{ role: 'outline', rings: body }, { role: 'pocket', depth: p.window, rings: win }, { role: 'hole', rings: [circle(0.2 * L, cy, p.axle / 2)], circleD: p.axle }, { role: 'hole', rings: [circle(0.8 * L, cy, p.axle / 2)], circleD: p.axle }] },
        wheel(1), wheel(2), wheel(3), wheel(4),
      ];
    },
  },
  {
    id: 'plane', name: 'Slot-together airplane', icon: 'plane',
    description: 'Fuselage with slots; the wing and tailplane slide through them.',
    params: [{ key: 'length', label: 'Fuselage length', mm: 220 }, { key: 'span', label: 'Wing span', mm: 200 }, { key: 'fit', label: 'Slot clearance', mm: 0.2 }],
    build(p, { T, units }) {
      const L = p.length; const Hf = 0.28 * L; const chord = 0.17 * L; const tchord = 0.1 * L; const tspan = 0.4 * p.span;
      const F = [[0, 0.4], [0.04, 0.22], [0.14, 0.1], [0.72, 0.16], [0.93, 0.32], [1, 0.36], [1, 1], [0.9, 1], [0.76, 0.66], [0.16, 0.7], [0.05, 0.62]].map(([u, v]) => ({ x: u * L, y: v * Hf }));
      const slot = (x, y, len) => ({ role: 'hole', rings: [rect(x, y - (T + p.fit) / 2, len + p.fit, T + p.fit)], joint: true });
      return [
        { name: 'Fuselage', pieces: [{ role: 'outline', rings: [F] }, slot(0.3 * L, 0.4 * Hf, chord), slot(0.8 * L, 0.5 * Hf, tchord)] },
        { name: 'Wing', pieces: [{ role: 'outline', rings: [roundRect(0, 0, p.span, chord, chord * 0.45)] }] },
        { name: 'Tailplane', pieces: [{ role: 'outline', rings: [roundRect(0, 0, tspan, tchord, tchord * 0.45)] }] },
      ];
    },
  },
  {
    id: 'stand', name: 'Phone / tablet stand', icon: 'stand',
    description: 'Two side brackets and a brace that lock together with cross-lap slots.',
    params: [{ key: 'base', label: 'Base length', mm: 100 }, { key: 'height', label: 'Height', mm: 110 }, { key: 'width', label: 'Width (brace)', mm: 90 }, { key: 'ledge', label: 'Ledge for the device', mm: 14 }, { key: 'fit', label: 'Slot clearance', mm: 0.2 }],
    build(p, { T, k, units }) {
      const B = p.base; const Hh = p.height; const u = U(k); const hb = Math.min(0.45 * Hh, u(40));
      const lipX = B - u(8);
      const br = [{ x: 0, y: 0 }, { x: B, y: 0 }, { x: B, y: u(22) }, { x: lipX, y: u(22) }, { x: lipX, y: u(12) }, { x: lipX - p.ledge, y: u(12) }, { x: 0.2 * B, y: Hh }, { x: 0, y: Hh - u(8) }];
      const sx = 0.38 * B; const sw = T + p.fit;
      const bracket = (i) => ({ name: `Bracket ${i}`, pieces: [{ role: 'outline', rings: geo.subtract([br], [rect(sx, -T, sw, hb / 2 + T)], { units }), joint: true }] });
      const inset = Math.max(u(12), 2 * T);
      const brace = geo.subtract([rect(0, 0, p.width, hb)], [rect(inset, hb / 2, sw, hb), rect(p.width - inset - sw, hb / 2, sw, hb)], { units });
      return [bracket(1), bracket(2), { name: 'Brace', pieces: [{ role: 'outline', rings: brace, joint: true }] }];
    },
  },
  {
    id: 'tray', name: 'Serving tray', icon: 'tray',
    description: 'A rounded tray with a pocketed centre and two handle slots.',
    params: [{ key: 'length', label: 'Length', mm: 350 }, { key: 'width', label: 'Width', mm: 220 }, { key: 'recess', label: 'Recess depth', mm: 8 }, { key: 'radius', label: 'Corner radius', mm: 20 }],
    build(p, { k }) {
      const u = U(k); const L = p.length; const W = p.width;
      const end = u(55); const side = u(20);
      return [{ name: 'Tray', pieces: [
        { role: 'outline', rings: [roundRect(0, 0, L, W, p.radius)] },
        { role: 'pocket', depth: p.recess, rings: [roundRect(end, side, L - 2 * end, W - 2 * side, Math.max(p.radius - side / 2, u(6)))] },
        { role: 'hole', rings: [stadium(u(25), W / 2, 0.4 * W, u(24), true)] }, { role: 'hole', rings: [stadium(L - u(25), W / 2, 0.4 * W, u(24), true)] },
      ] }];
    },
  },
  {
    id: 'coasters', name: 'Coaster set', icon: 'coaster',
    description: 'Round or polygon coasters with a shallow recess for the glass.',
    params: [{ key: 'count', label: 'How many', value: 4, integer: true, min: 1, max: 24 }, { key: 'size', label: 'Diameter', mm: 95 }, { key: 'sides', label: 'Sides (0 = round)', value: 0, integer: true, min: 0, max: 12 }, { key: 'rim', label: 'Rim width', mm: 8 }, { key: 'recess', label: 'Recess depth', mm: 1.5 }],
    build(p) {
      const r = p.size / 2; const round = p.sides < 3;
      const shape = (rr) => (round ? circle(r, r, rr) : regular(r, r, rr, p.sides));
      return Array.from({ length: p.count }, (_, i) => ({ name: `Coaster ${i + 1}`, pieces: [{ role: 'outline', rings: [shape(r)] }, { role: 'pocket', depth: p.recess, rings: [round ? circle(r, r, r - p.rim) : regular(r, r, r - p.rim / Math.cos(Math.PI / p.sides), p.sides)] }] }));
    },
  },
  {
    id: 'tictactoe', name: 'Tic-tac-toe', icon: 'grid',
    description: 'A board with grooves, five X pieces and five O pieces.',
    params: [{ key: 'size', label: 'Board size', mm: 180 }, { key: 'piece', label: 'Piece size', mm: 40 }, { key: 'groove', label: 'Groove depth', mm: 2 }],
    build(p, { r, k, units }) {
      const u = U(k); const S = p.size; const g = Math.max(u(6), 2.4 * r); const m = u(15);
      const grooves = [1, 2].flatMap((i) => [rect(S * i / 3 - g / 2, m, g, S - 2 * m), rect(m, S * i / 3 - g / 2, S - 2 * m, g)]);
      const P = p.piece; const arm = P * 0.24;
      const bar = (a) => { const c = Math.cos(a); const s = Math.sin(a); return rect(-P / 2, -arm / 2, P, arm).map((q) => ({ x: P / 2 + q.x * c - q.y * s, y: P / 2 + q.x * s + q.y * c })); };
      const X = geo.union([bar(Math.PI / 4)], [bar(-Math.PI / 4)], { units });
      const pieces = [];
      for (let i = 1; i <= 5; i++) pieces.push({ name: `X ${i}`, pieces: [{ role: 'outline', rings: X }] });
      for (let i = 1; i <= 5; i++) pieces.push({ name: `O ${i}`, pieces: [{ role: 'outline', rings: [circle(P / 2, P / 2, P / 2)] }, { role: 'hole', rings: [circle(P / 2, P / 2, P * 0.27)], circleD: P * 0.54 }] });
      return [{ name: 'Board', pieces: [{ role: 'outline', rings: [roundRect(0, 0, S, S, u(10))] }, { role: 'pocket', depth: p.groove, rings: geo.union(grooves, [], { units, fillRule: 'nonzero' }) }] }, ...pieces];
    },
  },
  {
    id: 'stacker', name: 'Stacking rings toy', icon: 'stack',
    description: 'A base and rings of decreasing size that stack on a dowel.',
    params: [{ key: 'rings', label: 'Rings', value: 5, integer: true, min: 2, max: 10 }, { key: 'largest', label: 'Largest ring', mm: 100 }, { key: 'smallest', label: 'Smallest ring', mm: 50 }, { key: 'dowel', label: 'Dowel diameter', mm: 12 }, { key: 'fit', label: 'Hole clearance', mm: 1 }],
    build(p, { k }) {
      const u = U(k); const parts = [];
      const base = p.largest + u(10);
      parts.push({ name: 'Base', pieces: [{ role: 'outline', rings: [circle(base / 2, base / 2, base / 2)] }, { role: 'hole', rings: [circle(base / 2, base / 2, p.dowel / 2)], circleD: p.dowel }] });
      for (let i = 0; i < p.rings; i++) {
        const d = p.largest - ((p.largest - p.smallest) * i) / (p.rings - 1); const hd = p.dowel + p.fit;
        parts.push({ name: `Ring ${i + 1}`, pieces: [{ role: 'outline', rings: [circle(d / 2, d / 2, d / 2)] }, { role: 'hole', rings: [circle(d / 2, d / 2, hd / 2)], circleD: hd }] });
      }
      return parts;
    },
  },
  {
    id: 'puzzle', name: 'Jigsaw puzzle', icon: 'puzzle',
    description: 'A rectangle cut into interlocking pieces (cut on the lines; a small bit, 3 mm or less, works best).',
    params: [{ key: 'width', label: 'Width', mm: 200 }, { key: 'height', label: 'Height', mm: 150 }, { key: 'cols', label: 'Columns', value: 4, integer: true, min: 2, max: 20 }, { key: 'rows', label: 'Rows', value: 3, integer: true, min: 2, max: 20 }, { key: 'seed', label: 'Pattern (any number)', value: 7, integer: true, min: 0, max: 99999 }],
    build(p) {
      let seed = (p.seed * 9301 + 49297) % 233280 || 1; const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
      const W = p.width; const H = p.height;
      // one edge with a knob, from a to b; the knob bulges to the left (+1) or right (-1)
      const knob = (a, b, side) => {
        const dx = b.x - a.x; const dy = b.y - a.y; const s = Math.hypot(dx, dy); const ux = dx / s; const uy = dy / s; const nx = -uy * side; const ny = ux * side;
        const at = (u, v) => ({ x: a.x + ux * u * s + nx * v * s, y: a.y + uy * u * s + ny * v * s });
        const pts = [at(0, 0), at(0.37, 0), at(0.41, 0.05), at(0.39, 0.12)];
        for (let i = 0; i <= 16; i++) { const t = Math.PI * (1.15 - 1.3 * (i / 16)); pts.push(at(0.5 + 0.13 * Math.cos(t), 0.21 + 0.13 * Math.sin(t))); }
        pts.push(at(0.61, 0.12), at(0.59, 0.05), at(0.63, 0));
        return pts;
      };
      const line = (pts) => { const out = []; for (let i = 0; i + 1 < pts.length; i++) { const k = knob(pts[i], pts[i + 1], rnd() < 0.5 ? 1 : -1); out.push(...k); } out.push(pts[pts.length - 1]); return out; };
      const strokes = [];
      for (let c = 1; c < p.cols; c++) { const x = (W * c) / p.cols; strokes.push(line(Array.from({ length: p.rows + 1 }, (_, i) => ({ x, y: (H * i) / p.rows })))); }
      for (let r = 1; r < p.rows; r++) { const y = (H * r) / p.rows; strokes.push(line(Array.from({ length: p.cols + 1 }, (_, i) => ({ x: (W * i) / p.cols, y })))); }
      return [{ name: 'Puzzle', pieces: [{ role: 'outline', rings: [rect(0, 0, W, H)] }, { role: 'engrave', strokes }] }];
    },
  },
];

export const templateById = (id) => TEMPLATES.find((t) => t.id === id) || null;

/** The default value of every parameter, in the job's units. */
export function templateDefaults(t, units) {
  const out = {};
  for (const q of t.params) out[q.key] = q.mm !== undefined ? (units === 'in' ? +(q.mm / 25.4).toFixed(3) : q.mm) : q.value;
  return out;
}

function bounds(rings) {
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const r of rings) for (const p of r) { if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x; if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y; }
  return { minX, minY, maxX, maxY };
}

/**
 * @param state  the project
 * @param id     template id
 * @param p      parameter values
 * @param o      {toolId: the end mill that cuts it, tabs: boolean, dogbones: boolean}
 * @returns {{actions, warnings, parts, ops}}  ops: how many operations are made
 */
export function buildTemplate(state, id, p, o) {
  const t = templateById(id); if (!t) throw new Error(`Unknown template "${id}".`);
  const units = state.job.units; const k = units === 'in' ? 1 / 25.4 : 1; const T = state.job.material.thickness;
  const tool = state.tools.find((x) => x.id === o.toolId);
  if (!tool || tool.type !== 'endmill') throw new Error('Choose a flat end mill to cut the parts.');
  for (const q of t.params) {
    const v = p[q.key];
    if (q.options) { if (!q.options.some(([x]) => x === v)) throw new Error(`${q.label}: choose one of the options.`); continue; }
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${q.label} must be a number.`);
    if (q.integer && (!Number.isInteger(v) || v < q.min || v > q.max)) throw new Error(`${q.label} must be a whole number from ${q.min} to ${q.max}.`);
    if (!q.integer && !(v > 0) && !(q.key === 'fit' && v >= 0)) throw new Error(`${q.label} must be more than zero.`);
  }
  const r = tool.diameter / 2;
  const parts = t.build(p, { T, r, k, units });
  const warnings = [];
  if (o.dogbones !== false) for (const part of parts) for (const pc of part.pieces) if (pc.joint) pc.rings = dogbone(pc.rings, r, units);

  // lay the parts out in rows on the material, a gap of two bit widths (at least 6 mm) apart,
  const gap = Math.max(2 * tool.diameter + 2 * k, 6 * k);
  // below anything already in the project
  const existing = state.shapes.flatMap((sh) => [...(sh.rings || []), ...(sh.strokes || [])]);
  const top = existing.length ? bounds(existing).maxY + gap : gap;
  const M = state.job.material; let x = gap; let y = top; let rowH = 0; let maxX = 0; let maxY = 0;
  const placed = parts.map((part) => {
    const b = bounds(part.pieces.flatMap((pc) => pc.rings || pc.strokes || []));
    const w = b.maxX - b.minX; const h = b.maxY - b.minY;
    if (x > gap && x + w > M.width - gap) { x = gap; y += rowH + gap; rowH = 0; }
    const dx = x - b.minX; const dy = y - b.minY;
    x += w + gap; rowH = Math.max(rowH, h); maxX = Math.max(maxX, x - gap); maxY = Math.max(maxY, y + h);
    return { ...part, pieces: part.pieces.map((pc) => ({ ...pc, rings: pc.rings && move(pc.rings, dx, dy), strokes: pc.strokes && move(pc.strokes, dx, dy) })) };
  });
  if (maxX > M.width + 1e-9 || maxY > M.height + 1e-9) warnings.push(`The parts need ${+(maxX + gap).toFixed(1)} × ${+(maxY + gap).toFixed(1)} ${units} of material but the job is ${M.width} × ${M.height} ${units}: some lie outside it. Enlarge the material (Job setup) or cut them in batches.`);

  // shapes (each part is a group), then the operations: recesses, holes, the puzzle lines, the outlines last
  let next = state.nextId; const actions = []; const by = { pocket: new Map(), hole: [], drill: [], engrave: [], outline: [] };
  for (const part of placed) {
    const ids = [];
    part.pieces.forEach((pc, i) => {
      const id = `s${next++}`; ids.push(id);
      const label = part.pieces.length > 1 ? `${part.name} ${pc.role === 'outline' ? 'outline' : pc.role}${pc.role === 'outline' ? '' : ` ${i}`}` : part.name;
      if (pc.role === 'engrave') actions.push({ type: 'shapes/add', shape: { name: label, subpaths: pc.strokes.map((s) => ({ closed: false, nodes: s.map((q) => ({ x: q.x, y: q.y })) })) } });
      else actions.push({ type: 'shapes/add', shape: { name: label, rings: pc.rings } });
      if (pc.role === 'pocket') { const key = pc.depth; if (!by.pocket.has(key)) by.pocket.set(key, []); by.pocket.get(key).push(id); }
      else if (pc.role === 'hole') (pc.circleD && pc.circleD <= tool.diameter * 1.1 ? by.drill : by.hole).push(id);
      else by[pc.role].push(id);
      if (pc.role === 'hole' && pc.circleD && pc.circleD < tool.diameter * 0.97) warnings.push(`${part.name}: the ${+pc.circleD.toFixed(3)} ${units} hole is smaller than the ${tool.name}; it will come out ${tool.diameter} ${units}.`);
    });
    if (ids.length > 1) { actions.push({ type: 'shapes/group', ids }); next++; }
  }
  const through = +(T + Math.min(0.3 * k, 0.5 * (units === 'in' ? 0.04 : 1))).toFixed(4);
  const ops = [];
  for (const [depth, ids] of by.pocket) ops.push({ type: 'pocket', name: `${t.name}: recesses ${depth} ${units}`, shapeIds: ids, params: { depth: Math.min(depth, T) } });
  if (by.engrave.length) ops.push({ type: 'engrave', name: `${t.name}: cut lines`, shapeIds: by.engrave, params: { depth: through, stepdown: tool.stepdown, entry: 'ramp' } });
  if (by.drill.length) ops.push({ type: 'drill', name: `${t.name}: holes`, shapeIds: by.drill, params: { depth: through } });
  if (by.hole.length) ops.push({ type: 'profile', name: `${t.name}: holes and slots`, shapeIds: by.hole, params: { side: 'inside', depth: through } });
  if (by.outline.length) ops.push({ type: 'profile', name: `${t.name}: cut out`, shapeIds: by.outline, params: { side: 'outside', depth: through, tabs: o.tabs !== false && id !== 'puzzle', tabCount: 4 } });
  for (const op of ops) actions.push({ type: 'ops/add', op: { ...op, toolId: tool.id } });
  return { actions, warnings, parts: parts.length, ops: ops.length };
}
