/** Selection, transform and node-edit tools (DOM-free; driven by synthetic or real pointer events). */
import { hitShape, hitShapesAll, hitBoxHandle, marqueeSelect, hitNode, hitHandle, hitSegment, shapeBounds, centerOf } from '../../design/hit.js';
import { translate, rotate, scale as scaleM, mirrorAcross } from '../../design/matrix.js';
import { transformSubpaths } from '../../design/flatten.js';
import { snapAngle, constrainAngle } from '../../design/snap.js';
import * as pe from '../../design/path-edit.js';
import { decodeRelief, sampleRelief } from '../../design/relief.js';
import { expandIds, selectedShapes, selectionBounds, run, shapesOf, pickable, twoPoint, dist, DRAG_PX, minLen } from './helpers.js';

const IDENT = [1, 0, 0, 1, 0, 0];
const isIdent = (m) => m.every((v, i) => Math.abs(v - IDENT[i]) < 1e-12);

function ghosts(ctx, m) {
  return selectedShapes(ctx).map((s) => transformSubpaths(m, s.subpaths));
}

/** Apply matrix to the selection; Alt copies. Selects the result. */
export function applyToSelection(ctx, m, copy) {
  const ids = expandIds(ctx, ctx.getSelection());
  if (!ids.length || isIdent(m)) return false;
  if (copy) {
    const n = shapesOf(ctx).length;
    if (!run(ctx, { type: 'shapes/copy', items: [{ ids, matrix: m }] })) return false;
    ctx.setSelection(shapesOf(ctx).slice(n).map((s) => s.id));
    return true;
  }
  return run(ctx, { type: 'shapes/transform', ids, matrix: m });
}

function wrap(base, impl) { const o = { cursor: 'default', cancel() {}, key() { return false; }, dblclick() {}, ...base }; Object.defineProperties(o, Object.getOwnPropertyDescriptors(impl)); return o; }

/** Click-click or drag transform of the current selection. matrixFor(base, cur, e, centre) -> matrix|null */
function transformTool(ctx, { id, label, hint, matrixFor, guides }) {
  const centre = () => { const b = selectionBounds(ctx); return b ? centerOf(b) : null; };
  const g = twoPoint(ctx, {
    pt: (e, base) => { let p = { x: e.x, y: e.y }; if (e.shift && base && id === 'move') p = constrainAngle(base, p, 90); const s = ctx.snap(p, { skip: new Set(ctx.getSelection()) }); return { x: s.x, y: s.y }; },
    before: (e) => {
      if (!ctx.getSelection().length) {
        const hit = hitShape(pickable(ctx), { x: e.x, y: e.y }, 6 * ctx.wpp());
        if (hit) ctx.setSelection(expandIds(ctx, [hit.id])); else { ctx.say('Select something first.', true); return false; }
      }
      return true;
    },
    preview: (a, b, e) => { const m = matrixFor(a, b, e, centre()); return { ghost: m ? ghosts(ctx, m) : [], guides: guides ? guides(a, b, centre()) : [[a, b]] }; },
    commit: (a, b, e) => {
      const m = matrixFor(a, b, e, centre());
      if (!m) { ctx.say('Move the pointer further before clicking.', true); return false; }
      applyToSelection(ctx, m, e.alt); return true;
    },
  });
  return wrap({ id, label, hint }, g);
}

export const moveTool = (ctx) => transformTool(ctx, {
  id: 'move', label: 'Move', hint: 'Click a base point, then the target (or drag). Shift = axis, Alt = copy.',
  matrixFor: (a, b) => (dist(a, b) < 1e-12 ? null : translate(b.x - a.x, b.y - a.y)),
});

export const rotateTool = (ctx) => transformTool(ctx, {
  id: 'rotate', label: 'Rotate', hint: 'Click a reference direction, then the new direction about the selection centre. Shift = 15° steps, Alt = copy.',
  matrixFor: (a, b, e, c) => {
    if (!c || dist(a, c) < 1e-9 || dist(b, c) < 1e-9) return null;
    let ang = Math.atan2(b.y - c.y, b.x - c.x) - Math.atan2(a.y - c.y, a.x - c.x);
    if (e.shift) ang = snapAngle(ang, 15);
    return Math.abs(ang) < 1e-12 ? null : rotate(ang, c.x, c.y);
  },
  guides: (a, b, c) => (c ? [[c, a], [c, b]] : []),
});

export const scaleTool = (ctx) => transformTool(ctx, {
  id: 'scale', label: 'Scale', hint: 'Click a reference point, then move away from or towards the selection centre. Alt = copy.',
  matrixFor: (a, b, e, c) => {
    if (!c) return null;
    const d0 = dist(a, c);
    const d1 = dist(b, c);
    if (d0 < 1e-9 || d1 < 1e-9 * Math.max(1, d0)) return null;
    const f = d1 / d0;
    return Math.abs(f - 1) < 1e-12 ? null : scaleM(f, f, c.x, c.y);
  },
  guides: (a, b, c) => (c ? [[c, a], [c, b]] : []),
});

export const mirrorTool = (ctx) => transformTool(ctx, {
  id: 'mirror', label: 'Mirror', hint: 'Click two points defining the mirror line. Alt = keep the original.',
  matrixFor: (a, b) => (dist(a, b) < minLen(ctx) ? null : mirrorAcross(a, b)),
});

/** Select tool: click, shift-toggle, marquee (left-to-right window, right-to-left crossing), drag-move, box handles, nudge. */
/** Top-most 3D model whose surface lies under the point (the selected one wins when several overlap). */
export function hitRelief(ctx, p) {
  const list = ctx.store.getState().reliefs.slice().reverse();
  const sel = ctx.getModelSelection ? ctx.getModelSelection() : null;
  list.sort((a, b) => (b.id === sel) - (a.id === sel));
  return list.find((rec) => p.x >= rec.x && p.y >= rec.y && p.x <= rec.x + rec.cols * rec.cell && p.y <= rec.y + rec.rows * rec.cell && sampleRelief(decodeRelief(rec), p.x, p.y) === sampleRelief(decodeRelief(rec), p.x, p.y)) || null;
}

export function selectTool(ctx) {
  let mode = null; // 'pending' | 'move' | 'marquee' | 'scale' | 'rotate' | 'model'
  let st = null; let ghost = []; let marquee = null; let snapPt = null; let boxMatrix = null;
  const tol = () => 6 * ctx.wpp();
  const reset = () => { mode = null; st = null; ghost = []; marquee = null; boxMatrix = null; };

  const moveMatrix = (e) => {
    let dx = e.x - st.start.x; let dy = e.y - st.start.y;
    if (e.shift) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    const b = st.bounds;
    const ref = { x: b.minX + dx, y: b.minY + dy };
    const s = ctx.snap(ref, { skip: new Set(st.ids) });
    snapPt = s.kind ? s : null;
    return translate(s.x - b.minX, s.y - b.minY);
  };

  function boxGesture(e) {
    const h = st.handle; const b = st.bounds;
    if (h.kind === 'rotate') {
      const c = { x: h.ax, y: h.ay };
      let ang = Math.atan2(e.y - c.y, e.x - c.x) - Math.atan2(h.y - c.y, h.x - c.x);
      if (e.shift) ang = snapAngle(ang, 15);
      return rotate(ang, c.x, c.y);
    }
    const s = ctx.snap({ x: e.x, y: e.y }, { skip: new Set(st.ids) });
    const hw = h.x - h.ax; const hh = h.y - h.ay;
    let sx = hw === 0 ? 1 : (s.x - h.ax) / hw;
    let sy = hh === 0 ? 1 : (s.y - h.ay) / hh;
    if (h.id.length === 2 && e.shift) { const f = Math.abs(sx) > Math.abs(sy) ? sx : sy; sx = f; sy = f; }
    const small = (v) => Math.abs(v) < 1e-6;
    if (small(sx) || small(sy)) return null;
    return scaleM(sx, sy, h.ax, h.ay);
  }

  return wrap({ id: 'select', label: 'Select', hint: 'Click to select (Shift adds, Alt+click picks the shape below). Right-click for a menu. Drag a shape or a 3D model to move it, drag empty space for a box select. Arrow keys nudge. Delete removes.' }, {
    get active() { return mode !== null; },
    down(e) {
      const p = { x: e.x, y: e.y };
      const sel = ctx.getSelection();
      const b = selectionBounds(ctx);
      if (sel.length && b) {
        const h = hitBoxHandle(b, p, ctx.wpp());
        if (h) { mode = h.kind; st = { handle: h, bounds: b, ids: expandIds(ctx, sel), start: p, downS: [e.sx, e.sy] }; return; }
      }
      const hit = hitShape(pickable(ctx), p, tol());
      if (hit) {
        const members = expandIds(ctx, [hit.id]);
        if (e.shift || e.ctrl) {
          const cur = new Set(sel);
          if (members.every((id) => cur.has(id))) members.forEach((id) => cur.delete(id)); else members.forEach((id) => cur.add(id));
          ctx.setSelection([...cur]);
          reset(); return;
        }
        if (!members.every((id) => sel.includes(id)) || sel.length !== members.length) ctx.setSelection(members);
        const ids = expandIds(ctx, ctx.getSelection());
        const bb = selectionBounds(ctx);
        mode = 'pending'; st = { start: p, downS: [e.sx, e.sy], ids, bounds: bb, hit: hit.id, prevSel: sel, alt: e.alt };
        return;
      }
      const selId = !sel.length && ctx.getModelSelection ? ctx.getModelSelection() : null;
      const selRec = selId ? ctx.store.getState().reliefs.find((r) => r.id === selId) : null;
      if (selRec) { // corner handles scale the model about the opposite corner
        const x1 = selRec.x + selRec.cols * selRec.cell; const y1 = selRec.y + selRec.rows * selRec.cell;
        const corner = [[selRec.x, selRec.y], [x1, selRec.y], [x1, y1], [selRec.x, y1]].find(([cx, cy]) => Math.hypot(cx - p.x, cy - p.y) <= 9 * ctx.wpp());
        if (corner) {
          const anchor = { x: corner[0] === selRec.x ? x1 : selRec.x, y: corner[1] === selRec.y ? y1 : selRec.y };
          mode = 'model-scale'; st = { rec: selRec, anchor, d0: Math.hypot(corner[0] - anchor.x, corner[1] - anchor.y), factor: 1, downS: [e.sx, e.sy] };
          return;
        }
      }
      const rel = !e.shift && !e.ctrl && ctx.setModelSelection ? hitRelief(ctx, p) : null;
      if (rel) {
        if (ctx.getModelSelection() !== rel.id) ctx.setModelSelection(rel.id);
        mode = 'model'; st = { start: p, downS: [e.sx, e.sy], rec: rel, moved: false, dx: 0, dy: 0 };
        return;
      }
      mode = 'marquee'; st = { start: p, downS: [e.sx, e.sy], additive: e.shift || e.ctrl, base: sel };
      marquee = { rect: { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, mode: 'window' };
    },
    move(e) {
      snapPt = null;
      if (!mode) return;
      const far = Math.hypot(e.sx - st.downS[0], e.sy - st.downS[1]) > DRAG_PX;
      if (mode === 'model-scale') {
        const a = st.anchor; const f = Math.max(0.01, Math.hypot(e.x - a.x, e.y - a.y) / st.d0); st.factor = f;
        const x0 = a.x + (st.rec.x - a.x) * f; const y0 = a.y + (st.rec.y - a.y) * f; const w = st.rec.cols * st.rec.cell * f; const h = st.rec.rows * st.rec.cell * f;
        ghost = [[{ closed: true, nodes: [{ x: x0, y: y0 }, { x: x0 + w, y: y0 }, { x: x0 + w, y: y0 + h }, { x: x0, y: y0 + h }] }]];
        return;
      }
      if (mode === 'model') {
        if (far) st.moved = true;
        if (st.moved) {
          let dx = e.x - st.start.x; let dy = e.y - st.start.y;
          if (e.shift) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
          const g = ctx.gridSize();
          if (g) { dx = Math.round((st.rec.x + dx) / g) * g - st.rec.x; dy = Math.round((st.rec.y + dy) / g) * g - st.rec.y; }
          st.dx = dx; st.dy = dy;
          const x0 = st.rec.x + dx; const y0 = st.rec.y + dy; const w = st.rec.cols * st.rec.cell; const h = st.rec.rows * st.rec.cell;
          ghost = [[{ closed: true, nodes: [{ x: x0, y: y0 }, { x: x0 + w, y: y0 }, { x: x0 + w, y: y0 + h }, { x: x0, y: y0 + h }] }]];
        }
        return;
      }
      if (mode === 'pending' && far) mode = 'move';
      if (mode === 'move') { boxMatrix = moveMatrix(e); ghost = ghosts(ctx, boxMatrix); }
      else if (mode === 'scale' || mode === 'rotate') { boxMatrix = far ? boxGesture(e) : null; ghost = boxMatrix ? ghosts(ctx, boxMatrix) : []; }
      else if (mode === 'marquee') {
        marquee = { rect: { minX: st.start.x, minY: st.start.y, maxX: e.x, maxY: e.y }, mode: e.x >= st.start.x ? 'window' : 'crossing' };
      }
    },
    up(e) {
      if (!mode) return;
      const m = mode; const s = st; const bm = boxMatrix; const mq = marquee;
      reset();
      if (m === 'model-scale') {
        if (Math.abs(s.factor - 1) > 1e-6) {
          const r = ctx.store.tryDispatch({ type: 'reliefs/update', id: s.rec.id, scale: s.factor, anchor: s.anchor });
          if (!r.ok) ctx.say(r.errors.map((x) => x.message).join('; '), true);
        }
        return;
      }
      if (m === 'model') {
        if (s.moved && (s.dx !== 0 || s.dy !== 0)) {
          const r = ctx.store.tryDispatch({ type: 'reliefs/update', id: s.rec.id, x: s.rec.x + s.dx, y: s.rec.y + s.dy });
          if (!r.ok) ctx.say(r.errors.map((x) => x.message).join('; '), true);
        }
        return;
      }
      if (m === 'pending' && s.alt) { // Alt+click: the next shape below, under the cursor
        const under = hitShapesAll(pickable(ctx), s.start, tol());
        const at = under.findIndex((x) => s.prevSel.includes(x.id));
        const next = under[at < 0 ? 0 : (at + 1) % under.length];
        if (next) { ctx.setSelection(expandIds(ctx, [next.id])); ctx.say(`Selected "${next.name}"${under.length > 1 ? ` (${(at < 0 ? 0 : (at + 1) % under.length) + 1} of ${under.length} under the cursor; Alt+click again for the next)` : ''}.`); }
        return;
      }
      if (m === 'move' || m === 'scale' || m === 'rotate') { if (bm) applyToSelection(ctx, bm, e.alt && m === 'move'); return; }
      if (m === 'marquee') {
        const far = Math.hypot(e.sx - s.downS[0], e.sy - s.downS[1]) > DRAG_PX;
        if (!far) { if (!s.additive) ctx.setSelection([]); return; }
        const ids = marqueeSelect(pickable(ctx), mq.rect, mq.mode);
        const all = expandIds(ctx, ids);
        ctx.setSelection(s.additive ? [...new Set([...s.base, ...all])] : all);
      }
    },
    dblclick(e) {
      const hit = hitShape(pickable(ctx), { x: e.x, y: e.y }, tol());
      if (!hit) return;
      if (hit.kind === 'text') { ctx.requestText({ shapeId: hit.id }); return; }
      ctx.setSelection([hit.id]);
      ctx.setTool('node');
    },
    key(e) {
      if (e.key === 'Escape' && mode) { reset(); return true; }
      const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
      if (dir && !ctx.getSelection().length && ctx.getModelSelection && ctx.getModelSelection()) {
        const rec = ctx.store.getState().reliefs.find((r) => r.id === ctx.getModelSelection());
        if (!rec) return false;
        const step = (ctx.gridSize() || ctx.wpp()) * (e.shift ? 10 : 1);
        const r = ctx.store.tryDispatch({ type: 'reliefs/update', id: rec.id, x: rec.x + dir[0] * step, y: rec.y + dir[1] * step }, { coalesceKey: `nudge-model:${rec.id}` });
        if (!r.ok) ctx.say(r.errors.map((x) => x.message).join('; '), true);
        return true;
      }
      if (!dir || !ctx.getSelection().length) return false;
      const step = (ctx.gridSize() || ctx.wpp()) * (e.shift ? 10 : 1);
      const ids = expandIds(ctx, ctx.getSelection());
      run(ctx, { type: 'shapes/transform', ids, matrix: translate(dir[0] * step, dir[1] * step) }, { coalesceKey: `nudge:${ids.join(',')}` });
      return true;
    },
    cancel: reset,
    preview() {
      const b = !mode || mode === 'marquee' ? selectionBounds(ctx) : null;
      return { ghost, marquee, snap: snapPt, box: ctx.getSelection().length ? (b || (st && st.bounds) || selectionBounds(ctx)) : null };
    },
  });
}

/** Node editing for one shape. Text shapes are converted to curves on the first edit. */
export function nodeTool(ctx) {
  let sel = []; // [{sp, i}]
  let drag = null; let work = null; let snapPt = null; let marquee = null;
  const target = () => {
    const ids = ctx.getSelection();
    return ids.length ? shapesOf(ctx).find((s) => s.id === ids[0]) || null : null;
  };
  const same = (a, b) => a.sp === b.sp && a.i === b.i;
  const valid = (s) => { sel = sel.filter((r) => s.subpaths[r.sp] && s.subpaths[r.sp].nodes[r.i]); };
  const tol = () => 7 * ctx.wpp();
  const commit = (s, subpaths, msg) => {
    if (!run(ctx, { type: 'shapes/setPath', id: s.id, subpaths })) return false;
    if (s.kind === 'text') ctx.say('Text converted to curves so its nodes can be edited.');
    else if (msg) ctx.say(msg);
    return true;
  };
  const current = () => work || (target() && target().subpaths);

  const api = wrap({ id: 'node', label: 'Node edit', hint: 'Click a node, drag nodes or handles, double-click a segment to add a node, double-click a node to toggle smooth/corner, Delete removes nodes.' }, {
    get selectedNodes() { const s = target(); if (s) valid(s); return sel.slice(); },
    get active() { return drag !== null; },
    down(e) {
      const s = target();
      const p = { x: e.x, y: e.y };
      if (!s) {
        const hit = hitShape(pickable(ctx), p, tol());
        if (hit) { ctx.setSelection([hit.id]); sel = []; }
        else { drag = { kind: 'marquee', start: p, downS: [e.sx, e.sy], shift: e.shift }; marquee = { rect: { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, mode: 'crossing' }; }
        return;
      }
      valid(s);
      const sp = s.subpaths;
      const hh = hitHandle(sp, sel, p, tol());
      if (hh) { drag = { kind: 'handle', ref: hh, which: hh.which, orig: sp, downS: [e.sx, e.sy] }; return; }
      const hn = hitNode(sp, p, tol());
      if (hn) {
        if (e.shift) sel = sel.some((r) => same(r, hn)) ? sel.filter((r) => !same(r, hn)) : [...sel, hn];
        else if (!sel.some((r) => same(r, hn))) sel = [hn];
        drag = { kind: 'nodes', orig: sp, start: p, primary: { x: sp[hn.sp].nodes[hn.i].x, y: sp[hn.sp].nodes[hn.i].y }, downS: [e.sx, e.sy], refs: sel.slice() };
        return;
      }
      const other = hitShape(pickable(ctx), p, tol());
      if (other && other.id !== s.id && !hitSegment(sp, p, tol())) { ctx.setSelection([other.id]); sel = []; return; }
      drag = { kind: 'marquee', start: p, downS: [e.sx, e.sy], shift: e.shift, base: e.shift ? sel.slice() : [] };
      marquee = { rect: { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, mode: 'crossing' };
    },
    move(e) {
      snapPt = null;
      if (!drag) return;
      const far = Math.hypot(e.sx - drag.downS[0], e.sy - drag.downS[1]) > DRAG_PX;
      if (!far && drag.kind !== 'marquee') return;
      if (drag.kind === 'nodes') {
        const t = ctx.snap({ x: drag.primary.x + (e.x - drag.start.x), y: drag.primary.y + (e.y - drag.start.y) }, { skip: new Set(ctx.getSelection()) });
        snapPt = t.kind ? t : null;
        work = pe.moveNodes(drag.orig, drag.refs, t.x - drag.primary.x, t.y - drag.primary.y);
      } else if (drag.kind === 'handle') {
        const t = ctx.snap({ x: e.x, y: e.y }, { skip: new Set(ctx.getSelection()) });
        work = pe.moveHandle(drag.orig, drag.ref, drag.which, t.x, t.y, { independent: e.alt });
      } else if (drag.kind === 'marquee') {
        marquee = { rect: { minX: drag.start.x, minY: drag.start.y, maxX: e.x, maxY: e.y }, mode: 'crossing' };
      }
    },
    up(e) {
      if (!drag) return;
      const d = drag; const w = work; const mq = marquee;
      drag = null; work = null; marquee = null;
      const s = target();
      if (!s) return;
      if ((d.kind === 'nodes' || d.kind === 'handle') && w) { commit(s, w); return; }
      if (d.kind === 'marquee') {
        const far = Math.hypot(e.sx - d.downS[0], e.sy - d.downS[1]) > DRAG_PX;
        if (!far) { if (!d.shift) sel = []; return; }
        const r = { minX: Math.min(mq.rect.minX, mq.rect.maxX), maxX: Math.max(mq.rect.minX, mq.rect.maxX), minY: Math.min(mq.rect.minY, mq.rect.maxY), maxY: Math.max(mq.rect.minY, mq.rect.maxY) };
        const found = [];
        s.subpaths.forEach((sp, a) => sp.nodes.forEach((n, i) => { if (n.x >= r.minX && n.x <= r.maxX && n.y >= r.minY && n.y <= r.maxY) found.push({ sp: a, i }); }));
        sel = d.shift ? [...(d.base || []), ...found.filter((f) => !(d.base || []).some((b) => same(b, f)))] : found;
      }
    },
    dblclick(e) {
      const s = target();
      if (!s) return;
      const p = { x: e.x, y: e.y };
      const hn = hitNode(s.subpaths, p, tol());
      if (hn) {
        const n = s.subpaths[hn.sp].nodes[hn.i];
        sel = [hn];
        commit(s, pe.setNodeType(s.subpaths, [hn], n.type === 'smooth' || n.type === 'symmetric' ? 'cusp' : 'smooth'));
        return;
      }
      const hs = hitSegment(s.subpaths, p, tol());
      if (hs) {
        const r = pe.insertNode(s.subpaths, hs.sp, hs.seg, hs.t);
        if (commit(s, r.subpaths, 'Node added.')) sel = [{ sp: hs.sp, i: r.index }];
      }
    },
    key(e) {
      const s = target();
      if (!s) return false;
      valid(s);
      if (e.key === 'Escape' && drag) { drag = null; work = null; marquee = null; return true; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel.length) { api.apply('delete'); return true; }
      if (e.key.toLowerCase() === 'a' && e.ctrl) { sel = s.subpaths.flatMap((sp, a) => sp.nodes.map((_, i) => ({ sp: a, i }))); return true; }
      const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
      if (dir && sel.length) {
        const step = (ctx.gridSize() || ctx.wpp()) * (e.shift ? 10 : 1);
        run(ctx, { type: 'shapes/setPath', id: s.id, subpaths: pe.moveNodes(s.subpaths, sel, dir[0] * step, dir[1] * step) }, { coalesceKey: `nodenudge:${s.id}` });
        return true;
      }
      return false;
    },
    /** Toolbar/keyboard operations on the current node selection. Returns true when the shape changed. */
    apply(op) {
      const s = target();
      if (!s) { ctx.say('Select a shape first.', true); return false; }
      valid(s);
      let sp = s.subpaths;
      try {
        if (op === 'join') {
          const r = pe.joinOpenSubpaths(sp, 4 * ctx.wpp() + minLen(ctx));
          if (!r.joined) { ctx.say('No open path ends are close enough to join.', true); return false; }
          sel = []; return commit(s, r.subpaths, 'Paths joined.');
        }
        if (!sel.length) { ctx.say('Select one or more nodes first.', true); return false; }
        if (op === 'delete') {
          const out = pe.deleteNodes(sp, sel); sel = [];
          if (!out.length) { ctx.say('That would delete the whole shape; use Delete in the select tool.', true); return false; }
          return commit(s, out);
        }
        if (op === 'cusp' || op === 'smooth' || op === 'symmetric') return commit(s, pe.setNodeType(sp, sel, op));
        if (op === 'line' || op === 'curve') {
          const segs = [];
          const both = (a, i, j) => sel.some((r) => r.sp === a && r.i === i) && sel.some((r) => r.sp === a && r.i === j);
          sp.forEach((p, a) => {
            const n = p.nodes.length; const count = p.closed ? n : n - 1;
            for (let i = 0; i < count; i++) if (both(a, i, (i + 1) % n)) segs.push([a, i]);
          });
          if (!segs.length) {
            for (const r of sel) { const p = sp[r.sp]; const n = p.nodes.length; const count = p.closed ? n : n - 1; if (r.i < count) segs.push([r.sp, r.i]); if (p.closed ? true : r.i > 0) segs.push([r.sp, (r.i - 1 + n) % n]); }
          }
          for (const [a, i] of segs) sp = pe.setSegmentType(sp, a, i, op);
          return commit(s, sp);
        }
        if (op === 'close') {
          const idx = [...new Set(sel.map((r) => r.sp))].filter((a) => !sp[a].closed);
          if (!idx.length) { ctx.say('The selected paths are already closed.', true); return false; }
          for (const a of idx) sp = pe.closeSubpath(sp, a);
          return commit(s, sp, 'Path closed.');
        }
        if (op === 'break') {
          const r = sel[0]; const out = pe.breakAtNode(sp, r.sp, r.i); sel = []; return commit(s, out, 'Path opened at the node.');
        }
        if (op === 'reverse') { for (const a of new Set(sel.map((r) => r.sp))) sp = pe.reverseSubpath(sp, a); return commit(s, sp); }
      } catch (err) { ctx.say(err.message, true); return false; }
      ctx.say(`Unknown node operation "${op}".`, true);
      return false;
    },
    cancel() { drag = null; work = null; marquee = null; },
    preview() {
      const s = target();
      if (!s) return { snap: snapPt, marquee };
      valid(s);
      return { nodeEdit: { subpaths: current(), selected: sel.slice(), id: s.id }, marquee, snap: snapPt };
    },
  });
  return api;
}
