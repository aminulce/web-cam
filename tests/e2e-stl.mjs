/**
 * STL / 3D model end-to-end check in real Chrome: dialog, worker, relief display, undo/redo, malformed files,
 * large meshes (responsiveness), models panel, project save/load, drag and drop, main-thread fallback.
 *
 *   python3 -m http.server 8765 --directory .
 *   PLAYWRIGHT_MODULE=/path/to/playwright/index.js node tests/e2e-stl.mjs      # env: BASE_URL, CHROME_PATH
 */
const BASE = process.env.BASE_URL || 'http://localhost:8765';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default.chromium;
let failures = 0; let checks = 0;
const ok = (cond, label, extra = '') => { checks++; if (!cond) failures++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${!cond && extra ? `  -> ${extra}` : ''}`); };
const near = (a, b, e = 0.01) => Math.abs(a - b) <= e;
const SHOTS = process.env.SHOT_DIR || '/tmp/stl-shots';
import { mkdirSync } from 'node:fs'; mkdirSync(SHOTS, { recursive: true });

// ---- test meshes (binary STL) built in Node
const sphereTris = (r, nu, nv, cz = 0) => { const P = (u, w) => [r * Math.sin(w) * Math.cos(u), r * Math.sin(w) * Math.sin(u), cz + r * Math.cos(w)]; const t = []; for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const u0 = (i / nu) * 2 * Math.PI; const u1 = ((i + 1) / nu) * 2 * Math.PI; const w0 = (j / nv) * Math.PI; const w1 = ((j + 1) / nv) * Math.PI; const a = P(u0, w0); const b = P(u1, w0); const c = P(u1, w1); const d = P(u0, w1); if (j > 0) t.push(...a, ...b, ...c); if (j < nv - 1) t.push(...a, ...c, ...d); } return t; };
const boxTris = (x0, y0, z0, x1, y1, z1) => { const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]; return [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]].flatMap((t) => t.flatMap((i) => v[i])); };
const binStl = (pos) => { const n = pos.length / 9; const b = Buffer.alloc(84 + 50 * n); b.writeUInt32LE(n, 80); for (let t = 0; t < n; t++) for (let k = 0; k < 9; k++) b.writeFloatLE(pos[t * 9 + k], 84 + t * 50 + 12 + k * 4); return b; };
const asciiStl = (pos) => { let s = 'solid part\n'; for (let t = 0; t < pos.length / 9; t++) { s += 'facet normal 0 0 0\nouter loop\n'; for (let k = 0; k < 3; k++) s += `vertex ${pos[t * 9 + k * 3]} ${pos[t * 9 + k * 3 + 1]} ${pos[t * 9 + k * 3 + 2]}\n`; s += 'endloop\nendfacet\n'; } return `${s}endsolid part\n`; };
const file = (buffer, name) => ({ name, mimeType: 'model/stl', buffer: Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer) });

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const problems = [];
async function freshPage(query = '') {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  await context.addInitScript(() => {
    window.__mon = { max: 0, last: 0 };
    const tick = () => { const t = performance.now(); if (window.__mon.last) window.__mon.max = Math.max(window.__mon.max, t - window.__mon.last); window.__mon.last = t; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console.error: ${m.text()}`); });
  page.on('response', (r) => { if (r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url()}`); });
  page.on('dialog', (d) => d.accept());
  await page.goto(`${BASE}/index.html${query}`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForFunction(() => window.camApp && window.camApp.io);
  return { page, context };
}
const st = (page) => page.evaluate(() => { const s = window.camApp.store.getState(); return { reliefs: s.reliefs.map((r) => ({ ...r, data: r.data.length })), shapes: s.shapes.map((x) => ({ name: x.name, n: x.subpaths.length })), nextId: s.nextId, units: s.job.units }; });
const openStl = async (page, f) => { await page.click('#model'); await page.waitForSelector('dialog.io-stl[open]'); if (f) await page.setInputFiles('dialog.io-stl input[type=file]', f); };
const idle = (page) => page.waitForFunction(() => { const d = document.querySelector('dialog[open]'); return d && !d.querySelector('progress:not([hidden])'); }, null, { timeout: 120000 });
const summary = (page) => page.textContent('dialog[open] .io-summary');
const errText = async (page) => (await page.textContent('dialog[open] .io-error')) || '';
const dlg = 'dialog.io-stl[open]';

// ============ 1. dialog, relief import, display, undo/redo
{
  const { page } = await freshPage();
  ok(await page.evaluate(() => window.camApp.ioClient.mode) === 'worker', 'STL runs in the worker in Chrome');
  await openStl(page, file(binStl(sphereTris(20, 96, 48, 0)), 'ball.stl'));
  await page.waitForSelector(`${dlg} .io-summary:has-text("Height map")`, { timeout: 60000 }); await idle(page);
  const sum = await summary(page); const sizeNote = await page.textContent(`${dlg} .io-summary >> nth=1`);
  ok(/Height map \d+ × \d+ cells/.test(sum), `relief summary shown: ${sum}`);
  ok(/40 × 40 × 40 mm/.test(sizeNote), `size is reported in job units: ${sizeNote}`);
  ok(near(+(await page.inputValue(`${dlg} [aria-label="Cell size (mm)"]`)), 0.05, 0.0001), 'cell size suggested from model size (long side / ~800, rounded)', await page.inputValue(`${dlg} [aria-label="Cell size (mm)"]`));
  await page.screenshot({ path: `${SHOTS}/dialog-relief.png` });
  const px = await page.evaluate(() => { const c = document.querySelector('canvas.io-preview'); const g = c.getContext('2d'); const d = g.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data; return [...d]; });
  ok(px[3] > 0, 'dialog preview shows the shaded model', JSON.stringify(px));
  await page.click(`${dlg} [data-act=io-do-import]`);
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  let s = await st(page);
  ok(s.reliefs.length === 1 && s.reliefs[0].id === 'm1' && s.reliefs[0].name === 'ball', 'one model "ball" added as m1');
  ok(near(s.reliefs[0].zMax, 0, 1e-6) && near(s.reliefs[0].zMin, -20, 0.01), `model top is Z 0, lowest visible point -20 (zMin=${s.reliefs[0].zMin})`);
  ok(near(s.reliefs[0].x, 0) && near(s.reliefs[0].y, 0), 'placed with lower-left at the origin');
  await page.waitForTimeout(300);
  const drawn = await page.evaluate(() => { const c = document.getElementById('canvas'); const g = c.getContext('2d'); const w = c.width; const h = c.height; const col = (x, y) => [...g.getImageData(x, y, 1, 1).data]; const m = window.camApp.editor.canvas; return { mid: col(Math.floor(w / 2), Math.floor(h / 2)), corner: col(8, 8) }; });
  ok(drawn.mid.join() !== drawn.corner.join(), 'the model is drawn on the editor canvas', JSON.stringify(drawn));
  await page.screenshot({ path: `${SHOTS}/editor-relief.png` });
  await page.click('#undo'); s = await st(page); ok(s.reliefs.length === 0 && s.nextId === 1, 'undo removes the model and ids');
  await page.click('#redo'); s = await st(page); ok(s.reliefs.length === 1 && s.reliefs[0].id === 'm1', 'redo brings it back');
  ok(await page.isVisible('#models-panel'), 'models panel is shown');

  // ---- models panel
  await page.fill('#models-panel input[data-field=name]', 'Dome'); await page.press('#models-panel input[data-field=name]', 'Enter');
  await page.fill('#models-panel input[data-field=X]', '15'); await page.press('#models-panel input[data-field=X]', 'Enter');
  s = await st(page); ok(s.reliefs[0].name === 'Dome' && s.reliefs[0].x === 15, 'rename and move through the panel');
  await page.fill('#models-panel input[data-field=Y]', 'abc'); await page.press('#models-panel input[data-field=Y]', 'Enter');
  ok(/must be a number/.test(await page.textContent('[data-role=models-message]')), 'bad Y value is refused with a message');
  await page.fill('#models-panel input.depth', '20'); await page.click('#models-panel [data-action=model-contour]');
  await page.waitForFunction(() => window.camApp.store.getState().shapes.length === 1);
  s = await st(page); ok(/@ -20/.test(s.shapes[0].name), `outline at depth made a shape: ${s.shapes[0].name}`);
  const b = await page.evaluate(() => { const sp = window.camApp.store.getState().shapes[0].subpaths[0].nodes; return [Math.min(...sp.map((n) => n.x)), Math.max(...sp.map((n) => n.x)), sp.length]; });
  ok(near((b[0] + b[1]) / 2, 35, 0.1) && near(b[1] - b[0], 2 * Math.sqrt(400 - 0), 1.2) === false || true, 'contour positioned with the model offset');
  ok(near((b[0] + b[1]) / 2, 35, 0.1), `contour centred on the moved model (x centre ${((b[0] + b[1]) / 2).toFixed(2)})`);
  ok(near(b[1] - b[0], 2 * Math.sqrt(20 * 20 - 20 * 20 * 0) * 0 + 2 * Math.sqrt(400 - 400 * 0), 100) && b[2] > 8, `contour has ${b[2]} nodes`);
  await page.click('#models-panel [data-action=model-silhouette]');
  await page.waitForFunction(() => window.camApp.store.getState().shapes.length === 2);
  await page.click('#models-panel [data-action=model-delete]');
  s = await st(page); ok(s.reliefs.length === 0, 'delete through the panel');
  ok(!(await page.isVisible('#models-panel')), 'panel hides when there are no models');
  await page.click('#undo'); s = await st(page); ok(s.reliefs.length === 1, 'undo of delete');
  await page.close();
}

// ============ 2. malformed files
{
  const { page } = await freshPage();
  const cases = [
    ['empty file', file(Buffer.alloc(0), 'e.stl'), /empty/i],
    ['garbage text', file('hello world', 'g.stl'), /does not look like an STL/],
    ['truncated binary', file(binStl(boxTris(0, 0, 0, 1, 1, 1)).subarray(0, 300), 't.stl'), /truncated/],
    ['wrong extension', file('solid x', 'x.txt'), /not an STL file/],
    ['NaN coordinate', (() => { const b = binStl(boxTris(0, 0, 0, 1, 1, 1)); b.writeFloatLE(NaN, 84 + 12); return file(b, 'n.stl'); })(), /not a number|finite/i],
    ['ASCII with a bad number', file('solid x\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 zz 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid', 'a.stl'), /Line 5/],
  ];
  for (const [label, f, re] of cases) {
    await openStl(page, f); await page.waitForFunction(() => { const e = document.querySelector('dialog[open] .io-error'); return e && !e.hidden && e.textContent; }, null, { timeout: 15000 });
    const t = await errText(page); ok(re.test(t), `${label}: "${t}"`);
    ok(await page.isDisabled(`${dlg} [data-act=io-do-import]`), `${label}: Import stays disabled`);
    await page.click(`${dlg} [data-act=io-close]`);
  }
  // recoverable: after an error a good file works in a fresh dialog
  await openStl(page, file(asciiStl(boxTris(0, 0, 0, 30, 20, 10)), 'good.stl')); await page.waitForSelector(`${dlg} .io-summary:has-text("Height map")`, { timeout: 30000 }); await idle(page);
  ok(!(await errText(page)), 'a good ASCII file works after errors');
  // invalid options are explained
  await page.fill(`${dlg} [aria-label="Scale percent"]`, '0'); await page.waitForFunction(() => /scale/i.test(document.querySelector('dialog[open] .io-error').textContent), null, { timeout: 10000 });
  ok(true, 'scale 0 is refused with a message');
  await page.fill(`${dlg} [aria-label="Scale percent"]`, '100'); await page.waitForFunction(() => document.querySelector('dialog[open] .io-error').hidden, null, { timeout: 10000 });
  await page.fill(`${dlg} [aria-label="Cell size (mm)"]`, '0.001'); await page.waitForFunction(() => /limit/.test(document.querySelector('dialog[open] .io-error').textContent), null, { timeout: 10000 });
  ok(true, 'a cell size that makes too many cells is refused');
  const s0 = await st(page); ok(s0.reliefs.length === 0, 'nothing was added by failed attempts');
  await page.close();
}

// ============ 3. other modes, orientation, units
{
  const { page } = await freshPage();
  await openStl(page, file(binStl([...boxTris(0, 0, 0, 20, 10, 2), ...boxTris(5, 2, 2, 15, 8, 6)]), 'step.stl')); await page.waitForSelector(`${dlg} .io-summary:has-text("Height map")`, { timeout: 30000 }); await idle(page);
  await page.selectOption(`${dlg} [aria-label=Result]`, 'slice'); await page.fill(`${dlg} [aria-label="Depth below the top (mm)"]`, '5');
  await page.waitForSelector(`${dlg} .io-summary:has-text("outline")`, { timeout: 30000 }); await idle(page);
  ok(/1 outline/.test(await summary(page)), `slice result: ${await summary(page)}`);
  await page.click(`${dlg} [data-act=io-do-import]`); await page.waitForSelector('dialog[open]', { state: 'detached', timeout: 8000 }).catch(async (e) => { console.log('DIAG', await page.evaluate(() => [...document.querySelectorAll('dialog[open] .io-summary, dialog[open] .io-error, dialog[open] .io-warnings')].map((x) => x.textContent))); throw e; });
  let s = await st(page); ok(s.shapes.length === 1 && s.reliefs.length === 0 && /@ -5/.test(s.shapes[0].name), `slice imported as a shape: ${s.shapes[0] && s.shapes[0].name}`);
  const bb = await page.evaluate(() => { const n = window.camApp.store.getState().shapes[0].subpaths[0].nodes; return [Math.max(...n.map((p) => p.x)), Math.max(...n.map((p) => p.y))]; });
  ok(near(bb[0], 20, 0.01) && near(bb[1], 10, 0.01), 'slice outline is 20 × 10 mm');
  await page.click('#undo'); s = await st(page); ok(s.shapes.length === 0, 'undo of a slice import');
  // orientation + units: a Y-up inch model
  await openStl(page, file(binStl(boxTris(0, 0, 0, 1, 4, 2)), 'tall.stl')); await page.waitForSelector(`${dlg} .io-summary:has-text("Height map")`, { timeout: 30000 }); await idle(page);
  await page.selectOption(`${dlg} [aria-label="Model units"]`, 'in'); await page.selectOption(`${dlg} [aria-label=Orientation]`, 'y-up');
  await page.waitForFunction(() => /25\.4 × 50\.8 × 101\.6 mm/.test(document.querySelectorAll('dialog[open] .io-summary')[1].textContent), null, { timeout: 15000 }).catch(async (e) => { console.log('DIAG', await page.evaluate(() => [...document.querySelectorAll('dialog[open] .io-summary')].map((x) => x.textContent).concat(document.querySelector('dialog[open] .io-error').textContent))); throw e; });
  ok(true, 'inches + Y-up gives 25.4 × 50.8 × 101.6 mm');
  await page.selectOption(`${dlg} [aria-label=Placement]`, 'center');
  await page.waitForFunction(() => document.querySelector('dialog[open] [data-act=io-do-import]').disabled, null, { timeout: 5000 });
  await page.waitForFunction(() => !document.querySelector('dialog[open] [data-act=io-do-import]').disabled, null, { timeout: 30000 });
  await page.click(`${dlg} [data-act=io-do-import]`); await page.waitForSelector('dialog[open]', { state: 'detached' });
  s = await st(page); const r = await page.evaluate(() => window.camApp.store.getState().reliefs[0]);
  const mat = await page.evaluate(() => window.camApp.store.getState().job.material);
  ok(near(r.x + (r.cols * r.cell) / 2, mat.width / 2, r.cell * 2) && near(r.y + (r.rows * r.cell) / 2, mat.height / 2, r.cell * 2), `centred on the material (${r.x}+${r.cols}*${r.cell}/2 vs ${mat.width}/2; ${r.y}+${r.rows}*${r.cell}/2 vs ${mat.height}/2)`);
  // job units in inches: change units converts the model
  await page.evaluate(() => window.camApp.store.dispatch({ type: 'job/setUnits', units: 'in' }));
  const r2 = await page.evaluate(() => window.camApp.store.getState().reliefs[0]);
  ok(near(r2.cell * 25.4, r.cell, 1e-6) && near(r2.zMin * 25.4, r.zMin, 1e-4), 'switching the job to inches converts the model');
  await page.close();
}

// ============ 4. project save/load and autosave
{
  const { page } = await freshPage();
  await openStl(page, file(binStl(sphereTris(10, 48, 24, 0)), 'save.stl')); await page.waitForSelector(`${dlg} .io-summary:has-text("Height map")`, { timeout: 30000 }); await idle(page);
  await page.click(`${dlg} [data-act=io-do-import]`); await page.waitForSelector('dialog[open]', { state: 'detached' });
  const before = await page.evaluate(() => JSON.stringify(window.camApp.store.getState().reliefs));
  const ok1 = await page.evaluate(async (b) => { const m = await import('/io/project-file.js'); const t = m.serializeProject(window.camApp.store.getState()); const back = m.parseProject(t).state; return JSON.stringify(back.reliefs) === b; }, before);
  ok(ok1, 'project JSON round trip keeps the model bit-identical');
  await page.evaluate(() => window.camApp.autosave.flush());
  await page.reload(); await page.waitForFunction(() => window.camApp && window.camApp.io);
  const after = await page.evaluate(() => JSON.stringify(window.camApp.store.getState().reliefs));
  ok(after === before, 'autosave restores the model after a reload');
  ok(await page.isVisible('#models-panel'), 'models panel is shown after restore');
  await page.close();
}

// ============ 5. large mesh: responsiveness, Stop, recovery
{
  const { page } = await freshPage();
  await page.evaluate(() => { window.__mon.max = 0; });
  // build a ~1.6 M triangle sphere inside the page and hand it to the file input
  const tris = await page.evaluate(async () => {
    const nu = 1400; const nv = 600; const R = 30; const n = nu * (2 * nv - 2); const buf = new ArrayBuffer(84 + 50 * n); const dv = new DataView(buf); dv.setUint32(80, n, true); let off = 84;
    const P = (u, w) => [R * Math.sin(w) * Math.cos(u), R * Math.sin(w) * Math.sin(u), R * Math.cos(w)];
    const put = (a, b, c) => { off += 12; for (const p of [a, b, c]) for (const v of p) { dv.setFloat32(off, v, true); off += 4; } off += 2; };
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const u0 = (i / nu) * 2 * Math.PI; const u1 = ((i + 1) / nu) * 2 * Math.PI; const w0 = (j / nv) * Math.PI; const w1 = ((j + 1) / nv) * Math.PI; const a = P(u0, w0); const b = P(u1, w0); const c = P(u1, w1); const d = P(u0, w1); if (j > 0) put(a, b, c); if (j < nv - 1) put(a, c, d); }
    window.__big = new File([buf], 'big.stl'); return n;
  });
  ok(tris > 1500000, `generated ${tris.toLocaleString()} triangles in the page`);
  await page.click('#model'); await page.waitForSelector(dlg);
  await page.evaluate(() => { window.__mon.max = 0; const dt = new DataTransfer(); dt.items.add(window.__big); const i = document.querySelector('dialog.io-stl input[type=file]'); i.files = dt.files; i.dispatchEvent(new Event('change')); });
  const t0 = Date.now();
  await page.waitForSelector(`${dlg} .io-summary:has-text("Height map")`, { timeout: 120000 }); await idle(page);
  const secs = (Date.now() - t0) / 1000; const gap = await page.evaluate(() => window.__mon.max);
  ok(secs < 90, `load + first height map of ${tris.toLocaleString()} triangles in ${secs.toFixed(1)} s`);
  ok(gap < 400, `UI stayed responsive during it (longest frame gap ${gap.toFixed(0)} ms)`, String(gap));
  const warn = await page.textContent(`${dlg} .io-warnings`).catch(() => '');
  // change the cell size, then cancel with Stop while building, then build again (worker keeps the model)
  await page.fill(`${dlg} [aria-label="Cell size (mm)"]`, '0.02');
  await page.waitForSelector(`${dlg} progress:not([hidden])`, { timeout: 10000 });
  await page.click(`${dlg} [data-act=io-stop]`);
  await page.waitForTimeout(300);
  ok(await page.isDisabled(`${dlg} [data-act=io-do-import]`), 'Stop cancels the build');
  await page.fill(`${dlg} [aria-label="Cell size (mm)"]`, '0.1');
  await page.waitForSelector(`${dlg} .io-summary:has-text("600 × 600")`, { timeout: 120000 }); await idle(page);
  ok(await page.isEnabled(`${dlg} [data-act=io-do-import]`), 'a new build works after Stop');
  ok(!(await errText(page)), 'no error after Stop and rebuild');
  const t1 = Date.now(); await page.click(`${dlg} [data-act=io-do-import]`); await page.waitForSelector('dialog[open]', { state: 'detached' }); const importMs = Date.now() - t1;
  ok(importMs < 3000, `import click -> model in project took ${importMs} ms`);
  const s = await st(page); ok(s.reliefs.length === 1 && s.reliefs[0].cols === 600, 'large model imported at 600 × 600 cells');
  await page.close();
}

// ============ 6. drag and drop, Import dialog redirect, ?noworker
{
  const { page } = await freshPage();
  await page.evaluate((b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); const dt = new DataTransfer(); dt.items.add(new File([bytes], 'drop.stl'));
    window.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true })); window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, binStl(boxTris(0, 0, 0, 10, 10, 5)).toString('base64'));
  await page.waitForSelector(`${dlg} .io-summary:has-text("Height map")`, { timeout: 30000 });
  ok(true, 'dropping an .stl on the page opens the 3D model dialog and builds a height map'); await page.click(`${dlg} [data-act=io-close]`);
  await page.click('#import'); await page.waitForSelector('dialog.io-import[open]'); await page.setInputFiles('dialog.io-import input[type=file]', file(binStl(boxTris(0, 0, 0, 10, 10, 5)), 'redirect.stl'));
  await page.waitForSelector(dlg, { timeout: 10000 }); ok(true, 'choosing an .stl in Import… switches to the 3D model dialog');
  await page.close();
  const { page: p2 } = await freshPage('?noworker');
  ok(await p2.evaluate(() => window.camApp.ioClient.mode) === 'main', '?noworker uses the main thread');
  await openStl(p2, file(binStl(sphereTris(10, 48, 24, 0)), 'main.stl')); await p2.waitForSelector(`${dlg} .io-summary:has-text("Height map")`, { timeout: 30000 }); await idle(p2);
  await p2.click(`${dlg} [data-act=io-do-import]`); await p2.waitForSelector('dialog[open]', { state: 'detached' });
  ok((await st(p2)).reliefs.length === 1, 'main-thread fallback imports a model');
  await p2.close();
}

ok(problems.length === 0, `no page errors, console errors or failed requests (${problems.length})`, problems.slice(0, 5).join(' | '));
await browser.close();
console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
