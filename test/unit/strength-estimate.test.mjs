// Unit tests for the strength estimate of S4-06 (DESIGN.md 4.6; strength-and-starting-load.md 2.1 to 2.9, 2.14, 6
// and test list items 1 to 9; REQUIREMENTS R-07-089 to R-07-099, R-07-016). Steps A to G are checked through the
// exported helpers and through the `strength` block of startingLoads ([STR 4.2]). Every expected value comes from the
// design's worked examples or from hand calculation with its formulas (node used as a calculator), never from running
// the implementation.
//
// Readings of points the design leaves open (each is listed in the package's design gaps):
// - DESIGN.md 4.6 names four modules but not which one exports each function, so each export is looked up across all
//   four.
// - startingLoads takes the StartingLoadInput of [STR 4.1] as written: Hevy workouts in snake_case, `templates` and
//   `database` keyed by template id, `profile.equipment` keyed by load class.
// - Numbers the design shows to 4 (or 2) decimals are compared within half a unit of that decimal, so an
//   implementation may report them rounded or unrounded; loads, reps and statuses are compared exactly.
// - Flags are collected from the result, its `strength` and its `start` block, since 4.2 does not fix where each goes.
// - estimateStrength's Session, ctx and Estimate and the arguments of voteUnit and voteDumbbellConvention are not
//   defined in section 4, so steps E to G and 2.15 are tested through startingLoads (and history-summary.test.mjs), and
//   those three exports only for their presence.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

function input({
  asOf = AS_OF, weightUnit = 'kg', profile = {}, bodyMeasurements = [], orderKnown = true, workouts = [], rows,
  knownLifts = [], overrides = {}, prescriptions,
}) {
  const templates = {};
  const database = {};
  for (const name of rows) {
    templates[ROWS[name].templateId] = structuredClone(ROWS[name].template);
    database[ROWS[name].templateId] = structuredClone(ROWS[name].database);
  }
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
    overrides: { excludeWorkoutIds: [], excludeSets: [], keepSets: [], ...overrides },
    prescriptions,
  };
}

function rx(key, name, start, end, rir = [1, 2], extra = {}) {
  return {
    key, templateId: ROWS[name].templateId, sets: 3, repRange: { start, end },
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

// [STR 6] E1: Bench Press (Barbell), no RPE, warm-ups logged as normal, an old session outside the window.
const E1 = () => [
  workout('w-001', '2026-11-19', [['bench', sets('40x10', '60x5', '80x8', '80x7', '80x6')]]),
  workout('w-002', '2026-11-15', [['bench', sets('77.5x8', '77.5x8', '77.5x7')]]),
  workout('w-003', '2026-11-12', [['bench', sets('77.5x8', '77.5x7', '77.5x6')]]),
  workout('w-004', '2026-07-01', [['bench', sets('90x8', '90x8', '90x8')]]),
];
const BENCH_8_12 = () => [rx('A1', 'bench', 8, 12)];
const e1Input = (extra = {}) => input({ workouts: E1(), rows: ['bench'], prescriptions: BENCH_8_12(), ...extra });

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

describe('worked examples: the strength estimate [STR 6, E1 to E10]', () => {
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
    assert.deepEqual(s.setAside, []);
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

  test('E9: an extra-digit slip in one set and one session; the 545 set is set aside, medium', () => {
    const workouts = [
      workout('d-1', '2026-10-31', [['deadlift', sets('140x5', '140x5', '140x5')]]),
      workout('d-2', '2026-11-07', [['deadlift', sets('245x5', '145x5', '145x5')]]),
      workout('d-3', '2026-11-14', [['deadlift', sets('145x5', '545x5', '145x4')]]),
    ];
    const r = only(input({ workouts, rows: ['deadlift'], prescriptions: [rx('C1', 'deadlift', 3, 5, [2, 3])] }));
    nearList(r.strength.sessionScores, [169.1667, 285.8333, 168], 'sessionScores');
    near(r.strength.e1rmKg, 169.1667, D4, 'e1rmKg');
    assert.deepEqual(pick(r.strength.basisSet, ['workoutId', 'weightKg', 'reps', 'rir', 'rirSource']), { workoutId: 'd-3', weightKg: 145, reps: 5, rir: 0, rirSource: 'reps_fell' });
    assert.equal(r.strength.setAside.length, 1);
    assert.ok(flagsOf(r).has('possible_typo'));
    near(r.strength.heaviestRecentKg, 245, 1e-9, 'heaviestRecentKg (the 245 set stays under its limit)');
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
    assert.deepEqual(r.strength.setAside, []);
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
    assert.equal(r.strength.setAside.length, 1);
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
    }
    const kept = only(input({ workouts: [workout('n-2', '2026-11-19', [['bench', sets('1000x1', '-x8')]])], rows: ['bench'], prescriptions: BENCH_8_12() }));
    assert.equal(kept.status, 'ok', '1,000 kg is the last plausible load');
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
    assert.deepEqual(r.strength.setAside, []);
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

describe('step E: window and recency [STR 2.6; test list item 5; R-07-089, R-07-091]', () => {
  const day = (offset) => {
    const d = new Date(Date.parse('2026-11-19T00:00:00Z') - offset * 86_400_000);
    return d.toISOString().slice(0, 10);
  };
  const same = (ids) => ids.map(([id, offset]) => workout(id, day(offset), [['bench', sets('80x8', '80x8', '80x7')]]));

  test('the window is 84 days from the newest session, inclusive, at most three sessions', () => {
    assert.equal(only(input({ workouts: same([['a', 0], ['b', 84]]), rows: ['bench'], prescriptions: BENCH_8_12() })).strength.sessionsUsed, 2);
    assert.equal(only(input({ workouts: same([['a', 0], ['b', 85]]), rows: ['bench'], prescriptions: BENCH_8_12() })).strength.sessionsUsed, 1);
    assert.equal(only(input({ workouts: same([['a', 0], ['b', 20], ['c', 40], ['d', 60]]), rows: ['bench'], prescriptions: BENCH_8_12() })).strength.sessionsUsed, 3);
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

describe('step E2: the typo guard [STR 2.6; test list item 6; R-07-097, R-07-098]', () => {
  test('keepSets exempts a set the user confirmed (E9c with the 500 set kept)', () => {
    const workouts = [workout('o-1', '2026-11-16', [['ohp', sets('50x6', '50x6', '500x6')]])];
    const r = only(input({ workouts, rows: ['ohp'], prescriptions: [rx('D1', 'ohp', 6, 10)], overrides: { keepSets: [{ workoutId: 'o-1', exerciseIndex: 0, setIndex: 2 }] } }));
    near(r.strength.e1rmKg, 600, D4, 'e1rmKg');
    assert.deepEqual(r.strength.setAside, []);
    assert.equal(r.start.weightKg, 450);
  });

  test('a downward slip (8 kg for 80) is outvoted and set aside: the same estimate as without it', () => {
    const good = (id, date) => workout(id, date, [['bench', sets('80x8', '80x8', '80x7')]]);
    const history = [good('g-1', '2026-11-15'), good('g-2', '2026-11-12'), good('g-3', '2026-11-08')];
    const slip = workout('slip', '2026-11-19', [['bench', sets('8x8', '8x8', '8x7')]]);
    const clean = only(input({ workouts: history, rows: ['bench'], prescriptions: BENCH_8_12() }));
    const slipped = only(input({ workouts: [slip, ...history], rows: ['bench'], prescriptions: BENCH_8_12() }));
    near(clean.strength.e1rmKg, 104, D4, 'without the slip');
    near(slipped.strength.e1rmKg, 104, D4, 'with the slip');
    assert.equal(slipped.start.weightKg, clean.start.weightKg);
    assert.equal(slipped.start.weightKg, 72.5);
    assert.ok(flagsOf(slipped).has('possible_typo'));
    assert.equal(slipped.strength.sessionsUsed, 2);
    assert.equal(slipped.start.confidence, 'medium');
  });

  test('two sessions ten times apart: neither is set aside, the lower makes the estimate, confidence low', () => {
    const workouts = [
      workout('p-1', '2026-11-19', [['bench', sets('80x8', '80x8', '80x7')]]),
      workout('p-2', '2026-11-15', [['bench', sets('8x8', '8x8', '8x7')]]),
    ];
    const r = only(input({ workouts, rows: ['bench'], prescriptions: BENCH_8_12() }));
    near(r.strength.e1rmKg, 10.4, D4, 'e1rmKg');
    assert.deepEqual(r.strength.setAside, []);
    assert.ok(flagsOf(r).has('possible_typo'));
    assert.equal(r.start.confidence, 'low');
    assert.equal(r.start.weightKg, null);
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

  test('older history counts as none: 750 days is stale_history, with no own estimate (6.3)', () => {
    const workouts = [workout('z-1', '2024-11-01', [['bench', sets('80x8', '80x8', '80x7')]])];
    const r = only(input({ workouts, rows: ['bench'], prescriptions: BENCH_8_12() }));
    assert.equal(r.status, 'no_history');
    assert.ok(flagsOf(r).has('stale_history'));
    assert.equal(r.start?.weightKg ?? null, null);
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

describe('step G: confidence [STR 2.8; test list item 8]', () => {
  const confidence = (workouts, extra = {}) => only(input({ workouts, rows: ['bench'], prescriptions: BENCH_8_12(), ...extra })).start.confidence;

  test('no drop: high (E1)', () => assert.equal(confidence(E1()), 'high'));
  test('one session alone: medium', () => assert.equal(confidence([workout('c-1', '2026-11-19', [['bench', sets('80x8', '80x8', '80x7')]])]), 'medium'));
  test('no effort evidence alone: medium (E1b)', () => assert.equal(confidence(E1(), { orderKnown: false }), 'medium'));
  test('a gap of 22 to 182 days alone: medium', () => assert.equal(confidence(E1(), { asOf: '2026-12-19' }), 'medium'));
  test('a gap above 182 days drops two levels: low', () => assert.equal(confidence(E1(), { asOf: '2027-06-07' }), 'low'));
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

  test('no stated or apparent experience is unknown and loads cautiously (10 %)', () => {
    const r = only(e1Input({ profile: { experienceStated: null, experienceApparent: null } }));
    assert.equal(r.start.margins.find((m) => m.kind === 'calibration')?.pct, 10);
    assert.equal(r.start.weightKg, 67.5);
  });
});
