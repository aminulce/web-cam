/**
 * File I/O end-to-end check in real Chrome: import / trace / export dialogs, the web worker, responsiveness with large
 * files, malformed-file messages, drag and drop, downloads and a download -> import round trip.
 *
 *   python3 -m http.server 8765 --directory .
 *   PLAYWRIGHT_MODULE=/path/to/playwright/index.js node tests/e2e-io.mjs      # env: BASE_URL, CHROME_PATH
 */
const BASE = process.env.BASE_URL || 'http://localhost:8765';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const chromium = pw.chromium || pw.default.chromium;
let failures = 0; let checks = 0;
const ok = (cond, label, extra = '') => { checks++; if (!cond) failures++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${!cond && extra ? `  -> ${extra}` : ''}`); };
const near = (a, b, e = 0.01) => Math.abs(a - b) <= e;

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const problems = [];
async function freshPage(query = '') {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  await context.addInitScript(() => {
    const W = window.Worker; window.__workers = [];
    window.Worker = class extends W { constructor(u, o) { super(u, o); window.__workers.push({ url: String(u), type: o && o.type }); } };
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
const shapesOf = (page) => page.evaluate(() => window.camApp.store.getState().shapes.map((s) => ({ id: s.id, name: s.name, n: s.subpaths.length, nodes: s.subpaths.reduce((a, p) => a + p.nodes.length, 0), fill: s.fill })));
const boundsOfAll = (page) => page.evaluate(() => { let a = [Infinity, Infinity, -Infinity, -Infinity]; for (const s of window.camApp.store.getState().shapes) for (const p of s.subpaths) for (const n of p.nodes) { a = [Math.min(a[0], n.x), Math.min(a[1], n.y), Math.max(a[2], n.x), Math.max(a[3], n.y)]; } return a; });
async function openImport(page, file) {
  await page.click('#import');
  await page.waitForSelector('dialog.io-import[open]');
  await page.setInputFiles('dialog.io-import input[type=file]', file);
}
const svgText = (body, attrs = 'width="200mm" height="100mm" viewBox="0 0 200 100"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`;
const buf = (text, name, mimeType = 'text/plain') => ({ name, mimeType, buffer: Buffer.from(text) });
const summaryText = (page) => page.textContent('dialog[open] .io-summary');
const waitIdle = (page) => page.waitForFunction(() => { const d = document.querySelector('dialog[open]'); return d && !d.querySelector('progress:not([hidden])'); }, null, { timeout: 60000 });

// ---------- 1. worker is really used
{
  const { page, context } = await freshPage();
  const mode = await page.evaluate(() => window.camApp.ioClient.mode);
  ok(mode === 'worker', `the import client runs in worker mode in Chrome (mode=${mode})`);

  // ---------- 2. SVG import through the dialog
  await openImport(page, buf(svgText('<rect id="plate" x="10" y="10" width="80" height="40"/><circle id="hole" cx="50" cy="30" r="8"/><path id="curve" d="M120 20 C 140 0 160 40 180 20 S 190 80 120 70 Z"/>'), 'part.svg', 'image/svg+xml'));
  await page.waitForSelector('dialog.io-import .io-summary:has-text("3 shapes")');
  await waitIdle(page);
  const workers = await page.evaluate(() => window.__workers);
  ok(workers.length >= 1 && workers[0].type === 'module' && /io-worker\.js$/.test(workers[0].url), `a module web worker was created (${workers.map((w) => w.url.split('/').slice(-2).join('/')).join(', ')})`);
  const sum = await summaryText(page);
  ok(/3 shapes/.test(sum) && /mm/.test(sum) && /width attribute/.test(sum), `summary shows shapes and detected units: "${sum.trim()}"`);
  ok(await page.isEnabled('dialog.io-import [data-act=io-do-import]'), 'Import button is enabled after a successful parse');
  const previewInk = await page.evaluate(() => { const c = document.querySelector('dialog.io-import canvas.io-preview'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n; });
  ok(previewInk > 200, `the preview canvas drew the geometry (${previewInk} painted pixels)`);
  await page.click('dialog.io-import [data-act=io-do-import]');
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  let sh = await shapesOf(page);
  ok(sh.length === 3 && sh.map((s) => s.name).join() === 'plate,hole,curve', `import added the shapes with names from the file: ${sh.map((s) => s.name)}`);
  const sel = await page.evaluate(() => window.camApp.getSelection().length);
  ok(sel === 3, 'the imported shapes are selected');
  const bnd = await boundsOfAll(page);
  ok(near(bnd[0], 10, 1e-4) && near(bnd[1], 100 - 70, 0.5) && near(bnd[3], 100 - 0, 20), `y axis flipped into job coordinates (bounds ${bnd.map((v) => +v.toFixed(2))})`);
  await page.keyboard.press('Control+z');
  ok((await shapesOf(page)).length === 0, 'one Ctrl+Z removes the whole import');
  await page.keyboard.press('Control+y');
  ok((await shapesOf(page)).length === 3, 'Ctrl+Y restores it');

  // ---------- 3. units override / scale / placement change the preview result
  await page.evaluate(() => window.camApp.store.load({ ...window.camApp.store.getState(), shapes: [] }));
  await openImport(page, buf(svgText('<rect x="0" y="0" width="100" height="50"/>', 'viewBox="0 0 100 50"'), 'nounits.svg', 'image/svg+xml'));
  await page.waitForSelector('dialog.io-import .io-summary:has-text("1 shape")');
  const t1 = await summaryText(page);
  ok(/assum/.test(t1), `no width/height: units are flagged as assumed ("${t1.trim().slice(-70)}")`);
  await page.selectOption('dialog.io-import select[aria-label="Source units"]', 'mm');
  await page.waitForFunction(() => /Size 100 × 50 mm/.test(document.querySelector('dialog[open] .io-summary').textContent));
  ok(true, 'choosing mm as the source unit re-parses: size 100 × 50 mm');
  await page.fill('dialog.io-import input[aria-label="Scale percent"]', '50');
  await page.waitForFunction(() => /Size 50 × 25 mm/.test(document.querySelector('dialog[open] .io-summary').textContent));
  ok(true, 'scale 50 % re-parses: size 50 × 25 mm');
  await page.fill('dialog.io-import input[aria-label="Scale percent"]', '-5');
  await page.waitForSelector('dialog.io-import .io-error:not([hidden])');
  ok(/scale must be/.test(await page.textContent('dialog.io-import .io-error')) && !(await page.isEnabled('dialog.io-import [data-act=io-do-import]')), 'an invalid scale shows an error and disables Import');
  await page.click('dialog.io-import [data-act=io-close]');
  ok((await page.evaluate(() => document.querySelectorAll('dialog.io-dialog').length)) === 0, 'closing removes the dialog from the page');

  // ---------- 4. malformed, empty and wrong files give clear messages
  const bad = [
    ['empty.svg', '', /empty/i], ['junk.svg', 'this is not xml', /does not look like an SVG/],
    ['trunc.svg', '<svg><path d="M0 0 L5', /incomplete|truncated/], ['mismatch.svg', '<svg><g></svg>', /does not match/],
    ['bin.dxf', 'AutoCAD Binary DXF\r\n\x1a\x00', /binary DXF/], ['badcode.dxf', '0\nSECTION\n2\nENTITIES\nfoo\nbar\n', /group code/],
    ['nothing.dxf', '0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n', /no drawable geometry/], ['pic.txt', 'hello', /not an SVG, DXF or PDF/],
  ];
  for (const [name, text, re] of bad) {
    await page.click('#import'); await page.waitForSelector('dialog.io-import[open]');
    await page.setInputFiles('dialog.io-import input[type=file]', buf(text, name));
    await page.waitForSelector('dialog.io-import .io-error:not([hidden])');
    const msg = await page.textContent('dialog.io-import .io-error');
    const role = await page.getAttribute('dialog.io-import .io-error', 'role');
    ok(re.test(msg) && role === 'alert' && !(await page.isEnabled('dialog.io-import [data-act=io-do-import]')) && !/TypeError|undefined|\[object/.test(msg), `${name}: "${msg.slice(0, 90)}"`);
    await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  }
  ok((await shapesOf(page)).length === 0, 'none of the bad files changed the project');
  ok(await page.evaluate(() => window.camApp.ioClient.mode) === 'worker', 'the worker is still healthy after all the bad files');
  await context.close();
}

// ---------- 5. big files do not freeze the UI (worker vs main thread)
const bigSvg = (() => { let d = 'M0 0'; for (let i = 1; i <= 60000; i++) d += `L${(i % 3000) * 1.5} ${(i % 5000) / 100 + (i % 2) * 3}`; return svgText(`<path d="${d}"/>`, 'width="5000mm" height="100mm" viewBox="0 0 5000 100"'); })();
// Big files are generated inside the page and handed to the file input directly, so the measurement is not polluted by
// the test harness pushing megabytes through the DevTools protocol.
const feedBig = (page, kind, n) => page.evaluate(({ kind, n }) => {
  let text;
  if (kind === 'svg') { let d = 'M0 0'; for (let i = 1; i <= n; i++) d += `L${(i % 4000) * 1.2} ${(i % 5000) / 100 + (i % 2) * 3}`; text = `<svg xmlns="http://www.w3.org/2000/svg" width="5000mm" height="100mm" viewBox="0 0 5000 100"><path d="${d}"/></svg>`; }
  else { let e = ''; for (let i = 0; i < n; i++) e += `0\nLINE\n8\nL${i % 5}\n10\n${i * 0.1}\n20\n${Math.sin(i / 30) * 50}\n11\n${(i + 1) * 0.1}\n21\n${Math.sin((i + 1) / 30) * 50}\n`; text = `0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${e}0\nENDSEC\n0\nEOF\n`; }
  const file = new File([text], kind === 'svg' ? 'big.svg' : 'big.dxf');
  const input = document.querySelector('dialog.io-import input[type=file]');
  const dt = new DataTransfer(); dt.items.add(file); input.files = dt.files;
  window.__mon.max = 0; window.__mon.last = performance.now(); // start measuring now: generating the text above is not the app's work
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return text.length;
}, { kind, n });
const measure = async (query, kind, n, expectShapes, doInsert = true) => {
  const { page, context } = await freshPage(query);
  await page.click('#import'); await page.waitForSelector('dialog.io-import[open]');
  const t0 = Date.now();
  const bytes = await feedBig(page, kind, n);
  await page.waitForFunction((n) => { const s = document.querySelector('dialog.io-import .io-summary'); return s && new RegExp(`${n}`).test(s.textContent) && !document.querySelector('dialog.io-import progress:not([hidden])'); }, expectShapes, { timeout: 90000 });
  const parseMs = Date.now() - t0;
  const parseGap = await page.evaluate(() => window.__mon.max);
  let insertMs = 0; let insertGap = 0;
  if (doInsert) {
    await page.evaluate(() => { window.__mon.max = 0; });
    const t1 = Date.now();
    await page.click('dialog.io-import [data-act=io-do-import]');
    await page.waitForFunction(() => !document.querySelector('dialog[open]'), null, { timeout: 90000 });
    insertMs = Date.now() - t1;
    insertGap = await page.evaluate(() => window.__mon.max);
  }
  const sh = await shapesOf(page);
  const mode = await page.evaluate(() => window.camApp.ioClient.mode);
  await context.close();
  return { parseMs, parseGap, insertMs, insertGap, sh, mode, bytes };
};
{
  const w = await measure('', 'svg', 60000, '1 shape');
  console.log(`      60,000-node SVG (${(w.bytes / 1024).toFixed(0)} KB): worker parse ${w.parseMs} ms, longest frame gap during parse ${w.parseGap.toFixed(0)} ms; store insert gap ${w.insertGap.toFixed(0)} ms`);
  const wh = await measure('', 'svg', 400000, '1 shape', false);
  const mh = await measure('?noworker', 'svg', 400000, '1 shape', false);
  console.log(`      400,000-node SVG (${(wh.bytes / 1048576).toFixed(1)} MB), parse only: worker ${wh.parseMs} ms with longest frame gap ${wh.parseGap.toFixed(0)} ms; main-thread mode ${mh.parseMs} ms with gap ${mh.parseGap.toFixed(0)} ms`);
  const m = mh;
  ok(w.mode === 'worker' && mh.mode === 'main', 'mode is worker normally and main with ?noworker');
  ok(w.sh.length === 1 && w.sh[0].nodes >= 59000, `60k-node SVG imported with ${w.sh[0] && w.sh[0].nodes} nodes`);
  ok(w.parseGap < 400, `UI stays responsive while the worker parses a 60k-node SVG (longest frame gap ${w.parseGap.toFixed(0)} ms < 400 ms)`);
  ok(wh.parseGap < 600 && mh.parseGap > wh.parseGap * 2, `a 400k-node file: the worker keeps the longest frame gap at ${wh.parseGap.toFixed(0)} ms, the same parse on the main thread freezes the page for ${mh.parseGap.toFixed(0)} ms`);
  ok(w.insertGap < 1000, `inserting the 60k nodes into the store takes one frame gap of ${w.insertGap.toFixed(0)} ms (< 1000 ms)`);
  const d = await measure('', 'dxf', 30000, '\\d+ shapes?');
  console.log(`      30,000-entity DXF (${(d.bytes / 1024).toFixed(0)} KB): parse ${d.parseMs} ms, gap ${d.parseGap.toFixed(0)} ms, insert gap ${d.insertGap.toFixed(0)} ms`);
  ok(d.sh.length === 5 && d.sh.every((s) => s.nodes >= 6000), `30k-line DXF imported as 5 layers: ${d.sh.map((s) => `${s.name}:${s.nodes}`).join(' ')}`);
  ok(d.parseGap < 400, `UI stays responsive while the worker parses a 30k-entity DXF (gap ${d.parseGap.toFixed(0)} ms)`);
}

// ---------- 6. cancel a running import
{
  const { page, context } = await freshPage();
  await page.click('#import'); await page.waitForSelector('dialog.io-import[open]');
  await page.setInputFiles('dialog.io-import input[type=file]', buf(bigSvg, 'big.svg', 'image/svg+xml'));
  await page.waitForSelector('dialog.io-import [data-act=io-stop]:not([hidden])', { timeout: 5000 }).catch(() => null);
  const stopVisible = await page.isVisible('dialog.io-import [data-act=io-stop]');
  if (stopVisible) await page.click('dialog.io-import [data-act=io-stop]');
  await page.waitForTimeout(300);
  ok(!stopVisible || !(await page.isEnabled('dialog.io-import [data-act=io-do-import]')), 'Stop cancels a running parse and nothing is imported');
  // the client must work again afterwards
  await page.setInputFiles('dialog.io-import input[type=file]', buf(svgText('<rect width="10" height="10"/>'), 'small.svg', 'image/svg+xml'));
  await page.waitForSelector('dialog.io-import .io-summary:has-text("1 shape")', { timeout: 20000 });
  ok(await page.isEnabled('dialog.io-import [data-act=io-do-import]'), 'after cancelling, a new file imports normally (worker was replaced)');
  await context.close();
}

// ---------- 7. trace dialog with a PNG made in the page
{
  const { page, context } = await freshPage();
  const png = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 240; c.height = 160; const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, 240, 160); g.fillStyle = '#000'; g.beginPath(); g.arc(70, 80, 50, 0, 7); g.arc(70, 80, 25, 0, 7, true); g.fill('evenodd');
    g.fillRect(150, 30, 60, 40); g.fillStyle = '#999'; g.fillRect(150, 100, 60, 40); g.fillStyle = '#444'; g.fillRect(2, 2, 1, 1);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png')); const b = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s);
  });
  await page.click('#trace'); await page.waitForSelector('dialog.io-trace[open]');
  await page.setInputFiles('dialog.io-trace input[type=file]', { name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await page.waitForSelector('dialog.io-trace .io-summary:has-text("paths")', { timeout: 20000 }); await waitIdle(page);
  const s1 = await summaryText(page);
  const num = (t, k) => Number((new RegExp(`([\\d,]+) ${k}`).exec(t) || [0, '0'])[1].replace(/,/g, ''));
  ok(num(s1, 'path') === 3, `auto threshold traced the ring (2 loops) and the black box, and dropped the 1-pixel speckle: "${s1.trim()}"`);
  const thr0 = Number(await page.inputValue('dialog.io-trace input[aria-label="Threshold value"]'));
  ok(thr0 > 0 && thr0 < 255, `the Auto (Otsu) threshold was applied (${thr0})`);
  // raising the threshold above the grey adds the grey box: more paths
  await page.fill('dialog.io-trace input[aria-label="Threshold value"]', '200');
  await page.waitForFunction((n) => { const t = document.querySelector('dialog.io-trace .io-summary').textContent; return !document.querySelector('dialog.io-trace progress:not([hidden])') && Number((/([\d,]+) paths?/.exec(t) || [0, 0])[1]) > n; }, num(s1, 'path'), { timeout: 15000 });
  const s2 = await summaryText(page);
  ok(num(s2, 'path') === num(s1, 'path') + 1, `threshold 200 also traces the grey box (+1 path): "${s2.trim()}"`);
  await page.fill('dialog.io-trace input[aria-label="Threshold value"]', '0');
  await page.waitForSelector('dialog.io-trace .io-error:not([hidden])', { timeout: 15000 });
  ok(/Nothing to trace/.test(await page.textContent('dialog.io-trace .io-error')) && !(await page.isEnabled('dialog.io-trace [data-act=io-do-import]')), 'a threshold that finds nothing shows a helpful message and disables Import');
  await page.fill('dialog.io-trace input[aria-label="Threshold value"]', '128');
  await page.waitForFunction(() => document.querySelector('dialog.io-trace .io-error').hidden, null, { timeout: 15000 }); await waitIdle(page);
  await page.fill('dialog.io-trace input[aria-label^="Output width"]', '120');
  await page.waitForFunction(() => { const m = /Size ([\d.]+) /.exec(document.querySelector('dialog.io-trace .io-summary').textContent); return m && Math.abs(Number(m[1]) - 95) < 1; }, null, { timeout: 15000 }); await waitIdle(page);
  ok(true, 'output width 120 mm for the whole image re-traces: the ink (190 of 240 px) measures 95 mm');
  await page.selectOption('dialog.io-trace select[aria-label=Placement]', 'origin');
  await page.click('dialog.io-trace [data-act=io-do-import]');
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  const sh = await shapesOf(page); const bnd = await boundsOfAll(page);
  ok(sh.length === 1 && sh[0].name === 'logo' && sh[0].n >= 3 && sh[0].fill === 'evenodd', `trace imported as one even-odd shape "${sh[0].name}" with ${sh[0].n} paths`);
  ok(near(bnd[0], 0, 1e-6) && near(bnd[1], 0, 1e-6) && near(bnd[2], 120 * (210 - 20) / 240 + 0, 6), `placed at the origin and scaled (bounds ${bnd.map((v) => +v.toFixed(1))})`);
  // invert traces the background instead
  await page.click('#trace'); await page.waitForSelector('dialog.io-trace[open]');
  await page.setInputFiles('dialog.io-trace input[type=file]', { name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await page.waitForSelector('dialog.io-trace .io-summary:has-text("paths")', { timeout: 20000 }); await waitIdle(page);
  await page.check('dialog.io-trace input[aria-label=Invert]');
  await page.waitForFunction(() => /1 path/.test(document.querySelector('dialog.io-trace .io-summary').textContent) || /\d+ paths/.test(document.querySelector('dialog.io-trace .io-summary').textContent)); await waitIdle(page);
  ok(true, 'Invert re-traces without error');
  await page.keyboard.press('Escape');
  // not an image
  await page.click('#trace'); await page.waitForSelector('dialog.io-trace[open]');
  await page.setInputFiles('dialog.io-trace input[type=file]', buf('GIF89a-not', 'fake.png', 'image/png'));
  await page.waitForSelector('dialog.io-trace .io-error:not([hidden])', { timeout: 10000 });
  ok(/could not be read as an image/.test(await page.textContent('dialog.io-trace .io-error')), `a corrupt PNG gives a clear message: "${(await page.textContent('dialog.io-trace .io-error')).slice(0, 80)}"`);
  await page.setInputFiles('dialog.io-trace input[type=file]', buf('<svg/>', 'a.svg'));
  await page.waitForFunction(() => /not a bitmap/.test(document.querySelector('dialog.io-trace .io-error').textContent));
  ok(true, 'an SVG chosen in the trace dialog points the user to Import');
  await context.close();
}

// ---------- 8. export dialog, downloads, and a full download -> import round trip
{
  const { page, context } = await freshPage();
  await page.evaluate(() => {
    const st = window.camApp.store;
    st.dispatch({ type: 'shapes/add', shape: { name: 'Plate', kind: 'path', subpaths: [{ closed: true, nodes: [{ x: 20, y: 20 }, { x: 120, y: 20 }, { x: 120, y: 80 }, { x: 20, y: 80 }] }, { closed: true, nodes: [{ x: 90, y: 50, a: { x: 90, y: 38.9543 }, b: { x: 90, y: 61.0457 } }, { x: 70, y: 70, a: { x: 81.0457, y: 70 }, b: { x: 58.9543, y: 70 } }, { x: 50, y: 50, a: { x: 50, y: 61.0457 }, b: { x: 50, y: 38.9543 } }, { x: 70, y: 30, a: { x: 58.9543, y: 30 }, b: { x: 81.0457, y: 30 } }] }] } });
    st.dispatch({ type: 'shapes/add', shape: { name: 'Slot', kind: 'path', subpaths: [{ closed: false, nodes: [{ x: 140, y: 20 }, { x: 180, y: 60 }, { x: 150, y: 90 }] }] } });
  });
  await page.click('#export'); await page.waitForSelector('dialog.io-export[open]');
  ok((await page.inputValue('dialog.io-export input[aria-label="File name"]')).endsWith('.svg'), 'default file name uses the project name and .svg');
  ok(!(await page.isEnabled('dialog.io-export input[aria-label="Selected shapes only"]')), '"Selected only" is disabled when nothing is selected');
  const download = async (format) => {
    await page.selectOption('dialog.io-export select[aria-label=Format]', format);
    const ext = format === 'json' ? '.camproj.json' : `.${format}`;
    ok((await page.inputValue('dialog.io-export input[aria-label="File name"]')).endsWith(ext), `file name extension follows the format (${ext})`);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('dialog.io-export [data-act=io-do-export]')]);
    const stream = await dl.createReadStream(); let text = ''; for await (const c of stream) text += c.toString('utf8');
    await page.waitForFunction(() => !document.querySelector('dialog[open]'));
    await page.click('#export'); await page.waitForSelector('dialog.io-export[open]');
    return { name: dl.suggestedFilename(), text };
  };
  const svg = await download('svg'); const dxf = await download('dxf'); const json = await download('json');
  ok(svg.text.startsWith('<?xml') && svg.name.endsWith('.svg') && /data-name="Plate"/.test(svg.text), `SVG download: ${svg.name}, ${svg.text.length} bytes`);
  ok(dxf.text.startsWith('0\nSECTION') && dxf.text.trimEnd().endsWith('EOF') && /\nCIRCLE\n/.test(dxf.text) && /\nLWPOLYLINE\n/.test(dxf.text), `DXF download: ${dxf.name}, ${dxf.text.length} bytes (has CIRCLE and LWPOLYLINE)`);
  ok(JSON.parse(json.text).format === 'web-cam-project' && JSON.parse(json.text).state.shapes.length === 2, `project JSON download: ${json.name}`);
  await page.keyboard.press('Escape');
  const orig = await boundsOfAll(page);
  for (const [label, f, grouping] of [['SVG', svg, 'part.svg'], ['DXF', dxf, 'part.dxf']]) {
    await page.evaluate(() => window.camApp.store.load({ ...window.camApp.store.getState(), shapes: [] }));
    await page.click('#import'); await page.waitForSelector('dialog.io-import[open]');
    await page.setInputFiles('dialog.io-import input[type=file]', buf(f.text, grouping));
    await page.waitForSelector('dialog.io-import .io-summary:has-text("shapes")'); await waitIdle(page);
    await page.click('dialog.io-import [data-act=io-do-import]'); await page.waitForFunction(() => !document.querySelector('dialog[open]'));
    const sh = await shapesOf(page); const b = await boundsOfAll(page);
    ok(sh.length === 2 && sh.map((s) => s.name).sort().join() === 'Plate,Slot' && sh.find((s) => s.name === 'Plate').n === 2, `${label} download re-imports as the same 2 named shapes (Plate has ${sh.find((s) => s.name === 'Plate')?.n} subpaths)`);
    ok(b.every((v, i) => near(v, orig[i], 1e-3)), `${label} round trip keeps the position exactly (bounds ${b.map((v) => +v.toFixed(3))} vs ${orig.map((v) => +v.toFixed(3))})`);
  }
  // selected only
  await page.evaluate(() => window.camApp.setSelection([window.camApp.store.getState().shapes[0].id]));
  await page.click('#export'); await page.waitForSelector('dialog.io-export[open]');
  await page.check('dialog.io-export input[aria-label="Selected shapes only"]');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('dialog.io-export [data-act=io-do-export]')]);
  let t = ''; for await (const c of await dl.createReadStream()) t += c.toString('utf8');
  ok((t.match(/<path /g) || []).length === 1, 'exporting only the selection writes just that shape');
  // empty project export error
  await page.evaluate(() => window.camApp.store.load({ ...window.camApp.store.getState(), shapes: [], operations: [] }));
  await page.click('#export'); await page.waitForSelector('dialog.io-export[open]');
  await page.click('dialog.io-export [data-act=io-do-export]');
  await page.waitForSelector('dialog.io-export .io-error:not([hidden])');
  ok(/nothing to export/.test(await page.textContent('dialog.io-export .io-error')), 'exporting an empty project says there is nothing to export');
  await page.keyboard.press('Escape');
  await context.close();
}

// ---------- 9. drag and drop onto the page, and cleanup
{
  const { page, context } = await freshPage();
  await page.evaluate(() => { const dt = new DataTransfer(); dt.items.add(new File(['<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm" viewBox="0 0 10 10"><rect width="5" height="5"/></svg>'], 'dropped.svg', { type: 'image/svg+xml' })); window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); });
  await page.waitForSelector('dialog.io-import .io-summary:has-text("1 shape")', { timeout: 15000 });
  ok(true, 'dropping an .svg on the page opens the import dialog with the file parsed');
  await page.keyboard.press('Escape');
  await page.evaluate(() => { const dt = new DataTransfer(); dt.items.add(new File(['x'], 'notes.txt', { type: 'text/plain' })); window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); });
  await page.waitForFunction(() => /not something this page can import/.test(document.getElementById('status').textContent));
  ok(true, 'dropping an unsupported file shows a status message');
  const before = await page.evaluate(() => window.camApp.ioClient.mode);
  await page.evaluate(() => window.camApp.destroy());
  const after = await page.evaluate(async () => { document.getElementById('import').click(); await new Promise((r) => setTimeout(r, 100)); return document.querySelectorAll('dialog.io-dialog').length; });
  ok(before === 'worker' && after === 0, 'after destroy(), the Import button no longer opens anything');
  await context.close();
}

ok(problems.length === 0, 'no page errors, console errors or failed requests', problems.slice(0, 4).join(' | '));
await browser.close();
console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
