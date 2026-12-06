/**
 * Shapes panel: list, primitive creation, boolean operations and offsetting.
 * All geometry results go back into the store as ONE undoable step.
 */
import { el } from './dom.js';
import * as geo from '../geometry/index.js';
import { parseNumberInput, materialBounds } from '../state/job.js';
import { breakApartSelection } from './break-apart-action.js';

const STAR = (cx, cy, r) =>
  Array.from({ length: 5 }, (_, i) => {
    const a = Math.PI / 2 + (i * 4 * Math.PI) / 5;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  });

export function createShapesPanel(store, container, { getSelection, setSelection, setStatus }) {
  const list = el('ul', { class: 'shape-list', 'aria-label': 'Shapes' });
  const msg = el('div', { class: 'form-status', role: 'status' });
  const distInput = el('input', { id: 'offset-dist', type: 'text', inputmode: 'decimal', value: '3', autocomplete: 'off', 'aria-label': 'Offset distance' });
  const joinSel = el('select', { id: 'offset-join', 'aria-label': 'Join type' },
    ['round', 'miter', 'square'].map((j) => el('option', { value: j, text: j })));

  const say = (text, bad = false) => {
    msg.textContent = text;
    msg.className = `form-status${bad ? ' bad' : ''}`;
    setStatus(text, bad);
  };

  const center = () => {
    const s = store.getState();
    const b = materialBounds(s.job);
    return { cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2, size: Math.min(b.maxX - b.minX, b.maxY - b.minY) };
  };

  const addPrimitive = (name, make) => {
    const { cx, cy, size } = center();
    const r = store.tryDispatch({ type: 'shapes/add', shape: { name, rings: [make(cx, cy, size)] } });
    if (!r.ok) return say(r.errors.map((e) => `${e.field} ${e.message}`).join('; '), true);
    const shapes = store.getState().shapes;
    setSelection([shapes[shapes.length - 1].id]);
    say(`Added ${name}`);
  };

  const run = (fn) => {
    try {
      fn();
    } catch (err) {
      say(err.message || String(err), true);
    }
  };

  const shapesOf = (ids) => ids.map((id) => store.getState().shapes.find((s) => s.id === id)).filter(Boolean);

  const toDefs = (rings, name) => geo.groupPolygons(rings, { units: store.getState().job.units }).map((p, i, all) => ({
    name: all.length > 1 ? `${name} ${i + 1}` : name,
    rings: [p.outer, ...p.holes],
  }));

  const boolean = (op, label) => run(() => {
    const sel = getSelection();
    if (sel.length !== 2) return say('Select exactly two shapes (click one, then shift-click another). Subtract removes the second from the first.', true);
    const [a, b] = shapesOf(sel);
    const units = store.getState().job.units;
    const rings = geo[op](a.rings, b.rings, { units });
    if (!rings.length) return say(`${label} produced an empty result; nothing changed.`, true);
    const r = store.tryDispatch({ type: 'shapes/replace', remove: [a.id, b.id], add: toDefs(rings, `${label} of ${a.name}, ${b.name}`) });
    if (!r.ok) return say(r.errors.map((e) => `${e.field} ${e.message}`).join('; '), true);
    const created = store.getState().shapes.slice(-toDefs(rings, label).length).map((x) => x.id);
    setSelection(created);
    say(`${label}: ${rings.length} ring(s)`);
  });

  const doOffset = (sign) => run(() => {
    const sel = getSelection();
    if (!sel.length) return say('Select a shape first.', true);
    const parsed = parseNumberInput(distInput.value);
    if (!parsed.ok) return say(`Offset distance ${parsed.error}`, true);
    const units = store.getState().job.units;
    const adds = [];
    for (const s of shapesOf(sel)) {
      const rings = geo.offset(s.rings, sign * parsed.value, { units, join: joinSel.value, miterLimit: 3 });
      if (rings.length) adds.push(...toDefs(rings, `${sign > 0 ? 'Outside' : 'Inside'} offset of ${s.name}`));
    }
    if (!adds.length) return say('Offset produced an empty result (the shape is smaller than the offset).', true);
    const r = store.tryDispatch({ type: 'shapes/replace', remove: [], add: adds });
    if (!r.ok) return say(r.errors.map((e) => `${e.field} ${e.message}`).join('; '), true);
    say(`Created ${adds.length} offset shape(s)`);
  });

  const btn = (text, onclick, extra = {}) => el('button', { type: 'button', text, onclick, ...extra });

  container.append(
    el('section', { class: 'panel' },
      el('h2', { text: 'Shapes' }),
      el('div', { class: 'btn-row' },
        btn('Rectangle', () => addPrimitive('Rectangle', (cx, cy, s) => [
          { x: cx - s * 0.2, y: cy - s * 0.12 }, { x: cx + s * 0.2, y: cy - s * 0.12 }, { x: cx + s * 0.2, y: cy + s * 0.12 }, { x: cx - s * 0.2, y: cy + s * 0.12 },
        ])),
        btn('Circle', () => addPrimitive('Circle', (cx, cy, s) =>
          Array.from({ length: 96 }, (_, i) => ({ x: cx + s * 0.15 * Math.cos((2 * Math.PI * i) / 96), y: cy + s * 0.15 * Math.sin((2 * Math.PI * i) / 96) })))),
        btn('Pentagram', () => addPrimitive('Pentagram', (cx, cy, s) => STAR(cx, cy, s * 0.2)), { title: 'Self-intersecting; filled using even-odd' })),
      el('p', { class: 'hint', text: 'Top of the stack first. 👁 hides a shape (it is still cut), 🔒 stops it being picked on the drawing. Alt+click on the drawing picks the shape below.' }),
      list,
      el('div', { class: 'btn-row' },
        btn('Union', () => boolean('union', 'Union'), { 'data-act': 'shapes-union', title: 'Join two shapes into one' }),
        btn('Subtract', () => boolean('subtract', 'Subtract'), { 'data-act': 'shapes-subtract', title: 'Remove the second selected shape from the first' }),
        btn('Intersect', () => boolean('intersect', 'Intersect'), { 'data-act': 'shapes-intersect', title: 'Keep only the overlap of two shapes' }),
        btn('Break apart', () => run(() => breakApartSelection({ store, ids: getSelection(), say, setSelection })), { 'data-act': 'shapes-break-apart', title: 'Split the selected shape into one shape per outline, e.g. separate letters of imported text (holes stay with their letter)' }),
        btn('Delete', () => run(() => {
          const ids = getSelection();
          if (!ids.length) return say('Nothing selected.', true);
          store.dispatch({ type: 'shapes/remove', ids });
          setSelection([]);
          say(`Deleted ${ids.length} shape(s)`);
        }))),
      el('label', { for: 'offset-dist', text: 'Offset distance' }),
      el('div', { class: 'with-unit' }, distInput, joinSel),
      el('div', { class: 'btn-row' },
        btn('Offset outside', () => doOffset(+1), { 'data-act': 'offset-out', title: 'New outline outside the selection at the offset distance' }),
        btn('Offset inside', () => doOffset(-1), { 'data-act': 'offset-in', title: 'New outline inside the selection at the offset distance' })),
      msg));

  const act = (action, text) => { const r = store.tryDispatch(action); if (!r.ok) say(r.errors.map((e) => `${e.field} ${e.message}`).join('; '), true); else if (text) say(text); };
  const ids = (s) => { const sel = getSelection(); return sel.includes(s.id) ? sel : [s.id]; };
  function render(state) {
    const sel = new Set(getSelection());
    // top of the stack first, like a layer list
    list.replaceChildren(...state.shapes.slice().reverse().map((s, i, arr) => {
      const iconBtn = (text, label, pressed, fn, a) => el('button', { type: 'button', class: 'layer-btn', text, title: label, 'aria-label': `${label}: ${s.name}`, 'aria-pressed': pressed === null ? undefined : String(pressed), 'data-layer': a, onclick: fn });
      const li = el('li', { class: `${sel.has(s.id) ? 'selected' : ''}${s.hidden ? ' is-hidden' : ''}${s.locked ? ' is-locked' : ''}`, 'data-id': s.id },
        iconBtn(s.hidden ? '◌' : '👁', s.hidden ? 'Show' : 'Hide', !s.hidden, () => { act({ type: 'shapes/setFlags', ids: [s.id], hidden: !s.hidden }); if (!s.hidden) setSelection(getSelection().filter((x) => x !== s.id)); }, 'visible'),
        iconBtn(s.locked ? '🔒' : '🔓', s.locked ? 'Unlock' : 'Lock (cannot be picked on the drawing)', Boolean(s.locked), () => act({ type: 'shapes/setFlags', ids: [s.id], locked: !s.locked }), 'lock'),
        el('button', {
          type: 'button',
          class: 'link',
          text: `${s.name} (${s.rings.length} ring${s.rings.length === 1 ? '' : 's'})${s.group ? ' ⛓' : ''}`,
          title: s.group ? 'In a group' : '',
          onclick: (e) => setSelection(e.shiftKey || e.ctrlKey || e.metaKey ? toggle(getSelection(), s.id) : [s.id]),
        }),
        iconBtn('▲', 'Bring forward', null, () => act({ type: 'shapes/reorder', ids: ids(s), to: 'forward' }), 'up'),
        iconBtn('▼', 'Send backward', null, () => act({ type: 'shapes/reorder', ids: ids(s), to: 'backward' }), 'down'));
      if (i === 0) li.querySelector('[data-layer=up]').disabled = true;
      if (i === arr.length - 1) li.querySelector('[data-layer=down]').disabled = true;
      return li;
    }));
    if (!state.shapes.length) list.append(el('li', { class: 'empty', text: 'No shapes yet — add one above.' }));
  }
  const toggle = (arr, id) => (arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id]);
  const unsub = store.subscribe((s) => render(s));
  render(store.getState());
  return { render, destroy() { unsub(); } };
}
