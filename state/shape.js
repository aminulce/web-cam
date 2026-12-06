/**
 * Shape model (schema v3).
 *
 * shape = {
 *   id, name,
 *   kind: 'path' | 'text',
 *   fill: 'evenodd' | 'nonzero',
 *   group: null | 'g<N>',
 *   hidden?: true, locked?: true                         <- layer control: hidden shapes are not drawn, hidden or locked ones are not picked
 *   subpaths: [{closed, nodes:[{x,y,a?,b?,type?}]}]      <- the editable source of truth
 *   text?: { content, font, size, spacing, matrix }       <- only for kind 'text' (matrix places the layout in the job)
 *   rings: [[{x,y}]]                                      <- derived: flattened closed outlines (used by booleans and toolpaths)
 *   strokes: [[{x,y}]]                                    <- derived: flattened open paths
 * }
 */
import { INPUT_LIMIT, makeTolerance } from '../geometry/tolerance.js';
import { normalize } from '../geometry/index.js';
import { flattenSubpath, transformSubpaths, NODE_TYPES } from '../design/flatten.js';
import { isFiniteMatrix, mul } from '../design/matrix.js';

export const KINDS = Object.freeze(['path', 'text']);
export const FILLS = Object.freeze(['evenodd', 'nonzero']);
export const MAX_SUBPATHS = 10000;
export const MAX_NODES = 500000;
export const MAX_TEXT = 1000;
export const GROUP_RE = /^g(\d+)$/;

const SCALE = { mm: 1000, in: 25400 };
export const coordLimit = (units) => INPUT_LIMIT / SCALE[units];
const own = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const pt = (p, limit) => own(p) && finite(p.x) && finite(p.y) && Math.abs(p.x) <= limit && Math.abs(p.y) <= limit;

/** Push {field,message} errors for a subpath list. */
export function validateSubpaths(subpaths, path, limit, errors) {
  if (!Array.isArray(subpaths)) return errors.push({ field: path, message: 'must be an array of subpaths' });
  if (subpaths.length === 0) return errors.push({ field: path, message: 'must contain at least one subpath' });
  if (subpaths.length > MAX_SUBPATHS) return errors.push({ field: path, message: `has too many subpaths (max ${MAX_SUBPATHS})` });
  subpaths.forEach((sp, s) => {
    const p = `${path}[${s}]`;
    if (!own(sp) || typeof sp.closed !== 'boolean' || !Array.isArray(sp.nodes)) return errors.push({ field: p, message: 'must be {closed, nodes[]}' });
    if (sp.nodes.length < 2) return errors.push({ field: p, message: 'needs at least 2 nodes' });
    if (sp.nodes.length > MAX_NODES) return errors.push({ field: p, message: 'has too many nodes' });
    if (sp.closed && sp.nodes.length < 3 && !sp.nodes.some((n) => own(n) && (n.a || n.b))) return errors.push({ field: p, message: 'a closed path needs at least 3 nodes' });
    for (let i = 0; i < sp.nodes.length; i++) {
      const n = sp.nodes[i];
      const np = `${p}.nodes[${i}]`;
      if (!pt(n, limit)) { errors.push({ field: np, message: `must be {x,y} with finite numbers within +/-${Math.floor(limit)}` }); return null; }
      for (const h of ['a', 'b']) {
        if (n[h] !== undefined && !pt(n[h], limit)) { errors.push({ field: `${np}.${h}`, message: 'handle must be {x,y} with finite numbers in range' }); return null; }
      }
      if (n.type !== undefined && !NODE_TYPES.includes(n.type)) { errors.push({ field: `${np}.type`, message: `must be one of ${NODE_TYPES.join(', ')}` }); return null; }
    }
    return null;
  });
  return null;
}

export function validateTextMeta(t, path, limit, errors) {
  if (!own(t)) return errors.push({ field: path, message: 'must be an object' });
  if (typeof t.content !== 'string' || t.content.length === 0 || t.content.length > MAX_TEXT) errors.push({ field: `${path}.content`, message: `must be text of 1-${MAX_TEXT} characters` });
  if (typeof t.font !== 'string' || !/^[A-Za-z0-9_ .-]{1,64}$/.test(t.font)) errors.push({ field: `${path}.font`, message: 'must be a font name' });
  if (!finite(t.size) || !(t.size > 0) || t.size > limit) errors.push({ field: `${path}.size`, message: 'must be a positive number' });
  if (!finite(t.spacing) || Math.abs(t.spacing) > limit) errors.push({ field: `${path}.spacing`, message: 'must be a finite number' });
  if (!isFiniteMatrix(t.matrix)) errors.push({ field: `${path}.matrix`, message: 'must be six finite numbers' });
  return null;
}

/** Validate the editable part of a shape definition (not id/name). */
export function validateShapeDef(s, path, limit, errors) {
  if (s.kind !== undefined && !KINDS.includes(s.kind)) errors.push({ field: `${path}.kind`, message: `must be one of ${KINDS.join(', ')}` });
  if (s.fill !== undefined && !FILLS.includes(s.fill)) errors.push({ field: `${path}.fill`, message: `must be one of ${FILLS.join(', ')}` });
  if (s.group !== undefined && s.group !== null && !(typeof s.group === 'string' && GROUP_RE.test(s.group))) errors.push({ field: `${path}.group`, message: 'must be null or a group id like g12' });
  for (const f of ['hidden', 'locked']) if (s[f] !== undefined && typeof s[f] !== 'boolean') errors.push({ field: `${path}.${f}`, message: 'must be true or false' });
  validateSubpaths(s.subpaths, `${path}.subpaths`, limit, errors);
  if (s.kind === 'text') validateTextMeta(s.text, `${path}.text`, limit, errors);
  else if (s.text !== undefined) errors.push({ field: `${path}.text`, message: 'only text shapes carry text settings' });
}

/** Closed polygons (rings) -> line-only subpaths. */
export const subpathsFromRings = (rings) => rings.map((r) => ({ closed: true, nodes: r.map((p) => ({ x: p.x + 0, y: p.y + 0 })) }));

/** Flatten subpaths into closed rings and open strokes. */
export function deriveGeometry(subpaths, fill, units) {
  const tol = makeTolerance(units).arcTolerance;
  let rings = [];
  const strokes = [];
  for (const sp of subpaths) {
    const pts = flattenSubpath(sp, tol);
    if (sp.closed) { if (pts.length >= 3) rings.push(pts); } else if (pts.length >= 2) strokes.push(pts);
  }
  if (fill === 'nonzero' && rings.length) rings = normalize(rings, { fillRule: 'nonzero', units });
  return { rings, strokes };
}

const cleanNode = (n) => {
  const o = { x: n.x + 0, y: n.y + 0 };
  if (n.a) o.a = { x: n.a.x + 0, y: n.a.y + 0 };
  if (n.b) o.b = { x: n.b.x + 0, y: n.b.y + 0 };
  if (n.type) o.type = n.type;
  return o;
};

/** Build a complete shape (clean copy + derived geometry). Input must already be validated. */
export function buildShape(def, units) {
  const subpaths = def.subpaths.map((sp) => ({ closed: sp.closed, nodes: sp.nodes.map(cleanNode) }));
  const kind = def.kind || 'path';
  const fill = def.fill || (kind === 'text' ? 'nonzero' : 'evenodd');
  const shape = { id: def.id, name: def.name, kind, fill, group: def.group ?? null, subpaths };
  if (def.hidden === true) shape.hidden = true;
  if (def.locked === true) shape.locked = true;
  if (kind === 'text') shape.text = { content: def.text.content, font: def.text.font, size: def.text.size + 0, spacing: def.text.spacing + 0, matrix: def.text.matrix.map((v) => v + 0) };
  const { rings, strokes } = deriveGeometry(subpaths, fill, units);
  shape.rings = rings;
  shape.strokes = strokes;
  return shape;
}

/** Same shape with a matrix applied to its subpaths (and its text placement). */
export function transformShape(shape, m, units) {
  const def = { ...shape, subpaths: transformSubpaths(m, shape.subpaths) };
  if (shape.text) def.text = { ...shape.text, matrix: mul(m, shape.text.matrix) };
  return buildShape(def, units);
}

/** Convert every length in a shape (unit switch). */
export function convertShape(shape, f, toUnits) {
  const fp = (p) => ({ x: f(p.x), y: f(p.y) });
  const def = {
    ...shape,
    subpaths: shape.subpaths.map((sp) => ({
      closed: sp.closed,
      nodes: sp.nodes.map((n) => ({ ...fp(n), ...(n.a ? { a: fp(n.a) } : {}), ...(n.b ? { b: fp(n.b) } : {}), ...(n.type ? { type: n.type } : {}) })),
    })),
  };
  if (shape.text) {
    const m = shape.text.matrix;
    def.text = { ...shape.text, size: f(shape.text.size), spacing: f(shape.text.spacing), matrix: [m[0], m[1], m[2], m[3], f(m[4]), f(m[5])] };
  }
  return buildShape(def, toUnits);
}
