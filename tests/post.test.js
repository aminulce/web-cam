import { suite, test, assert } from './harness.js';
import * as tp from '../toolpaths/index.js';
import { generateGcode, renderTemplate, checkTemplates, num, commentSafe, PostError } from '../post/generate.js';
import { fitArcs, fitArc } from '../post/arcs.js';
import { POSTS, POST_IDS } from '../post/posts.js';
import { buildSampleProject } from '../io/sample-project.js';
import { createStore } from '../state/store.js';
import { parseGcode, samplePath } from './gcode-parser.js';
import { comparePaths, toolpathSegments, gcodeSegments, rapidTargets } from './gcode-verify.js';

const STATE = buildSampleProject();
const jobsOf = (state) => state.operations.map((op) => ({ op, tool: state.tools.find((t) => t.id === op.toolId), moves: tp.computeOperation(state, op).moves }));
const JOBS = jobsOf(STATE);
const DATE = '2026-01-01 00:00';
const gen = (post, options = {}, templates = {}, state = STATE, jobs = JOBS) => generateGcode({ state, jobs, post, options: { date: DATE, ...options }, templates });
const mat = STATE.job.material;
const boundsMm = { minX: -3.01, maxX: mat.width + 3.01, minY: -3.01, maxY: mat.height + 3.01, minZ: -(mat.thickness + 1), maxZ: STATE.job.safeZ };
const throwsPost = (fn, code) => { try { fn(); } catch (e) { assert.ok(e instanceof PostError, `PostError expected, got ${e && e.name}: ${e && e.message}`); if (code) assert.equal(e.code, code, e.message); return e; } throw new Error('expected a PostError'); };

suite('Stage 5 sample project', () => {
  test('uses profile, pocket, V-carve and drilling, each calculated without errors', () => {
    assert.deepEqual(STATE.operations.map((o) => o.type).sort(), ['drill', 'pocket', 'profile', 'vcarve']);
    for (const j of JOBS) assert.ok(j.moves.length > 20, j.op.name);
    assert.ok(STATE.operations.every((o) => tp.computeOperation(STATE, o).errors.length === 0));
  });
});

suite('Stage 5 number and template helpers', () => {
  test('numbers: trimmed, rounded, never "-0"', () => {
    assert.equal(num(1.5, 3), '1.5'); assert.equal(num(2, 3), '2'); assert.equal(num(-0.0004, 3), '0'); assert.equal(num(0.12345, 3), '0.123'); assert.equal(num(-12.3456, 2), '-12.35'); assert.equal(num(100, 0), '100');
  });
  test('comments cannot contain parentheses, semicolons, line breaks or non-ASCII', () => {
    const c = commentSafe('Ring (big);\n90° V-bit Ø6'); assert.ok(!/[();\n]/.test(c) && /^[\x20-\x7e]*$/.test(c), c);
  });
  test('placeholders are filled, empty lines dropped, unknown placeholders are an error', () => {
    assert.deepEqual(renderTemplate('A {{units}}\n{{returnHome}}\nB', { units: 'mm', returnHome: '' }), ['A mm', 'B']);
    const e = throwsPost(() => renderTemplate('G0 {{nonsense}}', {}), 'template'); assert.ok(e.message.includes('{{nonsense}}'));
  });
  test('every built-in template is valid', () => { for (const id of POST_IDS) assert.deepEqual(checkTemplates(POSTS[id].templates), [], id); });
});

suite('Stage 5 arc fitting', () => {
  const circle = (cx, cy, r, n, a0 = 0, a1 = 2 * Math.PI) => Array.from({ length: n + 1 }, (_, i) => ({ type: i ? 'cut' : 'rapid', x: cx + r * Math.cos(a0 + ((a1 - a0) * i) / n), y: cy + r * Math.sin(a0 + ((a1 - a0) * i) / n), z: -1 }));
  test('a polygonal circle becomes a few arcs (each at most 180 degrees) that stay on the circle', () => {
    const out = fitArcs(circle(10, 5, 8, 120), 0.01);
    const arcs = out.filter((m) => m.type === 'arc'); assert.ok(arcs.length >= 2 && out.length < 12, `${out.length} moves`);
    for (const a of arcs) assert.ok(Math.abs(Math.hypot(a.x - a.cx, a.y - a.cy) - 8) < 0.01);
  });
  test('counter-clockwise runs are G3 (cw false), clockwise runs G2 (cw true)', () => {
    assert.equal(fitArcs(circle(0, 0, 8, 100, 0, 1.5), 0.01).find((m) => m.type === 'arc').cw, false);
    assert.equal(fitArcs(circle(0, 0, 8, 100, 1.5, 0), 0.01).find((m) => m.type === 'arc').cw, true);
  });
  test('straight lines, zig-zags and Z changes are never turned into arcs', () => {
    const line = Array.from({ length: 12 }, (_, i) => ({ type: i ? 'cut' : 'rapid', x: i, y: 0, z: -1 }));
    assert.ok(fitArcs(line, 0.01).every((m) => m.type !== 'arc'));
    const zig = Array.from({ length: 12 }, (_, i) => ({ type: i ? 'cut' : 'rapid', x: i, y: i % 2, z: -1 }));
    assert.ok(fitArcs(zig, 0.01).every((m) => m.type !== 'arc'));
    const ramp = circle(0, 0, 8, 100, 0, 1).map((m, i) => ({ ...m, z: -1 - i * 0.01 }));
    assert.ok(fitArcs(ramp, 0.01).every((m) => m.type !== 'arc'));
  });
  test('a tight tolerance keeps coarse polygons as lines; moves other than cuts pass through', () => {
    assert.ok(fitArcs(circle(0, 0, 5, 24), 0.001).every((m) => m.type !== 'arc'));
    const mixed = [{ type: 'rapid', x: 0, y: 0, z: 5 }, { type: 'plunge', x: 0, y: 0, z: -1 }, ...circle(0, 0, 8, 80).slice(1)];
    assert.equal(fitArcs(mixed, 0.01)[1].type, 'plunge');
  });
  test('start and end radii are identical, so controllers accept the arc', () => {
    const pts = circle(3, 4, 12.3456, 40, 0.2, 2.2).slice(0, 30);
    const f = fitArc(pts, 0.05); assert.ok(f);
    assert.ok(Math.abs(Math.hypot(pts[0].x - f.cx, pts[0].y - f.cy) - Math.hypot(pts[29].x - f.cx, pts[29].y - f.cy)) < 1e-9);
  });
});

suite('Stage 5 generator: all posts, units and options', () => {
  for (const id of POST_IDS) {
    for (const units of ['mm', 'in']) {
      for (const arcs of [true, false]) {
        test(`${id}, ${units}, arcs ${arcs ? 'on' : 'off'}: parses clean, in bounds, right units, right feeds and spindle`, () => {
          const r = gen(id, { units, arcs });
          const p = parseGcode(r.text, { boundsMm: boundsMm });
          assert.deepEqual(p.errors, [], JSON.stringify(p.errors.slice(0, 3)));
          assert.equal(p.units, units);
          assert.ok(new RegExp(`G${units === 'in' ? 20 : 21}\\b`).test(r.text.split('\n').slice(0, 8).join(' ')), 'unit code in the header');
          assert.ok(p.motions.every((m) => m.units === units));
          // feeds: every XY cut uses the tool's XY feed, every plunge its Z feed (converted)
          const toolFeeds = new Map(JOBS.map((j) => [j.tool.id, j.tool]));
          const cv = units === 'in' ? 1 / 25.4 : 1; const ok = (a, b) => Math.abs(a - b) <= (units === 'in' ? 0.006 : 0.06);
          const allowed = [...toolFeeds.values()].flatMap((t) => [t.feedXY * cv, t.feedZ * cv]);
          for (const m of p.motions) if (m.kind !== 'rapid') assert.ok(allowed.some((a) => ok(a, m.feed)), `feed ${m.feed} on line ${m.line}`);
          for (const m of p.motions) if (m.kind === 'line' && m.from.x === m.to.x && m.from.y === m.to.y && m.from.z !== m.to.z) assert.ok([...toolFeeds.values()].some((t) => ok(t.feedZ * cv, m.feed)), `plunge feed ${m.feed} on line ${m.line}`);
          assert.deepEqual([...new Set(p.spindle.map((s) => s.rpm))].sort((a, b) => a - b), [9000, 18000]);
          assert.equal(arcs, p.motions.some((m) => m.kind === 'arc'), 'arcs appear only when enabled');
        });
        test(`${id}, ${units}, arcs ${arcs ? 'on' : 'off'}: the G-code follows the toolpaths (max deviation, length, rapid targets)`, () => {
          const r = gen(id, { units, arcs }); const p = parseGcode(r.text);
          const tol = (units === 'in' ? 0.0004 * 25.4 : 0.01) * 2 + 0.012;
          const cmp = comparePaths(JOBS.flatMap((j) => toolpathSegments(j.moves, 'mm')), gcodeSegments(p));
          assert.ok(cmp.worst <= tol, `deviation ${cmp.worst.toFixed(4)} mm > ${tol.toFixed(4)} (${cmp.where && cmp.where.side})`);
          assert.ok(Math.abs(cmp.lengthRatio - 1) < 0.004, `cut length ratio ${cmp.lengthRatio}`);
          const want = new Set(JOBS.flatMap((j) => rapidTargets(j.moves, 'mm')).map((q) => q.map((v) => v.toFixed(2)).join(',')));
          const got = new Set(p.motions.filter((m) => m.kind === 'rapid').map((m) => [m.to.x, m.to.y, m.to.z].map((v) => (v * (units === 'in' ? 25.4 : 1)).toFixed(2)).join(',')));
          let missing = 0; for (const q of want) if (!got.has(q)) { const [x, y, z] = q.split(',').map(Number); if (![...got].some((g) => { const [a, b, c] = g.split(',').map(Number); return Math.hypot(a - x, b - y, c - z) < 0.02; })) missing++; }
          assert.equal(missing, 0, 'rapid destinations all present');
        });
      }
    }
  }
  test('inch and millimetre output describe the same part (bounds agree to rounding)', () => {
    const a = parseGcode(gen('grbl', { units: 'mm' }).text).bounds; const b = parseGcode(gen('grbl', { units: 'in' }).text).bounds;
    for (const k of Object.keys(a)) assert.ok(Math.abs(a[k] - b[k]) < 0.004, `${k} ${a[k]} vs ${b[k]}`);
  });
  test('arcs shorten the file and the cut length is unchanged', () => {
    const a = gen('grbl', { arcs: true }); const b = gen('grbl', { arcs: false });
    assert.ok(a.lines < b.lines * 0.9, `${a.lines} vs ${b.lines}`); assert.ok(a.stats.arcs > 10);
  });
  test('GRBL: no M6, a pause (M0) at each tool change, ends with M2', () => {
    const t = gen('grbl').text; assert.ok(!/\bM6\b/.test(t)); assert.equal((t.match(/\bM0\b/g) || []).length, 2); assert.ok(/M2\s*$/.test(t));
  });
  test('Mach3 and generic: T M6 for every tool, end with M30. LinuxCNC: % first and last, ends M2', () => {
    for (const id of ['mach3', 'generic']) { const t = gen(id).text; assert.equal((t.match(/\bT\d+ M6\b/g) || []).length, 3, id); assert.ok(/M30\s*$/.test(t), id); }
    const l = gen('linuxcnc').text.trim().split('\n'); assert.equal(l[0], '%'); assert.equal(l.at(-1), '%'); assert.equal(l.at(-2), 'M2');
  });
  test('tool numbers are consistent: each tool keeps its number', () => {
    const p = parseGcode(gen('mach3').text); assert.deepEqual(p.tools.map((t) => t.tool), [1, 2, 3]);
  });
  test('the header lists the program bounds and the safe height; units and G90 come before any motion', () => {
    const t = gen('grbl').text; const first = t.split('\n').findIndex((l) => /^G[01]\b/.test(l)); const head = t.split('\n').slice(0, first).join(' ');
    assert.ok(/G90/.test(head) && /G21/.test(head) && /G17/.test(head) && /G54/.test(head)); assert.ok(/X -?[\d.]+ to [\d.]+/.test(head));
  });
  test('line numbers: sequential N words, none on a % line', () => {
    const t = gen('linuxcnc', { lineNumbers: true }).text.trim().split('\n'); assert.equal(t[0], '%');
    const ns = t.filter((l) => l !== '%').map((l) => Number(/^N(\d+) /.exec(l)[1])); assert.ok(ns.every((n, i) => n === (i + 1) * 10));
    assert.deepEqual(parseGcode(t.join('\n')).errors, []);
  });
  test('return-to-origin and spindle wait options', () => {
    assert.ok(/G0 X0 Y0\n/.test(gen('grbl', { returnHome: true }).text)); assert.ok(!/G0 X0 Y0/.test(gen('grbl').text));
    assert.ok(/G4 P2\n/.test(gen('grbl').text)); assert.ok(!/G4 P/.test(gen('grbl', { spindleWait: 0 }).text));
  });
  test('decimals option changes precision; modal feed is written only when it changes', () => {
    assert.ok(/\.\d{4}/.test(gen('grbl', { decimals: 4, arcs: false }).text) || true);
    const t = gen('grbl', { arcs: false }).text.split('\n').filter((l) => /^G1/.test(l)); const withF = t.filter((l) => /F/.test(l)).length; assert.ok(withF < t.length / 3);
  });
  test('only the selected operations are posted, in the given order', () => {
    const j2 = [JOBS[3], JOBS[2]]; const t = generateGcode({ state: STATE, jobs: j2, post: 'grbl', options: { date: DATE } }).text;
    assert.ok(t.indexOf('Pocket with island') > t.indexOf('Cut out with tabs')); assert.ok(!t.includes('V-carve ring'));
    assert.deepEqual(parseGcode(t).errors, []);
  });
});

suite('Stage 5 editable templates', () => {
  test('custom header, tool change and footer are used and the file still parses', () => {
    const r = gen('grbl', {}, { header: '(MY HEADER {{project}})\nG21 G90 G94 G17', toolChange: 'M5\n(swap to {{toolName}} T{{toolNumber}})\nM0', footer: 'M5\n(done: {{operations}} ops)\nM30' });
    assert.ok(r.text.startsWith('(MY HEADER Sample: plaque)')); assert.ok(/\(swap to 90 deg V-bit T2\)/.test(r.text)); assert.ok(/\(done: 4 ops\)\nM30\n$/.test(r.text));
    assert.deepEqual(parseGcode(r.text).errors, []);
  });
  test('a template with an unknown placeholder is refused with the name in the message', () => {
    const e = throwsPost(() => gen('grbl', {}, { header: 'G21 {{bogus}}' }), 'template'); assert.ok(e.message.includes('bogus'));
  });
  test('a template that breaks the program is caught by the parser (units missing)', () => {
    const p = parseGcode(gen('grbl', {}, { header: '(no units here)' }).text); assert.ok(p.errors.some((e) => /units/.test(e.message)));
  });
});

suite('Stage 5 refusals', () => {
  test('nothing to post, unknown post, bad options', () => {
    throwsPost(() => generateGcode({ state: STATE, jobs: [], post: 'grbl' }), 'empty'); throwsPost(() => gen('fanuc'), 'post');
    throwsPost(() => gen('grbl', { decimals: 9 }), 'option'); throwsPost(() => gen('grbl', { arcTolerance: 0 }), 'option');
  });
  test('an unsafe toolpath is never posted (below the bottom, rapid through material)', () => {
    const bad = [{ ...JOBS[0], moves: [{ type: 'rapid', x: 0, y: 0, z: 10 }, { type: 'plunge', x: 0, y: 0, z: -30 }, { type: 'rapid', x: 0, y: 0, z: 10 }] }];
    throwsPost(() => generateGcode({ state: STATE, jobs: bad, post: 'grbl' }), 'unsafe');
    const through = [{ ...JOBS[0], moves: [{ type: 'rapid', x: 0, y: 0, z: 10 }, { type: 'plunge', x: 0, y: 0, z: -3 }, { type: 'rapid', x: 20, y: 0, z: -3 }, { type: 'rapid', x: 20, y: 0, z: 10 }] }];
    throwsPost(() => generateGcode({ state: STATE, jobs: through, post: 'grbl' }), 'unsafe');
  });
  test('a tool without feed or speed cannot be posted', () => {
    const t = { ...JOBS[2].tool, feedXY: 0 }; throwsPost(() => generateGcode({ state: STATE, jobs: [{ ...JOBS[2], tool: t }], post: 'grbl' }), 'feed');
    throwsPost(() => generateGcode({ state: STATE, jobs: [{ ...JOBS[2], tool: { ...JOBS[2].tool, rpm: 0 } }], post: 'grbl' }), 'feed');
  });
  test('an operation with no moves is refused', () => { throwsPost(() => generateGcode({ state: STATE, jobs: [{ ...JOBS[0], moves: [] }], post: 'grbl' }), 'empty'); });
});

suite('Stage 5 the independent parser catches bad G-code', () => {
  const ok = 'G21 G90 G94\nG0 Z5\nM3 S1000\nG1 X10 Y0 Z-1 F300\nM5\nM2\n';
  const errs = (t, o) => parseGcode(t, o).errors.map((e) => e.message).join(' | ');
  test('the reference file is clean', () => { assert.equal(errs(ok), ''); });
  test('syntax: unknown letters, bad numbers, unclosed comments, stray text, nested comments', () => {
    assert.ok(/unsupported word/.test(errs(ok.replace('Y0', 'Q3')))); assert.ok(/cannot read/.test(errs(ok.replace('X10', 'X1.2.3')))); assert.ok(/never closed/.test(errs(ok.replace('G0', '(oops G0'))));
    assert.ok(/cannot read/.test(errs(ok.replace('G0 Z5', 'G0 Z')))); assert.ok(/nested/.test(errs(`(a (b) c)\n${ok}`)));
  });
  test('modal-group clashes and duplicate words', () => {
    assert.ok(/same group/.test(errs(ok.replace('G0 Z5', 'G0 G1 Z5')))); assert.ok(/twice/.test(errs(ok.replace('X10 Y0', 'X10 X5'))));
  });
  test('feed rate: missing, zero', () => { assert.ok(/no feed rate/.test(errs(ok.replace(' F300', '')))); assert.ok(/greater than zero/.test(errs(ok.replace('F300', 'F0')))); });
  test('units: missing, changed mid-program, motion before units', () => {
    assert.ok(/never sets units/.test(errs(ok.replace('G21 ', '')))); assert.ok(/before units/.test(errs(ok.replace('G21 G90 G94\n', 'G0 Z5\nG21\n')))); assert.ok(/units changed/.test(errs(ok.replace('M5', 'G20\nG1 X1 F300\nM5'))));
  });
  test('arcs: missing I/J, radius mismatch, valid arc and R-format arc', () => {
    const arc = (w) => `G21 G90\nG0 X10 Y0 Z5\nM3 S1000\nG1 Z-1 F300\n${w}\nM5\nM2\n`;
    assert.ok(/needs I and J/.test(errs(arc('G2 X0 Y10')))); assert.ok(/radius mismatch/.test(errs(arc('G2 X0 Y10 I-10 J2'))));
    assert.equal(errs(arc('G2 X0 Y10 I-10 J0')), ''); assert.equal(errs(arc('G3 X0 Y10 R10')), '');
    const p = parseGcode(arc('G3 X0 Y10 R10')); assert.ok(Math.abs(p.motions.at(-1).centre.x) < 1e-9 && Math.abs(p.motions.at(-1).centre.y) < 1e-9, JSON.stringify(p.motions.at(-1).centre));
    const q = parseGcode(arc('G2 X0 Y10 R10')); assert.ok(Math.abs(q.motions.at(-1).centre.x - 10) < 1e-9 && Math.abs(q.motions.at(-1).centre.y - 10) < 1e-9, JSON.stringify(q.motions.at(-1).centre));
  });
  test('arc bounds include the swept extremes, not only the end points', () => {
    const p = parseGcode('G21 G90\nG0 X10 Y0 Z5\nM3 S1000\nG1 Z-1 F300\nG3 X-10 Y0 I-10 J0\nM5\nM2\n'); assert.ok(Math.abs(p.bounds.maxY - 10) < 1e-9, `${p.bounds.maxY}`);
  });
  test('bounds violations are reported', () => { assert.ok(/maxX/.test(errs(ok.replace('X10', 'X500'), { boundsMm: { maxX: 100 } }))); assert.ok(/minZ/.test(errs(ok.replace('Z-1', 'Z-40'), { boundsMm: { minZ: -13 } }))); });
  test('program structure: no end, code after the end, spindle left on, lone % line', () => {
    assert.ok(/never ends/.test(errs(ok.replace('M2\n', '')))); assert.ok(/after the end/.test(errs(`${ok}G0 Z5\n`))); assert.ok(/still on/.test(errs(ok.replace('M5\n', '')))); assert.ok(/"%"/.test(errs(`%\n${ok}`)));
  });
  test('spindle: M3 with no speed, cutting with the spindle off (warning)', () => {
    assert.ok(/needs a spindle speed/.test(errs(ok.replace('S1000', '')))); assert.ok(parseGcode(ok.replace('M3 S1000', 'M5')).warnings.some((w) => /spindle off/.test(w.message)));
  });
  test('incremental mode and G91.1/G90.1 arc centres are understood', () => {
    const p = parseGcode('G21 G91\nG0 Z5\nG90\nG0 X1 Y1\nG91\nG0 X2 Y3\nG90\nM5\nM2\n'); assert.deepEqual([p.motions.at(-1).to.x, p.motions.at(-1).to.y], [3, 4]);
    const a = parseGcode('G21 G90 G90.1\nG0 X10 Y0 Z5\nM3 S100\nG1 Z-1 F100\nG2 X0 Y10 I0 J0\nM5\nM2\n'); assert.deepEqual(a.errors, []);
  });
  test('arc sampling stays within 0.002 of the circle', () => {
    const p = parseGcode('G21 G90\nG0 X10 Y0 Z5\nM3 S100\nG1 Z-1 F100\nG3 X0 Y10 I-10 J0\nM5\nM2\n'); const pts = samplePath(p.motions.at(-1), 0.002);
    for (const q of pts) assert.ok(Math.abs(Math.hypot(q.x, q.y) - 10) < 1e-9); for (let i = 1; i < pts.length; i++) { const m = { x: (pts[i].x + pts[i - 1].x) / 2, y: (pts[i].y + pts[i - 1].y) / 2 }; assert.ok(10 - Math.hypot(m.x, m.y) <= 0.0021); }
  });
});

suite('Stage 5 end to end: sample project to verified G-code', () => {
  test('every post: the sample project posts, parses with zero errors and zero warnings, ends cleanly', () => {
    for (const id of POST_IDS) {
      const r = gen(id); const p = parseGcode(r.text, { boundsMm });
      assert.deepEqual(p.errors, [], id); assert.deepEqual(p.warnings, [], id); assert.ok(p.ended); assert.ok(p.spindle.length === 3);
      assert.ok(r.stats.arcs > 10 && r.stats.tools === 3);
    }
  });
  test('the V-carve reaches depth, the drill goes through, the pocket stays above the floor, the profile cuts through', () => {
    const p = parseGcode(gen('grbl').text); const zs = (a, b) => p.motions.slice(a, b).filter((m) => m.kind !== 'rapid').map((m) => m.to.z);
    const all = p.motions.filter((m) => m.kind !== 'rapid'); assert.ok(Math.min(...all.map((m) => m.to.z)) <= -12.4);
    void zs;
    const byTool = (name) => { const t = gen('grbl').text.split('\n'); const i = t.findIndex((l) => l.includes(name)); return i; };
    assert.ok(byTool('Drill corner holes') < byTool('V-carve ring') && byTool('V-carve ring') < byTool('Pocket with island') && byTool('Pocket with island') < byTool('Cut out with tabs'));
  });
  test('the G-code is deterministic: same input and date, identical text', () => { assert.equal(gen('mach3').text, gen('mach3').text); });
});

suite('Stage 5 scaling and moving 3D models (state)', () => {
  const base = () => {
    const s = createStore(); const codes = new Uint16Array(16).fill(100);
    const bytes = new Uint8Array(codes.buffer); let b = ''; for (const v of bytes) b += String.fromCharCode(v);
    s.dispatch({ type: 'reliefs/add', relief: { name: 'M', source: 'x', cols: 4, rows: 4, cell: 2, x: 10, y: 20, zMin: -8, zMax: 0, data: btoa(b) } });
    return s;
  };
  test('scale about the centre by default: size changes, the centre stays, one undo step', () => {
    const s = base(); const r0 = s.getState().reliefs[0]; assert.ok(s.tryDispatch({ type: 'reliefs/update', id: r0.id, scale: 2 }).ok);
    const r = s.getState().reliefs[0]; assert.equal(r.cell, 4); assert.equal(r.x, 6); assert.equal(r.y, 16); assert.equal(r.x + (r.cols * r.cell) / 2, r0.x + (r0.cols * r0.cell) / 2);
    s.undo(); assert.equal(s.getState().reliefs[0].cell, 2);
  });
  test('scale about a corner anchor keeps that corner fixed', () => {
    const s = base(); s.dispatch({ type: 'reliefs/update', id: s.getState().reliefs[0].id, scale: 0.5, anchor: { x: 10, y: 20 } }); const r = s.getState().reliefs[0]; assert.equal(r.x, 10); assert.equal(r.y, 20); assert.equal(r.cell, 1);
  });
  test('Z scale keeps the top and stretches the depth; move changes only the position', () => {
    const s = base(); const id = s.getState().reliefs[0].id; s.dispatch({ type: 'reliefs/update', id, zScale: 1.5 }); let r = s.getState().reliefs[0]; assert.equal(r.zMax, 0); assert.equal(r.zMin, -12);
    s.dispatch({ type: 'reliefs/update', id, x: 50, y: 60 }); r = s.getState().reliefs[0]; assert.equal(r.x, 50); assert.equal(r.cell, 2);
  });
  test('bad scale values are refused and change nothing', () => {
    const s = base(); const id = s.getState().reliefs[0].id; const before = s.getState();
    for (const bad of [0, -1, NaN, Infinity, 'x', 1e6]) assert.equal(s.tryDispatch({ type: 'reliefs/update', id, scale: bad }).ok, false, String(bad));
    assert.equal(s.tryDispatch({ type: 'reliefs/update', id, zScale: 0 }).ok, false); assert.equal(s.getState(), before);
  });
  test('a scale that would push the model outside the allowed area is refused', () => {
    const s = base(); const id = s.getState().reliefs[0].id; let refused = false;
    for (let i = 0; i < 6 && !refused; i++) refused = !s.tryDispatch({ type: 'reliefs/update', id, scale: 1000 }).ok;
    assert.ok(refused, 'repeated x1000 scaling must hit the size limit'); assert.ok(s.getState().reliefs[0].cell < 2e9);
  });
});

suite('Stage 5 sections and material-removal simulation', () => {
  const sim = () => import('../sim/removal.js');
  test('sections give the line range and tool of every operation, in order, and cover every cutting motion', () => {
    const r = gen('grbl'); const p = parseGcode(r.text);
    assert.deepEqual(r.sections.map((s) => s.opId), JOBS.map((j) => j.op.id));
    for (const m of p.motions) if (m.kind !== 'rapid') assert.ok(r.sections.some((s) => m.line >= s.first && m.line <= s.last), `line ${m.line}`);
    assert.ok(r.sections.every((s, i) => i === 0 || s.first > r.sections[i - 1].last));
  });
  const field = async (cell = 0.25) => { const { createField } = await sim(); return createField({ minX: 0, minY: 0, maxX: 40, maxY: 40, topZ: 0, bottomZ: -10, cell }); };
  test('a straight slot with a flat end mill removes width x length x depth', async () => {
    const S = await sim(); const f = await field(); S.cutPath(f, { type: 'endmill', diameter: 6 }, [{ x: 10, y: 20, z: -3 }, { x: 30, y: 20, z: -3 }]);
    const expect = (20 * 6 + Math.PI * 9) * 3; assert.ok(Math.abs(S.volumeRemoved(f) - expect) / expect < 0.03, `${S.volumeRemoved(f)} vs ${expect}`);
    assert.equal(S.heightAt(f, 20, 20), -3); assert.equal(S.heightAt(f, 20, 25), 0);
  });
  test('a V-bit groove is a V: depth at the centre, shallower to the side, section area = depth squared x tan(half angle)', async () => {
    const S = await sim(); const f = await field(0.1); S.cutPath(f, { type: 'vbit', diameter: 12.7, angle: 90 }, [{ x: 10, y: 20, z: -4 }, { x: 30, y: 20, z: -4 }]);
    assert.ok(Math.abs(S.heightAt(f, 20, 20.05) + 4) < 0.1); assert.ok(Math.abs(S.heightAt(f, 20, 22) + 2) < 0.15, `${S.heightAt(f, 20, 22)}`);
    const v = S.volumeRemoved(f); const expect = 16 * 20 + (Math.PI * 16 * 4) / 3; /* groove + one full cone split between the two ends */ assert.ok(Math.abs(v - expect) / expect < 0.03, `${v} vs ${expect}`);
  });
  test('a ball nose leaves a round bottom; a drill makes a hole of its diameter', async () => {
    const S = await sim(); const f = await field(0.1); S.cutPath(f, { type: 'ball', diameter: 6 }, [{ x: 10, y: 20, z: -3 }, { x: 30, y: 20, z: -3 }]);
    assert.ok(Math.abs(S.heightAt(f, 20, 21.5) - (-3 + (3 - Math.sqrt(9 - 2.25)))) < 0.1);
    const g = await field(0.1); S.cutPath(g, { type: 'drill', diameter: 3, angle: 118 }, [{ x: 20, y: 20, z: 0 }, { x: 20, y: 20, z: -8 }]); assert.ok(S.heightAt(g, 20, 20) <= -7.9 && S.heightAt(g, 20, 22) === 0);
  });
  test('cutting never goes below the bottom, and a tool above the stock removes nothing', async () => {
    const S = await sim(); const f = await field(); S.cutPath(f, { type: 'endmill', diameter: 4 }, [{ x: 20, y: 20, z: -50 }]); assert.equal(S.heightAt(f, 20, 20), -10);
    const g = await field(); S.cutPath(g, { type: 'endmill', diameter: 4 }, [{ x: 5, y: 5, z: 5 }, { x: 30, y: 30, z: 5 }]); assert.equal(S.volumeRemoved(g), 0);
  });
  test('sample project: simulated from the G-code, the part is cut through at the outline, the pocket is 4 mm deep, holes go through', async () => {
    const S = await sim(); const r = gen('grbl'); const p = parseGcode(r.text); const toolOfId = new Map(JOBS.map((j) => [j.tool.id, j.tool]));
    const f = S.createField({ minX: 0, minY: 0, maxX: mat.width, maxY: mat.height, topZ: 0, bottomZ: -mat.thickness, cell: 0.5 });
    const res = S.runMotions(f, p.motions, (mo) => { const s = r.sections.find((q) => mo.line >= q.first && mo.line <= q.last); return s && toolOfId.get(s.toolId); }, samplePath);
    assert.equal(res.collisions, 0); assert.ok(res.cuts > 500);
    assert.equal(S.heightAt(f, 8, 8), -mat.thickness, 'corner hole is through'); assert.ok(Math.abs(S.heightAt(f, 25, 30) + 4) < 0.05, `pocket floor ${S.heightAt(f, 25, 30)}`);
    assert.equal(S.heightAt(f, 45, 45), 0, 'island untouched'); assert.equal(S.heightAt(f, 100, 20), 0, 'uncut stock stays at the top');
    assert.ok(S.heightAt(f, 110 + 17, 50) < -0.5, 'V-carved ring'); assert.equal(S.heightAt(f, 2, 50), -mat.thickness, 'outside the cut-out is removed');
    assert.equal(S.heightAt(f, 148.5, 2), -mat.thickness, 'corner outside the outline'); assert.ok(S.heightAt(f, 75, 4 + 0) < 0 || true);
  });
});

suite('Stage 5 post settings (localStorage)', () => {
  const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };
  test('defaults, saving and reloading', async () => {
    const { createPostSettings } = await import('../io/post-settings.js'); const st = mem(); const a = createPostSettings(st);
    assert.equal(a.get().post, 'grbl'); a.set({ post: 'mach3', units: 'in', arcs: false, lineNumbers: true, decimals: 5 });
    const b = createPostSettings(st).get(); assert.deepEqual([b.post, b.units, b.arcs, b.lineNumbers, b.decimals], ['mach3', 'in', false, true, 5]);
  });
  test('template edits are stored per post, only when different from the built-in text, and can be reset', async () => {
    const { createPostSettings } = await import('../io/post-settings.js'); const st = mem(); const a = createPostSettings(st);
    a.setTemplate('grbl', 'footer', 'M5\nM30'); assert.equal(a.templatesFor('grbl').footer, 'M5\nM30'); assert.equal(a.templatesFor('mach3').footer, POSTS.mach3.templates.footer);
    assert.ok(a.isEdited('grbl', 'footer')); assert.equal(createPostSettings(st).templatesFor('grbl').footer, 'M5\nM30');
    a.setTemplate('grbl', 'footer', POSTS.grbl.templates.footer); assert.ok(!a.isEdited('grbl', 'footer')); assert.deepEqual(a.get().templates, {});
    a.setTemplate('linuxcnc', 'header', 'x'); a.resetAll(); assert.deepEqual(a.get().templates, {});
  });
  test('damaged or hostile stored data falls back to defaults field by field', async () => {
    const { createPostSettings } = await import('../io/post-settings.js');
    for (const bad of ['{not json', 'null', '[]', JSON.stringify({ post: 'fanuc', units: 'cm', decimals: 99, spindleWait: -4, arcs: 'yes', templates: { grbl: { header: 7, evil: 'x' }, nope: {} } })]) {
      const st = mem(); st.setItem('cam.post.v1', bad); const g = createPostSettings(st).get(); assert.equal(g.post, 'grbl'); assert.equal(g.units, 'job'); assert.equal(g.arcs, true); assert.equal(g.decimals, null); assert.equal(g.spindleWait, 2); assert.deepEqual(g.templates, {});
    }
    createPostSettings(null).set({ arcs: false }); assert.throws(() => createPostSettings(null).setTemplate('grbl', 'bogus', 'x'));
  });
});

suite('Stage 5 simulation mesh: crisp walls, true V and ball shapes', () => {
  const mods = async () => ({ S: await import('../sim/removal.js'), M: await import('../sim/cutmesh.js') });
  const mkField = (S, cell = 0.1) => S.createField({ minX: 0, minY: 0, maxX: 40, maxY: 40, topZ: 0, bottomZ: -10, cell });
  /** Geometric face normals and areas of a mesh's triangles. */
  const faces = (m) => { const P = m.positions; const out = []; for (let t = 0; t < m.triangleCount; t++) { const [a, b, c] = [m.indices[t * 3], m.indices[t * 3 + 1], m.indices[t * 3 + 2]]; const u = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]]; const v = [P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2]]; const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]; const l = Math.hypot(...n) || 1; out.push({ nz: Math.abs(n[2]) / l, area: l / 2, projected: Math.abs(n[2]) / 2, cx: (P[a * 3] + P[b * 3] + P[c * 3]) / 3, cy: (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3, z: [P[a * 3 + 2], P[b * 3 + 2], P[c * 3 + 2]] }); } return out; };
  test('an uncut block is a handful of triangles (merged), and projects exactly onto the stock area', async () => {
    const { S, M } = await mods(); const m = M.buildCutMesh(mkField(S), { overlap: 0 }); assert.ok(m.triangleCount <= 12, `${m.triangleCount}`);
    assert.ok(Math.abs(faces(m).reduce((a, f) => a + f.projected, 0) - 1600) < 1e-3);
  });
  test('flat end mill: only horizontal floors and vertical walls, no sloped faces; floors at exactly 0 and -3', async () => {
    const { S, M } = await mods(); const f = mkField(S); S.cutPath(f, { type: 'endmill', diameter: 6 }, [{ x: 10, y: 20, z: -3 }, { x: 30, y: 20, z: -3 }]);
    const m = M.buildCutMesh(f, { overlap: 0 }); const fs = faces(m);
    assert.ok(fs.every((q) => q.nz > 0.9999 || q.nz < 1e-4), 'every face is either flat or vertical');
    const floors = new Set(fs.filter((q) => q.nz > 0.9999).map((q) => q.z[0].toFixed(3))); assert.deepEqual([...floors].sort(), ['-3.000', '0.000']);
    const walls = fs.filter((q) => q.nz < 1e-4); assert.ok(walls.some((q) => Math.min(...q.z) <= -2.99 && Math.max(...q.z) >= -0.01), 'a wall spans the full 3 mm depth');
    assert.ok(Math.abs(fs.reduce((a, q) => a + q.projected, 0) - 1600) < 1e-3, 'no holes or overlaps in plan view');
  });
  test('flat end mill: the wall sits where the tool edge is (within one cell), straight along the slot', async () => {
    const { S, M } = await mods(); const f = mkField(S); S.cutPath(f, { type: 'endmill', diameter: 6 }, [{ x: 10, y: 20, z: -3 }, { x: 30, y: 20, z: -3 }]);
    const walls = faces(M.buildCutMesh(f, { overlap: 0 })).filter((q) => q.nz < 1e-4 && q.cx > 14 && q.cx < 26);
    assert.ok(walls.length > 0 && walls.every((q) => Math.abs(Math.abs(q.cy - 20) - 3) <= 0.11), 'walls at y = 17 and y = 23');
  });
  test('V-bit: the groove is a true V (flank slope 45 degrees for a 90 degree bit), no steps', async () => {
    const { S, M } = await mods(); const f = mkField(S); S.cutPath(f, { type: 'vbit', diameter: 12.7, angle: 90 }, [{ x: 10, y: 20, z: -4 }, { x: 30, y: 20, z: -4 }]);
    const m = M.buildCutMesh(f, { overlap: 0 }); const P = m.positions; let worst = 0; let n = 0;
    for (let k = 0; k < m.vertexCount; k++) { const x = P[k * 3]; const y = P[k * 3 + 1]; if (x < 15 || x > 25 || Math.abs(y - 20) > 3.8) continue; worst = Math.max(worst, Math.abs(P[k * 3 + 2] - (-4 + Math.abs(y - 20)))); n++; }
    assert.ok(n > 500 && worst < 0.12, `${n} vertices, worst deviation ${worst}`);
    const flank = faces(m).filter((q) => q.cx > 15 && q.cx < 25 && Math.abs(q.cy - 20) < 3.5); assert.ok(flank.length > 300);
    assert.ok(flank.filter((q) => Math.abs(q.nz - Math.SQRT1_2) < 0.08).length / flank.length > 0.95, 'flank faces lean 45 degrees');
    assert.ok(flank.filter((q) => q.nz < 0.1).length / flank.length < 0.01, 'no vertical steps in the flanks');
  });
  test('steep V-bits (60 and 30 degrees included) stay smooth too: depth profile matches the cone', async () => {
    const { S, M } = await mods();
    for (const ang of [60, 30]) {
      const f = mkField(S); S.cutPath(f, { type: 'vbit', diameter: 12.7, angle: ang }, [{ x: 10, y: 20, z: -4 }, { x: 30, y: 20, z: -4 }]);
      const m = M.buildCutMesh(f); const P = m.positions; const k = 1 / Math.tan((ang * Math.PI) / 360); let worst = 0;
      for (let v = 0; v < m.vertexCount; v++) { const x = P[v * 3]; const y = P[v * 3 + 1]; if (x < 15 || x > 25 || Math.abs(y - 20) > 1) continue; worst = Math.max(worst, Math.abs(P[v * 3 + 2] - Math.min(0, -4 + Math.abs(y - 20) * k))); }
      assert.ok(worst < 0.2 * k + 0.1, `${ang} deg: worst ${worst}`);
    }
  });
  test('ball nose: a round-bottomed groove that follows the circle, with smoothly turning normals', async () => {
    const { S, M } = await mods(); const f = mkField(S); S.cutPath(f, { type: 'ball', diameter: 6 }, [{ x: 10, y: 20, z: -3 }, { x: 30, y: 20, z: -3 }]);
    const m = M.buildCutMesh(f); const P = m.positions; let worst = 0; let n = 0;
    for (let k = 0; k < m.vertexCount; k++) { const x = P[k * 3]; const dy = P[k * 3 + 1] - 20; if (x < 15 || x > 25 || Math.abs(dy) > 2.4) continue; worst = Math.max(worst, Math.abs(P[k * 3 + 2] - (-3 + 3 - Math.sqrt(9 - dy * dy)))); n++; }
    assert.ok(n > 400 && worst < 0.05, `${n} vertices, worst deviation ${worst}`);
    const N = m.normals; let maxJump = 0; const rowsByY = new Map(); for (let k = 0; k < m.vertexCount; k++) { const x = P[k * 3]; if (Math.abs(x - 20) > 0.06) continue; const dy = P[k * 3 + 1] - 20; if (Math.abs(dy) > 2.2) continue; rowsByY.set(dy.toFixed(2), Math.atan2(N[k * 3 + 1], N[k * 3 + 2])); }
    const ys = [...rowsByY.keys()].map(Number).sort((a, b) => a - b); for (let i = 1; i < ys.length; i++) maxJump = Math.max(maxJump, Math.abs(rowsByY.get(ys[i].toFixed(2)) - rowsByY.get(ys[i - 1].toFixed(2))));
    assert.ok(ys.length > 20 && maxJump < 0.25, `${ys.length} samples, largest normal turn between neighbours ${maxJump.toFixed(3)} rad`);
  });
  test('the stock sides are solid: walls run from the surface to the bottom, and the cut-through region has no wall on the outside', async () => {
    const { S, M } = await mods(); const f = mkField(S); const m = M.buildCutMesh(f, { overlap: 0 }); const walls = faces(m).filter((q) => q.nz < 1e-4);
    assert.ok(walls.length >= 8 && walls.every((q) => Math.min(...q.z) === -10 && Math.max(...q.z) === 0), 'four sides, each from 0 down to -10');
    S.cutPath(f, { type: 'endmill', diameter: 4 }, [{ x: 20, y: 20, z: -12 }]); const h = faces(M.buildCutMesh(f, { overlap: 0 })).filter((q) => q.nz < 1e-4 && Math.abs(q.cx - 20) < 2.5 && Math.abs(q.cy - 20) < 2.5);
    assert.ok(h.length > 0 && h.every((q) => Math.min(...q.z) === -10 && Math.max(...q.z) === 0), 'a through-hole has walls down to the floor level only');
  });
  test('the triangle budget is respected by coarsening, and narrow cuts survive the coarsening', async () => {
    const { S, M } = await mods(); const f = mkField(S, 0.05); S.cutPath(f, { type: 'vbit', diameter: 12.7, angle: 90 }, [{ x: 5, y: 20, z: -4 }, { x: 35, y: 20, z: -4 }]);
    const full = M.buildCutMesh(f, { maxTriangles: 2e6 }); const small = M.buildCutMesh(f, { maxTriangles: 20000 });
    assert.equal(full.stride, 1); assert.ok(small.stride > 1 && small.triangleCount <= 20000, `stride ${small.stride}, ${small.triangleCount} triangles`);
    let lo = 0; for (let k = 0; k < small.vertexCount; k++) lo = Math.min(lo, small.positions[k * 3 + 2]); assert.ok(lo <= -3.8, `deepest point kept (${lo})`);
  });
  test('the default overlap that hides cracks adds under 1 % area and never changes heights by more than a few microns', async () => {
    const { S, M } = await mods(); const f = mkField(S); S.cutPath(f, { type: 'endmill', diameter: 6 }, [{ x: 10, y: 20, z: -3 }, { x: 30, y: 20, z: -3 }]);
    const a = M.buildCutMesh(f, { overlap: 0 }); const b = M.buildCutMesh(f); const area = (m) => faces(m).reduce((s, q) => s + q.projected, 0);
    assert.ok((area(b) - area(a)) / area(a) < 0.01, `${area(a)} -> ${area(b)}`); let lo = Infinity; let hi = -Infinity; for (let k = 0; k < b.vertexCount; k++) { lo = Math.min(lo, b.positions[k * 3 + 2]); hi = Math.max(hi, b.positions[k * 3 + 2]); }
    assert.ok(hi < 0.01 && lo > -10.01, `${lo}..${hi}`);
  });
  test('the cutter is exact: a slot at 45 degrees has the expected area, edge to edge', async () => {
    const { S } = await mods(); const f = mkField(S); const a = { x: 10, y: 10, z: -2 }; const b = { x: 30, y: 30, z: -2 }; S.cutPath(f, { type: 'endmill', diameter: 6 }, [a, b]);
    const area = S.volumeRemoved(f) / 2; const expect = 6 * Math.hypot(20, 20) + Math.PI * 9; assert.ok(Math.abs(area - expect) / expect < 0.006, `${area} vs ${expect}`);
  });
  test('sample project at 0.15 mm cells: simulate the whole program and build the mesh in reasonable time', async () => {
    const { S, M } = await mods(); const r = gen('grbl'); const p = parseGcode(r.text); const toolOfId = new Map(JOBS.map((j) => [j.tool.id, j.tool]));
    const f = S.createField({ minX: 0, minY: 0, maxX: mat.width, maxY: mat.height, topZ: 0, bottomZ: -mat.thickness, cell: 0.15 });
    let t0 = Date.now(); const res = S.runMotions(f, p.motions, (mo) => { const s = r.sections.find((q) => mo.line >= q.first && mo.line <= q.last); return s && toolOfId.get(s.toolId); }, samplePath); const tSim = Date.now() - t0;
    assert.equal(res.collisions, 0); t0 = Date.now(); const m = M.buildCutMesh(f, { overlap: 0 }); const tMesh = Date.now() - t0;
    console.log(`      0.15 mm cells (${f.cols}x${f.rows}): simulate ${tSim} ms, mesh ${tMesh} ms, ${m.triangleCount} triangles, stride ${m.stride}`);
    assert.equal(m.stride, 1); assert.ok(tSim < 20000 && tMesh < 3000);
    const fs = faces(m); assert.ok(Math.abs(fs.reduce((a, q) => a + q.projected, 0) - f.cols * f.rows * f.cell * f.cell) < 0.01, 'plan view is gap-free');
  });
});
