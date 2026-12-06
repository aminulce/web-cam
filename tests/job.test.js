import { suite, test, assert } from './harness.js';
import {
  defaultJob, validateJob, sanitizeJob, parseNumberInput, convertJobUnits, convertLength,
  materialBounds, materialZRange, ValidationError, LIMITS, ZERO_POSITIONS,
} from '../state/job.js';

const withMat = (patch) => ({ ...defaultJob(), material: { ...defaultJob().material, ...patch } });
const fields = (job) => validateJob(job).errors.map((e) => e.field);

suite('job: validation', () => {
  test('defaults are valid in both unit systems', () => {
    assert.ok(validateJob(defaultJob('mm')).ok);
    assert.ok(validateJob(defaultJob('in')).ok);
  });
  test('NaN, Infinity, negatives, zero, strings, null and undefined are rejected for every numeric field', () => {
    const bad = [NaN, Infinity, -Infinity, -1, -0.0001, -0, 0, '5', null, undefined, {}, [], true];
    for (const v of bad) {
      for (const f of ['width', 'height', 'thickness']) {
        assert.ok(fields(withMat({ [f]: v })).includes(`material.${f}`), `${f}=${String(v)}`);
      }
      assert.ok(fields({ ...defaultJob(), safeZ: v }).includes('safeZ'), `safeZ=${String(v)}`);
    }
  });
  test('error messages say why', () => {
    const msg = (job, field) => validateJob(job).errors.find((e) => e.field === field).message;
    assert.equal(msg(withMat({ width: NaN }), 'material.width'), 'must not be NaN');
    assert.equal(msg(withMat({ width: -5 }), 'material.width'), 'must not be negative');
    assert.equal(msg(withMat({ width: 0 }), 'material.width'), 'must be greater than zero');
    assert.equal(msg(withMat({ width: Infinity }), 'material.width'), 'must be finite');
    assert.equal(msg(withMat({ width: '5' }), 'material.width'), 'must be a number');
  });
  test('upper limits per unit', () => {
    assert.ok(fields(withMat({ width: LIMITS.mm.width + 1 })).includes('material.width'));
    assert.ok(validateJob(withMat({ width: LIMITS.mm.width })).ok);
    const inch = { ...defaultJob('in') };
    assert.ok(fields({ ...inch, material: { ...inch.material, width: 401 } }).includes('material.width'));
  });
  test('enums: units, zeroPosition, zZero', () => {
    assert.ok(fields({ ...defaultJob(), units: 'cm' }).includes('units'));
    assert.ok(fields({ ...defaultJob(), units: undefined }).includes('units'));
    assert.ok(fields({ ...defaultJob(), zeroPosition: 'middle' }).includes('zeroPosition'));
    assert.ok(fields({ ...defaultJob(), zZero: 'top' }).includes('zZero'));
    for (const z of ZERO_POSITIONS) assert.ok(validateJob({ ...defaultJob(), zeroPosition: z }).ok, z);
  });
  test('safe Z must clear the material when Z zero is the machine bed', () => {
    const j = { ...defaultJob(), zZero: 'machine-bed' }; // thickness 19, safeZ 10
    assert.ok(fields(j).includes('safeZ'));
    assert.ok(validateJob({ ...j, safeZ: 19.0001 }).ok);
    assert.ok(!validateJob({ ...j, safeZ: 19 }).ok);
    assert.ok(validateJob({ ...defaultJob(), safeZ: 0.5 }).ok); // fine with Z zero on the surface
  });
  test('non-object jobs never throw, they report', () => {
    for (const bad of [null, undefined, 5, 'x', [], () => {}]) assert.ok(!validateJob(bad).ok);
    assert.ok(!validateJob({ ...defaultJob(), material: null }).ok);
    assert.ok(!validateJob({ ...defaultJob(), material: [] }).ok);
  });
  test('sanitizeJob returns a frozen clean copy, drops unknown keys, normalises -0 safe values', () => {
    const j = sanitizeJob({ ...defaultJob(), extra: 1, material: { ...defaultJob().material, junk: 2 } });
    assert.ok(Object.isFrozen(j) && Object.isFrozen(j.material));
    assert.equal('extra' in j, false);
    assert.equal('junk' in j.material, false);
    const err = assert.throws(() => sanitizeJob(withMat({ width: -1, height: NaN })), ValidationError);
    assert.equal(err.errors.length, 2);
  });
});

suite('job: text input parsing', () => {
  test('accepts plain positive decimals', () => {
    for (const [s, v] of [['600', 600], [' 12.5 ', 12.5], ['.5', 0.5], ['3.', 3], ['+4', 4], ['0.001', 0.001]]) {
      assert.deepEqual(parseNumberInput(s), { ok: true, value: v }, s);
    }
  });
  test('rejects empty, junk, NaN, Infinity, exponents, negatives, thousands separators, units suffix', () => {
    for (const s of ['', '   ', 'abc', 'NaN', 'Infinity', '-Infinity', '1e5', '1,5', '1 000', '12mm', '--1', '1.2.3', '0x10', '.', '+']) {
      assert.equal(parseNumberInput(s).ok, false, JSON.stringify(s));
    }
    assert.equal(parseNumberInput('-5').error, 'must not be negative');
    assert.equal(parseNumberInput('-0').error, 'must be greater than zero');
    assert.equal(parseNumberInput(5).ok, false);
    assert.equal(parseNumberInput(null).ok, false);
  });
  test('huge digit strings do not become Infinity silently', () => {
    assert.equal(parseNumberInput('9'.repeat(400)).ok, false);
  });
});

suite('job: units and geometry of the setup', () => {
  test('mm -> in -> mm round-trips exactly for typical values', () => {
    for (const v of [600, 400, 19, 10, 0.5, 12.7, 1219.2, 0.123456]) {
      assert.equal(convertLength(convertLength(v, 'mm', 'in'), 'in', 'mm'), v, String(v));
    }
    for (const v of [24, 0.75, 0.0625, 4.5, 0.001]) {
      assert.equal(convertLength(convertLength(v, 'in', 'mm'), 'mm', 'in'), v, String(v));
    }
  });
  test('convertJobUnits converts every length and preserves enums', () => {
    const j = convertJobUnits(defaultJob('mm'), 'in');
    assert.equal(j.units, 'in');
    assert.equal(j.material.thickness, 0.7480314961);
    assert.equal(j.zeroPosition, 'bottom-left');
    assert.ok(validateJob(j).ok);
    assert.throws(() => convertJobUnits(defaultJob(), 'cm'), ValidationError);
  });
  test('material bounds for every zero position', () => {
    const j = (zeroPosition) => ({ ...defaultJob(), material: { width: 600, height: 400, thickness: 19 }, zeroPosition });
    assert.deepEqual(materialBounds(j('bottom-left')), { minX: 0, minY: 0, maxX: 600, maxY: 400 });
    assert.deepEqual(materialBounds(j('bottom-right')), { minX: -600, minY: 0, maxX: 0, maxY: 400 });
    assert.deepEqual(materialBounds(j('top-left')), { minX: 0, minY: -400, maxX: 600, maxY: 0 });
    assert.deepEqual(materialBounds(j('top-right')), { minX: -600, minY: -400, maxX: 0, maxY: 0 });
    assert.deepEqual(materialBounds(j('center')), { minX: -300, minY: -200, maxX: 300, maxY: 200 });
  });
  test('material Z range for both Z zero choices', () => {
    assert.deepEqual(materialZRange({ ...defaultJob(), zZero: 'material-top' }), { minZ: -19, maxZ: 0 });
    assert.deepEqual(materialZRange({ ...defaultJob(), zZero: 'machine-bed' }), { minZ: 0, maxZ: 19 });
  });
});
