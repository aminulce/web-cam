/** The inlay dialog: pocket + mirrored plug from the selected shapes (see design/inlay.js). */
import { el } from './dom.js';
import { buildInlay, inlayDefaults } from '../design/inlay.js';
import { errorText } from './fields.js';
import { parseNumberInput } from '../state/job.js';

/**
 * @param {object} o  {store, shapeIds, library, say(text, bad), done(ids)}
 */
export function openInlayDialog({ store, shapeIds, library = null, say, done = () => {} }) {
  const s = store.getState(); const u = s.job.units; const D = inlayDefaults(u);
  const lib = library ? library.list(u).map((x) => x.template).filter((t, i, all) => all.findIndex((y) => y.name === t.name) === i) : [];
  const toolOpts = (type, noneText) => {
    const own = s.tools.filter((t) => t.type === type).map((t) => [t.id, `${t.name} (⌀${t.diameter} ${u})`]);
    const extra = lib.filter((t) => t.type === type && !s.tools.some((x) => x.name === t.name)).map((t, i) => [`lib:${type}:${i}`, `Add from library: ${t.name}`]);
    const fallback = !own.length && !extra.length ? [[`new:${type}`, type === 'vbit' ? 'Add a 60° V-bit' : `Add a ${u === 'in' ? '1/8"' : '3 mm'} end mill`]] : [];
    return [...(noneText ? [['', noneText]] : []), ...own, ...extra, ...fallback];
  };
  const libOf = (v) => { if (v.startsWith('new:')) return v === 'new:vbit' ? { type: 'vbit', name: '60° V-bit', diameter: u === 'in' ? 0.25 : 6.35, angle: 60, tip: 0 } : { type: 'endmill', name: u === 'in' ? '1/8" end mill' : '3 mm end mill', diameter: u === 'in' ? 0.125 : 3 }; const [, type, i] = v.split(':'); return lib.filter((t) => t.type === type && !s.tools.some((x) => x.name === t.name))[+i]; };
  const sel = (id, opts) => { const x = el('select', { id, 'data-role': id }, ...opts.map(([v, t]) => el('option', { value: v, text: t }))); return x; };
  const num = (id, v) => el('input', { id, 'data-role': id, type: 'text', inputmode: 'decimal', value: String(v), style: 'width:6rem' });
  const vbit = sel('inlay-tool', toolOpts('vbit'));
  const clear = sel('inlay-clear', toolOpts('endmill', 'The V-bit (one tool)'));
  const f = { pocketDepth: num('inlay-depth', D.pocketDepth), gap: num('inlay-gap', D.gap), plugHeight: num('inlay-plug', D.plugHeight), margin: num('inlay-margin', D.margin), spacing: num('inlay-spacing', D.spacing) };
  const err = el('div', { class: 'field-error', role: 'alert', 'data-role': 'inlay-error' });
  const row = (label, input, hint) => el('div', { class: 'row' }, el('label', { for: input.id, text: label }), input, hint ? el('span', { class: 'hint', text: ` ${hint}` }) : '');
  const dlg = el('dialog', { class: 'io-dialog', 'data-role': 'inlay-dialog', 'aria-label': 'V-carve inlay' });
  const close = () => { dlg.close(); dlg.remove(); };
  const ok = el('button', { type: 'button', class: 'primary', text: 'Create inlay', 'data-action': 'inlay-create' });
  const cancel = el('button', { type: 'button', text: 'Cancel', 'data-action': 'inlay-cancel' });
  cancel.addEventListener('click', close);
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  ok.addEventListener('click', () => {
    const o = {};
    for (const [k, input] of Object.entries(f)) { const p = parseNumberInput(input.value); if (!p.ok) { err.textContent = `${input.previousSibling ? input.previousSibling.textContent : k} ${p.error}`; input.focus(); return; } o[k] = p.value; }
    // tools picked from the library are added in the same undo step
    let st = store.getState(); const pre = []; let next = st.nextId; const tools = st.tools.slice();
    const resolve = (v) => { if (!v || !(v.startsWith('lib:') || v.startsWith('new:'))) return v; const t = libOf(v); const id = `t${next++}`; pre.push({ type: 'tools/add', tool: t }); tools.push({ ...t, id }); return id; };
    o.toolId = resolve(vbit.value); o.clearToolId = resolve(clear.value) || null;
    let r;
    try { r = buildInlay({ ...st, tools, nextId: next }, shapeIds, o); } catch (e) { err.textContent = e.message; return; }
    const res = store.tryDispatch({ type: 'batch', actions: [...pre, ...r.actions] });
    if (!res.ok) { err.textContent = errorText(res); return; }
    close();
    st = store.getState();
    say(`Inlay created: "Inlay pocket" carves the artwork ${o.pocketDepth} ${u} deep; "Inlay plug" carves the mirrored plug (start depth ${+(o.pocketDepth - o.gap).toFixed(4)} ${u}). Glue the plug in upside down, then cut or sand it flush.${r.warnings.length ? ` Note: ${r.warnings.join(' ')}` : ''}`, r.warnings.length > 0);
    done(r.ids);
  });
  dlg.append(
    el('h2', { text: 'V-carve inlay' }),
    el('p', { class: 'hint', text: 'Carves the selected shapes as a pocket, and the same shapes mirrored as a plug that fits it. Both use the same V-bit: the plug is turned over and glued into the pocket, with a small gap at the bottom for glue.' }),
    row('V-bit', vbit),
    row('Pocket depth', f.pocketDepth, u),
    row('Glue gap at the bottom', f.gap, `${u} (the plug's start depth is the pocket depth minus this)`),
    row('Plug height above the pocket board', f.plugHeight, `${u} (the plug's flat depth; cut or sanded off after gluing)`),
    row('Clear the flat areas with', clear),
    row('Frame around the plug', f.margin, u),
    row('Gap between artwork and plug', f.spacing, u),
    err, el('div', { class: 'btn-row' }, ok, cancel));
  document.body.append(dlg); dlg.showModal();
  return dlg;
}
