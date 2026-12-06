/**
 * Final-audit checks in a real browser: listener cleanup, hi-DPI at several pixel ratios, crash recovery, accessibility basics,
 * and responsiveness with 10,000+ nodes.
 */
const BASE = process.env.BASE_URL || 'http://localhost:8765'; const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const pw = await import(process.env.PLAYWRIGHT_MODULE || 'playwright'); const chromium = pw.chromium || pw.default.chromium;
let failures = 0; let checks = 0; const problems = [];
const ok = (c, l, x = '') => { checks++; if (!c) failures++; console.log(`${c ? 'PASS' : 'FAIL'}  ${l}${!c && x ? `  -> ${x}` : ''}`); };
const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

async function open(dpr = 1, init = null) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: dpr });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept()); page.on('pageerror', (e) => { if (!/^simulated/.test(e.message)) problems.push(e.message); }); page.on('console', (m) => { if (m.type() === 'error' && !/\[app\]|simulated/.test(m.text())) problems.push(m.text()); });
  if (init) await page.addInitScript(init);
  await page.goto(`${BASE}/index.html`); if (!init) { await page.evaluate(() => localStorage.clear()); await page.reload(); }
  await page.waitForFunction(() => window.camApp && window.camApp.opsPanel);
  return { ctx, page };
}

// ---------- 1. listener cleanup: every listener added through the page is gone after destroy()
{
  const { ctx, page } = await open(1, () => {
    const live = new Set(); window.__live = live;
    const add = EventTarget.prototype.addEventListener; const rem = EventTarget.prototype.removeEventListener;
    EventTarget.prototype.addEventListener = function (t, f, o) {
      const sig = o && typeof o === 'object' ? o.signal : null;
      if ((this === document || this === window || this instanceof MediaQueryList) && /\/(ui|io)\//.test(new Error().stack)) { const rec = { t, f, sig, target: this === window ? 'window' : this === document ? 'document' : 'mql' }; live.add(rec); rec.cap = typeof o === 'object' ? !!o.capture : !!o; }
      return add.call(this, t, f, o);
    };
    EventTarget.prototype.removeEventListener = function (t, f, o) { for (const r of live) if (r.t === t && r.f === f) live.delete(r); return rem.call(this, t, f, o); };
  });
  await page.evaluate(() => window.camApp.store.dispatch({ type: 'shapes/add', shape: { kind: 'path', subpaths: [{ closed: true, nodes: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 30 }] }] } }));
  const before = await page.evaluate(() => [...window.__live].filter((r) => !(r.sig && r.sig.aborted)).length);
  const subsBefore = await page.evaluate(() => window.camApp.store.subscriberCount);
  await page.evaluate(() => window.camApp.destroy());
  const subsAfter = await page.evaluate(() => window.camApp.store.subscriberCount);
  ok(subsBefore >= 8 && subsAfter === 0, `destroy() unsubscribes every store subscriber (${subsBefore} -> ${subsAfter})`);
  const left = await page.evaluate(() => [...window.__live].filter((r) => !(r.sig && r.sig.aborted)).map((r) => `${r.target}:${r.t}`));
  ok(before > 8, `the page registers document/window listeners (${before} live before destroy)`);
  ok(left.length === 0, 'destroy() removes every document/window/media-query listener', left.join(', '));
  await ctx.close();
}

// ---------- 2. hi-DPI: backing store follows devicePixelRatio and clicks land on the right world point
for (const dpr of [1, 1.25, 1.5, 2, 3]) {
  const { ctx, page } = await open(dpr);
  const m = await page.evaluate(() => { const c = document.getElementById('canvas'); const r = c.getBoundingClientRect(); return { cw: c.width, ch: c.height, w: r.width, h: r.height, dpr: window.devicePixelRatio, size: window.camApp.editor.canvas.size() }; });
  ok(Math.abs(m.cw - Math.round(m.w * dpr)) <= 1 && Math.abs(m.ch - Math.round(m.h * dpr)) <= 1, `DPR ${dpr}: canvas backing store ${m.cw}x${m.ch} matches ${m.w.toFixed(0)}x${m.h.toFixed(0)} CSS px`, JSON.stringify(m));
  ok(m.size.dpr === dpr, `DPR ${dpr}: editor reports the same ratio`);
  // pointer mapping: a click at a known screen position reads back the same world point through the view transform
  const probe = await page.evaluate(async () => {
    const cv = window.camApp.editor.canvas; const v = cv.getView(); const r = document.getElementById('canvas').getBoundingClientRect();
    const sx = r.width / 2 + 37.5; const sy = r.height / 2 - 21.25; const w = v.toWorld(sx, sy); const s = v.toScreen(w[0], w[1]);
    return { back: [s[0] - sx, s[1] - sy], rx: r.left, ry: r.top, sx, sy };
  });
  ok(probe.back && Math.abs(probe.back[0]) < 1e-6 && Math.abs(probe.back[1]) < 1e-6, `DPR ${dpr}: screen to world to screen round trip is exact`, JSON.stringify(probe.back));
  await page.mouse.move(probe.rx + probe.sx, probe.ry + probe.sy);
  const ptr = await page.evaluate(() => window.camApp.editor.canvas.pointer());
  const sxy = Array.isArray(ptr.screen) ? ptr.screen : [ptr.screen.x, ptr.screen.y];
  ok(Math.abs(sxy[0] - probe.sx) < 0.51 && Math.abs(sxy[1] - probe.sy) < 0.51, `DPR ${dpr}: pointer position is in CSS pixels, not device pixels`, JSON.stringify(ptr.screen) + ' vs ' + probe.sx + ',' + probe.sy);
  await ctx.close();
}
// a ratio change while running (browser zoom / moving between screens) resizes the backing store
{
  const { ctx, page } = await open(1);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 2, mobile: false });
  await page.waitForFunction(() => window.camApp.editor.canvas.size().dpr === 2, null, { timeout: 3000 }).catch(() => {});
  await page.evaluate(() => window.camApp.editor.canvas.drawNow()); await page.waitForTimeout(100);
  const m = await page.evaluate(() => { const c = document.getElementById('canvas'); const r = c.getBoundingClientRect(); return { cw: c.width, w: r.width, dpr: window.camApp.editor.canvas.size().dpr }; });
  ok(m.dpr === 2 && Math.abs(m.cw - m.w * 2) <= 1, 'changing the pixel ratio at run time re-sizes the canvas', JSON.stringify(m));
  await ctx.close();
}

// ---------- 3. crash recovery
{
  const { ctx, page } = await open(1);
  await page.evaluate(() => window.camApp.store.dispatch({ type: 'shapes/add', shape: { name: 'keep-me', kind: 'path', subpaths: [{ closed: true, nodes: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }] }] } }));
  await page.evaluate(() => { setTimeout(() => { throw new Error('simulated crash'); }, 0); });
  await page.waitForFunction(() => /went wrong/.test(document.getElementById('status').textContent));
  const saved = await page.evaluate(() => localStorage.getItem('web-cam:autosave:v1'));
  ok(saved && saved.includes('keep-me'), 'an uncaught error saves the project immediately and says so in the status line');
  await page.evaluate(() => { Promise.reject(new Error('simulated rejection')); });
  await page.waitForTimeout(100);
  ok(/went wrong/.test(await page.textContent('#status')), 'an unhandled promise rejection is reported too');
  await page.reload(); await page.waitForFunction(() => window.camApp && window.camApp.opsPanel);
  ok(await page.evaluate(() => window.camApp.store.getState().shapes.some((s) => s.name === 'keep-me')), 'after a reload the project is restored from the autosave');
  // corrupt record: set aside, app starts clean
  await page.evaluate(() => localStorage.setItem('web-cam:autosave:v1', '{"format": broken'));
  await page.reload(); await page.waitForFunction(() => window.camApp && window.camApp.opsPanel);
  ok(await page.evaluate(() => window.camApp.store.getState().shapes.length === 0 && localStorage.getItem('web-cam:autosave:v1:corrupt') !== null), 'a corrupt autosave is set aside and the app starts with a new project');
  ok(/damaged/.test(await page.textContent('#status')), 'and the user is told');
  // storage that throws on every call
  const { ctx: c2, page: p2 } = await open(1, () => { Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError'); } }); });
  ok(await p2.evaluate(() => !!window.camApp), 'the app starts when browser storage is blocked');
  ok(/storage is unavailable/i.test(await p2.textContent('#status')), 'and says autosave is off');
  await c2.close(); await ctx.close();
}

// ---------- 4. accessibility basics
{
  const { ctx, page } = await open(1);
  await page.click('[data-action=add-tool]').catch(() => {});
  const unnamed = await page.evaluate(() => {
    const name = (e) => (e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || e.getAttribute('title') || (e.id && document.querySelector(`label[for="${e.id}"]`)?.textContent) || e.closest('label')?.textContent || e.textContent || e.getAttribute('placeholder') || '').trim();
    return [...document.querySelectorAll('button, input:not([type=hidden]), select, textarea, [role=button], canvas[tabindex], a[href]')].filter((e) => !e.hidden && e.offsetParent !== null && !name(e)).map((e) => `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}.${e.className}`);
  });
  ok(unnamed.length === 0, 'every visible control has an accessible name', unnamed.slice(0, 8).join(', '));
  const fm = await page.evaluate(() => ({ lang: document.documentElement.lang, title: document.title, main: !!document.querySelector('main'), live: document.getElementById('status').getAttribute('aria-live') }));
  ok(fm.lang && fm.title && fm.main, 'page has lang, title and a main landmark', JSON.stringify(fm));
  const posIdx = await page.evaluate(() => [...document.querySelectorAll('[tabindex]')].filter((e) => Number(e.getAttribute('tabindex')) > 0).length);
  ok(posIdx === 0, 'no positive tabindex values (natural tab order)');
  // dialogs: opened with the keyboard, trap focus, Escape closes and returns focus
  await page.focus('#import').catch(() => {});
  const trigger = await page.evaluate(() => document.activeElement && (document.activeElement.id));
  if (trigger === 'import') {
    await page.keyboard.press('Enter'); await page.waitForSelector('dialog[open]');
    const inside = await page.evaluate(() => document.querySelector('dialog[open]').contains(document.activeElement));
    ok(inside, 'opening the import dialog moves focus into it');
    for (let i = 0; i < 25; i++) await page.keyboard.press('Tab');
    ok(await page.evaluate(() => document.querySelector('dialog[open]').contains(document.activeElement)), 'Tab does not escape the modal dialog');
    await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('dialog[open]'));
    ok(await page.evaluate(() => document.activeElement && document.activeElement.id === 'import'), 'Escape closes it and focus returns to the button that opened it');
  } else ok(false, 'import button reachable by keyboard', String(trigger));
  const labelled = await page.evaluate(() => [...document.querySelectorAll('dialog, [role=dialog]')].filter((d) => !d.getAttribute('aria-label') && !d.getAttribute('aria-labelledby')).length);
  ok(labelled === 0, 'every dialog is named');
  const errRole = await page.evaluate(() => { window.camApp.store.tryDispatch({ type: 'shapes/remove', ids: ['nope'] }); const s = document.getElementById('status'); return { live: s.getAttribute('aria-live'), role: s.getAttribute('role') }; });
  ok(errRole.role === 'status' || errRole.role === 'alert', 'status messages are announced', JSON.stringify(errRole));
  // colour contrast of text against its background in both themes (WCAG AA 4.5:1)
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    const bad = await page.evaluate(() => {
      const parse = (c) => { const m = c.match(/[\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m[3] === undefined ? 1 : m[3] }; };
      const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const bg = (e) => { for (let n = e; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c.a > 0.5) return c; } return { r: 255, g: 255, b: 255, a: 1 }; };
      const out = new Set();
      for (const e of document.querySelectorAll('button, label, h1, h2, h3, span, p, a, option, th, td, summary')) {
        if (e.offsetParent === null || !e.childNodes.length || ![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
        const cs = getComputedStyle(e); if (cs.visibility === 'hidden' || e.disabled) continue;
        const fg = parse(cs.color); const b = bg(e); const L1 = lum(fg); const L2 = lum(b); const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
        if (ratio < 4.5) out.add(`${e.tagName.toLowerCase()}.${e.className} "${e.textContent.trim().slice(0, 18)}" ${ratio.toFixed(2)}`);
      }
      return [...out].slice(0, 6);
    });
    ok(bad.length === 0, `text contrast is at least 4.5:1 in the ${theme} theme`, bad.join(' | '));
  }
  await ctx.close();
}

// ---------- 5. 10,000+ nodes
{
  const { ctx, page } = await open(1);
  const t = await page.evaluate(async () => {
    const { panBy } = await import('/design/view.js');
    const st = window.camApp.store; const N = 12000; const nodes = [];
    for (let i = 0; i < N; i++) { const a = (i / N) * Math.PI * 2; const r = 90 + 3 * Math.sin(a * 7) + 0.4 * Math.sin(a * 40); nodes.push({ x: 150 + r * Math.cos(a), y: 150 + r * Math.sin(a) }); }
    const t0 = performance.now(); const res = st.tryDispatch({ type: 'shapes/add', shape: { kind: 'path', subpaths: [{ closed: true, nodes }] } }); const add = performance.now() - t0;
    const cv = window.camApp.editor.canvas; cv.fit(); const t1 = performance.now(); const flush = () => document.getElementById('canvas').getContext('2d').getImageData(0, 0, 1, 1); for (let i = 0; i < 20; i++) { cv.drawNow(); flush(); } const draw = (performance.now() - t1) / 20;
    const t2 = performance.now(); for (let i = 0; i < 20; i++) { const v = cv.getView(); cv.setView(panBy(v, 1, 0)); cv.drawNow(); flush(); } const pan = (performance.now() - t2) / 20;
    const t3 = performance.now(); st.undo(); st.redo(); const undo = performance.now() - t3;
    return { ok: res.ok, add, draw, pan, undo };
  });
  ok(t.ok, '12,000-node outline is accepted');
  ok(t.draw < 60, `redraw with 12,000 nodes takes ${t.draw.toFixed(1)} ms (limit 60)`);
  ok(t.undo < 50, `undo + redo take ${t.undo.toFixed(1)} ms (limit 50)`);
  // the UI thread stays responsive while the toolpath is computed in the worker
  await page.evaluate(() => { window.camApp.setSelection(window.camApp.store.getState().shapes.map((s) => s.id)); });
  await page.click('[data-action=add-tool]'); await page.waitForTimeout(150);
  await page.evaluate(() => window.camApp.setSelection(window.camApp.store.getState().shapes.map((s) => s.id)));
  const gap = await page.evaluate(async () => {
    document.querySelector('[data-action=add-profile]').click(); let worst = 0; let last = performance.now(); const end = last + 2500;
    while (performance.now() < end) { await new Promise((r) => setTimeout(r, 0)); const n = performance.now(); worst = Math.max(worst, n - last); last = n; }
    return worst;
  });
  ok(gap < 250, `longest main-thread stall while the worker computes a 12,000-node profile: ${gap.toFixed(0)} ms (limit 250)`);
  await page.waitForFunction(() => /moves/.test(document.querySelector('[data-role=op-stats]')?.textContent || ''), null, { timeout: 60000 });
  ok(true, 'the toolpath for 12,000 nodes finishes');
  await ctx.close();
}

ok(problems.length === 0, 'no page errors', problems.join(' | '));
console.log(`\n${checks - failures}/${checks} checks passed`); await browser.close(); process.exit(failures ? 1 : 0);
