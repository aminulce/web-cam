/** Small floating editor opened by clicking a tab marker on the 2D window: width, thickness (height) and count of the profile's tabs. */
import { el } from './dom.js';
import { parseNumber, clean } from '../design/dyninput.js';

const FIELDS = [
  { key: 'tabWidth', label: 'Width', unit: true, min: 0 },
  { key: 'tabHeight', label: 'Thickness', unit: true, min: 0 },
  { key: 'tabCount', label: 'Tabs per contour', unit: false, integer: true, min: 1 },
];

export function createTabEditor({ host, canvas, store, say, requestDraw, onClose = () => {}, signal }) {
  const box = el('div', { class: 'tab-editor', role: 'dialog', 'aria-label': 'Tab size', hidden: true });
  host.append(box);
  let opId = null; let inputs = new Map(); let msg = null;
  const units = () => store.getState().job.units;
  const find = () => store.getState().operations.find((o) => o.id === opId) || null;

  function close() { if (box.hidden) return; box.hidden = true; opId = null; box.replaceChildren(); inputs = new Map(); onClose(); canvas.focus({ preventScroll: true }); requestDraw(); }
  function sync() { const op = find(); if (!op) { close(); return; } for (const f of FIELDS) { const i = inputs.get(f.key); if (i && document.activeElement !== i) { i.value = String(clean(op.params[f.key], 4)); i.setAttribute('aria-invalid', 'false'); } } }

  function apply(f, input) {
    const v = parseNumber(input.value);
    const bad = v === null || !(v > 0) || (f.integer && (!Number.isInteger(v) || v > 100));
    if (bad) { input.setAttribute('aria-invalid', 'true'); msg.textContent = f.integer ? 'Tabs per contour: a whole number from 1 to 100.' : `${f.label}: a number greater than zero.`; return; }
    const r = store.tryDispatch({ type: 'ops/update', id: opId, patch: { params: { [f.key]: v } } }, { coalesceKey: `op:${opId}:${f.key}` });
    if (!r.ok) { input.setAttribute('aria-invalid', 'true'); msg.textContent = r.errors.map((e) => e.message).join('; '); return; }
    input.setAttribute('aria-invalid', 'false'); msg.textContent = '';
  }

  function open(id, at) {
    opId = id; const op = find(); if (!op || op.type !== 'profile') { opId = null; return; }
    inputs = new Map(); msg = el('p', { class: 'tab-msg', 'aria-live': 'polite' });
    const rows = FIELDS.map((f) => {
      const input = el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value: String(clean(op.params[f.key], 4)), 'aria-label': `${f.label}${f.unit ? ` (${units()})` : ''}`, 'data-tab': f.key });
      input.addEventListener('input', () => apply(f, input), { signal });
      input.addEventListener('focus', () => input.select(), { signal });
      inputs.set(f.key, input);
      return el('label', {}, el('span', { text: f.label }), input, el('span', { class: 'dyn-unit', text: f.unit ? units() : '' }));
    });
    const done = el('button', { type: 'button', text: 'Done', 'data-act': 'tab-done' });
    done.addEventListener('click', close, { signal });
    box.replaceChildren(el('strong', { text: 'Tabs' }), ...rows, msg, done);
    box.hidden = false;
    const w = box.offsetWidth || 220; const h = box.offsetHeight || 160;
    box.style.left = `${canvas.offsetLeft + Math.max(4, Math.min(canvas.clientWidth - w - 4, at.sx + 12))}px`; box.style.top = `${canvas.offsetTop + Math.max(4, Math.min(canvas.clientHeight - h - 4, at.sy + 12))}px`;
    inputs.get('tabWidth').focus();
  }
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); close(); } }, { signal });
  const unsub = store.subscribe(() => { if (!box.hidden) sync(); });
  return { open, close, get isOpen() { return !box.hidden; }, destroy() { if (typeof unsub === 'function') unsub(); box.remove(); } };
}
