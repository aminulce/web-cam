/** Tool library: list, add / duplicate / delete, and an editor for the selected tool. */
import { el } from './dom.js';
import { TOOL_TYPES } from '../toolpaths/tool.js';
import { numberField, selectField, textField, errorText } from './fields.js';
import { downloadText, pickTextFile } from '../io/file-dialog.js';

const TYPE_LABEL = { endmill: 'Flat end mill', ballnose: 'Ball nose', vbit: 'V-bit', drill: 'Drill' };

export function createToolsPanel(store, container, { setStatus, library = null }) {
  let selectedId = null;
  const tool = () => store.getState().tools.find((t) => t.id === selectedId) || null;
  const units = () => store.getState().job.units;
  const msg = el('div', { class: 'form-status', role: 'status', 'data-role': 'tools-message' });
  const say = (text, bad = false) => {
    msg.textContent = text;
    msg.className = `form-status${bad ? ' bad' : ''}`;
    setStatus(text, bad);
  };

  const patch = (p) => {
    const r = store.tryDispatch({ type: 'tools/update', id: selectedId, patch: p }, { coalesceKey: `tool:${selectedId}:${Object.keys(p)[0]}` });
    return r.ok ? null : errorText(r);
  };
  const fields = [
    textField({ label: 'Name', name: 'tool-name', get: () => tool().name, commit: (v) => patch({ name: v }) }),
    selectField({ label: 'Type', name: 'tool-type', options: TOOL_TYPES.map((t) => [t, TYPE_LABEL[t]]), get: () => tool().type, commit: (v) => patch({ type: v }) }),
  ];
  const num = (label, key, opts = {}) => numberField({ label, name: `tool-${key}`, get: () => tool()[key], commit: (v) => patch({ [key]: v }), ...opts });
  const dia = num('Diameter', 'diameter', { unit: 'mm' });
  const step = num('Stepdown', 'stepdown', { unit: 'mm' });
  const over = num('Stepover (% of diameter)', 'stepover', { show: (v) => String(+(v * 100).toFixed(6)), toStored: (v) => v / 100, unit: '%' });
  const fxy = num('Feed XY', 'feedXY', { unit: 'mm/min' });
  const fz = num('Feed Z (plunge)', 'feedZ', { unit: 'mm/min' });
  const flutes = num('Flutes', 'flutes');
  const angle = num('V-bit angle (°)', 'angle', { unit: '°' });
  const tip = num('V-bit flat tip width', 'tip', { unit: 'mm' });
  const rpm = num('Spindle RPM', 'rpm');

  const list = el('ul', { class: 'item-list', 'aria-label': 'Tools', 'data-role': 'tool-list' });
  const editor = el('div', { class: 'editor hidden', 'data-role': 'tool-editor' },
    fields[0].node, fields[1].node,
    el('div', { class: 'grid2' }, dia.node, step.node, over.node, flutes.node, fxy.node, fz.node, angle.node, tip.node, rpm.node));
  const btn = (text, onclick, extra = {}) => el('button', { type: 'button', text, onclick, ...extra });
  const delBtn = btn('Delete tool', () => {
    const t = tool();
    if (!t) return;
    const r = store.tryDispatch({ type: 'tools/remove', id: t.id });
    if (!r.ok) return say(errorText(r), true);
    selectedId = null;
    say(`Deleted tool "${t.name}".`);
    render(store.getState());
  }, { 'data-action': 'delete-tool' });
  const dupBtn = btn('Duplicate', () => {
    const t = tool();
    if (!t) return;
    const { id, ...rest } = t;
    const r = store.tryDispatch({ type: 'tools/add', tool: { ...rest, name: `${t.name} copy`.slice(0, 200) } });
    if (!r.ok) return say(errorText(r), true);
    selectedId = store.getState().tools.at(-1).id;
    render(store.getState());
  }, { 'data-action': 'duplicate-tool' });
  const addBtn = btn('Add tool', () => {
    const r = store.tryDispatch({ type: 'tools/add', tool: {} });
    if (!r.ok) return say(errorText(r), true);
    selectedId = store.getState().tools.at(-1).id;
    say('Added a default tool. Edit its settings below.');
    render(store.getState());
  }, { 'data-action': 'add-tool' });

  // ---- saved library (localStorage)
  const libSel = el('select', { 'aria-label': 'Saved tools', 'data-role': 'library-select' });
  const refreshLibrary = () => {
    if (!library) return;
    const items = library.list(units());
    libSel.replaceChildren(...items.map((x) => el('option', { value: String(x.index), text: `${x.name} (⌀${x.template.diameter} ${units()})` })));
    libAdd.disabled = libRemove.disabled = !items.length;
  };
  const libAdd = btn('Add to project', () => {
    const item = library.list(units()).find((x) => String(x.index) === libSel.value);
    if (!item) return say('Choose a saved tool first.', true);
    const r = store.tryDispatch({ type: 'tools/add', tool: item.template });
    if (!r.ok) return say(errorText(r), true);
    selectedId = store.getState().tools.at(-1).id;
    say(`Added "${item.name}" to the project.`);
    render(store.getState());
  }, { 'data-action': 'library-add' });
  const libSave = btn('Save selected tool', () => {
    const t = tool();
    if (!t) return say('Select a project tool to save.', true);
    const { id, ...rest } = t;
    const r = library.save(rest, units());
    if (!r.ok) return say(r.error, true);
    refreshLibrary();
    say(r.replaced ? `Updated "${t.name}" in the saved tools.` : `Saved "${t.name}" to the saved tools.`);
  }, { 'data-action': 'library-save' });
  const libRemove = btn('Remove', () => {
    const r = library.remove(Number(libSel.value));
    if (!r.ok) return say(r.error, true);
    refreshLibrary(); say('Removed from the saved tools.');
  }, { 'data-action': 'library-remove' });
  const libExport = btn('Export', () => { downloadText('tool-library.json', library.exportText()); say('Exported the saved tools.'); }, { 'data-action': 'library-export' });
  const libImport = btn('Import', async () => {
    try {
      const text = await pickTextFile();
      if (text == null) return;
      const r = library.importText(text);
      if (!r.ok) return say(r.error, true);
      refreshLibrary(); say(`Imported ${r.added} new tool${r.added === 1 ? '' : 's'}.`);
    } catch (err) { say(`Could not read that file: ${err && err.message ? err.message : err}`, true); }
  }, { 'data-action': 'library-import' });
  const libraryBox = library ? el('div', { class: 'library', 'data-role': 'tool-library' },
    el('label', { text: 'Saved tools (kept in this browser)' }), libSel, el('div', { class: 'btn-row' }, libAdd, libSave, libRemove), el('div', { class: 'btn-row' }, libExport, libImport)) : null;

  container.append(el('section', { class: 'panel', id: 'tools-panel' },
    el('h2', { text: 'Tool library' }), list,
    el('div', { class: 'btn-row' }, addBtn, dupBtn, delBtn), editor, ...(libraryBox ? [libraryBox] : []), msg));

  function render(state) {
    const u = state.job.units;
    refreshLibrary();
    if (selectedId && !state.tools.some((t) => t.id === selectedId)) selectedId = null;
    list.replaceChildren(...state.tools.map((t) => el('li', { class: t.id === selectedId ? 'selected' : '', 'data-id': t.id },
      el('button', { type: 'button', class: 'link', text: `${t.name} — ⌀${t.diameter} ${u}`, onclick: () => { selectedId = t.id; render(store.getState()); } }))));
    if (!state.tools.length) list.append(el('li', { class: 'empty', text: 'No tools yet — add one to create operations.' }));
    const t = tool();
    editor.classList.toggle('hidden', !t);
    dupBtn.disabled = delBtn.disabled = !t;
    if (!t) return;
    for (const f of fields) f.sync();
    dia.sync(u); step.sync(u); fxy.sync(`${u}/min`); fz.sync(`${u}/min`); tip.sync(u);
    for (const f of [over, flutes, angle, rpm]) f.sync();
    angle.node.classList.toggle('hidden', t.type !== 'vbit' && t.type !== 'drill');
    angle.node.querySelector('label').textContent = t.type === 'drill' ? 'Point angle (°)' : 'V-bit angle (°)';
    tip.node.classList.toggle('hidden', t.type !== 'vbit');
  }
  const unsub = store.subscribe((s) => render(s));
  render(store.getState());
  return { destroy() { unsub(); }, render, select: (id) => { selectedId = id; render(store.getState()); }, getSelectedId: () => selectedId };
}
