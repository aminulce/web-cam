/**
 * Stage 4 end-to-end in real Chrome: toolpath workers (progress, cancel, responsiveness), all five operation types from the UI,
 * the tool library in localStorage, selecting / moving / deleting an STL model in 2D and 3D, and STL -> V-carve in one step.
 *   python3 serve.py 8765 &    PLAYWRIGHT_MODULE=/path/to/playwright/index.js node tests/e2e-toolpaths.mjs
 */
const BASE = process.env.BASE_URL || 'http://localhost:8765';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright'); const chromium = pw.chromium || pw.default.chromium;
import { mkdirSync } from 'node:fs';
const SHOTS = process.env.SHOT_DIR || '/tmp/tp-shots'; mkdirSync(SHOTS, { recursive: true });
let failures = 0; let checks = 0;
const ok = (c, label, extra = '') => { checks++; if (!c) failures++; console.log(`${c ? 'PASS' : 'FAIL'}  ${label}${!c && extra ? `  -> ${extra}` : ''}`); };
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const problems = [];
async function fresh(query = '') {
  const context = await browser.newContext({ viewport: { width: 1500, height: 950 }, acceptDownloads: true });
  await context.addInitScript(() => {
    window.__mon = { max: 0, last: 0, on: false };
    const tick = () => { const t = performance.now(); if (window.__mon.on && window.__mon.last) window.__mon.max = Math.max(window.__mon.max, t - window.__mon.last); window.__mon.last = t; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  const page = await context.newPage(); page.workers_ = [];
  page.on('worker', (w) => page.workers_.push(w.url()));
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console.error: ${m.text()}`); });
  page.on('response', (r) => { if (r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url()}`); });
  await page.goto(`${BASE}/index.html${query}`); await page.evaluate(() => localStorage.clear()); await page.reload();
  await page.waitForFunction(() => window.camApp && window.camApp.opsPanel);
  return page;
}
const S = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.camApp.store.getState(), (k, v) => (k === 'data' ? undefined : v))));
const settled = (page, t = 60000) => page.waitForFunction(() => { const e = document.querySelector('[data-role=op-stats]'); return e && !/Calculating/.test(e.textContent); }, null, { timeout: t });
const addRect = (page, x, y, w, h, name = 'Rect') => page.evaluate(([x, y, w, h, name]) => { const s = window.camApp.store; s.dispatch({ type: 'shapes/add', shape: { name, rings: [[{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]] } }); return s.getState().shapes.at(-1).id; }, [x, y, w, h, name]);
const addDome = (page, { n = 40, cell = 1, x = 100, y = 100, depth = 10 } = {}) => page.evaluate(async ({ n, cell, x, y, depth }) => {
  const m = await import('/design/relief.js'); const z = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const d = Math.hypot(i - n / 2 + 0.5, j - n / 2 + 0.5); z[j * n + i] = d < n / 2 - 1 ? -depth + depth * Math.sqrt(1 - (d / (n / 2)) ** 2) : NaN; }
  const codes = m.encodeHeights(z, -depth, 0);
  const r = window.camApp.store.tryDispatch({ type: 'reliefs/add', relief: { name: 'Dome', source: 'x.stl', cols: n, rows: n, cell, x, y, zMin: -depth, zMax: 0, data: m.codesToBase64(codes) } }); return r.ok ? window.camApp.store.getState().reliefs.at(-1).id : null;
}, { n, cell, x, y, depth });
const P = (page, wx, wy) => page.evaluate(([x, y]) => { const r = document.getElementById('canvas').getBoundingClientRect(); const [sx, sy] = window.camApp.editor.canvas.getView().toScreen(x, y); return [r.left + sx, r.top + sy]; }, [wx, wy]);

// ============ 1. real workers, progress, cancel, responsiveness
{
  const page = await fresh();
  const sid = await addRect(page, 10, 10, 200, 200);
  await page.evaluate((sid) => { const s = window.camApp.store; s.dispatch({ type: 'tools/add', tool: { name: 'Fine 0.5', diameter: 0.5, stepover: 0.1, stepdown: 0.2 } }); const t = s.getState().tools[0].id; s.dispatch({ type: 'ops/add', op: { type: 'pocket', shapeIds: [sid], toolId: t, params: { depth: 18, stepdown: 0.2 } } }); window.camApp.opsPanel.select(s.getState().operations[0].id); window.__mon.on = true; }, sid);
  await page.waitForSelector('[data-role=op-progress-row]:not(.hidden)', { timeout: 10000 });
  ok(page.workers_.some((u) => u.includes('toolpath-worker.js')), 'toolpaths are computed in a web worker', JSON.stringify(page.workers_));
  const p1 = await page.evaluate(() => Number(document.querySelector('[data-role=op-progress]').value));
  await page.waitForTimeout(2500);
  const p2 = await page.evaluate(() => Number(document.querySelector('[data-role=op-progress]').value));
  ok(p2 > p1 && p2 > 0.05 && p2 < 1, `progress advances while computing (${p1.toFixed(2)} -> ${p2.toFixed(2)})`);
  ok(/Calculating toolpath/.test(await page.textContent('[data-role=op-stats]')), 'status text says it is calculating');
  const gap = await page.evaluate(() => window.__mon.max);
  ok(gap < 400, `the page stays responsive during a long calculation (longest frame gap ${Math.round(gap)} ms)`);
  // typing in a field while computing works
  await page.fill('[data-field=op-name]', 'Big pocket'); await page.press('[data-field=op-name]', 'Tab');
  ok((await S(page)).operations[0].name === 'Big pocket', 'editing remains possible while a toolpath is calculating');
  const t0 = Date.now();
  await page.click('[data-action=cancel-toolpath]');
  await page.waitForFunction(() => /cancelled/i.test(document.querySelector('[data-role=op-stats]').textContent), null, { timeout: 5000 });
  ok(Date.now() - t0 < 3000, `Cancel stops the calculation at once (${Date.now() - t0} ms)`);
  ok(await page.isVisible('[data-action=recalculate-toolpath]') && !(await page.isVisible('[data-role=op-progress-row]')), 'after Cancel the progress bar is replaced by a Recalculate button');
  // the worker pool still works afterwards: a small change computes normally
  await page.evaluate(() => { window.__mon.on = false; });
  await page.fill('[data-field=op-depth]', '2'); await page.press('[data-field=op-depth]', 'Tab');
  await page.fill('[data-field=op-stepdown]', '2'); await page.press('[data-field=op-stepdown]', 'Tab');
  await settled(page, 60000);
  ok(/depth pass/.test(await page.textContent('[data-role=op-stats]')), 'after a cancel, editing the operation calculates a new toolpath');
  await page.screenshot({ path: `${SHOTS}/after-cancel.png` });
  await page.context().close();
}

// ============ 2. all five operations from the buttons
{
  const page = await fresh();
  await page.click('button:has-text("Rectangle")');
  await page.click('[data-action=add-tool]');
  await page.click('.shape-list li button');
  // profile with tabs and a lead-in
  await page.click('[data-action=add-profile]'); await settled(page);
  await page.check('[data-field=op-tabs]'); await settled(page);
  await page.selectOption('[data-field=op-leadIn]', 'arc'); await page.selectOption('[data-field=op-leadOut]', 'arc'); await settled(page);
  let s = await S(page); const prof = s.operations[0];
  ok(prof.params.tabs === true && prof.params.leadIn === 'arc' && prof.params.leadOut === 'arc', 'profile tabs and lead-in/out set from the panel');
  ok(!(await page.isVisible('[data-field=op-flatDepth]')) && (await page.isVisible('[data-field=op-tabCount]')), 'only the fields of the operation type are shown');
  ok(/depth pass/.test(await page.textContent('[data-role=op-stats]')) && (await page.textContent('[data-role=op-errors]')) === '', 'profile with tabs and leads calculated without errors');
  // pocket (raster)
  await page.click('.shape-list li button'); await page.click('[data-action=add-pocket]'); await settled(page);
  await page.selectOption('[data-field=op-strategy]', 'raster'); await settled(page);
  ok(await page.isVisible('[data-field=op-rasterAngle]'), 'raster angle appears for the raster strategy');
  await page.fill('[data-field=op-rasterAngle]', '45'); await page.press('[data-field=op-rasterAngle]', 'Tab'); await settled(page);
  ok((await S(page)).operations[1].params.rasterAngle === 45 && /depth pass/.test(await page.textContent('[data-role=op-stats]')), 'raster pocket at 45° calculated');
  // drill
  await page.click('.shape-list li button'); await page.click('[data-action=add-drill]'); await settled(page);
  ok((await page.textContent('[data-role=op-warnings]')).includes('only its centre'), 'drill warns that only the centre of a large shape is drilled');
  // engrave
  await page.click('.shape-list li button'); await page.click('[data-action=add-engrave]'); await settled(page);
  s = await S(page); ok(s.operations.at(-1).type === 'engrave', 'engrave operation added');
  // V-carve: no V-bit in the project -> one is added with it
  const toolsBefore = s.tools.length;
  await page.click('.shape-list li button'); await page.click('[data-action=add-vcarve]'); await settled(page);
  s = await S(page);
  ok(s.tools.length === toolsBefore + 1 && s.tools.at(-1).type === 'vbit', 'V-carve adds a V-bit tool when the project has none', JSON.stringify(s.tools.map((t) => t.type)));
  ok(s.operations.at(-1).type === 'vcarve' && /depth pass|moves/.test(await page.textContent('[data-role=op-stats]')), 'V-carve calculated');
  ok(await page.isVisible('[data-field=op-flatDepth]') && !(await page.isVisible('[data-field=op-tabCount]')), 'V-carve shows flat depth, not tabs');
  // undo reverts the V-bit and the operation together
  await page.click('#undo'); s = await S(page);
  ok(s.tools.length === toolsBefore && s.operations.length === 4, 'one undo removes the V-carve and the V-bit that came with it');
  await page.click('#redo');
  // spoilboard warning from a through cut
  await page.click('.shape-list li button'); await page.click('[data-action=add-profile]'); await settled(page);
  await page.fill('[data-field=op-depth]', '19.5'); await page.press('[data-field=op-depth]', 'Tab'); await settled(page);
  ok((await page.textContent('[data-role=op-warnings]')).toLowerCase().includes('spoilboard') || (await page.textContent('[data-role=op-warnings]')).toLowerCase().includes('below the bottom'), 'a cut into the spoilboard shows a warning');
  await page.fill('[data-field=op-depth]', '25'); await page.press('[data-field=op-depth]', 'Tab');
  ok((await page.textContent('#ops-panel .field-error:not(:empty)')).includes('depth'), 'a depth beyond the thickness is refused with a message');
  await page.screenshot({ path: `${SHOTS}/operations.png` });
  await page.context().close();
}

// ============ 3. tool library in localStorage
{
  const page = await fresh();
  const opts = await page.$$eval('[data-role=library-select] option', (o) => o.map((x) => x.textContent));
  ok(opts.length >= 7 && opts.some((t) => /V-bit/.test(t)) && opts.some((t) => /drill/i.test(t)), `built-in library offers end mill, ball nose, V-bit and drill (${opts.length} tools)`);
  await page.selectOption('[data-role=library-select]', { label: opts.find((t) => /60° V-bit/.test(t)) }); await page.click('[data-action=library-add]');
  let s = await S(page); ok(s.tools.length === 1 && s.tools[0].type === 'vbit' && s.tools[0].angle === 60, 'a library V-bit is added to the project');
  ok(await page.isVisible('[data-field=tool-tip]'), 'V-bit tip width field is shown');
  await page.fill('[data-field=tool-name]', 'My V'); await page.press('[data-field=tool-name]', 'Tab');
  await page.click('[data-action=library-save]');
  await page.reload(); await page.waitForFunction(() => window.camApp && window.camApp.opsPanel);
  const after = await page.$$eval('[data-role=library-select] option', (o) => o.map((x) => x.textContent));
  ok(after.some((t) => t.startsWith('My V')) && (await page.evaluate(() => Boolean(localStorage.getItem('cam.toolLibrary.v1')))), 'saved tool survives a reload (localStorage)');
  await page.context().close();
}

// ============ 4. selecting, moving and deleting an STL model
{
  const page = await fresh();
  const id = await addDome(page, { x: 100, y: 100 });
  await page.evaluate(() => window.camApp.editor.canvas.fit());
  await page.click('[data-tool=select]');
  const [cx, cy] = await P(page, 120, 120);
  await page.mouse.click(cx, cy);
  ok(await page.evaluate(() => window.camApp.getModelSelection()) === id, 'clicking the model in the 2D view selects it');
  ok(await page.isVisible('#models-panel li.selected'), 'the model is highlighted in the Models panel');
  const [ox, oy] = await P(page, 300, 250);
  await page.mouse.click(ox, oy);
  ok(await page.evaluate(() => window.camApp.getModelSelection()) === null, 'clicking empty space clears the model selection');
  await page.mouse.click(cx, cy);
  const [mx, my] = await P(page, 150, 135);
  await page.mouse.move(cx, cy); await page.mouse.down(); await page.mouse.move((cx + mx) / 2, (cy + my) / 2, { steps: 4 }); await page.mouse.move(mx, my, { steps: 4 }); await page.mouse.up();
  let r = (await S(page)).reliefs[0];
  ok(Math.abs(r.x - 130) < 6 && Math.abs(r.y - 115) < 6 && (r.x !== 100), `dragging moves the model (now at ${r.x}, ${r.y})`);
  ok(await page.evaluate(() => window.camApp.store.canUndo()), 'the move is an undo step');
  await page.click('#undo'); r = (await S(page)).reliefs[0]; ok(r.x === 100 && r.y === 100, 'undo puts the model back');
  await page.evaluate(() => window.camApp.setModelSelection(window.camApp.store.getState().reliefs[0].id));
  await page.keyboard.press('ArrowRight'); r = (await S(page)).reliefs[0]; ok(r.x > 100, 'arrow keys nudge a selected model');
  await page.screenshot({ path: `${SHOTS}/model-selected.png` });
  await page.keyboard.press('Delete');
  ok((await S(page)).reliefs.length === 0 && (await page.evaluate(() => window.camApp.getModelSelection())) === null, 'Delete removes the selected model');
  await page.click('#undo'); ok((await S(page)).reliefs.length === 1, 'undo brings the deleted model back');
  // Models panel button
  await page.evaluate(() => window.camApp.setModelSelection(null));
  await page.click('[data-action=model-select]');
  ok(await page.evaluate(() => window.camApp.getModelSelection()) === id, 'the Models panel Select button selects the model');
  // 3D view
  await page.evaluate(() => window.camApp.setModelSelection(null));
  await page.click('#view3d-toggle'); await page.waitForTimeout(600);
  await page.evaluate(() => window.camApp.view3d.setCamera({ ...window.camApp.view3d.getCamera(), yaw: 0, pitch: 90 })); await page.waitForTimeout(300);
  const box = await page.locator('canvas.v3d-canvas').boundingBox();
  const at = await page.evaluate(async () => { const m = await import('/design/camera3d.js'); const c = window.camApp.view3d.canvas.getBoundingClientRect(); const p = m.project(window.camApp.view3d.getCamera(), [120, 120, 0], c.width, c.height); return { x: p.x, y: p.y }; });
  await page.mouse.click(box.x + at.x, box.y + at.y);
  ok(await page.evaluate(() => window.camApp.getModelSelection()) === id, 'clicking the model in the 3D view selects it');
  await page.screenshot({ path: `${SHOTS}/model-3d-selected.png` });
  await page.mouse.click(box.x + 6, box.y + box.height - 6);
  ok(await page.evaluate(() => window.camApp.getModelSelection()) === null, 'clicking empty space in the 3D view clears the selection');
  await page.context().close();
}

// ============ 5. STL -> V-carve in one step
{
  const page = await fresh();
  const id = await addDome(page, { x: 60, y: 60, n: 60 });
  const before = await S(page);
  await page.click('[data-action=model-vcarve]');
  await page.waitForFunction(() => window.camApp.store.getState().operations.length === 1, null, { timeout: 15000 });
  await settled(page, 60000);
  let s = await S(page);
  ok(s.shapes.length === 1 && s.operations[0].type === 'vcarve' && s.tools.length === 1 && s.tools[0].type === 'vbit', 'V-carve from model: outline shape, V-bit and V-carve operation were created');
  const stats = await page.textContent('[data-role=op-stats]');
  ok(/moves/.test(stats) && (await page.textContent('[data-role=op-errors]')) === '', 'the V-carve toolpath was calculated without errors', stats);
  const mz = await page.evaluate(() => { const o = window.camApp.store.getState().operations[0]; return o.params.depth; });
  ok(mz > 0, `V-carve depth is set (${mz})`);
  await page.click('#undo'); s = await S(page);
  ok(s.shapes.length === 0 && s.operations.length === 0 && s.tools.length === 0 && s.reliefs.length === 1, 'a single undo removes the outline, the V-bit and the operation');
  await page.click('#redo'); s = await S(page); ok(s.shapes.length === 1 && s.operations.length === 1, 'redo restores them');
  await page.waitForTimeout(500); await page.screenshot({ path: `${SHOTS}/vcarve-from-model.png` });
  // 3D shows the V-carve toolpath
  await page.click('#view3d-toggle'); await page.waitForFunction(() => window.camApp.view3d.stats().segments > 100, null, { timeout: 20000 }).catch(() => {});
  ok((await page.evaluate(() => window.camApp.view3d.stats().segments)) > 100, 'the V-carve toolpath shows in the 3D view');
  await page.screenshot({ path: `${SHOTS}/vcarve-3d.png` });
  void id; void before;
  await page.context().close();
}

// ============ 6. main-thread fallback
{
  const page = await fresh('?noworker');
  const sid = await addRect(page, 10, 10, 80, 50);
  await page.evaluate((sid) => { const s = window.camApp.store; s.dispatch({ type: 'tools/add', tool: {} }); s.dispatch({ type: 'ops/add', op: { type: 'pocket', shapeIds: [sid], toolId: s.getState().tools[0].id } }); window.camApp.opsPanel.select(s.getState().operations[0].id); }, sid);
  await settled(page);
  ok(/depth pass/.test(await page.textContent('[data-role=op-stats]')) && !page.workers_.some((u) => u.includes('toolpath-worker')), 'with ?noworker the toolpath is computed on the main thread');
  await page.context().close();
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (problems.length) { console.log('Problems seen in the browser:'); for (const p of [...new Set(problems)].slice(0, 12)) console.log(`  ${p}`); }
await browser.close();
process.exit(failures || problems.length ? 1 : 0);
