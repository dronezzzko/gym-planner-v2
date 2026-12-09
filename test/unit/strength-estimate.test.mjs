// Unit tests for the strength estimate of S4-06 (DESIGN.md 4.6; strength-and-starting-load.md 2.1 to 2.9, 2.14, 6
// and test list items 1 to 9; DECISIONS D-022; REQUIREMENTS R-07-089 to R-07-099, R-07-016). Steps A to G are checked
// through the exported helpers and through the `strength` block of startingLoads ([STR 4.2]). Every expected value
// comes from the design's worked examples or from hand calculation with its formulas (node used as a calculator),
// never from running the implementation.
//
// Readings of points the design leaves open (each is listed in the package's design gaps):
// - DESIGN.md 4.6 names four modules but not which one exports each function, so each export is looked up across all
//   four.
// - startingLoads takes the StartingLoadInput of [STR 4.1] as written (Hevy workouts in snake_case, `templates` and
//   `database` keyed by template id, `profile.equipment` keyed by load class) plus 4.6's `wholeHistory`, which these
//   tests derive from the workouts they pass, since those workouts are the whole history, leaving out the workouts
//   and sets the overrides skip ([STR 2.2] A2).
// - The user's answers to the typo guard ([STR 2.6] E2, E22): sets in `excludeSets` are skipped before A5, so they
//   neither make a training day nor train a movement pattern, while their workout stays a workout of any kind (only
//   `excludeWorkoutIds` removes one). A kept set of one of two sessions in dispute settles the dispute: that session
//   is then the level every window session is compared with, brought to the session's day by the plain gap curve.
// - Numbers the design shows to 4 (or 2) decimals are compared within half a unit of that decimal, so an
//   implementation may report them rounded or unrounded; loads, reps and statuses are compared exactly.
// - Flags are collected from the result, its `strength` and its `start` block, since 4.2 does not fix where each goes.
// - `strength.setAside` and `strength.possibleTypos` hold 4.6's set references; their order is not fixed, so they are
//   compared sorted by workout, exercise and set.
// - estimateStrength's Session, ctx and Estimate and the arguments of voteUnit and voteDumbbellConvention are not
//   defined in section 4, so steps E to G and 2.15 are tested through startingLoads (and history-summary.test.mjs), and
//   those three exports only for their presence.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadRules } from '../../engine/rules/load.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const readFixture = (...parts) => JSON.parse(readFileSync(path.join(REPO, 'test', 'fixtures', ...parts), 'utf8'));

const MODULE_FILES = ['engine/history/summary.mjs', 'engine/load/history.mjs', 'engine/load/estimate.mjs', 'engine/load/start.mjs'];
const LOADED = await Promise.allSettled(MODULE_FILES.map((file) => import(pathToFileURL(path.join(REPO, file)).href)));

function exported(name) {
  for (const result of LOADED) {
    if (result.status === 'fulfilled' && typeof result.value[name] === 'function') return result.value[name];
  }
  const failures = MODULE_FILES.flatMap((file, i) => (LOADED[i].status === 'rejected' ? [`${file}: ${LOADED[i].reason?.message}`] : []));
  throw new Error(`no S4-06 module exports ${name}${failures.length > 0 ? ` (not loaded: ${failures.join('; ')})` : ''}`);
}

const startingLoads = (input, rules = R) => exported('startingLoads')(input, rules);
const rirOfSet = (...args) => exported('rirOfSet')(...args);
const gapDiscount = (...args) => exported('gapDiscount')(...args);
const isOlderAdult = (...args) => exported('isOlderAdult')(...args);
const experienceForLoading = (...args) => exported('experienceForLoading')(...args);

const RULE_PARAMETERS = readFixture('engine', 'rules-defaults.json').parameters;

function makeRules(overrides = {}) {
  const values = new Map(Object.entries(RULE_PARAMETERS).map(([key, record]) => [key, record.value]));
  for (const [key, value] of Object.entries(overrides)) {
    if (!values.has(key)) throw new Error(`test override names an unknown rules key: ${key}`);
    values.set(key, value);
  }
  return Object.freeze({
    version: 'test-defaults',
    hash: 'sha256:test-defaults',
    get(key) {
      if (!values.has(key)) throw new Error(`rules key not defined: ${key}`);
      return structuredClone(values.get(key));
    },
    meta(key) {
      if (!values.has(key)) throw new Error(`rules key not defined: ${key}`);
      const { value: _value, ...record } = RULE_PARAMETERS[key];
      return structuredClone(record);
    },
  });
}

const R = makeRules();
const ROWS = readFixture('engine', 'strength-templates.json').rows;
const AS_OF = '2026-11-21';
const DAY_MS = 86_400_000;
const dayOf = (text) => Math.floor(Date.parse(text.length === 10 ? `${text}T00:00:00Z` : text) / DAY_MS);
const isoOf = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);

// ---------------------------------------------------------------------------------------------------------------
// Input builders ([STR 4.1]). A set is written "80x8", "80x8@8" (RPE), "w40x10" (warm-up), "f55x9" (failure),
// "d40x8" (drop set), "-x6" (no weight), "80x0", "80xn" (reps null).

const SET_TYPES = { w: 'warmup', f: 'failure', d: 'dropset' };

function parseSet(spec) {
  const m = /^([wfd]?)(-|[0-9.]+)x(n|[0-9]+)(?:@([0-9.]+))?$/.exec(spec);
  if (m === null) throw new Error(`bad set spec ${spec}`);
  return {
    type: SET_TYPES[m[1]] ?? 'normal',
    weight_kg: m[2] === '-' ? null : Number(m[2]),
    reps: m[3] === 'n' ? null : Number(m[3]),
    rpe: m[4] === undefined ? null : Number(m[4]),
    duration_seconds: null,
    distance_meters: null,
  };
}

const blank = { type: 'normal', weight_kg: null, reps: null, rpe: null, duration_seconds: null, distance_meters: null };
const hold = (seconds) => ({ ...blank, duration_seconds: seconds });
const carry = (kg, metres) => ({ ...blank, weight_kg: kg, distance_meters: metres });
const sets = (...specs) => specs.map((spec, index) => ({ index, ...(typeof spec === 'string' ? parseSet(spec) : spec) }));

function workout(id, date, exercises, time = '18:00:00+00:00') {
  return {
    id,
    start_time: `${date}T${time}`,
    end_time: `${date}T${time.replace(/^18/, '19')}`,
    exercises: exercises.map(([name, setList], index) => ({
      index,
      exercise_template_id: ROWS[name]?.templateId ?? name,
      superset_id: null,
      sets: setList,
    })),
  };
}

// DESIGN.md 4.6's `wholeHistory` when the given workouts are the whole history: the latest workout of any kind on or
// before asOf, and the last day each database movement pattern was trained ([STR 2.2] A5's "trained"), both without
// the workouts and sets the overrides skip (A2).
function wholeHistoryOf(workouts, database, asOf, overrides) {
  const rowOf = new Map();
  for (const [templateId, row] of Object.entries(database)) {
    rowOf.set(templateId, row);
    for (const alias of row.aliases ?? []) if (!rowOf.has(alias)) rowOf.set(alias, row);
  }
  const setKey = (workoutId, exerciseIndex, setIndex) => JSON.stringify([workoutId, exerciseIndex, setIndex]);
  const skippedWorkouts = new Set(overrides.excludeWorkoutIds);
  const skippedSets = new Set(overrides.excludeSets.map((r) => setKey(r.workoutId, r.exerciseIndex, r.setIndex)));
  const asOfDay = dayOf(asOf);
  let last = null;
  const patterns = new Map();
  for (const w of workouts) {
    const d = dayOf(w.start_time);
    if (d > asOfDay || skippedWorkouts.has(w.id)) continue;
    last = last === null ? d : Math.max(last, d);
    for (const x of w.exercises) {
      const pattern = rowOf.get(x.exercise_template_id)?.movementPattern ?? null;
      const trained = x.sets.some((s) => !skippedSets.has(setKey(w.id, x.index, s.index)) && s.type !== 'warmup'
        && ((s.reps ?? 0) >= 1 || (s.duration_seconds ?? 0) > 0 || (s.distance_meters ?? 0) > 0));
      if (pattern !== null && trained) patterns.set(pattern, Math.max(patterns.get(pattern) ?? d, d));
    }
  }
  return {
    lastWorkoutDate: last === null ? null : isoOf(last),
    patternLastTrained: Object.fromEntries([...patterns.keys()].sort().map((p) => [p, isoOf(patterns.get(p))])),
  };
}

function input({
  asOf = AS_OF, weightUnit = 'kg', profile = {}, bodyMeasurements = [], orderKnown = true, workouts = [], rows,
  knownLifts = [], overrides = {}, prescriptions, wholeHistory,
}) {
  const templates = {};
  const database = {};
  for (const name of rows) {
    templates[ROWS[name].templateId] = structuredClone(ROWS[name].template);
    database[ROWS[name].templateId] = structuredClone(ROWS[name].database);
  }
  const allOverrides = { excludeWorkoutIds: [], excludeSets: [], keepSets: [], ...overrides };
  return {
    asOf,
    account: { weightUnit },
    profile: {
      experienceStated: 'intermediate', experienceApparent: 'intermediate', olderAdult: false, bodyweightNowKg: null,
      dumbbellConvention: 'per_dumbbell', gymChanged: false, equipment: {}, ...profile,
    },
    bodyMeasurements,
    orderKnown,
    workouts,
    templates,
    database,
    knownLifts,
    overrides: allOverrides,
    prescriptions,
    wholeHistory: wholeHistory ?? wholeHistoryOf(workouts, database, asOf, allOverrides),
  };
}

function rx(key, name, start, end, rir = [1, 2], extra = {}) {
  return {
    key, templateId: ROWS[name].templateId, sets: 3, repRange: start === null ? null : { start, end },
    rir: rir === null ? null : { min: rir[0], max: rir[1] }, durationSeconds: null, distanceMeters: null, ...extra,
  };
}

function only(inputValue, rules = R) {
  const out = startingLoads(inputValue, rules);
  assert.ok(Array.isArray(out), 'startingLoads returns an array');
  assert.equal(out.length, inputValue.prescriptions.length, 'one result per prescription');
  return out.find((r) => r.key === inputValue.prescriptions[0].key);
}

const D4 = 5.1e-5;
const near = (actual, expected, tolerance, what) =>
  assert.ok(typeof actual === 'number' && Math.abs(actual - expected) <= tolerance, `${what}: expected ${expected} ± ${tolerance}, got ${actual}`);
const flagsOf = (r) => new Set([...(r.flags ?? []), ...(r.strength?.flags ?? []), ...(r.start?.flags ?? [])]);
const pick = (value, keys) => Object.fromEntries(keys.map((k) => [k, value?.[k]]));

function nearList(actual, expected, what) {
  assert.ok(Array.isArray(actual), `${what} is an array`);
  assert.equal(actual.length, expected.length, `${what} length`);
  expected.forEach((v, i) => near(actual[i], v, D4, `${what}[${i}]`));
}

// DESIGN.md 4.6: a set the typo guard set aside or holds in dispute.
const REF_KEYS = ['workoutId', 'exerciseIndex', 'setIndex', 'date', 'weightKg', 'reps'];
const ref = (workoutId, setIndex, date, weightKg, reps, exerciseIndex = 0) => ({ workoutId, exerciseIndex, setIndex, date, weightKg, reps });
const refOrder = (a, b) => (a.workoutId < b.workoutId ? -1 : a.workoutId > b.workoutId ? 1 : a.exerciseIndex - b.exerciseIndex || a.setIndex - b.setIndex);

function assertRefs(actual, expected, what) {
  assert.ok(Array.isArray(actual), `${what} is an array`);
  assert.deepEqual(actual.map((r) => pick(r, REF_KEYS)).sort(refOrder), [...expected].sort(refOrder), what);
}

function assertFind(instruction, reps, rir) {
  assert.deepEqual(pick(instruction, ['kind', 'reps', 'rir']), { kind: 'find_working_weight', reps, rir });
}

// [STR 6] E1: Bench Press (Barbell), no RPE, warm-ups logged as normal, an old session outside the window.
const E1 = () => [
  workout('w-001', '2026-11-19', [['bench', sets('40x10', '60x5', '80x8', '80x7', '80x6')]]),
  workout('w-002', '2026-11-15', [['bench', sets('77.5x8', '77.5x8', '77.5x7')]]),
  workout('w-003', '2026-11-12', [['bench', sets('77.5x8', '77.5x7', '77.5x6')]]),
  workout('w-004', '2026-07-01', [['bench', sets('90x8', '90x8', '90x8')]]),
];
const BENCH_8_12 = () => [rx('A1', 'bench', 8, 12)];
const e1Input = (extra = {}) => input({ workouts: E1(), rows: ['bench'], prescriptions: BENCH_8_12(), ...extra });

// [STR 6] E9: extra-digit slips in two of three deadlift sessions.
const E9 = () => [
  workout('d-1', '2026-10-31', [['deadlift', sets('140x5', '140x5', '140x5')]]),
  workout('d-2', '2026-11-07', [['deadlift', sets('245x5', '145x5', '145x5')]]),
  workout('d-3', '2026-11-14', [['deadlift', sets('145x5', '545x5', '145x4')]]),
];
const e9Input = () => input({ workouts: E9(), rows: ['deadlift'], prescriptions: [rx('C1', 'deadlift', 3, 5, [2, 3])] });
const E9_SLIPS = [ref('d-3', 1, '2026-11-14', 545, 5), ref('d-2', 0, '2026-11-07', 245, 5)];

// [STR 6] E21: one return session after a six-week break.
const E21 = () => [
  workout('r-1', '2026-10-01', [['squat', sets('100x5', '100x5', '100x5')]]),
  workout('r-2', '2026-10-04', [['squat', sets('100x5', '100x5', '100x5')]]),
  workout('r-3', '2026-11-19', [['squat', sets('90x5', '90x5', '90x4')]]),
];

// [STR 6] E22: three July bench sessions, then a return session on 11-18 (121 kg is 121 lb logged as kilograms).
const E22 = (top = '121') => [
  workout('j-1', '2026-07-01', [['bench', sets('80x8', '80x8', '80x7')]]),
  workout('j-2', '2026-07-04', [['bench', sets('80x8', '80x8', '80x7')]]),
  workout('j-3', '2026-07-08', [['bench', sets('80x8', '80x8', '80x7')]]),
  workout('k-1', '2026-11-18', [['bench', sets(`${top}x8`, `${top}x8`, `${top}x7`)]]),
];

// ---------------------------------------------------------------------------------------------------------------

describe('the package exports (DESIGN.md 4.6)', () => {
  for (const name of [
    'summarizeHistory', 'buildStrengthInput', 'startingLoads', 'estimateStrength', 'gapDiscount', 'isOlderAdult', 'rirOfSet',
    'experienceForLoading', 'voteUnit', 'voteDumbbellConvention',
  ]) {
    test(`${name} is exported as a function`, () => assert.equal(typeof exported(name), 'function'));
  }
});

describe('rirOfSet: reps in reserve per set, first match wins [STR 2.4, 6.2; test list items 1 and 2]', () => {
  const normal = (reps, rpe = null, extra = {}) => ({ type: 'normal', weight_kg: 80, reps, rpe, ...extra });

  test("RPE maps to the low end of Hevy's band: Hevy's eight values and 6.5 (R-07-094)", () => {
    for (const [rpe, rir] of [[6, 4], [6.5, 3], [7, 3], [7.5, 2], [8, 2], [8.5, 1], [9, 1], [9.5, 0], [10, 0]]) {
      assert.deepEqual(rirOfSet(normal(8, rpe), [], true, R), [rir, 'rpe'], `RPE ${rpe}`);
    }
  });

  test('a number inside 6 to 10 that Hevy does not offer is read by the same formula, without crashing (R-07-093)', () => {
    assert.deepEqual(rirOfSet(normal(8, 8.25), [], true, R), [1, 'rpe']);
  });

  test('RPE outside 6 to 10, null or absent counts as not logged', () => {
    for (const rpe of [5, 5.5, 10.5, 11, null, undefined, Number.NaN]) {
      const set = normal(8, rpe);
      if (rpe === undefined) delete set.rpe;
      assert.deepEqual(rirOfSet(set, [], true, R), [0, 'assumed'], `RPE ${rpe}`);
      assert.deepEqual(rirOfSet(set, [{ reps: 8 }], true, R), [1, 'reps_held'], `RPE ${rpe}, reps held`);
    }
  });

  test('a failure set is 0 reps in reserve, with no RPE and over a logged RPE (R-07-095)', () => {
    assert.deepEqual(rirOfSet({ type: 'failure', weight_kg: 55, reps: 9, rpe: null }, [{ reps: 9 }], true, R), [0, 'failure']);
    assert.deepEqual(rirOfSet({ type: 'failure', weight_kg: 55, reps: 9, rpe: 7 }, [], true, R), [0, 'failure']);
    assert.deepEqual(rirOfSet({ type: 'failure', weight_kg: 55, reps: 9, rpe: null }, [], false, R), [0, 'failure']);
  });

  test('the set before a drop set is 0 when the order is known; a logged RPE comes first', () => {
    assert.deepEqual(rirOfSet(normal(10, null, { beforeDropset: true }), [{ reps: 12 }], true, R), [0, 'before_dropset']);
    assert.deepEqual(rirOfSet(normal(10, 7, { beforeDropset: true }), [], true, R), [3, 'rpe']);
  });

  test('a later set at the same load: 1 when any matched the reps, else 0', () => {
    assert.deepEqual(rirOfSet(normal(8), [{ reps: 8 }], true, R), [1, 'reps_held']);
    assert.deepEqual(rirOfSet(normal(8), [{ reps: 7 }, { reps: 9 }], true, R), [1, 'reps_held']);
    assert.deepEqual(rirOfSet(normal(8), [{ reps: 7 }, { reps: 6 }], true, R), [0, 'reps_fell']);
  });

  test('order unknown disables before_dropset, reps_held and reps_fell (E1b)', () => {
    assert.deepEqual(rirOfSet(normal(8, null, { beforeDropset: true }), [{ reps: 8 }], false, R), [0, 'assumed']);
    assert.deepEqual(rirOfSet(normal(8), [{ reps: 6 }], false, R), [0, 'assumed']);
    assert.deepEqual(rirOfSet(normal(8, 8), [{ reps: 6 }], false, R), [2, 'rpe']);
  });

  test('the reps-held credit comes from the rules file', () => {
    const rules = makeRules({ 'startingLoad.rir': { ...R.get('startingLoad.rir'), repsHeld: 2 } });
    assert.deepEqual(rirOfSet(normal(8), [{ reps: 8 }], true, rules), [2, 'reps_held']);
  });
});

describe('gapDiscount [STR 2.7, 6.2; test list item 7; PRO 2.15, E12]', () => {
  const table = [
    [0, 0], [21, 0], [22, 0.1 / 35], [30, 0.9 / 35], [44, 2.3 / 35], [45, 2.4 / 35], [52, 3.1 / 35], [56, 0.1],
    [60, 0.1 + 0.4 / 126], [100, 0.1 + 4.4 / 126], [120, 0.1 + 6.4 / 126], [182, 0.2], [250, 0.2 + 6.8 / 183],
    [365, 0.3], [500, 0.3], [730, 0.3],
  ];

  test('piecewise linear through (21, 0), (56, 0.10), (182, 0.20), (365, 0.30), flat to 730', () => {
    for (const [days, d] of table) near(gapDiscount(days, false, false, R), d, D4, `${days} days`);
    near(gapDiscount(22, false, false, R), 0.0029, D4, '6.2: 22 days');
    near(gapDiscount(100, false, false, R), 0.1349, D4, '6.2: 100 days');
    near(gapDiscount(250, false, false, R), 0.2372, D4, '6.2: 250 days');
  });

  test('above staleAfterDays there is no estimate: null', () => {
    for (const [pattern, older] of [[false, false], [true, false], [false, true], [true, true]]) {
      assert.equal(gapDiscount(731, pattern, older, R), null);
      assert.equal(gapDiscount(1000, pattern, older, R), null);
    }
  });

  test('halved when the pattern was trained recently, x1.5 for an older adult, capped at 0.40', () => {
    near(gapDiscount(100, true, false, R), 0.0675, D4, 'pattern, 100 days');
    near(gapDiscount(45, true, false, R), 0.0343, D4, 'pattern, 45 days (PRO E12)');
    near(gapDiscount(100, false, true, R), 0.2024, D4, 'older adult, 100 days');
    near(gapDiscount(100, true, true, R), 0.1349 * 0.75, D4, 'both, 100 days');
    near(gapDiscount(300, false, true, R), 1.5 * (0.2 + 11.8 / 183), D4, 'older adult, 300 days');
    near(gapDiscount(365, false, true, R), 0.4, D4, 'older adult, 365 days (cap)');
    near(gapDiscount(730, false, true, R), 0.4, D4, 'older adult, 730 days (cap)');
    assert.equal(gapDiscount(10, true, true, R), 0);
  });

  test('every number comes from the rules file', () => {
    const rules = makeRules({
      'startingLoad.gapKnots': [[14, 0], [42, 0.2], [400, 0.4]],
      'startingLoad.staleAfterDays': 500,
      'startingLoad.patternActive': { days: 21, factor: 0.25 },
      'startingLoad.olderAdult': { age: 65, factor: 2 },
      'startingLoad.maxGapDiscount': 0.45,
    });
    near(gapDiscount(14, false, false, rules), 0, 1e-9, 'first knot');
    near(gapDiscount(28, false, false, rules), 0.1, D4, 'between the first knots');
    near(gapDiscount(221, false, false, rules), 0.3, D4, 'between the last knots');
    near(gapDiscount(450, false, false, rules), 0.4, D4, 'flat after the last knot');
    assert.equal(gapDiscount(501, false, false, rules), null);
    near(gapDiscount(28, true, false, rules), 0.025, D4, 'pattern factor 0.25');
    near(gapDiscount(221, false, true, rules), 0.45, D4, 'age factor 2: 0.6, capped at 0.45');
  });
});

describe('isOlderAdult [DESIGN 4.6; R-10-060, R-07-065]', () => {
  test('ageYears decides when given; otherwise the range 65_plus', () => {
    assert.equal(isOlderAdult({ ageRange: null, ageYears: 70 }, R), true);
    assert.equal(isOlderAdult({ ageRange: null, ageYears: 65 }, R), true);
    assert.equal(isOlderAdult({ ageRange: null, ageYears: 64 }, R), false);
    assert.equal(isOlderAdult({ ageRange: '65_plus', ageYears: null }, R), true);
    assert.equal(isOlderAdult({ ageRange: '65_plus', ageYears: 64 }, R), false);
    assert.equal(isOlderAdult({ ageRange: '40_64', ageYears: null }, R), false);
    assert.equal(isOlderAdult({ ageRange: null, ageYears: null }, R), false);
  });

  test('the range counts only while the rules age is at most 65', () => {
    const at70 = makeRules({ 'startingLoad.olderAdult': { age: 70, factor: 1.5 } });
    assert.equal(isOlderAdult({ ageRange: '65_plus', ageYears: null }, at70), false);
    assert.equal(isOlderAdult({ ageRange: null, ageYears: 70 }, at70), true);
    assert.equal(isOlderAdult({ ageRange: null, ageYears: 69 }, at70), false);
    const at60 = makeRules({ 'startingLoad.olderAdult': { age: 60, factor: 1.5 } });
    assert.equal(isOlderAdult({ ageRange: '65_plus', ageYears: null }, at60), true);
  });
});

describe('experienceForLoading: the more conservative of stated and history [STR 2.14; R-07-016, test list item 9]', () => {
  const level = (stated, apparent, days) => experienceForLoading({ stated, apparent, daysSinceLastWorkout: days }, R);

  test('agreement gives that level and no note', () => {
    assert.deepEqual(level('intermediate', 'intermediate', 2), { level: 'intermediate', note: null });
    assert.deepEqual(level('advanced', 'advanced', 42), { level: 'advanced', note: null });
  });

  test('a disagreement takes the lower rank and names both (E4, E17)', () => {
    for (const [stated, apparent, used] of [['beginner', 'intermediate', 'beginner'], ['advanced', 'beginner', 'beginner'], ['intermediate', 'advanced', 'intermediate']]) {
      const x = level(stated, apparent, 3);
      assert.equal(x.level, used, `${stated} against ${apparent}`);
      assert.equal(typeof x.note, 'string');
      assert.ok(x.note.includes(stated) && x.note.includes(apparent), `the note names both: ${x.note}`);
    }
  });

  test('more than 42 days without any workout adds "returning", which ranks below intermediate', () => {
    assert.equal(level('advanced', 'advanced', 43).level, 'returning');
    assert.equal(level('intermediate', 'advanced', 100).level, 'returning');
    assert.equal(level('beginner', 'intermediate', 100).level, 'beginner');
    assert.equal(level('returning', 'advanced', 3).level, 'returning');
    assert.equal(level(null, null, 50).level, 'returning');
  });

  test('missing inputs: the ones present decide; none present is unknown (treated as cautious)', () => {
    assert.equal(level(null, 'advanced', 5).level, 'advanced');
    assert.equal(level('intermediate', null, null).level, 'intermediate');
    assert.deepEqual(level(null, null, null), { level: 'unknown', note: null });
    assert.deepEqual(level(null, null, 10), { level: 'unknown', note: null });
  });

  test('the returning threshold comes from the rules file', () => {
    const rules = makeRules({ 'startingLoad.returningAfterDays': 28 });
    assert.equal(experienceForLoading({ stated: 'advanced', apparent: 'advanced', daysSinceLastWorkout: 29 }, rules).level, 'returning');
  });
});

describe('worked examples: the strength estimate [STR 6, E1 to E10, E21, E22]', () => {
  test('E1: lower median of the last three sessions within 84 days, basis 77.5 x 8 with one rep held', () => {
    const r = only(e1Input());
    assert.equal(r.status, 'ok');
    assert.equal(r.key, 'A1');
    assert.equal(r.templateId, '79D0BB3A');
    const s = r.strength;
    assert.equal(s.kind, 'load');
    assert.equal(s.source, 'own_history');
    near(s.e1rmKg, 100.75, D4, 'e1rmKg');
    near(s.e1rmAtLastSessionKg, 100.75, D4, 'e1rmAtLastSessionKg');
    assert.equal(s.display.unit, 'kg');
    near(s.display.e1rm, 100.75, D4, 'display.e1rm');
    assert.deepEqual(pick(s.basisSet, ['workoutId', 'date', 'weightKg', 'reps', 'rpe', 'rir', 'rirSource']), {
      workoutId: 'w-002', date: '2026-11-15', weightKg: 77.5, reps: 8, rpe: null, rir: 1, rirSource: 'reps_held',
    });
    nearList(s.sessionScores, [101.3333, 100.75, 98.1667], 'sessionScores');
    assert.equal(s.sessionsUsed, 3);
    assert.equal(s.lastTrained, '2026-11-19');
    assert.equal(s.gapDays, 2);
    near(s.gapDiscount, 0, 1e-12, 'gapDiscount');
    near(s.heaviestRecentKg, 80, 1e-9, 'heaviestRecentKg');
    assertRefs(s.setAside, [], 'setAside');
    assertRefs(s.possibleTypos, [], 'possibleTypos');
    assert.equal(flagsOf(r).size, 0, `no flags: ${[...flagsOf(r)]}`);
    assert.equal(r.start.confidence, 'high');
  });

  test('E1b: read from exercise_history (order unknown), every set is assumed: 98.1667, medium', () => {
    const r = only(e1Input({ orderKnown: false }));
    near(r.strength.e1rmKg, 98.1667, D4, 'e1rmKg');
    nearList(r.strength.sessionScores, [101.3333, 98.1667, 98.1667], 'sessionScores');
    assert.deepEqual(pick(r.strength.basisSet, ['workoutId', 'date', 'rir', 'rirSource']), { workoutId: 'w-002', date: '2026-11-15', rir: 0, rirSource: 'assumed' });
    assert.equal(r.start.confidence, 'medium');
    assert.equal(r.start.weightKg, 67.5);
  });

  test('E2: RPE 8 reads as 2 and 7.5 as 2: 144.9167, high', () => {
    const workouts = [
      workout('s-1', '2026-11-18', [['squat', sets('120x5@8', '120x5@8.5', '120x5@9')]]),
      workout('s-2', '2026-11-14', [['squat', sets('117.5x5@8', '117.5x5@8', '117.5x5@9')]]),
      workout('s-3', '2026-11-11', [['squat', sets('115x5@7.5', '115x5@8', '115x5@8.5')]]),
    ];
    const r = only(input({ workouts, rows: ['squat'], profile: { experienceStated: 'advanced', experienceApparent: 'advanced' }, prescriptions: [rx('B1', 'squat', 3, 5, [2, 3])] }));
    nearList(r.strength.sessionScores, [148, 144.9167, 141.8333], 'sessionScores');
    near(r.strength.e1rmKg, 144.9167, D4, 'e1rmKg');
    assert.deepEqual(pick(r.strength.basisSet, ['workoutId', 'weightKg', 'reps', 'rpe', 'rir', 'rirSource']), { workoutId: 's-2', weightKg: 117.5, reps: 5, rpe: 8, rir: 2, rirSource: 'rpe' });
    assert.equal(r.start.confidence, 'high');
  });

  test('E9: both extra-digit slips are set aside at 1.6 x their sessions\' level: 169.1667, 174.0, 168.0; medium (D-022)', () => {
    const r = only(e9Input());
    nearList(r.strength.sessionScores, [169.1667, 174, 168], 'sessionScores');
    near(r.strength.e1rmKg, 169.1667, D4, 'e1rmKg');
    assert.deepEqual(pick(r.strength.basisSet, ['workoutId', 'weightKg', 'reps', 'rir', 'rirSource']), { workoutId: 'd-3', weightKg: 145, reps: 5, rir: 0, rirSource: 'reps_fell' });
    assertRefs(r.strength.setAside, E9_SLIPS, 'setAside: the 545 and 245 sets');
    assertRefs(r.strength.possibleTypos, [], 'possibleTypos');
    assert.ok(flagsOf(r).has('possible_typo'));
    near(r.strength.heaviestRecentKg, 145, 1e-9, 'heaviestRecentKg (the cap 159.5 does not bind)');
    assert.ok(!flagsOf(r).has('jump_cap'));
    assert.equal(r.start.confidence, 'medium');
    assert.equal(r.start.weightKg, 132.5);
  });

  test('E9b: a lone top set after light warm-ups logged as normal is kept (the guard compares sessions)', () => {
    const ramp = (top) => sets('20x10', '20x10', '40x5', '60x3', top);
    const workouts = [
      workout('q-1', '2026-11-18', [['squat', ramp('100x5')]]),
      workout('q-2', '2026-11-14', [['squat', ramp('100x5')]]),
      workout('q-3', '2026-11-11', [['squat', ramp('97.5x5')]]),
    ];
    const r = only(input({ workouts, rows: ['squat'], prescriptions: [rx('A0', 'squat', 5, 8, [2, 3])] }));
    nearList(r.strength.sessionScores, [116.6667, 116.6667, 113.75], 'sessionScores');
    near(r.strength.e1rmKg, 116.6667, D4, 'e1rmKg');
    assert.equal(r.strength.basisSet.workoutId, 'q-1');
    assertRefs(r.strength.setAside, [], 'setAside');
    assert.ok(!flagsOf(r).has('possible_typo'));
    assert.equal(r.start.confidence, 'medium');
    assert.equal(r.start.weightKg, 87.5);
    assert.equal(r.start.expectedReps, 7);
  });

  test('E9c: a typo in the only session: the within-session guard sets the 500 set aside; low', () => {
    const workouts = [workout('o-1', '2026-11-16', [['ohp', sets('50x6', '50x6', '500x6')]])];
    const r = only(input({ workouts, rows: ['ohp'], prescriptions: [rx('D1', 'ohp', 6, 10)] }));
    near(r.strength.e1rmKg, 61.6667, D4, 'e1rmKg');
    assert.deepEqual(pick(r.strength.basisSet, ['reps', 'weightKg', 'rir', 'rirSource']), { reps: 6, weightKg: 50, rir: 1, rirSource: 'reps_held' });
    assertRefs(r.strength.setAside, [ref('o-1', 2, '2026-11-16', 500, 6)], 'setAside');
    assert.ok(flagsOf(r).has('possible_typo'));
    assert.equal(r.strength.sessionsUsed, 1);
    assert.equal(r.start.confidence, 'low');
    assert.equal(r.start.weightKg, 45);
  });

  test('E10: high-rep sessions only: they make the estimate, with a confidence drop', () => {
    const workouts = [
      workout('t-1', '2026-11-18', [['squat', sets('60x20', '60x20')]]),
      workout('t-2', '2026-11-14', [['squat', sets('60x20', '60x18')]]),
      workout('t-3', '2026-11-11', [['squat', sets('57.5x20', '57.5x20')]]),
    ];
    const r = only(input({ workouts, rows: ['squat'], prescriptions: [rx('A0', 'squat', 3, 5, [2, 3])] }));
    nearList(r.strength.sessionScores, [102, 100, 97.75], 'sessionScores');
    near(r.strength.e1rmKg, 100, D4, 'e1rmKg');
    assert.deepEqual(pick(r.strength.basisSet, ['workoutId', 'reps', 'rirSource']), { workoutId: 't-2', reps: 20, rirSource: 'reps_fell' });
    assert.equal(r.start.confidence, 'medium');
  });

  test('E21: one return session after a 46-day break: the window ends at the break, 108.0, medium (persona 5)', () => {
    const r = only(input({ workouts: E21(), rows: ['squat'], prescriptions: [rx('A0', 'squat', 6, 10)] }));
    assert.equal(r.status, 'ok');
    nearList(r.strength.sessionScores, [108], 'sessionScores');
    assert.equal(r.strength.sessionsUsed, 1);
    near(r.strength.e1rmAtLastSessionKg, 108, D4, 'e1rmAtLastSessionKg');
    near(r.strength.e1rmKg, 108, D4, 'e1rmKg');
    assert.deepEqual(pick(r.strength.basisSet, ['workoutId', 'date', 'weightKg', 'reps', 'rir', 'rirSource']), {
      workoutId: 'r-3', date: '2026-11-19', weightKg: 90, reps: 5, rir: 1, rirSource: 'reps_held',
    });
    assert.equal(r.strength.lastTrained, '2026-11-19');
    assert.equal(r.strength.gapDays, 2);
    near(r.strength.gapDiscount, 0, 1e-12, 'gapDiscount');
    near(r.strength.heaviestRecentKg, 90, 1e-9, 'heaviestRecentKg');
    assertRefs(r.strength.setAside, [], 'setAside: 10-04 and 10-01 brought forward (111.4286, 110.4) give limits 176.64 and 55.2');
    assert.ok(!flagsOf(r).has('possible_typo'));
    assert.equal(r.start.confidence, 'medium');
  });

  test('E22: pounds logged as kilograms on the return session are set aside against the July sessions brought forward: no_history', () => {
    const r = only(input({ workouts: E22(), rows: ['bench'], prescriptions: BENCH_8_12() }));
    assert.equal(r.status, 'no_history');
    const flags = flagsOf(r);
    assert.ok(flags.has('all_sets_set_aside'), `flags ${[...flags]}`);
    assert.ok(flags.has('possible_typo'), `flags ${[...flags]}`);
    assertRefs(r.strength.setAside, [ref('k-1', 0, '2026-11-18', 121, 8), ref('k-1', 1, '2026-11-18', 121, 8), ref('k-1', 2, '2026-11-18', 121, 7)], 'setAside');
    assertRefs(r.strength.possibleTypos, [], 'possibleTypos');
    assert.deepEqual(pick(r.strength, ['kind', 'source', 'lastTrained', 'gapDays']), { kind: 'load', source: null, lastTrained: '2026-11-18', gapDays: 3 });
    assert.equal(r.start.weightKg, null);
    assert.equal(r.start.confidence, null);
    assertFind(r.start.noteInstruction, 10, 2);
    const text = JSON.stringify(r);
    for (const id of ['j-1', 'j-2', 'j-3']) assert.ok(!text.includes(id), `${id} appears in the result`);
  });

  test('E22 logged correctly (55 kg): the July level 86.9143 sets nothing aside; 71.5, medium', () => {
    const r = only(input({ workouts: E22('55'), rows: ['bench'], prescriptions: BENCH_8_12() }));
    assert.equal(r.status, 'ok');
    near(r.strength.e1rmKg, 71.5, D4, 'e1rmKg');
    assert.equal(r.strength.sessionsUsed, 1);
    assert.equal(r.strength.basisSet.workoutId, 'k-1');
    assertRefs(r.strength.setAside, [], 'setAside');
    assert.ok(!flagsOf(r).has('possible_typo'));
    assert.equal(r.start.confidence, 'medium');
    assert.equal(r.start.weightKg, 50);
    assert.equal(r.start.expectedReps, 10);
  });
});

describe('step A: sessions and working sets [STR 2.2; test list item 3]', () => {
  test('heavy warm-up-typed sets change nothing (R-07-090)', () => {
    const workouts = E1();
    workouts[0].exercises[0].sets = sets('w120x5', '40x10', '60x5', '80x8', '80x7', '80x6');
    const r = only(e1Input({ workouts }));
    near(r.strength.e1rmKg, 100.75, D4, 'e1rmKg');
    near(r.strength.heaviestRecentKg, 80, 1e-9, 'heaviestRecentKg');
    assert.equal(r.start.weightKg, 70);
  });

  test('zero-rep and null-rep sets are dropped and do not make a training day (R-07-099)', () => {
    const workouts = [...E1(), workout('w-000', '2026-11-20', [['bench', sets('80x0', '80xn', '80x0')]])];
    const r = only(e1Input({ workouts }));
    near(r.strength.e1rmKg, 100.75, D4, 'e1rmKg');
    nearList(r.strength.sessionScores, [101.3333, 100.75, 98.1667], 'sessionScores');
    assert.equal(r.strength.lastTrained, '2026-11-19');
    assert.equal(r.strength.gapDays, 2);
  });

  test('drop sets are left out and mark the set before them; an entry of drop sets only reads as normal sets', () => {
    const onlyDrops = [workout('x-1', '2026-11-19', [['bench', sets('d80x8', 'd70x8', 'd60x8')]])];
    const r = only(input({ workouts: onlyDrops, rows: ['bench'], prescriptions: BENCH_8_12() }));
    near(r.strength.e1rmKg, 101.3333, D4, '6.3: three drop sets score 101.3333');
  });

  test('unknown set types are left out; a missing type reads as normal', () => {
    const workouts = E1();
    workouts[0].exercises[0].sets.push({ index: 5, type: 'superset_round', weight_kg: 150, reps: 5, rpe: null, duration_seconds: null, distance_meters: null });
    const untyped = workouts[1].exercises[0].sets;
    for (const s of untyped) delete s.type;
    const r = only(e1Input({ workouts }));
    near(r.strength.heaviestRecentKg, 80, 1e-9, 'the 150 kg set of an unknown type is not a working set');
    nearList(r.strength.sessionScores, [101.3333, 100.75, 98.1667], 'sessionScores');
  });

  test('reps above 30 are left out of load maths; 30 counts', () => {
    const at = (reps) => only(input({
      workouts: [workout('r-1', '2026-11-19', [['bench', sets(`50x${reps}`, '40x10', '40x10')]])],
      rows: ['bench'], prescriptions: BENCH_8_12(),
    }));
    near(at(31).strength.heaviestRecentKg, 40, 1e-9, '31 reps');
    near(at(30).strength.heaviestRecentKg, 50, 1e-9, '30 reps');
  });

  test('weight_reps sets without a usable weight: null, 0 or above 1,000 kg; none left is no_history (6.3)', () => {
    for (const specs of [['-x8', '-x8'], ['0x8', '0x8'], ['1450x5']]) {
      const r = only(input({ workouts: [workout('n-1', '2026-11-19', [['bench', sets(...specs)]])], rows: ['bench'], prescriptions: BENCH_8_12() }));
      assert.equal(r.status, 'no_history', specs.join(','));
      assert.ok(flagsOf(r).has('no_usable_weights'), specs.join(','));
      assert.equal(r.start?.weightKg ?? null, null);
      assert.deepEqual(pick(r.strength, ['kind', 'source', 'lastTrained', 'gapDays']), { kind: 'load', source: null, lastTrained: '2026-11-19', gapDays: 2 }, `${specs.join(',')}: A5 counts an unusable set as trained`);
    }
    // D-094 changed this case: 1,000 kg is still a usable weight, but on a barbell it is above the class's plausible
    // load (600 kg), so with no related lift it is set aside as a possible typo, not dropped as unusable; the user can
    // keep it.
    const lone = (extra = {}) => only(input({ workouts: [workout('n-2', '2026-11-19', [['bench', sets('1000x1', '-x8')]])], rows: ['bench'], prescriptions: BENCH_8_12(), ...extra }));
    const typo = lone();
    assert.equal(typo.status, 'no_history', 'a lone 1,000 kg bench is set aside');
    assertRefs(typo.strength.setAside, [ref('n-2', 0, '2026-11-19', 1000, 1)], 'setAside');
    assert.ok(flagsOf(typo).has('possible_typo'));
    assert.ok(!flagsOf(typo).has('no_usable_weights'), 'set aside as a possible typo, not as an unusable weight');
    assert.equal(typo.start?.weightKg ?? null, null);
    const kept = lone({ overrides: { keepSets: [{ workoutId: 'n-2', exerciseIndex: 0, setIndex: 0 }] } });
    assert.equal(kept.status, 'ok', '1,000 kg is the last usable weight: the user can keep it');
  });

  test('a session after asOf is ignored and flagged future_session', () => {
    const workouts = [...E1(), workout('w-005', '2026-11-25', [['bench', sets('100x8', '100x8')]])];
    const r = only(e1Input({ workouts }));
    assert.ok(flagsOf(r).has('future_session'));
    near(r.strength.e1rmKg, 100.75, D4, 'e1rmKg');
    assert.equal(r.strength.lastTrained, '2026-11-19');
    assert.equal(r.start.weightKg, 70);
  });

  test('excludeWorkoutIds skips a whole workout', () => {
    const r = only(e1Input({ overrides: { excludeWorkoutIds: ['w-001'] } }));
    near(r.strength.e1rmKg, 98.1667, D4, 'e1rmKg');
    assert.equal(r.strength.lastTrained, '2026-11-15');
    assert.equal(r.strength.sessionsUsed, 2);
    assert.equal(r.start.weightKg, 67.5);
    assert.equal(r.start.expectedReps, 11);
  });

  test('excludeSets skips one set: E9c without the 500 set has nothing to set aside', () => {
    const workouts = [workout('o-1', '2026-11-16', [['ohp', sets('50x6', '50x6', '500x6')]])];
    const r = only(input({ workouts, rows: ['ohp'], prescriptions: [rx('D1', 'ohp', 6, 10)], overrides: { excludeSets: [{ workoutId: 'o-1', exerciseIndex: 0, setIndex: 2 }] } }));
    near(r.strength.e1rmKg, 61.6667, D4, 'e1rmKg');
    assertRefs(r.strength.setAside, [], 'setAside');
    assert.ok(!flagsOf(r).has('possible_typo'));
    assert.equal(r.start.confidence, 'low', 'one session and no effort evidence');
  });

  test("history logged under one of the entry's aliases counts as the template (PLATFORM-FACTS 4.3)", () => {
    const workouts = E1();
    workouts[1].exercises[0].exercise_template_id = 'B0A0C0D0';
    workouts[2].exercises[0].exercise_template_id = 'B0A0C0D0';
    const inp = e1Input({ workouts });
    inp.database['79D0BB3A'].aliases = ['B0A0C0D0'];
    inp.templates.B0A0C0D0 = { type: 'weight_reps', equipment: 'barbell', is_custom: false };
    const r = only(inp);
    near(r.strength.e1rmKg, 100.75, D4, 'e1rmKg');
    assert.equal(r.strength.sessionsUsed, 3);
    assert.equal(r.strength.basisSet.workoutId, 'w-002');
  });

  test('the same exercise twice in one workout is one session; RIR comparisons stay within each entry', () => {
    const workouts = E1();
    workouts[0] = workout('w-001', '2026-11-19', [['bench', sets('40x10', '60x5', '80x8')], ['squat', sets('100x5')], ['bench', sets('80x7', '80x6')]]);
    const r = only(input({ workouts, rows: ['bench', 'squat'], prescriptions: BENCH_8_12() }));
    assert.equal(r.strength.sessionsUsed, 3);
    nearList(r.strength.sessionScores, [101.3333, 100.75, 98.1667], 'sessionScores');
    assert.equal(r.start.weightKg, 70);
    assert.equal(r.start.confidence, 'high', 'the second entry still shows falling reps');
  });

  test('an absent rpe key means not recorded (R-07-093)', () => {
    const workouts = E1();
    for (const w of workouts) for (const x of w.exercises) for (const s of x.sets) delete s.rpe;
    const r = only(e1Input({ workouts }));
    near(r.strength.e1rmKg, 100.75, D4, 'e1rmKg');
    assert.equal(r.start.weightKg, 70);
  });
});

describe('step D: the best set of a session [STR 2.5; test list item 4]', () => {
  test('sets of 12 reps or fewer are preferred over a higher-scoring longer set', () => {
    const r = only(input({ workouts: [workout('p-1', '2026-11-19', [['bench', sets('60x20', '70x8')]])], rows: ['bench'], prescriptions: BENCH_8_12() }));
    near(r.strength.e1rmKg, 88.6667, D4, 'e1rmKg');
    assert.equal(r.strength.basisSet.reps, 8);
  });

  test('equal scores go to the earlier set', () => {
    const at = (a, b) => only(input({ workouts: [workout('p-2', '2026-11-19', [['bench', sets(a, b)]])], rows: ['bench'], prescriptions: BENCH_8_12() }));
    const first = at('60x12@7', '60x11@6');
    near(first.strength.e1rmKg, 90, 1e-9, 'e1rmKg');
    assert.equal(first.strength.basisSet.reps, 12);
    assert.equal(at('60x11@6', '60x12@7').strength.basisSet.reps, 11);
  });

  test('a 20-rep session moves the estimate less than an 8-rep session of equal score (R-07-096)', () => {
    const base = [
      workout('h-2', '2026-11-15', [['bench', sets('80x9', '80x8')]]),
      workout('h-1', '2026-11-12', [['bench', sets('75x8', '75x7')]]),
    ];
    const withNewest = (newest) => only(input({ workouts: [workout('h-3', '2026-11-19', [['bench', sets(...newest)]]), ...base], rows: ['bench'], prescriptions: BENCH_8_12() }));
    const without = only(input({ workouts: base, rows: ['bench'], prescriptions: BENCH_8_12() }));
    const eight = withNewest(['90x8', '90x7']);
    const twenty = withNewest(['68.4x20', '68.4x19']);
    near(without.strength.e1rmKg, 95, D4, 'without the newest session');
    near(eight.strength.e1rmKg, 104, D4, 'with an 8-rep session scoring 114');
    near(twenty.strength.e1rmKg, 95, D4, 'with a 20-rep session scoring 114');
    assert.ok(Math.abs(twenty.strength.e1rmKg - without.strength.e1rmKg) < Math.abs(eight.strength.e1rmKg - without.strength.e1rmKg));
  });

  test('effort evidence: RPE 7 or more counts, RPE 6 only bounds the reserve', () => {
    const history = (rpe) => [1, 4, 7].map((k, i) => workout(`e-${i}`, `2026-11-${String(19 - k).padStart(2, '0')}`, [['bench', sets(`80x8@${rpe}`, `80x8@${rpe}`, `80x7@${rpe}`)]]));
    assert.equal(only(input({ workouts: history(6), rows: ['bench'], prescriptions: BENCH_8_12() })).start.confidence, 'medium');
    assert.equal(only(input({ workouts: history(7), rows: ['bench'], prescriptions: BENCH_8_12() })).start.confidence, 'high');
  });
});

describe('step E1: the window [STR 2.6; test list item 5; D-022; R-07-089, R-07-091]', () => {
  const day = (offset) => isoOf(dayOf('2026-11-19') - offset);
  const same = (ids) => ids.map(([id, offset]) => workout(id, day(offset), [['bench', sets('80x8', '80x8', '80x7')]]));
  const used = (ids, rules = R) => only(input({ workouts: same(ids), rows: ['bench'], prescriptions: BENCH_8_12() }), rules).strength.sessionsUsed;

  test('the window ends at the first gap of more than gapKnots[0][0] days: a 21-day gap keeps both sides, a 22-day gap does not', () => {
    assert.equal(used([['a', 0], ['b', 21]]), 2);
    assert.equal(used([['a', 0], ['b', 22]]), 1);
  });

  test('the break is a gap between consecutive sessions: sessions 20 days apart stay together, at most three', () => {
    assert.equal(used([['a', 0], ['b', 20], ['c', 40], ['d', 60]]), 3);
  });

  test('sessions before the first break never count, however close together they are', () => {
    assert.equal(used([['a', 0], ['b', 25], ['c', 27], ['d', 30]]), 1);
  });

  test('the break follows the first knot: with it at 30 days a 25-day gap keeps both sides', () => {
    const rules = makeRules({ 'startingLoad.gapKnots': [[30, 0], [56, 0.1], [182, 0.2], [365, 0.3]] });
    assert.equal(used([['a', 0], ['b', 25]], rules), 2);
  });

  test('window.days bounds the window from the newest session, inclusive; window.sessions caps it', () => {
    const month = makeRules({ 'startingLoad.window': { days: 30, sessions: 3 } });
    assert.equal(used([['a', 0], ['b', 15], ['c', 30]], month), 3);
    assert.equal(used([['a', 0], ['b', 15], ['c', 31]], month), 2);
    const two = makeRules({ 'startingLoad.window': { days: 84, sessions: 2 } });
    assert.equal(used([['a', 0], ['b', 7], ['c', 14]], two), 2);
  });

  test('a session outside the window does not drive the estimate (E1 with and without 07-01)', () => {
    const r = only(e1Input({ workouts: E1().slice(0, 3) }));
    near(r.strength.e1rmKg, 100.75, D4, 'e1rmKg');
    assert.equal(r.start.weightKg, 70);
  });

  test('the same session placed recently moves the estimate; placed long ago it does not', () => {
    const workouts = E1();
    workouts[3] = workout('w-004', '2026-11-17', [['bench', sets('90x8', '90x8', '90x8')]]);
    near(only(e1Input({ workouts })).strength.e1rmKg, 101.3333, D4, '90 x 8 on 11-17');
  });

  test('E21 against the old reading: the pre-break median (120.0) is not used, so 90 x 5 x 3 stays above the load', () => {
    const r = only(input({ workouts: E21(), rows: ['squat'], prescriptions: [rx('A0', 'squat', 6, 10)] }));
    near(r.strength.e1rmKg, 108, D4, 'e1rmKg');
    assert.ok(r.start.weightKg < 90, `${r.start.weightKg} kg`);
  });

  test('two workouts on one UTC day are separate sessions, the later start first', () => {
    const workouts = [...E1(), workout('w-000', '2026-11-19', [['bench', sets('70x8', '70x8')]], '08:00:00+00:00')];
    const r = only(e1Input({ workouts }));
    nearList(r.strength.sessionScores, [101.3333, 91, 100.75], 'sessionScores');
    near(r.strength.e1rmKg, 100.75, D4, 'e1rmKg');
    assert.equal(r.strength.basisSet.workoutId, 'w-002');
  });

  test('ties in the median: the most recent tied session is the basis (E3, E12)', () => {
    const workouts = [
      workout('m-1', '2026-11-18', [['bench', sets('80x8', '80x7')]]),
      workout('m-2', '2026-11-14', [['bench', sets('80x8', '80x7')]]),
      workout('m-3', '2026-11-11', [['bench', sets('70x8', '70x7')]]),
    ];
    assert.equal(only(input({ workouts, rows: ['bench'], prescriptions: BENCH_8_12() })).strength.basisSet.workoutId, 'm-1');
  });
});

describe('step E2: the typo guard [STR 2.6; test list item 6; D-022; R-07-097, R-07-098]', () => {
  const good = (id, date) => workout(id, date, [['bench', sets('80x8', '80x8', '80x7')]]);
  const GOOD = () => [good('g-1', '2026-11-15'), good('g-2', '2026-11-12'), good('g-3', '2026-11-08')];

  test('keepSets exempts a set the user confirmed (E9c with the 500 set kept)', () => {
    const workouts = [workout('o-1', '2026-11-16', [['ohp', sets('50x6', '50x6', '500x6')]])];
    const r = only(input({ workouts, rows: ['ohp'], prescriptions: [rx('D1', 'ohp', 6, 10)], overrides: { keepSets: [{ workoutId: 'o-1', exerciseIndex: 0, setIndex: 2 }] } }));
    near(r.strength.e1rmKg, 600, D4, 'e1rmKg');
    assertRefs(r.strength.setAside, [], 'setAside');
    assert.equal(r.start.weightKg, 450);
  });

  test('the upward limit on loads is unitSlipRatio, not typoRatio: at 2 the 245 slip of E9 passes; typoRatio 3 changes nothing', () => {
    const at2 = only(e9Input(), makeRules({ 'startingLoad.unitSlipRatio': 2 }));
    nearList(at2.strength.sessionScores, [169.1667, 285.8333, 168], 'unitSlipRatio 2: sessionScores');
    assertRefs(at2.strength.setAside, [E9_SLIPS[0]], 'unitSlipRatio 2: only the 545 set');
    near(at2.strength.heaviestRecentKg, 245, 1e-9, 'unitSlipRatio 2: heaviestRecentKg');
    near(at2.strength.e1rmKg, 169.1667, D4, 'unitSlipRatio 2: the median outvotes the slip');
    const typo3 = only(e9Input(), makeRules({ 'startingLoad.typoRatio': 3 }));
    nearList(typo3.strength.sessionScores, [169.1667, 174, 168], 'typoRatio 3: sessionScores');
    assertRefs(typo3.strength.setAside, E9_SLIPS, 'typoRatio 3: setAside');
  });

  test('a downward slip (8 kg for 80) is outvoted and set aside: the same estimate as without it', () => {
    const slip = workout('slip', '2026-11-19', [['bench', sets('8x8', '8x8', '8x7')]]);
    const clean = only(input({ workouts: GOOD(), rows: ['bench'], prescriptions: BENCH_8_12() }));
    const slipped = only(input({ workouts: [slip, ...GOOD()], rows: ['bench'], prescriptions: BENCH_8_12() }));
    near(clean.strength.e1rmKg, 104, D4, 'without the slip');
    near(slipped.strength.e1rmKg, 104, D4, 'with the slip');
    assert.equal(slipped.start.weightKg, clean.start.weightKg);
    assert.equal(slipped.start.weightKg, 72.5);
    assert.ok(flagsOf(slipped).has('possible_typo'));
    assertRefs(slipped.strength.setAside, [ref('slip', 0, '2026-11-19', 8, 8), ref('slip', 1, '2026-11-19', 8, 8), ref('slip', 2, '2026-11-19', 8, 7)], 'setAside');
    assert.equal(slipped.strength.sessionsUsed, 2);
    assert.equal(slipped.start.confidence, 'medium');
  });

  test('the downward test keeps typoRatio (2): a 45 kg session among 80 kg sessions (0.56 times) is kept', () => {
    const light = workout('light', '2026-11-19', [['bench', sets('45x8', '45x8', '45x7')]]);
    const r = only(input({ workouts: [light, ...GOOD()], rows: ['bench'], prescriptions: BENCH_8_12() }));
    nearList(r.strength.sessionScores, [58.5, 104, 104], 'sessionScores');
    assert.equal(r.strength.sessionsUsed, 3);
    near(r.strength.e1rmKg, 104, D4, 'e1rmKg');
    assertRefs(r.strength.setAside, [], 'setAside');
    assert.ok(!flagsOf(r).has('possible_typo'));
    assert.equal(r.start.confidence, 'high');
  });

  test('two sessions ten times apart: neither is set aside, the lower makes the estimate, both best sets are disputed, low', () => {
    const workouts = [
      workout('p-1', '2026-11-19', [['bench', sets('80x8', '80x8', '80x7')]]),
      workout('p-2', '2026-11-15', [['bench', sets('8x8', '8x8', '8x7')]]),
    ];
    const r = only(input({ workouts, rows: ['bench'], prescriptions: BENCH_8_12() }));
    near(r.strength.e1rmKg, 10.4, D4, 'e1rmKg');
    assertRefs(r.strength.setAside, [], 'setAside');
    assertRefs(r.strength.possibleTypos, [ref('p-1', 0, '2026-11-19', 80, 8), ref('p-2', 0, '2026-11-15', 8, 8)], 'possibleTypos');
    assert.ok(flagsOf(r).has('possible_typo'));
    assert.equal(r.start.confidence, 'low');
    assert.equal(r.start.weightKg, null);
  });

  test('two sessions 1.67 times apart are in dispute on loads at unitSlipRatio 1.6, and agree at 2; the load is the same', () => {
    const workouts = [
      workout('q-1', '2026-11-19', [['bench', sets('100x8', '100x8', '100x7')]]),
      workout('q-2', '2026-11-15', [['bench', sets('60x8', '60x8', '60x7')]]),
    ];
    const disputed = only(input({ workouts, rows: ['bench'], prescriptions: BENCH_8_12() }));
    near(disputed.strength.e1rmKg, 78, D4, 'disputed: e1rmKg');
    assertRefs(disputed.strength.setAside, [], 'disputed: setAside');
    assertRefs(disputed.strength.possibleTypos, [ref('q-1', 0, '2026-11-19', 100, 8), ref('q-2', 0, '2026-11-15', 60, 8)], 'disputed: possibleTypos');
    assert.ok(flagsOf(disputed).has('possible_typo'));
    assert.equal(disputed.start.confidence, 'low');
    assert.equal(disputed.start.weightKg, 55);
    const agreed = only(input({ workouts, rows: ['bench'], prescriptions: BENCH_8_12() }), makeRules({ 'startingLoad.unitSlipRatio': 2 }));
    near(agreed.strength.e1rmKg, 78, D4, 'agreed: e1rmKg');
    assertRefs(agreed.strength.possibleTypos, [], 'agreed: possibleTypos');
    assert.ok(!flagsOf(agreed).has('possible_typo'));
    assert.equal(agreed.start.confidence, 'high');
    assert.equal(agreed.start.weightKg, 55);
  });

  test('a dispute across a break: the lower of the two, the older brought forward to 87.2444, low, both listed (DESIGN 16.4 #20)', () => {
    const workouts = [
      workout('j-3', '2026-07-08', [['bench', sets('80x8', '80x8', '80x7')]]),
      workout('k-1', '2026-11-18', [['bench', sets('121x8', '121x8', '121x7')]]),
    ];
    const r = only(input({ workouts, rows: ['bench'], prescriptions: BENCH_8_12() }));
    assert.equal(r.status, 'ok');
    near(r.strength.e1rmAtLastSessionKg, 87.2444, D4, 'e1rmAtLastSessionKg (104 x (1 - 0.1611))');
    near(r.strength.e1rmKg, 87.2444, D4, 'e1rmKg (3 days since 11-18)');
    assert.equal(r.strength.basisSet.workoutId, 'j-3');
    assertRefs(r.strength.setAside, [], 'setAside');
    assertRefs(r.strength.possibleTypos, [ref('k-1', 0, '2026-11-18', 121, 8), ref('j-3', 0, '2026-07-08', 80, 8)], 'possibleTypos');
    assert.ok(flagsOf(r).has('possible_typo'));
    assert.equal(r.start.confidence, 'low');
    assert.equal(r.start.weightKg, 60);
    assert.equal(r.start.expectedReps, 11);
  });

  test('E22 with the pattern trained in the last 21 days: the bring-forward uses the plain gap curve, so all three sets stay aside', () => {
    const workouts = [...E22(), workout('db-1', '2026-11-15', [['dbBench', sets('30x10', '30x10', '30x9')]])];
    const r = only(input({ workouts, rows: ['bench', 'dbBench'], prescriptions: BENCH_8_12() }));
    assert.equal(r.status, 'no_history', 'with the pattern factor the limit would be 152.73 and keep 121 x 7');
    assert.ok(flagsOf(r).has('all_sets_set_aside'));
    assert.equal(r.strength.setAside.length, 3);
  });

  test('a genuine return session at 98 kg stays for an older adult: the bring-forward has no age factor (limit 139.06, not 125.39)', () => {
    const r = only(input({ workouts: E22('98'), rows: ['bench'], profile: { olderAdult: true }, prescriptions: BENCH_8_12() }));
    assert.equal(r.status, 'ok');
    assertRefs(r.strength.setAside, [], 'setAside');
    near(r.strength.e1rmAtLastSessionKg, 127.4, D4, 'e1rmAtLastSessionKg (98 x 8 with one rep held)');
    assert.equal(r.strength.sessionsUsed, 1);
  });

  test("a lone session's within-session test keeps typoRatio (2): a top set 1.65 times the next is kept", () => {
    const workouts = [workout('o-2', '2026-11-16', [['ohp', sets('50x6', '50x6', '85x6')]])];
    const r = only(input({ workouts, rows: ['ohp'], prescriptions: [rx('D1', 'ohp', 6, 10)] }));
    near(r.strength.e1rmKg, 102, D4, 'e1rmKg');
    assertRefs(r.strength.setAside, [], 'setAside');
    assert.ok(!flagsOf(r).has('possible_typo'));
  });

  test('capacities keep the 2 x upward limit: a 36-rep set against capacities of 20 is kept', () => {
    const workouts = [
      workout('c-1', '2026-11-19', [['pushUp', sets('-x36', '-x20')]]),
      workout('c-2', '2026-11-16', [['pushUp', sets('-x20', '-x19')]]),
      workout('c-3', '2026-11-12', [['pushUp', sets('-x20', '-x18')]]),
    ];
    const r = only(input({ workouts, rows: ['pushUp'], prescriptions: [rx('U1', 'pushUp', 8, 12)] }));
    assert.equal(r.strength.kind, 'capacity');
    near(r.strength.repCapacity, 20, D4, 'repCapacity');
    assertRefs(r.strength.setAside, [], 'setAside (1.6 x 20 = 32 would have set it aside)');
    assert.ok(!flagsOf(r).has('possible_typo'));
    assert.equal(r.start.confidence, 'high');
  });

  test('capacities are brought forward in load terms, (30 + c)(1 - g) - 30: after 133 days a 26-rep set against July capacities of 20 is set aside', () => {
    const july = ['2026-07-01', '2026-07-04', '2026-07-08'].map((d, i) => workout(`pj-${i + 1}`, d, [['pushUp', sets('-x20', '-x18')]]));
    const r = only(input({ workouts: [...july, workout('pk-1', '2026-11-18', [['pushUp', sets('-x26', '-x20')]])], rows: ['pushUp'], prescriptions: [rx('U1', 'pushUp', 8, 12)] }));
    assertRefs(r.strength.setAside, [ref('pk-1', 0, '2026-11-18', null, 26)], 'setAside: the July level 11.7857 gives the limit 23.5714 (c x (1 - g) would give 33.43)');
    assert.ok(flagsOf(r).has('possible_typo'));
    near(r.strength.repCapacity, 20, D4, 'repCapacity');
    assert.equal(r.strength.sessionsUsed, 1);
    assert.equal(r.start.confidence, 'low', 'one session, no effort evidence left, a set aside');
  });

  test('holds keep the 2 x upward limit: a 110 s hold against 60 s holds is kept', () => {
    const workouts = [
      workout('h-1', '2026-11-19', [['plank', sets(hold(110), hold(60))]]),
      workout('h-2', '2026-11-16', [['plank', sets(hold(60), hold(55))]]),
      workout('h-3', '2026-11-12', [['plank', sets(hold(60), hold(50))]]),
    ];
    const r = only(input({ workouts, rows: ['plank'], prescriptions: [rx('K1', 'plank', null, null, null, { durationSeconds: 60 })] }));
    assert.equal(r.strength.kind, 'hold');
    near(r.strength.holdSeconds, 60, D4, 'holdSeconds');
    assertRefs(r.strength.setAside, [], 'setAside (1.6 x 60 = 96 would have set it aside)');
    assert.ok(!flagsOf(r).has('possible_typo'));
    assert.equal(r.start.confidence, 'medium', 'holds have no effort evidence');
    assert.equal(r.start.durationSeconds, 45);
  });

  test('carries are load scores (unitSlipRatio 1.6): a 50 kg carry against 30 kg carries is set aside', () => {
    const workouts = [
      workout('f-1', '2026-11-16', [['farmersWalk', sets(carry(50, 40), carry(30, 40))]]),
      workout('f-2', '2026-11-09', [['farmersWalk', sets(carry(30, 40), carry(30, 40))]]),
      workout('f-3', '2026-11-02', [['farmersWalk', sets(carry(30, 40), carry(30, 40))]]),
    ];
    const r = only(input({ workouts, rows: ['farmersWalk'], prescriptions: [rx('F1', 'farmersWalk', null, null, null, { distanceMeters: 40 })] }));
    assert.equal(r.strength.kind, 'carry');
    near(r.strength.carryKg, 30, D4, 'carryKg');
    assertRefs(r.strength.setAside, [ref('f-1', 0, '2026-11-16', 50, null)], 'setAside (2 x 30 = 60 would have kept it)');
    assert.ok(flagsOf(r).has('possible_typo'));
    assert.equal(r.start.confidence, 'low', 'no effort evidence and a set aside');
    assert.equal(r.start.weightKg, 27.5);
  });
});

describe("the user's answers to the typo guard: keepSets and excludeSets [STR 2.2 A2, 2.6 E2, 6 E22; DESIGN 4.6; test list item 6]", () => {
  const bench = (workouts, overrides) => only(input({ workouts, rows: ['bench'], prescriptions: BENCH_8_12(), overrides }));
  const setRefs = (workoutId, count) => Array.from({ length: count }, (_, setIndex) => ({ workoutId, exerciseIndex: 0, setIndex }));
  const K1_SETS = [ref('k-1', 0, '2026-11-18', 121, 8), ref('k-1', 1, '2026-11-18', 121, 8), ref('k-1', 2, '2026-11-18', 121, 7)];
  // E22's last July session and its return session: 104 brought to 11-18 over 133 days is 87.2444, and 157.3 is more
  // than 1.6 times that, so the two are in dispute (DESIGN 16.4 #20).
  const CROSS_BREAK = () => E22().slice(2);

  test('E22 answered "real": keepSets on the three 11-18 sets keeps them above the upward limit: 157.3, medium, 110 kg', () => {
    const r = bench(E22(), { keepSets: setRefs('k-1', 3) });
    assert.equal(r.status, 'ok');
    near(r.strength.e1rmAtLastSessionKg, 157.3, D4, 'e1rmAtLastSessionKg (121 x 8 with one rep held)');
    near(r.strength.e1rmKg, 157.3, D4, 'e1rmKg (3 days since 11-18: no discount)');
    nearList(r.strength.sessionScores, [157.3], 'sessionScores');
    assert.deepEqual(pick(r.strength.basisSet, ['workoutId', 'weightKg', 'reps', 'rir', 'rirSource']), { workoutId: 'k-1', weightKg: 121, reps: 8, rir: 1, rirSource: 'reps_held' });
    assertRefs(r.strength.setAside, [], 'setAside');
    assertRefs(r.strength.possibleTypos, [], 'possibleTypos');
    assert.ok(!flagsOf(r).has('possible_typo'));
    near(r.strength.heaviestRecentKg, 121, 1e-9, 'heaviestRecentKg');
    assert.equal(r.start.confidence, 'medium', 'one session; the second set\'s falling reps are effort evidence');
    near(r.start.targetDisplay, 112.07625, D4, 'targetDisplay (117.975 x 0.95; the cap 133.1 does not bind)');
    assert.ok(!flagsOf(r).has('jump_cap'));
    assert.equal(r.start.weightKg, 110);
    assert.equal(r.start.expectedReps, 10);
    assert.equal(r.start.noteInstruction?.kind, 'calibrate');
  });

  test('E22 with only the first 11-18 set kept: the other two stay aside (153.2667 and 149.2333 above 139.0629): 157.3, low, 110 kg', () => {
    const r = bench(E22(), { keepSets: setRefs('k-1', 1) });
    assert.equal(r.status, 'ok');
    near(r.strength.e1rmKg, 157.3, D4, 'e1rmKg');
    assert.equal(r.strength.sessionsUsed, 1);
    assertRefs(r.strength.setAside, K1_SETS.slice(1), 'setAside');
    assert.ok(flagsOf(r).has('possible_typo'));
    assert.equal(r.start.confidence, 'low', 'one session, a set aside, no effort evidence among the sets left');
    assert.equal(r.start.weightKg, 110);
  });

  test('E22 answered "wrong": excludeSets on the three 11-18 sets leaves the July sessions, discounted for the 136 days since 07-08: 86.9968, medium, 60 kg', () => {
    const r = bench(E22(), { excludeSets: setRefs('k-1', 3) });
    assert.equal(r.status, 'ok');
    nearList(r.strength.sessionScores, [104, 104, 104], 'sessionScores');
    near(r.strength.e1rmAtLastSessionKg, 104, D4, 'e1rmAtLastSessionKg');
    assert.equal(r.strength.basisSet.workoutId, 'j-3');
    assert.equal(r.strength.lastTrained, '2026-07-08', 'sets the user called wrong make no training day');
    assert.equal(r.strength.gapDays, 136);
    near(r.strength.gapDiscount, 0.163492, D4, 'gapDiscount (0.1 + 0.1 x 80 / 126, not halved: the excluded sets train no pattern)');
    near(r.strength.e1rmKg, 86.9968, D4, 'e1rmKg');
    assertRefs(r.strength.setAside, [], 'setAside');
    assertRefs(r.strength.possibleTypos, [], 'possibleTypos');
    assert.ok(!flagsOf(r).has('possible_typo'));
    assert.equal(r.start.confidence, 'medium', 'a gap of 22 to 182 days');
    assert.equal(r.start.margins.find((m) => m.kind === 'calibration')?.pct, 5, 'the 11-18 workout is still a workout: not returning');
    assert.equal(r.start.weightKg, 60);
    assert.equal(r.start.expectedReps, 11);
    assert.ok(!JSON.stringify(r).includes('k-1'), 'the excluded sets do not appear in the result');
  });

  test('the downward test spares a session holding a kept set: a 35 kg session (45.5, below 104 / 2) among 80 kg sessions stays with one set kept: 104, high', () => {
    const workouts = [
      workout('light', '2026-11-19', [['bench', sets('35x8', '35x8', '35x7')]]),
      ...[['g-1', '2026-11-15'], ['g-2', '2026-11-12'], ['g-3', '2026-11-08']].map(([id, d]) => workout(id, d, [['bench', sets('80x8', '80x8', '80x7')]])),
    ];
    const unanswered = bench(workouts, {});
    assertRefs(unanswered.strength.setAside, [ref('light', 0, '2026-11-19', 35, 8), ref('light', 1, '2026-11-19', 35, 8), ref('light', 2, '2026-11-19', 35, 7)], 'unanswered: setAside');
    assert.equal(unanswered.strength.sessionsUsed, 2);
    assert.equal(unanswered.start.confidence, 'medium');
    const kept = bench(workouts, { keepSets: [{ workoutId: 'light', exerciseIndex: 0, setIndex: 2 }] });
    nearList(kept.strength.sessionScores, [45.5, 104, 104], 'sessionScores: the whole session stays, its best set 35 x 8 with one rep held');
    assert.equal(kept.strength.sessionsUsed, 3);
    near(kept.strength.e1rmKg, 104, D4, 'e1rmKg (the lower median)');
    assert.equal(kept.strength.basisSet.workoutId, 'g-1');
    assertRefs(kept.strength.setAside, [], 'setAside');
    assert.ok(!flagsOf(kept).has('possible_typo'));
    assert.equal(kept.start.confidence, 'high');
    assert.equal(kept.start.weightKg, 72.5);
    assert.equal(kept.start.expectedReps, 11);
    assert.equal(kept.start.noteInstruction, null);
  });

  test('a dispute across a break settled for July (keepSets on 07-08): the 11-18 sets lie above 1.6 x 87.2444 = 139.5911 (not 1.6 x 104 = 166.4): no_history', () => {
    const r = bench(CROSS_BREAK(), { keepSets: setRefs('j-3', 1) });
    assert.equal(r.status, 'no_history');
    const flags = flagsOf(r);
    assert.ok(flags.has('all_sets_set_aside'), `flags ${[...flags]}`);
    assert.ok(flags.has('possible_typo'), `flags ${[...flags]}`);
    assertRefs(r.strength.setAside, K1_SETS, 'setAside');
    assertRefs(r.strength.possibleTypos, [], 'possibleTypos: the dispute is settled');
    assert.equal(r.start.weightKg, null);
    assert.equal(r.start.confidence, null);
    assertFind(r.start.noteInstruction, 10, 2);
    assert.ok(!JSON.stringify(r).includes('j-3'), 'the kept July set does not appear in the result');
  });

  test('a dispute across a break settled for 11-18 (keepSets on its listed set): the session is its own level, so all its sets stay: 157.3, medium, 110 kg', () => {
    const r = bench(CROSS_BREAK(), { keepSets: setRefs('k-1', 1) });
    assert.equal(r.status, 'ok');
    near(r.strength.e1rmKg, 157.3, D4, 'e1rmKg');
    nearList(r.strength.sessionScores, [157.3], 'sessionScores');
    assert.equal(r.strength.basisSet.workoutId, 'k-1');
    assertRefs(r.strength.setAside, [], 'setAside');
    assertRefs(r.strength.possibleTypos, [], 'possibleTypos');
    assert.ok(!flagsOf(r).has('possible_typo'));
    assert.equal(r.start.confidence, 'medium', 'one session; the falling reps are effort evidence');
    assert.equal(r.start.weightKg, 110);
    assert.equal(r.start.expectedReps, 10);
  });

  test('a dispute four days apart (169 against 104) settled by keepSets: the older kept sets 130 x 8 aside (169 > 166.4): 104, medium; the newer kept: nothing aside, 104, high', () => {
    const workouts = [
      workout('v-1', '2026-11-19', [['bench', sets('130x8', '130x8', '130x7')]]),
      workout('v-2', '2026-11-15', [['bench', sets('80x8', '80x8', '80x7')]]),
    ];
    const open = bench(workouts, {});
    nearList(open.strength.sessionScores, [169, 104], 'unanswered: sessionScores');
    assertRefs(open.strength.possibleTypos, [ref('v-1', 0, '2026-11-19', 130, 8), ref('v-2', 0, '2026-11-15', 80, 8)], 'unanswered: possibleTypos');
    assert.equal(open.start.confidence, 'low');
    assert.equal(open.start.weightKg, 72.5);

    const older = bench(workouts, { keepSets: setRefs('v-2', 1) });
    nearList(older.strength.sessionScores, [164.6667, 104], 'older kept: sessionScores (130 x 8 with falling reps is the best set left)');
    near(older.strength.e1rmKg, 104, D4, 'older kept: e1rmKg (the lower of two)');
    assert.equal(older.strength.basisSet.workoutId, 'v-2');
    assertRefs(older.strength.setAside, [ref('v-1', 0, '2026-11-19', 130, 8)], 'older kept: setAside');
    assertRefs(older.strength.possibleTypos, [], 'older kept: possibleTypos');
    assert.ok(flagsOf(older).has('possible_typo'));
    near(older.strength.heaviestRecentKg, 130, 1e-9, 'older kept: heaviestRecentKg');
    assert.equal(older.start.confidence, 'medium', 'older kept: a set aside');
    assert.equal(older.start.weightKg, 72.5);
    assert.equal(older.start.expectedReps, 11);

    const newer = bench(workouts, { keepSets: setRefs('v-1', 1) });
    nearList(newer.strength.sessionScores, [169, 104], 'newer kept: sessionScores');
    near(newer.strength.e1rmKg, 104, D4, 'newer kept: e1rmKg (the lower of two)');
    assertRefs(newer.strength.setAside, [], 'newer kept: setAside (104 is above 169 / 2)');
    assertRefs(newer.strength.possibleTypos, [], 'newer kept: possibleTypos');
    assert.ok(!flagsOf(newer).has('possible_typo'));
    assert.equal(newer.start.confidence, 'high');
    assert.equal(newer.start.weightKg, 72.5);
  });

  test('a dispute answered with excludeSets on every set of the wrong session ends it: the 8 kg session excluded leaves the 80 kg one: 104, medium, 72.5 kg', () => {
    const workouts = [
      workout('p-1', '2026-11-19', [['bench', sets('80x8', '80x8', '80x7')]]),
      workout('p-2', '2026-11-15', [['bench', sets('8x8', '8x8', '8x7')]]),
    ];
    const r = bench(workouts, { excludeSets: setRefs('p-2', 3) });
    assert.equal(r.status, 'ok');
    nearList(r.strength.sessionScores, [104], 'sessionScores');
    near(r.strength.e1rmKg, 104, D4, 'e1rmKg');
    assert.equal(r.strength.basisSet.workoutId, 'p-1');
    assert.equal(r.strength.lastTrained, '2026-11-19');
    assertRefs(r.strength.setAside, [], 'setAside');
    assertRefs(r.strength.possibleTypos, [], 'possibleTypos');
    assert.ok(!flagsOf(r).has('possible_typo'));
    assert.equal(r.start.confidence, 'medium', 'one session');
    assert.equal(r.start.weightKg, 72.5);
    assert.equal(r.start.expectedReps, 11);
    assert.ok(!JSON.stringify(r).includes('p-2'), 'the excluded sets do not appear in the result');
  });

  test('the dispute across a break answered with excludeSets on the 11-18 sets: 07-08 alone, 136 days back: 86.9968, low, 60 kg', () => {
    const r = bench(CROSS_BREAK(), { excludeSets: setRefs('k-1', 3) });
    assert.equal(r.status, 'ok');
    near(r.strength.e1rmAtLastSessionKg, 104, D4, 'e1rmAtLastSessionKg');
    assert.equal(r.strength.sessionsUsed, 1);
    assert.equal(r.strength.lastTrained, '2026-07-08');
    assert.equal(r.strength.gapDays, 136);
    near(r.strength.gapDiscount, 0.163492, D4, 'gapDiscount');
    near(r.strength.e1rmKg, 86.9968, D4, 'e1rmKg');
    assertRefs(r.strength.setAside, [], 'setAside');
    assertRefs(r.strength.possibleTypos, [], 'possibleTypos');
    assert.equal(r.start.confidence, 'low', 'one session and a gap of 22 to 182 days');
    assert.equal(r.start.weightKg, 60);
    assert.equal(r.start.expectedReps, 11);
  });
});

describe('step E2 on an added load: the unit slip a body-weight share hides [STR 2.6 E2, 6 E23; test list item 6; DESIGN 8.1 change 130; D-022]', () => {
  // [STR 6] E23: Chest Dip (Weighted), f 0.955, body weight 80 kg throughout (f x BW 76.4), 3 x 6-10 at RIR 1-2, the
  // dates of E22. A set at +a with 8 reps and one held scores (76.4 + a) x 39 / 30.
  const DIP_6_10 = () => [rx('D1', 'dipWeighted', 6, 10)];
  const dip = (workouts, extra = {}) => only(input({ workouts, rows: ['dipWeighted'], profile: { bodyweightNowKg: 80 }, prescriptions: DIP_6_10(), ...extra }), extra.rules ?? R);
  const session = (id, date, added) => workout(id, date, [['dipWeighted', sets(`${added}x8`, `${added}x8`, `${added}x7`)]]);
  const E23 = (top = 44) => [
    session('dj-1', '2026-07-01', 20), session('dj-2', '2026-07-04', 20), session('dj-3', '2026-07-08', 20), session('dk-1', '2026-11-18', top),
  ];
  const DK1_SETS = [ref('dk-1', 0, '2026-11-18', 44, 8), ref('dk-1', 1, '2026-11-18', 44, 8), ref('dk-1', 2, '2026-11-18', 44, 7)];
  const setRefs = (workoutId, count) => Array.from({ length: count }, (_, setIndex) => ({ workoutId, exerciseIndex: 0, setIndex }));

  test('E23: +44 typed for 44 lb passes the score test (156.52 under 1.6 x 104.7317 = 167.5707) but not the added-load test (44 above 1.6 x 16.7143 = 26.7429, scores above 1.1 x 104.7317 = 115.2049): no_history', () => {
    const r = dip(E23());
    assert.equal(r.status, 'no_history');
    const flags = flagsOf(r);
    assert.ok(flags.has('all_sets_set_aside'), `flags ${[...flags]}`);
    assert.ok(flags.has('possible_typo'), `flags ${[...flags]}`);
    assertRefs(r.strength.setAside, DK1_SETS, 'setAside');
    assertRefs(r.strength.possibleTypos, [], 'possibleTypos');
    assert.deepEqual(pick(r.strength, ['kind', 'source', 'lastTrained', 'gapDays']), { kind: 'load', source: null, lastTrained: '2026-11-18', gapDays: 3 });
    assert.equal(r.start.weightKg, null, 'not the +40 kg the score test alone gives');
    assert.equal(r.start.confidence, null);
    assertFind(r.start.noteInstruction, 8, 2);
    for (const id of ['dj-1', 'dj-2', 'dj-3']) assert.ok(!JSON.stringify(r).includes(id), `${id} appears in the result`);
  });

  test('E23 logged correctly (+20): under 26.7429, nothing set aside: 125.32, medium, +17.5 kg on the 1.25 kg grid, expected 8, calibrate', () => {
    const r = dip(E23(20));
    assert.equal(r.status, 'ok');
    near(r.strength.e1rmKg, 125.32, D4, 'e1rmKg (96.4 x 39 / 30; 3 days, no discount)');
    assert.equal(r.strength.sessionsUsed, 1);
    assert.equal(r.strength.basisSet.workoutId, 'dk-1');
    assertRefs(r.strength.setAside, [], 'setAside');
    assert.ok(!flagsOf(r).has('possible_typo'));
    near(r.start.rawDisplay, 98.9368, D4, 'rawDisplay (125.32 x 30 / 38)');
    near(r.start.targetDisplay, 93.99, D4, 'targetDisplay (x 0.95)');
    assert.deepEqual(pick(r.start.display, ['value', 'unit', 'field', 'routineValue']), { value: 17.5, unit: 'kg', field: 'added', routineValue: 17.5 });
    assert.equal(r.start.weightKg, 17.5);
    assert.equal(r.start.expectedReps, 8, '30 x (125.32 / 93.9 - 1) - 2 = 8.04');
    assert.equal(r.start.confidence, 'medium', 'one session since the break');
    assert.deepEqual(pick(r.start.noteInstruction, ['kind', 'step', 'unit']), { kind: 'calibrate', step: 1.25, unit: 'kg' });
  });

  test('E23 answered "real": keepSets on the three 11-18 sets keeps them: 156.52, +40 kg', () => {
    const r = dip(E23(), { overrides: { keepSets: setRefs('dk-1', 3) } });
    assert.equal(r.status, 'ok');
    near(r.strength.e1rmKg, 156.52, D4, 'e1rmKg');
    assertRefs(r.strength.setAside, [], 'setAside');
    assert.equal(r.start.weightKg, 40, '156.52 x 30 / 38 x 0.95 = 117.39, less 76.4 is 40.99');
  });

  test('a small-step progression at the same reps (+2.5 to +8.75, no break) is kept: +8.75 is above 1.6 x 5, but 110.695 is under 1.1 x 105.82 = 116.402', () => {
    const steps = [['ds-1', '2026-11-03', 2.5], ['ds-2', '2026-11-06', 3.75], ['ds-3', '2026-11-09', 5], ['ds-4', '2026-11-12', 6.25], ['ds-5', '2026-11-15', 7.5], ['ds-6', '2026-11-18', 8.75]];
    const workouts = steps.map(([id, date, added]) => session(id, date, added));
    const r = dip(workouts);
    assert.equal(r.status, 'ok');
    assertRefs(r.strength.setAside, [], 'setAside');
    assert.ok(!flagsOf(r).has('possible_typo'));
    nearList(r.strength.sessionScores, [110.695, 109.07, 107.445], 'sessionScores');
    near(r.strength.e1rmKg, 109.07, D4, 'e1rmKg');
    const strict = dip(workouts, { rules: makeRules({ 'startingLoad.jumpCap': 1.04 }) });
    assertRefs(strict.strength.setAside, [ref('ds-6', 0, '2026-11-18', 8.75, 8)], 'jumpCap 1.04: only the set scoring above 1.04 x 105.82 = 110.0528');
  });

  test('other sessions without an added load leave the score test alone: +20 after three body-weight sessions is kept; after three +5 sessions it is set aside', () => {
    const at = (added) => [session('db-1', '2026-11-10', added), session('db-2', '2026-11-13', added), session('db-3', '2026-11-15', added), session('db-4', '2026-11-18', 20)];
    const plain = dip(at(0));
    assertRefs(plain.strength.setAside, [], 'body weight before: setAside');
    near(plain.strength.e1rmKg, 99.32, D4, 'e1rmKg (the median of 99.32, 99.32, 125.32)');
    const loaded = dip(at(5));
    assertRefs(loaded.strength.setAside, [ref('db-4', 0, '2026-11-18', 20, 8), ref('db-4', 1, '2026-11-18', 20, 8), ref('db-4', 2, '2026-11-18', 20, 7)],
      '+5 before: 20 is above 8, and 125.32, 122.1067 and 118.8933 are above 1.1 x 105.82 = 116.402');
    assert.ok(flagsOf(loaded).has('possible_typo'));
    near(loaded.strength.e1rmKg, 105.82, D4, 'e1rmKg from the three +5 sessions');
  });

  test('two sessions whose added loads differ more than 1.6 x and whose scores differ more than 1.1 x are both flagged: the lower, 125.32, low', () => {
    const r = dip([session('dp-1', '2026-11-10', 20), session('dp-2', '2026-11-18', 44)]);
    assert.equal(r.status, 'ok');
    near(r.strength.e1rmKg, 125.32, D4, 'e1rmKg');
    assertRefs(r.strength.possibleTypos, [ref('dp-1', 0, '2026-11-10', 20, 8), ref('dp-2', 0, '2026-11-18', 44, 8)], 'possibleTypos');
    assertRefs(r.strength.setAside, [], 'setAside');
    assert.ok(flagsOf(r).has('possible_typo'));
    assert.equal(r.start.confidence, 'low');
    assert.equal(r.start.weightKg, 17.5);
  });

  test('the same pair with scores within 1.1 x (+5 and +8.75: 105.82 and 110.695) is no dispute, and nothing is set aside', () => {
    const r = dip([session('dq-1', '2026-11-10', 5), session('dq-2', '2026-11-18', 8.75)]);
    assertRefs(r.strength.possibleTypos, [], 'possibleTypos');
    assertRefs(r.strength.setAside, [], 'setAside');
    assert.ok(!flagsOf(r).has('possible_typo'));
    near(r.strength.e1rmKg, 105.82, D4, 'e1rmKg (the lower of two)');
    assert.equal(r.start.confidence, 'high');
  });

  test('keepSets settles the added-load dispute: keeping the +20 session sets the +44 sets aside against its level; keeping the +44 session keeps both', () => {
    const pair = () => [session('dp-1', '2026-11-10', 20), session('dp-2', '2026-11-18', 44)];
    const real20 = dip(pair(), { overrides: { keepSets: setRefs('dp-1', 1) } });
    assertRefs(real20.strength.setAside, [ref('dp-2', 0, '2026-11-18', 44, 8), ref('dp-2', 1, '2026-11-18', 44, 8), ref('dp-2', 2, '2026-11-18', 44, 7)],
      'setAside: 44 above 1.6 x 20 = 32 and every score above 1.1 x 125.32 = 137.852');
    assertRefs(real20.strength.possibleTypos, [], 'possibleTypos');
    assert.equal(real20.strength.sessionsUsed, 1);
    near(real20.strength.e1rmKg, 125.32, D4, 'e1rmKg');
    const real44 = dip(pair(), { overrides: { keepSets: setRefs('dp-2', 1) } });
    assertRefs(real44.strength.setAside, [], 'setAside');
    assertRefs(real44.strength.possibleTypos, [], 'possibleTypos');
    assert.equal(real44.strength.sessionsUsed, 2);
  });
});

describe('step F: the gap since last trained [STR 2.7; R-07-116]', () => {
  const E4 = () => [
    workout('k-1', '2026-08-13', [['squat', sets('100x5', '100x5', '100x4')]]),
    workout('k-2', '2026-08-10', [['squat', sets('97.5x5', '97.5x5', '97.5x5')]]),
    workout('k-3', '2026-08-06', [['squat', sets('95x5', '95x5', '95x5')]]),
  ];
  const beginner = { experienceStated: 'beginner', experienceApparent: 'intermediate' };

  test('E4: a 100-day layoff discounts 117.0 by 13.49 % to 101.2143; medium', () => {
    const r = only(input({ workouts: E4(), rows: ['squat'], profile: beginner, prescriptions: [rx('A0', 'squat', 5, 8, [2, 3])] }));
    near(r.strength.e1rmAtLastSessionKg, 117, D4, 'e1rmAtLastSessionKg');
    near(r.strength.e1rmKg, 101.2143, D4, 'e1rmKg');
    assert.equal(r.strength.gapDays, 100);
    near(r.strength.gapDiscount, 0.134921, D4, 'gapDiscount');
    assert.equal(r.strength.lastTrained, '2026-08-13');
    assert.equal(r.start.confidence, 'medium');
    assert.equal(r.start.weightKg, 70);
  });

  test('E4 with an older adult: x1.5, 0.2024, 65 kg', () => {
    const r = only(input({ workouts: E4(), rows: ['squat'], profile: { ...beginner, olderAdult: true }, prescriptions: [rx('A0', 'squat', 5, 8, [2, 3])] }));
    near(r.strength.gapDiscount, 0.2024, D4, 'gapDiscount');
    near(r.strength.e1rmKg, 93.3214, D4, 'e1rmKg');
    assert.equal(r.start.weightKg, 65);
    assert.equal(r.start.expectedReps, 10);
  });

  test('E4 with another squat-pattern exercise trained within 21 days: halved, 0.0675, 77.5 kg', () => {
    const workouts = [...E4(), workout('g-1', '2026-11-15', [['goblet', sets('24x10', '24x10')]])];
    const out = startingLoads(input({ workouts, rows: ['squat', 'goblet'], profile: beginner, prescriptions: [rx('A0', 'squat', 5, 8, [2, 3]), rx('A1', 'goblet', 8, 12)] }), R);
    const r = out.find((x) => x.key === 'A0');
    near(r.strength.gapDiscount, 0.0675, D4, 'gapDiscount');
    near(r.strength.e1rmKg, 109.1071, D4, 'e1rmKg');
    assert.equal(r.start.weightKg, 77.5);
    assert.equal(r.start.expectedReps, 9);
  });

  test("E4 with the squat pattern trained 11-15 per wholeHistory, outside the input's workouts: halved too (DESIGN 4.6)", () => {
    const wholeHistory = { lastWorkoutDate: '2026-11-15', patternLastTrained: { squat: '2026-11-15' } };
    const r = only(input({ workouts: E4(), rows: ['squat'], profile: beginner, prescriptions: [rx('A0', 'squat', 5, 8, [2, 3])], wholeHistory }));
    near(r.strength.gapDiscount, 0.0675, D4, 'gapDiscount');
    assert.equal(r.start.weightKg, 77.5);
  });

  test('older history counts as none: 750 days is stale_history, with no own estimate (6.3)', () => {
    const workouts = [workout('z-1', '2024-11-01', [['bench', sets('80x8', '80x8', '80x7')]])];
    const r = only(input({ workouts, rows: ['bench'], prescriptions: BENCH_8_12() }));
    assert.equal(r.status, 'no_history');
    assert.ok(flagsOf(r).has('stale_history'));
    assert.deepEqual(pick(r.strength, ['kind', 'source', 'lastTrained', 'gapDays']), { kind: 'load', source: null, lastTrained: '2024-11-01', gapDays: 750 });
    assert.equal(r.start?.weightKg ?? null, null);
    assert.equal(r.start?.confidence ?? null, null);
    assert.deepEqual(pick(r.start?.noteInstruction ?? r.noteInstruction, ['kind', 'reps', 'rir']), { kind: 'find_working_weight', reps: 10, rir: 2 });
  });

  test('the same history further back gives a lower load (R-07-116)', () => {
    const now = only(e1Input());
    const later = only(e1Input({ asOf: '2026-12-19' }));
    const muchLater = only(e1Input({ asOf: '2027-06-07' }));
    assert.equal(later.strength.gapDays, 30);
    near(later.strength.gapDiscount, 0.025714, D4, 'gapDiscount at 30 days');
    assert.equal(later.start.weightKg, 67.5);
    assert.equal(muchLater.strength.gapDays, 200);
    assert.equal(muchLater.start.weightKg, 52.5);
    assert.ok(later.start.weightKg < now.start.weightKg && muchLater.start.weightKg < later.start.weightKg);
  });
});

describe('step G: confidence [STR 2.8; test list item 8; D-022]', () => {
  const confidence = (workouts, extra = {}, rules = R) => only(input({ workouts, rows: ['bench'], prescriptions: BENCH_8_12(), ...extra }), rules).start.confidence;

  test('no drop: high (E1)', () => assert.equal(confidence(E1()), 'high'));
  test('one session alone: medium', () => assert.equal(confidence([workout('c-1', '2026-11-19', [['bench', sets('80x8', '80x8', '80x7')]])]), 'medium'));
  test('no effort evidence alone: medium (E1b)', () => assert.equal(confidence(E1(), { orderKnown: false }), 'medium'));
  test('a gap of 22 to 182 days alone: medium', () => assert.equal(confidence(E1(), { asOf: '2026-12-19' }), 'medium'));
  test('a gap above 182 days drops two levels: low', () => assert.equal(confidence(E1(), { asOf: '2027-06-07' }), 'low'));

  test('the gap thresholds at the default knots: 21 days costs nothing, 22 one level, 182 one level, 183 two', () => {
    assert.equal(confidence(E1(), { asOf: '2026-12-10' }), 'high');
    assert.equal(confidence(E1(), { asOf: '2026-12-11' }), 'medium');
    assert.equal(confidence(E1(), { asOf: '2027-05-20' }), 'medium');
    assert.equal(confidence(E1(), { asOf: '2027-05-21' }), 'low');
  });

  test('with the first knot moved to 28 days, a 25-day gap costs no level (and no discount)', () => {
    assert.equal(confidence(E1(), { asOf: '2026-12-14' }), 'medium', 'default knots');
    const rules = makeRules({ 'startingLoad.gapKnots': [[28, 0], [56, 0.1], [182, 0.2], [365, 0.3]] });
    const r = only(e1Input({ asOf: '2026-12-14' }), rules);
    assert.equal(r.strength.gapDays, 25);
    near(r.strength.gapDiscount, 0, 1e-12, 'gapDiscount');
    assert.equal(r.start.confidence, 'high');
  });

  test('with the third knot moved to 200 days, a 190-day gap costs one level, not two', () => {
    assert.equal(confidence(E1(), { asOf: '2027-05-28' }), 'low', 'default knots');
    const rules = makeRules({ 'startingLoad.gapKnots': [[21, 0], [56, 0.1], [200, 0.2], [365, 0.3]] });
    const r = only(e1Input({ asOf: '2027-05-28' }), rules);
    assert.equal(r.strength.gapDays, 190);
    near(r.strength.gapDiscount, 0.193056, D4, 'gapDiscount');
    assert.equal(r.start.confidence, 'medium');
  });

  test('two drops: one session without effort evidence is low', () => assert.equal(confidence([workout('c-2', '2026-11-19', [['bench', sets('80x8', '80x8')]])]), 'low'));
  test('the floor is low (E9c drops three levels)', () => {
    const r = only(input({ workouts: [workout('o-1', '2026-11-16', [['ohp', sets('50x6', '50x6', '500x6')]])], rows: ['ohp'], prescriptions: [rx('D1', 'ohp', 6, 10)] }));
    assert.equal(r.start.confidence, 'low');
  });
  test('confidence never changes the number: the 11-15 and 11-12 sessions score 98.1667 with and without order', () => {
    const scored = (orderKnown) => only(e1Input({ workouts: E1().slice(1, 3), orderKnown }));
    const known = scored(true);
    const unknown = scored(false);
    near(known.strength.e1rmKg, 98.1667, D4, 'order known');
    near(unknown.strength.e1rmKg, 98.1667, D4, 'order unknown');
    assert.equal(known.start.confidence, 'high');
    assert.equal(unknown.start.confidence, 'medium');
    assert.equal(known.start.weightKg, 67.5);
    assert.equal(unknown.start.weightKg, 67.5);
  });
});

describe('experience for loading inside startingLoads [STR 2.10, 2.14; E4, E17]', () => {
  test('E4: stated beginner against apparent intermediate loads as beginner with a 10 % margin and a note', () => {
    const workouts = [
      workout('k-1', '2026-08-13', [['squat', sets('100x5', '100x5', '100x4')]]),
      workout('k-2', '2026-08-10', [['squat', sets('97.5x5', '97.5x5', '97.5x5')]]),
      workout('k-3', '2026-08-06', [['squat', sets('95x5', '95x5', '95x5')]]),
    ];
    const r = only(input({ workouts, rows: ['squat'], profile: { experienceStated: 'beginner', experienceApparent: 'intermediate' }, prescriptions: [rx('A0', 'squat', 5, 8, [2, 3])] }));
    assert.equal(r.start.experienceUsed, 'beginner');
    assert.equal(typeof r.start.experienceNote, 'string');
    assert.ok(r.start.experienceNote.includes('beginner') && r.start.experienceNote.includes('intermediate'));
    assert.equal(r.start.margins.find((m) => m.kind === 'calibration')?.pct, 10);
  });

  test('more than 42 days since the last workout of any kind reads as returning (E1 history at a 102-day gap)', () => {
    const r = only(e1Input({ asOf: '2027-03-01' }));
    assert.equal(r.start.experienceUsed, 'returning');
    assert.equal(r.start.margins.find((m) => m.kind === 'calibration')?.pct, 10);
    assert.equal(r.start.weightKg, 57.5);
  });

  test("the latest workout of any kind comes from wholeHistory: another exercise 4 days ago is not returning (DESIGN 4.6)", () => {
    const wholeHistory = { lastWorkoutDate: '2027-02-25', patternLastTrained: { push_horizontal: '2026-11-19', squat: '2027-02-25' } };
    const r = only(e1Input({ asOf: '2027-03-01', wholeHistory }));
    assert.equal(r.strength.gapDays, 102);
    assert.equal(r.start.experienceUsed, 'intermediate');
    assert.equal(r.start.margins.find((m) => m.kind === 'calibration')?.pct, 5);
    assert.equal(r.start.weightKg, 60);
  });

  test('no stated or apparent experience is unknown and loads cautiously (10 %)', () => {
    const r = only(e1Input({ profile: { experienceStated: null, experienceApparent: null } }));
    assert.equal(r.start.margins.find((m) => m.kind === 'calibration')?.pct, 10);
    assert.equal(r.start.weightKg, 67.5);
  });
});

// R-07-097, R-07-098 (BRIEF §7 "guard against outliers and typos"): a typo (1000 kg, a tenfold jump) never makes the
// estimate. Beside the lifter's other sessions the cross-session guard sets it aside; a session with no other session
// of its own to compare with is checked against the exercise's closely related lifts (its proxies, ratio applied,
// upward only) and against the plausible load of its load class (startingLoad.limits.maxPlausibleLoadKgByClass; D-094
// gives the defaults: barbell 600, ez_bar 250, dumbbell 100, kettlebell 100, machine 400, added_load 250, plate_held
// 50 kg per implement).
describe('typos with nothing of their own to compare with [R-07-097, R-07-098; STR 2.6 E2]', () => {
  const DB_BENCH = () => [
    workout('db-1', '2026-11-19', [['dbBench', sets('30x10', '30x9', '30x8')]]),
    workout('db-2', '2026-11-16', [['dbBench', sets('30x10', '30x9', '30x8')]]),
    workout('db-3', '2026-11-13', [['dbBench', sets('30x10', '30x9', '30x8')]]),
  ];
  // Bench from dumbbell bench: each dumbbell session's best is 30 x (1 + 10 / 30) = 40 (falling reps: 0 RIR, effort
  // evidence; three sessions in 21 days: high), so the related level on the bench's scale is 40 x 2 = 80.
  function benchWithFlat(benchSessions, proxy = {}) {
    const inp = input({ workouts: [...benchSessions, ...DB_BENCH()], rows: ['bench', 'dbBench'], prescriptions: BENCH_8_12() });
    inp.database[ROWS.bench.templateId].proxies = [{ templateId: ROWS.dbBench.templateId, ratio: 2, kind: 'related', ...proxy }];
    return inp;
  }
  const limitsWith = (byClass) => makeRules({ 'startingLoad.limits': { ...R.get('startingLoad.limits'), maxPlausibleLoadKgByClass: byClass } });

  test('a 1000 kg typo set beside real sets is ignored: E1 with 1000 x 8 in its newest session gives E1\'s 100.75', () => {
    const workouts = E1();
    workouts[0].exercises[0].sets.push({ index: 5, ...parseSet('1000x8') });
    const r = only(input({ workouts, rows: ['bench'], prescriptions: BENCH_8_12() }));
    near(r.strength.e1rmKg, 100.75, D4, 'e1rmKg');
    assertRefs(r.strength.setAside, [ref('w-001', 5, '2026-11-19', 1000, 8)], 'setAside');
    assert.ok(flagsOf(r).has('possible_typo'));
    assert.equal(r.start.weightKg, 70);
  });

  test('a tenfold slip of a whole session yields the same estimate as without that session (E1 with 11-19 typed x 10)', () => {
    const slipped = E1();
    slipped[0] = workout('w-001', '2026-11-19', [['bench', sets('400x10', '600x5', '800x8', '800x7', '800x6')]]);
    const r = only(input({ workouts: slipped, rows: ['bench'], prescriptions: BENCH_8_12() }));
    const clean = only(input({ workouts: E1().slice(1), rows: ['bench'], prescriptions: BENCH_8_12() }));
    near(clean.strength.e1rmKg, 98.1667, D4, 'without the session');
    near(r.strength.e1rmKg, clean.strength.e1rmKg, D4, 'e1rmKg');
    assert.equal(r.start.weightKg, clean.start.weightKg);
    assert.equal(r.strength.setAside.length, 5, 'every set of the slipped session');
    assert.ok(flagsOf(r).has('possible_typo'));
  });

  test('a lone 1000 x 1 bench set beside dumbbell bench history is set aside; the start comes from the related lift: 47.5 kg', () => {
    // 1000 x (1 + 1 / 30) = 1033.33 > 1.6 x 80. Related: 80 x 30 / 40 x 0.95 x 0.85 = 48.45 -> 47.5; expected 18.
    const r = only(benchWithFlat([workout('t-1', '2026-11-19', [['bench', sets('1000x1')]])]));
    assertRefs(r.strength.setAside, [ref('t-1', 0, '2026-11-19', 1000, 1)], 'setAside');
    assert.ok(flagsOf(r).has('possible_typo'));
    assert.ok(flagsOf(r).has('all_sets_set_aside'));
    assert.equal(r.status, 'ok');
    assert.equal(r.strength.source, 'related');
    near(r.strength.e1rmKg, 80, D4, 'e1rmKg from the related lift');
    assert.equal(r.start.weightKg, 47.5);
    assert.equal(r.start.expectedReps, 18);
    assert.equal(r.start.confidence, 'low');
  });

  test('a lone session typed ten times too heavy (3 x 800) beside dumbbell bench history is set aside whole', () => {
    const r = only(benchWithFlat([workout('t-2', '2026-11-19', [['bench', sets('800x8', '800x8', '800x7')]])]));
    assertRefs(r.strength.setAside, [ref('t-2', 0, '2026-11-19', 800, 8), ref('t-2', 1, '2026-11-19', 800, 8), ref('t-2', 2, '2026-11-19', 800, 7)], 'setAside');
    assert.equal(r.strength.source, 'related');
    assert.equal(r.start.weightKg, 47.5);
  });

  test('below its class\'s plausible load the related lift alone sets a lone session aside: a lone 500 x 1 or 3 x 400 bench beside dumbbell bench history', () => {
    // The default barbell bound (600 kg, D-094) sets aside 1000 x 1 and 3 x 800 before the related check; these stay
    // below it. 500 x (1 + 1 / 30) = 516.67 and each 400 kg set scores above 1.6 x 80 = 128; the start comes from the
    // related lift as above.
    const single = only(benchWithFlat([workout('t-12', '2026-11-19', [['bench', sets('500x1')]])]));
    assertRefs(single.strength.setAside, [ref('t-12', 0, '2026-11-19', 500, 1)], 'setAside');
    assert.equal(single.strength.source, 'related');
    assert.equal(single.start.weightKg, 47.5);
    const session = only(benchWithFlat([workout('t-13', '2026-11-19', [['bench', sets('400x8', '400x8', '400x7')]])]));
    assertRefs(session.strength.setAside, [ref('t-13', 0, '2026-11-19', 400, 8), ref('t-13', 1, '2026-11-19', 400, 8), ref('t-13', 2, '2026-11-19', 400, 7)], 'setAside');
    assert.equal(session.strength.source, 'related');
    assert.equal(session.start.weightKg, 47.5);
  });

  test('the related check is upward only: a lone light session far below the related level is the estimate', () => {
    // 30 x 8 then 30 x 8: the first has 1 RIR, 30 x (1 + 9 / 30) = 39, below 80 / 2; it stays (a downward test would
    // replace it with the heavier related estimate).
    const r = only(benchWithFlat([workout('t-3', '2026-11-19', [['bench', sets('30x8', '30x8', '30x7')]])]));
    assertRefs(r.strength.setAside, [], 'setAside');
    assert.equal(r.strength.source, 'own_history');
    near(r.strength.e1rmKg, 39, D4, 'e1rmKg');
  });

  test('a related lift checks only a session with no other session of its own: beside its own sessions the guard compares those', () => {
    // Three sets of 80 x 8 score 80 x (1 + 9 / 30) = 104 (the first set's reps held: 1 RIR); the newest 120 x 8 session
    // scores 156, within 1.6 x 104 = 166.4 of the lifter's own sessions, so it stays, although it lies above 1.6 x the
    // related level 80 = 128.
    const own = (id, date, spec) => workout(id, date, [['bench', sets(spec, spec, spec)]]);
    const r = only(benchWithFlat([own('o-1', '2026-11-19', '120x8'), own('o-2', '2026-11-15', '80x8'), own('o-3', '2026-11-12', '80x8')]));
    assertRefs(r.strength.setAside, [], 'the related level never overrides the lifter\'s own sessions');
    assert.equal(r.strength.source, 'own_history');
  });

  test('a related lift checks only when it could seed a start itself (medium or high): a lone unconfirmed dumbbell session does not', () => {
    // One dumbbell session of one set: no effort evidence and one session, so low; it is no reference. The bench set
    // is 500 kg, below the barbell's plausible load (600 kg, D-094), so only the related check could set it aside.
    const inp = input({ workouts: [workout('t-4', '2026-11-19', [['bench', sets('500x1')]]), workout('db-9', '2026-11-18', [['dbBench', sets('30x10')]])], rows: ['bench', 'dbBench'], prescriptions: BENCH_8_12() });
    inp.database[ROWS.bench.templateId].proxies = [{ templateId: ROWS.dbBench.templateId, ratio: 2, kind: 'related' }];
    const r = only(inp);
    assertRefs(r.strength.setAside, [], 'setAside');
    assert.equal(r.strength.source, 'own_history');
  });

  test('with no related lift, a set above its load class\'s plausible load is set aside: a lone 1000 x 1 bench gives find your working weight', () => {
    const rules = limitsWith({ barbell: 600 });
    const r = only(input({ workouts: [workout('t-5', '2026-11-19', [['bench', sets('1000x1')]])], rows: ['bench'], prescriptions: BENCH_8_12() }), rules);
    assert.equal(r.status, 'no_history');
    assertRefs(r.strength.setAside, [ref('t-5', 0, '2026-11-19', 1000, 1)], 'setAside');
    assert.ok(flagsOf(r).has('possible_typo'));
    assert.ok(flagsOf(r).has('all_sets_set_aside'));
    assert.equal(r.start.weightKg, null);
    assertFind(r.start.noteInstruction, 10, 2);
    const session = only(input({ workouts: [workout('t-6', '2026-11-19', [['bench', sets('800x8', '800x8', '800x7')]])], rows: ['bench'], prescriptions: BENCH_8_12() }), rules);
    assert.equal(session.status, 'no_history', 'a lone 3 x 800 session likewise');
    assert.equal(session.strength.setAside.length, 3);
  });

  test('the plausible load: a set at it is kept, keepSets restores one above it, and a class the map does not name has none', () => {
    const rules = limitsWith({ barbell: 600 });
    const lone = (spec, extra = {}) => only(input({ workouts: [workout('t-7', '2026-11-19', [['bench', sets(spec)]])], rows: ['bench'], prescriptions: BENCH_8_12(), ...extra }), rules);
    assert.equal(lone('600x1').status, 'ok', 'at the bound');
    assertRefs(lone('600x1').strength.setAside, [], 'at the bound');
    const kept = lone('1000x1', { overrides: { keepSets: [{ workoutId: 't-7', exerciseIndex: 0, setIndex: 0 }] } });
    assert.equal(kept.status, 'ok');
    assertRefs(kept.strength.setAside, [], 'the user confirmed it');
    const machine = only(input({ workouts: [workout('t-8', '2026-11-19', [['latPulldown', sets('1000x1')]])], rows: ['latPulldown'], prescriptions: [rx('L1', 'latPulldown', 10, 15)] }), rules);
    assertRefs(machine.strength.setAside, [], 'no bound for the machine class');
  });

  test('the plausible load is per implement: 120 kg logged as a pair is 60 per dumbbell, kept under 100; 120 per dumbbell is set aside', () => {
    const rules = limitsWith({ dumbbell: 100 });
    const at = (convention) => only(input({ workouts: [workout('t-9', '2026-11-19', [['dbBench', sets('120x8', '120x8', '120x7')]])], rows: ['dbBench'], profile: { dumbbellConvention: convention }, prescriptions: [rx('P1', 'dbBench', 8, 12)] }), rules);
    assertRefs(at('pair_total').strength.setAside, [], 'pair total');
    assert.equal(at('per_dumbbell').strength.setAside.length, 3, 'per dumbbell');
  });

  test('on a weighted exercise the typed added load is compared: +300 kg on a pull-up is set aside under an added-load bound of 200', () => {
    const rules = limitsWith({ added_load: 200 });
    const r = only(input({ workouts: [workout('t-10', '2026-11-19', [['pullUpWeighted', sets('300x5', '300x5')]])], rows: ['pullUpWeighted'], profile: { bodyweightNowKg: 80 }, prescriptions: [rx('W1', 'pullUpWeighted', 4, 6)] }), rules);
    assert.equal(r.status, 'no_history');
    assert.equal(r.strength.setAside.length, 2);
    const light = only(input({ workouts: [workout('t-11', '2026-11-19', [['pullUpWeighted', sets('20x5', '20x5')]])], rows: ['pullUpWeighted'], profile: { bodyweightNowKg: 80 }, prescriptions: [rx('W1', 'pullUpWeighted', 4, 6)] }), rules);
    assertRefs(light.strength.setAside, [], 'body weight plus 20 kg is far above 200 kg of system load, but only the typed 20 kg is compared');
  });

  // D-094: the plausible load per load class and implement that the 6b fixture and data/rules.json carry.
  const D094 = { barbell: 600, ez_bar: 250, dumbbell: 100, kettlebell: 100, machine: 400, added_load: 250, plate_held: 50 };
  const SHIPPED = loadRules({ root: REPO });

  test('the default plausible loads are D-094\'s, in the 6b fixture and in data/rules.json', () => {
    assert.deepEqual(R.get('startingLoad.limits').maxPlausibleLoadKgByClass, D094, 'the 6b fixture');
    assert.deepEqual(SHIPPED.get('startingLoad.limits').maxPlausibleLoadKgByClass, D094, 'data/rules.json');
  });

  for (const [where, rules] of [['the 6b fixture', R], ['data/rules.json', SHIPPED]]) {
    test(`with ${where}, a lone set above its class's default plausible load is set aside; a set at it is kept`, () => {
      // One implement each (the goblet squat holds one dumbbell); the weighted pull-up compares its typed added load.
      const cases = [
        ['bench', 'barbell', rx('C1', 'bench', 8, 12), {}],
        ['goblet', 'dumbbell', rx('C2', 'goblet', 8, 12), {}],
        ['kbSwing', 'kettlebell', rx('C3', 'kbSwing', 10, 15), {}],
        ['latPulldown', 'machine', rx('C4', 'latPulldown', 10, 15), {}],
        ['pullUpWeighted', 'added_load', rx('C5', 'pullUpWeighted', 4, 6), { bodyweightNowKg: 80 }],
      ];
      for (const [name, loadClass, prescription, profile] of cases) {
        const lone = (kg) => only(input({ workouts: [workout('c-1', '2026-11-19', [[name, sets(`${kg}x5`)]])], rows: [name], profile, prescriptions: [prescription] }), rules);
        const bound = D094[loadClass];
        const at = lone(bound);
        assert.equal(at.status, 'ok', `${name} at ${bound} kg`);
        assertRefs(at.strength.setAside, [], `${name} at ${bound} kg`);
        const above = lone(bound + 1);
        assert.equal(above.status, 'no_history', `${name} at ${bound + 1} kg`);
        assertRefs(above.strength.setAside, [ref('c-1', 0, '2026-11-19', bound + 1, 5)], `${name} at ${bound + 1} kg`);
        assert.ok(flagsOf(above).has('possible_typo'), `${name} at ${bound + 1} kg`);
      }
    });
  }
});
