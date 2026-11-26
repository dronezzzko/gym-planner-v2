import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import * as grid from '../../engine/load/grid.mjs';

const {
  gridFor, toC, fromC, kgToC, cToKg, floorG, ceilG, upG, belowG, aboveG, nearestNotAbove, tolG,
  effectiveC, harderG, easierG, scaleLoad, isOnGrid, displayLoad, hevyShows,
} = grid;

const EXPORTS = [
  'gridFor', 'toC', 'fromC', 'kgToC', 'cToKg', 'floorG', 'ceilG', 'upG', 'belowG', 'aboveG', 'nearestNotAbove',
  'tolG', 'effectiveC', 'harderG', 'easierG', 'scaleLoad', 'isOnGrid', 'displayLoad', 'hevyShows',
];

const LB_PER_KG = 2.20462;
const LB_TO_KG_FACTOR = 0.45359237;

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const multiples = (first, step, last) =>
  Array.from({ length: Math.round((last - first) / step) + 1 }, (_, i) => first + i * step);

const is = (actual, expected, message) => assert.equal(actual === 0 ? 0 : actual, expected, message);

function makeRules(values) {
  const frozen = deepFreeze({ ...values });
  return Object.freeze({
    version: 'grid-test',
    hash: 'sha256:grid-test',
    get(key) {
      if (!Object.hasOwn(frozen, key)) throw new Error(`rules stub: unexpected key ${key}`);
      return frozen[key];
    },
    meta(key) {
      if (!Object.hasOwn(frozen, key)) throw new Error(`rules stub: unexpected key ${key}`);
      return { kind: key === 'startingLoad.lbPerKg' ? 'platform' : 'engineering' };
    },
  });
}

// DESIGN 6b `startingLoad.defaultGrids`: [STR 3.1] plus the `plate_held` row of [TAX 2.3], in display units.
const DEFAULT_GRIDS = deepFreeze({
  barbell: { kg: { min: 20, step: 2.5 }, lb: { min: 45, step: 5 } },
  ez_bar: { kg: { min: 10, step: 2.5 }, lb: { min: 25, step: 5 } },
  plate_loaded: { kg: { min: 0, step: 2.5 }, lb: { min: 0, step: 5 } },
  dumbbell: { kg: multiples(2.5, 2.5, 50), lb: multiples(5, 5, 120) },
  kettlebell: { kg: [4, 6, 8, 12, 16, 20, 24, 28, 32], lb: [10, 15, 20, 25, 30, 35, 40, 45, 50, 53, 62, 70] },
  machine: { kg: { min: 5, step: 5 }, lb: { min: 10, step: 10 } },
  added_load: { kg: { min: 0, step: 1.25 }, lb: { min: 0, step: 2.5 } },
  assistance: { kg: { min: 0, step: 5 }, lb: { min: 0, step: 10 } },
  plate_held: { kg: [1.25, 2.5, 5, 10, 15, 20, 25], lb: [2.5, 5, 10, 25, 35, 45] },
});

const RULE_VALUES = { 'startingLoad.lbPerKg': LB_PER_KG, 'startingLoad.defaultGrids': DEFAULT_GRIDS };
const R = makeRules(RULE_VALUES);
const R_DUMBBELL_RANGE = makeRules({
  ...RULE_VALUES,
  'startingLoad.defaultGrids': {
    ...DEFAULT_GRIDS,
    dumbbell: { kg: { min: 2.5, step: 2.5, max: 50 }, lb: { min: 5, step: 5, max: 120 } },
  },
});
const R_TUNED = makeRules({
  'startingLoad.lbPerKg': 2,
  'startingLoad.defaultGrids': { ...DEFAULT_GRIDS, barbell: { kg: { min: 15, step: 1 }, lb: { min: 35, step: 2.5 } }, dumbbell: { kg: [3, 6, 9], lb: [8, 16] } },
});

const linear = (unit, base, step, max = null) => deepFreeze({ kind: 'linear', unit, base, step, max });
const list = (unit, loads) => deepFreeze({ kind: 'list', unit, loads });

// [PRO 6] grids in C: BAR, STACK, DB, LBDB, ASSIST and BELT; the rest are default or answered grids in C.
const BAR = linear('kg', 2000, 250);
const BAR_NO_MAX_KEY = deepFreeze({ kind: 'linear', unit: 'kg', base: 2000, step: 250 });
const BAR_LB = linear('lb', 4500, 500);
const FINE_BAR = linear('kg', 2000, 100);
const STACK = linear('kg', 500, 500, 10000);
const STACK_DEFAULT = linear('kg', 500, 500);
const DB = list('kg', multiples(200, 200, 3000));
const DB_DEFAULT = list('kg', multiples(250, 250, 5000));
const DB_LB_DEFAULT = list('lb', multiples(500, 500, 12000));
const LBDB = list('lb', multiples(500, 500, 10000));
const LB_DB_2_5 = list('lb', multiples(500, 250, 2500));
const ASSIST = linear('kg', 0, 500, 5000);
const ASSIST_LB = linear('lb', 0, 1000);
const BELT = linear('kg', 0, 250, 4000);
const KB_KG = list('kg', [400, 600, 800, 1200, 1600, 2000, 2400, 2800, 3200]);
const KB_LB = list('lb', [1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5300, 6200, 7000]);
const PLATE_HELD_KG = list('kg', [125, 250, 500, 1000, 1500, 2000, 2500]);
const USER_DB = list('kg', [200, 400, 600, 800, 1000, 1250, 1500, 1750, 2000]);

function assertGrid(g, unit, spec, label) {
  assert.ok(g !== null && typeof g === 'object', `${label}: expected a grid, got ${g}`);
  assert.equal(g.kind, spec[0], `${label}: kind`);
  assert.equal(g.unit, unit, `${label}: unit`);
  if (spec[0] === 'linear') {
    assert.equal(g.base, spec[1], `${label}: base`);
    assert.equal(g.step, spec[2], `${label}: step`);
    assert.equal(g.max ?? null, spec[3], `${label}: max`);
  } else {
    assert.deepEqual([...g.loads], spec[1], `${label}: loads`);
  }
}

function assertLoads(g, unit, loads, label) {
  assert.ok(g !== null && typeof g === 'object', `${label}: expected a grid, got ${g}`);
  assertStoredGridShape(g, label);
  if (g.kind === 'list') {
    assert.equal(g.unit, unit, `${label}: unit`);
    assert.deepEqual([...g.loads], loads, `${label}: loads`);
  } else {
    assertGrid(g, unit, ['linear', loads[0], loads[1] - loads[0], loads[loads.length - 1]], label);
  }
}

function assertGridInvalid(err, label) {
  assert.equal(err?.code, 'GRID_INVALID', `${label}: threw ${err?.code}: ${err?.message}`);
  assert.equal(err.name, 'EngineError', `${label}: GRID_INVALID must be an EngineError (DESIGN 4 conventions)`);
  assert.ok(typeof err.message === 'string' && err.message.length > 0, `${label}: the error needs a message`);
}

function expectGridInvalid(call, label) {
  let value;
  try {
    value = call();
  } catch (err) {
    assertGridInvalid(err, label);
    return;
  }
  assert.fail(`${label}: returned ${JSON.stringify(value)} instead of throwing GRID_INVALID`);
}

function attempt(call) {
  try {
    return call();
  } catch (err) {
    return `threw ${err?.name} ${err?.code ?? ''}: ${err?.message}`;
  }
}

function assertStoredGridShape(g, label) {
  const allowed = g.kind === 'linear' ? ['kind', 'unit', 'base', 'step', 'max'] : ['kind', 'unit', 'loads'];
  for (const key of Object.keys(g)) assert.ok(allowed.includes(key), `${label}: unexpected key ${key}`);
  assert.ok(['kg', 'lb'].includes(g.unit), `${label}: unit ${g.unit}`);
  if (g.kind === 'linear') {
    assert.ok(Number.isInteger(g.base) && g.base >= 0, `${label}: base ${g.base}`);
    assert.ok(Number.isInteger(g.step) && g.step >= 1, `${label}: step ${g.step}`);
    assert.ok(g.max === undefined || g.max === null || (Number.isInteger(g.max) && g.max >= g.base), `${label}: max`);
  } else {
    assert.equal(g.kind, 'list', `${label}: kind`);
    assert.ok(g.loads.length >= 1, `${label}: loads empty`);
    for (const [i, v] of g.loads.entries()) {
      assert.ok(Number.isInteger(v) && v >= 0, `${label}: load ${v}`);
      if (i > 0) assert.ok(v > g.loads[i - 1], `${label}: loads not strictly ascending at ${i}`);
    }
  }
}

function loadsOf(g, top) {
  if (g.kind === 'list') return [...g.loads].sort((a, b) => a - b);
  const out = [];
  for (let v = g.base; v <= (g.max ?? top); v += g.step) out.push(v);
  return out;
}
const refFloor = (loads, x) => { let r = null; for (const v of loads) if (v <= x) r = v; return r; };
const refCeil = (loads, x) => { for (const v of loads) if (v >= x) return v; return null; };
const refBelow = (loads, x) => { let r = null; for (const v of loads) if (v < x) r = v; return r; };
const refAbove = (loads, x) => { for (const v of loads) if (v > x) return v; return null; };
function refUp(loads, x, k) {
  const f = refFloor(loads, x);
  return f === null ? undefined : (loads[loads.indexOf(f) + k] ?? null);
}
function refNearestNotAbove(loads, x, cap) {
  const candidates = [];
  const f = refFloor(loads, x);
  const a = refAbove(loads, x);
  if (f !== null) candidates.push(f);
  if (a !== null && a <= cap) candidates.push(a);
  if (candidates.length === 0) return null;
  candidates.sort((p, q) => Math.abs(p - x) - Math.abs(q - x) || p - q);
  return candidates[0];
}
function refTol(loads) {
  let gap = Infinity;
  for (let i = 1; i < loads.length; i++) gap = Math.min(gap, loads[i] - loads[i - 1]);
  return gap / 2;
}

// Scaled targets are compared as integers scaled by 10000, so the reference has no rounding of its own.
function refScaleWeight(loads, L, bp, mode) {
  const t = L * bp;
  let lo = null;
  let hi = null;
  for (const v of loads) { if (v * 10000 <= t) lo = v; else if (hi === null) hi = v; }
  if (mode === 'easier') return lo;
  const candidates = [lo, hi !== null && hi <= L ? hi : null].filter((v) => v !== null);
  if (candidates.length === 0) return null;
  candidates.sort((p, q) => Math.abs(p * 10000 - t) - Math.abs(q * 10000 - t) || p - q);
  return candidates[0];
}
function refScaleWeighted(loads, L, bp, mode, bw) {
  const t = Math.max(0, (bw + L) * bp - bw * 10000);
  let lo = null;
  let hi = null;
  for (const v of loads) { if (v * 10000 <= t) lo = v; else if (hi === null) hi = v; }
  if (mode === 'easier') return lo;
  const candidates = [lo, hi !== null && hi <= L ? hi : null].filter((v) => v !== null);
  if (candidates.length === 0) return null;
  candidates.sort((p, q) => Math.abs(p * 10000 - t) - Math.abs(q * 10000 - t) || p - q);
  return candidates[0];
}
function refScaleAssisted(loads, L, bp, mode, bw) {
  const t = bw * 10000 - (bw - L) * bp;
  let up = null;
  let down = null;
  for (const v of loads) { if (v * 10000 >= t) { if (up === null) up = v; } else down = v; }
  if (mode === 'easier') return up;
  const candidates = [up, down !== null && down >= L ? down : null].filter((v) => v !== null);
  if (candidates.length === 0) return null;
  candidates.sort((p, q) => Math.abs(p * 10000 - t) - Math.abs(q * 10000 - t) || q - p);
  return candidates[0];
}

function expectAll(rows, label) {
  const bad = rows.filter((row) => row.got !== row.want);
  assert.deepEqual(bad.slice(0, 12), [], `${label}: ${bad.length} of ${rows.length} cases differ (first 12 shown)`);
}

const GRID_MODULE_URL = new URL('../../engine/load/grid.mjs', import.meta.url).href;
const ISOLATED_CALL = `
const { parentPort, workerData } = require('node:worker_threads');
import(workerData.url).then(
  (grid) => {
    try {
      const value = new Function('grid', workerData.body)(grid);
      parentPort.postMessage({ threw: false, value: typeof value === 'number' ? String(value) : JSON.stringify(value) });
    } catch (err) {
      parentPort.postMessage({ threw: true, code: err && err.code, name: err && err.name, message: String(err && err.message) });
    }
  },
  (err) => parentPort.postMessage({ threw: true, code: 'IMPORT_FAILED', message: String(err) }),
);`;

// A malformed grid can send a loop-based helper into an endless loop, so those calls run in a worker with a deadline.
function callIsolated(body, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const worker = new Worker(ISOLATED_CALL, { eval: true, workerData: { url: GRID_MODULE_URL, body } });
    const timer = setTimeout(() => { void worker.terminate(); resolve({ hung: true }); }, timeoutMs);
    worker.once('message', (msg) => { clearTimeout(timer); void worker.terminate(); resolve(msg); });
    worker.once('error', (err) => { clearTimeout(timer); resolve({ threw: true, code: 'WORKER_ERROR', message: String(err) }); });
  });
}

async function expectGridInvalidIsolated(body, label) {
  const result = await callIsolated(body);
  assert.ok(!result.hung, `${label}: no result within 3 s (endless loop)`);
  assert.equal(result.threw, true, `${label}: returned ${result.value} instead of throwing GRID_INVALID`);
  assertGridInvalid(result, label);
}

const isolatedRules = (values) => `const values = ${JSON.stringify(values)};
const R = { version: 't', hash: 't', get(k) { if (!(k in values)) throw new Error('rules stub: unexpected key ' + k); return values[k]; }, meta() { return {}; } };`;

function expectGridForInvalidIsolated(label, loadClass, unit, answers, ruleValues = RULE_VALUES) {
  const answersSource = answers === undefined ? 'undefined' : `Object.freeze(${JSON.stringify(answers)})`;
  return expectGridInvalidIsolated(
    `${isolatedRules(ruleValues)} return grid.gridFor(${JSON.stringify(loadClass)}, ${JSON.stringify(unit)}, ${answersSource}, R);`,
    label,
  );
}

describe('exports (DESIGN 4.7)', () => {
  for (const name of EXPORTS) {
    test(`${name} is an exported function`, () => {
      assert.equal(typeof grid[name], 'function', `${name} is missing from engine/load/grid.mjs`);
    });
  }
});

describe('toC and fromC', () => {
  test('DESIGN 1 and [PRO 2.1]: 62.5 kg is 6250 C and 135 lb is 13500 C', () => {
    is(toC(62.5), 6250);
    is(toC(135), 13500);
    is(fromC(6250), 62.5);
    is(fromC(13500), 135);
  });

  test('toC is Math.round(value x 100)', () => {
    for (const [value, c] of [[0, 0], [1.25, 125], [0.1 + 0.2, 30], [53, 5300], [0.01, 1], [71.7844, 7178], [22.499999999, 2250], [187.5, 18750]]) {
      is(toC(value), c, `toC(${value})`);
    }
  });

  test('fromC is c / 100', () => {
    for (const [c, value] of [[0, 0], [1, 0.01], [125, 1.25], [5300, 53], [18750, 187.5], [7000, 70]]) {
      is(fromC(c), value, `fromC(${c})`);
    }
  });

  test('toC(fromC(c)) returns c for every integer c from 0 to 200000', () => {
    const rows = [];
    for (let c = 0; c <= 200000; c++) rows.push({ c, got: toC(fromC(c)), want: c });
    expectAll(rows, 'toC(fromC(c))');
  });
});

describe('kgToC and cToKg (DESIGN 4.7, 8.4; H-LM-2)', () => {
  test('kg: cToKg is c / 100 and kgToC is Math.round(kg x 100)', () => {
    for (const [c, kg] of [[7000, 70], [2250, 22.5], [14250, 142.5], [125, 1.25], [0, 0]]) {
      is(cToKg(c, 'kg', R), kg, `cToKg(${c}, kg)`);
      is(kgToC(kg, 'kg', R), c, `kgToC(${kg}, kg)`);
    }
    is(kgToC(22.499999999, 'kg', R), 2250);
    is(kgToC(24.947610018960187, 'kg', R), 2495);
  });

  test('[STR 6.1] pounds are stored as (C / 100) / 2.20462, unrounded', () => {
    const table = [
      [18500, 83.91468824559335], [18750, 85.04867051918245], [5500, 24.947610018960187],
      [11000, 49.895220037920375], [1500, 6.8038936415345965], [7000, 31.75150366049478],
    ];
    for (const [c, weightKg] of table) is(cToKg(c, 'lb', R), weightKg, `cToKg(${c}, lb)`);
  });

  test('[PRO E14] 24.947610018960187 kg reads back as 5500 C (55 lb); 60 lb is sent as 27.215574566138386 kg', () => {
    is(kgToC(24.947610018960187, 'lb', R), 5500);
    is(cToKg(6000, 'lb', R), 27.215574566138386);
    is(kgToC(27.215574566138386, 'lb', R), 6000);
    is(kgToC(60 * LB_TO_KG_FACTOR, 'lb', R), 6000);
  });

  test('R-07-107: 135 lb is sent as an unrounded kg value', () => {
    const weightKg = cToKg(13500, 'lb', R);
    is(weightKg, 135 / LB_PER_KG);
    assert.notEqual(weightKg, Math.round(weightKg * 100) / 100, 'the kg value must not be rounded to two decimals');
    is(hevyShows(weightKg, 'lb', R), 135);
    is(kgToC(weightKg, 'lb', R), 13500);
  });

  test('[DESIGN 8.4] pounds stored to two kilogram decimals read back within tolG of the pound load', () => {
    for (const [weightKg, intended] of [[27.22, 6000], [24.95, 5500], [29.48, 6500]]) {
      const c = kgToC(weightKg, 'lb', R);
      assert.notEqual(c, intended, `${weightKg} kg is not exactly ${intended} C`);
      assert.ok(Math.abs(c - intended) <= tolG(LBDB), `${weightKg} kg -> ${c} C, more than tolG from ${intended}`);
    }
    is(kgToC(27.22, 'lb', R), 6001);
  });

  test('the pound factor comes from the rules file (startingLoad.lbPerKg), not from code', () => {
    is(cToKg(22000, 'lb', R_TUNED), 110);
    is(kgToC(110, 'lb', R_TUNED), 22000);
    is(cToKg(7000, 'kg', R_TUNED), 70);
  });
});

describe('hevyShows (DESIGN 4.7)', () => {
  test('[STR 6.1] the "Hevy shows" column for every pound row', () => {
    const table = [
      [83.91468824559335, 185], [85.04867051918245, 187.5], [24.947610018960187, 55],
      [49.895220037920375, 110], [6.8038936415345965, 15], [31.75150366049478, 70],
    ];
    for (const [weightKg, shown] of table) is(hevyShows(weightKg, 'lb', R), shown, `hevyShows(${weightKg}, lb)`);
  });

  test('kg values are shown as stored', () => {
    for (const weightKg of [70, 22.5, 12, 142.5, 30, 24.947610018960187]) is(hevyShows(weightKg, 'kg', R), weightKg);
  });

  test('PLATFORM-FACTS pound conversion: 61.2349699 and 61.2350428 kg both show 135 lb', () => {
    is(hevyShows(61.2349699, 'lb', R), 135);
    is(hevyShows(61.2350428, 'lb', R), 135);
    is(hevyShows(135 / LB_PER_KG, 'lb', R), 135);
    is(hevyShows(135 * LB_TO_KG_FACTOR, 'lb', R), 135);
  });

  test('[STR E3] and [PRO E14]: 55 lb and 60 lb stored with either factor show whole pounds', () => {
    is(hevyShows(55 * LB_TO_KG_FACTOR, 'lb', R), 55);
    is(hevyShows(27.2155422, 'lb', R), 60);
    is(hevyShows(27.215574566138386, 'lb', R), 60);
  });

  test('R-11-064: a 60 kg load shows as 132.28 lb and is off a 5-lb grid; 134.7 lb is off it too', () => {
    is(hevyShows(60, 'lb', R), 132.28);
    is(kgToC(60, 'lb', R), 13228);
    assert.equal(isOnGrid(BAR_LB, kgToC(60, 'lb', R)), false);
    is(hevyShows(134.7 / LB_PER_KG, 'lb', R), 134.7);
    assert.equal(isOnGrid(BAR_LB, kgToC(134.7 / LB_PER_KG, 'lb', R)), false);
    assert.equal(isOnGrid(BAR_LB, kgToC(cToKg(13500, 'lb', R), 'lb', R)), true);
  });

  test('the display factor comes from the rules file', () => {
    is(hevyShows(110, 'lb', R_TUNED), 220);
  });
});

describe('both pound factors over 0 to 1,500 lb in 0.25-lb steps ([STR 6.1], [PRO E14], R-07-106)', () => {
  test('lb / 2.20462: cToKg is exactly lb / 2.20462, Hevy shows lb, and kgToC returns C', () => {
    const stored = [];
    const shown = [];
    const back = [];
    for (let i = 0; i <= 6000; i++) {
      const lb = i / 4;
      const c = i * 25;
      const weightKg = cToKg(c, 'lb', R);
      stored.push({ c, got: weightKg, want: lb / LB_PER_KG });
      shown.push({ c, got: hevyShows(weightKg, 'lb', R), want: lb });
      back.push({ c, got: kgToC(weightKg, 'lb', R), want: c });
    }
    expectAll(stored, 'cToKg');
    expectAll(shown, 'hevyShows');
    expectAll(back, 'kgToC(cToKg(c))');
  });

  test('lb x 0.45359237: Hevy shows lb and kgToC returns C', () => {
    const shown = [];
    const back = [];
    for (let i = 0; i <= 6000; i++) {
      const lb = i / 4;
      const weightKg = lb * LB_TO_KG_FACTOR;
      shown.push({ lb, got: hevyShows(weightKg, 'lb', R), want: lb });
      back.push({ lb, got: kgToC(weightKg, 'lb', R), want: i * 25 });
    }
    expectAll(shown, 'hevyShows');
    expectAll(back, 'kgToC');
  });

  test('kg: kgToC(cToKg(c)) returns c from 0 to 1,500 kg in 0.25-kg steps', () => {
    const rows = [];
    for (let c = 0; c <= 150000; c += 25) rows.push({ c, got: kgToC(cToKg(c, 'kg', R), 'kg', R), want: c });
    expectAll(rows, 'kg round trip');
  });
});

describe('gridFor: defaults from startingLoad.defaultGrids ([STR 3.1], [TAX 2.3], DESIGN 8.1 change 11)', () => {
  const expected = [
    ['barbell', 'kg', ['linear', 2000, 250, null]],
    ['barbell', 'lb', ['linear', 4500, 500, null]],
    ['ez_bar', 'kg', ['linear', 1000, 250, null]],
    ['ez_bar', 'lb', ['linear', 2500, 500, null]],
    ['plate_loaded', 'kg', ['linear', 0, 250, null]],
    ['plate_loaded', 'lb', ['linear', 0, 500, null]],
    ['machine', 'kg', ['linear', 500, 500, null]],
    ['machine', 'lb', ['linear', 1000, 1000, null]],
    ['added_load', 'kg', ['linear', 0, 125, null]],
    ['added_load', 'lb', ['linear', 0, 250, null]],
    ['assistance', 'kg', ['linear', 0, 500, null]],
    ['assistance', 'lb', ['linear', 0, 1000, null]],
    ['dumbbell', 'kg', ['list', multiples(250, 250, 5000)]],
    ['dumbbell', 'lb', ['list', multiples(500, 500, 12000)]],
    ['kettlebell', 'kg', ['list', [400, 600, 800, 1200, 1600, 2000, 2400, 2800, 3200]]],
    ['kettlebell', 'lb', ['list', [1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5300, 6200, 7000]]],
    ['plate_held', 'kg', ['list', [125, 250, 500, 1000, 1500, 2000, 2500]]],
    ['plate_held', 'lb', ['list', [250, 500, 1000, 2500, 3500, 4500]]],
  ];

  for (const [loadClass, unit, spec] of expected) {
    test(`${loadClass} in ${unit}`, () => {
      const g = gridFor(loadClass, unit, null, R);
      assertGrid(g, unit, spec, `${loadClass}/${unit}`);
      assertStoredGridShape(g, `${loadClass}/${unit}`);
    });
  }

  test('load class none has no grid', () => {
    assert.equal(gridFor('none', 'kg', null, R), null);
    assert.equal(gridFor('none', 'lb', {}, R), null);
    assert.equal(gridFor('none', 'kg', { barbell: { unit: 'kg', bar: 20, smallestPlate: 1.25 } }, R), null);
  });

  test('answers that do not cover the load class leave its default in place', () => {
    assertGrid(gridFor('barbell', 'kg', {}, R), 'kg', ['linear', 2000, 250, null], 'empty answers');
    const answers = deepFreeze({ dumbbell: { unit: 'kg', values: [2, 4, 6] } });
    assertGrid(gridFor('barbell', 'kg', answers, R), 'kg', ['linear', 2000, 250, null], 'other class answered');
  });

  test('defaults are read from the rules file, not from code', () => {
    assertGrid(gridFor('barbell', 'kg', null, R_TUNED), 'kg', ['linear', 1500, 100, null], 'tuned barbell kg');
    assertGrid(gridFor('barbell', 'lb', null, R_TUNED), 'lb', ['linear', 3500, 250, null], 'tuned barbell lb');
    assertGrid(gridFor('dumbbell', 'kg', null, R_TUNED), 'kg', ['list', [300, 600, 900]], 'tuned dumbbell kg');
  });

  test('a barbell default written as a list of loads keeps exactly those loads', () => {
    const rules = makeRules({
      ...RULE_VALUES,
      'startingLoad.defaultGrids': { ...DEFAULT_GRIDS, barbell: { kg: [20, 22.5, 25], lb: { min: 45, step: 5 } } },
    });
    const g = gridFor('barbell', 'kg', null, rules);
    assertLoads(g, 'kg', [2000, 2250, 2500], 'barbell list');
    is(floorG(g, 3000), 2500);
    is(aboveG(g, 2500), null);
    is(floorG(g, 1999), null);
  });

  test('a dumbbell default written as {min, step, max} has the same loads as the list form', () => {
    const asList = gridFor('dumbbell', 'kg', null, R);
    const asRange = gridFor('dumbbell', 'kg', null, R_DUMBBELL_RANGE);
    const loads = multiples(250, 250, 5000);
    assertLoads(asRange, 'kg', loads, 'range form');
    const rows = [];
    for (let c = -500; c <= 6000; c += 25) {
      rows.push({ c, fn: 'isOnGrid list', got: isOnGrid(asList, c), want: loads.includes(c) });
      rows.push({ c, fn: 'isOnGrid range', got: isOnGrid(asRange, c), want: loads.includes(c) });
      rows.push({ c, fn: 'floorG range', got: floorG(asRange, c + 12.5), want: refFloor(loads, c + 12.5) });
      rows.push({ c, fn: 'aboveG range', got: aboveG(asRange, c), want: refAbove(loads, c) });
    }
    expectAll(rows, 'dumbbell range form');
    assertLoads(gridFor('dumbbell', 'lb', null, R_DUMBBELL_RANGE), 'lb', multiples(500, 500, 12000), 'range form lb');
  });
});

describe('gridFor: interview answers ([STR J3], profile equipment.grids)', () => {
  const answered = (loadClass, unit, answer) => gridFor(loadClass, unit, deepFreeze({ [loadClass]: answer }), R);

  test('barbell: the bar is the lowest load and the step is two of the smallest plate', () => {
    assertGrid(answered('barbell', 'kg', { unit: 'kg', bar: 20, smallestPlate: 1.25 }), 'kg', ['linear', 2000, 250, null], '20 kg bar');
    assertGrid(answered('barbell', 'kg', { unit: 'kg', bar: 15, smallestPlate: 1.25 }), 'kg', ['linear', 1500, 250, null], '15 kg bar');
  });

  test('[TAX E8] barbell with 0.5 kg plates steps 1 kg; with 1.25-lb plates 2.5 lb', () => {
    const fine = answered('barbell', 'kg', { unit: 'kg', bar: 20, smallestPlate: 0.5 });
    assertGrid(fine, 'kg', ['linear', 2000, 100, null], '0.5 kg plates');
    const lb = answered('barbell', 'lb', { unit: 'lb', bar: 45, smallestPlate: 1.25 });
    assertGrid(lb, 'lb', ['linear', 4500, 250, null], '1.25 lb plates');
    assertStoredGridShape(fine, 'fine');
    assertStoredGridShape(lb, 'lb');
  });

  test('ez_bar answers work like the barbell', () => {
    assertGrid(answered('ez_bar', 'kg', { unit: 'kg', bar: 7.5, smallestPlate: 1.25 }), 'kg', ['linear', 750, 250, null], 'ez bar');
  });

  test('plate_loaded starts at 0 and steps two of the smallest plate', () => {
    assertGrid(answered('plate_loaded', 'kg', { unit: 'kg', smallestPlate: 1.25 }), 'kg', ['linear', 0, 250, null], 'kg');
    assertGrid(answered('plate_loaded', 'lb', { unit: 'lb', smallestPlate: 2.5 }), 'lb', ['linear', 0, 500, null], 'lb');
  });

  test('dumbbell and kettlebell answers are the listed implements', () => {
    const user = answered('dumbbell', 'kg', { unit: 'kg', values: [2, 4, 6, 8, 10, 12.5, 15, 17.5, 20] });
    assertGrid(user, 'kg', ['list', [200, 400, 600, 800, 1000, 1250, 1500, 1750, 2000]], 'user dumbbells');
    const lb = answered('dumbbell', 'lb', { unit: 'lb', values: [5, 7.5, 10, 12.5, 15, 17.5, 20, 22.5, 25] });
    assertGrid(lb, 'lb', ['list', multiples(500, 250, 2500)], 'lb dumbbells');
    const bells = answered('kettlebell', 'kg', { unit: 'kg', values: [8, 12, 16, 24] });
    assertGrid(bells, 'kg', ['list', [800, 1200, 1600, 2400]], 'kettlebells');
    for (const g of [user, lb, bells]) assertStoredGridShape(g, 'answered list');
  });

  test('machine answers: first plate, step and an optional maximum', () => {
    assertGrid(answered('machine', 'kg', { unit: 'kg', min: 5, step: 2.5 }), 'kg', ['linear', 500, 250, null], 'add-on step');
    assertGrid(answered('machine', 'kg', { unit: 'kg', min: 5, step: 5, max: 100 }), 'kg', ['linear', 500, 500, 10000], 'with max');
    assertGrid(answered('machine', 'lb', { unit: 'lb', min: 10, step: 10, max: 300 }), 'lb', ['linear', 1000, 1000, 30000], 'lb');
  });

  test('added_load starts at 0 and steps the smallest plate', () => {
    assertGrid(answered('added_load', 'kg', { unit: 'kg', smallestPlate: 0.5 }), 'kg', ['linear', 0, 50, null], 'kg');
    assertGrid(answered('added_load', 'lb', { unit: 'lb', smallestPlate: 1.25 }), 'lb', ['linear', 0, 125, null], 'lb');
  });

  test('assistance starts at 0 and steps the stack step, with an optional maximum', () => {
    assertGrid(answered('assistance', 'kg', { unit: 'kg', step: 5 }), 'kg', ['linear', 0, 500, null], 'no max');
    assertGrid(answered('assistance', 'kg', { unit: 'kg', step: 5, max: 50 }), 'kg', ['linear', 0, 500, 5000], 'max 50');
    assertGrid(answered('assistance', 'lb', { unit: 'lb', step: 10, max: 150 }), 'lb', ['linear', 0, 1000, 15000], 'lb');
  });

  test('plate_held answers are the listed plates', () => {
    assertGrid(answered('plate_held', 'kg', { unit: 'kg', values: [1.25, 2.5, 5, 10] }), 'kg', ['list', [125, 250, 500, 1000]], 'plates');
  });

  test('R-07-057, R-07-058 and R-07-105: rounding uses the stated plate step and the available dumbbells', () => {
    const fine = answered('barbell', 'kg', { unit: 'kg', bar: 20, smallestPlate: 0.5 });
    is(floorG(fine, 7178.44), 7100);
    const user = answered('dumbbell', 'kg', { unit: 'kg', values: [2, 4, 6, 8, 10, 12.5, 15, 17.5, 20] });
    is(floorG(user, 1190), 1000);
    is(floorG(user, 1260), 1250);
    is(floorG(user, 2500), 2000);
    is(floorG(user, 150), null);
  });

  test('an unsorted dumbbell answer is sorted or rejected with GRID_INVALID, never mis-rounded', () => {
    let g;
    try {
      g = answered('dumbbell', 'kg', { unit: 'kg', values: [10, 2.5, 5, 7.5] });
    } catch (err) {
      assertGridInvalid(err, 'unsorted dumbbell answer');
      return;
    }
    assertGrid(g, 'kg', ['list', [250, 500, 750, 1000]], 'sorted');
    is(floorG(g, 800), 750);
  });

  test('loads that are whole hundredths are accepted whatever the float noise of value x 100 (DESIGN 4.7: loads in C)', () => {
    const g = answered('dumbbell', 'kg', { unit: 'kg', values: [0.3, 1.1, 2.2, 4.35] });
    assertGrid(g, 'kg', ['list', [30, 110, 220, 435]], '0.3, 1.1, 2.2 and 4.35 kg');
    assertStoredGridShape(g, 'hundredths');
    is(floorG(g, 434), 220);
  });

  test('[STR J3] 5/8-lb plates on a barbell make a 1.25-lb step: the step, not the plate, must be whole hundredths', () => {
    const g = answered('barbell', 'lb', { unit: 'lb', bar: 45, smallestPlate: 0.625 });
    assertGrid(g, 'lb', ['linear', 4500, 125, null], '45-lb bar with 0.625-lb plates');
    is(aboveG(g, 13500), 13625);
  });

  test('a linear answer whose highest load is its lowest load is a grid of that one load', () => {
    const g = answered('machine', 'kg', { unit: 'kg', min: 5, step: 5, max: 5 });
    assertGrid(g, 'kg', ['linear', 500, 500, 500], 'one stack plate');
    is(floorG(g, 9000), 500);
    is(ceilG(g, 100), 500);
    is(aboveG(g, 500), null);
    is(floorG(g, 499), null);
  });
});

describe('gridFor: invalid answers and load classes', () => {
  const cases = [
    ['a barbell answer without bar or plate', 'barbell', { unit: 'kg' }],
    ['a dumbbell answer without values', 'dumbbell', { unit: 'kg' }],
    ['a kettlebell answer without values', 'kettlebell', { unit: 'kg' }],
    ['a dumbbell answer with an empty list', 'dumbbell', { unit: 'kg', values: [] }],
    ['a machine answer with step 0', 'machine', { unit: 'kg', min: 5, step: 0 }],
  ];
  for (const [label, loadClass, answer] of cases) {
    test(`GRID_INVALID for ${label}`, async () => {
      await expectGridForInvalidIsolated(label, loadClass, 'kg', { [loadClass]: answer });
    });
  }

  // Profile $defs/gridAnswer and plan $defs/grid: numbers only, a lowest load of 0 or more, a step and a smallest plate
  // above 0, a highest load not below the lowest, and every load a whole number of C; rounding a load that is not a
  // whole hundredth would put a load on the grid that the user's equipment cannot make.
  const NOT_A_GRID = [
    ['a barbell answer with a smallest plate of 0', 'barbell', 'kg', { unit: 'kg', bar: 20, smallestPlate: 0 }],
    ['a barbell answer with a negative smallest plate', 'barbell', 'kg', { unit: 'kg', bar: 20, smallestPlate: -1.25 }],
    ['an added_load answer with a smallest plate of 0', 'added_load', 'kg', { unit: 'kg', smallestPlate: 0 }],
    ['a plate_loaded answer with a negative smallest plate', 'plate_loaded', 'lb', { unit: 'lb', smallestPlate: -2.5 }],
    ['a barbell answer with a smallest plate given as text', 'barbell', 'kg', { unit: 'kg', bar: 20, smallestPlate: '1.25' }],
    ['a plate_loaded answer whose smallest plate is true', 'plate_loaded', 'kg', { unit: 'kg', smallestPlate: true }],
    ['a barbell answer with a bar weight given as text', 'barbell', 'kg', { unit: 'kg', bar: '20', smallestPlate: 1.25 }],
    ['a dumbbell answer with a load given as text', 'dumbbell', 'kg', { unit: 'kg', values: ['5', 10] }],
    ['a machine answer with a negative lowest load', 'machine', 'kg', { unit: 'kg', min: -5, step: 5 }],
    ['a machine answer with a negative step', 'machine', 'kg', { unit: 'kg', min: 5, step: -5 }],
    ['a machine answer whose highest load is below its lowest', 'machine', 'kg', { unit: 'kg', min: 5, step: 5, max: 2 }],
    ['a barbell answer whose highest load is below the bar', 'barbell', 'kg', { unit: 'kg', bar: 20, smallestPlate: 1.25, max: 15 }],
    ['a dumbbell of 5.005 kg, not a whole hundredth', 'dumbbell', 'kg', { unit: 'kg', values: [2.5, 5.005, 7.5] }],
    ['a 1.125 kg stack step, 112.5 C', 'machine', 'kg', { unit: 'kg', min: 5, step: 1.125 }],
    ['5/8-lb plates on added load, a 62.5 C step', 'added_load', 'lb', { unit: 'lb', smallestPlate: 0.625 }],
  ];

  // [STR J3] gives each load class one answer form. An answer that describes two different grids, or gives a field
  // its class does not have, cannot be built without guessing what the user meant.
  const AMBIGUOUS = [
    ['a barbell answer with values and a bar below them', 'barbell', 'kg', { unit: 'kg', values: [20, 25, 30], bar: 15 }],
    ['a dumbbell answer with values and a lowest load', 'dumbbell', 'kg', { unit: 'kg', values: [5, 10, 15], min: 2 }],
    ['a dumbbell answer with values and a step', 'dumbbell', 'kg', { unit: 'kg', values: [5, 10, 15], step: 1 }],
    ['a plate_loaded answer with values and a smallest plate', 'plate_loaded', 'kg', { unit: 'kg', values: [5, 10, 20], smallestPlate: 1.25 }],
    ['a dumbbell answer with values and a highest load below the heaviest', 'dumbbell', 'kg', { unit: 'kg', values: [5, 10, 15], max: 10 }],
    ['a barbell answer with a bar and a different lowest load', 'barbell', 'kg', { unit: 'kg', bar: 20, min: 15, smallestPlate: 1.25 }],
    ['a barbell answer with a smallest plate and a different step', 'barbell', 'kg', { unit: 'kg', bar: 20, smallestPlate: 1.25, step: 5 }],
    ['an added_load answer with a smallest plate and a different step', 'added_load', 'kg', { unit: 'kg', smallestPlate: 1.25, step: 2.5 }],
    ['a plate_loaded answer with a bar weight, where J3 starts the grid at 0', 'plate_loaded', 'kg', { unit: 'kg', bar: 20, smallestPlate: 1.25 }],
    ['a machine answer with a bar weight instead of its first plate', 'machine', 'kg', { unit: 'kg', bar: 5, step: 5 }],
    ['an assistance answer with a bar weight', 'assistance', 'kg', { unit: 'kg', bar: 20, step: 5 }],
    ['a machine answer with a smallest plate instead of its step', 'machine', 'kg', { unit: 'kg', min: 5, smallestPlate: 1.25 }],
    ['an assistance answer with a smallest plate instead of its step', 'assistance', 'kg', { unit: 'kg', smallestPlate: 2.5 }],
  ];

  for (const [label, loadClass, unit, answer] of [...NOT_A_GRID, ...AMBIGUOUS]) {
    test(`GRID_INVALID for ${label}`, async () => {
      await expectGridForInvalidIsolated(label, loadClass, unit, { [loadClass]: answer });
    });
  }

  // Profile schema: equipment.grids is an object keyed by load class, and each answer is an object.
  const NOT_AN_OBJECT = [
    ['answers given as a list instead of a map by load class', 'dumbbell', [{ unit: 'kg', values: [2, 4, 6] }]],
    ['answers given as an empty list', 'dumbbell', []],
    ['answers given as text', 'dumbbell', 'dumbbell'],
    ['a dumbbell answer that is a number', 'dumbbell', { dumbbell: 5 }],
    ['a dumbbell answer that is a bare list of loads', 'dumbbell', { dumbbell: [2, 4, 6] }],
    ['a dumbbell answer that is text', 'dumbbell', { dumbbell: 'kg' }],
  ];
  for (const [label, loadClass, answers] of NOT_AN_OBJECT) {
    test(`GRID_INVALID for ${label}`, async () => {
      await expectGridForInvalidIsolated(label, loadClass, 'kg', answers);
    });
  }

  const withDefault = (loadClass, byUnit) => ({
    ...RULE_VALUES,
    'startingLoad.defaultGrids': { ...DEFAULT_GRIDS, [loadClass]: byUnit },
  });
  const MALFORMED_DEFAULTS = [
    ['a barbell default without its lb grid', 'barbell', 'lb', withDefault('barbell', { kg: { min: 20, step: 2.5 } })],
    ['a barbell default written as text', 'barbell', 'kg', withDefault('barbell', { kg: '20 + 2.5', lb: { min: 45, step: 5 } })],
    ['a machine default without a step', 'machine', 'kg', withDefault('machine', { kg: { min: 5 }, lb: { min: 10, step: 10 } })],
    ['a machine default with step 0', 'machine', 'kg', withDefault('machine', { kg: { min: 5, step: 0 }, lb: { min: 10, step: 10 } })],
    ['a machine default whose highest load is below its lowest', 'machine', 'kg', withDefault('machine', { kg: { min: 5, step: 5, max: 2 }, lb: { min: 10, step: 10 } })],
    ['an empty dumbbell default list', 'dumbbell', 'kg', withDefault('dumbbell', { kg: [], lb: multiples(5, 5, 120) })],
    ['a dumbbell default list with a negative load', 'dumbbell', 'kg', withDefault('dumbbell', { kg: [2.5, -5, 7.5], lb: multiples(5, 5, 120) })],
    ['a rules file without default grids', 'barbell', 'kg', { ...RULE_VALUES, 'startingLoad.defaultGrids': null }],
  ];
  for (const [label, loadClass, unit, ruleValues] of MALFORMED_DEFAULTS) {
    test(`GRID_INVALID for ${label} (startingLoad.defaultGrids) when the class has no answer`, async () => {
      await expectGridForInvalidIsolated(label, loadClass, unit, null, ruleValues);
    });
  }

  test('GRID_INVALID for a name that is not a load class of [TAX 2.3], also when the answers name it', () => {
    for (const loadClass of ['spaceship', '', 'constructor', '__proto__', 'toString', null, undefined, 42]) {
      const label = `load class ${JSON.stringify(loadClass) ?? 'undefined'}`;
      expectGridInvalid(() => gridFor(loadClass, 'kg', null, R), label);
      const answers = deepFreeze({ [String(loadClass)]: { unit: 'kg', values: [5, 10] } });
      expectGridInvalid(() => gridFor(loadClass, 'kg', answers, R), `${label} with an answer for it`);
    }
  });
});

describe('units ([STR J2], DESIGN 4.7 and 8.4): only kg and lb, and an equipment answer sets the unit of its class', () => {
  test('GRID_INVALID for an equipment answer in another unit than the exercise, never its numbers in the requested unit', () => {
    const cases = [
      ['barbell', 'kg', { unit: 'lb', bar: 45, smallestPlate: 2.5 }],
      ['barbell', 'lb', { unit: 'kg', bar: 20, smallestPlate: 1.25 }],
      ['plate_loaded', 'lb', { unit: 'kg', smallestPlate: 1.25 }],
      ['dumbbell', 'lb', { unit: 'kg', values: [2, 4, 6, 8, 10] }],
      ['kettlebell', 'kg', { unit: 'lb', values: [10, 15, 20] }],
      ['machine', 'kg', { unit: 'lb', min: 10, step: 10 }],
      ['added_load', 'lb', { unit: 'kg', smallestPlate: 1.25 }],
      ['assistance', 'kg', { unit: 'lb', step: 10, max: 150 }],
    ];
    for (const [loadClass, unit, answer] of cases) {
      expectGridInvalid(
        () => gridFor(loadClass, unit, deepFreeze({ [loadClass]: answer }), R),
        `a ${loadClass} answer in ${answer.unit} for a ${unit} exercise`,
      );
    }
  });

  test("another load class's answer in another unit leaves this class's grid alone", () => {
    const answers = deepFreeze({ barbell: { unit: 'lb', bar: 45, smallestPlate: 2.5 } });
    assertGrid(gridFor('dumbbell', 'kg', answers, R), 'kg', ['list', multiples(250, 250, 5000)], 'kg dumbbells beside a pound barbell answer');
    assertGrid(gridFor('barbell', 'lb', answers, R), 'lb', ['linear', 4500, 500, null], 'the pound barbell answer itself');
  });

  test('GRID_INVALID for an answer without a unit or with a unit other than kg or lb', () => {
    const cases = [
      ['no unit', 'barbell', 'kg', { bar: 20, smallestPlate: 1.25 }],
      ['no unit', 'dumbbell', 'kg', { values: [2, 4, 6] }],
      ['a null unit', 'machine', 'kg', { unit: null, min: 5, step: 5 }],
      ["Hevy's lbs", 'barbell', 'lb', { unit: 'lbs', bar: 45, smallestPlate: 2.5 }],
      ['stone', 'dumbbell', 'kg', { unit: 'stone', values: [2, 4, 6] }],
    ];
    for (const [what, loadClass, unit, answer] of cases) {
      expectGridInvalid(() => gridFor(loadClass, unit, deepFreeze({ [loadClass]: answer }), R), `a ${loadClass} answer with ${what}`);
    }
  });

  test("GRID_INVALID for a requested unit other than kg or lb, Hevy's lbs included, in every function that takes a unit", () => {
    for (const unit of ['lbs', 'stone', undefined]) {
      const label = `unit ${String(unit)}`;
      expectGridInvalid(() => gridFor('barbell', unit, null, R), `gridFor barbell default, ${label}`);
      expectGridInvalid(() => gridFor('dumbbell', unit, deepFreeze({ dumbbell: { unit, values: [5, 10] } }), R), `gridFor with an answer in the same ${label}`);
      expectGridInvalid(() => kgToC(60, unit, R), `kgToC, ${label}`);
      expectGridInvalid(() => cToKg(6000, unit, R), `cToKg, ${label}`);
      expectGridInvalid(() => hevyShows(60, unit, R), `hevyShows, ${label}`);
      expectGridInvalid(() => displayLoad(6000, unit, 'load'), `displayLoad, ${label}`);
    }
  });
});

describe("gridFor: an added load's kit ([STR J2, J3], DESIGN 4.7 gridFor, 4.16 addedLoadKit, 8.4, 8.1 change 125)", () => {
  const KITS = ['plates', 'dumbbells', 'kettlebells', 'bodyweight'];
  const DB_KG_KIT = [0, ...multiples(250, 250, 5000)];
  const DB_LB_KIT = [0, ...multiples(500, 500, 12000)];
  const KB_KG_KIT = [0, 400, 600, 800, 1200, 1600, 2000, 2400, 2800, 3200];
  const KB_LB_KIT = [0, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5300, 6200, 7000];
  const kitGrid = (unit, answers, kit, rules = R) => gridFor('added_load', unit, answers === null ? null : deepFreeze(answers), rules, kit);
  const rulesWithDumbbell = (dumbbell) => makeRules({ ...RULE_VALUES, 'startingLoad.defaultGrids': { ...DEFAULT_GRIDS, dumbbell } });

  test('plates, or no kit (an exercise outside the database), give the default step grid: 1.25 kg and 2.5 lb from 0', () => {
    for (const kit of ['plates', null, undefined]) {
      assertGrid(kitGrid('kg', null, kit), 'kg', ['linear', 0, 125, null], `kit ${kit} in kg`);
      assertGrid(kitGrid('lb', {}, kit), 'lb', ['linear', 0, 250, null], `kit ${kit} in lb`);
    }
    assert.deepEqual(gridFor('added_load', 'kg', null, R, 'plates'), gridFor('added_load', 'kg', null, R), 'the four-argument call is the plates grid');
    const dumbbellAnswer = { dumbbell: { unit: 'kg', values: [4, 8, 12] } };
    assertGrid(kitGrid('kg', dumbbellAnswer, 'plates'), 'kg', ['linear', 0, 125, null], 'plates ignore the dumbbell answer');
  });

  test('dumbbells with no dumbbell answer: the default dumbbell list in the unit, with 0 first', () => {
    assertGrid(kitGrid('kg', null, 'dumbbells'), 'kg', ['list', DB_KG_KIT], 'kg');
    assertGrid(kitGrid('lb', {}, 'dumbbells'), 'lb', ['list', DB_LB_KIT], 'lb');
    assertGrid(kitGrid('kg', { added_load: null }, 'dumbbells'), 'kg', ['list', DB_KG_KIT], 'an added_load key holding null is no answer');
    assertGrid(kitGrid('kg', null, 'dumbbells', R_DUMBBELL_RANGE), 'kg', ['list', DB_KG_KIT], 'a {min, step, max} default in kg');
    assertGrid(kitGrid('lb', null, 'dumbbells', R_DUMBBELL_RANGE), 'lb', ['list', DB_LB_KIT], 'a {min, step, max} default in lb');
    assertGrid(kitGrid('kg', null, 'dumbbells', R_TUNED), 'kg', ['list', [0, 300, 600, 900]], 'read from the rules file');
  });

  test('[STR 7 item 11] a pounds lifter on 5 lb dumbbells gets 0, 5, 10 lb and "add 5 lb", never a 2.5 lb step', () => {
    const g = kitGrid('lb', null, 'dumbbells');
    assert.deepEqual(g.loads.slice(0, 3), [0, 500, 1000]);
    is(aboveG(g, 0), 500);
    is(aboveG(g, 500), 1000);
    assert.equal(isOnGrid(g, 250), false, '2.5 lb is not a dumbbell');
    is(floorG(g, 881.85), 500);
  });

  test('[STR E20] 4.0 kg added: kit plates rounds down to 3.75 kg; kit dumbbells to 2.5 kg on the dumbbell list with 0 first', () => {
    is(floorG(kitGrid('kg', null, 'plates'), 400), 375);
    const held = kitGrid('kg', null, 'dumbbells');
    is(floorG(held, 400), 250);
    is(aboveG(held, 250), 500, 'calibrate with a 2.5 kg step');
    is(floorG(held, 249), 0, 'below the lightest dumbbell is body weight alone');
    is(floorG(held, 375), 250, '[PRO 2.22] step 4: lost plates put 3.75 kg back the easier way onto the dumbbells');
  });

  test("dumbbells with a dumbbell answer in the unit: the user's dumbbells, sorted and deduplicated, with one 0 first", () => {
    assertGrid(kitGrid('kg', { dumbbell: { unit: 'kg', values: [4, 8, 12] } }, 'dumbbells'), 'kg', ['list', [0, 400, 800, 1200]], 'a kg list');
    assertGrid(kitGrid('kg', { dumbbell: { unit: 'kg', values: [12, 0, 4, 8, 4] } }, 'dumbbells'), 'kg', ['list', [0, 400, 800, 1200]], 'unsorted, repeated, 0 given');
    assertGrid(kitGrid('lb', { dumbbell: { unit: 'lb', values: [5, 10, 15, 20] } }, 'dumbbells'), 'lb', ['list', [0, 500, 1000, 1500, 2000]], 'a lb list');
    assertGrid(kitGrid('kg', { dumbbell: { unit: 'kg', values: [2, 4] } }, 'dumbbells', R_TUNED), 'kg', ['list', [0, 200, 400]], 'the answer, not the tuned default');
  });

  test("a linear dumbbell answer is listed up to its max (snapped onto its steps), or up to the default list's top without one", () => {
    assertGrid(kitGrid('kg', { dumbbell: { unit: 'kg', min: 2, step: 2, max: 21 } }, 'dumbbells'), 'kg', ['list', [0, ...multiples(200, 200, 2000)]], 'max 21 snaps to 20');
    assertGrid(kitGrid('kg', { dumbbell: { unit: 'kg', min: 2, step: 4 } }, 'dumbbells'), 'kg', ['list', [0, ...multiples(200, 400, 5000)]], 'no max: up to 50 kg');
    assertGrid(kitGrid('lb', { dumbbell: { unit: 'lb', min: 5, step: 2.5 } }, 'dumbbells'), 'lb', ['list', [0, ...multiples(500, 250, 12000)]], 'no max: up to 120 lb');
    assertGrid(kitGrid('kg', { dumbbell: { unit: 'kg', min: 2, step: 4 } }, 'dumbbells', R_DUMBBELL_RANGE), 'kg', ['list', [0, ...multiples(200, 400, 5000)]], 'top of a {min, step, max} default');
    assertGrid(kitGrid('kg', { dumbbell: { unit: 'kg', min: 2, step: 2 } }, 'dumbbells', R_TUNED), 'kg', ['list', [0, 200, 400, 600, 800]], 'top of the tuned default, 9 kg');
    assertGrid(kitGrid('kg', { dumbbell: { unit: 'kg', min: 0, step: 5, max: 10 } }, 'dumbbells'), 'kg', ['list', [0, 500, 1000]], 'a min of 0 is not doubled');
  });

  test("a dumbbell answer in the other unit is not this exercise's: the default list in the unit with 0 first, never GRID_INVALID", () => {
    assertGrid(kitGrid('lb', { dumbbell: { unit: 'kg', values: [4, 8, 12] } }, 'dumbbells'), 'lb', ['list', DB_LB_KIT], 'kg answer, lb exercise');
    assertGrid(kitGrid('kg', { dumbbell: { unit: 'lb', min: 5, step: 5, max: 50 } }, 'dumbbells'), 'kg', ['list', DB_KG_KIT], 'lb answer, kg exercise');
  });

  test('kettlebells: the kettlebell grid the same way, from its own answer, never the dumbbell answer', () => {
    assertGrid(kitGrid('kg', null, 'kettlebells'), 'kg', ['list', KB_KG_KIT], 'default kg');
    assertGrid(kitGrid('lb', null, 'kettlebells'), 'lb', ['list', KB_LB_KIT], 'default lb');
    assertGrid(kitGrid('kg', { kettlebell: { unit: 'kg', values: [16, 8, 24] } }, 'kettlebells'), 'kg', ['list', [0, 800, 1600, 2400]], 'kg answer');
    assertGrid(kitGrid('kg', { kettlebell: { unit: 'kg', min: 8, step: 8 } }, 'kettlebells'), 'kg', ['list', [0, 800, 1600, 2400, 3200]], 'linear answer up to 32 kg');
    assertGrid(kitGrid('lb', { kettlebell: { unit: 'kg', values: [8, 16] } }, 'kettlebells'), 'lb', ['list', KB_LB_KIT], 'kg answer, lb exercise');
    assertGrid(kitGrid('kg', { dumbbell: { unit: 'kg', values: [4, 8] } }, 'kettlebells'), 'kg', ['list', KB_KG_KIT], 'the dumbbell answer is not read');
    assertGrid(kitGrid('kg', { kettlebell: { unit: 'kg', values: [8, 16] } }, 'dumbbells'), 'kg', ['list', DB_KG_KIT], 'nor the kettlebell answer for dumbbells');
  });

  test('bodyweight (a dip belt with nothing to hang): the list [0], body weight alone, with no step up', () => {
    for (const unit of ['kg', 'lb']) {
      for (const answers of [null, { dumbbell: { unit, values: [5, 10] }, kettlebell: { unit, values: [8] } }]) {
        const g = kitGrid(unit, answers, 'bodyweight');
        assertGrid(g, unit, ['list', [0]], `${unit}, answers ${answers === null ? 'none' : 'for held classes'}`);
        is(floorG(g, 500), 0);
        is(aboveG(g, 0), null);
        is(harderG(0, { type: 'bodyweight_weighted', bodyweightC: 8000, grid: g }), null);
        is(tolG(g), 50);
      }
    }
  });

  test('an added_load answer wins over every kit', () => {
    const answers = { added_load: { unit: 'kg', smallestPlate: 0.5 }, dumbbell: { unit: 'kg', values: [4, 8] }, kettlebell: { unit: 'kg', values: [8] } };
    for (const kit of [...KITS, null]) {
      assertGrid(kitGrid('kg', answers, kit), 'kg', ['linear', 0, 50, null], `a linear answer with kit ${kit}`);
      assertGrid(kitGrid('kg', { added_load: { unit: 'kg', values: [5, 10] } }, kit), 'kg', ['list', [0, 500, 1000]], `a list answer with kit ${kit}`);
    }
  });

  test('an added_load answer in another unit is GRID_INVALID with every kit, never a reason to use the kit', () => {
    for (const kit of [...KITS, null]) {
      expectGridInvalid(() => kitGrid('lb', { added_load: { unit: 'kg', smallestPlate: 1.25 }, dumbbell: { unit: 'lb', values: [5, 10] } }, kit), `kit ${kit}`);
    }
  });

  test('GRID_INVALID for a malformed held answer in the unit, or held implements that have no top to list them up to', () => {
    const cases = [
      ['a dumbbell that is not a whole hundredth', { dumbbell: { unit: 'kg', values: [2.333] } }, 'dumbbells', R],
      ['a linear dumbbell answer without min', { dumbbell: { unit: 'kg', step: 2 } }, 'dumbbells', R],
      ['a dumbbell answer mixing forms', { dumbbell: { unit: 'kg', values: [4], step: 2 } }, 'dumbbells', R],
      ["a kettlebell answer in Hevy's lbs", { kettlebell: { unit: 'lbs', values: [10] } }, 'kettlebells', R],
      ['a dumbbell answer that is not an object', { dumbbell: 'heavy' }, 'dumbbells', R],
      ['answers that are not an object', ['dumbbell'], 'dumbbells', R],
      ['a default dumbbell range without max', null, 'dumbbells', rulesWithDumbbell({ kg: { min: 2.5, step: 2.5 }, lb: [5, 10] })],
      ['a linear answer without max on a default range without max', { dumbbell: { unit: 'kg', min: 2, step: 2 } }, 'dumbbells', rulesWithDumbbell({ kg: { min: 2.5, step: 2.5 }, lb: [5, 10] })],
      ['no default kettlebell grid', null, 'kettlebells', makeRules({ ...RULE_VALUES, 'startingLoad.defaultGrids': { ...DEFAULT_GRIDS, kettlebell: undefined } })],
    ];
    for (const [what, answers, kit, rules] of cases) expectGridInvalid(() => kitGrid('kg', answers, kit, rules), what);
    const open = rulesWithDumbbell({ kg: { min: 2.5, step: 2.5 }, lb: [5, 10] });
    assertGrid(kitGrid('kg', { dumbbell: { unit: 'kg', values: [4] } }, 'dumbbells', open), 'kg', ['list', [0, 400]], 'a list answer needs no top');
    assertGrid(kitGrid('kg', { dumbbell: { unit: 'kg', min: 2, step: 2, max: 6 } }, 'dumbbells', open), 'kg', ['list', [0, 200, 400, 600]], 'nor a linear answer with max');
  });

  test('the kit grids only an added load: every other load class ignores it', () => {
    for (const loadClass of ['barbell', 'ez_bar', 'plate_loaded', 'dumbbell', 'kettlebell', 'machine', 'assistance', 'plate_held']) {
      for (const kit of KITS) {
        for (const unit of ['kg', 'lb']) {
          assert.deepEqual(gridFor(loadClass, unit, null, R, kit), gridFor(loadClass, unit, null, R), `${loadClass} ${unit} kit ${kit}`);
        }
      }
    }
    for (const kit of KITS) assert.equal(gridFor('none', 'kg', null, R, kit), null);
  });

  test("RangeError for a kit that is not one of addedLoadKit's values (a programming error, DESIGN 4.7 Throws)", () => {
    for (const kit of ['bands', 'Plates', 'dumbbell', 'kettlebell', '', 0, 1, true, false, {}, ['plates']]) {
      assert.throws(() => gridFor('added_load', 'kg', null, R, kit), RangeError, `kit ${JSON.stringify(kit)}`);
    }
  });

  test('every kit grid is a fresh object that shares nothing with the answers, the rules or an earlier call', () => {
    const answers = deepFreeze({ dumbbell: { unit: 'kg', values: [4, 8, 12] }, kettlebell: { unit: 'kg', min: 8, step: 8, max: 16 } });
    for (const kit of KITS) {
      const first = gridFor('added_load', 'kg', answers, R, kit);
      const second = gridFor('added_load', 'kg', answers, R, kit);
      assertStoredGridShape(first, `kit ${kit}`);
      assert.notEqual(first, second, `kit ${kit}: a new grid object`);
      assert.deepEqual(first, second, `kit ${kit}: the same grid`);
      if (first.kind === 'list') {
        assert.notEqual(first.loads, second.loads, `kit ${kit}: a new loads array`);
        first.loads.push(999999);
        assert.deepEqual(gridFor('added_load', 'kg', answers, R, kit), second, `kit ${kit}: unchanged by mutating an earlier grid`);
      }
    }
    assert.deepEqual(DEFAULT_GRIDS.dumbbell.kg, multiples(2.5, 2.5, 50), 'the rules default is untouched');
  });
});

describe('floorG, ceilG, upG, belowG, aboveG ([PRO 2.2], [STR J4])', () => {
  test('floorG on a linear grid: largest load at or below x, none below the lowest', () => {
    is(floorG(BAR, 6000), 6000);
    is(floorG(BAR, 6249), 6000);
    is(floorG(BAR, 6250), 6250);
    is(floorG(BAR, 2000), 2000);
    is(floorG(BAR, 1999), null);
    is(floorG(BAR, 100000), 100000);
    is(floorG(BAR_NO_MAX_KEY, 6249), 6000);
    is(floorG(BAR_NO_MAX_KEY, 1999), null);
  });

  test('R-07-103: a computed 61.9 kg with a 2.5 kg step becomes 60 kg, not 62.5', () => {
    is(floorG(gridFor('barbell', 'kg', null, R), 6190), 6000);
    is(floorG(BAR, 6190), 6000);
  });

  test('floorG clamps to a linear maximum', () => {
    is(floorG(STACK, 12000), 10000);
    is(floorG(STACK, 10000), 10000);
    is(floorG(STACK, 4950), 4500);
    is(floorG(STACK, 499), null);
  });

  test('floorG on list grids', () => {
    is(floorG(DB, 700), 600);
    is(floorG(DB, 200), 200);
    is(floorG(DB, 199), null);
    is(floorG(DB, 5000), 3000);
    is(floorG(KB_KG, 1590), 1200);
  });

  test('[STR 7 item 12] epsilon: 70 - 1e-12 kg rounds to 70 and 72.49999 kg to 70', () => {
    is(floorG(BAR, 7000 - 1e-10), 7000);
    is(floorG(BAR, 7249.999), 7000);
    is(floorG(BAR_LB, 18500 - 1e-10), 18500);
    is(floorG(DB, 800 - 1e-10), 800);
    is(floorG(ASSIST, -1e-10), 0);
  });

  test('ceilG: smallest load at or above x, none above the maximum', () => {
    is(ceilG(BAR, 6001), 6250);
    is(ceilG(BAR, 6000), 6000);
    is(ceilG(BAR, 0), 2000);
    is(ceilG(STACK, 9999), 10000);
    is(ceilG(STACK, 10001), null);
    is(ceilG(STACK, 100), 500);
    is(ceilG(ASSIST, 2725), 3000);
    is(ceilG(ASSIST, 3000 + 1e-10), 3000);
    is(ceilG(DB, 700), 800);
    is(ceilG(DB, 800 + 1e-10), 800);
    is(ceilG(DB, 3001), null);
    is(ceilG(DB, 0), 200);
  });

  test('upG: k loads above floor(L), none past the maximum', () => {
    is(upG(BAR, 6000, 1), 6250);
    is(upG(BAR, 6000, 2), 6500);
    is(upG(BAR, 6100, 1), 6250);
    is(upG(STACK, 9500, 1), 10000);
    is(upG(STACK, 9500, 2), null);
    is(upG(STACK, 10000, 1), null);
    is(upG(DB, 800, 1), 1000);
    is(upG(DB, 700, 1), 800);
    is(upG(DB, 2800, 1), 3000);
    is(upG(DB, 2800, 2), null);
    is(upG(DB, 3000, 1), null);
  });

  test('belowG and aboveG: nearest loads strictly below and above', () => {
    is(belowG(BAR, 6250), 6000);
    is(belowG(BAR, 6100), 6000);
    is(belowG(BAR, 2100), 2000);
    is(belowG(BAR, 2000), null);
    is(belowG(STACK, 500), null);
    is(belowG(STACK, 10000), 9500);
    is(belowG(STACK, 12000), 10000);
    is(belowG(DB, 800), 600);
    is(belowG(DB, 700), 600);
    is(belowG(DB, 200), null);
    is(aboveG(BAR, 6000), 6250);
    is(aboveG(BAR, 6100), 6250);
    is(aboveG(BAR, 1000), 2000);
    is(aboveG(STACK, 10000), null);
    is(aboveG(STACK, 9999), 10000);
    is(aboveG(DB, 800), 1000);
    is(aboveG(DB, 700), 800);
    is(aboveG(DB, 100), 200);
    is(aboveG(DB, 3000), null);
  });

  test('[PRO E3] LOAD_DOWN 102.5 kg: floor(92.25) = 90 and below(102.5) = 100', () => {
    is(floorG(BAR, 9225), 9000);
    is(belowG(BAR, 10250), 10000);
  });

  test('[PRO E6] re-anchor: floor(5238.1) on the stack is 50 kg; no intermediate rounding keeps 5500', () => {
    is(floorG(STACK, 5238.1), 5000);
    is(floorG(STACK, 5500), 5500);
    is(floorG(STACK, 5499), 5000);
  });

  test('[PRO E7] LINEAR_RESET floors and below() values', () => {
    is(floorG(BAR, 5625), 5500);
    is(belowG(BAR, 6250), 6000);
    is(floorG(BAR, 5850), 5750);
    is(belowG(BAR, 6500), 6250);
    is(floorG(BAR, 6750), 6750);
    is(belowG(BAR, 7500), 7250);
  });

  test('[PRO E8] top set: 18422 floors to 182.5 kg, back-offs 162.5 and 157.5 kg, clamp one up and two down', () => {
    is(floorG(BAR, 18422), 18250);
    is(floorG(BAR, 16425), 16250);
    is(floorG(BAR, 16732), 16500);
    is(floorG(BAR, 15750), 15750);
    is(upG(BAR, 18000, 1), 18250);
    is(belowG(BAR, belowG(BAR, 18000)), 17500);
  });

  test('[PRO E11] build-back one step at a time from 40 to the 50 kg ceiling', () => {
    is(upG(BAR, 4000, 1), 4250);
    is(upG(BAR, 4250, 1), 4500);
    is(upG(BAR, 4500, 1), 4750);
    is(upG(BAR, 4750, 1), 5000);
  });

  test('R-07-104: pound loads on a pound grid are multiples of the pound step', () => {
    const rows = [];
    for (let x = 4500; x <= 60000; x += 37) {
      const got = floorG(BAR_LB, x);
      rows.push({ x, got: got % 500, want: 0 });
    }
    expectAll(rows, 'BAR_LB floors');
  });
});

describe('[STR 6] starting-load roundings on the default grids', () => {
  const g = (loadClass, unit) => gridFor(loadClass, unit, null, R);
  const rows = [
    ['E1 bench 71.7844 kg', 'barbell', 'kg', 'down', 7178.44, 7000],
    ['E1b 69.9437 kg', 'barbell', 'kg', 'down', 6994.37, 6750],
    ['E2 squat 114.7257 kg', 'barbell', 'kg', 'down', 11472.57, 11250],
    ['E3 57.00 lb per dumbbell', 'dumbbell', 'lb', 'down', 5700, 5500],
    ['E4 71.9154 kg', 'barbell', 'kg', 'down', 7191.54, 7000],
    ['E5a added 6.875 kg', 'added_load', 'kg', 'down', 687.5, 625],
    ['E6 assistance 27.25 kg', 'assistance', 'kg', 'up', 2725, 3000],
    ['E7 related 48.8134 kg', 'barbell', 'kg', 'down', 4881.34, 4750],
    ['E9 deadlift 133.9236 kg', 'barbell', 'kg', 'down', 13392.36, 13250],
    ['E9b 87.5 kg', 'barbell', 'kg', 'down', 8750, 8750],
    ['E9c 46.25 kg', 'barbell', 'kg', 'down', 4625, 4500],
    ['E10 jump cap 66.0 kg', 'barbell', 'kg', 'down', 6600, 6500],
    ['E11a 18.9 kg (below the bar)', 'barbell', 'kg', 'down', 1890, null],
    ['E14 carry 28.5 kg per hand', 'dumbbell', 'kg', 'down', 2850, 2750],
    ['E15 23.75 kg per dumbbell', 'dumbbell', 'kg', 'down', 2375, 2250],
    ['E16 lat pulldown 52.25 kg', 'machine', 'kg', 'down', 5225, 5000],
    ['E17 49.5 kg', 'machine', 'kg', 'down', 4950, 4500],
    ['E18 reported 83.3014 kg', 'barbell', 'kg', 'down', 8330.14, 8250],
    ['E19 row 30.875 kg', 'dumbbell', 'kg', 'down', 3087.5, 3000],
    ['E20 assistance 11.6 kg', 'assistance', 'kg', 'up', 1160, 1500],
  ];
  for (const [label, loadClass, unit, direction, x, want] of rows) {
    test(label, () => {
      const grid_ = g(loadClass, unit);
      is(direction === 'down' ? floorG(grid_, x) : ceilG(grid_, x), want);
    });
  }

  test('nextUp: E1 72.5 kg, E2 115 kg, E3 60 lb, E16 55 kg', () => {
    is(aboveG(g('barbell', 'kg'), 7000), 7250);
    is(aboveG(g('barbell', 'kg'), 11250), 11500);
    is(aboveG(g('dumbbell', 'lb'), 5500), 6000);
    is(aboveG(g('machine', 'kg'), 5000), 5500);
  });

  test('E11 minimum rule inputs: no floor below the bar, and the bar is the grid minimum', () => {
    const bar = g('barbell', 'kg');
    is(floorG(bar, 1890), null);
    is(ceilG(bar, 1890), 2000);
    is(ceilG(bar, 1718.18), 2000);
  });
});

describe('nearestNotAbove ([PRO 2.2], [PRO 2.14], [PRO E10])', () => {
  test('[PRO E10] easy-week renders: bench 56.25 -> 55 (tie to the lighter), squat 90, lateral raise 7.2 -> 8, pulldown 49.5 -> 50', () => {
    is(nearestNotAbove(BAR, 5625, 6250), 5500);
    is(nearestNotAbove(BAR, 9000, 10000), 9000);
    is(nearestNotAbove(DB, 720, 800), 800);
    is(nearestNotAbove(STACK, 4950, 5500), 5000);
  });

  test('above(x) only when it is at most the cap', () => {
    is(nearestNotAbove(BAR, 6200, 6000), 6000);
    is(nearestNotAbove(BAR, 6200, 7000), 6250);
    is(nearestNotAbove(DB, 720, 700), 600);
    is(nearestNotAbove(LBDB, 4950, 5500), 5000);
  });

  test('ties go to the lighter load', () => {
    is(nearestNotAbove(DB, 700, 1000), 600);
    is(nearestNotAbove(BAR, 6125, 7000), 6000);
  });

  test('with no load at or below x, above(x) is the answer when within the cap; otherwise none', () => {
    is(nearestNotAbove(BAR, 1900, 2500), 2000);
    is(nearestNotAbove(BAR, 1900, 1950), null);
  });

  test('above the maximum the maximum is nearest', () => {
    is(nearestNotAbove(STACK, 12000, 20000), 10000);
  });
});

describe('tolG and isOnGrid', () => {
  test('tolG is half the smallest gap between grid loads', () => {
    is(tolG(BAR), 125);
    is(tolG(BAR_NO_MAX_KEY), 125);
    is(tolG(STACK), 250);
    is(tolG(BELT), 125);
    is(tolG(DB), 100);
    is(tolG(LBDB), 250);
    is(tolG(KB_KG), 100);
    is(tolG(KB_LB), 150);
    is(tolG(PLATE_HELD_KG), 62.5);
    is(tolG(USER_DB), 100);
  });

  test('isOnGrid on linear grids, with and without a maximum', () => {
    assert.equal(isOnGrid(BAR, 7000), true);
    assert.equal(isOnGrid(BAR, 2000), true);
    assert.equal(isOnGrid(BAR, 7100), false);
    assert.equal(isOnGrid(BAR, 1750), false);
    assert.equal(isOnGrid(BAR, 0), false);
    assert.equal(isOnGrid(BAR, 7000.5), false);
    assert.equal(isOnGrid(BAR_NO_MAX_KEY, 7000), true);
    assert.equal(isOnGrid(STACK, 10000), true);
    assert.equal(isOnGrid(STACK, 10500), false);
    assert.equal(isOnGrid(STACK, 500), true);
    assert.equal(isOnGrid(STACK, 0), false);
    assert.equal(isOnGrid(ASSIST, 0), true);
    assert.equal(isOnGrid(ASSIST, 5000), true);
    assert.equal(isOnGrid(ASSIST, 5500), false);
  });

  test('isOnGrid on list grids', () => {
    assert.equal(isOnGrid(DB, 800), true);
    assert.equal(isOnGrid(DB, 900), false);
    assert.equal(isOnGrid(DB, 3200), false);
    assert.equal(isOnGrid(KB_KG, 1200), true);
    assert.equal(isOnGrid(KB_KG, 1000), false);
    assert.equal(isOnGrid(KB_LB, 5300), true);
    assert.equal(isOnGrid(KB_LB, 5500), false);
  });
});

describe('[TAX E8] smallest steps on default and answered grids', () => {
  const g = (loadClass, unit, answers = null) => gridFor(loadClass, unit, answers, R);
  const stepAt = (grid_, v) => aboveG(grid_, v) - v;

  test('linear defaults: barbell 2.5 kg and 5 lb, plate-loaded 2.5 kg, added load 1.25 kg and 2.5 lb, machine 5 kg and 10 lb, assistance 5 kg', () => {
    is(stepAt(g('barbell', 'kg'), 6000), 250);
    is(stepAt(g('barbell', 'lb'), 13500), 500);
    is(stepAt(g('plate_loaded', 'kg'), 10000), 250);
    is(stepAt(g('added_load', 'kg'), 1000), 125);
    is(stepAt(g('added_load', 'lb'), 2500), 250);
    is(stepAt(g('machine', 'kg'), 2000), 500);
    is(stepAt(g('machine', 'lb'), 5000), 1000);
    is(stepAt(g('assistance', 'kg'), 2500), 500);
  });

  test('answered steps: 0.5 kg plates give 1 kg, 1.25 lb plates 2.5 lb, a 2.5 kg stack add-on 2.5 kg', () => {
    is(stepAt(g('barbell', 'kg', { barbell: { unit: 'kg', bar: 20, smallestPlate: 0.5 } }), 6000), 100);
    is(stepAt(g('barbell', 'lb', { barbell: { unit: 'lb', bar: 45, smallestPlate: 1.25 } }), 13500), 250);
    is(stepAt(g('machine', 'kg', { machine: { unit: 'kg', min: 5, step: 2.5 } }), 2000), 250);
  });

  test('default dumbbells: 2.5 kg with no current load and at 10 kg; 5 lb at 25 lb', () => {
    is(2 * tolG(g('dumbbell', 'kg')), 250);
    is(stepAt(g('dumbbell', 'kg'), 1000), 250);
    is(stepAt(g('dumbbell', 'lb'), 2500), 500);
  });

  test("the user's dumbbells 2 to 20 kg: 2.5 kg at 10 and capped at 20", () => {
    const user = g('dumbbell', 'kg', { dumbbell: { unit: 'kg', values: [2, 4, 6, 8, 10, 12.5, 15, 17.5, 20] } });
    is(stepAt(user, 1000), 250);
    is(aboveG(user, 2000), null);
    is(harderG(2000, { type: 'weight_reps', grid: user }), null);
    is(2 * tolG(user), 200);
  });

  test('kettlebells: 2 kg at 4, 4 kg at 16, capped at 32, 3 lb at 50 (next 53)', () => {
    is(stepAt(g('kettlebell', 'kg'), 400), 200);
    is(stepAt(g('kettlebell', 'kg'), 1600), 400);
    is(aboveG(g('kettlebell', 'kg'), 3200), null);
    is(aboveG(g('kettlebell', 'lb'), 5000), 5300);
  });

  test('held plates: 5 kg at 5 (next 10), 10 lb at 25 (next 35)', () => {
    is(aboveG(g('plate_held', 'kg'), 500), 1000);
    is(aboveG(g('plate_held', 'lb'), 2500), 3500);
  });

  test('none has no grid (progress is ordinal)', () => {
    assert.equal(g('none', 'kg'), null);
    assert.equal(g('none', 'lb'), null);
  });

  test('relative steps: 2.5/5 = 0.5, 2.5/30 and 5/20 = 0.25', () => {
    is(stepAt(g('dumbbell', 'kg'), 500) / 500, 0.5);
    is(stepAt(g('dumbbell', 'kg'), 3000) / 3000, 250 / 3000);
    is(stepAt(g('machine', 'kg'), 2000) / 2000, 0.25);
  });
});

describe('effectiveC, harderG and easierG by read-side type ([PRO 2.2], [PRO 2.10], D-015)', () => {
  const weight = (g) => ({ type: 'weight_reps', grid: g });
  const weighted = (bodyweightC) => ({ type: 'bodyweight_weighted', bodyweightC, grid: BELT });
  const assisted = (bodyweightC) => ({ type: 'bodyweight_assisted', bodyweightC, grid: ASSIST });

  test('effectiveC: L for weight_reps, bodyweight plus L for weighted, bodyweight minus L for assisted', () => {
    is(effectiveC(6000, weight(BAR)), 6000);
    is(effectiveC(6000, { type: 'weight_reps', bodyweightC: null, grid: BAR }), 6000);
    is(effectiveC(1000, weighted(8000)), 9000);
    is(effectiveC(0, weighted(8000)), 8000);
    is(effectiveC(250, weighted(8000)), 8250);
    is(effectiveC(2500, assisted(8000)), 5500);
    is(effectiveC(2000, assisted(8000)), 6000);
  });

  test('effectiveC is unknown (null) for a bodyweight type without a body weight', () => {
    assert.equal(effectiveC(1000, weighted(null)), null);
    assert.equal(effectiveC(2500, assisted(null)), null);
    assert.equal(effectiveC(1000, { type: 'bodyweight_weighted', grid: BELT }), null);
    assert.equal(effectiveC(2500, { type: 'bodyweight_assisted', grid: ASSIST }), null);
  });

  test('weight_reps: harder is up(L, 1), easier is below(L) ([PRO E1], [PRO E4], [PRO E5], [PRO E7], [PRO E14])', () => {
    is(harderG(6000, weight(BAR)), 6250);
    is(easierG(6250, weight(BAR)), 6000);
    is(harderG(6100, weight(BAR)), 6250);
    is(easierG(6100, weight(BAR)), 6000);
    is(easierG(2000, weight(BAR)), null);
    is(harderG(800, weight(DB)), 1000);
    is(harderG(1200, weight(DB)), 1400);
    is(harderG(5500, weight(LBDB)), 6000);
    is(harderG(5500, weight(STACK)), 6000);
  });

  test('no heavier load at the top of a grid, no lighter one at the bottom (edge cases 29 and 30)', () => {
    is(harderG(3000, weight(DB)), null);
    is(harderG(10000, weight(STACK)), null);
    is(easierG(200, weight(DB)), null);
    is(easierG(500, weight(STACK)), null);
  });

  test('R-06-055: the increase is the smallest step of the user equipment (1 kg with 0.5 kg plates, 2.5 lb dumbbells)', () => {
    is(harderG(6000, weight(FINE_BAR)), 6100);
    is(harderG(1000, weight(LB_DB_2_5)), 1250);
  });

  test('bodyweight_weighted: harder is one step more added load, also with an unknown body weight ([PRO E15])', () => {
    is(harderG(0, weighted(8000)), 250);
    is(harderG(0, weighted(null)), 250);
    is(easierG(1000, weighted(8000)), 750);
    is(easierG(0, weighted(8000)), null);
    is(harderG(4000, weighted(8000)), null);
  });

  test('bodyweight_assisted: harder is one step less assistance, easier one step more ([PRO E15])', () => {
    is(harderG(2500, assisted(8000)), 2000);
    is(harderG(500, assisted(8000)), 0);
    is(harderG(0, assisted(8000)), null);
    is(easierG(2500, assisted(8000)), 3000);
    is(easierG(5000, assisted(8000)), null);
  });

  test('harder and easier compare effective loads ([PRO 2.2])', () => {
    const cases = [
      [6000, weight(BAR)], [800, weight(DB)], [1000, weighted(8000)], [2500, weighted(8000)],
      [2500, assisted(8000)], [500, assisted(8000)], [4500, assisted(8000)],
    ];
    for (const [L, ctx] of cases) {
      const harder = harderG(L, ctx);
      const easier = easierG(L, ctx);
      assert.ok(effectiveC(harder, ctx) > effectiveC(L, ctx), `${ctx.type} ${L}: harder ${harder}`);
      assert.ok(effectiveC(easier, ctx) < effectiveC(L, ctx), `${ctx.type} ${L}: easier ${easier}`);
    }
  });
});

describe('scaleLoad ([PRO 2.2] scaling, [PRO 2.14] overlays, [PRO 2.15] re-entry)', () => {
  const weight = (g) => ({ type: 'weight_reps', grid: g });
  const weighted = (bodyweightC) => ({ type: 'bodyweight_weighted', bodyweightC, grid: BELT });
  const assisted = (bodyweightC) => ({ type: 'bodyweight_assisted', bodyweightC, grid: ASSIST });

  test('[PRO E3] and [PRO E7] load drops at 90 % floor on the bar', () => {
    is(scaleLoad(10250, 9000, 'easier', weight(BAR)), 9000);
    is(scaleLoad(6250, 9000, 'easier', weight(BAR)), 5500);
    is(scaleLoad(6500, 9000, 'easier', weight(BAR)), 5750);
    is(scaleLoad(7500, 9000, 'easier', weight(BAR)), 6750);
  });

  test('[PRO E12] re-entry discounts floor on the bar: 80 -> 72.5, 80 -> 75 with the pattern factor, 72.5 -> 65', () => {
    is(scaleLoad(8000, 9314, 'easier', weight(BAR)), 7250);
    is(scaleLoad(8000, 9343, 'easier', weight(BAR)), 7250);
    is(scaleLoad(8000, 9657, 'easier', weight(BAR)), 7500);
    is(scaleLoad(7250, 8968, 'easier', weight(BAR)), 6500);
  });

  test('[PRO E10] easy week renders with nearest-not-above; pain composes with floor', () => {
    is(scaleLoad(6250, 9000, 'nearest', weight(BAR)), 5500);
    is(scaleLoad(10000, 9000, 'nearest', weight(BAR)), 9000);
    is(scaleLoad(800, 9000, 'nearest', weight(DB)), 800);
    is(scaleLoad(5500, 9000, 'nearest', weight(STACK)), 5000);
    is(scaleLoad(6250, 8000, 'easier', weight(BAR)), 5000);
  });

  test('[PRO E11] pain reduction: 50 kg x 0.8 renders 40 kg', () => {
    is(scaleLoad(5000, 8000, 'easier', weight(BAR)), 4000);
  });

  test('list and pound grids: easier floors, nearest stays at or below L with ties to the lighter', () => {
    is(scaleLoad(1000, 9000, 'easier', weight(DB)), 800);
    is(scaleLoad(1000, 9000, 'nearest', weight(DB)), 800);
    is(scaleLoad(5500, 9000, 'nearest', weight(LBDB)), 5000);
    is(scaleLoad(5500, 9000, 'easier', weight(LBDB)), 4500);
  });

  test('an easy week at the empty bar stays at the bar (nearestNotAbove(18, 20))', () => {
    is(scaleLoad(2000, 9000, 'nearest', weight(BAR)), 2000);
  });

  test('a factor of 100 % returns L in both modes, also with the body weight unknown (nothing is scaled)', () => {
    is(scaleLoad(6250, 10000, 'easier', weight(BAR)), 6250);
    is(scaleLoad(6250, 10000, 'nearest', weight(BAR)), 6250);
    is(scaleLoad(2000, 10000, 'easier', weighted(8000)), 2000);
    is(scaleLoad(2500, 10000, 'nearest', assisted(8000)), 2500);
    const rows = [];
    for (const mode of ['easier', 'nearest']) {
      for (const L of loadsOf(BELT)) rows.push({ type: 'weighted', mode, L, got: scaleLoad(L, 10000, mode, weighted(null)), want: L });
      for (const L of loadsOf(ASSIST)) rows.push({ type: 'assisted', mode, L, got: scaleLoad(L, 10000, mode, assisted(null)), want: L });
    }
    expectAll(rows, '100 % with the body weight unknown');
  });

  test('weight_reps never uses the body-weight fallback', () => {
    is(scaleLoad(6250, 9000, 'easier', { type: 'weight_reps', bodyweightC: null, grid: BAR }), 5500);
  });

  test('[PRO E15] weighted pull-up: 10 kg added at 90 % of 90 kg effective is 1 kg, floored to 0', () => {
    is(scaleLoad(1000, 9000, 'easier', weighted(8000)), 0);
  });

  test('weighted: the added load is E x f - bodyweight, at least 0, on the added-load grid', () => {
    is(scaleLoad(2000, 9400, 'easier', weighted(8000)), 1250);
    is(scaleLoad(2000, 9400, 'nearest', weighted(8000)), 1500);
    is(scaleLoad(500, 9000, 'easier', weighted(8000)), 0);
    is(scaleLoad(500, 9000, 'nearest', weighted(8000)), 0);
  });

  test('[PRO E15] assisted pull-up at 25 kg: load drop 35 kg, easy week 30 kg, pain 40 kg', () => {
    is(scaleLoad(2500, 9000, 'easier', assisted(8000)), 3500);
    is(scaleLoad(2500, 9000, 'nearest', assisted(8000)), 3000);
    is(scaleLoad(2500, 8000, 'easier', assisted(8000)), 4000);
  });

  test('assisted in pounds: 40 lb assistance, 180 lb body weight, 90 %', () => {
    const ctx = { type: 'bodyweight_assisted', bodyweightC: 18000, grid: ASSIST_LB };
    is(scaleLoad(4000, 9000, 'easier', ctx), 6000);
    is(scaleLoad(4000, 9000, 'nearest', ctx), 5000);
  });

  test('edge case 27: with the body weight unknown a scaled load moves one grid step easier, in both modes', () => {
    is(scaleLoad(1000, 9000, 'easier', weighted(null)), 750);
    is(scaleLoad(1000, 9000, 'nearest', weighted(null)), 750);
    is(scaleLoad(1000, 9000, 'easier', { type: 'bodyweight_weighted', grid: BELT }), 750);
    is(scaleLoad(2500, 9000, 'easier', assisted(null)), 3000);
    is(scaleLoad(2500, 9000, 'nearest', assisted(null)), 3000);
    is(scaleLoad(2500, 8000, 'easier', { type: 'bodyweight_assisted', grid: ASSIST }), 3000);
  });

  const EDGE_BPS = [5000, 8000, 9000, 9500, 9999];

  test('the easiest loads with a known body weight: 0 kg added stays 0; at the assistance maximum easier has none and nearest keeps it', () => {
    const rows = [];
    for (const bp of EDGE_BPS) {
      for (const bw of [6000, 8000, 10050]) {
        rows.push({ bw, bp, case: '0 added, easier', got: scaleLoad(0, bp, 'easier', weighted(bw)), want: 0 });
        rows.push({ bw, bp, case: '0 added, nearest', got: scaleLoad(0, bp, 'nearest', weighted(bw)), want: 0 });
        rows.push({ bw, bp, case: '50 kg assistance, easier', got: scaleLoad(5000, bp, 'easier', assisted(bw)), want: null });
        rows.push({ bw, bp, case: '50 kg assistance, nearest', got: scaleLoad(5000, bp, 'nearest', assisted(bw)), want: 5000 });
      }
    }
    expectAll(rows, 'known body weight at the edge of the grid');
  });

  test('edge case 27 at the edge of the grid: with no easier grid load, the result every body weight gives', () => {
    const rows = [];
    for (const bp of EDGE_BPS) {
      for (const [bwCase, belt, assist] of [
        ['null', weighted(null), assisted(null)],
        ['absent', { type: 'bodyweight_weighted', grid: BELT }, { type: 'bodyweight_assisted', grid: ASSIST }],
      ]) {
        rows.push({ bw: bwCase, bp, case: '0 added, easier', got: scaleLoad(0, bp, 'easier', belt), want: 0 });
        rows.push({ bw: bwCase, bp, case: '0 added, nearest', got: scaleLoad(0, bp, 'nearest', belt), want: 0 });
        rows.push({ bw: bwCase, bp, case: '50 kg assistance, easier', got: scaleLoad(5000, bp, 'easier', assist), want: null });
        rows.push({ bw: bwCase, bp, case: '50 kg assistance, nearest', got: scaleLoad(5000, bp, 'nearest', assist), want: 5000 });
      }
    }
    expectAll(rows, 'unknown body weight at the edge of the grid');
  });
});

describe('create-side aliases, carries and types without a load (D-015, [PRO 2.10], [PRO 2.23], [STR 2.3])', () => {
  const BPS = [5000, 6000, 8000, 8968, 9000, 9314, 9500, 9999, 10000];
  const MODES = ['easier', 'nearest'];
  const CARRIES = ['short_distance_weight', 'weight_duration'];
  const UNKNOWN_BODYWEIGHT = [['null', { bodyweightC: null }], ['absent', {}]];

  test('bodyweight_reps reads as bodyweight_weighted: E = body weight + L, harder one step more added load, scaling as added load', () => {
    const all = loadsOf(BELT);
    const rows = [];
    for (const bw of [6000, 8000, 10050]) {
      const ctx = { type: 'bodyweight_reps', bodyweightC: bw, grid: BELT };
      for (const L of all) {
        rows.push({ bw, L, fn: 'effectiveC', got: attempt(() => effectiveC(L, ctx)), want: bw + L });
        rows.push({ bw, L, fn: 'harderG', got: attempt(() => harderG(L, ctx)), want: refAbove(all, L) });
        rows.push({ bw, L, fn: 'easierG', got: attempt(() => easierG(L, ctx)), want: refBelow(all, L) });
        for (const bp of BPS) {
          for (const mode of MODES) {
            rows.push({ bw, L, bp, mode, fn: 'scaleLoad', got: attempt(() => scaleLoad(L, bp, mode, ctx)), want: refScaleWeighted(all, L, bp, mode, bw) });
          }
        }
      }
    }
    expectAll(rows, 'bodyweight_reps');
  });

  test('bodyweight_reps with the body weight unknown: no effective load, harder and easier one step, scaling one step easier (edge case 27)', () => {
    const all = loadsOf(BELT);
    const rows = [];
    for (const [bw, extra] of UNKNOWN_BODYWEIGHT) {
      const ctx = { type: 'bodyweight_reps', grid: BELT, ...extra };
      for (const L of all) {
        rows.push({ bw, L, fn: 'effectiveC', got: attempt(() => effectiveC(L, ctx)), want: null });
        rows.push({ bw, L, fn: 'harderG', got: attempt(() => harderG(L, ctx)), want: refAbove(all, L) });
        rows.push({ bw, L, fn: 'easierG', got: attempt(() => easierG(L, ctx)), want: refBelow(all, L) });
        for (const bp of BPS) {
          for (const mode of MODES) {
            const want = bp === 10000 || L === 0 ? L : refBelow(all, L);
            rows.push({ bw, L, bp, mode, fn: 'scaleLoad', got: attempt(() => scaleLoad(L, bp, mode, ctx)), want });
          }
        }
      }
    }
    expectAll(rows, 'bodyweight_reps, body weight unknown');
  });

  test('bodyweight_assisted_reps reads as bodyweight_assisted: E = body weight - L, harder one step less assistance, scaling rounds assistance up', () => {
    const rows = [];
    const all = loadsOf(ASSIST);
    for (const bw of [6000, 8000, 10050]) {
      const ctx = { type: 'bodyweight_assisted_reps', bodyweightC: bw, grid: ASSIST };
      for (const L of all) {
        rows.push({ bw, L, fn: 'effectiveC', got: attempt(() => effectiveC(L, ctx)), want: bw - L });
        rows.push({ bw, L, fn: 'harderG', got: attempt(() => harderG(L, ctx)), want: refBelow(all, L) });
        rows.push({ bw, L, fn: 'easierG', got: attempt(() => easierG(L, ctx)), want: refAbove(all, L) });
      }
    }
    for (const [g, top, bws] of [[ASSIST, null, [6000, 8000, 10050]], [ASSIST_LB, 20000, [18000]]]) {
      const loads = loadsOf(g, top ?? 0);
      for (const bw of bws) {
        const ctx = { type: 'bodyweight_assisted_reps', bodyweightC: bw, grid: g };
        for (const L of loads) {
          if (L >= bw) continue;
          for (const bp of BPS) {
            if (bw * 10000 - (bw - L) * bp > loads[loads.length - 1] * 10000) continue;
            for (const mode of MODES) {
              rows.push({ unit: g.unit, bw, L, bp, mode, fn: 'scaleLoad', got: attempt(() => scaleLoad(L, bp, mode, ctx)), want: refScaleAssisted(loads, L, bp, mode, bw) });
            }
          }
        }
      }
    }
    expectAll(rows, 'bodyweight_assisted_reps');
  });

  test('bodyweight_assisted_reps with the body weight unknown: no effective load, scaling one step more assistance (edge case 27)', () => {
    const all = loadsOf(ASSIST);
    const top = all[all.length - 1];
    const rows = [];
    for (const [bw, extra] of UNKNOWN_BODYWEIGHT) {
      const ctx = { type: 'bodyweight_assisted_reps', grid: ASSIST, ...extra };
      for (const L of all) {
        rows.push({ bw, L, fn: 'effectiveC', got: attempt(() => effectiveC(L, ctx)), want: null });
        rows.push({ bw, L, fn: 'harderG', got: attempt(() => harderG(L, ctx)), want: refBelow(all, L) });
        rows.push({ bw, L, fn: 'easierG', got: attempt(() => easierG(L, ctx)), want: refAbove(all, L) });
        for (const bp of BPS) {
          for (const mode of MODES) {
            let want = refAbove(all, L);
            if (bp === 10000) want = L;
            else if (L === top) want = mode === 'easier' ? null : top;
            rows.push({ bw, L, bp, mode, fn: 'scaleLoad', got: attempt(() => scaleLoad(L, bp, mode, ctx)), want });
          }
        }
      }
    }
    expectAll(rows, 'bodyweight_assisted_reps, body weight unknown');
  });

  test('carries are external loads per hand or implement: E = L, harder up(L, 1), easier below(L), with or without a body weight', () => {
    const rows = [];
    for (const type of CARRIES) {
      for (const [name, g] of [['DB_DEFAULT', DB_DEFAULT], ['KB_KG', KB_KG], ['PLATE_HELD_KG', PLATE_HELD_KG], ['STACK', STACK], ['BAR', BAR]]) {
        const all = loadsOf(g, 20000 + 2 * (g.step ?? 0));
        for (const extra of [{}, { bodyweightC: null }, { bodyweightC: 8000 }]) {
          const ctx = { type, grid: g, ...extra };
          for (const L of all.filter((load) => load <= 20000)) {
            const where = { type, name, bw: ctx.bodyweightC, L };
            rows.push({ ...where, fn: 'effectiveC', got: attempt(() => effectiveC(L, ctx)), want: L });
            rows.push({ ...where, fn: 'harderG', got: attempt(() => harderG(L, ctx)), want: refAbove(all, L) });
            rows.push({ ...where, fn: 'easierG', got: attempt(() => easierG(L, ctx)), want: refBelow(all, L) });
          }
        }
      }
    }
    expectAll(rows, 'carries');
  });

  test('carries scale L x f: easier floors, nearest stays at or below L, and an unknown body weight changes nothing', () => {
    const rows = [];
    for (const type of CARRIES) {
      for (const [name, g, top] of [['BAR', BAR, 20000], ['STACK', STACK, null], ['DB_DEFAULT', DB_DEFAULT, null], ['KB_KG', KB_KG, null], ['PLATE_HELD_KG', PLATE_HELD_KG, null]]) {
        const all = loadsOf(g, top ?? 0);
        for (const bodyweightC of [null, 8000]) {
          const ctx = { type, bodyweightC, grid: g };
          for (const L of all) {
            for (const bp of BPS) {
              if (L * bp < all[0] * 10000) continue;
              for (const mode of MODES) {
                rows.push({ type, name, bodyweightC, L, bp, mode, got: attempt(() => scaleLoad(L, bp, mode, ctx)), want: refScaleWeight(all, L, bp, mode) });
              }
            }
          }
        }
      }
    }
    expectAll(rows, 'carry scaling');
  });

  test('[PRO 2.23] a carry at its distance or duration cap adds one grid step of load: 27.5 -> 30 kg per hand', () => {
    for (const type of CARRIES) {
      const ctx = { type, bodyweightC: null, grid: DB_DEFAULT };
      is(harderG(2750, ctx), 3000, `${type}: harder`);
      is(easierG(2750, ctx), 2500, `${type}: easier`);
      is(effectiveC(2750, ctx), 2750, `${type}: effective load`);
      is(scaleLoad(3000, 8000, 'easier', ctx), 2250, `${type}: 30 kg x 0.8 = 24 kg floors to 22.5, not one step easier`);
      is(harderG(5000, ctx), null, `${type}: no dumbbell above 50 kg`);
    }
  });

  test('types without a load and unknown strings give null from effectiveC, harderG, easierG and scaleLoad and never throw', () => {
    const TYPES = ['reps_only', 'duration', 'distance_duration', 'floors_duration', 'steps_duration', 'distance_weight', '', 'constructor', '__proto__', 'toString'];
    const rows = [];
    for (const type of TYPES) {
      for (const [name, g] of [['no grid', null], ['BAR', BAR], ['BELT', BELT], ['ASSIST', ASSIST], ['DB', DB]]) {
        for (const bodyweightC of [8000, null]) {
          const ctx = { type, bodyweightC, grid: g };
          for (const L of [null, 0, 2000, 2500]) {
            const where = { type, name, bodyweightC, L };
            rows.push({ ...where, fn: 'effectiveC', got: attempt(() => effectiveC(L, ctx)), want: null });
            rows.push({ ...where, fn: 'harderG', got: attempt(() => harderG(L, ctx)), want: null });
            rows.push({ ...where, fn: 'easierG', got: attempt(() => easierG(L, ctx)), want: null });
            for (const bp of [9000, 10000]) {
              for (const mode of MODES) {
                rows.push({ ...where, bp, mode, fn: 'scaleLoad', got: attempt(() => scaleLoad(L, bp, mode, ctx)), want: null });
              }
            }
          }
        }
      }
    }
    expectAll(rows, 'types without a load');
  });
});

describe('reference sweeps against the [PRO 2.2] definitions', () => {
  const GRIDS = [
    ['BAR', BAR, 2000 + 60 * 250],
    ['BAR without a max key', BAR_NO_MAX_KEY, 2000 + 60 * 250],
    ['BAR_LB', BAR_LB, 4500 + 60 * 500],
    ['FINE_BAR', FINE_BAR, 2000 + 80 * 100],
    ['STACK', STACK, null],
    ['ASSIST', ASSIST, null],
    ['BELT', BELT, null],
    ['DB', DB, null],
    ['LBDB', LBDB, null],
    ['KB_KG', KB_KG, null],
    ['KB_LB', KB_LB, null],
    ['PLATE_HELD_KG', PLATE_HELD_KG, null],
    ['USER_DB', USER_DB, null],
  ];

  for (const [name, g, sweepTop] of GRIDS) {
    const all = loadsOf(g, (sweepTop ?? 0) + 20 * (g.step ?? 0));
    const gap = 2 * refTol(all);
    const lo = all[0] - 3 * gap;
    const hi = sweepTop ?? all[all.length - 1] + 3 * gap;
    const xs = [];
    for (let x = lo; x <= hi; x += 12.5) xs.push(x);

    test(`${name}: floorG, ceilG, belowG and aboveG`, () => {
      const rows = [];
      for (const x of xs) {
        rows.push({ fn: 'floorG', x, got: floorG(g, x), want: refFloor(all, x) });
        rows.push({ fn: 'ceilG', x, got: ceilG(g, x), want: refCeil(all, x) });
        rows.push({ fn: 'belowG', x, got: belowG(g, x), want: refBelow(all, x) });
        rows.push({ fn: 'aboveG', x, got: aboveG(g, x), want: refAbove(all, x) });
      }
      expectAll(rows, name);
    });

    test(`${name}: upG with k = 1, 2 and 3`, () => {
      const rows = [];
      for (const x of xs) {
        if (refFloor(all, x) === null) continue;
        for (const k of [1, 2, 3]) rows.push({ k, x, got: upG(g, x, k), want: refUp(all, x, k) });
      }
      expectAll(rows, name);
    });

    test(`${name}: nearestNotAbove with caps at and above x`, () => {
      const rows = [];
      for (const x of xs) {
        if (refFloor(all, x) === null) continue;
        for (const offset of [0, 12.5, 100, 250, 1000, 100000]) {
          const cap = x + offset;
          rows.push({ x, cap, got: nearestNotAbove(g, x, cap), want: refNearestNotAbove(all, x, cap) });
        }
      }
      expectAll(rows, name);
    });

    test(`${name}: isOnGrid and tolG`, () => {
      const rows = [{ fn: 'tolG', got: tolG(g), want: refTol(all) }];
      for (let c = Math.floor(lo / 25) * 25; c <= hi; c += 25) {
        rows.push({ fn: 'isOnGrid', c, got: isOnGrid(g, c), want: all.includes(c) });
        rows.push({ fn: 'isOnGrid', c: c + 0.5, got: isOnGrid(g, c + 0.5), want: false });
      }
      expectAll(rows, name);
    });

    test(`${name}: floorG and ceilG absorb 1e-10 C of float noise at every load`, () => {
      const rows = [];
      for (const v of all.filter((load) => load <= hi)) {
        rows.push({ fn: 'floorG', v, got: floorG(g, v - 1e-10), want: v });
        rows.push({ fn: 'ceilG', v, got: ceilG(g, v + 1e-10), want: v });
      }
      expectAll(rows, name);
    });
  }

  const BPS = [5000, 6000, 7500, 8000, 8500, 8968, 9000, 9314, 9343, 9500, 9657, 9900, 9999, 10000];

  test('scaleLoad, weight_reps: easier is the grid floor of L x bp, nearest is nearestNotAbove(L x bp, L)', () => {
    const rows = [];
    for (const [name, g, top] of [['BAR', BAR, 20000], ['FINE_BAR', FINE_BAR, 10000], ['STACK', STACK, null], ['DB', DB, null], ['LBDB', LBDB, null], ['KB_KG', KB_KG, null]]) {
      const all = loadsOf(g, top ?? 0);
      for (const L of all) {
        for (const bp of BPS) {
          if (L * bp < all[0] * 10000) continue;
          for (const mode of ['easier', 'nearest']) {
            rows.push({ name, L, bp, mode, got: scaleLoad(L, bp, mode, { type: 'weight_reps', grid: g }), want: refScaleWeight(all, L, bp, mode) });
          }
        }
      }
    }
    expectAll(rows, 'weight_reps');
  });

  test('scaleLoad, bodyweight_weighted with known body weights', () => {
    const rows = [];
    const all = loadsOf(BELT);
    for (const bw of [6000, 8000, 10050]) {
      for (const L of all) {
        for (const bp of BPS) {
          for (const mode of ['easier', 'nearest']) {
            rows.push({ bw, L, bp, mode, got: scaleLoad(L, bp, mode, { type: 'bodyweight_weighted', bodyweightC: bw, grid: BELT }), want: refScaleWeighted(all, L, bp, mode, bw) });
          }
        }
      }
    }
    expectAll(rows, 'bodyweight_weighted');
  });

  test('scaleLoad, bodyweight_assisted with known body weights', () => {
    const rows = [];
    for (const [g, top, bws] of [[ASSIST, null, [6000, 8000, 10050]], [ASSIST_LB, 20000, [18000]]]) {
      const all = loadsOf(g, top ?? 0);
      for (const bw of bws) {
        for (const L of all) {
          if (L >= bw) continue;
          for (const bp of BPS) {
            if (bw * 10000 - (bw - L) * bp > all[all.length - 1] * 10000) continue;
            for (const mode of ['easier', 'nearest']) {
              rows.push({ unit: g.unit, bw, L, bp, mode, got: scaleLoad(L, bp, mode, { type: 'bodyweight_assisted', bodyweightC: bw, grid: g }), want: refScaleAssisted(all, L, bp, mode, bw) });
            }
          }
        }
      }
    }
    expectAll(rows, 'bodyweight_assisted');
  });

  test('scaleLoad with an unknown body weight: one step easier for every load that has one', () => {
    const rows = [];
    for (const bp of [8000, 9000, 9500]) {
      for (const mode of ['easier', 'nearest']) {
        for (const L of loadsOf(BELT).slice(1)) {
          rows.push({ type: 'weighted', L, bp, mode, got: scaleLoad(L, bp, mode, { type: 'bodyweight_weighted', bodyweightC: null, grid: BELT }), want: L - 250 });
        }
        for (const L of loadsOf(ASSIST).slice(0, -1)) {
          rows.push({ type: 'assisted', L, bp, mode, got: scaleLoad(L, bp, mode, { type: 'bodyweight_assisted', bodyweightC: null, grid: ASSIST }), want: L + 500 });
        }
      }
    }
    expectAll(rows, 'unknown body weight');
  });

  test('harderG, easierG and effectiveC on every load of every grid', () => {
    const rows = [];
    for (const g of [BAR, STACK, DB, LBDB, KB_KG, KB_LB, USER_DB, FINE_BAR]) {
      const all = loadsOf(g, 20000 + 2 * (g.step ?? 0));
      for (const L of all.filter((load) => load <= 20000)) {
        const ctx = { type: 'weight_reps', grid: g };
        rows.push({ type: ctx.type, unit: g.unit, L, fn: 'harderG', got: harderG(L, ctx), want: refAbove(all, L) });
        rows.push({ type: ctx.type, unit: g.unit, L, fn: 'easierG', got: easierG(L, ctx), want: refBelow(all, L) });
        rows.push({ type: ctx.type, unit: g.unit, L, fn: 'effectiveC', got: effectiveC(L, ctx), want: L });
      }
    }
    for (const bw of [8000, null]) {
      for (const L of loadsOf(BELT)) {
        const ctx = { type: 'bodyweight_weighted', bodyweightC: bw, grid: BELT };
        rows.push({ type: ctx.type, bw, L, fn: 'harderG', got: harderG(L, ctx), want: refAbove(loadsOf(BELT), L) });
        rows.push({ type: ctx.type, bw, L, fn: 'easierG', got: easierG(L, ctx), want: refBelow(loadsOf(BELT), L) });
        rows.push({ type: ctx.type, bw, L, fn: 'effectiveC', got: effectiveC(L, ctx), want: bw === null ? null : bw + L });
      }
      for (const L of loadsOf(ASSIST)) {
        const ctx = { type: 'bodyweight_assisted', bodyweightC: bw, grid: ASSIST };
        rows.push({ type: ctx.type, bw, L, fn: 'harderG', got: harderG(L, ctx), want: refBelow(loadsOf(ASSIST), L) });
        rows.push({ type: ctx.type, bw, L, fn: 'easierG', got: easierG(L, ctx), want: refAbove(loadsOf(ASSIST), L) });
        rows.push({ type: ctx.type, bw, L, fn: 'effectiveC', got: effectiveC(L, ctx), want: bw === null ? null : bw - L });
      }
    }
    expectAll(rows, 'harder, easier and effective loads');
  });
});

describe('displayLoad (DESIGN 4.7, 8.4, 10.1: loads in the exercise unit, saying which field they are)', () => {
  const cases = [
    [7000, 'kg', 'load', '70'],
    [6250, 'kg', 'load', '62.5'],
    [125, 'kg', 'load', '1.25'],
    [18750, 'lb', 'load', '187.5'],
    [13500, 'lb', 'load', '135'],
    [5500, 'lb', 'per_dumbbell', '55'],
    [2250, 'kg', 'per_dumbbell', '22.5'],
    [625, 'kg', 'added', '6.25'],
    [1500, 'lb', 'added', '15'],
    [0, 'kg', 'added', '0'],
    [3000, 'kg', 'assistance', '30'],
    [7000, 'lb', 'assistance', '70'],
    [0, 'kg', 'assistance', '0'],
  ];
  const FIELDS = ['load', 'per_dumbbell', 'added', 'assistance'];
  // "per dumbbell" is DESIGN 8.4 and 10.1 (R-07-120); "added" and "assistance" are the design's own wording
  // ([PRO E15] "2.5 kg added", "0 kg added", "25 kg assistance"). A plain load names none of them.
  const FIELD_WORDS = { per_dumbbell: 'per dumbbell', added: 'added', assistance: 'assistance' };
  const wordPattern = (word) => new RegExp(`\\b${word}\\b`, 'i');
  const token = (number, unit) =>
    new RegExp(`(?:^|[^0-9.])${number.replace('.', '\\.')}[\\s\\u00a0\\u202f]*${unit}(?![A-Za-z])`);

  for (const [c, unit, field, number] of cases) {
    const says = Object.hasOwn(FIELD_WORDS, field) ? `says "${FIELD_WORDS[field]}"` : 'names no other field';
    test(`${field} ${c} C in ${unit} shows "${number} ${unit}" and ${says}`, () => {
      const text = displayLoad(c, unit, field);
      assert.equal(typeof text, 'string');
      assert.match(text, token(number, unit), `got "${text}"`);
      const other = unit === 'kg' ? 'lb' : 'kg';
      assert.doesNotMatch(text, new RegExp(`\\b${other}\\b`), `"${text}" names the other unit`);
      for (const [wordField, word] of Object.entries(FIELD_WORDS)) {
        if (wordField === field) assert.match(text, wordPattern(word), `"${text}" (${field}) must say "${word}"`);
        else assert.doesNotMatch(text, wordPattern(word), `"${text}" (${field}) says "${word}"`);
      }
    });
  }

  test('one load reads differently as a load, per dumbbell, added and assistance', () => {
    for (const [c, unit] of [[5500, 'lb'], [3000, 'kg'], [625, 'kg'], [0, 'kg']]) {
      const texts = FIELDS.map((field) => displayLoad(c, unit, field));
      assert.equal(new Set(texts).size, FIELDS.length, `${c} C in ${unit}: ${JSON.stringify(texts)}`);
    }
  });

  test('a pound load never shows its kilogram conversion', () => {
    for (const field of ['load', 'per_dumbbell', 'added', 'assistance']) {
      const text = displayLoad(7000, 'lb', field);
      assert.ok(!text.includes('31.75') && !text.includes('31.8'), `"${text}" shows the kg value`);
    }
    assert.ok(!displayLoad(5500, 'lb', 'per_dumbbell').includes('24.9'));
  });
});

describe('[STR 6.1] rounding in kilograms and pounds, end to end (R-11-066, R-11-067)', () => {
  const rows = [
    ['barbell 20 + 2.5', 'barbell', 'kg', null, 7178.44, 'down', 7000, 70, 70],
    ['barbell 45 + 5', 'barbell', 'lb', null, 18730, 'down', 18500, 83.91468824559335, 185],
    ['barbell 45 + 2.5 (1.25-lb plates)', 'barbell', 'lb', { barbell: { unit: 'lb', bar: 45, smallestPlate: 1.25 } }, 18910, 'down', 18750, 85.04867051918245, 187.5],
    ['dumbbells 2.5 to 50 by 2.5', 'dumbbell', 'kg', null, 2375, 'down', 2250, 22.5, 22.5],
    ['dumbbells 5 to 120 by 5', 'dumbbell', 'lb', null, 5700, 'down', 5500, 24.947610018960187, 55],
    ['stack 10 + 10', 'machine', 'lb', null, 11720, 'down', 11000, 49.895220037920375, 110],
    ['kettlebells 4 to 32', 'kettlebell', 'kg', null, 1590, 'down', 1200, 12, 12],
    ['added load step 2.5', 'added_load', 'lb', null, 1740, 'down', 1500, 6.8038936415345965, 15],
    ['plate-loaded 0 + 2.5', 'plate_loaded', 'kg', null, 14390, 'down', 14250, 142.5, 142.5],
    ['assistance step 5, up', 'assistance', 'kg', null, 2725, 'up', 3000, 30, 30],
    ['assistance step 10, up', 'assistance', 'lb', null, 6130, 'up', 7000, 31.75150366049478, 70],
  ];

  for (const [label, loadClass, unit, answers, x, direction, rounded, stored, shown] of rows) {
    test(`${label} (${unit}): ${x / 100} -> ${rounded / 100}`, () => {
      const g = gridFor(loadClass, unit, answers === null ? null : deepFreeze(answers), R);
      const c = direction === 'down' ? floorG(g, x) : ceilG(g, x);
      is(c, rounded);
      assert.equal(isOnGrid(g, c), true);
      is(cToKg(c, unit, R), stored);
      is(hevyShows(cToKg(c, unit, R), unit, R), shown);
      is(kgToC(cToKg(c, unit, R), unit, R), rounded);
    });
  }

  test('barbell 20 + 2.5 (kg): 18.9 -> none', () => {
    is(floorG(gridFor('barbell', 'kg', null, R), 1890), null);
  });
});

describe('GRID_INVALID for malformed grids (DESIGN 4.7 Throws; plan.schema.json $defs/grid)', () => {
  const MALFORMED = [
    ['a linear grid with step 0', '{ kind: "linear", unit: "kg", base: 0, step: 0, max: null }'],
    ['a list grid without loads', '{ kind: "list", unit: "kg", loads: [] }'],
    ['a grid of unknown kind', '{ kind: "spiral", unit: "kg", base: 0, step: 250 }'],
    ['a linear grid with a negative base', '{ kind: "linear", unit: "kg", base: -250, step: 250, max: null }'],
    ['a linear grid with a fractional base', '{ kind: "linear", unit: "kg", base: 2000.5, step: 250, max: null }'],
    ['a linear grid with a fractional step', '{ kind: "linear", unit: "kg", base: 2000, step: 2.5, max: null }'],
    ['a linear grid with a fractional max', '{ kind: "linear", unit: "kg", base: 2000, step: 250, max: 5000.5 }'],
    ['a linear grid whose max is below its base', '{ kind: "linear", unit: "kg", base: 2000, step: 250, max: 1000 }'],
    ['a list grid with a fractional load', '{ kind: "list", unit: "kg", loads: [250, 500.5, 750] }'],
    ['a list grid with a negative load', '{ kind: "list", unit: "kg", loads: [-250, 250, 500] }'],
  ];
  const CALLS = [
    ['floorG', 'grid.floorG(g, 1000)'],
    ['ceilG', 'grid.ceilG(g, 1000)'],
    ['upG', 'grid.upG(g, 1000, 1)'],
    ['belowG', 'grid.belowG(g, 1000)'],
    ['aboveG', 'grid.aboveG(g, 1000)'],
    ['nearestNotAbove', 'grid.nearestNotAbove(g, 1000, 2000)'],
    ['tolG', 'grid.tolG(g)'],
    ['isOnGrid', 'grid.isOnGrid(g, 1000)'],
    ['harderG', 'grid.harderG(1000, { type: "weight_reps", grid: g })'],
    ['easierG', 'grid.easierG(1000, { type: "weight_reps", grid: g })'],
    ['scaleLoad', 'grid.scaleLoad(1000, 9000, "easier", { type: "weight_reps", grid: g })'],
  ];
  for (const [label, literal] of MALFORMED) {
    for (const [name, call] of CALLS) {
      test(`${name} on ${label}`, async () => {
        await expectGridInvalidIsolated(`const g = Object.freeze(${literal}); return ${call};`, `${name} on ${label}`);
      });
    }
  }

  test('a descending list grid is rejected with GRID_INVALID or read as its ascending equivalent', () => {
    const descending = list('kg', [3000, 2000, 1000]);
    const checks = [
      ['floorG', () => floorG(descending, 2500), 2000],
      ['ceilG', () => ceilG(descending, 1500), 2000],
      ['belowG', () => belowG(descending, 2500), 2000],
      ['aboveG', () => aboveG(descending, 1500), 2000],
      ['upG', () => upG(descending, 1000, 2), 3000],
    ];
    for (const [name, call, want] of checks) {
      let got;
      try {
        got = call();
      } catch (err) {
        assertGridInvalid(err, `${name} on a descending list`);
        continue;
      }
      is(got, want, `${name} on a descending list`);
    }
  });
});

describe('purity (DESIGN 1: pure cores)', () => {
  test('frozen inputs are accepted and identical calls give identical results', () => {
    const first = [
      gridFor('dumbbell', 'kg', deepFreeze({ dumbbell: { unit: 'kg', values: [2, 4, 6] } }), R),
      floorG(KB_LB, 5100), nearestNotAbove(DB, 720, 800), scaleLoad(2500, 9000, 'nearest', { type: 'bodyweight_assisted', bodyweightC: 8000, grid: ASSIST }),
      cToKg(13500, 'lb', R), displayLoad(6250, 'kg', 'load'),
    ];
    const second = [
      gridFor('dumbbell', 'kg', deepFreeze({ dumbbell: { unit: 'kg', values: [2, 4, 6] } }), R),
      floorG(KB_LB, 5100), nearestNotAbove(DB, 720, 800), scaleLoad(2500, 9000, 'nearest', { type: 'bodyweight_assisted', bodyweightC: 8000, grid: ASSIST }),
      cToKg(13500, 'lb', R), displayLoad(6250, 'kg', 'load'),
    ];
    assert.deepEqual(second, first);
  });

  test('a grid returned by gridFor can be changed by its caller without affecting later calls', () => {
    const before = gridFor('dumbbell', 'kg', null, R);
    try {
      before.loads.push(999999);
      before.unit = 'lb';
    } catch {
      // A frozen result is fine too.
    }
    assertGrid(gridFor('dumbbell', 'kg', null, R), 'kg', ['list', multiples(250, 250, 5000)], 'after a caller changed an earlier result');
  });
});
