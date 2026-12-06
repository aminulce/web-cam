import { suite, test, assert } from './harness.js';
import { toolCheck, splitJobs, toolGroups, leastTravelOrder, toolChanges } from '../post/split.js';
import { makeZip, crc32 } from '../io/zip.js';

const tools = [{ id: 't1', name: '6 mm end mill' }, { id: 't2', name: '60° V-bit' }];
const ops = [{ id: 'o1', name: 'Rough', toolId: 't1' }, { id: 'o2', name: 'Finish', toolId: 't2' }, { id: 'o3', name: 'Profile', toolId: 't1' }];

suite('post: separate and combined files', () => {
  test('tool check: same tool, or which operations use which tool', () => {
    assert.ok(toolCheck(ops.filter((o) => o.toolId === 't1'), tools).same);
    const c = toolCheck(ops, tools);
    assert.ok(!c.same); assert.equal(c.groups.length, 2);
    assert.ok(/6 mm end mill \(1, 3\)/.test(c.text) && /60° V-bit \(2\)/.test(c.text), c.text);
    assert.ok(/\(4\)/.test(toolCheck([ops[1]], tools, () => 4).text) === false); // one op: no list
    assert.equal(toolCheck([], tools), null);
    assert.ok(/7, 9/.test(toolCheck(ops, tools, (o) => ({ o1: 7, o2: 8, o3: 9 })[o.id]).text));
  });
  test('splits: one file, one per operation, one per tool (in order of first use, posting order kept)', () => {
    assert.deepEqual(splitJobs(ops, tools, 'combined').map((f) => f.ops.map((o) => o.id)), [['o1', 'o2', 'o3']]);
    assert.deepEqual(splitJobs(ops, tools, 'operation').map((f) => f.label), ['01 Rough', '02 Finish', '03 Profile']);
    const byTool = splitJobs(ops, tools, 'tool');
    assert.deepEqual(byTool.map((f) => f.ops.map((o) => o.id)), [['o1', 'o3'], ['o2']]);
    assert.deepEqual(byTool.map((f) => f.label), ['01 6 mm end mill', '02 60° V-bit']);
    assert.equal(toolGroups([{ id: 'x', toolId: 'gone' }], tools)[0].tool, null);
  });
  test('zip: valid stored archive with the files and their checksums', () => {
    assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
    const z = makeZip([{ name: 'a.nc', text: 'G0 X0\n' }, { name: 'b é.nc', text: 'G1 Z-1\n' }]);
    const dv = new DataView(z.buffer);
    assert.equal(dv.getUint32(0, true), 0x04034b50);
    const end = z.length - 22; assert.equal(dv.getUint32(end, true), 0x06054b50); assert.equal(dv.getUint16(end + 10, true), 2);
    const cdOff = dv.getUint32(end + 16, true); assert.equal(dv.getUint32(cdOff, true), 0x02014b50);
    // first file's data follows its 30-byte header and name
    const nameLen = dv.getUint16(26, true); const size = dv.getUint32(18, true);
    assert.equal(new TextDecoder().decode(z.subarray(30, 30 + nameLen)), 'a.nc');
    assert.equal(new TextDecoder().decode(z.subarray(30 + nameLen, 30 + nameLen + size)), 'G0 X0\n');
    assert.equal(dv.getUint32(14, true), crc32(new TextEncoder().encode('G0 X0\n')));
  });
});

suite('post: least travel order', () => {
  const at = (x0, y0, x1 = x0, y1 = y0) => ({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 } });
  test('groups operations by tool and goes to the nearest next one', () => {
    const ops = [{ id: 'a', toolId: 't1' }, { id: 'b', toolId: 't2' }, { id: 'c', toolId: 't1' }, { id: 'd', toolId: 't2' }, { id: 'e', toolId: 't1' }];
    const E = { a: at(0, 0, 0, 0), b: at(50, 0), c: at(100, 0), d: at(5, 0), e: at(10, 0) };
    const out = leastTravelOrder(ops, { ends: (o) => E[o.id] });
    assert.deepEqual(out.map((o) => o.id), ['a', 'e', 'c', 'b', 'd']);
    assert.equal(toolChanges(ops), 4); assert.equal(toolChanges(out), 1);
  });
  test('prerequisites first, cut-outs last', () => {
    const ops = [{ id: 'cut', toolId: 't1' }, { id: 'v', toolId: 't2' }, { id: 'clear', toolId: 't1' }, { id: 'pk', toolId: 't1' }];
    const out = leastTravelOrder(ops, { prereq: (o) => (o.id === 'v' ? 'clear' : null), last: (o) => o.id === 'cut' });
    assert.deepEqual(out.map((o) => o.id), ['clear', 'pk', 'v', 'cut']);
  });
});
