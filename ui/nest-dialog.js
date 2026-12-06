/** "Nest": pack the selected parts (or all) onto the material, optionally with copies, as one undoable step. */
import { el } from './dom.js';
import { nestShapes } from '../design/nest.js';
import { reduce } from '../state/reducers.js';
import { parseNumberInput } from '../state/job.js';
import { errorText } from './fields.js';

/** The spacing to suggest: the biggest end mill the project uses (it has to fit between parts), plus a little. */
export function suggestedSpacing(state) {
  const u = state.job.units;
  const used = new Set(state.operations.map((o) => o.toolId));
  const mills = state.tools.filter((t) => t.type !== 'vbit' && t.type !== 'drill');
  const pool = mills.filter((t) => used.has(t.id)).length ? mills.filter((t) => used.has(t.id)) : mills;
  const d = pool.length ? Math.max(...pool.map((t) => t.diameter)) : (u === 'in' ? 0.25 : 6);
  return +(d + (u === 'in' ? 0.04 : 1)).toFixed(u === 'in' ? 3 : 2);
}

/**
 * Build the actions: copies (and their operations), then one move per part.
 * @returns {{actions, result, copies}}
 */
export function planNesting(state, ids, { copies = 1, ...opts }) {
  const actions = [];
  let work = state; let all = ids.slice();
  if (copies > 1) {
    // copies of every selected shape (groups stay groups), added to the operations that cut the originals
    const before = new Set(state.shapes.map((s) => s.id));
    const copy = { type: 'shapes/copy', items: Array.from({ length: copies - 1 }, () => ({ ids })) };
    work = reduce(work, copy); actions.push(copy);
    const added = work.shapes.filter((s) => !before.has(s.id));
    // the copy of shape k of the selection (in drawing order) is added[k + n * round]
    const order = state.shapes.filter((s) => ids.includes(s.id)).map((s) => s.id);
    const twin = new Map(order.map((id) => [id, []]));
    added.forEach((s, i) => twin.get(order[i % order.length]).push(s.id));
    for (const op of state.operations) {
      const extra = op.shapeIds.flatMap((id) => twin.get(id) || []);
      if (extra.length) { const a = { type: 'ops/update', id: op.id, patch: { shapeIds: [...op.shapeIds, ...extra] } }; work = reduce(work, a); actions.push(a); }
    }
    all = [...ids, ...added.map((s) => s.id)];
  }
  const result = nestShapes(work, all, opts);
  if (result.items.length) actions.push({ type: 'shapes/transformEach', items: result.items });
  return { actions, result, ids: all };
}

export function openNestDialog({ store, getSelection, setSelection, say, fit = () => {} }) {
  const s0 = store.getState(); const u = s0.job.units;
  const sel = getSelection();
  const visible = s0.shapes.filter((s) => !s.hidden && !s.locked);
  const target = sel.length ? sel : visible.map((s) => s.id);
  if (!target.length) { say('Nothing to nest: draw or import some parts first.', true); return null; }
  const sp = suggestedSpacing(s0);
  const num = (id, label, value, hint) => {
    const input = el('input', { id, type: 'text', inputmode: 'decimal', value: String(value), style: 'width:6rem', 'data-role': id });
    return { input, row: el('div', { class: 'row' }, el('label', { for: id, text: label }), input, el('span', { class: 'hint', text: hint })) };
  };
  const spacing = num('nest-spacing', 'Spacing between parts', sp, ` ${u} (at least the cutter diameter)`);
  const margin = num('nest-margin', 'Margin from the edge', sp, ` ${u}`);
  const copies = num('nest-copies', 'Copies of each part', 1, ' (more copies are added to the same operations)');
  const rot = el('select', { id: 'nest-rot', 'data-role': 'nest-rot' }, ...[['1', 'No rotation (keep the grain)'], ['2', '0° and 180°'], ['4', 'Every 90°'], ['8', 'Every 45°']].map(([v, t]) => el('option', { value: v, text: t })));
  rot.value = '4';
  const avoid = el('input', { type: 'checkbox', id: 'nest-avoid', checked: true, 'data-role': 'nest-avoid' });
  const err = el('div', { class: 'field-error', role: 'alert', 'data-role': 'nest-error' });
  const dlg = el('dialog', { class: 'io-dialog', 'data-role': 'nest-dialog', 'aria-label': 'Nest parts' });
  const close = () => { dlg.close(); dlg.remove(); };
  const ok = el('button', { type: 'button', class: 'primary', text: 'Nest', 'data-action': 'nest-run' });
  const cancel = el('button', { type: 'button', text: 'Cancel', 'data-action': 'nest-cancel' });
  cancel.addEventListener('click', close);
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  ok.addEventListener('click', () => {
    const val = (f, label, min, int = false) => { const r = parseNumberInput(f.input.value); if (!r.ok || r.value < min || (int && !Number.isInteger(r.value))) { err.textContent = `${label}: ${r.ok ? `must be ${int ? 'a whole number ' : ''}at least ${min}` : r.error}`; f.input.focus(); return null; } return r.value; };
    const a = val(spacing, 'Spacing', 0); if (a === null) return;
    const m = val(margin, 'Margin', 0); if (m === null) return;
    const n = val(copies, 'Copies', 1, true); if (n === null) return;
    if (n > 200) { err.textContent = 'Copies: at most 200.'; return; }
    ok.disabled = true; ok.textContent = 'Nesting…';
    setTimeout(() => { // let the button repaint first
      let plan;
      try { plan = planNesting(store.getState(), target, { copies: n, spacing: a, margin: m, rotations: +rot.value, avoidOthers: avoid.checked }); } catch (e) { err.textContent = e.message; ok.disabled = false; ok.textContent = 'Nest'; return; }
      const { result } = plan;
      if (!result.placed) { err.textContent = 'None of the parts fit on the material with this spacing and margin.'; ok.disabled = false; ok.textContent = 'Nest'; return; }
      const r = store.tryDispatch({ type: 'batch', actions: plan.actions });
      if (!r.ok) { err.textContent = errorText(r); ok.disabled = false; ok.textContent = 'Nest'; return; }
      close();
      const st = store.getState(); const mat = st.job.material;
      const usedH = result.used ? result.used.maxY - result.used.minY : 0; const usedW = result.used ? result.used.maxX - result.used.minX : 0;
      setSelection(plan.ids.filter((id) => st.shapes.some((s) => s.id === id)));
      const miss = result.unplaced.length;
      say(`Nested ${result.placed} part${result.placed === 1 ? '' : 's'}${n > 1 ? ` (${n} of each)` : ''} in ${usedW.toFixed(u === 'in' ? 2 : 0)} × ${usedH.toFixed(u === 'in' ? 2 : 0)} ${u} of the ${mat.width} × ${mat.height} ${u} material.${miss ? ` ${miss} part${miss === 1 ? '' : 's'} did not fit and stayed where ${miss === 1 ? 'it was' : 'they were'} (overlapping or off the material): use a bigger sheet or fewer copies.` : ''} Toolpaths need Calculate again.`, miss > 0);
      fit();
    }, 20);
  });
  dlg.append(
    el('h2', { text: 'Nest parts on the material' }),
    el('p', { class: 'hint', text: `${sel.length ? `${target.length} selected shape${target.length === 1 ? '' : 's'}` : `All ${target.length} visible shapes`} will be packed from the bottom-left corner, biggest first, using their real outlines (small parts can go inside holes of bigger ones). Groups move as one part.` }),
    spacing.row, margin.row, copies.row,
    el('div', { class: 'row' }, el('label', { for: 'nest-rot', text: 'Rotate parts' }), rot),
    el('label', { for: 'nest-avoid', class: 'check' }, avoid, ' Keep clear of the shapes that are not nested'),
    err, el('div', { class: 'btn-row' }, ok, cancel));
  document.body.append(dlg); dlg.showModal();
  return dlg;
}
