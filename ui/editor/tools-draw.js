/** Drawing tools. Each returns a tool object; see ui/editor/index.js for the context and tool contract. */
import { rectSubpaths, ellipseSubpaths, circleSubpaths, polygonSubpaths, arcSubpaths, lineSubpaths, polylineSubpaths } from '../../design/builders.js';
import { constrainAngle, snapAngle } from '../../design/snap.js';
import { solvePolar, solveBox, toPolar } from '../../design/dyninput.js';
import { commitShape, dist, minLen, twoPoint, DRAG_PX } from './helpers.js';
import { acceptValue } from '../../design/dyninput.js';
import { gestureDimensions } from '../../design/dimensions.js';

const cloneNodes = (nodes) => nodes.map((n) => ({ ...n, ...(n.a ? { a: { ...n.a } } : {}), ...(n.b ? { b: { ...n.b } } : {}) }));

/** Snap, then (Shift) constrain to 45 degree steps from `base`. */
function pointFn(ctx, { angle = true } = {}) {
  return (e, base) => {
    let p = { x: e.x, y: e.y };
    if (e.shift && base && angle) p = constrainAngle(base, p, 45);
    const s = ctx.snap(p, {});
    return { x: s.x, y: s.y };
  };
}

/** Typing a value turns off Shift constraints (the typed number is the constraint). */
const noShiftIfTyped = (e, typed) => (typed && Object.keys(typed).length ? { ...e, shift: false } : e);
const LEN = (label = 'Length') => ({ id: 'length', label, kind: 'length', measure: (a, b) => toPolar(a, b).length });
const ANG = { id: 'angle', label: 'Angle', kind: 'angle', measure: (a, b) => toPolar(a, b).angle };
const POLAR_DYN = { dimKind: 'line', fields: [LEN(), ANG], solve: (a, raw, typed) => solvePolar(a, raw, typed) };

function wrap(base, impl) { const o = { cursor: 'default', cancel() {}, key() { return false; }, dblclick() {}, ...base }; Object.defineProperties(o, Object.getOwnPropertyDescriptors(impl)); return o; }

export function lineTool(ctx) {
  const g = twoPoint(ctx, {
    pt: pointFn(ctx),
    dyn: POLAR_DYN,
    preview: (a, b) => ({ rubber: lineSubpaths(a, b) }),
    commit: (a, b) => {
      if (dist(a, b) < minLen(ctx)) { ctx.say('A line needs two different points.', true); return false; }
      commitShape(ctx, 'Line', lineSubpaths(a, b)); return true;
    },
  });
  return wrap({ id: 'line', label: 'Line', hint: 'Click the start, then the end (Shift = 45° steps) — or type the length, press Tab, type the angle, Enter. Esc cancels.' }, g);
}

function rectCorners(a, b, e, minSize) {
  let dx = b.x - a.x; let dy = b.y - a.y;
  if (e.shift) { const m = Math.max(Math.abs(dx), Math.abs(dy)); dx = (dx < 0 ? -1 : 1) * m; dy = (dy < 0 ? -1 : 1) * m; }
  const x0 = e.alt ? a.x - dx : a.x; const y0 = e.alt ? a.y - dy : a.y;
  return { x0, y0, x1: a.x + dx, y1: a.y + dy, ok: Math.abs(dx) >= minSize && Math.abs(dy) >= minSize };
}

export function rectTool(ctx) {
  const g = twoPoint(ctx, {
    pt: pointFn(ctx, { angle: false }),
    dyn: {
      dimKind: 'rect',
      fields: [{ id: 'width', label: 'Width', kind: 'length', measure: (a, b, e, t) => { const r = rectCorners(a, b, noShiftIfTyped(e, t), 0); return Math.abs(r.x1 - r.x0); } },
        { id: 'height', label: 'Height', kind: 'length', measure: (a, b, e, t) => { const r = rectCorners(a, b, noShiftIfTyped(e, t), 0); return Math.abs(r.y1 - r.y0); } }],
      solve: (a, raw, typed, e) => solveBox(a, raw, typed, !!e.alt),
    },
    preview: (a, b, e, t) => { const r = rectCorners(a, b, noShiftIfTyped(e, t), 0); return { rubber: rectSubpaths(r.x0, r.y0, r.x1, r.y1) }; },
    commit: (a, b, e, t) => {
      const r = rectCorners(a, b, noShiftIfTyped(e, t), minLen(ctx));
      if (!r.ok) { ctx.say('The rectangle has no width or height.', true); return false; }
      commitShape(ctx, 'Rectangle', rectSubpaths(r.x0, r.y0, r.x1, r.y1)); return true;
    },
  });
  return wrap({ id: 'rect', label: 'Rectangle', hint: 'Drag or click two corners, or type width, Tab, height, Enter. Shift = square, Alt = from centre.' }, g);
}

export function circleTool(ctx) {
  const g = twoPoint(ctx, {
    pt: pointFn(ctx, { angle: false }),
    dyn: { dimKind: 'circle', fields: [{ id: 'radius', label: 'Radius', kind: 'length', measure: (a, b) => dist(a, b) }, { id: 'diameter', label: 'Diameter', kind: 'length', measure: (a, b) => 2 * dist(a, b) }], conflicts: { radius: ['diameter'], diameter: ['radius'] }, solve: (a, raw, typed) => solvePolar(a, raw, typed) },
    preview: (c, p) => ({ rubber: circleSubpaths(c.x, c.y, Math.max(dist(c, p), 1e-9)), guides: [[c, p]] }),
    commit: (c, p) => {
      const r = dist(c, p);
      if (r < minLen(ctx)) { ctx.say('The circle needs a radius.', true); return false; }
      commitShape(ctx, 'Circle', circleSubpaths(c.x, c.y, r)); return true;
    },
  });
  return wrap({ id: 'circle', label: 'Circle', hint: 'Click the centre, then a point on the circle — or type the radius (Tab for the diameter), Enter.' }, g);
}

function ellipseFrom(a, b, e, min) {
  let dx = b.x - a.x; let dy = b.y - a.y;
  if (e.shift) { const m = Math.max(Math.abs(dx), Math.abs(dy)); dx = (dx < 0 ? -1 : 1) * m; dy = (dy < 0 ? -1 : 1) * m; }
  const cx = e.alt ? a.x : a.x + dx / 2; const cy = e.alt ? a.y : a.y + dy / 2;
  const rx = e.alt ? Math.abs(dx) : Math.abs(dx) / 2; const ry = e.alt ? Math.abs(dy) : Math.abs(dy) / 2;
  return { cx, cy, rx, ry, ok: rx >= min && ry >= min };
}

export function ellipseTool(ctx) {
  const g = twoPoint(ctx, {
    pt: pointFn(ctx, { angle: false }),
    dyn: {
      dimKind: 'rect',
      fields: [{ id: 'width', label: 'Width', kind: 'length', measure: (a, b, e, t) => { const r = ellipseFrom(a, b, noShiftIfTyped(e, t), 0); return 2 * r.rx; } },
        { id: 'height', label: 'Height', kind: 'length', measure: (a, b, e, t) => { const r = ellipseFrom(a, b, noShiftIfTyped(e, t), 0); return 2 * r.ry; } }],
      solve: (a, raw, typed, e) => solveBox(a, raw, typed, !!e.alt),
    },
    preview: (a, b, e, t) => { const r = ellipseFrom(a, b, noShiftIfTyped(e, t), 0); return { rubber: ellipseSubpaths(r.cx, r.cy, Math.max(r.rx, 1e-9), Math.max(r.ry, 1e-9)) }; },
    commit: (a, b, e, t) => {
      const r = ellipseFrom(a, b, noShiftIfTyped(e, t), minLen(ctx));
      if (!r.ok) { ctx.say('The ellipse has no width or height.', true); return false; }
      commitShape(ctx, 'Ellipse', ellipseSubpaths(r.cx, r.cy, r.rx, r.ry)); return true;
    },
  });
  return wrap({ id: 'ellipse', label: 'Ellipse', hint: 'Drag the bounding box, or type width, Tab, height, Enter. Shift = circle, Alt = from centre.' }, g);
}

export function polygonTool(ctx) {
  const build = (c, p, e, min) => {
    const r = dist(c, p);
    let a = Math.atan2(p.y - c.y, p.x - c.x);
    if (e.shift) a = snapAngle(a, 15);
    const o = ctx.options;
    const sides = Math.round(o.sides);
    if (!(sides >= 3 && sides <= 100)) throw new RangeError('A polygon needs 3 to 100 sides.');
    const inner = o.star ? o.starRatio : null;
    if (inner !== null && !(inner > 0.05 && inner < 1)) throw new RangeError('The star depth must be between 0.05 and 1.');
    return { r, subpaths: r >= min ? polygonSubpaths(c.x, c.y, r, sides, a, inner) : null, star: !!o.star, sides };
  };
  const g = twoPoint(ctx, {
    pt: pointFn(ctx, { angle: false }),
    dyn: { dimKind: 'polygon', fields: [{ id: 'length', label: 'Radius', kind: 'length', measure: (a, b) => toPolar(a, b).length }, ANG], solve: (a, raw, typed) => solvePolar(a, raw, typed) },
    preview: (c, p, e, t) => { try { const b = build(c, p, noShiftIfTyped(e, t), 1e-9); return { rubber: b.subpaths || [], guides: [[c, p]] }; } catch { return {}; } },
    commit: (c, p, e, t) => {
      try {
        const b = build(c, p, noShiftIfTyped(e, t), minLen(ctx));
        if (!b.subpaths) { ctx.say('The polygon needs a radius.', true); return false; }
        commitShape(ctx, b.star ? 'Star' : 'Polygon', b.subpaths); return true;
      } catch (err) { ctx.say(err.message, true); return false; }
    },
  });
  return wrap({ id: 'polygon', label: 'Polygon', hint: 'Click the centre, then drag to a corner — or type radius, Tab, angle, Enter. Sides and star are in the options bar.' }, g);
}

export function polylineTool(ctx) {
  let pts = []; let cur = null; let snap = null; let typed = {};
  const pt = pointFn(ctx);
  const closeTol = () => 8 * ctx.wpp();
  const hasTyped = () => Object.keys(typed).length > 0;
  const eff = () => (pts.length && cur && hasTyped() ? solvePolar(pts[pts.length - 1], cur, typed) : cur);
  const finish = (closed) => {
    if (pts.length < (closed ? 3 : 2)) { ctx.say('A polyline needs at least two points.', true); return false; }
    const id = commitShape(ctx, closed ? 'Polygon' : 'Polyline', polylineSubpaths(pts, closed));
    if (id) { pts = []; cur = null; typed = {}; return true; }
    return false;
  };
  /** Add the point the typed values describe (or the pointer, without typed values). */
  const addPoint = (p) => {
    if (pts.length && dist(p, pts[pts.length - 1]) < Math.max(minLen(ctx), ctx.wpp() * 0.5, 1e-9)) { if (hasTyped()) ctx.say('That segment has no length.', true); return false; }
    pts.push(p); cur = p; typed = {}; return true;
  };
  return wrap({ id: 'polyline', label: 'Polyline', hint: 'Click points, or type length, Tab, angle, Enter for each segment. Enter/double-click finishes, click the first point to close, Backspace removes the last point, Esc cancels.' }, {
    get active() { return pts.length > 0; },
    down(e) {
      const p = pt(e, pts[pts.length - 1]);
      if (!hasTyped() && pts.length >= 3 && dist(p, pts[0]) <= closeTol()) { finish(true); return; }
      cur = p; addPoint(hasTyped() ? eff() : p);
    },
    move(e) { cur = pt(e, pts[pts.length - 1]); snap = eff(); },
    up() {},
    dblclick() { if (pts.length >= 2) finish(false); },
    key(e) {
      if (e.key === 'Enter') { if (pts.length) { if (hasTyped()) addPoint(eff()); else finish(false); } return true; }
      if (e.key === 'Backspace' && pts.length) { pts.pop(); typed = {}; return true; }
      if (e.key === 'Escape' && pts.length) { this.cancel(); return true; }
      return false;
    },
    cancel() { pts = []; cur = null; typed = {}; },
    preview() {
      if (!pts.length) return { snap };
      const c = eff(); const all = c ? [...pts, c] : pts;
      return { rubber: all.length > 1 ? polylineSubpaths(all, false) : [], points: pts.map((p) => ({ ...p, kind: 'vertex' })), snap, dims: c ? gestureDimensions('line', pts[pts.length - 1], c, ctx.store.getState().job.units) : [] };
    },
    dyn: {
      fields() {
        if (!pts.length || !cur) return null; const c = eff(); const last = pts[pts.length - 1]; const pol = toPolar(last, c);
        return [{ id: 'length', label: 'Length', kind: 'length', value: pol.length, locked: typed.length !== undefined }, { id: 'angle', label: 'Angle', kind: 'angle', value: pol.angle, locked: typed.angle !== undefined }];
      },
      anchor() { return pts.length && cur ? { base: pts[pts.length - 1], cur: eff() } : null; },
      lock(id, value) {
        if (!pts.length || (id !== 'length' && id !== 'angle')) return false;
        if (value === null || value === undefined) { delete typed[id]; return true; }
        const ok = acceptValue(id === 'angle' ? 'angle' : 'length', value); if (ok === null) return false; typed[id] = ok; return true;
      },
      accept() { if (!pts.length) return false; if (hasTyped()) return addPoint(eff()); return finish(false); },
      get locked() { return hasTyped(); },
    },
  });
}

export function bezierTool(ctx) {
  let nodes = []; let dragging = false; let cur = null; let downAt = null; let snap = null;
  const pt = pointFn(ctx, { angle: false });
  const closeTol = () => 8 * ctx.wpp();
  const finish = (closed) => {
    if (nodes.length < 2 || (closed && nodes.length < 2)) { ctx.say('A curve needs at least two points.', true); return false; }
    const id = commitShape(ctx, 'Curve', [{ closed, nodes: cloneNodes(nodes) }]);
    if (id) { nodes = []; dragging = false; cur = null; return true; }
    return false;
  };
  return wrap({ id: 'bezier', label: 'Bezier', hint: 'Click for corners, click-drag to pull smooth handles. Click the first point to close, Enter finishes, Backspace undoes a point, Esc cancels.' }, {
    get active() { return nodes.length > 0; },
    down(e) {
      const p = pt(e, null);
      if (nodes.length >= 2 && dist(p, nodes[0]) <= closeTol()) { finish(true); return; }
      nodes.push({ x: p.x, y: p.y }); dragging = true; downAt = [e.sx, e.sy]; cur = p;
    },
    move(e) {
      const p = pt(e, null); cur = p; snap = p;
      if (dragging && nodes.length) {
        if (Math.hypot(e.sx - downAt[0], e.sy - downAt[1]) < DRAG_PX) return;
        const n = nodes[nodes.length - 1];
        n.b = { x: e.x, y: e.y }; n.a = { x: 2 * n.x - e.x, y: 2 * n.y - e.y }; n.type = 'symmetric';
        if (nodes.length === 1) delete n.a; // nothing arrives at the first node
      }
    },
    up() { dragging = false; },
    dblclick() { if (nodes.length >= 3) { nodes.pop(); finish(false); } },
    key(e) {
      if (e.key === 'Enter') { if (nodes.length) finish(false); return true; }
      if (e.key === 'Backspace' && nodes.length) { nodes.pop(); return true; }
      if (e.key === 'Escape' && nodes.length) { this.cancel(); return true; }
      return false;
    },
    cancel() { nodes = []; dragging = false; cur = null; },
    preview() {
      if (!nodes.length) return { snap };
      const draft = cloneNodes(nodes);
      if (cur && !dragging) draft.push({ x: cur.x, y: cur.y });
      return { rubber: draft.length > 1 ? [{ closed: false, nodes: draft }] : [], points: nodes.map((n) => ({ x: n.x, y: n.y, kind: 'vertex' })), snap, handles: nodes.filter((n) => n.a || n.b) };
    },
  });
}

export function arcTool(ctx) {
  let pts = []; let cur = null; let snap = null;
  const pt = pointFn(ctx, { angle: false });
  const draft = () => {
    if (!cur) return [];
    if (pts.length === 1) return lineSubpaths(pts[0], cur);
    return pts.length === 2 ? arcSubpaths(pts[0], pts[1], cur) : [];
  };
  return wrap({ id: 'arc', label: 'Arc', hint: 'Click the start, a point on the arc, then the end. Esc cancels.' }, {
    get active() { return pts.length > 0; },
    down(e) {
      const p = pt(e, null);
      if (pts.length && dist(p, pts[pts.length - 1]) < minLen(ctx)) { ctx.say('Pick a different point.', true); return; }
      pts.push(p); cur = p;
      if (pts.length === 3) {
        const [a, b, c] = pts;
        const sp = arcSubpaths(a, b, c);
        pts = []; cur = null;
        commitShape(ctx, 'Arc', sp);
      }
    },
    move(e) { cur = pt(e, null); snap = cur; },
    up() {},
    key(e) { if (e.key === 'Escape' && pts.length) { this.cancel(); return true; } if (e.key === 'Backspace' && pts.length) { pts.pop(); return true; } return false; },
    cancel() { pts = []; cur = null; },
    preview() { return { rubber: draft(), points: pts.map((p) => ({ ...p, kind: 'vertex' })), snap }; },
  });
}

/** Text: the actual input box belongs to the UI; the tool only reports where the user clicked (or which text shape). */
export function textTool(ctx) {
  let snap = null;
  return wrap({ id: 'text', label: 'Text', hint: 'Click where the text should start, or click a text shape to edit it.' }, {
    cursor: 'text',
    down(e) {
      const hit = ctx.hitShape ? ctx.hitShape({ x: e.x, y: e.y }) : null;
      if (hit && hit.kind === 'text') ctx.requestText({ shapeId: hit.id });
      else { const p = pointFn(ctx, { angle: false })(e, null); ctx.requestText({ x: p.x, y: p.y }); }
    },
    move(e) { snap = ctx.snap({ x: e.x, y: e.y }, {}); },
    up() {},
    preview() { return { snap }; },
  });
}
