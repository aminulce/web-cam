/**
 * Travel options through the real UI: new operations default to shortest-travel order and low hops; the two controls change the
 * toolpath and the stats line (rapids, lifts); a project saved with older operations (no such keys) keeps the original behaviour.
 */
const BASE = process.env.BASE_URL || 'http://localhost:8765'; const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright'); const chromium = pw.chromium || pw.default.chromium;
let failures = 0; let checks = 0; const problems = [];
const ok = (c, l, x = '') => { checks++; if (!c) failures++; console.log(`${c ? 'PASS' : 'FAIL'}  ${l}${!c && x ? `  -> ${x}` : ''}`); };
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage();
page.on('dialog', (d) => d.accept()); page.on('pageerror', (e) => problems.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
await page.goto(`${BASE}/index.html`); await page.evaluate(() => localStorage.clear()); await page.reload(); await page.waitForFunction(() => window.camApp && window.camApp.opsPanel);
const settled = () => page.waitForFunction(() => { const e = document.querySelector('[data-role=op-stats]'); return e && /moves/.test(e.textContent) && !document.querySelector('[data-role=op-progress-row]:not(.hidden)'); }, null, { timeout: 60000 });
const stats = async () => { const t = await page.textContent('[data-role=op-stats]'); return { rapid: +/rapids ([\d.]+)/.exec(t)[1], lifts: +/\((\d+) lifts?\)/.exec(t)[1], text: t }; };

// scattered holes: 30 circles, then a drill operation made with the buttons
await page.evaluate(() => {
  const st = window.camApp.store; let seed = 5; const r = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const shapes = Array.from({ length: 30 }, (_, i) => { const x = 20 + r() * 260; const y = 20 + r() * 160; const n = 24; return { name: `h${i}`, kind: 'path', subpaths: [{ closed: true, nodes: Array.from({ length: n }, (_, k) => ({ x: x + 1.5 * Math.cos((k / n) * 6.2831853), y: y + 1.5 * Math.sin((k / n) * 6.2831853) })) }] }; });
  st.dispatch({ type: 'shapes/add', shapes });
});
await page.evaluate(() => { window.camApp.setSelection(window.camApp.store.getState().shapes.map((s) => s.id)); });
await page.click('[data-action=add-tool]'); await page.waitForTimeout(200);
await page.evaluate(() => window.camApp.setSelection(window.camApp.store.getState().shapes.map((s) => s.id)));
await page.click('[data-action=add-drill]'); await settled();
ok(await page.isChecked('[data-field=op-optimize]'), 'a new operation has "Shortest-travel cutting order" switched on');
ok((await page.inputValue('[data-field=op-travel]')) === 'clearance', 'and travels just above the material');
const best = await stats(); console.log('     ', best.text.slice(0, 170));

await page.selectOption('[data-field=op-travel]', 'safe'); await settled(); const safe = await stats();
ok(safe.rapid > best.rapid, `full retracts travel more (${safe.rapid} vs ${best.rapid})`);
await page.uncheck('[data-field=op-optimize]'); await settled(); const plain = await stats();
ok(plain.rapid > safe.rapid, `nearest-first order is longer than the optimised order (${plain.rapid} vs ${safe.rapid})`);
ok(plain.lifts === safe.lifts && plain.lifts >= 30, `one lift per hole at least (${plain.lifts})`);
await page.check('[data-field=op-optimize]'); await page.selectOption('[data-field=op-travel]', 'clearance'); await settled(); const again = await stats();
ok(Math.abs(again.rapid - best.rapid) < 1e-6, 'switching back restores the shortest toolpath exactly');
console.log(`      rapid travel: nearest-first + full retract ${plain.rapid} -> optimised + low hops ${best.rapid} (${(100 * (1 - best.rapid / plain.rapid)).toFixed(0)}% less)`);

// a project from before these options existed: the operation has neither key and keeps the old behaviour
await page.evaluate(() => { const st = window.camApp.store; const op = st.getState().operations[0]; const { optimize, travel, ...rest } = op.params; st.dispatch({ type: 'ops/remove', ids: [op.id] }); void rest; });
const legacy = await page.evaluate(async () => { const m = await import('/toolpaths/params.js'); const st = window.camApp.store.getState(); const p = m.defaultOpParams('drill', st.tools[0], st.job); const { optimize, travel, ...old } = p; const c = m.completeParams('drill', old, st.job); return [c.optimize, c.travel]; });
ok(legacy[0] === false && legacy[1] === 'safe', 'an operation saved without the new keys loads as nearest-first with full retracts');
ok(problems.length === 0, 'no page errors', problems.join(' | '));
console.log(`\n${checks - failures}/${checks} checks passed`); await browser.close(); process.exit(failures ? 1 : 0);
