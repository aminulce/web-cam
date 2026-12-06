import { createStore } from '../state/store.js';
import { defaultState } from '../state/schema.js';
import { serializeProject, parseProject, ProjectFileError } from '../io/project-file.js';
import { createAutosave, loadAutosave, getStorage } from '../io/autosave.js';
import { downloadText, pickTextFile, safeFileName } from '../io/file-dialog.js';
import { createJobForm } from './job-form.js';
import { createEditor } from './editor-ui.js';
import { initTheme } from './theme.js';
import { createIoUi } from './io-dialogs.js';
import { createWorkerClient } from '../io/worker-client.js';
import { createShapesPanel } from './shapes-panel.js';
import { createModelsPanel } from './models-panel.js';
import { createView3D } from './view3d.js';
import { createToolsPanel } from './tools-panel.js';
import { createToolLibrary } from '../io/tool-library.js';
import { configureToolpathService } from './toolpath-service.js';
import { openTemplateDialog } from './template-dialog.js';
import { createOperationsPanel } from './operations-panel.js';
import { createPostPanel } from './post-panel.js';
import { createPostSettings } from '../io/post-settings.js';
import { buildSampleProject } from '../io/sample-project.js';
import { createRibbon } from './ribbon.js';
import { openNestDialog } from './nest-dialog.js';
import { openStockCheck, stockOverlays } from './stock-check-ui.js';

const $ = (id) => document.getElementById(id);

const ac = new AbortController();
const { signal } = ac;
const store = createStore();
let selection = [];
const getSelection = () => selection;

const statusEl = $('status');
const setStatus = (text, bad = false) => {
  statusEl.textContent = text;
  statusEl.className = bad ? 'bad' : '';
};

// ---- restore autosave
const { storage, persistent } = getStorage();
const restored = loadAutosave(storage);
if (restored && restored.state) {
  store.load(restored.state);
  setStatus(`Restored autosave from ${restored.savedAt ? new Date(restored.savedAt).toLocaleString() : 'an earlier session'}.`);
} else if (restored && restored.error) {
  setStatus(`The autosaved project was damaged and has been set aside (${restored.error}). Starting a new project.`, true);
} else if (!persistent) {
  setStatus('Browser storage is unavailable: autosave is off for this session. Use Save to keep your work.', true);
}

const autosave = createAutosave({
  store,
  storage,
  onStatus: (s) => {
    $('autosave').textContent = s.ok ? (s.savedAt ? `Autosaved ${new Date(s.savedAt).toLocaleTimeString()}` : '') : s.error;
    $('autosave').className = s.ok ? '' : 'bad';
  },
});
const flush = () => autosave.flush();
window.addEventListener('pagehide', flush, { signal });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); }, { signal });
// Crash recovery: an uncaught error or rejected promise saves the project right away and tells the user.
const reportCrash = (what) => {
  try { flush(); } catch { /* storage may be failing */ }
  console.error('[app]', what);
  setStatus('Something went wrong. Your project was autosaved; if the app misbehaves, reload to restore it.', true);
};
window.addEventListener('error', (e) => { if (e && e.error) reportCrash(e.error); }, { signal });
window.addEventListener('unhandledrejection', (e) => reportCrash(e && e.reason), { signal });
window.addEventListener('beforeunload', (e) => {
  flush();
  if (store.isDirty()) { e.preventDefault(); e.returnValue = ''; }
}, { signal });

// ---- selection (ids; groups are expanded by the tools)
const editorRef = {};
let ribbon = null; // created once the panels exist
function setSelection(ids) {
  const exist = new Set(store.getState().shapes.map((s) => s.id));
  selection = ids.filter((id) => exist.has(id));
  if (selection.length || !ids.length) modelSelected = null; // shapes and a 3D model are never selected together
  refresh();
}
// a selected 3D model (imported STL): click it in the editor, the Models panel or the 3D view
let modelSelected = null;
const getModelSelection = () => modelSelected;
function setModelSelection(id) {
  modelSelected = id && store.getState().reliefs.some((r) => r.id === id) ? id : null;
  if (modelSelected) selection = [];
  refresh();
}

// ---- panels
const jobForm = createJobForm(store, $('side-top'));
const panel = createShapesPanel(store, $('side-bottom'), { getSelection, setSelection, setStatus });
let toolLibrary = null;
try { toolLibrary = createToolLibrary(window.localStorage); } catch { toolLibrary = createToolLibrary(null); }
const toolsPanel = createToolsPanel(store, $('side-tools'), { setStatus, library: toolLibrary });
const view3d = createView3D({ store, host: $('view3d'), setStatus, setSelection, selectModel: (id) => setModelSelection(id), forceSoftware: new URLSearchParams(location.search).has('nowebgl') });
const view3dBtn = $('view3d-toggle');
view3dBtn.addEventListener('click', () => { const on = view3d.toggle(); view3dBtn.setAttribute('aria-pressed', String(on)); view3dBtn.classList.toggle('active', on); }, { signal });
const modelsPanel = createModelsPanel(store, $('side-models'), {
  setSelection, setStatus, fit: () => editor.canvas.fit(), selectModel: (id) => setModelSelection(id),
  carve: (rec, pass) => makeCarveFromModel(rec, pass),
});
/** 3D carve of a model in one step: adds the operation (and a V-bit if the project has none) and shows it in Operations. */
function makeCarveFromModel(rec, pass = 'both') {
  const before = store.getState().operations.length;
  if (pass === 'rough') opsPanel.createRough(rec.id); else if (pass === 'finish') opsPanel.createFinish(rec.id); else opsPanel.createCarve(rec.id);
  const made = store.getState().operations.length > before;
  if (made) ribbon?.openPanel('ops');
  const word = { rough: "3D roughing", finish: "3D finishing" }[pass] || "3D carve";
  return made ? { ok: true, message: `Added ${word} of "${rec.name}". Set the options in Operations, then press Calculate toolpath.` } : { ok: false, message: statusEl.textContent || `Could not add the ${word}.` };
}
configureToolpathService({ noWorker: new URLSearchParams(location.search).has('noworker'), manual: true }); // toolpaths are calculated when asked (Calculate)
const opsPanel = createOperationsPanel(store, $('side-ops'), { showGcode: (ids) => postPanel.showGcode(ids), library: toolLibrary, getSelection, getModelSelection, setStatus, requestDraw: () => editorRef.e && editorRef.e.canvas.draw() });
let postSettings; try { postSettings = createPostSettings(window.localStorage); } catch { postSettings = createPostSettings(null); }
const postPanel = createPostPanel(store, $('side-post'), { settings: postSettings, setStatus, forceSoftware: new URLSearchParams(location.search).has('nowebgl'), onStockCheck: ({ state, jobs }) => openStockCheck({ state, jobs, zoomTo: (b) => editor.canvas.zoomTo(b), redraw: () => editor.canvas.draw(), say: setStatus }) });
postPanel.sampleButton.addEventListener('click', () => {
  if (store.isDirty() && !window.confirm('Replace the current project with the sample project? Unsaved changes will be lost.')) return;
  selection = []; store.load(buildSampleProject()); editor.canvas.fit(); setStatus('Sample project loaded: drilling, V-carve, pocket with an island and a profile with tabs. Use Preview in the G-code panel.');
}, { signal });
const editor = createEditor({
  store, canvas: $('canvas'), toolbar: $('toolbar'), optbar: $('optbar'), sidePanel: $('side-editor'),
  hintEl: $('hint'), coordsEl: $('coords'), helpButton: $('help'),
  getSelection, setSelection, say: setStatus, getOverlays: opsPanel.getOverlays, getImageOverlays: stockOverlays, getModelSelection, setModelSelection,
});
editorRef.e = editor;
const ioClient = createWorkerClient({ forceMain: new URLSearchParams(location.search).has('noworker') });
const io = createIoUi({
  store, client: ioClient, getSelection, setSelection, say: setStatus, fit: () => editor.canvas.fit(),
  buttons: { import: $('import'), model: $('model'), trace: $('trace'), export: $('export') },
});
const theme = initTheme($('theme'), { signal, onChange: () => editor.canvas.invalidateColors() });
const layerCmd = (action, said, after) => () => {
  const ids = getSelection(); if (!ids.length && action.ids === undefined) return;
  const r = store.tryDispatch({ ids, ...action });
  if (!r.ok) setStatus(r.errors.map((e) => e.message).join('; '), true); else { if (after) after(); setStatus(said); }
};
const allWith = (flag) => store.getState().shapes.filter((s) => s[flag]).map((s) => s.id);
ribbon = createRibbon({
  store, say: setStatus, getSelection, setSelection: (ids) => setSelection(ids), onLayout: () => setTimeout(() => editor.canvas.drawNow(), 0), signal,
  commands: {
    nest: () => openNestDialog({ store, getSelection, setSelection, say: setStatus, fit: () => editor.canvas.fit() }),
    'order-front': layerCmd({ type: 'shapes/reorder', to: 'front' }, 'Brought to the front.'),
    'order-back': layerCmd({ type: 'shapes/reorder', to: 'back' }, 'Sent to the back.'),
    'order-forward': layerCmd({ type: 'shapes/reorder', to: 'forward' }, 'Brought forward.'),
    'order-backward': layerCmd({ type: 'shapes/reorder', to: 'backward' }, 'Sent backward.'),
    'hide-sel': layerCmd({ type: 'shapes/setFlags', hidden: true }, 'Hidden (still cut). Show all brings it back.', () => setSelection([])),
    'lock-sel': layerCmd({ type: 'shapes/setFlags', locked: true }, 'Locked: it can no longer be picked on the drawing.', () => setSelection([])),
    'show-all': () => { const ids = allWith('hidden'); if (!ids.length) { setStatus('Nothing is hidden.'); return; } layerCmd({ type: 'shapes/setFlags', ids, hidden: false }, `Showed ${ids.length} shape(s).`)(); },
    'unlock-all': () => { const ids = allWith('locked'); if (!ids.length) { setStatus('Nothing is locked.'); return; } layerCmd({ type: 'shapes/setFlags', ids, locked: false }, `Unlocked ${ids.length} shape(s).`)(); },
  },
});

const nameInput = $('project-name');
nameInput.addEventListener('input', () => {
  const r = store.tryDispatch({ type: 'project/rename', name: nameInput.value }, { coalesceKey: 'project-name' });
  nameInput.setAttribute('aria-invalid', r.ok ? 'false' : 'true');
});
nameInput.addEventListener('blur', () => { nameInput.value = store.getState().projectName; nameInput.setAttribute('aria-invalid', 'false'); });

function refresh() {
  const s = store.getState();
  $('undo').disabled = !store.canUndo();
  $('redo').disabled = !store.canRedo();
  $('undo').title = `Undo (${store.undoDepth()} step${store.undoDepth() === 1 ? '' : 's'})`;
  $('redo').title = `Redo (${store.redoDepth()} step${store.redoDepth() === 1 ? '' : 's'})`;
  $('dirty').textContent = store.isDirty() ? '● unsaved changes' : 'saved';
  if (document.activeElement !== nameInput) nameInput.value = s.projectName;
  document.title = `${store.isDirty() ? '• ' : ''}${s.projectName} — Web CAM`;
  const exist = new Set(s.shapes.map((x) => x.id));
  selection = selection.filter((id) => exist.has(id));
  if (modelSelected && !s.reliefs.some((r) => r.id === modelSelected)) modelSelected = null;
  modelsPanel.setSelected(modelSelected);
  view3d.setSelectedModel(modelSelected);
  panel.render(s);
  editor.render();
  if (ribbon) ribbon.update();
}
const unsubscribe = store.subscribe(refresh);

// ---- toolbar
$('undo').addEventListener('click', () => store.undo());
$('redo').addEventListener('click', () => store.redo());
$('fit').addEventListener('click', () => editor.canvas.fit());
$('new').addEventListener('click', () => {
  if (store.isDirty() && !window.confirm('Discard unsaved changes and start a new project?')) return;
  selection = [];
  store.load(defaultState());
  setStatus('New project.');
});
$('save').addEventListener('click', () => {
  const s = store.getState();
  downloadText(safeFileName(s.projectName), serializeProject(s, { savedAt: Date.now(), pretty: true }));
  store.markSaved();
  refresh();
  setStatus('Project saved.');
});
$('open').addEventListener('click', async () => {
  try {
    const text = await pickTextFile();
    if (text === null) return;
    if (store.isDirty() && !window.confirm('Discard unsaved changes and open this file?')) return;
    selection = [];
    store.load(parseProject(text).state);
    setStatus('Project opened.');
  } catch (err) {
    setStatus(err instanceof ProjectFileError ? `Could not open the file: ${err.message}` : `Could not open the file: ${err.message || err}`, true);
  }
});

refresh();
/** Remove every listener and observer this page registered (used by tests and for embedding). */
function destroy() {
  flush();
  autosave.dispose();
  ac.abort();
  unsubscribe();
  jobForm.destroy(); panel.destroy(); toolsPanel.destroy(); opsPanel.destroy();
  io.destroy();
  ioClient.dispose();
  editor.destroy();
  modelsPanel.destroy();
  postPanel.destroy();
  view3d.destroy();
  for (const id of ['side-top', 'side-bottom', 'side-tools', 'side-ops', 'side-post']) $(id).replaceChildren();
}
$('rb-projects').addEventListener('click', () => openTemplateDialog({ store, library: toolLibrary, say: setStatus, done: () => { ribbon.openPanel('ops'); if (editorRef.e) editorRef.e.canvas.draw(); } }));
window.camApp = { ribbon, postPanel, postSettings, store, modelsPanel, opsPanel, getModelSelection, setModelSelection, view3d, autosave, editor, theme, io, ioClient, getSelection, setSelection, destroy }; // handy for debugging in the console
