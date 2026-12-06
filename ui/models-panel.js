/** 3D models panel: list of imported height maps with rename, move, delete and "make vectors" actions. */
import { el } from './dom.js';
import { reliefToShape } from './relief-actions.js';

const nm = (v) => String(+v.toFixed(4));

export function createModelsPanel(store, container, { setSelection, setStatus, fit, selectModel = () => {}, carve = null }) {
  const list = el('ul', { class: 'item-list model-list', 'aria-label': '3D models', 'data-role': 'model-list' });
  const msg = el('div', { class: 'form-status', role: 'status', 'data-role': 'models-message' });
  const section = el('section', { class: 'panel', id: 'models-panel', hidden: true }, el('h2', { text: '3D models' }), list, msg);
  container.append(section);
  const ac = new AbortController();
  const say = (text, bad = false) => { msg.textContent = text; msg.className = `form-status${bad ? ' bad' : ''}`; setStatus(text, bad); };
  let shown = null; let shownUnits = null; let selectedModel = null;

  const update = (id, patch) => {
    const r = store.tryDispatch({ type: 'reliefs/update', id, ...patch }, { coalesceKey: `relief:${id}:${Object.keys(patch)[0]}` });
    if (!r.ok) say(r.errors.map((e) => e.message).join('; '), true);
    return r.ok;
  };

  function makeShape(rec, kind, depth) {
    const r = reliefToShape(store, rec, kind, depth);
    if (r.ids) setSelection(r.ids);
    say(r.message, !r.ok);
  }

  function row(rec, u) {
    const mk = (label, value, onChange, cls = '') => {
      const input = el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value, 'aria-label': `${rec.name} ${label}`, class: cls, 'data-field': label });
      input.addEventListener('change', () => {
        const v = Number(input.value.trim());
        if (input.value.trim() === '' || !Number.isFinite(v)) { say(`${label} must be a number.`, true); input.value = value; input.setAttribute('aria-invalid', 'true'); return; }
        input.setAttribute('aria-invalid', 'false'); onChange(v);
      }, { signal: ac.signal });
      return input;
    };
    const name = el('input', { type: 'text', maxlength: '200', value: rec.name, 'aria-label': 'Model name', 'data-field': 'name' });
    name.addEventListener('change', () => { if (!update(rec.id, { name: name.value })) name.value = rec.name; }, { signal: ac.signal });
    const depth = mk(`Depth (${u})`, '1', () => {}, 'depth');
    const btn = (text, fn, act) => { const b = el('button', { type: 'button', text, 'data-action': act }); b.addEventListener('click', fn, { signal: ac.signal }); return b; };
    const w = rec.cols * rec.cell; const h = rec.rows * rec.cell;
    const li = el('li', { 'data-id': rec.id, class: rec.id === selectedModel ? 'selected' : '', 'aria-selected': String(rec.id === selectedModel) },
      el('button', { type: 'button', class: 'link', text: rec.id === selectedModel ? '● Selected — click to deselect' : 'Select this model', 'data-action': 'model-select', onclick: () => selectModel(rec.id === selectedModel ? null : rec.id) }),
      name,
      el('div', { class: 'small', text: `${rec.cols}×${rec.rows} cells, ${nm(w)} × ${nm(h)} × ${nm(rec.zMax - rec.zMin)} ${u}` }),
      el('div', { class: 'grid2' }, el('label', {}, `X (${u})`, mk('X', nm(rec.x), (v) => update(rec.id, { x: v }))), el('label', {}, `Y (${u})`, mk('Y', nm(rec.y), (v) => update(rec.id, { y: v })))),
      el('div', { class: 'grid2' },
        el('label', {}, `Width (${u}) — scales the model`, mk('Width', nm(w), (v) => { if (v > 0) update(rec.id, { scale: v / w }); else say('Width must be greater than zero.', true); })),
        el('label', {}, `Height (${u}) — scales the model`, mk('Height', nm(h), (v) => { if (v > 0) update(rec.id, { scale: v / h }); else say('Height must be greater than zero.', true); })),
        el('label', {}, `Scale (%) in the plane`, mk('Scale %', '100', (v) => { if (v > 0) update(rec.id, { scale: v / 100 }); else say('Scale must be greater than zero.', true); })),
        el('label', {}, `Model height (${u}) — scales Z`, mk('Z height', nm(rec.zMax - rec.zMin), (v) => { const cur = rec.zMax - rec.zMin; if (v > 0 && cur > 0) update(rec.id, { zScale: v / cur }); else say('Height must be greater than zero.', true); }))),
      el('div', { class: 'btn-row' },
        el('label', {}, `Depth (${u})`, depth),
        btn('Outline at depth', () => { const v = Number(depth.value); if (!(v >= 0) || depth.value.trim() === '') return say('The depth must be zero or more.', true); say('Working…'); setTimeout(() => makeShape(rec, 'contour', v), 0); }, 'model-contour'),
        btn('Silhouette', () => { say('Working…'); setTimeout(() => makeShape(rec, 'silhouette', 0), 0); }, 'model-silhouette'),
        ...(carve ? [
          btn('3D roughing', () => { const r = carve(rec, 'rough'); say(r.message, !r.ok); }, 'model-carve3d-rough'),
          btn('3D finishing', () => { const r = carve(rec, 'finish'); say(r.message, !r.ok); }, 'model-carve3d-finish'),
          btn('3D carve (one tool)', () => { const r = carve(rec); say(r.message, !r.ok); }, 'model-carve3d'),
        ] : []),
        btn('Delete', () => { const r = store.tryDispatch({ type: 'reliefs/remove', ids: [rec.id] }); if (r.ok) say(`Deleted model "${rec.name}".`); else say(r.errors.map((e) => e.message).join('; '), true); }, 'model-delete')));
    return li;
  }

  function render(state) {
    if (state.reliefs === shown && state.job.units === shownUnits) return;
    shown = state.reliefs; shownUnits = state.job.units;
    section.hidden = state.reliefs.length === 0;
    list.replaceChildren(...state.reliefs.map((r) => row(r, state.job.units)));
  }
  function setSelected(id) {
    if (id === selectedModel) return;
    selectedModel = id; shown = null; // rebuild rows so the highlight and button text follow
    render(store.getState());
  }
  const unsub = store.subscribe(render);
  render(store.getState());
  void fit;
  return { render, setSelected, destroy() { unsub(); ac.abort(); section.remove(); } };
}
