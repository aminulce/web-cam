/**
 * V-carve inlay (as in Aspire / VCarve): the same artwork is carved twice with the same V-bit.
 *
 *   pocket (female)  V-carve of the shapes, flat bottom at `pocketDepth`
 *   plug (male)      the shapes mirrored, V-carved from the outside (a frame with the artwork as a hole) with a start depth
 *                    of pocketDepth - gap and a flat depth of `plugHeight` below that
 *
 * Turned over, the plug's walls are the pocket's walls: it goes in until its face is `gap` above the pocket floor (room
 * for glue), and the plug board stays `plugHeight` above the pocket board; that is cut or sanded off after gluing.
 * Pure: buildInlay returns the store actions to dispatch (one batch, one undo step).
 */
import { halfAngleTan } from '../toolpaths/tool.js';

export function inlayDefaults(units) {
  const mm = units !== 'in';
  return mm
    ? { pocketDepth: 4, gap: 0.5, plugHeight: 1.5, margin: 6, spacing: 10 }
    : { pocketDepth: 0.16, gap: 0.02, plugHeight: 0.06, margin: 0.25, spacing: 0.4 };
}

function bounds(rings) {
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const r of rings) for (const p of r) { if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x; if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y; }
  return { minX, minY, maxX, maxY };
}

/**
 * @param state      the project state
 * @param shapeIds   the artwork (closed shapes)
 * @param o          {toolId (V-bit), pocketDepth, gap, plugHeight, margin, spacing, clearToolId? (end mill for the flat areas)}
 * @returns {{actions: object[], warnings: string[], ids: {pocket, plug, plugShape}}}
 */
export function buildInlay(state, shapeIds, o) {
  const shapes = shapeIds.map((id) => state.shapes.find((s) => s.id === id)).filter((s) => s && s.rings && s.rings.length);
  if (!shapes.length) throw new Error('Select one or more closed shapes for the inlay first.');
  const tool = state.tools.find((t) => t.id === o.toolId);
  if (!tool || tool.type !== 'vbit') throw new Error('An inlay is carved with a V-bit: choose one.');
  if (!(o.pocketDepth > 0)) throw new Error('The pocket depth must be more than zero.');
  if (!(o.gap >= 0 && o.gap < o.pocketDepth)) throw new Error('The glue gap must be less than the pocket depth.');
  if (!(o.plugHeight > 0)) throw new Error('The plug must stand above the pocket board by more than zero.');
  const units = state.job.units; const warnings = [];
  const start = o.pocketDepth - o.gap;
  const t = halfAngleTan(tool);
  const reach = (tool.diameter / 2) / t;
  if (o.pocketDepth > reach + 1e-9) warnings.push(`The ${tool.name} only reaches ${+reach.toFixed(3)} ${units} deep: the pocket will be shallower than asked.`);
  if (start + o.plugHeight > reach + 1e-9) warnings.push(`The plug needs the ${tool.name} to reach ${+(start + o.plugHeight).toFixed(3)} ${units} deep, but it only reaches ${+reach.toFixed(3)} ${units}: lower the plug height or use a bigger or wider bit.`);
  if (start + o.plugHeight > state.job.material.thickness) warnings.push(`The plug is carved ${+(start + o.plugHeight).toFixed(3)} ${units} deep, more than the material is thick.`);

  // the plug: the artwork mirrored left-right, to the right of it, inside a frame wide enough for the bit
  const rings = shapes.flatMap((s) => s.rings);
  const b = bounds(rings);
  const margin = Math.max(o.margin, (start + o.plugHeight) * t + (tool.tip || 0) + (units === 'in' ? 0.04 : 1));
  const dx = b.maxX + o.spacing + margin; // mirrored x' = (minX + maxX) - x, then moved so the frame starts `spacing` right of the artwork
  const mirrored = rings.map((r) => r.slice().reverse().map((p) => ({ x: b.maxX - p.x + dx, y: p.y })));
  const fx0 = dx - margin; const fx1 = dx + (b.maxX - b.minX) + margin; const fy0 = b.minY - margin; const fy1 = b.maxY + margin;
  const frame = [{ x: fx0, y: fy0 }, { x: fx1, y: fy0 }, { x: fx1, y: fy1 }, { x: fx0, y: fy1 }];
  const m = state.job.material;
  if (fx1 > m.width || fy0 < 0 || fy1 > m.height) warnings.push('The plug lies (partly) outside the material: it is usually cut from a second board. Move it, or set that board up as the job, before cutting it.');

  let next = state.nextId;
  const plugShape = `s${next++}`;
  const actions = [{ type: 'shapes/add', shape: { name: 'Inlay plug (mirrored)', rings: [frame, ...mirrored] } }];
  const clear = o.clearToolId ? state.tools.find((x) => x.id === o.clearToolId) : null;
  const pocketParams = { depth: o.pocketDepth, flatDepth: o.pocketDepth, startDepth: 0, clearFlat: true };
  const plugParams = { depth: o.plugHeight, flatDepth: o.plugHeight, startDepth: +start.toFixed(6), clearFlat: true };
  const ids = { plugShape };
  const add = (name, shapeIdList, params, key) => {
    let id = `o${next++}`;
    if (clear) { // the clearing pass first, then the V-carve
      actions.push({ type: 'ops/add', op: { type: 'vcarve', name, shapeIds: shapeIdList, toolId: tool.id, params } });
      const vid = id; id = `o${next++}`;
      actions.push({ type: 'ops/add', op: { type: 'pocket', name: `Clearing for ${name}`, shapeIds: shapeIdList, toolId: clear.id, before: vid, params: { vcarveFrom: vid } } });
      ids[key] = vid; return;
    }
    actions.push({ type: 'ops/add', op: { type: 'vcarve', name, shapeIds: shapeIdList, toolId: tool.id, params } });
    ids[key] = id;
  };
  add('Inlay pocket', shapes.map((s) => s.id), pocketParams, 'pocket');
  add('Inlay plug', [plugShape], plugParams, 'plug');
  return { actions, warnings, ids };
}
