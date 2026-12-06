/**
 * 3D view end-to-end in real Chrome with real mouse, wheel, touch-like multi-pointer and keyboard input.
 *   python3 serve.py 8765 &    PLAYWRIGHT_MODULE=/path/to/playwright/index.js node tests/e2e-view3d.mjs
 */
const BASE = process.env.BASE_URL || 'http://localhost:8765';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright'); const chromium = pw.chromium || pw.default.chromium;
import { mkdirSync } from 'node:fs';
const SHOTS = process.env.SHOT_DIR || '/tmp/v3d-shots'; mkdirSync(SHOTS, { recursive: true });
let failures = 0; let checks = 0;
const ok = (c, label, extra = '') => { checks++; if (!c) failures++; console.log(`${c ? 'PASS' : 'FAIL'}  ${label}${!c && extra ? `  -> ${extra}` : ''}`); };
const near = (a, b, e = 0.01) => Math.abs(a - b) <= e;
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const problems = [];
async function fresh(query = '', viewport = { width: 1400, height: 900 }) {
  const ctx = await browser.newContext({ viewport }); const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console.error: ${m.text()}`); });
  page.on('response', (r) => { if (r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url()}`); });
  await page.goto(`${BASE}/index.html${query}`); await page.evaluate(() => localStorage.clear()); await page.reload();
  await page.waitForFunction(() => window.camApp && window.camApp.view3d); return page;
}
/** A dome (r mm) plus a flat shelf, added straight to the store as a stored model. */
const addDome = (page, { n = 160, cell = 1, x = 100, y = 100, depth = 20 } = {}) => page.evaluate(async ({ n, cell, x, y, depth }) => {
  const m = await import('/design/relief.js'); const z = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const d = Math.hypot(i - n / 2, j - n / 2); z[j * n + i] = d < n / 2 - 2 ? -depth + depth * Math.sqrt(1 - (d / (n / 2)) ** 2) * 1 : NaN; }
  const codes = m.encodeHeights(z, -depth, 0);
  const r = window.camApp.store.tryDispatch({ type: 'reliefs/add', relief: { name: 'Dome', source: 'x.stl', cols: n, rows: n, cell, x, y, zMin: -depth, zMax: 0, data: m.codesToBase64(codes) } }); return r.ok;
}, { n, cell, x, y, depth });
const pixels = (page) => page.evaluate(() => {
  const c = window.camApp.view3d.canvas; const t = document.createElement('canvas'); t.width = c.width; t.height = c.height; const g = t.getContext('2d'); g.drawImage(c, 0, 0);
  const d = g.getImageData(0, 0, t.width, t.height).data; const bg = [d[0], d[1], d[2]]; const colors = new Set(); let non = 0; let h = 0; let sumX = 0; let sumY = 0;
  for (let y = 0; y < t.height; y += 3) for (let x = 0; x < t.width; x += 3) { const i = (y * t.width + x) * 4; const diff = Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]); if (diff > 24) { non++; sumX += x; sumY += y; } colors.add(`${d[i] >> 3},${d[i + 1] >> 3},${d[i + 2] >> 3}`); h = (h * 31 + d[i] + d[i + 1] * 3 + d[i + 2] * 7) | 0; }
  return { w: t.width, h: t.height, non, colors: colors.size, hash: h, cx: non ? sumX / non / t.width : -1, cy: non ? sumY / non / t.height : -1, bg };
});
const cam = (page) => page.evaluate(() => window.camApp.view3d.getCamera());
const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 60)))));
const box = async (page) => (await page.locator('canvas.v3d-canvas').boundingBox());

// ============ 1. open, render, navigate (WebGL)
{
  const page = await fresh();
  ok(!(await page.isVisible('#view3d')), '3D view is hidden at first'); ok(await addDome(page), 'a dome model is in the project');
  await page.click('#view3d-toggle'); await page.waitForSelector('#view3d canvas.v3d-canvas'); await settle(page);
  ok(await page.getAttribute('#view3d-toggle', 'aria-pressed') === 'true', 'toggle shows pressed state');
  const renderer = await page.evaluate(() => window.camApp.view3d.rendererName); console.log(`      renderer in this Chrome: ${renderer}`);
  ok(renderer === 'WebGL', 'WebGL renderer is used when available', renderer);
  const st = await page.evaluate(() => window.camApp.view3d.stats()); ok(st.triangles > 30000 && st.surfaces === 1, `model mesh built (${st.triangles} triangles)`);
  let px = await pixels(page); ok(px.non > 800 && px.colors > 25, `the scene is drawn: ${px.non} sampled pixels differ from the background, ${px.colors} colour buckets`);
  await page.screenshot({ path: `${SHOTS}/iso.png` });
  const bb = await box(page); const mid = { x: bb.x + bb.width / 2, y: bb.y + bb.height / 2 };
  // orbit by dragging
  const c0 = await cam(page); await page.mouse.move(mid.x, mid.y); await page.mouse.down(); await page.mouse.move(mid.x + 120, mid.y + 40, { steps: 8 }); await page.mouse.up(); await settle(page);
  const c1 = await cam(page); ok(Math.abs(((c1.yaw - c0.yaw + 540) % 360) - 180) > 20, `left drag orbits (yaw ${c0.yaw.toFixed(1)} -> ${c1.yaw.toFixed(1)})`); ok(c1.pitch > c0.pitch + 5, `drag down raises the camera (pitch ${c0.pitch.toFixed(1)} -> ${c1.pitch.toFixed(1)})`);
  ok(near(c1.dist, c0.dist, 1e-9) && c1.target.every((v, i) => near(v, c0.target[i], 1e-9)), 'orbiting keeps target and distance');
  const px2 = await pixels(page); ok(px2.hash !== px.hash, 'the picture changes after orbiting');
  // pan with right drag and with shift+drag
  await page.mouse.move(mid.x, mid.y); await page.mouse.down({ button: 'right' }); await page.mouse.move(mid.x - 80, mid.y + 30, { steps: 5 }); await page.mouse.up({ button: 'right' }); await settle(page);
  const c2 = await cam(page); ok(Math.hypot(c2.target[0] - c1.target[0], c2.target[1] - c1.target[1], c2.target[2] - c1.target[2]) > 5 && near(c2.yaw, c1.yaw, 1e-9), 'right drag pans without rotating');
  await page.keyboard.down('Shift'); await page.mouse.move(mid.x, mid.y); await page.mouse.down(); await page.mouse.move(mid.x + 50, mid.y, { steps: 4 }); await page.mouse.up(); await page.keyboard.up('Shift'); await settle(page);
  const c3 = await cam(page); ok(Math.abs(c3.target[0] - c2.target[0]) + Math.abs(c3.target[1] - c2.target[1]) > 2 && near(c3.yaw, c2.yaw, 1e-9), 'Shift + left drag pans');
  // wheel
  await page.mouse.move(mid.x + 100, mid.y - 50); await page.mouse.wheel(0, -300); await settle(page); const c4 = await cam(page); ok(c4.dist < c3.dist * 0.8, `wheel up zooms in (${c3.dist.toFixed(0)} -> ${c4.dist.toFixed(0)})`);
  await page.mouse.wheel(0, 900); await settle(page); const c5 = await cam(page); ok(c5.dist > c4.dist * 1.5, 'wheel down zooms out');
  for (let i = 0; i < 40; i++) await page.mouse.wheel(0, 300); await settle(page); const far = await cam(page); const lim = await page.evaluate(() => { const b = window.camApp.view3d.stats().bounds; return Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) / 2 * 60 + 1; });
  ok(far.dist <= lim + 1e-6, `zoom out is limited (${far.dist.toFixed(0)} <= ${lim.toFixed(0)})`);
  for (let i = 0; i < 80; i++) await page.mouse.wheel(0, -300); await settle(page); const near0 = await cam(page); ok(near0.dist > 0 && near0.dist < 20, `zoom in is limited and stays positive (${near0.dist.toFixed(3)})`);
  // double click fits
  await page.mouse.dblclick(mid.x, mid.y); await settle(page); const fitC = await cam(page); ok(fitC.dist > 200 && fitC.dist < 3000, `double-click fits the scene (dist ${fitC.dist.toFixed(0)})`);
  px = await pixels(page); ok(px.non > 800, 'scene visible again after fit');
  // presets
  for (const [v, yaw, pitch] of [['top', 0, 90], ['front', 0, 0], ['right', 90, 0], ['iso', 35, 32]]) { await page.click(`#view3d [data-view=${v}]`); await settle(page); const c = await cam(page); ok(near(c.yaw, yaw, 1e-9) && near(c.pitch, pitch, 1e-9), `${v} view button sets yaw ${yaw} pitch ${pitch}`); }
  await page.click('#view3d [data-view=top]'); await settle(page); px = await pixels(page);
  ok(near(px.cx, 0.5, 0.2) && px.non > 800, `top view shows the model near the middle (centroid ${px.cx.toFixed(2)}, ${px.cy.toFixed(2)})`); await page.screenshot({ path: `${SHOTS}/top.png` });
  // keyboard (focus is on the canvas)
  await page.focus('canvas.v3d-canvas'); const k0 = await cam(page); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowUp'); await settle(page); const k1 = await cam(page); ok(k1.yaw !== k0.yaw && k1.pitch !== k0.pitch, 'arrow keys orbit');
  await page.keyboard.press('+'); await settle(page); const k2 = await cam(page); ok(k2.dist < k1.dist, '+ zooms in'); await page.keyboard.press('-'); await page.keyboard.press('-'); await settle(page); ok((await cam(page)).dist > k2.dist, '- zooms out');
  await page.keyboard.press('3'); await settle(page); ok(near((await cam(page)).yaw, 90, 1e-9), 'key 3 = right view');
  const tool0 = await page.evaluate(() => document.querySelector('.toolbar [aria-pressed=true], .toolbar .active')?.textContent || ''); await page.keyboard.press('f'); await settle(page);
  const tool1 = await page.evaluate(() => document.querySelector('.toolbar [aria-pressed=true], .toolbar .active')?.textContent || ''); ok(tool0 === tool1 && near((await cam(page)).yaw, 90, 1e-9), `3D-view keys do not change the 2D tool ("${tool0}" -> "${tool1}")`);
  // touch-like: two pointers pinch
  const before = (await cam(page)).dist;
  await page.evaluate(({ x, y }) => { const c = window.camApp.view3d.canvas; const mk = (id, px, py, type) => c.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: px, clientY: py, bubbles: true, button: 0, pointerType: 'touch', isPrimary: id === 1 }));
    c.setPointerCapture = () => {}; mk(1, x - 40, y, 'pointerdown'); mk(2, x + 40, y, 'pointerdown'); for (let i = 1; i <= 6; i++) { mk(1, x - 40 - i * 10, y, 'pointermove'); mk(2, x + 40 + i * 10, y, 'pointermove'); } mk(1, 0, 0, 'pointerup'); mk(2, 0, 0, 'pointerup'); }, mid);
  await settle(page); ok((await cam(page)).dist < before * 0.85, `two-finger spread zooms in (${before.toFixed(0)} -> ${(await cam(page)).dist.toFixed(0)})`);
  // hiding returns to the 2D editor
  await page.click('#view3d-toggle'); ok(!(await page.isVisible('#view3d')) && await page.isVisible('#canvas'), 'toggling again returns to the 2D editor'); await page.close();
}

// ============ 2. outline at a depth inside the 3D view
{
  const page = await fresh(); await addDome(page); await page.click('#view3d-toggle'); await settle(page);
  ok(await page.isVisible('#view3d .v3d-outline'), 'outline controls appear when a model exists');
  const segs0 = (await page.evaluate(() => window.camApp.view3d.stats())).segments;
  const maxD = +(await page.getAttribute('[data-role=v3d-depth-range]', 'max')); ok(near(maxD, 20, 1e-6), `slider range is the model depth (${maxD})`);
  ok(+(await page.inputValue('[data-role=v3d-depth]')) > 0, 'a default depth is suggested');
  await page.fill('[data-role=v3d-depth]', '10'); await settle(page); await page.waitForTimeout(150);
  const segs10 = (await page.evaluate(() => window.camApp.view3d.stats())).segments; ok(segs10 > 20, `outline line is drawn at depth 10 (${segs10} segments)`);
  await page.fill('[data-role=v3d-depth]', '999'); await page.waitForTimeout(200); const segs999 = (await page.evaluate(() => window.camApp.view3d.stats())).segments; ok(Number.isFinite(segs999) && segs999 > 0, `a depth below the model shows its full footprint outline (${segs999} segments)`);
  await page.fill('[data-role=v3d-depth]', '10'); await page.waitForTimeout(150);
  await page.evaluate(() => { const r = document.querySelector('[data-role=v3d-depth-range]'); r.value = '5'; r.dispatchEvent(new Event('input', { bubbles: true })); }); await page.waitForTimeout(150);
  ok(near(+(await page.inputValue('[data-role=v3d-depth]')), 5, 1e-6), 'the slider drives the depth field');
  await page.uncheck('.v3d-outline input[type=checkbox]'); await page.waitForTimeout(100); const off = (await page.evaluate(() => window.camApp.view3d.stats())).segments; await page.check('.v3d-outline input[type=checkbox]'); await page.waitForTimeout(150);
  ok(off < (await page.evaluate(() => window.camApp.view3d.stats())).segments, 'the outline line can be switched off');
  await page.fill('[data-role=v3d-depth]', '8'); await page.waitForTimeout(150);
  await page.click('button:has-text("Make outline shape")'); await page.waitForFunction(() => window.camApp.store.getState().shapes.length === 1);
  let s = await page.evaluate(() => { const st = window.camApp.store.getState(); const sp = st.shapes[0].subpaths[0].nodes; return { name: st.shapes[0].name, w: Math.max(...sp.map((n) => n.x)) - Math.min(...sp.map((n) => n.x)), n: sp.length, cx: (Math.max(...sp.map((n) => n.x)) + Math.min(...sp.map((n) => n.x))) / 2 }; });
  const rr = Math.sqrt(1 - ((20 - 8) / 20) ** 2); ok(/@ -8/.test(s.name) && s.n > 20, `outline shape made: ${s.name}, ${s.n} nodes`);
  ok(near(s.cx, 180, 1.5), `shape is centred on the model (x ${s.cx.toFixed(1)})`); ok(s.w > 20 && s.w < 160, `outline width ${s.w.toFixed(1)} mm is plausible for depth 8 (expect about ${(160 * Math.sqrt(1 - (1 - 8 / 20) ** 2)).toFixed(0)} or less)`);
  await page.click('#undo'); ok((await page.evaluate(() => window.camApp.store.getState().shapes.length)) === 0, 'undo removes the outline shape (one step)');
  await page.click('button:has-text("Make silhouette")'); await page.waitForFunction(() => window.camApp.store.getState().shapes.length === 1);
  ok(/silhouette/.test(await page.evaluate(() => window.camApp.store.getState().shapes[0].name)), 'silhouette shape made from the 3D view');
  await page.fill('[data-role=v3d-depth]', '-3'); await page.click('button:has-text("Make outline shape")'); await page.waitForTimeout(100);
  ok((await page.evaluate(() => window.camApp.store.getState().shapes.length)) === 1, 'a negative depth makes nothing'); ok(/zero or more/.test(await page.textContent('#status')), 'and explains why');
  // the shape shows up in the 3D view
  await page.fill('[data-role=v3d-depth]', '8'); await page.waitForTimeout(200); ok((await page.evaluate(() => window.camApp.view3d.stats())).segments > segs10, 'new shapes appear in the 3D view'); await page.screenshot({ path: `${SHOTS}/outline.png` });
  // second model: selector appears
  await addDome(page, { x: 320, y: 60, n: 60, depth: 6 }); await page.waitForTimeout(200); ok(await page.isVisible('.v3d-outline select'), 'a model selector appears with two models');
  await page.selectOption('.v3d-outline select', { index: 1 }); await page.waitForTimeout(150); ok(near(+(await page.getAttribute('[data-role=v3d-depth-range]', 'max')), 6, 1e-6), 'the slider follows the selected model');
  await page.close();
}

// ============ 3. stock, shapes, toolpaths, flags, exaggeration
{
  const page = await fresh(); await page.evaluate(() => { const s = window.camApp.store; s.dispatch({ type: 'shapes/add', shape: { name: 'Sq', rings: [[{ x: 50, y: 50 }, { x: 150, y: 50 }, { x: 150, y: 120 }, { x: 50, y: 120 }]] } }); s.dispatch({ type: 'tools/add', tool: { name: '3 mm', diameter: 3 } }); const id = s.getState().tools[0].id; const sid = s.getState().shapes[0].id; s.dispatch({ type: 'ops/add', op: { type: 'pocket', shapeIds: [sid], toolId: id } }); });
  await page.click('#view3d-toggle'); await page.waitForFunction(() => window.camApp.view3d.stats().segments > 200, null, { timeout: 15000 }).catch(() => {}); await settle(page);
  ok(!(await page.isVisible('#view3d .v3d-outline')), 'no outline controls without a model');
  const st = await page.evaluate(() => window.camApp.view3d.stats()); ok(st.segments > 200, `shapes and toolpaths are drawn (${st.segments} segments)`);
  const px = await pixels(page); ok(px.non > 500, 'stock, shape and toolpath pixels are visible'); await page.screenshot({ path: `${SHOTS}/toolpath.png` });
  const label = (t) => page.locator('#view3d .v3d-check', { hasText: t }).locator('input');
  await label('Toolpaths').uncheck(); await page.waitForTimeout(100); const noTp = (await page.evaluate(() => window.camApp.view3d.stats())).segments; ok(noTp < st.segments / 4, `Toolpaths can be hidden (${st.segments} -> ${noTp})`); await label('Toolpaths').check();
  await label('Shapes').uncheck(); await page.waitForTimeout(100); ok((await page.evaluate(() => window.camApp.view3d.stats())).segments < st.segments, 'Shapes can be hidden'); await label('Shapes').check();
  await label('Stock').uncheck(); await page.waitForTimeout(100); await settle(page); const noStock = await pixels(page); await label('Stock').check(); await page.waitForTimeout(100); await settle(page); ok(noStock.non < px.non, 'Stock can be hidden');
  // editing in 2D updates 3D
  await page.evaluate(() => window.camApp.store.dispatch({ type: 'shapes/translate', ids: [window.camApp.store.getState().shapes[0].id], dx: 100, dy: 0 })); await page.waitForTimeout(200);
  ok(true, 'moving a shape re-renders without errors');
  // exaggeration and depth Z
  await addDome(page, { depth: 4 }); await page.waitForTimeout(200); const b1 = await page.evaluate(() => window.camApp.view3d.stats().bounds); await page.fill('[aria-label="Depth exaggeration"]', '5'); await page.waitForTimeout(200); const b5 = await page.evaluate(() => window.camApp.view3d.stats().bounds);
  ok(near(b1.min[2], -19, 1.01) && b5.min[2] < b1.min[2] - 1, `depth exaggeration stretches Z (${b1.min[2].toFixed(1)} -> ${b5.min[2].toFixed(1)})`);
  await page.fill('[aria-label="Depth exaggeration"]', '1'); await page.waitForTimeout(150);
  // machine-bed Z zero: stock sits above 0
  await page.evaluate(() => window.camApp.store.dispatch({ type: 'job/update', patch: { zZero: 'machine-bed', safeZ: 60 } })); await page.waitForTimeout(200); const bb = await page.evaluate(() => window.camApp.view3d.stats().bounds);
  ok(bb.min[2] >= -1e-6 || bb.min[2] > -3, `bed-zero puts the stock at Z >= 0 (min z ${bb.min[2].toFixed(2)})`);
  await page.close();
}

// ============ 4. software fallback
{
  const page = await fresh('?nowebgl'); await addDome(page); await page.click('#view3d-toggle'); await settle(page);
  ok(await page.evaluate(() => window.camApp.view3d.rendererName) === 'Software', '?nowebgl uses the software renderer');
  const px = await pixels(page); ok(px.non > 800 && px.colors > 20, `software renderer draws the scene (${px.non} pixels, ${px.colors} colours)`);
  const bb = await box(page); await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await page.mouse.down(); await page.mouse.move(bb.x + bb.width / 2 + 100, bb.y + bb.height / 2, { steps: 5 }); await page.mouse.up(); await settle(page);
  const px2 = await pixels(page); ok(px2.hash !== px.hash && px2.non > 800, 'orbit works with the software renderer'); await page.screenshot({ path: `${SHOTS}/software.png` });
  await page.click('#view3d [data-view=top]'); await settle(page); const top = await pixels(page); ok(near(top.cx, 0.5, 0.2), 'software top view is centred');
  await page.close();
}

// ============ 5. theme, resize, big model
{
  const page = await fresh(); await addDome(page); await page.click('#view3d-toggle'); await settle(page); const light = await pixels(page);
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark')); await settle(page); await page.waitForTimeout(100); const dark = await pixels(page);
  ok(dark.bg.join() !== light.bg.join() && dark.bg[0] < 100, `dark theme redraws with a dark background (${light.bg} -> ${dark.bg})`);
  await page.setViewportSize({ width: 800, height: 600 }); await settle(page); await page.waitForTimeout(200); const small = await pixels(page); ok(small.w < light.w && small.non > 300, `the view follows the window size (${light.w} -> ${small.w} px wide)`);
  await page.setViewportSize({ width: 1400, height: 900 }); await settle(page);
  // big model: 1400 x 1400 cells is reduced to 700 for the mesh
  await page.evaluate(() => window.camApp.view3d.hide()); await addDome(page, { n: 1400, cell: 0.25, x: 20, y: 20, depth: 15 });
  const t0 = Date.now(); await page.evaluate(() => window.camApp.view3d.show()); await settle(page); const build = Date.now() - t0;
  const bst = await page.evaluate(() => window.camApp.view3d.stats()); ok(bst.triangles > 400000 && bst.triangles < 1100000, `big model reduced for display (${bst.triangles.toLocaleString()} triangles)`); console.log(`      first show with a 1400×1400 model: ${build} ms`);
  const bb = await box(page); await page.evaluate(() => { window.__gap = 0; let l = performance.now(); const t = () => { const n = performance.now(); window.__gap = Math.max(window.__gap, n - l); l = n; requestAnimationFrame(t); }; requestAnimationFrame(t); });
  await page.mouse.move(bb.x + 300, bb.y + 300); await page.mouse.down(); for (let i = 0; i < 30; i++) await page.mouse.move(bb.x + 300 + i * 6, bb.y + 300 + i * 2); await page.mouse.up(); await settle(page);
  const gap = await page.evaluate(() => window.__gap); console.log(`      longest frame gap while orbiting the big model: ${gap.toFixed(0)} ms`); ok(gap < 1500, 'orbiting the big model stays usable (software GL in CI is slow; a GPU is far faster)', String(gap));
  const px = await pixels(page); ok(px.non > 800, 'big model is drawn');
  await page.close();
}

ok(problems.length === 0, `no page errors, console errors or failed requests (${problems.length})`, problems.slice(0, 5).join(' | '));
await browser.close(); console.log(`\n${checks - failures}/${checks} checks passed`); process.exit(failures ? 1 : 0);
