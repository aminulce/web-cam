/**
 * Form fields that commit on "change" (Enter / leaving the field) and validate while typing.
 * Nothing invalid reaches the store; a refused commit shows the store's own message and the
 * field returns to the stored value when it loses focus.
 */
import { el } from './dom.js';
import { parseNumberInput } from '../state/job.js';

let counter = 0;
const uid = (p) => `${p}-${++counter}`;

function wrap(id, label, control, errorEl, unitTag) {
  const node = el('div', { class: 'field' },
    el('label', { for: id, text: label }),
    unitTag ? el('div', { class: 'with-unit' }, control, unitTag) : control,
    errorEl);
  return node;
}

/**
 * @param {object} o
 * @param {string} o.label
 * @param {() => number} o.get current stored value
 * @param {(v:number) => string|null} o.commit returns an error message or a falsy value
 * @param {(v:number) => string} [o.show] format a stored value for display
 * @param {(v:number) => number} [o.toStored] convert the typed value before commit
 */
export function numberField({ label, get, commit, show = (v) => String(v), toStored = (v) => v, unit = '', name }) {
  const id = uid('f');
  const input = el('input', { id, type: 'text', inputmode: 'decimal', autocomplete: 'off', 'data-field': name || label, 'aria-describedby': `${id}-err` });
  const error = el('div', { class: 'field-error', id: `${id}-err`, role: 'alert' });
  const unitTag = el('span', { class: 'unit-tag', text: unit });
  const setError = (msg) => {
    error.textContent = msg || '';
    input.setAttribute('aria-invalid', msg ? 'true' : 'false');
  };
  input.addEventListener('input', () => {
    const p = parseNumberInput(input.value);
    setError(p.ok ? '' : `${label} ${p.error}`);
  });
  input.addEventListener('change', () => {
    const p = parseNumberInput(input.value);
    if (!p.ok) return setError(`${label} ${p.error}`);
    const msg = commit(toStored(p.value));
    setError(msg ? `${label}: ${msg}` : '');
  });
  input.addEventListener('blur', () => {
    if (input.getAttribute('aria-invalid') === 'true') {
      input.value = show(get());
      input.setAttribute('aria-invalid', 'false'); // the message stays until the next edit
    }
  });
  return {
    node: wrap(id, label, input, error, unitTag),
    input,
    sync(unitText) {
      if (unitText !== undefined) unitTag.textContent = unitText;
      if (document.activeElement !== input) input.value = show(get());
    },
    clearError: () => setError(''),
  };
}

export function selectField({ label, options, get, commit, name }) {
  const id = uid('f');
  const select = el('select', { id, 'data-field': name || label }, options.map(([v, t]) => el('option', { value: v, text: t })));
  const error = el('div', { class: 'field-error', role: 'alert', id: `${id}-err` });
  select.addEventListener('change', () => {
    const msg = commit(select.value);
    error.textContent = msg ? `${label}: ${msg}` : '';
    if (msg) select.value = get();
  });
  return {
    node: wrap(id, label, select, error),
    select,
    setOptions(opts) { select.replaceChildren(...opts.map(([v, t]) => el('option', { value: v, text: t }))); },
    sync() { if (select.value !== get()) select.value = get(); },
  };
}

export function textField({ label, get, commit, name, maxLength = 200 }) {
  const id = uid('f');
  const input = el('input', { id, type: 'text', autocomplete: 'off', maxlength: maxLength, 'data-field': name || label });
  const error = el('div', { class: 'field-error', role: 'alert', id: `${id}-err` });
  input.addEventListener('change', () => {
    const msg = commit(input.value);
    error.textContent = msg ? `${label}: ${msg}` : '';
    input.setAttribute('aria-invalid', msg ? 'true' : 'false');
  });
  input.addEventListener('blur', () => {
    if (input.getAttribute('aria-invalid') === 'true') { input.value = get(); input.setAttribute('aria-invalid', 'false'); }
  });
  return { node: wrap(id, label, input, error), input, sync() { if (document.activeElement !== input) input.value = get(); } };
}

export function checkField({ label, get, commit, name }) {
  const id = uid('f');
  const input = el('input', { id, type: 'checkbox', 'data-field': name || label });
  const error = el('div', { class: 'field-error', role: 'alert', id: `${id}-err` });
  input.addEventListener('change', () => {
    const msg = commit(input.checked);
    error.textContent = msg ? `${label}: ${msg}` : '';
    if (msg) input.checked = get();
  });
  const node = el('div', { class: 'field check' }, el('label', { for: id }, input, ` ${label}`), error);
  return { node, input, sync() { input.checked = Boolean(get()); } };
}

/** Message from a failed tryDispatch result. */
export const errorText = (r) => r.errors.map((e) => e.message).join('; ');
