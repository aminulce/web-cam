/**
 * Stage 5 end-to-end in real Chrome: the G-code panel (4 posts, units, arcs, editable templates, .nc download), every downloaded file
 * checked by the independent parser, the 2D / 3D preview with material-removal playback, the sample project, and moving / scaling a 3D model.
 *   python3 serve.py 8765 &    PLAYWRIGHT_MODULE=/path/to/playwright/index.js node tests/e2e-post.mjs
 */
const BASE = process.env.BASE_URL || 'http://localhost:8765';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright'); const chromium = pw.chromium || pw.default.chromium;
import { mkdirSync, readFileSync } from 'node:fs';
import { parseGcode } from './gcode-parser.js';
const SHOTS = process.env.SHOT_DIR || '/tmp/post-shots'; mkdirSync(SHOTS, { recursive: true });
let failures = 0; let checks = 0;
const ok = (c, label, extra = '') => { checks++; if (!c) failures++; console.log(`${c ? 'PASS' : 'FAIL'}  ${label}${!c && extra ? `  -> ${extra}` : ''}`); };
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const problems = [];
async function fresh(query = '', keepStorage = false, context = null) {
  context = context || await browser.newContext({ viewport: { width: 1500, height: 950 }, acceptDownloads: true });
  const page = await context.newPage(); await page.addInitScript(HOOK);
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console.error: ${m.text()}`); });
  page.on('response', (r) => { if (r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url()}`); });
  await page.goto(`${BASE}/index.html${query}`); if (!keepStorage) { await page.evaluate(() => localStorage.clear()); await page.reload(); }
  await page.waitForFunction(() => window.camApp && window.camApp.postPanel);
  return page;
}
const S = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.camApp.store.getState(), (k, v) => (k === 'data' ? undefined : v))));
// Chrome throttles repeated downloads from one page, so the matrix reads the file the page hands to the download (blob + file name); one test below uses a real download event.
const HOOK = () => { window.__dl = []; const mk = URL.createObjectURL.bind(URL); const blobs = new Map(); URL.createObjectURL = (b) => { const u = mk(b); blobs.set(u, b); return u; };
  const click = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download && blobs.has(this.href)) { const b = blobs.get(this.href); window.__dl.push(b.text().then((text) => ({ name: this.download, text }))); return; } return click.call(this); }; };
const download = async (page) => {
  const n = await page.evaluate(() => window.__dl.length); await page.click('[data-action=gcode-download]');
  try { await page.waitForFunction((n) => window.__dl.length > n, n, { timeout: 30000 }); } catch (e) { console.log('NO DOWNLOAD; panel says:', await page.textContent('[data-role=post-message]')); throw e; }
  return page.evaluate((n) => window.__dl[n], n);
};
const msgText = (page) => page.textContent('[data-role=post-message]');
const P = (page, wx, wy) => page.evaluate(([x, y]) => { const r = document.getElementById('canvas').getBoundingClientRect(); const [sx, sy] = window.camApp.editor.canvas.getView().toScreen(x, y); return [r.left + sx, r.top + sy]; }, [wx, wy]);
const addDome = (page, { n = 40, cell = 1, x = 100, y = 100, depth = 10 } = {}) => page.evaluate(async ({ n, cell, x, y, depth }) => {
  const m = await import('/design/relief.js'); const z = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const d = Math.hypot(i - n / 2 + 0.5, j - n / 2 + 0.5); z[j * n + i] = d < n / 2 - 1 ? -depth + depth * Math.sqrt(1 - (d / (n / 2)) ** 2) : NaN; }
  const codes = m.encodeHeights(z, -depth, 0);
  const r = window.camApp.store.tryDispatch({ type: 'reliefs/add', relief: { name: 'Dome', source: 'x.stl', cols: n, rows: n, cell, x, y, zMin: -depth, zMax: 0, data: m.codesToBase64(codes) } }); return r.ok ? window.camApp.store.getState().reliefs.at(-1).id : null;
}, { n, cell, x, y, depth });
const boundsMm = { minX: -3.01, maxX: 153.01, minY: -3.01, maxY: 103.01, minZ: -13, maxZ: 10 };

// ============ 1. sample project, every post and unit set through the UI, every downloaded file parsed
{
  const page = await fresh();
  await page.click('[data-action=load-sample]'); 
  let s = await S(page);
  ok(s.operations.length === 4 && ['drill', 'pocket', 'profile', 'vcarve'].every((t) => s.operations.some((o) => o.type === t)), 'Load sample project: drill, pocket, profile and V-carve operations exist');
  ok((await page.locator('[data-role=post-ops] li').count()) === 4, 'the G-code panel lists the four operations');
  for (const post of ['grbl', 'mach3', 'linuxcnc', 'generic']) {
    for (const units of ['mm', 'in']) {
      await page.selectOption('[data-role=post-id]', post); await page.selectOption('[data-role=post-units]', units);
      const f = await download(page); const p = parseGcode(f.text, { boundsMm });
      ok(p.errors.length === 0 && p.warnings.length === 0 && p.ended && p.units === units, `${post} / ${units}: downloaded ${f.name} parses with no errors or warnings`, JSON.stringify(p.errors.slice(0, 2)));
      ok(f.name.endsWith('.nc') && p.motions.some((m) => m.kind === 'arc'), `${post} / ${units}: the file is .nc and contains G2/G3 arcs`);
      const feeds = [...p.feeds]; const want = units === 'mm' ? [150, 400, 500, 600, 1200, 1500] : [5.91, 15.75, 19.69, 23.62, 47.24, 59.06];
      ok(feeds.every((v) => want.some((w) => Math.abs(w - v) < (units === 'mm' ? 0.06 : 0.01))), `${post} / ${units}: feed rates are the tools' feeds in the output units`, JSON.stringify(feeds));
      if (post === 'linuxcnc' && units === 'mm') ok(f.text.startsWith('%') && f.text.trimEnd().endsWith('%'), 'LinuxCNC file is wrapped in %');
      if (post === 'grbl' && units === 'mm') ok(!/\bM6\b/.test(f.text) && /\bM0\b/.test(f.text) && /\bG91\.1\b/.test(f.text), 'GRBL: no M6, M0 at tool change, G91.1 in the header');
    }
  }
  await page.selectOption('[data-role=post-id]', 'grbl'); await page.selectOption('[data-role=post-units]', 'mm');
  await page.uncheck('[data-role=post-arcs]'); let f = await download(page); let p = parseGcode(f.text, { boundsMm });
  ok(!p.motions.some((m) => m.kind === 'arc') && p.errors.length === 0, 'arcs off: no G2/G3 and still valid');
  await page.check('[data-role=post-arcs]'); await page.check('[data-role=post-lineno]'); f = await download(page);
  ok(/^N10 /.test(f.text) && parseGcode(f.text, { boundsMm }).errors.length === 0, 'line numbers option writes N words and stays valid');
  await page.uncheck('[data-role=post-lineno]');
  // operation subset and order
  await page.locator('[data-op]').nth(0).uncheck(); f = await download(page);
  ok(!f.text.includes('Drill corner holes') && f.text.includes('V-carve ring') && parseGcode(f.text, { boundsMm }).errors.length === 0, 'unticking an operation leaves it out of the program');
  await page.locator('[data-op]').nth(0).check();
  await page.locator('[data-role=post-ops] li').nth(0).locator('button', { hasText: '↓' }).click(); f = await download(page);
  ok(f.text.indexOf('V-carve ring') < f.text.indexOf('Drill corner holes') && parseGcode(f.text, { boundsMm }).errors.length === 0, 'the down arrow changes the order of the operations');
  await page.context().close();
}

// ============ 1b. one real browser download
{
  const page = await fresh(); await page.click('[data-action=load-sample]'); await page.evaluate(() => { delete HTMLAnchorElement.prototype.click; });
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click('[data-action=gcode-download]')]);
  const text = readFileSync(await d.path(), 'utf8'); const p = parseGcode(text, { boundsMm });
  ok(d.suggestedFilename().endsWith('.nc') && p.errors.length === 0 && p.ended, `a real browser download delivers ${d.suggestedFilename()} and it parses clean`);
  await page.context().close();
}

// ============ 2. editable templates: validation, use, persistence, reset
{
  const context = await browser.newContext({ viewport: { width: 1500, height: 950 }, acceptDownloads: true });
  let page = await fresh('', false, context);
  await page.click('[data-action=load-sample]'); await page.locator('[data-role=post-templates] summary').click();
  await page.fill('#tpl-header', 'G21 G90 G94 G17 {{bogus}}');
  ok(/bogus/.test(await page.textContent('[data-role=tpl-error]')), 'a template with an unknown placeholder shows the error right away');
  await page.click('[data-action=gcode-preview]'); await page.waitForTimeout(300);
  ok(/Fix the templates first/.test(await msgText(page)) && !(await page.locator('[data-role=gcode-preview]').count()), 'the preview is refused while a template is invalid');
  await page.fill('#tpl-header', '(MY SHOP HEADER {{project}})\nG21 G90 G94 G17 G54\n(bounds X {{minX}} {{maxX}})');
  ok((await page.textContent('[data-role=tpl-error]')) === '', 'a valid template clears the error');
  await page.fill('#tpl-footer', 'M5\n(all done: {{operations}} operations)\nM30');
  let f = await download(page); let p = parseGcode(f.text, { boundsMm });
  ok(f.text.startsWith('(MY SHOP HEADER Sample: plaque)') && /\(all done: 4 operations\)\nM30\n$/.test(f.text) && p.errors.length === 0, 'the edited header and footer are used and the file is still valid');
  await page.fill('#tpl-header', '(no units at all)\nG90');
  f = await download(page); p = parseGcode(f.text);
  ok(p.errors.some((e) => /units/.test(e.message)), 'the independent parser flags a template that leaves out the units code');
  await page.fill('#tpl-header', '(MY SHOP HEADER {{project}})\nG21 G90 G94 G17 G54');
  await page.selectOption('[data-role=post-id]', 'mach3');
  ok(!/MY SHOP/.test(await page.inputValue('#tpl-header')), 'templates are kept per post (Mach3 shows its own header)');
  await page.selectOption('[data-role=post-id]', 'grbl');
  ok(/MY SHOP/.test(await page.inputValue('#tpl-header')), 'switching back shows the edited GRBL header');
  await page.waitForTimeout(200); await page.close();
  page = await fresh('', true, context);
  ok(/MY SHOP/.test(await page.inputValue('#tpl-header')) && (await page.inputValue('[data-role=post-id]')) === 'grbl', 'template edits survive a reload (localStorage)');
  await page.selectOption('[data-role=post-units]', 'in'); await page.close(); page = await fresh('', true, context);
  ok((await page.inputValue('[data-role=post-units]')) === 'in', 'chosen options survive a reload');
  await page.locator('[data-role=post-templates] summary').click(); await page.click('[data-action=tpl-reset-header]');
  ok(!/MY SHOP/.test(await page.inputValue('#tpl-header')) && (await page.isDisabled('[data-action=tpl-reset-header]')), 'Reset brings the built-in header back');
  await context.close();
}

// ============ 3. preview: 2D path and 3D material removal
{
  const page = await fresh(); await page.click('[data-action=load-sample]'); await page.click('[data-action=gcode-preview]');
  await page.waitForSelector('[data-role=gcode-preview]'); await page.waitForFunction(() => Number(document.querySelector('[data-role=gp-2d]').dataset.drawn) > 0);
  const nonBg = (sel, pg = page) => pg.evaluate((sel) => { const c = document.querySelector(sel); const t = document.createElement('canvas'); t.width = c.width; t.height = c.height; const g = t.getContext('2d'); g.drawImage(c, 0, 0); const d = g.getImageData(0, 0, t.width, t.height).data; const bg = [d[0], d[1], d[2]]; let n = 0; for (let i = 0; i < d.length; i += 16) if (Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]) > 24) n++; return n; }, sel);
  ok((await nonBg('[data-role=gp-2d]')) > 800, '2D preview draws the stock and the toolpath');
  await page.screenshot({ path: `${SHOTS}/preview-2d-start.png` });
  const hAt = (x, y) => page.evaluate(([x, y]) => { const f = window.camApp.postPanel.getPreview().field; const i = Math.floor((x - f.minX) / f.cell); const j = Math.floor((y - f.minY) / f.cell); return f.z[j * f.cols + i]; }, [x, y]);
  const vol = () => page.evaluate(() => window.camApp.postPanel.getPreview().removedMm3());
  ok((await vol()) === 0 && (await hAt(8, 8)) === 0, 'at the start nothing has been removed');
  await page.evaluate(() => window.camApp.postPanel.getPreview().setPosition(0.5)); const half = await vol();
  await page.evaluate(() => window.camApp.postPanel.getPreview().setPosition(1)); const full = await vol();
  ok(half > 0 && full > half, `removed volume grows with the playback position (${Math.round(half)} → ${Math.round(full)} mm³)`);
  await page.evaluate(() => window.camApp.postPanel.getPreview().setPosition(0.2)); const early = await vol();
  ok(early < half, `scrubbing backwards restores material (${Math.round(early)} mm³ at 20 %)`);
  await page.evaluate(() => window.camApp.postPanel.getPreview().setPosition(1));
  ok((await hAt(8, 8)) <= -11.9, 'at the end the corner hole goes through the stock');
  ok(Math.abs((await hAt(25, 30)) + 4) < 0.1, `the pocket floor is 4 mm deep (${(await hAt(25, 30)).toFixed(2)})`);
  ok((await hAt(45, 45)) === 0, 'the island inside the pocket is untouched');
  ok((await hAt(100, 20)) === 0 && (await hAt(2, 50)) <= -11.9, 'uncut stock stays at the top; outside the cut-out outline is removed');
  ok((await hAt(110 + 17, 50)) < -0.5, 'the V-carved ring is cut');
  ok(Math.abs(full - (await vol())) < 1e-6, 'the final volume is stable');
  await page.click('[data-tab="3d"]'); await page.waitForFunction(() => Number(document.querySelector('[data-role=gp-3d]').dataset.frames) > 0);
  const rend = await page.getAttribute('[data-role=gp-3d]', 'data-renderer');
  ok((await nonBg('[data-role=gp-3d]')) > 2000, `3D simulation draws the cut stock (${rend} renderer)`);
  await page.waitForFunction(() => document.querySelector('[data-role=gp-3d]').dataset.stride === '1', null, { timeout: 8000 }); // the coarse mesh used while moving is replaced a moment after the last change
  const g3 = await page.evaluate(() => { const c = document.querySelector('[data-role=gp-3d]'); const f = window.camApp.postPanel.getPreview().field; return { tris: Number(c.dataset.tris), stride: Number(c.dataset.stride), cols: f.cols, cell: f.cell }; });
  ok(g3.cols >= 900 && g3.cell <= 0.15 && g3.stride === 1 && g3.tris > 1000, `simulation runs at ${g3.cell.toFixed(2)} mm cells (${g3.cols} across), full-resolution mesh of ${g3.tris} triangles`);
  await page.screenshot({ path: `${SHOTS}/preview-3d-end.png` });
  { const b = await page.locator('[data-role=gp-3d]').boundingBox(); await page.mouse.move(b.x + b.width * 0.62, b.y + b.height * 0.42); for (let i = 0; i < 9; i++) await page.mouse.wheel(0, -240); await page.waitForTimeout(400); await page.screenshot({ path: `${SHOTS}/preview-3d-closeup.png` }); for (let i = 0; i < 9; i++) await page.mouse.wheel(0, 240); await page.waitForTimeout(200); }
  const before = await page.getAttribute('[data-role=gp-3d]', 'data-frames'); const box = await page.locator('[data-role=gp-3d]').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 - 40, { steps: 6 }); await page.mouse.up();
  await page.waitForTimeout(200); ok(Number(await page.getAttribute('[data-role=gp-3d]', 'data-frames')) > Number(before), 'dragging orbits the 3D simulation');
  await page.screenshot({ path: `${SHOTS}/preview-3d-orbit.png` });
  await page.evaluate(() => window.camApp.postPanel.getPreview().setPosition(0.4)); await page.waitForTimeout(150); await page.screenshot({ path: `${SHOTS}/preview-3d-mid.png` });
  await page.evaluate(() => window.camApp.postPanel.getPreview().setPosition(0)); await page.click('[data-action=gp-play]'); await page.waitForTimeout(900);
  const pos = Number(await page.inputValue('[data-role=gp-slider]')); ok(pos > 5, `Play moves the slider (${pos})`);
  ok((await page.textContent('[data-action=gp-play]')) === 'Pause', 'the button says Pause while playing'); await page.click('[data-action=gp-play]');
  ok((await page.textContent('[data-role=gp-code]')).includes('▶') && /Line \d+ of \d+/.test(await page.textContent('[data-role=gp-info]')), 'the current G-code line is shown next to the preview');
  await page.keyboard.press('Escape'); await page.waitForTimeout(100);
  ok((await page.locator('[data-role=gcode-preview]').count()) === 0, 'Escape closes the preview');
  // software renderer fallback
  const sw = await fresh('?nowebgl'); await sw.click('[data-action=load-sample]'); await sw.click('[data-action=gcode-preview]'); await sw.waitForSelector('[data-role=gcode-preview]');
  await sw.evaluate(() => window.camApp.postPanel.getPreview().setPosition(1)); await sw.click('[data-tab="3d"]'); await sw.waitForFunction(() => Number(document.querySelector('[data-role=gp-3d]').dataset.frames) > 0);
  ok((await sw.getAttribute('[data-role=gp-3d]', 'data-renderer')) === 'software' && (await nonBg('[data-role=gp-3d]', sw)) > 2000, 'the software renderer also draws the simulation');
  await sw.screenshot({ path: `${SHOTS}/preview-3d-software.png` });
  await sw.context().close(); await page.context().close();
}

// ============ 4. refusals shown in the UI
{
  const page = await fresh(); await page.click('[data-action=gcode-download]'); await page.waitForTimeout(300);
  ok(/no operations/i.test(await msgText(page)), 'with no operations the panel says so instead of writing an empty file');
  await page.context().close();
}

// ============ 5. moving and scaling a 3D model
{
  const page = await fresh(); const id = await addDome(page, { x: 100, y: 100 });
  await page.evaluate(() => window.camApp.editor.canvas.fit()); await page.click('[data-tool=select]');
  const rec = async () => (await S(page)).reliefs[0];
  const [cx, cy] = await P(page, 120, 120); await page.mouse.click(cx, cy);
  ok(await page.evaluate(() => window.camApp.getModelSelection()) === id, 'the model is selected');
  // 2D corner handle: drag the top-right corner (140,140) away from the opposite corner (100,100)
  const [hx, hy] = await P(page, 140, 140); const [tx, ty] = await P(page, 160, 160);
  await page.mouse.move(hx, hy); await page.mouse.down(); await page.mouse.move((hx + tx) / 2, (hy + ty) / 2, { steps: 4 }); await page.mouse.move(tx, ty, { steps: 4 }); await page.mouse.up();
  let r = await rec(); ok(Math.abs(r.cell - 1.5) < 0.1 && Math.abs(r.x - 100) < 1 && Math.abs(r.y - 100) < 1, `dragging a corner handle scales about the opposite corner (cell ${r.cell.toFixed(2)}, origin ${r.x}, ${r.y})`);
  ok(await page.evaluate(() => window.camApp.store.canUndo()), 'the scale is an undo step'); await page.click('#undo'); r = await rec(); ok(r.cell === 1 && r.x === 100, 'undo restores the size');
  // panel fields
  await page.evaluate((id) => window.camApp.setModelSelection(id), id);
  await page.fill('#models-panel [data-field="Scale %"]', '200'); await page.press('#models-panel [data-field="Scale %"]', 'Enter'); await page.waitForTimeout(100);
  r = await rec(); ok(Math.abs(r.cell - 2) < 1e-6 && Math.abs(r.x + r.cols * r.cell / 2 - 120) < 1e-6, 'Scale % = 200 doubles the size about the centre');
  await page.fill('#models-panel [data-field="Z height"]', '5'); await page.press('#models-panel [data-field="Z height"]', 'Enter'); await page.waitForTimeout(100);
  r = await rec(); ok(Math.abs((r.zMax - r.zMin) - 5) < 1e-6 && r.zMax === 0, 'Model height 5 scales the depth and keeps the top at the surface');
  await page.fill('#models-panel [data-field="Width"]', '60'); await page.press('#models-panel [data-field="Width"]', 'Enter'); await page.waitForTimeout(100);
  r = await rec(); ok(Math.abs(r.cols * r.cell - 60) < 1e-6, 'Width 60 sets the width');
  await page.fill('#models-panel [data-field="Scale %"]', 'abc'); await page.press('#models-panel [data-field="Scale %"]', 'Enter');
  ok((await rec()).cell === r.cell, 'a bad number changes nothing');
  await page.screenshot({ path: `${SHOTS}/model-scaled.png` });
  // 3D drag on the plane
  await page.evaluate((id) => { window.camApp.store.dispatch({ type: 'reliefs/update', id, x: 100, y: 100 }); }, id);
  r = await rec(); const cxm = r.x + (r.cols * r.cell) / 2; const cym = r.y + (r.rows * r.cell) / 2;
  await page.click('#view3d-toggle'); await page.waitForTimeout(500);
  await page.evaluate(() => window.camApp.view3d.setCamera({ ...window.camApp.view3d.getCamera(), yaw: 0, pitch: 90 })); await page.waitForTimeout(300);
  await page.evaluate((id) => window.camApp.setModelSelection(id), id); await page.waitForTimeout(200);
  const box = await page.locator('canvas.v3d-canvas').boundingBox();
  const proj = (x, y) => page.evaluate(async ([x, y]) => { const m = await import('/design/camera3d.js'); const c = window.camApp.view3d.canvas.getBoundingClientRect(); const p = m.project(window.camApp.view3d.getCamera(), [x, y, 0], c.width, c.height); return [p.x, p.y]; }, [x, y]);
  const [ax, ay] = await proj(cxm, cym); const [bx, by] = await proj(cxm + 30, cym + 20);
  await page.mouse.move(box.x + ax, box.y + ay); await page.mouse.down(); await page.mouse.move(box.x + (ax + bx) / 2, box.y + (ay + by) / 2, { steps: 5 }); await page.waitForTimeout(100); await page.mouse.move(box.x + bx, box.y + by, { steps: 5 }); await page.mouse.up(); await page.waitForTimeout(150);
  const r2 = await rec(); ok(Math.abs(r2.x - r.x - 30) < 3 && Math.abs(r2.y - r.y - 20) < 3 && r2.cell === r.cell, `dragging the selected model in the 3D view moves it on the plane (moved ${(r2.x - r.x).toFixed(1)}, ${(r2.y - r.y).toFixed(1)})`);
  await page.screenshot({ path: `${SHOTS}/model-3d-moved.png` });
  await page.click('#undo'); const r3 = await rec(); ok(Math.abs(r3.x - r.x) < 0.5 || Math.abs(r3.x - r2.x) > 0.5, '3D drag is undoable');
  await page.context().close();
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (problems.length) { console.log('Problems seen in the browser:'); for (const p of [...new Set(problems)].slice(0, 12)) console.log(`  ${p}`); }
await browser.close();
process.exit(failures || problems.length ? 1 : 0);
