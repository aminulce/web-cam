/**
 * End-to-end browser check (Playwright + Chrome). Not part of `npm test` because it needs a browser.
 *
 *   python3 -m http.server 8765 --directory .      # in another terminal
 *   node tests/e2e.mjs                              # env: BASE_URL, CHROME_PATH, PLAYWRIGHT_MODULE
 *
 * 1. runs the whole unit-test page (tests/index.html) inside the browser;
 * 2. drives the real UI: tools, operations, validation messages, preview drawing, undo/redo,
 *    unit switch, cascades, autosave restore, save and open of a project file.
 */
import fs from 'node:fs';

const BASE = process.env.BASE_URL || 'http://localhost:8765';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default.chromium;

let failures = 0;
let checks = 0;
const ok = (cond, label, extra = '') => {
  checks++;
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${!cond && extra ? `  -> ${extra}` : ''}`);
};

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, colorScheme: 'light', acceptDownloads: true });
const page = await context.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') problems.push(`console.error: ${m.text()}`); });
page.on('requestfailed', (r) => problems.push(`request failed: ${r.url()}`));
page.on('response', (r) => { if (r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url()}`); });
page.on('dialog', (d) => d.accept());

// ---------- 1. unit tests in the browser
{
  const t = await context.newPage();
  t.on('pageerror', (e) => problems.push(`tests pageerror: ${e.message}`));
  await t.goto(`${BASE}/tests/index.html`);
  await t.waitForFunction(() => window.__TEST_RESULTS__, null, { timeout: 180000 });
  const r = await t.evaluate(() => window.__TEST_RESULTS__);
  ok(r.failed === 0 && r.total > 250, `unit tests in Chrome: ${r.passed}/${r.total} passed`, JSON.stringify(r.failures.slice(0, 3)));
  await t.close();
}

// ---------- 2. UI flow
await page.goto(`${BASE}/index.html`);
await page.evaluate(() => localStorage.clear());
await page.reload();
const S = () => page.evaluate(() => JSON.parse(JSON.stringify(window.camApp.store.getState())));
const commit = async (selector, value) => { await page.fill(selector, value); await page.press(selector, 'Tab'); };
const settled = () => page.waitForFunction(() => { const e = document.querySelector('[data-role=op-stats]'); return e && !/Calculating/.test(e.textContent); });
/** Pixels in the canvas close to a CSS colour (the toolpath colours come from the stylesheet). */
const countColour = (varName) => page.evaluate((v) => {
  window.camApp.editor.canvas.drawNow(); // canvas repaints on requestAnimationFrame; force a paint before reading pixels
  const c = document.getElementById('canvas');
  const col = getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const probe = document.createElement('canvas').getContext('2d');
  probe.fillStyle = col; probe.fillRect(0, 0, 1, 1);
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - r) < 40 && Math.abs(d[i + 1] - g) < 40 && Math.abs(d[i + 2] - b) < 40 && d[i + 3] > 200) n++;
  return n;
}, varName);

ok((await S()).schemaVersion === 4 && (await S()).tools.length === 0, 'fresh project is schema 4 with no tools');

// shape
await page.click('button:has-text("Rectangle")');
ok((await S()).shapes.length === 1, 'rectangle added');

// operation without a tool is refused with a hint
await page.click('[data-action=add-profile]');
ok((await page.textContent('[data-role=ops-message]')).includes('Add a tool first'), 'profile without a tool explains what is missing');

// tool library
await page.click('[data-action=add-tool]');
let st = await S();
ok(st.tools.length === 1 && st.tools[0].id === 't2', 'tool added with generated id', JSON.stringify(st.tools));
await commit('[data-field=tool-diameter]', '3');
ok((await S()).tools[0].diameter === 3, 'tool diameter edited to 3');
await commit('[data-field=tool-diameter]', 'abc');
ok((await page.textContent('#tools-panel .field-error:not(:empty)')).length > 0 && (await S()).tools[0].diameter === 3, 'non-numeric diameter shows an error and changes nothing');
await commit('[data-field=tool-diameter]', '-2');
ok((await S()).tools[0].diameter === 3, 'negative diameter rejected');
await commit('[data-field=tool-diameter]', '0');
ok((await S()).tools[0].diameter === 3, 'zero diameter rejected');
await commit('[data-field=tool-stepover]', '150');
ok((await S()).tools[0].stepover === 0.4, 'stepover above 100 % rejected');
await commit('[data-field=tool-stepover]', '45');
ok((await S()).tools[0].stepover === 0.45, 'stepover typed as percent is stored as a fraction');
await commit('[data-field=tool-name]', 'Detail 3 mm');
ok((await S()).tools[0].name === 'Detail 3 mm', 'tool renamed');

// profile
await page.click('.shape-list li button');
await page.click('[data-action=add-profile]');
st = await S();
ok(st.operations.length === 1 && st.operations[0].type === 'profile' && st.operations[0].shapeIds[0] === 's1', 'profile operation created from the selected shape', JSON.stringify(st.operations));
await settled();
const statsText = await page.textContent('[data-role=op-stats]');
ok(/depth pass/.test(statsText) && /est\./.test(statsText), 'statistics shown', statsText);
await page.waitForTimeout(100);
const cutPixels = await countColour('--tp-cut-active');
ok(cutPixels > 150, `toolpath is drawn in the preview (${cutPixels} px)`);

// validation of operation fields
await commit('[data-field=op-depth]', '25');
ok((await S()).operations[0].params.depth === 19, 'depth beyond material + overcut refused', String((await S()).operations[0].params.depth));
ok((await page.textContent('#ops-panel .field-error:not(:empty)')).includes('depth'), 'refusal message mentions depth');
await commit('[data-field=op-depth]', '-1');
ok((await S()).operations[0].params.depth === 19, 'negative depth refused');
await commit('[data-field=op-depth]', '6');
ok((await S()).operations[0].params.depth === 6, 'depth edited to 6');
await commit('[data-field=op-stepdown]', '2');
await settled();
const t6 = await page.textContent('[data-role=op-stats]');
ok(/3 depth passes/.test(t6), 'stepdown 2 over depth 6 gives 3 passes', t6);
await page.selectOption('[data-field=op-side]', 'inside');
ok((await S()).operations[0].params.side === 'inside', 'cut side changed to inside');
await page.selectOption('[data-field=op-side]', 'outside');

// warning: a 3 mm tool cannot cut inside a 2 mm square
await page.evaluate(() => {
  const { store, setSelection } = window.camApp;
  store.dispatch({ type: 'shapes/add', shape: { name: 'Tiny', rings: [[{ x: 10, y: 10 }, { x: 12, y: 10 }, { x: 12, y: 12 }, { x: 10, y: 12 }]] } });
  setSelection([store.getState().shapes.at(-1).id]);
});
await page.click('[data-action=use-selected-shapes]');
await page.selectOption('[data-field=op-side]', 'inside');
await settled();
const warn = await page.textContent('[data-role=op-warnings]');
ok(/too large/.test(warn), 'warning shown when the tool is too large', warn);
await page.selectOption('[data-field=op-side]', 'outside');
await page.evaluate(() => window.camApp.setSelection(['s1']));
await page.click('[data-action=use-selected-shapes]');
ok(JSON.stringify((await S()).operations[0].shapeIds) === '["s1"]', 'operation pointed back at the rectangle');
await page.evaluate(() => window.camApp.store.dispatch({ type: 'shapes/remove', ids: [window.camApp.store.getState().shapes.at(-1).id] }));

// pocket
await page.click('[data-action=add-pocket]');
st = await S();
ok(st.operations.length === 2 && st.operations[1].type === 'pocket' && st.operations[1].name === 'Pocket 1', 'pocket operation created');
ok(await page.isVisible('[data-field=op-stepover]') && !(await page.isVisible('[data-field=op-side]')), 'pocket editor shows pocket-only fields');
await page.waitForTimeout(100);
ok((await countColour('--tp-cut')) > 100, 'inactive operation drawn in the normal colour');

// visibility toggle hides the toolpath
const before = await countColour('--tp-cut-active') + await countColour('--tp-cut');
for (const cb of await page.locator('[data-role=op-visible]').all()) await cb.uncheck();
await page.waitForTimeout(100);
const after = await countColour('--tp-cut-active') + await countColour('--tp-cut');
ok(before > 300 && after < before * 0.01, `hiding toolpaths clears the preview (${before} -> ${after})`);
for (const cb of await page.locator('[data-role=op-visible]').all()) await cb.check();

// tool in use cannot be deleted
await page.click('#tools-panel .item-list li button');
await page.click('[data-action=delete-tool]');
ok((await page.textContent('[data-role=tools-message]')).includes('used by operation') && (await S()).tools.length === 1, 'deleting a tool in use is refused');

// undo / redo of an operation edit
await page.click('#ops-panel .item-list li:first-child button');
await commit('[data-field=op-depth]', '4');
ok((await S()).operations[0].params.depth === 4, 'edited depth to 4');
await page.click('#undo');
ok((await S()).operations[0].params.depth === 6, 'undo restores depth 6');
await page.click('#redo');
ok((await S()).operations[0].params.depth === 4, 'redo re-applies depth 4');

// units
await page.selectOption('#job-units', 'in');
st = await S();
ok(st.job.units === 'in' && Math.abs(st.tools[0].diameter - 3 / 25.4) < 1e-6 && Math.abs(st.operations[0].params.depth - 4 / 25.4) < 1e-6, 'switching to inches converts tools and operations', JSON.stringify(st.tools[0]));
ok((await page.textContent('[data-role=op-stats]')).length > 0 && !(await page.textContent('[data-role=op-stats]')).includes('NaN'), 'toolpath still computed in inches');
await page.selectOption('#job-units', 'mm');
ok(Math.abs((await S()).operations[0].params.depth - 4) < 1e-4, 'and back to mm');

// job edit that would break an operation is refused, with a message
await page.fill('#job-material-thickness', '3');
await page.waitForSelector('.job-form .field-error:not(:empty)');
ok((await page.textContent('.job-form .field-error:not(:empty)')).length > 0, 'the job form explains why a thickness below the operation depth is refused');
await page.press('#job-material-thickness', 'Tab');
ok((await S()).job.material.thickness === 19, 'and the thickness stays 19');

// save to file
const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
const file = await download.path();
const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
ok(saved.schemaVersion === 4 && saved.state.operations.length === 2 && saved.state.tools.length === 1, 'saved file has schema 4, tools and operations');

// autosave survives reload
await page.evaluate(() => window.camApp.autosave.flush());
await page.reload();
st = await S();
ok(st.operations.length === 2 && st.tools.length === 1 && st.shapes.length === 1, 'autosave restores shapes, tools and operations after reload');
await page.waitForTimeout(200);
ok((await countColour('--tp-cut')) + (await countColour('--tp-cut-active')) > 200, 'restored operations are drawn');

// open the saved file into a new project
await page.click('#new');
ok((await S()).operations.length === 0, 'new project is empty');
const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#open')]);
await chooser.setFiles(file);
await page.waitForFunction(() => window.camApp.store.getState().operations.length === 2);
ok((await S()).operations[1].type === 'pocket', 'opening the saved file restores operations');

// opening a v1 file migrates it
const v1 = { format: 'web-cam-project', schemaVersion: 1, state: { schemaVersion: 1, projectName: 'Old', job: saved.state.job, shapes: saved.state.shapes, nextId: 2 } };
fs.writeFileSync('/tmp/v1.camproj.json', JSON.stringify(v1));
const [chooser2] = await Promise.all([page.waitForEvent('filechooser'), page.click('#open')]);
await chooser2.setFiles('/tmp/v1.camproj.json');
await page.waitForFunction(() => window.camApp.store.getState().projectName === 'Old');
st = await S();
ok(st.schemaVersion === 4 && st.tools.length === 0 && st.operations.length === 0 && st.shapes.length === 1, 'a version-1 file opens and is upgraded');

// a broken file is rejected with a message and leaves the project alone
fs.writeFileSync('/tmp/bad.camproj.json', JSON.stringify({ ...saved, state: { ...saved.state, operations: [{ ...saved.state.operations[0], params: { ...saved.state.operations[0].params, depth: -4 } }] } }));
const [chooser3] = await Promise.all([page.waitForEvent('filechooser'), page.click('#open')]);
await chooser3.setFiles('/tmp/bad.camproj.json');
await page.waitForTimeout(300);
ok((await page.textContent('#status')).includes('Could not open') && (await S()).projectName === 'Old', 'an invalid operation in a file is rejected with a message');

// cascade: shapes removed -> operations pruned (reopen the good file first)
const [chooser5] = await Promise.all([page.waitForEvent('filechooser'), page.click('#open')]);
await chooser5.setFiles(file);
await page.waitForFunction(() => window.camApp.store.getState().operations.length === 2);
await page.click('.shape-list li button');
await page.keyboard.press('Delete');
st = await S();
ok(st.shapes.length === 0 && st.operations.length === 0 && st.tools.length === 1, 'deleting the shape removes its operations but keeps the tool');
await page.click('#undo');
ok((await S()).operations.length === 2, 'undo brings shape and operations back together');

await page.screenshot({ path: '/tmp/stage2-final.png' });

// keep the page free of runtime problems
ok(problems.length === 0, 'no console errors, page errors, failed or 4xx requests', problems.join(' | '));

await browser.close();
console.log(`\n${checks - failures}/${checks} checks passed${failures ? `, ${failures} FAILED` : ''}`);
process.exit(failures ? 1 : 0);
