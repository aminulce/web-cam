/** "Ready-made projects": pick a template (box, toys, tray ...), set its sizes, and add its parts and operations. */
import { el } from './dom.js';
import { TEMPLATES, templateDefaults, buildTemplate } from '../design/templates.js';
import { errorText } from './fields.js';
import { parseNumberInput } from '../state/job.js';

export function openTemplateDialog({ store, library = null, say, done = () => {} }) {
  const s0 = store.getState(); const u = s0.job.units;
  const lib = library ? library.list(u).map((x) => x.template).filter((t, i, all) => t.type === 'endmill' && !s0.tools.some((x) => x.name === t.name) && all.findIndex((y) => y.name === t.name) === i) : [];
  const own = s0.tools.filter((t) => t.type === 'endmill');
  const toolOpts = [...own.map((t) => [t.id, `${t.name} (⌀${t.diameter} ${u})`]), ...lib.map((t, i) => [`lib:${i}`, `Add from library: ${t.name}`])];
  if (!toolOpts.length) toolOpts.push(['new', u === 'in' ? 'Add a 1/4" end mill' : 'Add a 6 mm end mill']);
  const toolSel = el('select', { id: 'tpl-tool', 'data-role': 'tpl-tool' }, ...toolOpts.map(([v, t]) => el('option', { value: v, text: t })));
  const pick = el('select', { id: 'tpl-pick', 'data-role': 'tpl-pick', size: String(Math.min(TEMPLATES.length, 9)), style: 'min-width:14rem' }, ...TEMPLATES.map((t) => el('option', { value: t.id, text: t.name })));
  pick.value = TEMPLATES[0].id;
  const desc = el('p', { class: 'hint', 'data-role': 'tpl-desc' });
  const fields = el('div', { 'data-role': 'tpl-fields' });
  const tabs = el('input', { type: 'checkbox', id: 'tpl-tabs', checked: true, 'data-role': 'tpl-tabs' });
  const bones = el('input', { type: 'checkbox', id: 'tpl-bones', checked: true, 'data-role': 'tpl-bones' });
  const err = el('div', { class: 'field-error', role: 'alert', 'data-role': 'tpl-error' });
  let inputs = {};
  const show = () => {
    const t = TEMPLATES.find((x) => x.id === pick.value); const d = templateDefaults(t, u);
    desc.textContent = `${t.description} Material thickness: ${s0.job.material.thickness} ${u} (Job setup).`;
    inputs = {};
    fields.replaceChildren(...t.params.map((q) => {
      const id = `tpl-${q.key}`;
      const input = q.options
        ? el('select', { id, 'data-param': q.key }, ...q.options.map(([v, txt]) => el('option', { value: v, text: txt })))
        : el('input', { id, 'data-param': q.key, type: 'text', inputmode: 'decimal', value: String(d[q.key]), style: 'width:6rem' });
      if (q.options) input.value = d[q.key];
      inputs[q.key] = { q, input };
      return el('div', { class: 'row' }, el('label', { for: id, text: q.label }), input, q.mm !== undefined ? el('span', { class: 'hint', text: ` ${u}` }) : '');
    }));
    err.textContent = '';
  };
  pick.addEventListener('change', show);
  const dlg = el('dialog', { class: 'io-dialog', 'data-role': 'template-dialog', 'aria-label': 'Ready-made projects' });
  const close = () => { dlg.close(); dlg.remove(); };
  const ok = el('button', { type: 'button', class: 'primary', text: 'Add to project', 'data-action': 'tpl-create' });
  const cancel = el('button', { type: 'button', text: 'Cancel', 'data-action': 'tpl-cancel' });
  cancel.addEventListener('click', close);
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  ok.addEventListener('click', () => {
    const t = TEMPLATES.find((x) => x.id === pick.value); const p = {};
    for (const [k, { q, input }] of Object.entries(inputs)) {
      if (q.options) { p[k] = input.value; continue; }
      const r = parseNumberInput(input.value); if (!r.ok) { err.textContent = `${q.label} ${r.error}`; input.focus(); return; }
      p[k] = r.value;
    }
    const st = store.getState(); const pre = []; let toolId = toolSel.value; const tools = st.tools.slice(); let next = st.nextId;
    if (toolId === 'new' || toolId.startsWith('lib:')) {
      const tool = toolId === 'new' ? (u === 'in' ? { type: 'endmill', name: '1/4" end mill', diameter: 0.25 } : { type: 'endmill', name: '6 mm end mill', diameter: 6 }) : lib[+toolId.slice(4)];
      toolId = `t${next++}`; pre.push({ type: 'tools/add', tool }); tools.push({ ...tool, id: toolId });
    }
    let r;
    try { r = buildTemplate({ ...st, tools, nextId: next }, t.id, p, { toolId, tabs: tabs.checked, dogbones: bones.checked }); } catch (e) { err.textContent = e.message; return; }
    const res = store.tryDispatch({ type: 'batch', actions: [...pre, ...r.actions] });
    if (!res.ok) { err.textContent = errorText(res); return; }
    close();
    say(`Added "${t.name}": ${r.parts} part${r.parts === 1 ? '' : 's'} and ${r.ops} operation${r.ops === 1 ? '' : 's'}. Check them in Operations, then Calculate.${r.warnings.length ? ` Note: ${r.warnings.join(' ')}` : ''}`, r.warnings.length > 0);
    done(r);
  });
  dlg.append(
    el('h2', { text: 'Ready-made projects' }),
    el('div', { class: 'row', style: 'align-items:flex-start;gap:1rem' }, pick, el('div', { style: 'flex:1' }, desc, fields)),
    el('div', { class: 'row' }, el('label', { for: 'tpl-tool', text: 'Cut with' }), toolSel),
    el('label', { for: 'tpl-tabs', class: 'check' }, tabs, ' Hold the parts with tabs'),
    el('label', { for: 'tpl-bones', class: 'check' }, bones, ' Dog-bone corners on joints and slots (so they fit with a round bit)'),
    err, el('div', { class: 'btn-row' }, ok, cancel));
  show();
  document.body.append(dlg); dlg.showModal();
  return dlg;
}
