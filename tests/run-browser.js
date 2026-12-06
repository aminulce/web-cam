import { runAll } from './harness.js';
import { TEST_MODULES } from './test-list.js';

const out = document.getElementById('results');
const summaryEl = document.getElementById('summary');

for (const m of TEST_MODULES) await import(m);

const started = performance.now();
const summary = await runAll({
  onResult: (r) => {
    const li = document.createElement('li');
    li.className = r.ok ? 'pass' : 'fail';
    li.textContent = `${r.ok ? 'PASS' : 'FAIL'}  ${r.name} (${r.ms} ms)`;
    if (!r.ok) {
      const pre = document.createElement('pre');
      pre.textContent = r.error;
      li.appendChild(pre);
    }
    out.appendChild(li);
  },
});
const ms = Math.round(performance.now() - started);
summaryEl.textContent = `${summary.passed}/${summary.total} passed, ${summary.failed} failed in ${ms} ms`;
summaryEl.className = summary.failed ? 'fail' : 'pass';
window.__TEST_RESULTS__ = { passed: summary.passed, failed: summary.failed, total: summary.total, failures: summary.results.filter((r) => !r.ok) };
