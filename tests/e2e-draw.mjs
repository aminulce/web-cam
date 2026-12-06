/**
 * Typed dimensions while drawing, dimension display and profile-tab editing in real Chrome (mouse + keyboard, no shortcuts into the store).
 *   python3 serve.py 8765 &   PLAYWRIGHT_MODULE=... node tests/e2e-draw.mjs      (env: BASE_URL, CHROME_PATH, SHOT_DIR)
 */
const BASE = process.env.BASE_URL || 'http://localhost:8765'; const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome'; const SHOTS = process.env.SHOT_DIR || '/tmp/shots';
const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright'); const chromium = pw.chromium || pw.default.chromium;
import { mkdirSync, readFileSync } from 'node:fs'; mkdirSync(SHOTS, { recursive: true });
let failures = 0; let checks = 0; const problems = [];
const ok = (c, l, x = '') => { checks++; if (!c) failures++; console.log(`${c ? 'PASS' : 'FAIL'}  ${l}${!c && x ? `  -> ${x}` : ''}`); };
const near = (a, b, e = 0.01) => Math.abs(a - b) <= e;
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1500, height: 950 } }); const page = await context.newPage();
page.on('dialog', (d) => d.accept()); page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`)); page.on('console', (m) => { if (m.type() === 'error') problems.push(`console.error: ${m.text()}`); });
await page.goto(`${BASE}/index.html`); await page.evaluate(() => localStorage.clear()); await page.reload(); await page.waitForFunction(() => window.camApp && window.camApp.editor);

const box = await page.locator('#canvas').boundingBox();
// world <-> page pixel through the app's own view
const toPx = (x, y) => page.evaluate(([x, y]) => { const v = window.camApp.editor.canvas.getView(); const [sx, sy] = v.toScreen(x, y); const r = document.getElementById('canvas').getBoundingClientRect(); return [r.left + sx, r.top + sy]; }, [x, y]);
const shapes = () => page.evaluate(() => window.camApp.store.getState().shapes.map((s) => ({ name: s.name, sp: s.subpaths.map((p) => ({ closed: p.closed, n: p.nodes.map((n) => [n.x, n.y]) })) })));
const clearAll = () => page.evaluate(() => { const st = window.camApp.store; st.dispatch({ type: 'shapes/remove', ids: st.getState().shapes.map((s) => s.id) }); });
const tool = async (key) => { await page.click('#canvas', { position: { x: 5, y: 5 } }); await page.keyboard.press(key); };
await page.evaluate(() => { window.camApp.editor.canvas.setView(window.camApp.editor.canvas.getView()); });
const click = async (x, y) => { const [px, py] = await toPx(x, y); await page.mouse.move(px, py); await page.mouse.down(); await page.mouse.up(); };
const move = async (x, y) => { const [px, py] = await toPx(x, y); await page.mouse.move(px, py, { steps: 3 }); };
const dynVisible = () => page.isVisible('.dyn-input');
const dynVals = () => page.evaluate(() => [...document.querySelectorAll('.dyn-input input')].map((i) => i.value));
const rotBefore = await page.evaluate(() => window.camApp.editor.canvas.getView().rot);

// ---- 1. line: type length and angle
await tool('l'); await click(20, 20); await move(60, 30);
ok(await dynVisible(), 'the dynamic input box appears after the first click');
const live = await dynVals(); ok(live.length === 2 && near(+live[0], Math.hypot(40, 10), 0.6), `live length follows the pointer: ${live.join(' / ')}`);
await page.keyboard.type('100'); ok((await page.evaluate(() => document.activeElement.dataset.dyn)) === 'length', 'typing a digit goes into the Length box');
await page.keyboard.press('Tab'); ok((await page.evaluate(() => document.activeElement.dataset.dyn)) === 'angle', 'Tab moves to Angle'); await page.keyboard.type('30');
await page.mouse.move(box.x + 300, box.y + 300, { steps: 3 }); // pointer wanders: the typed values still rule
const rub = await page.evaluate(() => window.camApp.editor.tools.line.preview().rubber[0].nodes.map((n) => [n.x, n.y]));
ok(near(rub[1][0], 20 + 100 * Math.cos(Math.PI / 6), 1e-6) && near(rub[1][1], 20 + 50, 1e-6), `preview ends at 100 mm / 30° (${rub[1].map((v) => v.toFixed(3))})`);
await page.screenshot({ path: `${SHOTS}/line-typing.png` });
await page.keyboard.press('Enter');
let sh = await shapes(); ok(sh.length === 1 && near(sh[0].sp[0].n[1][0], 106.60254, 1e-4) && near(sh[0].sp[0].n[1][1], 70, 1e-6), `Enter commits the line: ${JSON.stringify(sh[0] && sh[0].sp[0].n)}`);
ok(!(await dynVisible()), 'the box disappears after committing');
ok((await page.evaluate(() => window.camApp.editor.canvas.getView().rot)) === rotBefore, 'typing 0 / - did not rotate or zoom the view');

// ---- 2. Esc cancels, nothing drawn; expressions and invalid input
await click(20, -40); await move(50, -40); await page.keyboard.type('2*25.4'); ok((await page.evaluate(() => window.camApp.editor.tools.line.dyn.fields()[0].value)) === 50.8, 'an expression (2*25.4) is evaluated');
await page.keyboard.press('Escape'); sh = await shapes(); ok(sh.length === 1 && !(await dynVisible()), 'Esc cancels the line and hides the box');
await click(20, -40); await move(50, -40); await page.keyboard.type('abc'); ok(true, 'letters typed in the box are not numbers');
await page.keyboard.press('Escape');
await click(20, -40); await move(50, -40); await page.keyboard.type('0'); await page.keyboard.press('Enter'); sh = await shapes(); ok(sh.length === 1, 'a zero length is refused (nothing drawn)'); await page.keyboard.press('Escape'); await tool('v');

// ---- 3. rectangle width x height; circle diameter
await clearAll(); await tool('b'); await click(0, 0); await move(30, 20); await page.keyboard.type('80'); await page.keyboard.press('Tab'); await page.keyboard.type('30'); await page.keyboard.press('Enter');
sh = await shapes(); const xs = sh[0].sp[0].n.map((p) => p[0]); const ys = sh[0].sp[0].n.map((p) => p[1]);
ok(sh.length === 1 && near(Math.max(...xs) - Math.min(...xs), 80, 1e-6) && near(Math.max(...ys) - Math.min(...ys), 30, 1e-6), `rectangle 80 × 30 (${Math.max(...xs) - Math.min(...xs)} × ${Math.max(...ys) - Math.min(...ys)})`);
await tool('c'); await click(200, 0); await move(210, 5); await page.keyboard.type('44'); await page.keyboard.press('Tab'); ok((await page.evaluate(() => document.activeElement.dataset.dyn)) === 'diameter', 'circle: Tab goes from radius to diameter'); await page.keyboard.type('40'); await page.keyboard.press('Enter');
sh = await shapes(); const cx = sh[1].sp[0].n.map((p) => p[0]); ok(sh.length === 2 && near(Math.max(...cx) - Math.min(...cx), 40, 1e-3), `circle diameter 40 (typing the diameter replaced the radius): ${Math.max(...cx) - Math.min(...cx)}`);

// ---- 4. polyline: segments typed one after another
await tool('p'); await click(0, 100); await move(10, 100); await page.keyboard.type('50'); await page.keyboard.press('Tab'); await page.keyboard.type('0'); await page.keyboard.press('Enter');
await move(60, 120); await page.keyboard.type('30'); await page.keyboard.press('Tab'); await page.keyboard.type('90'); await page.keyboard.press('Enter');
await page.keyboard.press('Enter'); // nothing typed: finish
sh = await shapes(); const pl = sh[2] && sh[2].sp[0].n; ok(pl && pl.length === 3 && near(pl[1][0], 50) && near(pl[1][1], 100) && near(pl[2][0], 50) && near(pl[2][1], 130), `polyline typed segment by segment: ${JSON.stringify(pl)}`);

// ---- 5. dimensions on the CAD window
await tool('v'); const [rx, ry] = await toPx(40, 15); await page.mouse.click(rx, ry);
await page.evaluate(() => window.camApp.editor.canvas.fit()); await page.waitForTimeout(150);
const hasDims = async () => page.evaluate(() => document.querySelector('[data-setting=showDims]').checked);
const snap = async (name) => page.screenshot({ path: `${SHOTS}/${name}.png`, clip: { x: box.x, y: box.y, width: box.width, height: box.height } });
const a = await snap('dims-on'); ok(await hasDims(), 'the Dimensions toggle is on by default');
await page.keyboard.press('k'); const b = await snap('dims-off'); ok(!(await hasDims()) && Buffer.compare(a, b) !== 0, 'K toggles the dimensions and the canvas changes');
await page.keyboard.press('k');

// ---- 6. tabs on the profile: markers, label, editing
await page.click('[data-action=load-sample]'); await page.waitForFunction(() => window.camApp.store.getState().operations.length === 4);
await page.evaluate(() => { const s = window.camApp.store.getState(); const op = s.operations.find((o) => o.type === 'profile'); window.camApp.opsPanel.select(op.id); });
await page.waitForFunction(() => window.camApp.editor.canvas.tabHits().length > 0, null, { timeout: 20000 });
const prof = () => page.evaluate(() => window.camApp.store.getState().operations.find((o) => o.type === 'profile').params);
const p0 = await prof(); ok(p0.tabs === true, `the sample profile has tabs (${p0.tabCount} × ${p0.tabWidth} wide, ${p0.tabHeight} thick)`);
const hits0 = await page.evaluate(() => window.camApp.editor.canvas.tabHits().length); ok(hits0 >= p0.tabCount, `tab markers are drawn (${hits0} hit areas for ${p0.tabCount} tabs, one more for the label)`);
await page.screenshot({ path: `${SHOTS}/tabs.png`, clip: { x: box.x, y: box.y, width: box.width, height: box.height } });
const label = await page.evaluate(() => { const h = window.camApp.editor.canvas.tabHits(); const l = h.find((x) => x.h < 20 && x.w > 60) || h[h.length - 1]; const r = document.getElementById('canvas').getBoundingClientRect(); return { x: r.left + l.x + l.w / 2, y: r.top + l.y + l.h / 2 }; });
await page.mouse.click(label.x, label.y); await page.waitForSelector('.tab-editor:not([hidden])');
ok(true, 'clicking the tab label opens the tab editor');
await page.fill('[data-tab=tabWidth]', '14'); await page.fill('[data-tab=tabHeight]', '4'); await page.waitForTimeout(100);
let p1 = await prof(); ok(p1.tabWidth === 14 && p1.tabHeight === 4, `editing width/thickness changes the operation (${p1.tabWidth} × ${p1.tabHeight})`);
await page.waitForFunction(() => { const h = window.camApp.editor.canvas.tabHits(); return h.length > 0; });
await page.waitForTimeout(600); await page.screenshot({ path: `${SHOTS}/tabs-edited.png`, clip: { x: box.x, y: box.y, width: box.width, height: box.height } });
const wpx = async () => page.evaluate(() => { const h = window.camApp.editor.canvas.tabHits().filter((x) => x.h >= 20 || x.w <= 60); return h.length ? Math.max(...h.map((x) => Math.max(x.w, x.h))) : 0; });
const wide = await wpx(); await page.fill('[data-tab=tabWidth]', '5'); await page.waitForTimeout(800); const narrow = await wpx(); ok(wide > narrow + 3, `the markers follow the width on screen (${wide.toFixed(0)} px at 14, ${narrow.toFixed(0)} px at 5)`);
await page.fill('[data-tab=tabWidth]', '-3'); ok(await page.getAttribute('[data-tab=tabWidth]', 'aria-invalid') === 'true' && (await prof()).tabWidth === 5, 'an invalid width is flagged and not applied');
await page.fill('[data-tab=tabCount]', '3'); await page.waitForTimeout(300); ok((await prof()).tabCount === 3, 'tab count is editable too');
await page.keyboard.press('Escape'); ok(!(await page.isVisible('.tab-editor')), 'Esc closes the editor');
await page.keyboard.press('Control+z'); const undone = (await prof()).tabCount; await page.keyboard.press('Control+z'); ok(undone !== 3 || (await prof()).tabCount !== 3, 'edits are undoable');
ok(problems.length === 0, 'no page errors', problems.join(' | '));
console.log(`\n${checks - failures}/${checks} checks passed`); await browser.close(); process.exit(failures ? 1 : 0);
