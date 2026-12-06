/** Minimal test harness that runs unchanged in Node and in the browser. */
const tests = [];
let currentSuite = '';

export function suite(name, fn) {
  const prev = currentSuite;
  currentSuite = prev ? `${prev} > ${name}` : name;
  try {
    fn();
  } finally {
    currentSuite = prev;
  }
}

export function test(name, fn) {
  tests.push({ suite: currentSuite, name, fn });
}

export class AssertionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AssertionError';
  }
}

const show = (v) => {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s.length > 300 ? `${s.slice(0, 300)}...` : s;
  } catch {
    return String(v);
  }
};

function deepEq(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEq(a[k], b[k]));
}

export const assert = {
  ok(v, msg = 'expected truthy') {
    if (!v) throw new AssertionError(msg);
  },
  equal(a, b, msg = '') {
    if (!Object.is(a, b)) throw new AssertionError(`${msg} expected ${show(b)} but got ${show(a)}`.trim());
  },
  notEqual(a, b, msg = '') {
    if (Object.is(a, b)) throw new AssertionError(`${msg} expected values to differ (${show(a)})`.trim());
  },
  deepEqual(a, b, msg = '') {
    if (!deepEq(a, b)) throw new AssertionError(`${msg} deep-equal failed:\n  actual:   ${show(a)}\n  expected: ${show(b)}`.trim());
  },
  approx(a, b, eps, msg = '') {
    if (typeof a !== 'number' || !(Math.abs(a - b) <= eps)) throw new AssertionError(`${msg} expected ${b} +/- ${eps} but got ${a}`.trim());
  },
  /** fn must throw; optional matcher: constructor, error name string, or RegExp tested against the message. */
  throws(fn, matcher, msg = '') {
    let err;
    try {
      fn();
    } catch (e) {
      err = e;
    }
    if (!err) throw new AssertionError(`${msg} expected function to throw`.trim());
    if (typeof matcher === 'function' && !(err instanceof matcher)) throw new AssertionError(`${msg} threw ${err && err.name}: ${err && err.message}, expected ${matcher.name}`.trim());
    if (typeof matcher === 'string' && err.name !== matcher) throw new AssertionError(`${msg} threw ${err.name}, expected ${matcher}`.trim());
    if (matcher instanceof RegExp && !matcher.test(err.message)) throw new AssertionError(`${msg} message "${err.message}" does not match ${matcher}`.trim());
    return err;
  },
};

/** Run every registered test. Returns {passed, failed, results}. */
export async function runAll({ onResult } = {}) {
  const results = [];
  for (const t of tests) {
    const full = t.suite ? `${t.suite} > ${t.name}` : t.name;
    const started = Date.now();
    let error = null;
    try {
      await t.fn();
    } catch (e) {
      error = e;
    }
    const r = { name: full, ok: !error, ms: Date.now() - started, error: error ? `${error.name}: ${error.message}` : null, stack: error && error.stack };
    results.push(r);
    if (onResult) onResult(r);
  }
  const failed = results.filter((r) => !r.ok).length;
  return { passed: results.length - failed, failed, total: results.length, results };
}
