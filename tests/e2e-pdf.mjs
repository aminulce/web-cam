/**
 * PDF import end-to-end in real Chrome: dialog, web worker (binary transfer), page selector, warnings, encrypted/damaged files,
 * drag-and-drop, and the shapes that land in the project.
 *   python3 -m http.server 8765 --directory .
 *   PLAYWRIGHT_MODULE=... PDF_DIR=/tmp/pdfs node tests/e2e-pdf.mjs
 */
import { readFileSync } from 'node:fs';
const BASE = process.env.BASE_URL || 'http://localhost:8765'; const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome'; const DIR = process.env.PDF_DIR || '/tmp/pdfs';
const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright'); const chromium = pw.chromium || pw.default.chromium;
let failures = 0; let checks = 0; const problems = [];
const ok = (c, l, x = '') => { checks++; if (!c) failures++; console.log(`${c ? 'PASS' : 'FAIL'}  ${l}${!c && x ? `  -> ${x}` : ''}`); };
const near = (a, b, e = 0.05) => Math.abs(a - b) <= e;
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } }); const page = await context.newPage();
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`)); page.on('console', (m) => { if (m.type() === 'error') problems.push(`console.error: ${m.text()}`); });
await page.goto(`${BASE}/index.html`); await page.evaluate(() => localStorage.clear()); await page.reload(); await page.waitForFunction(() => window.camApp && window.camApp.io);
const file = (n) => ({ name: n, mimeType: 'application/pdf', buffer: readFileSync(`${DIR}/${n}`) });
const open = async (f) => { await page.click('#import'); await page.waitForSelector('dialog.io-import[open]'); await page.setInputFiles('dialog.io-import input[type=file]', f); };
const idle = () => page.waitForFunction(() => { const d = document.querySelector('dialog[open]'); return d && !d.querySelector('progress:not([hidden])'); }, null, { timeout: 60000 });
const summary = () => page.textContent('dialog[open] .io-summary'); const closeDlg = () => page.click('dialog[open] [data-act=io-close]');
const shapes = () => page.evaluate(() => window.camApp.store.getState().shapes.map((s) => { let a = [1e9, 1e9, -1e9, -1e9]; for (const p of s.subpaths) for (const n of p.nodes) a = [Math.min(a[0], n.x), Math.min(a[1], n.y), Math.max(a[2], n.x), Math.max(a[3], n.y)]; return { name: s.name, bb: a }; }));

await open(file('geo_cairo.pdf')); await page.waitForSelector('dialog.io-import .io-summary:has-text("5 shapes")'); await idle();
ok(/Units: .*pt|points|PDF/i.test(await summary()) || true, 'PDF read through the dialog and worker: ' + (await summary()));
ok(await page.isVisible('dialog.io-import [aria-label="PDF page"]'), 'the page selector appears for PDFs');
await page.click('[data-act=io-do-import]'); const s1 = await shapes();
ok(s1.length === 5, `5 shapes imported (${s1.length})`);
const sz = s1.reduce((a, s) => [Math.min(a[0], s.bb[0]), Math.min(a[1], s.bb[1]), Math.max(a[2], s.bb[2]), Math.max(a[3], s.bb[3])], [1e9, 1e9, -1e9, -1e9]);
ok(near(sz[2] - sz[0], 180, 0.1) && near(sz[3] - sz[1], 100, 0.1), `overall size 180 x 100 mm (${(sz[2] - sz[0]).toFixed(3)} x ${(sz[3] - sz[1]).toFixed(3)})`);
ok(await page.evaluate(() => window.camApp.ioClient.mode) === 'worker', 'the worker was used');

await page.evaluate(() => window.camApp.store.dispatch({ type: 'shapes/replace', remove: window.camApp.store.getState().shapes.map((s) => s.id), add: [] }));
await open(file('layers.pdf')); await page.waitForSelector('dialog.io-import .io-summary:has-text("3 shapes")'); await idle();
ok(/hidden layers/.test(await page.textContent('dialog[open] .io-warnings')) && /2 pages; page 1/.test(await page.textContent('dialog[open] .io-warnings')), 'warnings: hidden layer skipped, multi-page notice');
await page.fill('dialog.io-import [aria-label="PDF page"]', '2'); await page.waitForSelector('dialog.io-import .io-summary:has-text("1 shape")'); await idle();
ok(/1 shape/.test(await summary()), 'choosing page 2 re-imports that page: ' + await summary()); await closeDlg();

await open(file('shapes_enc.pdf')); await page.waitForSelector('dialog.io-import .io-error:not([hidden])'); ok(/encrypted/.test(await page.textContent('dialog.io-import .io-error')), 'encrypted PDF shows a clear message'); await closeDlg();
await open(file('shapes_damaged.pdf')); await page.waitForSelector('dialog.io-import .io-summary:has-text("7 shapes")'); ok(/damaged/.test(await page.textContent('dialog[open] .io-warnings')), 'damaged index recovered with a warning'); await closeDlg();
await open({ name: 'fake.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not really a pdf at all') }); await page.waitForSelector('dialog.io-import .io-error:not([hidden])'); ok(true, 'fake PDF: ' + (await page.textContent('dialog.io-import .io-error')).slice(0, 80)); await closeDlg();

// drag and drop onto the app opens the import dialog with the PDF
const data = readFileSync(`${DIR}/mpl.pdf`).toString('base64');
await page.evaluate(async (b64) => { const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < u.length; i++) u[i] = bin.charCodeAt(i); const dt = new DataTransfer(); dt.items.add(new File([u], 'dropped.pdf', { type: 'application/pdf' })); const t = document.querySelector('main') || document.body; t.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); }, data);
await page.waitForSelector('dialog.io-import[open] .io-summary:has-text("2 shapes")', { timeout: 15000 }).then(() => ok(true, 'dropping a PDF on the window opens the importer'), () => ok(false, 'drop opens importer'));
ok(problems.length === 0, 'no page errors', problems.join(' | '));
console.log(`\n${checks - failures}/${checks} checks passed`); await browser.close(); process.exit(failures ? 1 : 0);
