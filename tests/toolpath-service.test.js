import { suite, test, assert } from './harness.js';
import { rect } from './helpers.js';
import * as tp from '../toolpaths/index.js';
import { packMoves, unpackMoves } from '../toolpaths/pack-moves.js';
import { runToolpathTask } from '../toolpaths/task.js';
import { configureToolpathService, getToolpath, cancelOperation, onToolpathChange, toolpathsIdle, disposeToolpathService } from '../ui/toolpath-service.js';

const JOB = { units: 'mm', material: { width: 300, height: 300, thickness: 18 }, zeroPosition: 'bottom-left', zZero: 'material-top', safeZ: 8 };
const EM = { id: 'em', ...tp.defaultTool('mm') };
const mkState = (extra = {}) => ({ job: JOB, tools: [EM], shapes: [{ id: 's1', name: 's1', rings: [rect(10, 10, 80, 60)] }], operations: [], ...extra });
const mkOp = (type = 'pocket', over = {}) => ({ id: 'o1', name: 'o', type, shapeIds: ['s1'], toolId: 'em', params: { ...tp.defaultOpParams(type, EM, JOB), depth: 4, ...over } });

suite('Stage 4 toolpath service', () => {
  test('moves pack and unpack losslessly', () => {
    const m = [{ type: 'rapid', x: 1.5, y: -2, z: 8 }, { type: 'plunge', x: 1.5, y: -2, z: -3.25 }, { type: 'cut', x: 9, y: 9, z: -3.25 }];
    assert.deepEqual(unpackMoves(packMoves(m)), m);
  });
  test('the worker task gives the same toolpath as a direct call, packed', () => {
    const st = mkState(); const op = mkOp();
    const direct = tp.computeOperation(st, op);
    const packed = runToolpathTask('toolpath', { state: st, op }, () => {});
    assert.deepEqual(unpackMoves(packed.moves), direct.moves);
    assert.equal(packed.ok, true);
    assert.throws(() => runToolpathTask('other', {}), 'ImportError');
  });
  test('progress is reported between 0 and 1 and ends complete', () => {
    const seen = [];
    tp.computeOperation(mkState(), mkOp('pocket', { depth: 12, stepdown: 1 }), { progress: (v) => seen.push(v) });
    assert.ok(seen.length >= 3); assert.ok(seen.every((v) => v >= 0 && v <= 1)); assert.ok(seen.at(-1) > 0.9);
  });
  test('getToolpath returns a pending placeholder, then the result, and notifies', async () => {
    disposeToolpathService(); configureToolpathService({ noWorker: true });
    let notified = 0; const off = onToolpathChange(() => { notified++; });
    const st = mkState(); const op = mkOp();
    const first = getToolpath(st, op);
    assert.equal(first.pending, true); assert.equal(first.moves.length, 0);
    await toolpathsIdle();
    const done = getToolpath(st, op);
    assert.ok(!done.pending && done.ok && done.moves.length > 10, JSON.stringify(done.errors));
    assert.ok(getToolpath(st, op) === done, 'memoised');
    await new Promise((r) => setTimeout(r, 60)); assert.ok(notified >= 1);
    off();
    const op2 = { ...op, params: { ...op.params, depth: 6 } };
    assert.equal(getToolpath(st, op2).pending, true, 'a changed operation is recomputed');
    await toolpathsIdle(); disposeToolpathService();
  });
  test('cancelling a queued computation marks it cancelled and the next one still runs', async () => {
    disposeToolpathService(); configureToolpathService({ noWorker: true });
    const st = mkState();
    const a = mkOp('pocket', { depth: 10, stepdown: 1 }); const b = { ...mkOp('profile'), id: 'o2' };
    getToolpath(st, a); getToolpath(st, b);
    cancelOperation(b);
    await toolpathsIdle();
    const rb = getToolpath(st, b);
    assert.equal(rb.cancelled, true); assert.equal(rb.pending, false); assert.equal(rb.moves.length, 0);
    assert.ok(getToolpath(st, a).ok);
    disposeToolpathService();
  });
  test('errors come back as a failed result with the validation message', async () => {
    disposeToolpathService(); configureToolpathService({ noWorker: true });
    const st = mkState(); const op = mkOp('profile', { depth: 30, stepdown: 10, entry: 'plunge' });
    getToolpath(st, op); await toolpathsIdle();
    const r = getToolpath(st, op);
    assert.equal(r.ok, false); assert.ok(r.errors.length > 0);
    disposeToolpathService();
  });
});
