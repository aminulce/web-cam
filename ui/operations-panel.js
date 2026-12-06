/** Operations: create profile / pocket / drill / engrave / V-carve operations from the selected shapes, edit them, preview the result. */
import { el, fmt } from './dom.js';
import { OP_TYPES, OP_LABEL, MODEL_OPS, linkedOp, BACKGROUNDS, CARVE_PASSES, SIDES, DIRECTIONS, ENTRIES, ORDERS, CLEAR_ORDERS, STRATEGIES, LEADS, RETRACTS, TRAVELS, TOOLS_FOR, toolProblem } from '../toolpaths/params.js';
import { openInlayDialog } from './inlay-dialog.js';
import { numberField, selectField, textField, checkField, errorText } from './fields.js';
import { getToolpath, cancelOperation, recomputeOperation, calculateOperation, onToolpathChange } from './toolpath-service.js';

const LABEL = {
  travel: { clearance: 'Just above the material', safe: 'Retract to safe Z' },
  side: { outside: 'Outside', inside: 'Inside', on: 'On the line' },
  direction: { climb: 'Climb', conventional: 'Conventional' },
  entry: { plunge: 'Plunge', ramp: 'Ramp' },
  order: { contour: 'Contour by contour', level: 'Level by level' },
  clearOrder: { 'outside-in': 'Outside in', 'inside-out': 'Inside out' },
  strategy: { offset: 'Offset (concentric)', raster: 'Raster (parallel lines)' },
  leadIn: { none: 'No lead-in', arc: 'Arc lead-in', line: 'Line lead-in' },
  leadOut: { none: 'No lead-out', arc: 'Arc lead-out', line: 'Line lead-out' },
  retract: { full: 'Full retract each peck', chip: 'Short chip-break lift' },
  pass: { both: 'Rough and finish with this tool', rough: 'Roughing only (leave stock for finishing)', finish: 'Finishing only' },
  background: { keep: 'Leave the material around the model', cut: 'Cut it down to the model\'s lowest point' },
};
const opts = (values, labels) => values.map((v) => [v, labels[v]]);
const fmtTime = (min) => (min < 1 ? `${Math.round(min * 60)} s` : `${Math.floor(min)} min ${Math.round((min % 1) * 60)} s`);

/** Which fields each operation type shows. */
const SHOWN = {
  profile: ['depth', 'startDepth', 'stepdown', 'allowance', 'side', 'direction', 'entry', 'rampAngle', 'order', 'clearance', 'tabs', 'tabCount', 'tabWidth', 'tabHeight', 'leadIn', 'leadOut', 'leadRadius', 'travel', 'optimize', 'feedXY', 'feedZ', 'rpm'],
  pocket: ['restFrom', 'depth', 'startDepth', 'stepdown', 'allowance', 'direction', 'entry', 'rampAngle', 'clearOrder', 'stepover', 'strategy', 'rasterAngle', 'clearance', 'travel', 'optimize', 'feedXY', 'feedZ', 'rpm'],
  drill: ['depth', 'startDepth', 'stepdown', 'retract', 'retractGap', 'clearance', 'travel', 'optimize', 'feedXY', 'feedZ', 'rpm'],
  engrave: ['depth', 'startDepth', 'stepdown', 'entry', 'rampAngle', 'clearance', 'travel', 'optimize', 'feedXY', 'feedZ', 'rpm'],
  vcarve: ['depth', 'startDepth', 'flatDepth', 'clearWith', 'clearTool', 'tolerance', 'clearance', 'travel', 'optimize', 'feedXY', 'feedZ', 'rpm'],
  carve3d: ['pass', 'restFrom', 'depth', 'startDepth', 'stepdown', 'allowance', 'pitch', 'rasterAngle', 'zigzag', 'background', 'tolerance', 'clearance', 'travel', 'feedXY', 'feedZ', 'rpm'],
};
const NAME_OF = { depth: { drill: 'Hole depth', vcarve: 'Maximum depth', carve3d: 'Deepest cut' }, stepdown: { drill: 'Peck depth', carve3d: 'Depth per pass' }, allowance: { carve3d: 'Stock to leave for finishing' }, restFrom: { pocket: 'Rest machining after', carve3d: 'After roughing' }, startDepth: { carve3d: 'Model top below the surface', vcarve: 'Start depth (inlay plug; 0 = surface)' }, rasterAngle: { carve3d: 'Pass angle (°)' } };
const DEFAULT_NAME = { allowance: 'Allowance (stock to leave)', depth: 'Cut depth', stepdown: 'Stepdown', startDepth: 'Start depth', rasterAngle: 'Raster angle (°)' };
const BUTTON_HINT = {
  profile: 'Cut around or inside the selected shapes', pocket: 'Clear the inside of the selected shapes',
  drill: 'Drill a hole at the centre of each selected shape', engrave: 'Follow the selected lines and outlines at constant depth with a V-bit',
  vcarve: 'V-carve the inside of the selected shapes with a V-bit (depth follows the width)',
  carve3d: 'Carve the selected 3D model (2.5D relief) with one tool: the V-bit, ball nose or end mill follows its surface in parallel passes',
};

export function createOperationsPanel(store, container, { showGcode = null, getSelection, setStatus, requestDraw, library = null, getModelSelection = () => null }) {
  let selectedId = null;
  const hidden = new Set(); // operations whose toolpath is not drawn (view state only)
  let newToolId = '';
  const state = () => store.getState();
  const op = () => state().operations.find((o) => o.id === selectedId) || null;
  const msg = el('div', { class: 'form-status', role: 'status', 'data-role': 'ops-message' });
  const say = (text, bad = false) => {
    msg.textContent = text;
    msg.className = `form-status${bad ? ' bad' : ''}`;
    setStatus(text, bad);
  };

  // ---- creation
  const toolSel = el('select', { id: 'new-op-tool', 'aria-label': 'Tool for new operation', 'data-role': 'new-op-tool' });
  toolSel.addEventListener('change', () => { newToolId = toolSel.value; });

  /** The tool to use for a new operation of this type: the chosen one when it fits, else the first project tool that fits, else a library tool to add. */
  function pickTool(s, type, pass = 'both') {
    const chosen = s.tools.find((t) => t.id === newToolId);
    if (type === 'carve3d' && pass === 'rough') { // roughing: the biggest end mill (or ball nose) there is
      const big = (list) => list.slice().sort((a, b) => b.diameter - a.diameter)[0];
      const own = big(s.tools.filter((t) => t.type === 'endmill')) || big(s.tools.filter((t) => t.type === 'ballnose'));
      if (own) return { id: own.id };
      const lib = big((library ? library.list(s.job.units) : []).map((x) => x.template).filter((t) => t.type === 'endmill'));
      const mm = s.job.units !== 'in';
      return { add: lib || { type: 'endmill', name: mm ? '6 mm end mill' : '1/4" end mill', diameter: mm ? 6 : 0.25 } };
    }
    if (type === 'carve3d' && !(chosen && (chosen.type === 'vbit' || chosen.type === 'ballnose'))) { // a relief is finished with a V-bit or ball nose when the project has one
      const fine = s.tools.find((t) => t.type === 'vbit') || s.tools.find((t) => t.type === 'ballnose');
      if (fine) return { id: fine.id };
      if (pass === 'finish') { // finishing needs a fine tool: add a V-bit
        const lib = (library ? library.list(s.job.units) : []).map((x) => x.template).find((t) => t.type === 'vbit');
        const mm = s.job.units !== 'in';
        return { add: lib || { type: 'vbit', name: '60° V-bit', diameter: mm ? 6.35 : 0.25, angle: 60, tip: 0 } };
      }
    }
    if (chosen && !toolProblem(type, chosen)) return { id: chosen.id };
    const fit = s.tools.find((t) => !toolProblem(type, t));
    if (fit) return { id: fit.id };
    const wanted = TOOLS_FOR[type];
    const templates = library ? library.list(s.job.units) : [];
    const t = wanted.map((w) => templates.find((x) => x.template.type === w)).find(Boolean);
    return t ? { add: t.template } : { add: { type: wanted[0], ...(wanted[0] === 'vbit' ? { diameter: s.job.units === 'in' ? 0.25 : 6.35, angle: 60, tip: 0 } : {}) } };
  }
  /** A 3D carve of a model: the given one, else the selected one, else the only one. */
  function createCarve(reliefId = null, extra = {}, coalesceKey = null, pass = 'both') {
    const s = state();
    const id = reliefId || getModelSelection() || (s.reliefs.length === 1 ? s.reliefs[0].id : null);
    const rec = s.reliefs.find((r) => r.id === id);
    if (!rec) return say(s.reliefs.length ? 'Select a 3D model first (click it on the canvas, in the 3D view or in the 3D models window).' : 'Import a 3D model first (Home > 3D model).', true);
    const tall = rec.zMax - rec.zMin; const t = s.job.material.thickness;
    const depth = Math.max(Math.min(t, tall > 0 ? tall : t), s.job.units === 'in' ? 0.004 : 0.1);
    const word = { both: '3D carve', rough: '3D roughing', finish: '3D finishing' }[pass];
    const more = { pass };
    if (pass === 'finish') { // finish after the latest roughing of this model
      const ro = s.operations.filter((o) => o.type === 'carve3d' && o.reliefId === rec.id && o.params.pass === 'rough').at(-1);
      more.restFrom = ro ? ro.id : '';
    }
    const made = create('carve3d', [], { reliefId: rec.id, name: `${word} ${rec.name}`.slice(0, 190), ...extra, params: { depth: +depth.toFixed(4), ...more, ...(extra.params || {}) } }, coalesceKey);
    if (pass === 'rough' && made) { // finishing passes of this model made before, with no roughing yet, now follow this one
      const st = state(); const id = st.operations.at(-1).id;
      for (const o of st.operations) if (o.type === 'carve3d' && o.reliefId === rec.id && o.params.pass === 'finish' && !o.params.restFrom) store.tryDispatch({ type: 'ops/update', id: o.id, patch: { params: { restFrom: id } } });
      selectedId = id; render(state());
    }
    return made;
  }
  function inlay() {
    const ids = getSelection();
    if (!ids.length) return say('Select the shapes (artwork) for the inlay first.', true);
    return openInlayDialog({ store, shapeIds: ids, library, say, done: (r) => { selectedId = r.pocket; render(state()); requestDraw(); } });
  }
  const createRough = (reliefId = null) => createCarve(reliefId, {}, null, 'rough');
  const createFinish = (reliefId = null) => createCarve(reliefId, {}, null, 'finish');
  function create(type, shapeIds = getSelection(), extra = {}, coalesceKey = null) {
    if (type === 'carve3d' && !extra.reliefId) return createCarve(null, extra, coalesceKey);
    const s = state();
    if (!s.tools.length && (type === 'profile' || type === 'pocket')) return say('Add a tool first (Tool library).', true);
    if (!MODEL_OPS.includes(type) && !shapeIds.length) return say('Select one or more shapes first.', true);
    const pass = type === 'carve3d' ? (extra.params && extra.params.pass) || 'both' : null;
    const pick = pickTool(s, type, pass);
    if (pass === 'rough') { // a roughing stepover of 40 % of the diameter and stock left for the finishing tool
      const t = pick.add || s.tools.find((x) => x.id === pick.id); const mm = s.job.units !== 'in';
      extra = { ...extra, params: { pitch: +((t.diameter || (mm ? 6 : 0.25)) * 0.4).toFixed(mm ? 3 : 4), allowance: mm ? 0.5 : 0.02, ...extra.params } };
    }
    if (pick.add && (type === 'profile' || type === 'pocket')) return say(`None of the project's tools can ${type === 'pocket' ? 'pocket' : 'profile'}; add a flat end mill or ball nose first.`, true);
    const actions = [];
    let toolId = pick.id;
    if (pick.add) { toolId = `t${s.nextId}`; actions.push({ type: 'tools/add', tool: pick.add }); }
    actions.push({ type: 'ops/add', op: { type, shapeIds, toolId, ...extra } });
    const r = store.tryDispatch({ type: 'batch', actions }, coalesceKey ? { coalesceKey } : undefined);
    if (!r.ok) return say(errorText(r), true);
    selectedId = store.getState().operations.at(-1).id;
    const then = ' Set the options, then press Calculate toolpath.';
    const label = { rough: '3D roughing', finish: '3D finishing' }[pass] || OP_LABEL[type];
    say((pick.add ? `Added ${label} operation and a ${pick.add.name || pick.add.type} tool for it.` : `Added ${label} operation.`) + then);
    render(store.getState());
    requestDraw();
    return true;
  }
  const btn = (text, onclick, extra = {}) => el('button', { type: 'button', text, onclick, ...extra });

  // ---- editor
  const patchOp = (p, key) => {
    const r = store.tryDispatch({ type: 'ops/update', id: selectedId, patch: p }, { coalesceKey: `op:${selectedId}:${key}` });
    return r.ok ? null : errorText(r);
  };
  const patchParam = (key, v) => patchOp({ params: { [key]: v } }, key);
  const P = (key) => op().params[key];
  const fieldsByKey = {};
  const lengthKeys = [];
  const addLen = (key, label) => { lengthKeys.push(key); fieldsByKey[key] = numberField({ label, name: `op-${key}`, get: () => P(key), commit: (v) => patchParam(key, v), unit: 'mm' }); };
  const addNum = (key, label, o = {}) => { fieldsByKey[key] = numberField({ label, name: `op-${key}`, get: () => P(key), commit: (v) => patchParam(key, v), ...o }); };
  const addSel = (key, label, values, labels) => { fieldsByKey[key] = selectField({ label, name: `op-${key}`, options: opts(values, labels), get: () => P(key), commit: (v) => patchParam(key, v) }); };
  const addChk = (key, label) => { fieldsByKey[key] = checkField({ label, name: `op-${key}`, get: () => P(key), commit: (v) => patchParam(key, v) }); };
  addLen('depth', 'Cut depth'); addLen('startDepth', 'Start depth'); addLen('stepdown', 'Stepdown'); addLen('allowance', 'Allowance (stock to leave)');
  addLen('clearance', 'Clearance above cut'); addLen('tabWidth', 'Tab width'); addLen('tabHeight', 'Tab height'); addLen('leadRadius', 'Lead radius');
  addLen('retractGap', 'Chip-break lift'); addLen('flatDepth', 'Level depth (flat bottom; 0 = pointed V)'); addLen('tolerance', 'Path tolerance');
  addNum('rampAngle', 'Ramp angle (°)', { unit: '°' });
  addNum('rasterAngle', 'Raster angle (°)', { unit: '°' });
  addNum('tabCount', 'Tabs per contour');
  addNum('stepover', 'Stepover (% of diameter)', { unit: '%', show: (v) => String(+(v * 100).toFixed(6)), toStored: (v) => v / 100 });
  addSel('side', 'Cut side', SIDES, LABEL.side); addSel('direction', 'Direction', DIRECTIONS, LABEL.direction); addSel('entry', 'Entry', ENTRIES, LABEL.entry);
  addSel('order', 'Pass order', ORDERS, LABEL.order); addSel('clearOrder', 'Clearing order', CLEAR_ORDERS, LABEL.clearOrder);
  addSel('strategy', 'Clearing strategy', STRATEGIES, LABEL.strategy); addSel('leadIn', 'Lead-in', LEADS, LABEL.leadIn); addSel('leadOut', 'Lead-out', LEADS, LABEL.leadOut);
  addSel('retract', 'Peck retract', RETRACTS, LABEL.retract); addSel('travel', 'Travel between cuts', TRAVELS, LABEL.travel);
  addLen('pitch', 'Stepover distance'); addChk('zigzag', 'Cut in both directions (zig-zag)'); addSel('background', 'Around the model', BACKGROUNDS, LABEL.background);
  addSel('pass', 'Passes', CARVE_PASSES, LABEL.pass);
  fieldsByKey.restFrom = selectField({ label: 'After roughing', name: 'op-restFrom', options: [['', 'None']], get: () => P('restFrom'), commit: (v) => patchParam('restFrom', v) });
  addNum('feedXY', 'Cutting feed', { unit: 'mm/min' }); addNum('feedZ', 'Plunge feed', { unit: 'mm/min' }); addNum('rpm', 'Spindle speed', { unit: 'rpm' });
  addChk('optimize', 'Shortest-travel cutting order'); addChk('tabs', 'Hold the part with tabs'); addChk('clearFlat', 'Clear the flat floor');
  // V-carve: who clears the level area (the flat floor at the level depth, or at the maximum depth where the V would go deeper)
  const clearingOf = (o) => linkedOp(state().operations, o);
  fieldsByKey.clearWith = selectField({
    label: 'Clear the level area with', name: 'op-clearWith',
    options: [['vbit', 'The V-bit (one tool)'], ['tool', 'A separate clearing bit'], ['none', "Don't clear it"]],
    get: () => (clearingOf(op()) ? 'tool' : P('clearFlat') ? 'vbit' : 'none'),
    commit: (v) => setClearing(v),
  });
  fieldsByKey.clearTool = selectField({
    label: 'Clearing bit', name: 'op-clearTool', options: [],
    get: () => { const c = clearingOf(op()); return c ? c.toolId : ''; },
    commit: (v) => { const c = clearingOf(op()); if (!c) return 'choose "A separate clearing bit" first'; const r = store.tryDispatch({ type: 'ops/update', id: c.id, patch: { toolId: v } }); return r.ok ? null : errorText(r); },
  });
  /** The end mill for a new clearing pass: the biggest one in the project, else from the library, else a new 3 mm (1/8") one. */
  function pickClearingTool(s) {
    const big = (list) => list.slice().sort((a, b) => b.diameter - a.diameter)[0];
    const own = big(s.tools.filter((t) => t.type === 'endmill'));
    if (own) return { id: own.id };
    const lib = big((library ? library.list(s.job.units) : []).map((x) => x.template).filter((t) => t.type === 'endmill'));
    const mm = s.job.units !== 'in';
    return { add: lib || { type: 'endmill', name: mm ? '3 mm end mill' : '1/8" end mill', diameter: mm ? 3 : 0.125 } };
  }
  function setClearing(v) {
    const o = op(); const s = state(); const c = clearingOf(o);
    const actions = [];
    if (v === 'tool') {
      if (c) return null;
      const pick = pickClearingTool(s);
      let toolId = pick.id;
      if (pick.add) { toolId = `t${s.nextId}`; actions.push({ type: 'tools/add', tool: pick.add }); }
      actions.push({ type: 'ops/add', op: { type: 'pocket', name: `Clearing for ${o.name}`.slice(0, 190), shapeIds: o.shapeIds, toolId, before: o.id, params: { vcarveFrom: o.id } } });
      if (!o.params.clearFlat) actions.push({ type: 'ops/update', id: o.id, patch: { params: { clearFlat: true } } });
    } else {
      if (c) actions.push({ type: 'ops/remove', ids: [c.id] });
      if (o.params.clearFlat !== (v === 'vbit')) actions.push({ type: 'ops/update', id: o.id, patch: { params: { clearFlat: v === 'vbit' } } });
    }
    if (!actions.length) return null;
    const r = store.tryDispatch({ type: 'batch', actions });
    if (!r.ok) return errorText(r);
    if (v === 'tool') { const n = clearingOf(op()); const t = n && state().tools.find((x) => x.id === n.toolId); say(`Added "${n.name}": ${t ? t.name : 'an end mill'} clears the level area first, then the V-bit cuts the walls and the corners it cannot reach.${pick2(t)}`); }
    else say(v === 'vbit' ? 'The V-bit clears the level area itself.' : 'The level area is not cleared.');
    render(state()); requestDraw();
    return null;
  }
  /** A rest pocket after the selected pocket: the biggest end mill that is smaller than its tool. */
  function addRest() {
    const o = op(); const s = state();
    if (!o || o.type !== 'pocket' || o.params.vcarveFrom) { say('Select a pocket operation first: rest machining cleans up after it with a smaller end mill.', true); return; }
    const big = s.tools.find((t) => t.id === o.toolId);
    const smaller = (list) => list.filter((t) => t.type === 'endmill' && t.diameter < big.diameter).sort((a, b) => b.diameter - a.diameter)[0];
    const actions = []; let toolId;
    const own = smaller(s.tools);
    if (own) toolId = own.id;
    else {
      const mm = s.job.units !== 'in';
      const lib = smaller((library ? library.list(s.job.units) : []).map((x) => x.template).filter((t) => !s.tools.some((y) => y.name === t.name)));
      const half = { type: 'endmill', name: mm ? `${+(big.diameter / 2).toFixed(2)} mm end mill` : `${+(big.diameter / 2).toFixed(4)}" end mill`, diameter: +(big.diameter / 2).toFixed(mm ? 2 : 4) };
      toolId = `t${s.nextId}`; actions.push({ type: 'tools/add', tool: lib || half });
    }
    const idx = s.operations.indexOf(o); const after = s.operations[idx + 1];
    actions.push({ type: 'ops/add', op: { type: 'pocket', name: `Rest of ${o.name}`.slice(0, 190), shapeIds: o.shapeIds.slice(), toolId, ...(after ? { before: after.id } : {}), params: { restFrom: o.id, depth: o.params.depth, startDepth: o.params.startDepth, allowance: o.params.allowance, direction: o.params.direction } } });
    const r = store.tryDispatch({ type: 'batch', actions });
    if (!r.ok) { say(errorText(r), true); return; }
    const n = state().operations.find((x) => x.params && x.params.restFrom === o.id && !s.operations.some((y) => y.id === x.id));
    const nt = n && state().tools.find((t) => t.id === n.toolId);
    if (n) selectedId = n.id;
    say(`Added "${n ? n.name : 'rest pocket'}": ${nt ? nt.name : 'a smaller end mill'} cuts only what ${big.name} leaves in the corners. Change its tool here if you like, then Calculate.`);
    render(state()); requestDraw();
  }
  const pick2 = (t) => (t ? ' Change the clearing bit here, or edit the clearing operation for its stepover and stepdown.' : '');
  const nameF = textField({ label: 'Name', name: 'op-name', get: () => op().name, commit: (v) => patchOp({ name: v }, 'name') });
  const toolF = selectField({ label: 'Tool', name: 'op-tool', options: [], get: () => op().toolId, commit: (v) => patchOp({ toolId: v }, 'toolId') });
  const shapesText = el('div', { class: 'stats', 'data-role': 'op-shapes' });
  const useSelBtn = btn('Use selected shapes', () => {
    const ids = getSelection();
    if (!ids.length) return say('Select one or more shapes first.', true);
    const e = patchOp({ shapeIds: ids }, 'shapeIds');
    if (e) say(e, true); else say('Operation shapes updated.');
  }, { 'data-action': 'use-selected-shapes' });
  const delBtn = btn('Delete operation', () => {
    const o = op();
    if (!o) return;
    cancelOperation(o);
    const r = store.tryDispatch({ type: 'ops/remove', ids: [o.id] });
    if (!r.ok) return say(errorText(r), true);
    selectedId = null;
    say(`Deleted "${o.name}".`);
    render(store.getState());
    requestDraw();
  }, { 'data-action': 'delete-operation' });
  const cancelBtn = btn('Cancel', () => { const o = op(); if (o) { cancelOperation(o); say('Toolpath calculation cancelled. Change the operation to calculate again.'); } }, { 'data-action': 'cancel-toolpath' });
  const calcBtn = btn('Calculate toolpath', () => { const o = op(); if (o) { calculateOperation(state(), o); recompute(); } }, { 'data-action': 'calculate-toolpath', class: 'primary' });
  const calcAllBtn = btn('Calculate all', () => calculateAll(), { 'data-action': 'calculate-all', title: 'Calculate the toolpaths of every operation that is not calculated yet' });
  function calculateAll() {
    const s = state(); let n = 0;
    for (const o of s.operations) { const r = getToolpath(s, o); if (r.waiting || r.cancelled) { calculateOperation(s, o); n++; } }
    say(n ? `Calculating ${n} toolpath${n === 1 ? '' : 's'}…` : s.operations.length ? 'All toolpaths are already calculated.' : 'There are no operations yet.');
    recompute();
  }
  const showBtn = btn('Show G-code', () => { const o = op(); if (o && showGcode) showGcode([o.id]); }, { 'data-action': 'show-op-gcode', title: 'The G-code of this operation on its own (calculates it first if needed)' });
  const restBtn = btn('Rest machining', () => addRest(), { 'data-action': 'add-rest', title: 'Add a pocket with a smaller end mill that cuts only the corners this pocket\'s tool cannot reach' });
  const retryBtn = btn('Recalculate', () => { const o = op(); if (o) { recomputeOperation(o); recompute(); } }, { 'data-action': 'recalculate-toolpath' });
  const bar = el('progress', { max: '1', value: '0', 'data-role': 'op-progress', 'aria-label': 'Toolpath calculation progress' });
  const progressRow = el('div', { class: 'progress-row hidden', 'data-role': 'op-progress-row' }, bar, cancelBtn);
  const stats = el('div', { class: 'stats', 'data-role': 'op-stats', 'aria-live': 'polite' });
  const errorsList = el('ul', { class: 'warnings bad', 'data-role': 'op-errors' });
  const warnings = el('ul', { class: 'warnings', 'data-role': 'op-warnings' });
  const grid = el('div', { class: 'grid2' }, ...Object.values(fieldsByKey).map((f) => f.node));
  const editor = el('div', { class: 'editor hidden', 'data-role': 'op-editor' },
    nameF.node, toolF.node, shapesText, useSelBtn, grid, progressRow, stats, errorsList, warnings, el('div', { class: 'btn-row' }, calcBtn, retryBtn, showBtn, restBtn, delBtn));

  const list = el('ul', { class: 'item-list', 'aria-label': 'Operations', 'data-role': 'op-list' });
  container.append(el('section', { class: 'panel', id: 'ops-panel' },
    el('h2', { text: 'Operations' }),
    el('label', { for: 'new-op-tool', text: 'Tool for new operations' }), toolSel,
    el('div', { class: 'btn-row' }, ...OP_TYPES.map((t) => btn(OP_LABEL[t], () => create(t), { 'data-action': `add-${t}`, title: BUTTON_HINT[t] })),
      btn('Inlay', () => inlay(), { 'data-action': 'add-inlay', title: 'V-carve inlay from the selected shapes: a pocket, and a mirrored plug that fits it' }),
      btn('3D roughing', () => createRough(), { 'data-action': 'add-carve3d-rough', title: 'Rough the selected 3D model with the biggest end mill, leaving stock for finishing' }),
      btn('3D finishing', () => createFinish(), { 'data-action': 'add-carve3d-finish', title: 'Finish the selected 3D model with a V-bit or ball nose, after its roughing' })),
    el('div', { class: 'btn-row' }, calcAllBtn), list, editor, msg));

  let lastDrawnPending = false;
  function renderEditor(s) {
    const o = op();
    editor.classList.toggle('hidden', !o);
    if (!o) return;
    toolF.setOptions(s.tools.map((t) => [t.id, `${t.name} (⌀${t.diameter} ${s.job.units})`]));
    nameF.sync(); toolF.sync();
    const u = s.job.units;
    const shown = new Set(SHOWN[o.type]);
    if (o.type === 'carve3d') { // stock to leave only when roughing; which roughing it follows only when finishing
      if (o.params.pass !== 'rough') shown.delete('allowance');
      if (o.params.pass !== 'finish') shown.delete('restFrom');
      fieldsByKey.restFrom.setOptions([['', 'None (cut the full depth)'], ...s.operations.filter((x) => x !== o && x.type === 'carve3d' && x.reliefId === o.reliefId).map((x) => [x.id, x.name])]);
    }
    for (const [key, f] of Object.entries(fieldsByKey)) {
      f.node.classList.toggle('hidden', !shown.has(key));
      if (!shown.has(key)) continue;
      const lab = f.node.querySelector('label');
      if (lab && NAME_OF[key] && NAME_OF[key][o.type]) lab.textContent = NAME_OF[key][o.type]; else if (lab && NAME_OF[key]) lab.textContent = DEFAULT_NAME[key];
      f.sync(lengthKeys.includes(key) ? u : undefined);
    }
    { // feeds: this operation's own, or the tool's (0)
      const t = s.tools.find((x) => x.id === o.toolId);
      const lab = (key, text, v) => { const l = fieldsByKey[key].node.querySelector('label'); if (l) l.textContent = t ? `${text} (0 = the tool's ${v})` : text; };
      lab('feedXY', 'Cutting feed', t && t.feedXY); lab('feedZ', 'Plunge feed', t && t.feedZ); lab('rpm', 'Spindle speed', t && t.rpm);
      fieldsByKey.feedXY.sync(`${u}/min`); fieldsByKey.feedZ.sync(`${u}/min`);
    }
    if (shown.has('rampAngle')) fieldsByKey.rampAngle.node.classList.toggle('hidden', o.params.entry !== 'ramp');
    if (o.type === 'profile') {
      const t = Boolean(o.params.tabs);
      for (const k of ['tabCount', 'tabWidth', 'tabHeight']) fieldsByKey[k].node.classList.toggle('hidden', !t);
      const lead = o.params.leadIn !== 'none' || o.params.leadOut !== 'none';
      fieldsByKey.leadRadius.node.classList.toggle('hidden', !lead);
    }
    if (o.type === 'vcarve') {
      const c = clearingOf(o);
      fieldsByKey.clearTool.node.classList.toggle('hidden', !c);
      if (c) { fieldsByKey.clearTool.setOptions(s.tools.filter((t) => t.type === 'endmill' || t.type === 'ballnose').map((t) => [t.id, `${t.name} (⌀${t.diameter} ${s.job.units})`])); fieldsByKey.clearTool.sync(); }
    }
    if (o.type === 'pocket' && o.params.vcarveFrom) for (const k of ['depth', 'startDepth', 'allowance', 'restFrom']) fieldsByKey[k].node.classList.add('hidden'); // the V-carve sets them
    if (o.type === 'pocket' && !o.params.vcarveFrom) {
      const t = s.tools.find((x) => x.id === o.toolId);
      const before = s.operations.filter((x) => x !== o && x.type === 'pocket' && !x.params.vcarveFrom && x.params.restFrom !== o.id);
      fieldsByKey.restFrom.setOptions([['', 'None (clear the whole pocket)'], ...before.map((x) => { const xt = s.tools.find((y) => y.id === x.toolId); return [x.id, `${x.name}${xt ? ` (⌀${xt.diameter}${t && xt.diameter <= t.diameter ? ', not bigger than this tool' : ''})` : ''}`]; })]);
      fieldsByKey.restFrom.sync();
    }
    if (o.type === 'pocket') fieldsByKey.rasterAngle.node.classList.toggle('hidden', o.params.strategy !== 'raster');
    if (o.type === 'pocket') fieldsByKey.clearOrder.node.classList.toggle('hidden', o.params.strategy === 'raster');
    if (o.type === 'drill') fieldsByKey.retractGap.node.classList.toggle('hidden', false);
    const model = MODEL_OPS.includes(o.type);
    const vfrom = o.type === 'pocket' && o.params.vcarveFrom ? s.operations.find((x) => x.id === o.params.vcarveFrom) : null;
    shapesText.textContent = vfrom ? `Clears the level area of "${vfrom.name}" (its shapes, down to its level depth). Delete this operation, or choose the V-bit there, to clear with the V-bit instead.` : model ? `3D model: ${(s.reliefs.find((m) => m.id === o.reliefId) || { name: o.reliefId }).name}` : `Shapes: ${o.shapeIds.map((id) => (s.shapes.find((x) => x.id === id) || { name: id }).name).join(', ')}`;
    useSelBtn.classList.toggle('hidden', model || Boolean(vfrom));
    restBtn.classList.toggle('hidden', !(o.type === 'pocket' && !o.params.vcarveFrom));
    const r = getToolpath(s, o);
    lastDrawnPending = Boolean(r.pending);
    progressRow.classList.toggle('hidden', !r.pending);
    retryBtn.classList.toggle('hidden', !r.cancelled);
    calcBtn.classList.toggle('hidden', !r.waiting);
    if (r.pending) { bar.value = r.progress || 0; stats.textContent = `Calculating toolpath… ${Math.round((r.progress || 0) * 100)}%`; }
    else if (r.ok && r.stats) {
      const b = r.stats.bounds;
      stats.textContent = r.moves.length
        ? `${r.passes} depth pass${r.passes === 1 ? '' : 'es'} · ${r.stats.moves} moves · cutting ${fmt(r.stats.cutLength, 1)} + plunging ${fmt(r.stats.plungeLength, 1)} + rapids ${fmt(r.stats.rapidLength, 1)} ${u} (${r.stats.lifts} lift${r.stats.lifts === 1 ? '' : 's'}) · est. ${fmtTime(r.stats.minutes)} · Z ${fmt(b.minZ)} … ${fmt(b.maxZ)} · X ${fmt(b.minX, 2)} … ${fmt(b.maxX, 2)} · Y ${fmt(b.minY, 2)} … ${fmt(b.maxY, 2)}`
        : 'No toolpath was generated.';
    } else stats.textContent = r.waiting ? 'Not calculated yet: set the options, then press Calculate toolpath. (Generating G-code also calculates it.)' : r.cancelled ? 'Calculation cancelled.' : 'No toolpath was generated.';
    errorsList.replaceChildren(...(r.errors || []).map((w) => el('li', { text: w.message, 'data-code': w.code })));
    warnings.replaceChildren(...r.warnings.filter((w) => !(r.errors || []).includes(w)).map((w) => el('li', { text: w.message, 'data-code': w.code })));
  }
  function recompute() { render(store.getState()); requestDraw(); }

  function render(s) {
    if (selectedId && !s.operations.some((o) => o.id === selectedId)) selectedId = null;
    const tools = s.tools;
    toolSel.replaceChildren(...tools.map((t) => el('option', { value: t.id, text: `${t.name} (⌀${t.diameter} ${s.job.units})` })));
    if (!tools.some((t) => t.id === newToolId)) newToolId = tools[0] ? tools[0].id : '';
    toolSel.value = newToolId;
    list.replaceChildren(...s.operations.map((o) => {
      const r = getToolpath(s, o);
      const badge = r.waiting ? ' ○ not calculated' : r.pending ? ` ⏳ ${Math.round((r.progress || 0) * 100)}%` : r.errors && r.errors.length ? ' ⚠ error' : r.cancelled ? ' ⏹' : '';
      return el('li', { class: o.id === selectedId ? 'selected' : '', 'data-id': o.id },
        el('button', { type: 'button', class: 'link', text: `${o.name} · ${OP_LABEL[o.type] || o.type}${badge}`, onclick: () => { selectedId = o.id; render(store.getState()); requestDraw(); } }),
        el('label', { title: 'Show toolpath in the preview' },
          el('input', { type: 'checkbox', checked: !hidden.has(o.id), 'aria-label': `Show toolpath of ${o.name}`, 'data-role': 'op-visible',
            onchange: (e) => { if (e.target.checked) hidden.delete(o.id); else hidden.add(o.id); requestDraw(); } }),
          'show'));
    }));
    if (!s.operations.length) list.append(el('li', { class: 'empty', text: 'No operations yet — select shapes, then click Profile, Pocket, Drill, Engrave or V-carve; for a 3D model use 3D carve.' }));
    renderEditor(s);
  }
  const unsubStore = store.subscribe((s) => render(s));
  const offToolpaths = onToolpathChange(() => { render(store.getState()); requestDraw(); });
  render(store.getState());
  void lastDrawnPending;

  return {
    destroy() { unsubStore(); offToolpaths(); },
    render,
    create,
    createCarve,
    createRough,
    createFinish,
    getOverlays() {
      const s = state();
      return s.operations.filter((o) => !hidden.has(o.id)).map((o) => ({ op: o, result: getToolpath(s, o), active: o.id === selectedId })).filter((x) => x.result.moves.length);
    },
    getSelectedId: () => selectedId,
    select(id) { selectedId = id; render(store.getState()); requestDraw(); },
  };
}
