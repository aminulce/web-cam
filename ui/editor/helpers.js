/** Shared helpers for the DOM-free editor tools. `ctx` is documented in ui/editor/index.js. */
import { shapeBounds, unionBounds } from '../../design/hit.js';
import { acceptValue } from '../../design/dyninput.js';
import { gestureDimensions } from '../../design/dimensions.js';

export const DRAG_PX = 4;

/** Smallest meaningful length for the current units (1 micron). */
export const minLen = (ctx) => (ctx.store.getState().job.units === 'in' ? 0.00004 : 0.001);

export const shapesOf = (ctx) => ctx.store.getState().shapes;
/** Shapes the mouse can pick: not hidden, not locked (layer control). */
export const pickable = (ctx) => ctx.store.getState().shapes.filter((s) => !s.hidden && !s.locked);

/** Ids plus every member of any group they belong to, in drawing order. */
export function expandIds(ctx, ids) {
  const shapes = shapesOf(ctx);
  const sel = new Set(ids);
  const groups = new Set(shapes.filter((s) => sel.has(s.id) && s.group).map((s) => s.group));
  return shapes.filter((s) => sel.has(s.id) || (s.group && groups.has(s.group))).map((s) => s.id);
}

export function selectedShapes(ctx) {
  const sel = new Set(ctx.getSelection());
  return shapesOf(ctx).filter((s) => sel.has(s.id));
}

export function selectionBounds(ctx) {
  return unionBounds(selectedShapes(ctx).map(shapeBounds));
}

/** Dispatch through the store; on a validation failure report it and return false. */
export function run(ctx, action, opts) {
  const r = ctx.store.tryDispatch(action, opts);
  if (!r.ok) { ctx.say(r.errors.map((e) => `${e.field}: ${e.message}`).join('; '), true); return false; }
  return true;
}

export function uniqueName(ctx, base) {
  const re = new RegExp(`^${base} (\\d+)$`);
  let max = 0;
  for (const s of shapesOf(ctx)) { const m = re.exec(s.name || ''); if (m) max = Math.max(max, +m[1]); }
  return `${base} ${max + 1}`;
}

/** Add one shape from subpaths, select it, and report. Returns the new id or null. */
export function commitShape(ctx, baseName, subpaths, extra = {}) {
  const before = shapesOf(ctx).length;
  if (!run(ctx, { type: 'shapes/add', shape: { name: uniqueName(ctx, baseName), kind: 'path', subpaths, ...extra } })) return null;
  const shapes = shapesOf(ctx);
  const id = shapes[shapes.length - 1].id;
  if (shapes.length === before) return null;
  ctx.setSelection([id]);
  return id;
}

export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export const screenDist = (e, s) => Math.hypot(e.sx - s[0], e.sy - s[1]);

/**
 * Two-point gesture used by most tools: press-drag-release, or click then click.
 *   pt(e, base)        -> constrained/snapped point
 *   preview(base, cur, e, typed) -> preview object
 *   commit(base, cur, e, typed)  -> false to keep the gesture open
 * Optional dynamic input (typing exact values): `dyn = { fields:[{id,label,kind:'length'|'angle', measure(base,cur,e)}], solve(base, raw, typed, e), conflicts:{id:[ids]} }`.
 * Typed values override what the pointer says, and keep overriding it while the pointer moves (the pointer then only supplies the rest).
 */
export function twoPoint(ctx, { pt, preview, commit, before = () => true, dyn = null }) {
  let base = null; let raw = null; let downS = null; let fresh = false; let snap = null; let lastE = {}; let typed = {};
  const hasTyped = () => Object.keys(typed).length > 0;
  const eff = () => (base && raw && dyn && hasTyped() ? dyn.solve(base, raw, typed, lastE) : raw);
  const reset = () => { base = null; raw = null; downS = null; fresh = false; typed = {}; };
  const finishWith = (e) => { if (commit(base, eff(), e, typed) !== false) reset(); };
  const api = {
    get active() { return base !== null; },
    down(e) {
      lastE = e;
      if (!base) {
        if (!before(e)) return;
        base = pt(e, null); raw = base; downS = [e.sx, e.sy]; fresh = true; snap = base; typed = {};
      } else { raw = pt(e, base); finishWith(e); }
    },
    move(e) {
      lastE = e;
      if (base) { raw = pt(e, base); snap = eff(); } else snap = ctx.snap({ x: e.x, y: e.y }, { skip: null });
    },
    up(e) {
      lastE = e;
      if (base && fresh && screenDist(e, downS) > DRAG_PX) { raw = pt(e, base); finishWith(e); }
      fresh = false;
    },
    cancel: reset,
    preview() {
      if (!base) return { snap };
      const cur = eff(); const p = preview(base, cur, lastE, typed);
      return { ...p, snap, ...(dyn && dyn.dimKind ? { dims: gestureDimensions(dyn.dimKind, base, cur, ctx.store.getState().job.units, { centered: !!lastE.alt }) } : {}) };
    },
  };
  if (dyn) {
    api.dyn = {
      fields() {
        if (!base) return null;
        const cur = eff();
        return dyn.fields.map((f) => ({ id: f.id, label: f.label, kind: f.kind, value: f.measure(base, cur, lastE, typed), locked: typed[f.id] !== undefined }));
      },
      anchor() { return base ? { base, cur: eff() } : null; },
      lock(id, value) {
        const f = dyn.fields.find((x) => x.id === id); if (!f || !base) return false;
        if (value === null || value === undefined) { delete typed[id]; return true; }
        const ok = acceptValue(f.kind, value); if (ok === null) return false;
        for (const c of (dyn.conflicts && dyn.conflicts[id]) || []) delete typed[c];
        typed[id] = ok; return true;
      },
      accept() { if (!base) return false; const e = lastE; const c = commit(base, eff(), e, typed); if (c !== false) { reset(); return true; } return false; },
      get locked() { return hasTyped(); },
    };
  }
  return api;
}
