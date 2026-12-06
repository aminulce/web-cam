/** G-code panel: choose a post-processor and options, order the operations, edit the templates, preview, download .nc. */
import { el, fmt } from './dom.js';
import { POSTS, POST_IDS, TEMPLATE_KEYS, TEMPLATE_LABEL, PLACEHOLDERS } from '../post/posts.js';
import { generateGcode, checkTemplates, PostError } from '../post/generate.js';
import { getToolpath, toolpathsIdle } from './toolpath-service.js';
import { downloadText, safeFileName } from '../io/file-dialog.js';
import { openGcodePreview } from './gcode-preview.js';
import { openGcodeText } from './gcode-text.js';
import { SPLITS, toolCheck, splitJobs, leastTravelOrder, toolChanges } from '../post/split.js';
import { linkedOp, opTool } from '../toolpaths/params.js';
import { makeZip } from '../io/zip.js';

const SPLIT_LABEL = { combined: 'One file (all ticked operations)', operation: 'One file per operation (.zip)', tool: 'One file per tool (.zip)' };
const SPLIT_KEY = 'cam.post.split';

export function createPostPanel(store, container, { settings, setStatus, forceSoftware = false, onStockCheck = null }) {
  const ac = new AbortController(); const { signal } = ac; const on = (t, ev, fn) => t.addEventListener(ev, fn, { signal });
  const order = []; // operation ids in posting order
  const skipped = new Set();
  let last = null; let preview = null; let busy = false;

  const root = el('section', { class: 'panel post-panel', 'aria-label': 'G-code', 'data-role': 'post-panel' }, el('h2', { text: 'G-code' }));
  container.append(root);
  const msg = el('div', { class: 'form-status', role: 'status', 'data-role': 'post-message' });
  const say = (t, bad = false) => { msg.textContent = t; msg.className = `form-status${bad ? ' bad' : ''}`; setStatus(t, bad); };

  const postSel = el('select', { id: 'post-id', 'data-role': 'post-id' }, ...POST_IDS.map((id) => el('option', { value: id, text: POSTS[id].name })));
  const note = el('div', { class: 'hint', 'data-role': 'post-note' });
  const unitsSel = el('select', { id: 'post-units', 'data-role': 'post-units' }, el('option', { value: 'job', text: 'Same as the project' }), el('option', { value: 'mm', text: 'Millimetres (G21)' }), el('option', { value: 'in', text: 'Inches (G20)' }));
  const chk = (id, text, role) => { const c = el('input', { type: 'checkbox', id, 'data-role': role }); return { c, row: el('label', { for: id, class: 'check' }, c, ` ${text}`) }; };
  const arcs = chk('post-arcs', 'Arcs: write G2/G3 instead of short lines', 'post-arcs');
  const lineNo = chk('post-lineno', 'Line numbers (N10, N20 …)', 'post-lineno');
  const home = chk('post-home', 'Return to X0 Y0 at the end', 'post-home');
  const wait = el('input', { type: 'number', id: 'post-wait', min: '0', max: '60', step: '0.5', 'data-role': 'post-wait', style: 'width:5rem' });
  const dec = el('input', { type: 'number', id: 'post-dec', min: '0', max: '6', step: '1', placeholder: 'default', 'data-role': 'post-decimals', style: 'width:5rem' });
  const opsList = el('ul', { class: 'ops-list', 'data-role': 'post-ops' });
  const tplBox = el('details', { 'data-role': 'post-templates' }, el('summary', { text: 'Templates (editable)' }));
  const tplHelp = el('p', { class: 'hint' }, 'Placeholders: ', el('code', { text: PLACEHOLDERS.map((p) => `{{${p}}}`).join(' ') }));
  const tplErr = el('div', { class: 'tpl-error', role: 'alert', 'data-role': 'tpl-error' });
  const tplAreas = {}; const tplReset = {};
  tplBox.append(tplHelp);
  for (const key of TEMPLATE_KEYS) {
    const ta = el('textarea', { id: `tpl-${key}`, 'data-tpl': key, spellcheck: 'false', 'aria-label': TEMPLATE_LABEL[key] });
    const rs = el('button', { type: 'button', text: 'Reset', 'data-action': `tpl-reset-${key}`, title: 'Back to the built-in text for this post' });
    tplAreas[key] = ta; tplReset[key] = rs;
    tplBox.append(el('div', { class: 'row' }, el('label', { for: `tpl-${key}`, text: TEMPLATE_LABEL[key] }), rs), ta);
    on(ta, 'input', () => { settings.setTemplate(settings.get().post, key, ta.value); validateTemplates(); syncReset(); });
    on(rs, 'click', () => { settings.resetTemplate(settings.get().post, key); loadTemplates(); say(`${TEMPLATE_LABEL[key]} is back to the built-in text.`); });
  }
  tplBox.append(tplErr);
  const genBtn = el('button', { type: 'button', text: 'Preview', 'data-action': 'gcode-preview', title: 'Generate the G-code and open the 2D / 3D preview' });
  const dlBtn = el('button', { type: 'button', text: 'Download .nc', 'data-action': 'gcode-download' });
  const showBtn = el('button', { type: 'button', text: 'Show G-code', 'data-action': 'gcode-show', title: 'Generate the G-code of the ticked operations and show the text' });
  const stockBtn = el('button', { type: 'button', text: 'Check stock', 'data-action': 'stock-check', title: 'Simulate the ticked operations and show what is left: material the design needs cut but is not (red), and cuts deeper than the design allows (violet)' });
  const sampleBtn = el('button', { type: 'button', text: 'Load sample project', 'data-action': 'load-sample', title: 'Replace the project with a sample that uses drilling, V-carve, pocket and profile' });
  const stats = el('div', { class: 'hint', 'data-role': 'post-stats' });
  const sortBtn = el('button', { type: 'button', text: 'Least travel order', 'data-action': 'post-sort-travel', title: 'Reorder for the fewest tool changes and the shortest moves between operations (roughing / clearing stay first, cut-out profiles last)' });
  on(sortBtn, 'click', () => run(() => sortForTravel()));
  const toolNote = el('div', { class: 'hint', 'data-role': 'post-toolcheck', 'aria-live': 'polite' });
  let split = 'combined'; try { const v = localStorage.getItem(SPLIT_KEY); if (SPLITS.includes(v)) split = v; } catch { /* no storage */ }
  const splitSel = el('select', { id: 'post-split', 'data-role': 'post-split' }, ...SPLITS.map((v) => el('option', { value: v, text: SPLIT_LABEL[v] })));
  splitSel.value = split;
  on(splitSel, 'change', () => { split = splitSel.value; try { localStorage.setItem(SPLIT_KEY, split); } catch { /* no storage */ } dlBtn.textContent = split === 'combined' ? 'Download .nc' : 'Download .zip'; });
  root.append(
    el('div', { class: 'row' }, el('label', { for: 'post-id', text: 'Post-processor' }), postSel), note,
    el('div', { class: 'row' }, el('label', { for: 'post-units', text: 'Output units' }), unitsSel),
    arcs.row, lineNo.row, home.row,
    el('div', { class: 'row' }, el('label', { for: 'post-wait', text: 'Spindle wait (s)' }), wait, el('label', { for: 'post-dec', text: 'Decimals' }), dec),
    el('div', { text: 'Operations to post (in this order)' }), opsList, el('div', { class: 'btn-row' }, sortBtn), toolNote, tplBox,
    el('div', { class: 'row' }, el('label', { for: 'post-split', text: 'Save as' }), splitSel),
    el('div', { class: 'row' }, genBtn, showBtn, stockBtn, dlBtn, sampleBtn), stats, msg);
  dlBtn.textContent = split === 'combined' ? 'Download .nc' : 'Download .zip';

  function loadTemplates() { const id = settings.get().post; const t = settings.templatesFor(id); for (const k of TEMPLATE_KEYS) tplAreas[k].value = t[k]; validateTemplates(); syncReset(); }
  function syncReset() { const id = settings.get().post; for (const k of TEMPLATE_KEYS) tplReset[k].disabled = !settings.isEdited(id, k); }
  function validateTemplates() { const p = checkTemplates(settings.templatesFor(settings.get().post)); tplErr.textContent = p.join(' '); for (const k of TEMPLATE_KEYS) tplAreas[k].setAttribute('aria-invalid', String(p.some((m) => m.includes(TEMPLATE_LABEL[k]) || m.toLowerCase().includes(k.toLowerCase())))); return p; }

  function syncControls() {
    const s = settings.get(); postSel.value = s.post; unitsSel.value = s.units; arcs.c.checked = s.arcs; lineNo.c.checked = s.lineNumbers; home.c.checked = s.returnHome; wait.value = String(s.spindleWait); dec.value = s.decimals === null ? '' : String(s.decimals);
    note.textContent = POSTS[s.post].note || '';
  }
  function renderOps() {
    const ops = store.getState().operations; const ids = new Set(ops.map((o) => o.id));
    for (let i = order.length - 1; i >= 0; i--) if (!ids.has(order[i])) order.splice(i, 1);
    for (const o of ops) if (!order.includes(o.id)) order.push(o.id);
    opsList.replaceChildren();
    if (!ops.length) opsList.append(el('li', { class: 'hint', text: 'No operations yet. Create one in Operations, or load the sample project.' }));
    order.forEach((id, i) => {
      const o = ops.find((q) => q.id === id); const c = el('input', { type: 'checkbox', id: `post-op-${id}`, checked: !skipped.has(id), 'data-op': id });
      on(c, 'change', () => { if (c.checked) skipped.delete(id); else skipped.add(id); syncToolNote(); });
      const move = (d) => { const j = i + d; if (j < 0 || j >= order.length) return; [order[i], order[j]] = [order[j], order[i]]; renderOps(); };
      const up = el('button', { type: 'button', text: '↑', title: 'Run earlier', 'aria-label': `Move ${o.name} earlier`, disabled: i === 0 }); const dn = el('button', { type: 'button', text: '↓', title: 'Run later', 'aria-label': `Move ${o.name} later`, disabled: i === order.length - 1 });
      on(up, 'click', () => move(-1)); on(dn, 'click', () => move(1));
      const tool = store.getState().tools.find((t) => t.id === o.toolId);
      const save = el('button', { type: 'button', text: 'Save', title: `Download only "${o.name}" as its own .nc file`, 'aria-label': `Download ${o.name} on its own`, 'data-action': 'post-save-one', 'data-op': id });
      on(save, 'click', () => run(() => saveFiles([id], 'combined', true)));
      opsList.append(el('li', {}, c, el('label', { for: `post-op-${id}` }, `${i + 1}. ${o.name}`, el('span', { class: 'hint', text: ` · ${tool ? tool.name : 'no tool'}` })), up, dn, save));
    });
    syncToolNote();
  }
  /** Reorder the posting list: fewest tool changes, shortest jumps between operations, safe cutting order. */
  async function sortForTravel() {
    let s = store.getState();
    say('Calculating the toolpaths to measure the travel…');
    for (const o of s.operations) getToolpath(s, o, { run: true }); // where each one starts and ends
    await toolpathsIdle(); s = store.getState();
    const ops = order.map((id) => s.operations.find((o) => o.id === id)).filter(Boolean);
    const through = s.job.material.thickness - (s.job.units === 'in' ? 0.001 : 0.02);
    const ends = (o) => {
      const r = getToolpath(s, o); const m = r && r.ok ? r.moves.filter((x) => x.type !== 'rapid') : [];
      return m.length ? { start: m[0], end: m[m.length - 1] } : null;
    };
    const prereq = (o) => { const l = linkedOp(s.operations, o); if (!l) return null; if (o.type === 'pocket') return o.params.restFrom ? l.id : null; return l.type === 'pocket' || o.type === 'carve3d' ? l.id : null; };
    const jump = (list) => { let d = 0; let at = null; for (const o of list) { const e = ends(o); if (!e) continue; if (at) d += Math.hypot(e.start.x - at.x, e.start.y - at.y); at = e.end; } return d; };
    const sorted = leastTravelOrder(ops, { prereq, last: (o) => o.type === 'profile' && o.params.side !== 'inside' && o.params.depth >= through, ends });
    const before = { tc: toolChanges(ops), d: jump(ops) };
    const after = { tc: toolChanges(sorted), d: jump(sorted) };
    order.splice(0, order.length, ...sorted.map((o) => o.id));
    renderOps();
    const u = s.job.units;
    say(`Ordered for least travel: ${after.tc} tool change${after.tc === 1 ? '' : 's'} (was ${before.tc}), ${fmt(after.d, 1)} ${u} between operations (was ${fmt(before.d, 1)} ${u}).`);
  }
  const chosenIds = () => order.filter((id) => !skipped.has(id) && store.getState().operations.some((o) => o.id === id));
  function syncToolNote() {
    const s = store.getState(); const ops = chosenIds().map((id) => s.operations.find((o) => o.id === id));
    const c = toolCheck(ops, s.tools, (op) => order.indexOf(op.id) + 1);
    toolNote.textContent = c ? c.text : '';
    toolNote.className = c && !c.same ? 'hint warn' : 'hint';
  }

  /** Ask what to do when a combined file would mix tools: 'combine', 'tool' (one file per tool) or null (cancel). */
  function askMixedTools(text) {
    return new Promise((resolve) => {
      const dlg = el('dialog', { class: 'io-dialog', 'data-role': 'post-mixed-tools', 'aria-label': 'Different tools' });
      const done = (v) => { dlg.close(); dlg.remove(); resolve(v); };
      const b = (label, v, extra = {}) => { const x = el('button', { type: 'button', text: label, ...extra }); x.addEventListener('click', () => done(v)); return x; };
      dlg.append(el('h2', { text: 'The operations use different tools' }), el('p', { text }),
        el('p', { class: 'hint', text: 'Combined, the machine has to stop and change the tool (M6) between them: GRBL and many hobby machines cannot do that on their own. One file per tool lets you change the bit and re-zero Z between files.' }),
        el('div', { class: 'btn-row' }, b('One file per tool (.zip)', 'tool', { class: 'primary', 'data-action': 'mixed-per-tool' }), b('Combine anyway', 'combine', { 'data-action': 'mixed-combine' }), b('Cancel', null, { 'data-action': 'mixed-cancel' })));
      dlg.addEventListener('cancel', (e) => { e.preventDefault(); done(null); });
      document.body.append(dlg); dlg.showModal();
    });
  }

  /** Save the operations `ids` split as asked: one .nc when there is one file, else a .zip of .nc files. */
  async function saveFiles(ids, how, single = false) {
    const st = store.getState(); const ops = ids.map((id) => st.operations.find((o) => o.id === id)).filter(Boolean);
    if (!ops.length) throw new PostError(st.operations.length ? 'Tick at least one operation to post.' : 'There are no operations yet. Create one, or load the sample project.', 'empty');
    if (how === 'combined' && !single) {
      const c = toolCheck(ops, st.tools, (op) => order.indexOf(op.id) + 1);
      if (!c.same) { const pick = await askMixedTools(c.text); if (!pick) return say('Download cancelled.'); how = pick === 'tool' ? 'tool' : 'combined'; }
    }
    const prep = await prepare(ids);
    const post = settings.get().post;
    const files = splitJobs(ops, st.tools, how).map((f) => {
      const g = postJobs(prep, f.ops.map((o) => o.id));
      const name = safeFileName(single ? `${prep.state.projectName}-${f.ops[0].name}` : f.label ? `${prep.state.projectName}-${f.label}` : prep.state.projectName, `-${post}${g.ext}`);
      return { name, text: g.text, lines: g.lines };
    });
    const seen = new Map(); for (const f of files) { const k = f.name; const n = seen.get(k) || 0; seen.set(k, n + 1); if (n) f.name = f.name.replace(/(\.[^.]+)$/, `_${n + 1}$1`); }
    if (files.length === 1) { downloadText(files[0].name, files[0].text, 'text/plain'); return say(`Saved ${files[0].name} (${files[0].lines} lines).`); }
    const zipName = safeFileName(prep.state.projectName, `-${post}-${how === 'tool' ? 'per-tool' : 'per-operation'}.zip`);
    const blob = new Blob([makeZip(files)], { type: 'application/zip' });
    const url = URL.createObjectURL(blob); const a = el('a', { href: url, download: zipName }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    say(`Saved ${zipName}: ${files.length} files (${files.map((f) => f.name).join(', ')}).`);
  }

  /** Generate from the current project. Waits for the toolpath workers, refuses (with the reason) when anything is wrong. */
  /** Calculate (and check) the toolpaths of the operations `ids`; returns {state, jobs}. */
  async function prepare(ids) {
    const problems = validateTemplates(); if (problems.length) throw new PostError(`Fix the templates first: ${problems[0]}`, 'template');
    const state = store.getState(); const chosen = ids.map((id) => state.operations.find((o) => o.id === id)).filter(Boolean);
    if (!chosen.length) throw new PostError(state.operations.length ? 'Tick at least one operation to post.' : 'There are no operations yet. Create one, or load the sample project.', 'empty');
    for (const o of chosen) getToolpath(state, o, { run: true }); await toolpathsIdle(); // 3D operations not calculated yet are calculated now
    const jobs = chosen.map((o) => { const r = getToolpath(store.getState(), o); const tool = opTool(o, state.tools.find((t) => t.id === o.toolId)); if (!r || r.pending || !r.ok) throw new PostError(`"${o.name}" has no valid toolpath${r && r.errors && r.errors[0] ? `: ${r.errors[0].message || r.errors[0]}` : ''}.`, 'empty'); return { op: o, tool, moves: r.moves }; });
    return { state, jobs };
  }
  /** G-code for some of the prepared jobs (by operation id). */
  function postJobs(prep, ids) {
    const s = settings.get(); const opt = { units: s.units, arcs: s.arcs, lineNumbers: s.lineNumbers, returnHome: s.returnHome, spindleWait: s.spindleWait, ...(s.decimals === null ? {} : { decimals: s.decimals }) };
    return generateGcode({ state: prep.state, jobs: ids.map((id) => prep.jobs.find((j) => j.op.id === id)), post: s.post, options: opt, templates: settings.templatesFor(s.post) });
  }
  async function generate() {
    const ids = chosenIds(); const prep = await prepare(ids); const state = prep.state;
    const result = postJobs(prep, ids);
    last = { result, state, tools: new Map(state.tools.map((t) => [t.id, t])) };
    const k = result.stats; stats.textContent = `${result.lines} lines · ${k.arcs} arcs · ${k.tools} tool${k.tools === 1 ? '' : 's'} · about ${fmt(k.minutes, 1)} min of cutting`;
    return last;
  }
  async function run(fn) {
    if (busy) return; busy = true; genBtn.disabled = dlBtn.disabled = true;
    try { await fn(); } catch (e) { say(e instanceof PostError ? e.message : `Could not create the G-code: ${e.message || e}`, true); } finally { busy = false; genBtn.disabled = dlBtn.disabled = false; }
  }
  on(genBtn, 'click', () => run(async () => { const g = await generate(); if (preview) preview.close(); preview = openGcodePreview({ ...g, forceSoftware, onClose: () => { preview = null; } }); say('G-code ready. Use the slider or Play to watch the cut.'); }));
  on(dlBtn, 'click', () => run(() => saveFiles(chosenIds(), split)));
  on(showBtn, 'click', () => run(() => showGcode(chosenIds())));
  on(stockBtn, 'click', () => run(async () => {
    const ids = chosenIds(); let state = store.getState();
    if (!ids.length) throw new PostError(state.operations.length ? 'Tick at least one operation to check.' : 'There are no operations yet.', 'empty');
    say('Calculating the toolpaths and simulating the cut…');
    for (const id of ids) { const o = state.operations.find((x) => x.id === id); if (o) getToolpath(state, o, { run: true }); }
    await toolpathsIdle(); state = store.getState();
    const jobs = []; const bad = [];
    for (const id of ids) {
      const o = state.operations.find((x) => x.id === id); if (!o) continue; const r = getToolpath(state, o);
      if (!r || r.pending || !r.ok) { bad.push(o.name); continue; }
      jobs.push({ op: o, tool: opTool(o, state.tools.find((t) => t.id === o.toolId)), moves: r.moves });
    }
    if (!jobs.length) throw new PostError(`No operation has a valid toolpath to check${bad.length ? ` (${bad.join(', ')})` : ''}.`, 'empty');
    await new Promise((res) => setTimeout(res, 0)); // let the message show
    if (onStockCheck) onStockCheck({ state, jobs });
    if (bad.length) say(`Not checked (no valid toolpath): ${bad.join(', ')}.`, true);
  }));
  /** Generate the G-code of the operations `ids` (in posting order) and show its text. */
  async function showGcode(ids) {
    const st = store.getState(); ids = order.filter((id) => ids.includes(id)).concat(ids.filter((id) => !order.includes(id)));
    const prep = await prepare(ids); const g = postJobs(prep, ids);
    const one = ids.length === 1 ? st.operations.find((o) => o.id === ids[0]) : null;
    const post = settings.get().post;
    const name = safeFileName(one ? `${prep.state.projectName}-${one.name}` : prep.state.projectName, `-${post}${g.ext}`);
    const c = toolCheck(prep.jobs.map((j) => j.op), st.tools, (op) => order.indexOf(op.id) + 1);
    openGcodeText({ title: one ? `G-code: ${one.name}` : `G-code: ${ids.length} operations`, text: g.text, fileName: name, note: `${POSTS[post].name} · ${g.lines} lines · about ${fmt(g.stats.minutes, 1)} min of cutting${c && !c.same ? ` · ${c.text}` : ''}` });
    say(`G-code shown (${g.lines} lines).`);
  }

  // settings controls
  const upd = (patch) => { settings.set(patch); syncControls(); };
  on(postSel, 'change', () => { upd({ post: postSel.value }); loadTemplates(); });
  on(unitsSel, 'change', () => upd({ units: unitsSel.value })); on(arcs.c, 'change', () => upd({ arcs: arcs.c.checked })); on(lineNo.c, 'change', () => upd({ lineNumbers: lineNo.c.checked })); on(home.c, 'change', () => upd({ returnHome: home.c.checked }));
  on(wait, 'change', () => { const v = Number(wait.value); if (wait.value.trim() !== '' && Number.isFinite(v)) upd({ spindleWait: v }); else syncControls(); });
  on(dec, 'change', () => { const t = dec.value.trim(); upd({ decimals: t === '' ? null : Number(t) }); });
  const unsub = store.subscribe(renderOps);
  syncControls(); loadTemplates(); renderOps();
  return {
    root, generate, saveFiles, showGcode: (ids) => run(() => showGcode(ids)), sampleButton: sampleBtn, order, skipped, getLast: () => last, getPreview: () => preview, say,
    destroy() { ac.abort(); unsub(); if (preview) preview.close(); root.remove(); },
  };
}
