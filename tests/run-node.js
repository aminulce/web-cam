// Run with:  node tests/run-node.js [name-filter-for-output]
import { runAll } from './harness.js';
import { TEST_MODULES } from './test-list.js';

for (const m of TEST_MODULES) await import(m);

const filter = process.argv[2];
const started = Date.now();
const summary = await runAll({
  onResult: (r) => {
    if (filter && !r.name.includes(filter)) return;
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  (${r.ms} ms)`);
    if (!r.ok) console.log(`      ${r.error.split('\n').join('\n      ')}`);
  },
});
console.log(`\n${summary.passed}/${summary.total} passed, ${summary.failed} failed in ${Date.now() - started} ms`);
process.exit(summary.failed ? 1 : 0);
