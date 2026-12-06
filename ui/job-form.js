/**
 * Job setup form. Text fields are parsed with parseNumberInput; nothing invalid ever
 * reaches the store, and the store's own validation errors (e.g. cross-field safe Z) are shown inline.
 */
import { el, fmt } from './dom.js';
import { parseNumberInput, UNITS, ZERO_POSITIONS, Z_ZEROS, materialBounds, materialZRange } from '../state/job.js';

const NUMERIC = [
  { key: 'material.width', label: 'Material width (X)' },
  { key: 'material.height', label: 'Material height (Y)' },
  { key: 'material.thickness', label: 'Material thickness (Z)' },
  { key: 'safeZ', label: 'Safe Z (rapid height)' },
];
const ZERO_LABEL = { 'bottom-left': 'Bottom left', 'bottom-right': 'Bottom right', 'top-left': 'Top left', 'top-right': 'Top right', center: 'Center' };
const Z_LABEL = { 'material-top': 'Material surface (top)', 'machine-bed': 'Machine bed (bottom)' };

const getPath = (job, key) => key.split('.').reduce((o, k) => o[k], job);
const patchFor = (key, value) => (key.startsWith('material.') ? { material: { [key.split('.')[1]]: value } } : { [key]: value });

export function createJobForm(store, container) {
  const rows = new Map();
  const errorOf = new Map();

  const setError = (key, message) => {
    const row = rows.get(key);
    if (message) errorOf.set(key, message);
    else errorOf.delete(key);
    row.input.setAttribute('aria-invalid', message ? 'true' : 'false');
    row.error.textContent = message || '';
  };

  const form = el('form', { class: 'panel job-form', novalidate: true, onsubmit: (e) => e.preventDefault() }, el('h2', { text: 'Job setup' }));

  const unitsSel = el('select', { id: 'job-units', 'aria-label': 'Units' }, UNITS.map((u) => el('option', { value: u, text: u === 'mm' ? 'Millimetres (mm)' : 'Inches (in)' })));
  unitsSel.addEventListener('change', () => {
    const r = store.tryDispatch({ type: 'job/setUnits', units: unitsSel.value });
    if (!r.ok) {
      statusEl.textContent = `Cannot change units: ${r.errors.map((e) => `${e.field} ${e.message}`).join('; ')}`;
      statusEl.className = 'form-status bad';
      unitsSel.value = store.getState().job.units;
    }
  });
  form.append(el('label', { for: 'job-units', text: 'Units' }), unitsSel);

  for (const f of NUMERIC) {
    const id = `job-${f.key.replace('.', '-')}`;
    const input = el('input', { id, type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-describedby': `${id}-err` });
    const unitTag = el('span', { class: 'unit-tag' });
    const error = el('div', { class: 'field-error', id: `${id}-err`, role: 'alert' });
    rows.set(f.key, { input, unitTag, error });
    input.addEventListener('input', () => {
      const parsed = parseNumberInput(input.value);
      if (!parsed.ok) return setError(f.key, `${f.label} ${parsed.error}`);
      const r = store.tryDispatch({ type: 'job/update', patch: patchFor(f.key, parsed.value) }, { coalesceKey: `job:${f.key}` });
      if (!r.ok) {
        const mine = r.errors.find((e) => e.field === f.key) || r.errors[0];
        return setError(f.key, `${mine.field.replace('material.', '')} ${mine.message}`);
      }
      setError(f.key, '');
    });
    input.addEventListener('blur', () => {
      if (errorOf.has(f.key)) {
        setError(f.key, '');
        input.value = String(getPath(store.getState().job, f.key));
      }
    });
    form.append(el('label', { for: id, text: f.label }), el('div', { class: 'with-unit' }, input, unitTag), error);
  }

  const zeroSel = el('select', { id: 'job-zero', 'aria-label': 'XY zero position' }, ZERO_POSITIONS.map((z) => el('option', { value: z, text: ZERO_LABEL[z] })));
  zeroSel.addEventListener('change', () => store.tryDispatch({ type: 'job/update', patch: { zeroPosition: zeroSel.value } }));
  const zSel = el('select', { id: 'job-zzero', 'aria-label': 'Z zero position' }, Z_ZEROS.map((z) => el('option', { value: z, text: Z_LABEL[z] })));
  zSel.addEventListener('change', () => {
    const r = store.tryDispatch({ type: 'job/update', patch: { zZero: zSel.value } });
    if (!r.ok) {
      statusEl.textContent = r.errors.map((e) => `${e.field} ${e.message}`).join('; ');
      statusEl.className = 'form-status bad';
      zSel.value = store.getState().job.zZero;
    }
  });
  form.append(el('label', { for: 'job-zero', text: 'XY zero position' }), zeroSel, el('label', { for: 'job-zzero', text: 'Z zero' }), zSel);

  const info = el('div', { class: 'job-info', 'aria-live': 'polite' });
  const statusEl = el('div', { class: 'form-status', role: 'status' });
  form.append(info, statusEl);
  container.append(form);

  function render(state) {
    const job = state.job;
    if (unitsSel.value !== job.units) unitsSel.value = job.units;
    for (const f of NUMERIC) {
      const row = rows.get(f.key);
      row.unitTag.textContent = job.units;
      if (document.activeElement !== row.input || !errorOf.has(f.key)) {
        const v = String(getPath(job, f.key));
        if (document.activeElement !== row.input || parseNumberInput(row.input.value).value !== getPath(job, f.key)) row.input.value = v;
      }
    }
    zeroSel.value = job.zeroPosition;
    zSel.value = job.zZero;
    const b = materialBounds(job);
    const z = materialZRange(job);
    info.textContent = `Material X ${fmt(b.minX)} … ${fmt(b.maxX)}, Y ${fmt(b.minY)} … ${fmt(b.maxY)}, Z ${fmt(z.minZ)} … ${fmt(z.maxZ)} ${job.units}`;
    if (!errorOf.size) {
      statusEl.textContent = '';
      statusEl.className = 'form-status';
    }
  }
  const unsub = store.subscribe((s) => render(s));
  render(store.getState());
  return { render, destroy() { unsub(); } };
}
