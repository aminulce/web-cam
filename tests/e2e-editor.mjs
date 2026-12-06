/**
 * Editor end-to-end check with REAL mouse and keyboard input (Playwright + Chrome).
 *
 *   python3 -m http.server 8765 --directory .
 *   PLAYWRIGHT_MODULE=/path/to/playwright/index.js node tests/e2e-editor.mjs      # env: BASE_URL, CHROME_PATH
 */
const BASE = process.env.BASE_URL || 'http://localhost:8765';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default.chromium;

let failures = 0; let checks = 0;
const ok = (cond, label, extra = '') => { checks++; if (!cond) failures++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${!cond && extra ? `  -> ${extra}` : ''}`); };
const near = (a, b, e = 0.01) => Math.abs(a - b) <= e;

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' });
// Count live listeners on window/document/MediaQueryList and live ResizeObserver targets, honouring AbortSignal removal.
await context.addInitScript(() => {
  const live = new Set();
  const kind = (t) => (t === window ? 'window' : t === document ? 'document' : t instanceof MediaQueryList ? 'media' : null);
  const add = EventTarget.prototype.addEventListener; const rem = EventTarget.prototype.removeEventListener;
  const keyOf = (t, type, fn, o) => `${kind(t)}|${type}|${(o && (typeof o === 'object' ? !!o.capture : !!o)) || false}`;
  const ids = new WeakMap(); let n = 0; const idOf = (fn) => { if (!ids.has(fn)) ids.set(fn, ++n); return ids.get(fn); };
  EventTarget.prototype.addEventListener = function (type, fn, o) {
    const k = kind(this);
    if (k && fn && (new Error().stack || '').includes(location.origin)) { // only listeners registered by the app's own scripts
      const key = `${keyOf(this, type, fn, o)}|${idOf(fn)}`;
      live.add(key);
      if (o && typeof o === 'object' && o.signal) o.signal.addEventListener('abort', () => live.delete(key), { once: true });
      if (o && typeof o === 'object' && o.once) { const orig = fn; fn = function (...a) { live.delete(key); return orig.apply(this, a); }; }
    }
    return add.call(this, type, fn, o);
  };
  EventTarget.prototype.removeEventListener = function (type, fn, o) { if (kind(this) && fn) live.delete(`${keyOf(this, type, fn, o)}|${idOf(fn)}`); return rem.call(this, type, fn, o); };
  const RO = window.ResizeObserver; const observed = new Set();
  window.ResizeObserver = class extends RO { observe(t, o) { observed.add(t); return super.observe(t, o); } unobserve(t) { observed.delete(t); return super.unobserve(t); } disconnect() { observed.clear(); return super.disconnect(); } };
  window.__listeners = () => ({ live: [...live].sort(), observers: observed.size });
});
const page = await context.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') problems.push(`console.error: ${m.text()}`); });
page.on('response', (r) => { if (r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url()}`); });
page.on('dialog', (d) => d.accept());

await page.goto(`${BASE}/index.html`);
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.waitForFunction(() => window.camApp && window.camApp.editor);

const S = () => page.evaluate(() => JSON.parse(JSON.stringify(window.camApp.store.getState())));
const VIEW = () => page.evaluate(() => { const v = window.camApp.editor.canvas.getView(); return { scale: v.scale, rot: v.rot, tx: v.tx, ty: v.ty }; });
const depth = () => page.evaluate(() => window.camApp.store.undoDepth());
const sel = () => page.evaluate(() => window.camApp.getSelection());
/** world -> page coordinates */
const P = (x, y) => page.evaluate(([wx, wy]) => { const r = document.getElementById('canvas').getBoundingClientRect(); const [sx, sy] = window.camApp.editor.canvas.getView().toScreen(wx, wy); return [r.left + sx, r.top + sy]; }, [x, y]);
const bounds = (shape) => { let b = null; for (const r of [...shape.rings, ...(shape.strokes || [])]) for (const p of r) b = b ? { minX: Math.min(b.minX, p.x), maxX: Math.max(b.maxX, p.x), minY: Math.min(b.minY, p.y), maxY: Math.max(b.maxY, p.y) } : { minX: p.x, maxX: p.x, minY: p.y, maxY: p.y }; return b; };
const selectLast = () => page.evaluate(() => { const s = window.camApp.store.getState().shapes; window.camApp.setSelection([s[s.length - 1].id]); });
const lastShape = async () => { const s = (await S()).shapes; return s[s.length - 1]; };
const key = async (k) => { await page.evaluate(() => document.activeElement && document.activeElement !== document.body && document.activeElement.id !== 'canvas' && document.activeElement.blur()); await page.keyboard.press(k); };
const tool = (id) => page.evaluate(() => window.camApp.editor.toolId);
async function drag(a, b, { button = 'left', steps = 6, mods = [] } = {}) {
  const [x0, y0] = await P(...a); const [x1, y1] = await P(...b);
  for (const m of mods) await page.keyboard.down(m);
  await page.mouse.move(x0, y0); await page.mouse.down({ button });
  await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps }); await page.mouse.move(x1, y1, { steps });
  await page.mouse.up({ button });
  for (const m of mods.slice().reverse()) await page.keyboard.up(m);
}
async function click(w, { mods = [], count = 1 } = {}) {
  const [x, y] = await P(...w);
  for (const m of mods) await page.keyboard.down(m);
  await page.mouse.move(x, y); await page.mouse.click(x, y, { clickCount: count });
  for (const m of mods.slice().reverse()) await page.keyboard.up(m);
}

// ---------- 1. Hi-DPI canvas
{
  const d = await page.evaluate(() => { const c = document.getElementById('canvas'); const r = c.getBoundingClientRect(); return { w: c.width, h: c.height, cw: r.width, ch: r.height, dpr: devicePixelRatio }; });
  ok(d.dpr === 2 && d.w === Math.round(d.cw * 2) && d.h === Math.round(d.ch * 2), `canvas backing store is ${d.w}x${d.h} for ${d.cw}x${d.ch} CSS px at DPR 2`);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  await page.waitForFunction(() => devicePixelRatio === 1);
  await page.mouse.move(700, 450); await page.mouse.move(710, 455); // Chrome's emulation sends no change event; the canvas notices on the next interaction
  await page.waitForTimeout(150);
  const d1 = await page.evaluate(() => { const c = document.getElementById('canvas'); const r = c.getBoundingClientRect(); return { ok: c.width === Math.round(r.width) && c.height === Math.round(r.height), w: c.width, cw: r.width }; });
  ok(d1.ok, `canvas follows a devicePixelRatio change (now ${d1.w} px for ${d1.cw} CSS px)`);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 2, mobile: false });
  await page.mouse.move(700, 450); await page.mouse.move(720, 455);
  await page.waitForTimeout(150);
  const d2 = await page.evaluate(() => { const c = document.getElementById('canvas'); const r = c.getBoundingClientRect(); return c.width === Math.round(r.width * 2); });
  ok(d2, 'and back to 2x');
}

// ---------- 2. Pan, zoom, rotate the view (the reported problem)
const empty = [300, 300];
let v0 = await VIEW(); let d0 = await depth();
await drag([200, 300], [260, 250], { button: 'middle' });
let v1 = await VIEW();
{
  const [ax, ay] = await P(200, 300); const dx = v1.tx - v0.tx; const dy = v1.ty - v0.ty;
  ok(Math.abs(Math.hypot(dx, dy)) > 20 && near(v1.scale, v0.scale, 1e-9) && near(v1.rot, v0.rot, 1e-9), `middle-button drag pans the view by (${dx.toFixed(0)}, ${dy.toFixed(0)}) px without zooming`);
  void ax; void ay;
}
v0 = v1; await drag([200, 300], [260, 250], { button: 'right' }); v1 = await VIEW();
ok(Math.hypot(v1.tx - v0.tx, v1.ty - v0.ty) > 20, 'right-button drag pans');
v0 = v1; await page.keyboard.down('Space'); await drag([200, 300], [260, 250]); await page.keyboard.up('Space'); v1 = await VIEW();
ok(Math.hypot(v1.tx - v0.tx, v1.ty - v0.ty) > 20, 'Space + left drag pans');
v0 = v1; await key('h'); await drag([200, 300], [260, 250]); v1 = await VIEW();
ok((await tool()) === 'hand' && Math.hypot(v1.tx - v0.tx, v1.ty - v0.ty) > 20, 'Hand tool: left drag pans');
await key('v');
v0 = v1; await drag([280, 330], [330, 350]); v1 = await VIEW();
ok(near(v1.tx, v0.tx, 1e-9) && near(v1.ty, v0.ty, 1e-9), 'Select tool: left drag on empty space is a box select, not a pan');
ok((await depth()) === d0, 'view changes never create undo steps');
// wheel zoom keeps the point under the cursor fixed
{
  const [mx, my] = await P(300, 200);
  const before = await page.evaluate(([x, y]) => { const r = document.getElementById('canvas').getBoundingClientRect(); return window.camApp.editor.canvas.getView().toWorld(x - r.left, y - r.top); }, [mx, my]);
  v0 = await VIEW();
  await page.mouse.move(mx, my); await page.mouse.wheel(0, -300);
  await page.waitForTimeout(300);
  v1 = await VIEW();
  const after = await page.evaluate(([x, y]) => { const r = document.getElementById('canvas').getBoundingClientRect(); return window.camApp.editor.canvas.getView().toWorld(x - r.left, y - r.top); }, [mx, my]);
  ok(v1.scale > v0.scale * 1.1 && Math.hypot(before[0] - after[0], before[1] - after[1]) * v1.scale < 0.5, `wheel zooms at the cursor (scale ${v0.scale.toFixed(2)} -> ${v1.scale.toFixed(2)}, anchor stays within half a pixel)`, JSON.stringify({ before, after, v0, v1 }));
  await page.mouse.wheel(0, 300); await page.waitForTimeout(300);
}
// view rotation
v0 = await VIEW();
await page.keyboard.press(']'); v1 = await VIEW();
ok(near(v1.rot - v0.rot, Math.PI / 12, 1e-9), 'key ] rotates the view by 15°');
await page.keyboard.down('Alt'); await page.mouse.move(700, 400); await page.mouse.wheel(0, 200); await page.keyboard.up('Alt'); await page.waitForTimeout(50);
v1 = await VIEW(); ok(v1.rot < v0.rot + Math.PI / 12 - 0.1, 'Alt + wheel rotates the view');
await page.click('[data-act=rot-view-cw]'); await page.click('[data-act=rot-view-ccw]');
await page.keyboard.press('0'); v1 = await VIEW();
ok(near(v1.rot, 0, 1e-9), 'key 0 resets the view rotation');
await page.click('[data-act=fit-view]');
ok((await depth()) === d0, 'toolbar zoom / rotate / fit buttons never touch the undo history');
// a rotated view still draws and hit-tests correctly
await key('b'); await page.keyboard.press(']'); await page.keyboard.press(']');
await drag([100, 100], [200, 150]);
let r1 = await lastShape();
ok(r1 && near(bounds(r1).minX, 100, 1e-6) && near(bounds(r1).maxX, 200, 1e-6) && near(bounds(r1).maxY, 150, 1e-6), 'rectangle drawn in a rotated view lands at the right world position');
await key('v'); await click([150, 125]);
ok((await sel()).length === 1, 'clicking in a rotated view selects the shape');
await page.keyboard.press('0');

// ---------- 3. Select and move (the other reported problem)
await page.click('[data-act=fit-view]');
await key('v'); await click([600 - 5, 5]); // empty -> deselect
d0 = await depth();
await drag([150, 125], [250, 225]); // dragging an unselected shape selects and moves it
let moved = await lastShape();
ok(near(bounds(moved).minX, 200, 1e-6) && near(bounds(moved).minY, 200, 1e-6) && near(bounds(moved).maxX, 300, 1e-6), 'dragging a shape moves it with the mouse (snapped to the grid)');
ok((await depth()) === d0 + 1 && (await sel()).length === 1, 'the move is one undo step and leaves the shape selected');
await page.keyboard.press('Control+z');
moved = await lastShape(); ok(near(bounds(moved).minX, 100, 1e-6), 'Ctrl+Z puts it back');
await page.keyboard.press('Control+y'); moved = await lastShape(); ok(near(bounds(moved).minX, 200, 1e-6), 'Ctrl+Y redoes it');
await key('ArrowRight'); await key('ArrowRight'); moved = await lastShape();
ok(near(bounds(moved).minX, 220, 1e-6), 'arrow keys nudge by the grid step');
await page.keyboard.press('Control+z'); moved = await lastShape(); ok(near(bounds(moved).minX, 200, 1e-6), 'both nudges undo together');
// handles
{
  await click([250, 225]); // keep selected
  const b = bounds(await lastShape());
  await drag([b.maxX, b.maxY], [b.maxX + 100, b.maxY + 50]);
  const s2 = bounds(await lastShape());
  ok(near(s2.maxX, b.maxX + 100, 1e-6) && near(s2.maxY, b.maxY + 50, 1e-6) && near(s2.minX, b.minX, 1e-6), 'dragging a corner handle resizes about the opposite corner');
  const cx = (s2.minX + s2.maxX) / 2; const cy = (s2.minY + s2.maxY) / 2;
  const wpp = await page.evaluate(() => window.camApp.editor.canvas.wpp());
  await drag([cx, s2.maxY + 26 * wpp], [cx + 300, cy], { mods: ['Shift'] });
  const s3 = bounds(await lastShape());
  ok(near(s3.maxX - s3.minX, s2.maxY - s2.minY, 0.5) && near(s3.maxY - s3.minY, s2.maxX - s2.minX, 0.5), 'dragging the rotate handle (Shift = 15° steps) turns the shape 90°');
}

// ---------- 4. Drawing tools with the mouse
const count = async () => (await S()).shapes.length;
let n0 = await count();
await key('l'); await click([300, 50]); await click([400, 50]);
ok((await count()) === n0 + 1 && (await lastShape()).strokes.length === 1, 'line: click, click'); n0++;
await key('c'); await drag([450, 100], [480, 100]);
{ const b = bounds(await lastShape()); ok(near(b.maxX - b.minX, 60, 0.3) && (await count()) === n0 + 1, 'circle: drag centre to radius'); n0++; }
await key('e'); await drag([100, 300], [180, 340]);
{ const b = bounds(await lastShape()); ok(near(b.maxX - b.minX, 80, 0.3) && near(b.maxY - b.minY, 40, 0.3), 'ellipse: drag the bounding box'); n0++; }
await key('g'); await page.evaluate(() => { window.camApp.editor.ctx.options.sides = 5; }); await drag([300, 300], [330, 300]);
{ const s = await lastShape(); ok(s.rings[0].length === 5, 'polygon with 5 sides'); n0++; }
await key('p'); for (const p of [[400, 250], [450, 250], [450, 300]]) await click(p); await click([450, 300], { count: 2 });
{ const s = await lastShape(); ok((await count()) === n0 + 1 && s.strokes && s.strokes[0].length === 3, 'polyline: clicks then double-click finishes (open path)'); n0++; }
await key('p'); for (const p of [[500, 100], [560, 100], [560, 160]]) await click(p); await click([500, 100]);
{ const s = await lastShape(); ok((await count()) === n0 + 1 && s.rings.length === 1, 'polyline: clicking the first point closes it'); n0++; }
await key('u'); await drag([100, 200], [130, 230]); await click([200, 200]); await key('Enter');
{ const s = await lastShape(); ok((await count()) === n0 + 1 && s.subpaths[0].nodes[0].b && !s.subpaths[0].closed, 'bezier: click-drag pulls a handle, Enter finishes'); n0++; }
await key('a'); await click([300, 150]); await click([330, 180]); await click([360, 150]);
{ const s = await lastShape(); ok((await count()) === n0 + 1 && s.subpaths[0].nodes.length >= 3, 'arc: three clicks'); n0++; }
await key('b'); await drag([20, 20], [60, 60], { mods: ['Alt'] });
await key('Escape'); ok((await tool()) === 'select', 'Esc goes back to the Select tool');

// ---------- 5. Node editing
await key('v'); await click([480, 100]); // the circle
await key('n');
{
  const id = (await sel())[0];
  const get = async () => (await S()).shapes.find((s) => s.id === id);
  let c = await get(); const nodes0 = c.subpaths[0].nodes.length;
  const top = c.subpaths[0].nodes.reduce((a, b) => (b.y > a.y ? b : a));
  await drag([top.x, top.y], [top.x, top.y + 20]);
  c = await get(); ok(Math.max(...c.subpaths[0].nodes.map((n) => n.y)) > top.y + 15, 'node tool: dragging a node moves it');
  await click([c.subpaths[0].nodes[0].x + 20, c.subpaths[0].nodes[0].y - 20], {}); // click elsewhere
  await key('n');
}
await page.keyboard.press('Control+z');
await key('Escape'); await key('Escape');

// ---------- 6. Panels: group, align, distribute, arrays, numeric transform
await key('v'); await page.keyboard.press('Control+a');
ok((await sel()).length === (await count()), 'Ctrl+A selects everything');
await key('Escape'); await key('Escape');
await page.evaluate(() => { const s = window.camApp.store.getState().shapes; window.camApp.setSelection([s[0].id, s[1].id]); });
await page.click('[data-act=group]');
ok((await S()).shapes.filter((s) => s.group).length === 2, 'Group button groups the selected shapes');
await page.evaluate(() => { const s = window.camApp.store.getState().shapes; window.camApp.setSelection([s[0].id]); });
await page.click('[data-act=ungroup]');
ok((await S()).shapes.filter((s) => s.group).length === 0, 'Ungroup button');
// numeric transform
await key('b'); await drag([300, 330], [340, 360]);
{
  const id = (await sel())[0];
  await page.fill('[data-field=sel-x]', '400'); await page.press('[data-field=sel-x]', 'Tab');
  let s = bounds(await lastShape()); ok(near(s.minX, 400, 1e-6), 'numeric X field moves the selection');
  await page.fill('[data-field=sel-w]', '60'); await page.press('[data-field=sel-w]', 'Tab');
  s = bounds(await lastShape()); ok(near(s.maxX - s.minX, 60, 1e-6) && near(s.maxY - s.minY, 45, 1e-6), 'numeric width keeps proportions when locked');
  await page.fill('[data-field=sel-w]', 'abc'); await page.press('[data-field=sel-w]', 'Tab');
  ok(/enter a number/.test(await page.locator('#status').innerText()), 'a non-numeric size is rejected with a message');
  const stBefore = await depth();
  await page.fill('[data-field=sel-w]', '-5'); await page.press('[data-field=sel-w]', 'Tab');
  ok((await depth()) === stBefore, 'invalid size refused without an undo step');
  await page.fill('[data-field=rot-angle]', '90'); await page.click('[data-act=rotate-by]');
  s = bounds(await lastShape()); ok(near(s.maxX - s.minX, 45, 0.01), 'Rotate by 90° swaps width and height');
  { const before = bounds(await lastShape()); const dd = await depth(); await page.click('[data-act=flip-h]'); const after = bounds(await lastShape());
    ok((await depth()) === dd + 1 && near(after.minX, before.minX, 1e-6) && near(after.maxX, before.maxX, 1e-6), 'Flip H mirrors in place (one undo step, same bounds)'); }
  void id;
}
// arrays
{
  const n = await count();
  await page.selectOption('select[aria-label="Array type"]', 'grid');
  await page.fill('[data-field=arr-cols]', '3'); await page.fill('[data-field=arr-rows]', '2');
  await page.fill('[data-field=arr-dx]', '80'); await page.fill('[data-field=arr-dy]', '-60');
  await page.click('[data-act=array-apply]');
  ok((await count()) === n + 5, 'grid array 3 x 2 adds 5 copies in one step'); const d = await depth();
  await page.keyboard.press('Control+z'); ok((await count()) === n && (await depth()) === d - 1, 'array undone in one step');
  await selectLast();
  await page.selectOption('select[aria-label="Array type"]', 'circular');
  await page.fill('[data-field=arr-count]', '6'); await page.fill('[data-field=arr-cx]', '300'); await page.fill('[data-field=arr-cy]', '200'); await page.fill('[data-field=arr-angle]', '360');
  await page.click('[data-act=array-apply]');
  ok((await count()) === n + 5, 'circular array of 6 adds 5 copies');
  await page.keyboard.press('Control+z'); await selectLast();
  await page.fill('[data-field=arr-count]', '1'); const d2 = await depth(); await page.click('[data-act=array-apply]');
  ok((await depth()) === d2, 'an invalid array (count 1) is refused with no change');
}
// align
{
  await key('v'); await page.keyboard.press('Control+a');
  const d = await depth();
  await page.click('[data-act=align-left]');
  const lefts = (await S()).shapes.map((s) => bounds(s).minX);
  ok(lefts.every((x) => near(x, lefts[0], 1e-6)) && (await depth()) === d + 1, 'Align left puts every object on one edge in one undo step');
  await page.keyboard.press('Control+z');
}

// ---------- 7. Text
await key('t'); await click([40, 340]);
ok(await page.locator('[aria-label=Text] textarea').isVisible(), 'text tool: clicking opens the text panel');
await page.fill('#text-content', 'Hi CAM');
await page.fill('[data-field=text-size]', '30');
await page.waitForTimeout(250);
await page.click('[data-act=text-place]');
{
  const s = await lastShape();
  ok(s.kind === 'text' && s.text.content === 'Hi CAM' && s.rings.length >= 5, `text placed as outlines (${s.rings.length} rings)`);
  const b = bounds(s); ok(b.minX >= 40 - 1 && b.maxY - b.minY > 15 && b.maxY - b.minY < 35, `text height ${(b.maxY - b.minY).toFixed(1)} for size 30`);
  const id = s.id;
  await key('v'); await click([b.minX + 2, (b.minY + b.maxY) / 2], { count: 2 });
  await page.waitForTimeout(200);
  ok(await page.locator('#text-content').inputValue() === 'Hi CAM', 'double-click on text reopens it for editing');
  await page.fill('#text-content', 'Hi'); await page.waitForTimeout(250); await page.click('[data-act=text-place]');
  const s2 = (await S()).shapes.find((x) => x.id === id);
  ok(s2.text.content === 'Hi' && bounds(s2).maxX < b.maxX && near(bounds(s2).minX, b.minX, 0.01), 'editing keeps the position and regenerates the outline');
  await page.keyboard.press('Control+z');
  ok((await S()).shapes.find((x) => x.id === id).text.content === 'Hi CAM', 'text edit undone');
}

// ---------- 8. Shortcuts and help
await page.keyboard.press('?');
ok(await page.locator('dialog.help').evaluate((d) => d.open), '? opens the shortcut help');
const helpKeys = await page.locator('dialog.help dt').allInnerTexts();
ok(helpKeys.length > 25 && helpKeys.includes('V') && helpKeys.includes('Ctrl+Z / Ctrl+Y'), `help lists ${helpKeys.length} shortcuts`);
await page.keyboard.press('Escape');
ok(!(await page.locator('dialog.help').evaluate((d) => d.open)), 'Esc closes the help');
let hotkeyMisses = 0;
for (const [k, id] of [['v', 'select'], ['m', 'move'], ['r', 'rotate'], ['s', 'scale'], ['i', 'mirror'], ['n', 'node'], ['l', 'line'], ['p', 'polyline'], ['b', 'rect'], ['c', 'circle'], ['e', 'ellipse'], ['a', 'arc'], ['u', 'bezier'], ['g', 'polygon'], ['t', 'text'], ['h', 'hand']]) {
  await key(k); if ((await tool()) !== id) { hotkeyMisses++; console.log(`  key ${k} did not select ${id}`); }
}
ok(hotkeyMisses === 0, 'all 16 tool hotkeys select their tool'); await key('v');
await page.keyboard.press('q'); ok((await page.evaluate(() => window.camApp.editor.settings.snapGrid)) === false, 'Q toggles grid snap'); await page.keyboard.press('q');

// ---------- 9. Theme
{
  const bg = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--canvas-bg').trim());
  const light = await bg();
  await page.click('#theme'); // auto -> light
  await page.click('#theme'); // -> dark
  const dark = await bg();
  ok((await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark' && dark !== light, `dark theme switches the palette (${light} -> ${dark})`);
  await page.waitForTimeout(100);
  const px = await page.evaluate(() => { const c = document.getElementById('canvas'); const d = c.getContext('2d').getImageData(4, 4, 1, 1).data; return [d[0], d[1], d[2]]; });
  ok(px[0] < 60 && px[1] < 60, `canvas repaints in dark colours (${px})`);
  await page.reload(); await page.waitForFunction(() => window.camApp && window.camApp.editor);
  ok((await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark', 'theme choice persists across reloads');
  await page.click('#theme'); // dark -> auto
  ok((await page.evaluate(() => document.documentElement.dataset.theme)) === undefined, 'third click returns to follow-the-system');
  const ctx2 = await browser.newContext({ colorScheme: 'dark', viewport: { width: 800, height: 600 } });
  const p2 = await ctx2.newPage(); await p2.goto(`${BASE}/index.html`);
  ok((await p2.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--canvas-bg').trim())) === dark, 'auto mode follows the system dark preference');
  await ctx2.close();
}

// ---------- 10. Responsive layout
{
  await page.setViewportSize({ width: 600, height: 800 });
  await page.waitForTimeout(200);
  const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth, aside: getComputedStyle(document.getElementById('sidebar')).display, toggle: getComputedStyle(document.getElementById('panels-toggle')).display, c: document.getElementById('canvas').getBoundingClientRect().toJSON(), tb: document.getElementById('toolbar').getBoundingClientRect().toJSON() }));
  ok(m.sw <= m.iw, `no horizontal page scroll at 600 px (${m.sw} <= ${m.iw})`);
  ok(m.aside === 'none' && m.toggle !== 'none', 'panels collapse behind a toggle on narrow screens');
  ok(m.c.width > 500 && m.c.height > 250, `canvas keeps a usable size (${Math.round(m.c.width)}x${Math.round(m.c.height)})`);
  await page.click('#panels-toggle');
  ok((await page.evaluate(() => getComputedStyle(document.getElementById('sidebar')).display)) !== 'none', 'toggle opens the panels');
  await page.click('#panels-toggle');
  // drawing still works at this size
  await page.click('[data-tool=rect]');
  const n = await count(); await drag([200, 200], [260, 240]);
  ok((await count()) === n + 1, 'tools work in the narrow layout');
  await page.setViewportSize({ width: 1400, height: 900 }); await page.waitForTimeout(200);
}

// ---------- 11. Project round trip keeps the design
{
  const before = await S();
  const text = await page.evaluate(() => { const s = window.camApp.store.getState(); return JSON.stringify(s); });
  await page.reload(); await page.waitForFunction(() => window.camApp && window.camApp.editor);
  const after = await S();
  ok(after.shapes.length === before.shapes.length && JSON.stringify(after.shapes.map((s) => [s.id, s.kind, s.group])) === JSON.stringify(before.shapes.map((s) => [s.id, s.kind, s.group])), `autosave restores ${after.shapes.length} shapes including text and paths after a reload`);
  void text;
}

// ---------- 12. Listener cleanup
{
  const a = await page.evaluate(() => window.__listeners());
  await page.evaluate(() => window.camApp.destroy());
  const b = await page.evaluate(() => window.__listeners());
  ok(a.live.length >= 8 && a.observers >= 1, `before destroy: ${a.live.length} window/document/media listeners and ${a.observers} ResizeObserver target(s) are live`);
  ok(b.live.length === 0 && b.observers === 0, `after destroy(): ${b.live.length} listeners and ${b.observers} observers left`, JSON.stringify(b.live));
  const dead = await page.evaluate(async () => { const c = document.getElementById('canvas'); const before = window.camApp.store.getState(); c.dispatchEvent(new PointerEvent('pointerdown', { clientX: 100, clientY: 100, button: 0, bubbles: true })); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'b' })); return window.camApp.store.getState() === before && window.camApp.editor.toolId; });
  ok(dead !== false, 'a destroyed editor ignores input');
}

ok(problems.length === 0, 'no page errors, console errors or failed requests', problems.slice(0, 4).join(' | '));
await browser.close();
console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
