/** "Break apart" command shared by the Shapes and Arrange panels: one undoable step that splits each selected shape into its outlines. */
import { breakApart } from '../design/break-apart.js';
import { makeTolerance } from '../geometry/tolerance.js';

/**
 * @param store the project store
 * @param ids shape ids to split (groups already expanded by the caller if wanted)
 * @param say (text, bad) status reporter
 * @param setSelection selects the new pieces
 * @returns true when something was split
 */
export function breakApartSelection({ store, ids, say, setSelection }) {
  if (!ids.length) { say('Select something first.', true); return false; }
  const state = store.getState(); const tol = makeTolerance(state.job.units).arcTolerance; const want = new Set(ids);
  const remove = []; const add = [];
  for (const s of state.shapes) {
    if (!want.has(s.id)) continue;
    const parts = breakApart(s.subpaths, tol); if (parts.length < 2) continue;
    remove.push(s.id);
    parts.forEach((subpaths, i) => add.push({ name: `${s.name} ${i + 1}`.slice(0, 150), kind: 'path', fill: s.fill, group: null, subpaths }));
  }
  if (!remove.length) { say('Nothing to break apart: each selected object is already a single outline (with its holes).', true); return false; }
  const gone = new Set(remove); const ops = state.operations.filter((o) => o.shapeIds.some((id) => gone.has(id)));
  if (ops.length && !window.confirm(`Breaking apart removes the original object(s) from ${ops.length} operation(s): ${ops.map((o) => o.name).join(', ')}. Add the new pieces to the operations again afterwards. Continue?`)) return false;
  const n = state.shapes.length - remove.length;
  const r = store.tryDispatch({ type: 'shapes/replace', remove, add });
  if (!r.ok) { say(r.errors.map((e) => `${e.field}: ${e.message}`).join('; '), true); return false; }
  setSelection(store.getState().shapes.slice(n).map((s) => s.id));
  say(`Broke ${remove.length === 1 ? 'the object' : `${remove.length} objects`} into ${add.length} pieces. Click a piece to select it on its own.`);
  return true;
}
