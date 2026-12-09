// Unit tests for the type paths, properties, fixtures and input builder of S4-06 (DESIGN.md 4.6 and 16.4 #20 to #23;
// strength-and-starting-load.md 2.3, 2.9, 2.13, 4.1, 6.3 and test list items 11, 15, 17 and 18; DECISIONS D-022;
// REQUIREMENTS R-07-067, R-07-117 to R-07-126). Every expected value comes from the design's worked examples or from
// hand calculation with its formulas over synthetic data and the synthetic fixtures in test/fixtures/hevy/ (node used
// as a calculator), never from running the implementation.
//
// Readings of points the design leaves open (each is listed in the package's design gaps):
// - DESIGN.md 4.6 names four modules but not which one exports each function, so each export is looked up across all
//   four; startingLoads takes the StartingLoadInput of [STR 4.1] as written (Hevy workouts in snake_case) plus 4.6's
//   `wholeHistory`, which these tests derive from the workouts they pass, since those workouts are the whole history.
// - A hold writes `start.durationSeconds`; strength.kind and its value field follow 4.2 (`repCapacity`,
//   `holdSeconds`, `carryKg`, `value`).
// - buildStrengthInput gets the ctx 4.6 names, with the callers' `taxonomy`, `rules`, `links` and `overrides`;
//   ctx.bodyWeights is the body-weight cache's entries (an array that also answers `.entries`); the resolution is built
//   the way [TAX T4] builds it, from the database and the same links (a user alias joins templateToEntry), since
//   DESIGN.md 4.9 makes a given resolution's templateToEntry the only map from templates to entries; the composition
//   buildStrengthInput then startingLoads is checked against the worked examples.
// - A hand-built database row without `addedLoadKit` reads as no kit, which DESIGN.md 4.7's gridFor grids like an
//   exercise outside the database (the default step grid); a row of buildStrengthInput always states it.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { loadTaxonomy } from '../../engine/db/load.mjs';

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
const buildStrengthInput = (ctx) => exported('buildStrengthInput')(ctx);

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
const TOY = readFixture('engine', 'strength-toy-db.json');
const TAXONOMY = loadTaxonomy({ root: REPO });
const AS_OF = '2026-11-21';
const LB_PER_KG = 2.20462;
const DAY_MS = 86_400_000;
const dayOf = (text) => Math.floor(Date.parse(text.length === 10 ? `${text}T00:00:00Z` : text) / DAY_MS);
const isoOf = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const addDays = (date, n) => isoOf(dayOf(date) + n);

// ---------------------------------------------------------------------------------------------------------------
// Input builders ([STR 4.1]). A set is written "80x8", "80x8@8" (RPE), "w40x10" (warm-up), "f55x9" (failure),
// "d40x8" (drop set), "-x6" (no weight); holds and carries use hold(), carry() and carryFor().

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
const carryFor = (kg, seconds) => ({ ...blank, weight_kg: kg, duration_seconds: seconds });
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
// before asOf, and the last day each database movement pattern was trained ([STR 2.2] A5's "trained").
function wholeHistoryOf(workouts, database, asOf) {
  const asOfDay = dayOf(asOf);
  let last = null;
  const patterns = new Map();
  for (const w of workouts) {
    const d = dayOf(w.start_time);
    if (d > asOfDay) continue;
    last = last === null ? d : Math.max(last, d);
    for (const x of w.exercises) {
      const pattern = database[x.exercise_template_id]?.movementPattern ?? null;
      const trained = x.sets.some((s) => s.type !== 'warmup' && ((s.reps ?? 0) >= 1 || (s.duration_seconds ?? 0) > 0 || (s.distance_meters ?? 0) > 0));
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
    wholeHistory: wholeHistory ?? wholeHistoryOf(workouts, database, asOf),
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
const D2 = 5.1e-3;
const near = (actual, expected, tolerance, what) =>
  assert.ok(typeof actual === 'number' && Math.abs(actual - expected) <= tolerance, `${what}: expected ${expected} ± ${tolerance}, got ${actual}`);
const flagsOf = (r) => new Set([...(r.flags ?? []), ...(r.strength?.flags ?? []), ...(r.start?.flags ?? [])]);
const pick = (value, keys) => Object.fromEntries(keys.map((k) => [k, value?.[k]]));
const display = (r) => pick(r.start.display, ['value', 'unit', 'field', 'routineValue']);
const weightOf = (r) => r.start?.weightKg ?? null;

// DESIGN.md 4.6 NoteInstruction, compared on the fields given.
const assertInstruction = (instruction, expected) => assert.deepEqual(pick(instruction, Object.keys(expected)), expected);

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

// [STR 6] histories.
const E1 = () => [
  workout('w-001', '2026-11-19', [['bench', sets('40x10', '60x5', '80x8', '80x7', '80x6')]]),
  workout('w-002', '2026-11-15', [['bench', sets('77.5x8', '77.5x8', '77.5x7')]]),
  workout('w-003', '2026-11-12', [['bench', sets('77.5x8', '77.5x7', '77.5x6')]]),
  workout('w-004', '2026-07-01', [['bench', sets('90x8', '90x8', '90x8')]]),
];
const e1Input = (extra = {}) => input({ workouts: E1(), rows: ['bench'], prescriptions: [rx('A1', 'bench', 8, 12)], ...extra });

const E4 = () => [
  workout('k-1', '2026-08-13', [['squat', sets('100x5', '100x5', '100x4')]]),
  workout('k-2', '2026-08-10', [['squat', sets('97.5x5', '97.5x5', '97.5x5')]]),
  workout('k-3', '2026-08-06', [['squat', sets('95x5', '95x5', '95x5')]]),
];

const E5 = () => [
  workout('pw-1', '2026-11-05', [['pullUpWeighted', sets('10x6', '10x6', '10x5')]]),
  workout('pw-2', '2026-11-12', [['pullUpWeighted', sets('12.5x6', '12.5x5', '12.5x5')]]),
];
const E5_MEASUREMENTS = [{ date: '2026-09-30', weightKg: 80.0 }, { date: '2026-11-15', weightKg: 81.0 }];
const e5Input = (start, end, extra = {}) =>
  input({ workouts: E5(), rows: ['pullUpWeighted'], bodyMeasurements: E5_MEASUREMENTS, profile: { bodyweightNowKg: 81 }, prescriptions: [rx('W1', 'pullUpWeighted', start, end)], ...extra });

const E6 = () => [
  workout('pa-1', '2026-11-10', [['pullUpAssisted', sets('25x8', '25x7', '25x7')]]),
  workout('pa-2', '2026-11-17', [['pullUpAssisted', sets('20x8', '20x7', '20x6')]]),
];
const e6Input = (extra = {}) => input({ workouts: E6(), rows: ['pullUpAssisted'], profile: { bodyweightNowKg: 70 }, prescriptions: [rx('S1', 'pullUpAssisted', 6, 10)], ...extra });

const E12 = () => [
  workout('pu-1', '2026-11-19', [['pushUp', sets('-x20', '-x18', '-x15')]]),
  workout('pu-2', '2026-11-16', [['pushUp', sets('-x22', '-x18', '-x16')]]),
  workout('pu-3', '2026-11-12', [['pushUp', sets('-x19', '-x19', '-x17')]]),
];

const E13 = () => [
  workout('h-1', '2026-11-19', [['plank', sets(hold(60), hold(45))]]),
  workout('h-2', '2026-11-16', [['plank', sets(hold(75), hold(60))]]),
  workout('h-3', '2026-11-12', [['plank', sets(hold(70), hold(50))]]),
];
const PLANK_60 = () => [rx('K1', 'plank', null, null, null, { durationSeconds: 60 })];

const E14 = () => [
  workout('f-1', '2026-11-16', [['farmersWalk', sets(carry(30, 40), carry(30, 40), carry(32.5, 30))]]),
  workout('f-2', '2026-11-09', [['farmersWalk', sets(carry(30, 40), carry(30, 40))]]),
  workout('f-3', '2026-11-02', [['farmersWalk', sets(carry(27.5, 40), carry(27.5, 40))]]),
];
const WALK_40 = () => [rx('F1', 'farmersWalk', null, null, null, { distanceMeters: 40 })];

// [STR 6] E20: plain pull-ups (reps at body weight 80 kg) as the variant source of Pull Up (Weighted), 3 x 6-8.
const E20 = () => [
  workout('pl-1', '2026-11-18', [['pullUp', sets('-x12', '-x11', '-x10')]]),
  workout('pl-2', '2026-11-14', [['pullUp', sets('-x12', '-x11', '-x11')]]),
  workout('pl-3', '2026-11-11', [['pullUp', sets('-x11', '-x11', '-x10')]]),
];
function e20Input({ kit, profile = {}, weightUnit = 'kg' } = {}) {
  const inp = input({ workouts: E20(), rows: ['pullUpWeighted', 'pullUp'], weightUnit, profile: { bodyweightNowKg: 80, ...profile }, prescriptions: [rx('V1', 'pullUpWeighted', 6, 8)] });
  inp.database['729237D1'].proxies = [{ templateId: '1B2B1E7C', ratio: 1.0, kind: 'variant' }];
  if (kit !== undefined) inp.database['729237D1'].addedLoadKit = kit;
  return inp;
}

const E16 = () => [
  workout('l-1', '2026-11-19', [['latPulldown', sets('w30x12', '55x12', '55x11', '55x10', 'd40x8')]]),
  workout('l-2', '2026-11-15', [['latPulldown', sets('55x12', '55x10', 'f55x9')]]),
  workout('l-3', '2026-11-12', [['latPulldown', sets('50x12', '50x12', '50x11')]]),
];

const BAND = () => [
  workout('n-1', '2026-11-19', [['bandPullUp', sets('30x6', '40x6', '35x5')]]),
  workout('n-2', '2026-11-12', [['bandPullUp', sets('50x6', '50x6')]]),
];
const bandInput = (extra = {}) => input({ workouts: BAND(), rows: ['bandPullUp'], profile: { bodyweightNowKg: 80 }, prescriptions: [rx('N1', 'bandPullUp', 6, 10)], ...extra });

// ---------------------------------------------------------------------------------------------------------------

describe('bodyweight_weighted: added load on a system-load scale [STR 2.3, J1; R-07-119, R-07-124]', () => {
  test('E5a: BW(day) is 80.0 for both sessions, so S = 90 and 92.5; 111.0; +6.25 kg; expected 6', () => {
    const r = only(e5Input(4, 6));
    near(r.strength.e1rmKg, 111, D4, 'e1rmKg');
    assert.deepEqual(pick(r.strength.basisSet, ['workoutId', 'reps', 'rirSource']), { workoutId: 'pw-2', reps: 6, rirSource: 'reps_fell' });
    assert.equal(r.strength.gapDays, 9);
    near(r.start.rawDisplay, 92.5, D4, 'rawDisplay (system scale)');
    near(r.start.targetDisplay, 87.875, D4, 'targetDisplay (system scale)');
    assert.deepEqual(display(r), { value: 6.25, unit: 'kg', field: 'added', routineValue: 6.25 });
    assert.equal(r.start.weightKg, 6.25);
    assert.equal(r.start.expectedReps, 6);
    near(r.start.lossPct, 0.71, D2, 'lossPct on the system scale');
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 7.5, expectedReps: 5 });
    assert.equal(r.start.confidence, 'high');
  });

  test('without a confirmed body weight the latest measurement on or before asOf is used', () => {
    const r = only(e5Input(4, 6, { profile: { bodyweightNowKg: null } }));
    assert.equal(r.start.weightKg, 6.25);
  });

  test('E5b: a target below body weight gives 0 added with bodyweight_exceeds_target; expected 9 at body weight', () => {
    const r = only(e5Input(8, 12));
    near(r.start.rawDisplay, 83.25, D4, 'rawDisplay');
    near(r.start.targetDisplay, 79.0875, D4, 'targetDisplay');
    assert.equal(r.start.weightKg, 0);
    assert.equal(r.start.display.value, 0);
    assert.ok(flagsOf(r).has('bodyweight_exceeds_target'));
    assert.equal(r.start.expectedReps, 9);
    assert.equal(r.start.fit, 'in_range');
  });

  test('E5c: no measurement and no confirmed body weight: needs_input with bodyweight, fallback find_working_weight', () => {
    const r = only(e5Input(4, 6, { bodyMeasurements: [], profile: { bodyweightNowKg: null } }));
    assert.equal(r.status, 'needs_input');
    assert.equal(r.needs, 'bodyweight', 'needs is one string (DESIGN 4.6)');
    assert.deepEqual(pick(r.fallback, ['kind', 'reps', 'rir']), { kind: 'find_working_weight', reps: 5, rir: 2 });
    assert.deepEqual(pick(r.strength, ['kind', 'source', 'lastTrained', 'gapDays']), { kind: 'load', source: null, lastTrained: '2026-11-12', gapDays: 9 });
    assert.equal(weightOf(r), null);
    assert.equal(r.start.confidence, null);
    assertInstruction(r.start.noteInstruction, { kind: 'find_working_weight', reps: 5, rir: 2 });
  });

  test('a null or 0 added weight is body weight only; a negative one is unusable', () => {
    const at = (spec) => {
      const workouts = ['2026-11-18', '2026-11-15', '2026-11-12'].map((d, i) => workout(`z-${i}`, d, [['pullUpWeighted', sets(...spec)]]));
      return only(input({ workouts, rows: ['pullUpWeighted'], profile: { bodyweightNowKg: 80 }, prescriptions: [rx('W1', 'pullUpWeighted', 4, 6)] }));
    };
    near(at(['0x8', '0x8', '0x7']).strength.e1rmKg, 104, D4, 'weight 0 (80 x 39 / 30)');
    near(at(['-x8', '-x8', '-x7']).strength.e1rmKg, 104, D4, 'weight null');
    const negative = { ...blank, weight_kg: -5, reps: 8 };
    const r = at([negative, negative]);
    assert.equal(r.status, 'no_history');
    assert.ok(flagsOf(r).has('no_usable_weights'));
  });

  test('the create-side name bodyweight_reps reads as bodyweight_weighted (D-015, R-07-123)', () => {
    const inp = e5Input(4, 6);
    inp.templates['729237D1'].type = 'bodyweight_reps';
    assert.equal(only(inp).start.weightKg, 6.25);
  });

  test('without a body-weight fraction there is no load model: no strength block and an empty start (DESIGN 4.6)', () => {
    const inp = e5Input(4, 6);
    inp.database['729237D1'].bodyweightFraction = null;
    const r = only(inp);
    assert.equal(r.status, 'no_load_model');
    assert.equal(r.strength, null);
    assert.equal(r.start.weightKg, null);
    assert.equal(r.start.confidence, null);
    assertInstruction(r.start.noteInstruction, { kind: 'find_working_weight', reps: 5, rir: 2 });
  });

  test('load maths follow the type, never the title (R-07-123)', () => {
    const inp = e1Input();
    inp.templates['79D0BB3A'] = { type: 'weight_reps', title: 'Pull Up (Weighted)', equipment: 'machine', is_custom: false };
    const r = only(inp);
    assert.equal(r.start.weightKg, 70);
    assert.equal(r.start.display.field, 'load');
  });
});

describe('bodyweight_assisted: assistance rounds up [STR 2.3, J1, J4; R-07-118, R-07-125]', () => {
  test('E6: S = 45 and 50; lower of two 57.0; assistance 70 - 42.75 = 27.25 rounds up to 30 kg; expected 10', () => {
    const r = only(e6Input());
    near(r.strength.e1rmKg, 57, D4, 'e1rmKg');
    near(r.start.rawDisplay, 45, D4, 'rawDisplay');
    near(r.start.targetDisplay, 42.75, D4, 'targetDisplay');
    assert.deepEqual(display(r), { value: 30, unit: 'kg', field: 'assistance', routineValue: 30 });
    assert.equal(r.start.weightKg, 30);
    assert.equal(r.start.expectedReps, 10);
    assert.equal(r.start.fit, 'in_range');
    assert.equal(r.start.confidence, 'high');
    assert.equal(r.start.nextUp ?? null, null, 'nextUp is for loads and added loads');
  });

  test('less assistance reads as more strength (R-07-125)', () => {
    const r = only(e6Input());
    const [newer, older] = r.strength.sessionScores;
    near(newer, 63.3333, D4, '11-17 at 20 kg assistance');
    near(older, 57, D4, '11-10 at 25 kg assistance');
  });

  test('a missing assistance never reads as unassisted: null-assistance sets are unusable', () => {
    const workouts = E6();
    workouts[1].exercises[0].sets.push({ index: 3, ...parseSet('-x12') });
    const mixed = only(e6Input({ workouts }));
    near(mixed.strength.sessionScores[0], 63.3333, D4, 'read as unassisted, 70 x 12 would score 98');
    near(mixed.strength.heaviestRecentKg, 50, 1e-9, 'heaviestRecentKg');
    assert.equal(mixed.start.weightKg, 30);
    const none = [workout('pa-9', '2026-11-17', [['pullUpAssisted', sets('-x8', '-x8')]])];
    const r = only(e6Input({ workouts: none }));
    assert.equal(r.status, 'no_history');
    assert.ok(flagsOf(r).has('no_usable_weights'));
  });

  test('assistance not needed: a target at or above body weight gives 0 with assistance_not_needed', () => {
    const workouts = [
      workout('pa-3', '2026-11-10', [['pullUpAssisted', sets('0x12', '0x12')]]),
      workout('pa-4', '2026-11-17', [['pullUpAssisted', sets('0x12', '0x11')]]),
    ];
    const r = only(e6Input({ workouts }));
    near(r.strength.e1rmKg, 98, D4, 'e1rmKg');
    near(r.start.targetDisplay, 73.5, D4, 'targetDisplay');
    assert.equal(r.start.weightKg, 0);
    assert.ok(flagsOf(r).has('assistance_not_needed'));
    assert.equal(r.start.expectedReps, 10);
  });

  test('no assistance left above the range has no reach: D-075 names a heaviest load, and less assistance than none is no load', () => {
    // 4-6: T = 98 x 30 / 36 x 0.95 = 77.58 >= 70, so 0 kg with assistance_not_needed; 30 x (98 / 70 - 1) - 2 = 10 > 6 + 2.
    const workouts = [
      workout('pa-3', '2026-11-10', [['pullUpAssisted', sets('0x12', '0x12')]]),
      workout('pa-4', '2026-11-17', [['pullUpAssisted', sets('0x12', '0x11')]]),
    ];
    const r = only(e6Input({ workouts, prescriptions: [rx('S1', 'pullUpAssisted', 4, 6)] }));
    assert.equal(r.start.weightKg, 0);
    assert.ok(flagsOf(r).has('assistance_not_needed'));
    assert.equal(r.start.fit, 'above_range');
    assert.equal(r.start.reach, null);
  });

  test("more assistance than the machine offers: empty, assistance_exceeds_equipment", () => {
    const r = only(e6Input({ profile: { bodyweightNowKg: 70, equipment: { assistance: { unit: 'kg', step: 5, max: 25 } } } }));
    assert.equal(r.start.weightKg, null);
    assert.ok(flagsOf(r).has('assistance_exceeds_equipment'));
    assert.deepEqual(pick(r.start.noteInstruction, ['kind', 'reps', 'rir']), { kind: 'find_working_weight', reps: 8, rir: 2 });
  });

  test('the create-side name bodyweight_assisted_reps reads as bodyweight_assisted (D-015)', () => {
    const inp = e6Input();
    inp.templates['2C37EC5E'].type = 'bodyweight_assisted_reps';
    assert.equal(only(inp).start.weightKg, 30);
  });

  test('E20, the assisted machine with plain pull-up history only: no proxy joins them, so no_history, weight empty, find_working_weight {10, 2} (DESIGN 8.1 change 127)', () => {
    const r = only(input({ workouts: E20(), rows: ['pullUpAssisted', 'pullUp'], profile: { bodyweightNowKg: 80 }, prescriptions: [rx('V2', 'pullUpAssisted', 8, 12)] }));
    assert.equal(r.status, 'no_history');
    assert.equal(r.strength.source, null);
    assert.equal(weightOf(r), null);
    assertInstruction(r.start.noteInstruction, { kind: 'find_working_weight', reps: 10, rir: 2 });
  });
});

describe('E20, a variant: plain pull-ups to the weighted version [STR 2.9, 6 E20; test list item 11]', () => {
  test('plain pull-ups scored at S = 80 give 112.0; raw 88.4211, x 0.95 = 84.0; +3.75 kg on the plate grid; expected 8; medium (variant cap); calibrate', () => {
    const r = only(e20Input());
    assert.equal(r.status, 'ok');
    assert.equal(r.strength.source, 'variant');
    assert.equal(r.strength.from, '1B2B1E7C');
    near(r.strength.e1rmKg, 112, D4, 'e1rmKg');
    near(r.strength.heaviestRecentKg, 80, D4, 'heaviestRecentKg');
    near(r.start.rawDisplay, 88.4211, D4, 'rawDisplay');
    near(r.start.targetDisplay, 84, D4, 'targetDisplay (the jump cap 88.0 does not bind)');
    assert.ok(!flagsOf(r).has('jump_cap'));
    assert.ok(r.start.margins.every((m) => m.kind !== 'variant' || m.pct === 0));
    assert.deepEqual(display(r), { value: 3.75, unit: 'kg', field: 'added', routineValue: 3.75 });
    assert.equal(r.start.weightKg, 3.75);
    assert.equal(r.start.expectedReps, 8, '30 x (112 / 83.75 - 1) - 2 = 8.12');
    assert.equal(r.start.fit, 'in_range');
    assert.equal(r.start.confidence, 'medium');
    assertInstruction(r.start.noteInstruction, { kind: 'calibrate', upIfRepsAbove: 8, downIfRepsBelow: 6, rir: 2, step: 1.25, unit: 'kg' });
  });

  test('kit plates (a confirmed dip belt and plates) gives the same +3.75 kg', () => {
    const r = only(e20Input({ kit: 'plates' }));
    assert.equal(r.start.weightKg, 3.75);
    assert.equal(r.start.noteInstruction.step, 1.25);
  });

  test('kit dumbbells (no dip belt: a dumbbell between the feet): 4.0 rounds down on the dumbbell list with 0 first to +2.5 kg; expected 8 (8.73); calibrate with a 2.5 kg step', () => {
    const r = only(e20Input({ kit: 'dumbbells' }));
    assert.deepEqual(display(r), { value: 2.5, unit: 'kg', field: 'added', routineValue: 2.5 });
    assert.equal(r.start.weightKg, 2.5);
    assert.equal(r.start.expectedReps, 8);
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 5, expectedReps: 7 });
    assertInstruction(r.start.noteInstruction, { kind: 'calibrate', step: 2.5, unit: 'kg' });
  });

  test('a pounds lifter with kit dumbbells and 5 lb steps: 8.8185 lb rounds to 5 lb (0, 5, 10 lb); expected 8; "add 5 lb"', () => {
    const r = only(e20Input({ kit: 'dumbbells', weightUnit: 'lbs' }));
    assert.deepEqual(display(r), { value: 5, unit: 'lb', field: 'added', routineValue: 5 });
    near(r.start.weightKg, 5 / LB_PER_KG, 1e-6, 'weightKg (5 lb stored unrounded)');
    assert.equal(r.start.expectedReps, 8, '30 x (112 / 82.268 - 1) - 2 = 8.84');
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 10, expectedReps: 7 });
    assertInstruction(r.start.noteInstruction, { kind: 'calibrate', step: 5, unit: 'lb' });
  });
});

describe("the added-load grid follows the entry's kit [STR J2, J3, 3.1; test list item 11; DESIGN 4.7, 8.1 change 125]", () => {
  // E5a's target, 87.875 on the system scale at body weight 81, is +6.875 kg before rounding; E5's sessions log 10 and
  // 12.5 kg, so the history votes kg.
  const withKit = (kit, profile = {}) => {
    const inp = e5Input(4, 6, { profile: { bodyweightNowKg: 81, ...profile } });
    if (kit !== undefined) inp.database['729237D1'].addedLoadKit = kit;
    return only(inp);
  };

  test('plates: the default step grid, +6.25 kg (E5a)', () => {
    const r = withKit('plates');
    assert.equal(r.start.weightKg, 6.25);
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 7.5, expectedReps: 5 });
  });

  test('dumbbells: the dumbbell list with 0 first, +5 kg; next 7.5 kg', () => {
    const r = withKit('dumbbells');
    assert.equal(r.start.weightKg, 5);
    assert.equal(r.start.expectedReps, 6, '30 x (111 / 86 - 1) - 2 = 6.72');
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 7.5, expectedReps: 5 });
  });

  test('kettlebells: the kettlebell list with 0 first (0, 4, 6, 8, ...), +6 kg; next 8 kg', () => {
    const r = withKit('kettlebells');
    assert.equal(r.start.weightKg, 6);
    assert.equal(r.start.expectedReps, 6, '30 x (111 / 87 - 1) - 2 = 6.28');
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 8, expectedReps: 5 });
  });

  test('bodyweight (a dip belt with nothing to hang): the grid [0], body weight alone, no step up', () => {
    const r = withKit('bodyweight');
    assert.equal(r.start.weightKg, 0);
    assert.equal(r.start.display.value, 0);
    assert.equal(r.start.nextUp, null);
    assert.equal(r.start.expectedReps, 9, '30 x (111 / 81 - 1) - 2 = 9.11');
  });

  test('dumbbells of 2 and 4 kg (kit list 0, 2, 4): +6.875 >= 4 + 2, so +4 kg, above_equipment_maximum, low (P4-01)', () => {
    const r = withKit('dumbbells', { equipment: { dumbbell: { unit: 'kg', values: [2, 4] } } });
    assert.equal(r.start.weightKg, 4);
    assert.equal(r.start.nextUp, null);
    assert.equal(r.start.expectedReps, 7, '30 x (111 / 85 - 1) - 2 = 7.18');
    assert.equal(r.start.fit, 'in_range');
    assert.ok(flagsOf(r).has('above_equipment_maximum'));
    assert.equal(r.start.confidence, 'low');
    assertInstruction(r.start.noteInstruction, { kind: 'calibrate', upIfRepsAbove: 6, downIfRepsBelow: 4, rir: 2, step: 2, unit: 'kg' });
  });

  test('bodyweight kit (grid [0]): the +6.875 kg target is above the maximum; a target at body weight (E5b) is not', () => {
    const r = withKit('bodyweight');
    assert.ok(flagsOf(r).has('above_equipment_maximum'));
    assert.equal(r.start.confidence, 'low');
    const inp = e5Input(8, 12);
    inp.database['729237D1'].addedLoadKit = 'bodyweight';
    const atBodyweight = only(inp);
    assert.equal(atBodyweight.start.weightKg, 0);
    assert.ok(flagsOf(atBodyweight).has('bodyweight_exceeds_target'));
    assert.ok(!flagsOf(atBodyweight).has('above_equipment_maximum'));
  });

  test('reach on an added load held at the top (P4-01): body weight alone (expected 9 above 4-6) reaches 9-11; +4 kg in range none', () => {
    // Grid [0]: every range starts at +0 kg, where 9 reps leave 2; the highest 3-count range holding 9 within + 2 is 9-11.
    assert.deepEqual(withKit('bodyweight').start.reach, { repsCap: 15, repRange: [9, 11] });
    const inRange = withKit('dumbbells', { equipment: { dumbbell: { unit: 'kg', values: [2, 4] } } });
    assert.ok(flagsOf(inRange).has('above_equipment_maximum'));
    assert.equal(inRange.start.fit, 'in_range');
    assert.equal(inRange.start.reach, null, 'a start at the top that meets its effort target has nothing to reach');
  });

  test('reach on body weight alone without the flag (D-075): a beginner at a fixed 6 is held at +0 kg, expected 9, and reaches a fixed 9', () => {
    // 111 x 30 / 38 x 0.9 = 78.87 on the system scale, below body weight 81: +0 kg with bodyweight_exceeds_target, the
    // only load of the grid [0], not above it. 9 > 6 + 2; a fixed 9 still starts at +0 kg, where 9 <= 9 <= 9 + 2.
    const inp = e5Input(6, 6, { profile: { bodyweightNowKg: 81, experienceStated: 'beginner', experienceApparent: 'beginner' } });
    inp.database['729237D1'].addedLoadKit = 'bodyweight';
    const r = only(inp);
    assert.equal(r.start.weightKg, 0);
    assert.ok(flagsOf(r).has('bodyweight_exceeds_target'));
    assert.ok(!flagsOf(r).has('above_equipment_maximum'));
    assert.equal(r.start.nextUp, null);
    assert.equal(r.start.expectedReps, 9);
    assert.equal(r.start.fit, 'above_range');
    assert.deepEqual(r.start.reach, { repsCap: 15, repRange: [9, 9] });
  });

  test('an added_load answer wins over every kit: a 0.5 kg step gives +6.5 kg whatever the kit', () => {
    for (const kit of ['plates', 'dumbbells', 'kettlebells', 'bodyweight']) {
      const r = withKit(kit, { equipment: { added_load: { unit: 'kg', step: 0.5 } } });
      assert.equal(r.start.weightKg, 6.5, kit);
      assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 7, expectedReps: 5 }, kit);
    }
  });

  test("J2: a held dumbbell takes the dumbbell answer's unit: 15.1568 lb rounds to 15 lb on the user's list with 0 first", () => {
    const r = withKit('dumbbells', { equipment: { dumbbell: { unit: 'lb', values: [5, 10, 15, 20, 25, 30] } } });
    assert.deepEqual(display(r), { value: 15, unit: 'lb', field: 'added', routineValue: 15 });
    near(r.start.weightKg, 15 / LB_PER_KG, 1e-6, 'weightKg');
    assert.equal(r.start.expectedReps, 5, '30 x (111 / 87.8039 - 1) - 2 = 5.93');
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 20, expectedReps: 4 }, 'the next dumbbell, not a 2.5 lb plate step');
    assert.ok(flagsOf(r).has('unit_differs_from_account'));
    assert.ok(flagsOf(r).has('unit_differs_from_history'));
    const plates = withKit('plates', { equipment: { dumbbell: { unit: 'lb', values: [5, 10, 15, 20, 25, 30] } } });
    assert.equal(plates.start.display.unit, 'kg', 'plates take no unit from the dumbbell answer');
    assert.equal(plates.start.weightKg, 6.25);
  });
});

describe('the other paths [STR 2.3, 2.13; test list item 15; DESIGN 4.6 NoteInstruction]', () => {
  test('E12, reps_only capacity: 20, week one 17.5, expected 15 above 8-12; no weight; calibrate without a step (R-07-117, R-07-126)', () => {
    const r = only(input({ workouts: E12(), rows: ['pushUp'], prescriptions: [rx('U1', 'pushUp', 8, 12)] }));
    assert.equal(r.status, 'ok');
    assert.equal(r.strength.kind, 'capacity');
    near(r.strength.repCapacity, 20, D4, 'repCapacity');
    assert.equal(r.strength.basisSet.workoutId, 'pu-1', 'the tie goes to the newer 11-19');
    assert.equal(r.start.weightKg, null);
    assert.equal(r.start.expectedReps, 15);
    assert.equal(r.start.fit, 'above_range');
    assert.equal(r.start.confidence, 'high');
    assertInstruction(r.start.noteInstruction, { kind: 'calibrate', upIfRepsAbove: 12, downIfRepsBelow: 8, rir: 2, step: null, unit: null });
  });

  test('reps_only below the range: capacity 8 gives week one 6.1, expected 4', () => {
    const workouts = [
      workout('c-1', '2026-11-19', [['pushUp', sets('-x8', '-x7')]]),
      workout('c-2', '2026-11-16', [['pushUp', sets('-x8', '-x7')]]),
      workout('c-3', '2026-11-12', [['pushUp', sets('-x7', '-x7')]]),
    ];
    const r = only(input({ workouts, rows: ['pushUp'], prescriptions: [rx('U1', 'pushUp', 8, 12)] }));
    near(r.strength.repCapacity, 8, D4, 'repCapacity');
    assert.equal(r.start.expectedReps, 4);
    assert.equal(r.start.fit, 'below_range');
  });

  // Review finding p5-returning P5L-02: a reps_only exercise has no weight to find and its note never says to find one,
  // so a start without an estimate has no week-one instruction, never find_working_weight. Nor a rep calibration: the
  // start sees only the prescribed range, while a body-weight double track shows its reps up to the rep cap.
  test('reps_only without history: no week-one instruction, never find_working_weight (P5L-02)', () => {
    const r = only(input({ workouts: [], rows: ['pushUp'], prescriptions: [rx('U1', 'pushUp', 8, 12)] }));
    assert.equal(r.status, 'no_history');
    assert.equal(r.strength.kind, 'capacity');
    assert.equal(r.start.weightKg, null);
    assert.equal(r.start.confidence, null);
    assert.deepEqual(r.start.target, { anchorReps: 8, rir: 2 }, 'the start still states its target');
    assert.equal(r.start.noteInstruction, null);
  });

  test('reps_only without an estimate has no week-one instruction on any status: stale history, an unanswered body weight (P5L-02)', () => {
    const stale = only(input({ workouts: [workout('old-1', '2024-10-01', [['pushUp', sets('-x20', '-x18')]])], rows: ['pushUp'], prescriptions: [rx('U1', 'pushUp', 8, 12)] }));
    assert.equal(stale.status, 'no_history');
    assert.ok(flagsOf(stale).has('stale_history'), 'test setup: the history is stale');
    assert.equal(stale.start.noteInstruction, null);

    const inp = input({ workouts: E5(), rows: ['pullUp', 'pullUpWeighted'], prescriptions: [rx('U2', 'pullUp', 10, 15, [2, 3])] });
    inp.database['1B2B1E7C'].proxies = [{ templateId: '729237D1', ratio: 1.0, kind: 'variant' }];
    const asked = only(inp);
    assert.equal(asked.status, 'needs_input', 'test setup: the variant source lacks body weight');
    assert.equal(asked.needs, 'bodyweight');
    assert.ok(Object.hasOwn(asked, 'fallback'), 'needs_input still names its fallback');
    assert.equal(asked.fallback, null, 'unanswered, there is still no weight to find');
    assert.equal(asked.start.noteInstruction, null);
  });

  test('a loaded start without an estimate still finds its weight: the change is the capacity path\'s alone (P5L-02)', () => {
    const r = only(input({ workouts: [], rows: ['pullUpWeighted'], profile: { bodyweightNowKg: 80 }, prescriptions: [rx('W1', 'pullUpWeighted', 4, 6)] }));
    assert.equal(r.status, 'no_history');
    assert.deepEqual(r.start.noteInstruction, { kind: 'find_working_weight', reps: 5, rir: 2 });
  });

  test('reps_only sets count up to 100 reps', () => {
    const capacity = (first) => only(input({ workouts: [workout('c-9', '2026-11-19', [['pushUp', sets(first, '-x60')]])], rows: ['pushUp'], prescriptions: [rx('U1', 'pushUp', 8, 12)] })).strength.repCapacity;
    near(capacity('-x100'), 100, D4, '100 reps count');
    near(capacity('-x101'), 60, D4, '101 reps are left out');
  });

  test('reps_only without a body-weight fraction has no load model and no week-one instruction (P5L-02)', () => {
    const inp = input({ workouts: E12(), rows: ['pushUp'], prescriptions: [rx('U1', 'pushUp', 8, 12)] });
    inp.database['392887AA'].bodyweightFraction = null;
    const r = only(inp);
    assert.equal(r.status, 'no_load_model');
    assert.equal(r.strength, null);
    assert.equal(r.start.weightKg, null);
    assert.equal(r.start.noteInstruction, null);
  });

  test('a reps_only target from a load variant: 111.0 at f x BWnow = 81 is capacity 30 x (111 / 81 - 1) = 11.1111; expected 7 (DESIGN 16.4 #22)', () => {
    const inp = input({
      workouts: E5(), rows: ['pullUp', 'pullUpWeighted'], bodyMeasurements: E5_MEASUREMENTS, profile: { bodyweightNowKg: 81 },
      prescriptions: [rx('U2', 'pullUp', 8, 12)],
    });
    inp.database['1B2B1E7C'].proxies = [{ templateId: '729237D1', ratio: 1.0, kind: 'variant' }];
    const r = only(inp);
    assert.equal(r.status, 'ok');
    assert.equal(r.strength.kind, 'capacity');
    assert.equal(r.strength.source, 'variant');
    assert.equal(r.strength.from, '729237D1');
    near(r.strength.repCapacity, 11.1111, D4, 'repCapacity');
    assert.equal(r.start.weightKg, null);
    assert.equal(r.start.expectedReps, 7, 'week one (41.1111 x 0.95 - 30 = 9.0556) at 2 RIR');
    assert.equal(r.start.fit, 'below_range');
    assert.equal(r.start.confidence, 'medium');
  });

  test('the same target without any body weight: the load source is not used; needs_input with bodyweight (DESIGN 16.4 #22)', () => {
    const inp = input({ workouts: E5(), rows: ['pullUp', 'pullUpWeighted'], prescriptions: [rx('U2', 'pullUp', 8, 12)] });
    inp.database['1B2B1E7C'].proxies = [{ templateId: '729237D1', ratio: 1.0, kind: 'variant' }];
    const r = only(inp);
    assert.equal(r.status, 'needs_input');
    assert.equal(r.needs, 'bodyweight');
    assert.equal(weightOf(r), null);
  });

  test('E13, a hold: longest holds 60, 75, 70 s give 70 s; floor to 5 s of min(60, 52.5) = 50 s; calibrate in 5 s steps', () => {
    const r = only(input({ workouts: E13(), rows: ['plank'], prescriptions: PLANK_60() }));
    assert.equal(r.status, 'ok');
    assert.equal(r.strength.kind, 'hold');
    near(r.strength.holdSeconds, 70, D4, 'holdSeconds');
    assert.equal(r.start.durationSeconds, 50);
    assert.equal(r.start.weightKg ?? null, null);
    assert.equal(r.start.confidence, 'medium');
    assertInstruction(r.start.noteInstruction, { kind: 'calibrate', upIfRepsAbove: null, downIfRepsBelow: null, step: 5, unit: 's' });
  });

  test('a hold without history: find_working_weight with the prescribed seconds and no reps or RIR', () => {
    const r = only(input({ workouts: [], rows: ['plank'], prescriptions: PLANK_60() }));
    assertInstruction(r.start.noteInstruction, { kind: 'find_working_weight', reps: null, rir: null, seconds: 60 });
  });

  test('holds count from 1 to 900 seconds', () => {
    const at = (seconds) => only(input({
      workouts: ['2026-11-19', '2026-11-16', '2026-11-12'].map((d, i) => workout(`hb-${i}`, d, [['plank', sets(hold(seconds))]])),
      rows: ['plank'], prescriptions: PLANK_60(),
    }));
    const kept = at(900);
    assert.equal(kept.status, 'ok');
    near(kept.strength.holdSeconds, 900, D4, 'holdSeconds');
    assert.equal(kept.start.durationSeconds, 60, 'min(60, 0.75 x 900)');
    assert.equal(at(901).status, 'no_history');
  });

  test('E14, a carry by distance: 32.5 x 30 m does not prove 40 m; 30, 30, 27.5 give 30; x 0.95 = 28.5 -> 27.5 kg; calibrate by load', () => {
    const r = only(input({ workouts: E14(), rows: ['farmersWalk'], prescriptions: WALK_40() }));
    assert.equal(r.status, 'ok');
    assert.equal(r.strength.kind, 'carry');
    near(r.strength.carryKg, 30, D4, 'carryKg');
    assert.equal(r.start.weightKg, 27.5);
    assert.equal(r.start.confidence, 'medium');
    assertInstruction(r.start.noteInstruction, { kind: 'calibrate', upIfRepsAbove: null, downIfRepsBelow: null, rir: null, step: 2.5, unit: 'kg' });
  });

  test('a carry by duration (weight_duration): sets held at least 0.9 x 60 s prove the load', () => {
    const workouts = [
      workout('g-1', '2026-11-16', [['carryByTime', sets(carryFor(30, 60), carryFor(30, 60), carryFor(32.5, 40))]]),
      workout('g-2', '2026-11-09', [['carryByTime', sets(carryFor(30, 60), carryFor(30, 55))]]),
      workout('g-3', '2026-11-02', [['carryByTime', sets(carryFor(27.5, 60), carryFor(27.5, 60))]]),
    ];
    const r = only(input({ workouts, rows: ['carryByTime'], prescriptions: [rx('F2', 'carryByTime', null, null, null, { durationSeconds: 60 })] }));
    assert.equal(r.strength.kind, 'carry');
    near(r.strength.carryKg, 30, D4, 'carryKg');
    assert.equal(r.start.weightKg, 27.5);
  });

  test('a carry without a proving set: find_working_weight with no reps or RIR', () => {
    const workouts = [workout('f-9', '2026-11-16', [['farmersWalk', sets(carry(32.5, 20), carry(32.5, 20))]])];
    const r = only(input({ workouts, rows: ['farmersWalk'], prescriptions: WALK_40() }));
    assert.equal(weightOf(r), null);
    assertInstruction(r.start.noteInstruction, { kind: 'find_working_weight', reps: null, rir: null });
  });

  test('a plate-loaded carry after a change of gym: weight empty with the old value as the hint (DESIGN 16.4 #23)', () => {
    const workouts = [
      workout('s-1', '2026-11-16', [['sledPush', sets(carry(100, 20), carry(100, 20))]]),
      workout('s-2', '2026-11-09', [['sledPush', sets(carry(100, 20), carry(100, 20))]]),
      workout('s-3', '2026-11-02', [['sledPush', sets(carry(95, 20), carry(95, 20))]]),
    ];
    const sled = (gymChanged) => only(input({ workouts, rows: ['sledPush'], profile: { gymChanged }, prescriptions: [rx('F3', 'sledPush', null, null, null, { distanceMeters: 20 })] }));
    const same = sled(false);
    near(same.strength.carryKg, 100, D4, 'carryKg');
    assert.equal(same.start.weightKg, 95, '100 x 0.95 on the plate-loaded 2.5 kg steps');
    const moved = sled(true);
    assert.equal(moved.status, 'ok');
    assert.equal(moved.start.weightKg, null);
    assertInstruction(moved.start.noteInstruction, { kind: 'find_working_weight', reps: null, rir: null });
    assert.ok(JSON.stringify(moved.start.hint ?? null).includes('95'), `hint ${JSON.stringify(moved.start.hint)}`);
  });

  test('E14 on dumbbells up to 25 kg: 28.5 >= 25 + 2.5, so the carry starts at 25 kg, above_equipment_maximum, low (P4-01)', () => {
    const upTo = (top) => ({ dumbbell: { unit: 'kg', values: Array.from({ length: top / 2.5 }, (_, i) => 2.5 * (i + 1)) } });
    const r = only(input({ workouts: E14(), rows: ['farmersWalk'], profile: { equipment: upTo(25) }, prescriptions: WALK_40() }));
    assert.equal(r.start.weightKg, 25);
    assert.ok(flagsOf(r).has('above_equipment_maximum'));
    assert.equal(r.start.confidence, 'low', 'medium for E14 alone');
    assert.ok(r.start.confidenceReasons.includes('above_equipment_maximum'));
    assertInstruction(r.start.noteInstruction, { kind: 'calibrate', upIfRepsAbove: null, downIfRepsBelow: null, rir: null, step: 2.5, unit: 'kg' });
    const atTop = only(input({ workouts: E14(), rows: ['farmersWalk'], profile: { equipment: upTo(27.5) }, prescriptions: WALK_40() }));
    assert.equal(atTop.start.weightKg, 27.5, '28.5 < 27.5 + 2.5: E14 as on any grid');
    assert.ok(!flagsOf(atTop).has('above_equipment_maximum'));
    assert.equal(atTop.start.confidence, 'medium');
  });

  test('reach is a load path\'s (P4-01): null on capacity above its range (E12), a hold (E13), a carry at the top (E14), nominal, no load model', () => {
    const capacity = only(input({ workouts: E12(), rows: ['pushUp'], prescriptions: [rx('U1', 'pushUp', 8, 12)] }));
    assert.equal(capacity.start.fit, 'above_range');
    assert.equal(capacity.start.reach, null);
    assert.equal(only(input({ workouts: E13(), rows: ['plank'], prescriptions: PLANK_60() })).start.reach, null);
    const dumbbells = { dumbbell: { unit: 'kg', values: Array.from({ length: 10 }, (_, i) => 2.5 * (i + 1)) } };
    const carry = only(input({ workouts: E14(), rows: ['farmersWalk'], profile: { equipment: dumbbells }, prescriptions: WALK_40() }));
    assert.ok(flagsOf(carry).has('above_equipment_maximum'));
    assert.equal(carry.start.reach, null);
    assert.equal(only(bandInput()).start.reach, null);
    const inp = input({ workouts: E12(), rows: ['pushUp'], prescriptions: [rx('U1', 'pushUp', 8, 12)] });
    inp.database['392887AA'].bodyweightFraction = null;
    assert.equal(only(inp).start.reach, null);
  });

  test('a changed gym leaves a dumbbell carry alone (E14 at 27.5 kg)', () => {
    assert.equal(only(input({ workouts: E14(), rows: ['farmersWalk'], profile: { gymChanged: true }, prescriptions: WALK_40() })).start.weightKg, 27.5);
  });

  test("nominal loads: the newest session's easiest value (most assistance) is carried forward when trained within 21 days", () => {
    const r = only(bandInput());
    assert.equal(r.status, 'ok');
    assert.equal(r.strength.kind, 'nominal');
    assert.equal(r.strength.value, 40);
    assert.equal(r.start.weightKg, 40);
    assert.ok(['medium', 'low'].includes(r.start.confidence));
    assertInstruction(r.start.noteInstruction, { kind: 'calibrate', upIfRepsAbove: 10, downIfRepsBelow: 6, rir: 2, step: null });
  });

  test('nominal loads after a longer gap: find_working_weight with the old value as the hint; status stays ok', () => {
    const r = only(input({ asOf: '2026-12-20', workouts: [BAND()[0]], rows: ['bandPullUp'], profile: { bodyweightNowKg: 80 }, prescriptions: [rx('N1', 'bandPullUp', 6, 10)] }));
    assert.equal(r.status, 'ok');
    assert.equal(r.start.weightKg, null);
    assert.equal(r.start.noteInstruction.kind, 'find_working_weight');
    assert.ok(JSON.stringify(r.start.hint ?? null).includes('40'), `hint ${JSON.stringify(r.start.hint)}`);
  });

  test('the nominal carry-forward ends at the first knot: 21 days carries, 22 does not; with the knot at 28, 25 days carries', () => {
    assert.equal(only(bandInput({ asOf: '2026-12-10' })).start.weightKg, 40, '21 days');
    const late = only(bandInput({ asOf: '2026-12-11' }));
    assert.equal(late.start.weightKg, null, '22 days');
    assert.equal(late.start.noteInstruction.kind, 'find_working_weight');
    assert.equal(only(bandInput({ asOf: '2026-12-14' })).start.weightKg, null, '25 days at the default knots');
    const rules = makeRules({ 'startingLoad.gapKnots': [[28, 0], [56, 0.1], [182, 0.2], [365, 0.3]] });
    const moved = only(bandInput({ asOf: '2026-12-14' }), rules);
    assert.equal(moved.start.weightKg, 40, '25 days with the first knot at 28');
    assert.equal(moved.start.noteInstruction.kind, 'calibrate');
  });

  test('a proxy never joins a nominal entry (band labels follow no load relation): neither as the target nor as the source [STR 2.9; DESIGN 8.1 change 127]', () => {
    const target = input({ workouts: E20(), rows: ['bandPullUp', 'pullUp'], profile: { bodyweightNowKg: 80 }, prescriptions: [rx('N1', 'bandPullUp', 6, 10)] });
    target.database.NOMINALB.proxies = [{ templateId: '1B2B1E7C', ratio: 1.0, kind: 'variant' }];
    const asTarget = only(target);
    assert.equal(asTarget.status, 'no_history');
    assert.equal(asTarget.start.weightKg, null);
    const source = input({ workouts: BAND(), rows: ['pullUpAssisted', 'bandPullUp'], profile: { bodyweightNowKg: 80 }, prescriptions: [rx('V2', 'pullUpAssisted', 8, 12)] });
    source.database['2C37EC5E'].proxies = [{ templateId: 'NOMINALB', ratio: 1.0, kind: 'variant' }];
    const asSource = only(source);
    assert.equal(asSource.status, 'no_history');
    assert.equal(asSource.strength.source, null);
  });

  test('a carry and a hold keep their start whatever the RIR in the prescription: the injury reserve is shown in words, not taken off the load (DESIGN 16.4 #33)', () => {
    const carry = (rir) => only(input({ workouts: E14(), rows: ['farmersWalk'], prescriptions: [rx('F1', 'farmersWalk', null, null, rir, { distanceMeters: 40 })] }));
    for (const rir of [null, [1, 2], [2, 3], [3, 4]]) assert.equal(carry(rir).start.weightKg, 27.5, `carry at RIR ${JSON.stringify(rir)}`);
    const holdAt = (rir) => only(input({ workouts: E13(), rows: ['plank'], prescriptions: [rx('K1', 'plank', null, null, rir, { durationSeconds: 60 })] }));
    for (const rir of [null, [2, 3], [3, 4]]) assert.equal(holdAt(rir).start.durationSeconds, 50, `hold at RIR ${JSON.stringify(rir)}`);
  });

  test('cardio durations and distance work are not_applicable; floors and steps are excluded_type; none has a strength or start block', () => {
    const run = (name, extra = {}) => only(input({ workouts: [workout('x-1', '2026-11-19', [[name, sets(hold(600))]])], rows: [name], prescriptions: [rx('X1', name, null, null, null, { durationSeconds: 600, ...extra })] }));
    for (const [name, status, extra] of [['climbing', 'not_applicable'], ['running', 'not_applicable', { distanceMeters: 5000 }], ['stairFloors', 'excluded_type'], ['stairSteps', 'excluded_type']]) {
      const r = run(name, extra);
      assert.equal(r.status, status, name);
      assert.equal(r.strength, null, `${name}: strength`);
      assert.equal(r.start, null, `${name}: start`);
    }
  });

  test('an unknown type string is unsupported and never throws', () => {
    const inp = e1Input();
    inp.templates['79D0BB3A'].type = 'mystery_type';
    let r;
    assert.doesNotThrow(() => {
      r = only(inp);
    });
    assert.equal(r.status, 'unsupported');
    assert.equal(r.strength, null);
    assert.equal(r.start, null);
  });
});

// R-06-103 (BRIEF §6 "lower the loads"): on the other loaded paths the injury step lowers the added load, adds
// assistance and lowers a carry, one grid step each; paths without a load (capacity, a hold, a nominal label) keep
// their start. `injuryStress` is the row's field buildStrengthInput fills from the profile's injuries.
function withInjury(inp, templateId, stress = 2) {
  inp.database[templateId].injuryStress = stress;
  return inp;
}
const marginOf = (r, kind) => r.start.margins.find((m) => m.kind === kind)?.pct;

describe('a reported problem area on the other paths [R-06-103; BRIEF §6]', () => {
  test('E5a weighted: +6.25 -> +5 kg (1.25 kg steps); the injury margin 1.25 / 87.25 of the system load; expected 6', () => {
    const r = only(withInjury(e5Input(4, 6), '729237D1'));
    assert.equal(r.start.weightKg, 5);
    assert.equal(r.start.display.field, 'added');
    assert.ok(r.start.flags.includes('lowered_for_injury'));
    near(marginOf(r, 'injury'), 1.43, D2, 'injury margin: (87.25 - 86) / 87.25');
    near(r.start.lossPct, 0.71, D2, 'the rounding loss stays the rounded +6.25 kg\'s');
    assert.equal(r.start.expectedReps, 6, 'floor(30 x (111 / 86 - 1) - 2)');
  });

  test('E5b weighted at body weight: no added load to take off, so injury_at_lightest_load', () => {
    const r = only(withInjury(e5Input(8, 12), '729237D1'));
    assert.equal(r.start.weightKg, 0);
    assert.ok(r.start.flags.includes('injury_at_lightest_load'));
    assert.ok(!r.start.flags.includes('lowered_for_injury'));
  });

  test('E6 assisted: 30 -> 35 kg of assistance; the injury margin 5 / 40 of the system load; expected 16 above 6-10', () => {
    const r = only(withInjury(e6Input(), '2C37EC5E'));
    assert.deepEqual(display(r), { value: 35, unit: 'kg', field: 'assistance', routineValue: 35 });
    assert.ok(r.start.flags.includes('lowered_for_injury'));
    near(marginOf(r, 'injury'), 12.5, D2, 'injury margin: (40 - 35) / 40');
    assert.equal(r.start.expectedReps, 16, 'floor(30 x (57 / 35 - 1) - 2)');
    assert.equal(r.start.fit, 'above_range');
  });

  test('E14 carry: 27.5 -> 25 kg; the injury margin 2.5 / 27.5; the rounding loss stays 28.5 -> 27.5; calibrate by 2.5 kg', () => {
    const r = only(withInjury(input({ workouts: E14(), rows: ['farmersWalk'], prescriptions: WALK_40() }), '50C613D0'));
    assert.equal(r.start.weightKg, 25);
    assert.ok(r.start.flags.includes('lowered_for_injury'));
    near(marginOf(r, 'injury'), 9.09, D2, 'injury margin');
    near(r.start.lossPct, 3.51, D2, 'rounding loss (28.5 - 27.5) / 28.5');
    assertInstruction(r.start.noteInstruction, { kind: 'calibrate', upIfRepsAbove: null, downIfRepsBelow: null, rir: null, step: 2.5, unit: 'kg' });
  });

  test('no load, no step: capacity (E12), a hold (E13) and a nominal band keep their start', () => {
    const cases = [
      [() => input({ workouts: E12(), rows: ['pushUp'], prescriptions: [rx('U1', 'pushUp', 8, 12)] }), '392887AA'],
      [() => input({ workouts: E13(), rows: ['plank'], prescriptions: PLANK_60() }), 'C6C9B8A0'],
      [() => bandInput(), 'NOMINALB'],
    ];
    for (const [make, t] of cases) {
      const plain = only(make());
      const hurt = only(withInjury(make(), t));
      assert.deepEqual(hurt.start, plain.start, t);
    }
  });
});

describe('properties [STR 6.3; test list item 17]', () => {
  test('order independence: workouts and sets reversed (indexes kept) give byte-identical output', () => {
    for (const make of [e1Input, () => input({ workouts: E16(), rows: ['latPulldown'], prescriptions: [rx('L1', 'latPulldown', 10, 15)] })]) {
      const forward = make();
      const reversed = make();
      reversed.workouts.reverse();
      for (const w of reversed.workouts) for (const x of w.exercises) x.sets.reverse();
      assert.equal(JSON.stringify(startingLoads(reversed, R)), JSON.stringify(startingLoads(forward, R)));
    }
  });

  test('identity round trip: 80 x 8 at RPE 8, anchored at 8 reps and RIR 2 with margins off, gives raw 80', () => {
    const rules = makeRules({ 'startingLoad.margins': { calibration: 0, calibrationCautious: 0, related: 0, reported: 0, variant: 0 } });
    const r = only(input({ workouts: [workout('id-1', '2026-11-19', [['bench', sets('80x8@8')]])], rows: ['bench'], prescriptions: [rx('A1', 'bench', 8, 12, [2, 2])] }), rules);
    near(r.start.rawDisplay, 80, 1e-9, 'rawDisplay');
    assert.equal(r.start.weightKg, 80);
    assert.equal(r.start.expectedReps, 8);
  });

  test('no clock: without asOf the engine refuses to run (ASOF_MISSING)', () => {
    const inp = e1Input();
    delete inp.asOf;
    assert.throws(() => startingLoads(inp, R), { name: 'EngineError', code: 'ASOF_MISSING', exit: 2 });
  });

  test('identical input gives byte-identical output, and the input is never changed (pure)', () => {
    const plain = e1Input();
    const frozen = deepFreeze(e1Input());
    const first = JSON.stringify(startingLoads(plain, R));
    assert.equal(JSON.stringify(startingLoads(plain, R)), first);
    assert.deepEqual(plain, e1Input());
    assert.equal(JSON.stringify(startingLoads(frozen, R)), first);
  });

  test('a later asOf never gives a heavier load (E1, E3-style pounds, E16) or less assistance (E6)', () => {
    const offsets = [0, 15, 30, 45, 60, 100, 182, 250, 365, 500, 729, 731, 900];
    const cases = [e1Input, (extra = {}) => input({ workouts: E16(), rows: ['latPulldown'], prescriptions: [rx('L1', 'latPulldown', 10, 15)], ...extra })];
    for (const make of cases) {
      let previous = Infinity;
      for (const offset of offsets) {
        const w = weightOf(only(make({ asOf: addDays(AS_OF, offset) })));
        const value = w === null ? -Infinity : w;
        assert.ok(value <= previous, `asOf + ${offset}: ${w} after ${previous}`);
        previous = value;
      }
    }
    let previousAssistance = -Infinity;
    for (const offset of [0, 30, 100, 300]) {
      const r = only(e6Input({ asOf: addDays(AS_OF, offset) }));
      if (r.start.weightKg === null) continue;
      assert.ok(r.start.weightKg >= previousAssistance, `asOf + ${offset}: assistance ${r.start.weightKg}`);
      previousAssistance = r.start.weightKg;
    }
  });

  test('assistance is at or above its target; loads are on the grid, at or below T and the jump cap', () => {
    for (const [r, bodyweight] of [[only(e6Input()), 70], [only(e20Input()), 80]]) {
      assert.ok(r.start.weightKg >= bodyweight - r.start.targetDisplay - 1e-6, `assistance ${r.start.weightKg} for T ${r.start.targetDisplay}`);
    }
    const r = only(e1Input());
    assert.ok(r.start.weightKg <= r.start.targetDisplay + 1e-4);
    assert.ok(r.start.weightKg <= 1.1 * r.strength.heaviestRecentKg + 1e-9);
  });
});

// mulberry32, the canonical generator: a fixed seed gives the same cases on every run and platform.
function mulberry32(seed) {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('properties over 150 seeded random barbell histories [STR 6.3, 2.12; test list item 17]', () => {
  const rand = mulberry32(20261124);
  const choose = (list) => list[Math.floor(rand() * list.length)];
  const RANGES = [[3, 5], [5, 8], [6, 10], [8, 12], [10, 15], [12, 15]];
  const RIRS = [[0, 0], [0, 1], [1, 2], [2, 3]];
  const RPES = [null, null, null, null, 6, 7, 7.5, 8, 8.5, 9, 9.5, 10];
  const TYPES = ['normal', 'normal', 'normal', 'normal', 'normal', 'normal', 'normal', 'failure', 'warmup', 'dropset'];
  const LEVELS = ['beginner', 'intermediate', 'advanced', null];
  const cases = Array.from({ length: 150 }, (_, n) => {
    const offsets = new Set();
    const count = 1 + Math.floor(rand() * 5);
    while (offsets.size < count) offsets.add(Math.floor(rand() * 300));
    const workouts = [...offsets].map((offset, i) => {
      const setList = Array.from({ length: 1 + Math.floor(rand() * 5) }, (__, j) => ({
        index: j, type: choose(TYPES), weight_kg: 20 + 2.5 * Math.floor(rand() * 49), reps: 1 + Math.floor(rand() * 15),
        rpe: choose(RPES), duration_seconds: null, distance_meters: null,
      }));
      return workout(`r${n}-${i}`, addDays(AS_OF, -offset), [['bench', setList]]);
    });
    const [start, end] = choose(RANGES);
    return { n, workouts, start, end, rir: choose(RIRS), stated: choose(LEVELS), apparent: choose(LEVELS) };
  });
  const run = (c, asOf = AS_OF) =>
    only(input({ asOf, workouts: structuredClone(c.workouts), rows: ['bench'], profile: { experienceStated: c.stated, experienceApparent: c.apparent }, prescriptions: [rx('A1', 'bench', c.start, c.end, c.rir)] }));

  test('every result keeps the invariants of steps I to K', () => {
    for (const c of cases) {
      const r = run(c);
      const where = `case ${c.n}`;
      assert.ok(['ok', 'no_history'].includes(r.status), `${where}: status ${r.status}`);
      const w = weightOf(r);
      if (r.status === 'no_history' || w === null) {
        assert.equal((r.start?.noteInstruction ?? r.noteInstruction).kind, 'find_working_weight', where);
        continue;
      }
      const flags = flagsOf(r);
      const steps = (w - 20) / 2.5;
      assert.ok(w >= 20 && Math.abs(steps - Math.round(steps)) < 1e-9, `${where}: ${w} kg is not on the 20 + 2.5 kg grid`);
      if (flags.has('rounded_up_to_minimum')) {
        assert.equal(w, 20, where);
        assert.ok(20 <= r.start.rawDisplay + 1e-4, `${where}: the minimum exceeds raw ${r.start.rawDisplay}`);
      } else {
        assert.ok(w <= r.start.targetDisplay + 1e-4, `${where}: ${w} kg above T ${r.start.targetDisplay}`);
      }
      assert.ok(w <= 1.1 * r.strength.heaviestRecentKg + 1e-6, `${where}: ${w} kg above 1.10 x ${r.strength.heaviestRecentKg}`);
      assert.equal(r.start.target.rir, Math.max(1, c.rir[1]), where);
      assert.ok(r.start.expectedReps >= c.start, `${where}: expected ${r.start.expectedReps} below the anchor ${c.start}`);
      const fit = r.start.expectedReps < c.start ? 'below_range' : r.start.expectedReps > c.end + 2 ? 'above_range' : 'in_range';
      assert.equal(r.start.fit, fit, where);
      assert.ok(['high', 'medium', 'low'].includes(r.start.confidence), where);
      const quiet = r.start.confidence === 'high' && fit === 'in_range' && !flags.has('rounded_up_to_minimum') && !flags.has('jump_cap');
      assert.equal(r.start.noteInstruction === null, quiet, `${where}: note instruction ${JSON.stringify(r.start.noteInstruction)}`);
    }
  });

  test('determinism and monotonic loads: the same case twice is identical, a later asOf is never heavier', () => {
    for (const c of cases) {
      const now = run(c);
      assert.equal(JSON.stringify(run(c)), JSON.stringify(now), `case ${c.n}`);
      let previous = weightOf(now) ?? -Infinity;
      for (const offset of [45, 400, 800]) {
        const w = weightOf(run(c, addDays(AS_OF, offset))) ?? -Infinity;
        assert.ok(w <= previous, `case ${c.n}, asOf + ${offset}: ${w} after ${previous}`);
        previous = w;
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The synthetic Hevy fixtures (test list item 18): offset timestamps, null and missing fields, both pound factors.

const hevy = (user, file) => readFixture('hevy', user, file).response.body;

function userKgWorkouts() {
  const pulled = [1, 2, 3].flatMap((n) => hevy('user-kg', `workouts-page-${n}.json`).workouts);
  const events = [1, 2].flatMap((n) => hevy('user-kg', `workout-events-page-${n}.json`).events);
  const live = new Map(pulled.map((w) => [w.id, w]));
  for (const event of events) {
    if (event.type === 'updated') live.set(event.workout.id, event.workout);
    else if (event.type === 'deleted') live.delete(event.id);
  }
  return [...live.values()];
}

// The workouts of the given templates, each reduced to those exercises.
function workoutsOf(all, templateIds) {
  return all
    .map((w) => ({ ...w, exercises: w.exercises.filter((x) => templateIds.includes(x.exercise_template_id)) }))
    .filter((w) => w.exercises.length > 0);
}

const measurements = (user) => hevy(user, 'body-measurements-page-1.json').body_measurements.map((m) => ({ date: m.date, weightKg: m.weight_kg ?? null }));

describe('engine input from the user-kg fixture [STR 4.1, test list item 18]', () => {
  const squat = (workouts, orderKnown) =>
    only(input({ asOf: '2026-11-20', workouts, orderKnown, rows: ['squat'], bodyMeasurements: measurements('user-kg'), prescriptions: [rx('Q1', 'squat', 5, 8, [2, 3])] }));

  test('Squat from the workouts: RPE from October on; 11-09 is the median at 89.4167; 65 kg, expected 8', () => {
    const r = squat(workoutsOf(userKgWorkouts(), ['D04AC939']), true);
    nearList(r.strength.sessionScores, [92.5, 89.4167, 86.3333]);
    near(r.strength.e1rmKg, 89.4167, D4, 'e1rmKg');
    assert.deepEqual(pick(r.strength.basisSet, ['date', 'weightKg', 'reps', 'rpe', 'rir', 'rirSource']), { date: '2026-11-09', weightKg: 72.5, reps: 5, rpe: 8, rir: 2, rirSource: 'rpe' });
    assert.equal(r.strength.lastTrained, '2026-11-16');
    assert.equal(r.strength.gapDays, 4);
    assert.equal(r.start.weightKg, 65);
    assert.equal(r.start.expectedReps, 8);
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 67.5, expectedReps: 6 });
    assert.equal(r.start.confidence, 'high');
  });

  test('Squat from GET /v1/exercise_history (order unknown, set index from array position) gives the same 65 kg', () => {
    for (const file of ['exercise-history-D04AC939.json', 'exercise-history-D04AC939-since-2026-10-01.json']) {
      const entries = hevy('user-kg', file).exercise_history;
      const byWorkout = new Map();
      for (const e of entries) {
        if (!byWorkout.has(e.workout_id)) byWorkout.set(e.workout_id, { id: e.workout_id, start_time: e.workout_start_time, end_time: e.workout_end_time, sets: [] });
        byWorkout.get(e.workout_id).sets.push(e);
      }
      const workouts = [...byWorkout.values()].map((w) => ({
        id: w.id, start_time: w.start_time, end_time: w.end_time,
        exercises: [{
          index: 0, exercise_template_id: 'D04AC939', superset_id: null,
          sets: w.sets.map((e, index) => ({ index, type: e.set_type, weight_kg: e.weight_kg, reps: e.reps, rpe: e.rpe, duration_seconds: e.duration_seconds, distance_meters: e.distance_meters })),
        }],
      }));
      const r = squat(workouts, false);
      near(r.strength.e1rmKg, 89.4167, D4, `${file}: e1rmKg`);
      assert.equal(r.start.weightKg, 65, file);
      assert.equal(r.start.confidence, 'high', `${file}: RPE is effort evidence without order`);
    }
  });

  test('Pull Up (Weighted): body weight per day from measurements, one with no weight field; +1.25 kg, medium', () => {
    const workouts = workoutsOf(userKgWorkouts(), ['729237D1']);
    const r = only(input({ asOf: '2026-11-20', workouts, rows: ['pullUpWeighted'], bodyMeasurements: measurements('user-kg'), prescriptions: [rx('W1', 'pullUpWeighted', 5, 8)] }));
    // 11-13 at +5 kg with BW(11-13) = 82.1 (11-01): S = 87.1, 87.1 x (1 + 7/30) = 107.4233; BWnow = 81.4 (11-15).
    near(r.strength.e1rmKg, 107.4233, D4, 'e1rmKg');
    assert.equal(r.strength.sessionsUsed, 1);
    near(r.start.targetDisplay, 82.745, D4, 'targetDisplay');
    assert.deepEqual(display(r), { value: 1.25, unit: 'kg', field: 'added', routineValue: 1.25 });
    assert.equal(r.start.weightKg, 1.25);
    assert.equal(r.start.expectedReps, 6);
    assert.equal(r.start.confidence, 'medium');
  });
});

describe('engine input from the user-lbs fixture [STR 4.1, J2, J6; test list item 18]', () => {
  const lbsWorkouts = () => hevy('user-lbs', 'workouts-page-1.json').workouts;

  test('Bench Press (Barbell) in pounds: 10-26 lies 23 days before 11-18, so 11-18 alone makes the estimate: 180 lb, stored unrounded; medium (R-07-104 to R-07-107)', () => {
    const r = only(input({ asOf: '2026-11-20', weightUnit: 'lbs', workouts: workoutsOf(lbsWorkouts(), ['79D0BB3A']), rows: ['bench'], prescriptions: [rx('A1', 'bench', 8, 12)] }));
    assert.equal(r.strength.display.unit, 'lb');
    near(r.strength.display.e1rm, 252.8333, 1e-3, 'e1rm in lb (205 x 37 / 30)');
    assert.equal(r.strength.sessionsUsed, 1);
    assert.deepEqual(pick(r.strength.basisSet, ['date', 'reps', 'rir', 'rirSource']), { date: '2026-11-18', reps: 6, rir: 1, rirSource: 'reps_held' });
    assert.deepEqual(display(r), { value: 180, unit: 'lb', field: 'load', routineValue: 180 });
    assert.equal(r.start.weightKg, 180 / LB_PER_KG);
    assert.equal(Math.round(r.start.weightKg * LB_PER_KG * 100) / 100, 180);
    assert.equal(r.start.expectedReps, 10);
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 185, expectedReps: 9 });
    assert.equal(r.start.confidence, 'medium', 'one session');
    assertInstruction(r.start.noteInstruction, { kind: 'calibrate', upIfRepsAbove: 12, downIfRepsBelow: 8, rir: 2, step: 5, unit: 'lb' });
  });

  test('Kettlebell Swing logged in whole kilograms on a pounds account: rounded in kg on the bell list', () => {
    const r = only(input({ asOf: '2026-11-20', weightUnit: 'lbs', workouts: workoutsOf(lbsWorkouts(), ['F8A0FCCA']), rows: ['kbSwing'], prescriptions: [rx('K1', 'kbSwing', 10, 15)] }));
    near(r.strength.e1rmKg, 40.8, D4, 'e1rmKg');
    assert.deepEqual(display(r), { value: 24, unit: 'kg', field: 'load', routineValue: 24 });
    assert.equal(r.start.weightKg, 24);
    assert.ok(flagsOf(r).has('unit_differs_from_account'));
    assert.equal(r.start.expectedReps, 19);
    assert.equal(r.start.fit, 'above_range');
    assert.equal(r.start.confidence, 'low', 'a 20-rep basis and no effort evidence');
  });
});

describe('timestamps with offsets are read as UTC days [STR 2.0]', () => {
  test('+05:00 on the next local day is still the UTC day 11-19; -02:00 late on 11-19 is UTC 11-20', () => {
    const east = E1();
    east[0].start_time = '2026-11-20T02:00:00+05:00';
    east[0].end_time = '2026-11-20T03:00:00+05:00';
    const a = only(e1Input({ workouts: east }));
    assert.equal(a.strength.lastTrained, '2026-11-19');
    assert.equal(a.strength.gapDays, 2);
    const west = E1();
    west[0].start_time = '2026-11-19T23:30:00-02:00';
    west[0].end_time = '2026-11-20T00:30:00-02:00';
    const b = only(e1Input({ workouts: west }));
    assert.equal(b.strength.lastTrained, '2026-11-20');
    assert.equal(b.strength.gapDays, 1);
    assert.equal(b.start.weightKg, 70);
  });
});

function nearList(actual, expected) {
  assert.ok(Array.isArray(actual), 'sessionScores is an array');
  assert.equal(actual.length, expected.length, 'sessionScores length');
  expected.forEach((v, i) => near(actual[i], v, D4, `sessionScores[${i}]`));
}

// ---------------------------------------------------------------------------------------------------------------
// buildStrengthInput: from the cache, profile, catalog and database to [STR 4.1], checked through startingLoads.

function databaseOf(entries) {
  const sorted = [...entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    version: TOY.version, hash: 'sha256:toy', taxonomyVersion: TOY.taxonomyVersion,
    entries: new Map(sorted.map((entry) => [entry.id, entry])),
    byTemplate: new Map(sorted.map((entry) => [entry.hevy.templateId, entry.id])),
    slices: [],
  };
}

function resolutionFor(db, links = null) {
  const entries = {};
  const templateToEntry = {};
  for (const entry of db.entries.values()) {
    entries[entry.id] = { status: 'available', via: 'id', templateId: entry.hevy.templateId, reason: null, titleDrift: null, candidates: [], keptBy: null };
    templateToEntry[entry.hevy.templateId] = entry.id;
  }
  for (const entry of db.entries.values()) {
    for (const alias of entry.hevy.aliases ?? []) if (!Object.hasOwn(templateToEntry, alias)) templateToEntry[alias] = entry.id;
  }
  for (const [templateId, entryId] of Object.entries(links?.aliases ?? {})) {
    if (!Object.hasOwn(templateToEntry, templateId) && db.entries.has(entryId)) templateToEntry[templateId] = entryId;
  }
  return { taxonomyVersion: '1.0.0', dbVersion: db.version, catalogFetchedAt: '2026-11-20T08:00:00.000Z', entries, templateToEntry };
}

const TOY_DB = databaseOf(TOY.entries);
const customTemplate = (id, title, primary, secondary) => ({ id, title, type: 'weight_reps', primary_muscle_group: primary, secondary_muscle_groups: secondary, equipment: 'barbell', is_custom: true, thumbnail_url: null });
const CATALOG = {
  schema: 'catalog/1',
  fetchedAt: '2026-11-20T08:00:00.000Z',
  templates: [
    ...[1, 2].flatMap((n) => hevy('user-kg', `exercise-templates-page-${n}.json`).exercise_templates),
    { id: '50DFDFAB', title: 'Incline Bench Press (Barbell)', type: 'weight_reps', primary_muscle_group: 'chest', secondary_muscle_groups: ['triceps', 'shoulders'], equipment: 'barbell', is_custom: false, thumbnail_url: null },
    { id: 'D57C2EC7', title: 'Hip Thrust (Barbell)', type: 'weight_reps', primary_muscle_group: 'glutes', secondary_muscle_groups: ['hamstrings'], equipment: 'barbell', is_custom: false, thumbnail_url: null },
    { id: '0AB12C3D', title: 'Overhead Press (Barbell, archived)', type: 'weight_reps', primary_muscle_group: 'shoulders', secondary_muscle_groups: ['triceps'], equipment: 'barbell', is_custom: false, thumbnail_url: null },
    { id: 'DDCC3821', title: 'Squat (Smith Machine)', type: 'weight_reps', primary_muscle_group: 'quadriceps', secondary_muscle_groups: ['hamstrings', 'glutes'], equipment: 'machine', is_custom: false, thumbnail_url: null },
    customTemplate('c-my-bench', 'My Bench', 'chest', ['triceps', 'shoulders']),
    customTemplate('c-glute-bridge', 'My Glute Bridge', 'glutes', ['hamstrings']),
  ],
};

// [SYN 2.3.1]: the cache keeps NWorkouts.
function canonWorkout(w) {
  return {
    id: w.id, routineId: null,
    startTime: new Date(Date.parse(w.start_time)).toISOString(),
    endTime: new Date(Date.parse(w.end_time)).toISOString(),
    createdAt: new Date(Date.parse(w.end_time)).toISOString(),
    updatedAt: new Date(Date.parse(w.end_time)).toISOString(),
    exercises: w.exercises.map((x) => ({
      index: x.index, templateId: x.exercise_template_id, title: x.exercise_template_id, supersetId: null,
      sets: x.sets.map((s) => ({ index: s.index, type: s.type, weightKg: s.weight_kg, reps: s.reps, durationSeconds: s.duration_seconds, distanceMeters: s.distance_meters, rpe: s.rpe, customMetric: null })),
    })),
  };
}

function cacheOf(workouts) {
  const entries = {};
  for (const w of workouts) entries[w.id] = { fingerprint: `fp-${w.id}`, deleted: null, body: canonWorkout(w), previous: [] };
  return { schema: 'workout-cache/1', since: null, lastFullPullAt: null, knownIds: Object.keys(entries).sort(), workouts: entries };
}

function profile6c({ stated = 'intermediate', population = { ageRange: '18_39', ageYears: null }, bodyweightKg = null, convention = 'per_dumbbell', knownLifts = [], confirmed = [] } = {}) {
  return {
    schema: 'profile/1', planName: 'Test Plan', language: 'en', confirmedAt: '2026-11-20',
    experience: { stated, confirmed: stated, returning: false },
    goals: ['mass'], schedule: { days: 3, reliable: true }, sessionCapMin: 60, exercisesPerSession: 'auto', focus: null, injuries: [],
    health: { screen: { heartCondition: false, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false }, flag: false, clearance: 'not_needed' },
    population, conservative: { value: false, reasons: [] }, planType: 'full_body', customSessions: null,
    equipment: { location: 'commercial_gym', items: [], confirmed, exclude: [], grids: {}, dumbbellConvention: convention, gymChanged: false },
    units: { weight: 'kg', perEntry: {} },
    bodyweight: { kg: bodyweightKg, source: bodyweightKg === null ? null : 'interview', date: bodyweightKg === null ? null : '2026-11-20' },
    preferences: { loved: [], disliked: [], mustInclude: [], mustExclude: [], notes: '' },
    warmupSets: false, supersets: 'if_needed', optOuts: [], excludedMuscles: [], knownLifts,
    lifestyle: { sleepStress: null, physicalJob: null, cardio: null }, anythingElse: '', acceptedDecisions: [],
    overrides: { ban: [], pin: [], setsDelta: [], forcePair: [], forbidPair: [] }, consents: { customExercises: [] },
  };
}

function bodyWeightList(entries) {
  const list = entries.map((entry) => ({ ...entry }));
  Object.defineProperty(list, 'entries', { value: list, enumerable: false });
  return list;
}

function loadRx(key, entryId, start, end, rir = [1, 2]) {
  const entry = TOY.entries.find((e) => e.id === entryId);
  return { key, entryId, templateId: entry.hevy.templateId, sets: 3, repRange: { start, end }, rir: { min: rir[0], max: rir[1] }, durationSeconds: null, distanceMeters: null };
}

const NO_LINKS = () => ({ entries: {}, aliases: {}, overrides: {} });
const NO_OVERRIDES = () => ({ excludeWorkoutIds: [], excludeSets: [], keepSets: [] });

// DESIGN.md 4.6: callers pass taxonomy, rules, history, links and overrides; history only where a test needs it.
function ctxFor({ workouts, prescriptions, profile = profile6c(), bodyWeights = [], asOf = AS_OF, links = NO_LINKS(), overrides = NO_OVERRIDES(), history, taxonomy = TAXONOMY }) {
  const ctx = {
    asOf, account: { weightUnit: 'kg' }, profile, cache: cacheOf(workouts), bodyWeights: bodyWeightList(bodyWeights),
    catalog: CATALOG, resolution: resolutionFor(TOY_DB, links), db: TOY_DB, prescriptions, taxonomy, rules: R, links, overrides,
  };
  if (history !== undefined) ctx.history = history;
  return ctx;
}

const viaBuilder = (ctx) => {
  const built = buildStrengthInput(ctx);
  const out = startingLoads(built, R);
  assert.equal(out.length, ctx.prescriptions.length);
  return { built, result: out.find((r) => r.key === ctx.prescriptions[0].key) };
};

// A HistorySummary (DESIGN.md 4.6) whose apparent experience is the given level.
function historySummary(apparent) {
  return {
    asOf: AS_OF, workouts: { total: 40, last84Days: 12, lastDate: '2026-11-19', daysSinceLast: 2 },
    schedule: { sessionsPerWeek: 3, consistency: 1, typicalMinutes: 60 },
    experience: { apparent, trainingWeeks: 12, returning: false },
    equipment: { locationGuess: 'commercial_gym', gymSessions: 12, of: 12, items: { barbell: 12 } },
    units: { account: 'kg', perEntry: {} }, dumbbellConvention: 'unknown', rpe: { share: 0, suggestTracking: true },
    favourites: [], bodyweight: null, byEntry: {},
  };
}

describe('buildStrengthInput then startingLoads [DESIGN 4.6; STR 4.1]', () => {
  const unrelated = workout('other-1', '2026-11-20', [['squat', sets('100x5', '100x5')]]);

  test('E1 from the cache: the prescribed workouts, order known, asOf kept; 70 kg', () => {
    const { built, result } = viaBuilder(ctxFor({ workouts: [...E1(), unrelated], prescriptions: [loadRx('A1', 'bench_press_barbell', 8, 12)] }));
    assert.equal(built.asOf, AS_OF);
    assert.equal(built.orderKnown, true);
    const ids = built.workouts.map((w) => w.id).sort();
    assert.deepEqual(ids, ['w-001', 'w-002', 'w-003', 'w-004']);
    assert.equal(result.status, 'ok');
    assert.equal(result.start.weightKg, 70);
    assert.equal(result.start.confidence, 'high');
  });

  test('wholeHistory keeps what the filtered workouts cannot show: the latest workout of any kind and each pattern\'s last day', () => {
    const { built } = viaBuilder(ctxFor({ workouts: [...E1(), unrelated], prescriptions: [loadRx('A1', 'bench_press_barbell', 8, 12)] }));
    assert.equal(built.wholeHistory.lastWorkoutDate, '2026-11-20');
    assert.deepEqual(pick(built.wholeHistory.patternLastTrained, ['push_horizontal', 'squat']), { push_horizontal: '2026-11-19', squat: '2026-11-20' });
  });

  test("E7 through the database proxy (an entry id) to the bench's template: 47.5 kg, related, low", () => {
    const { built, result } = viaBuilder(ctxFor({ workouts: E1(), prescriptions: [loadRx('A2', 'incline_bench_press_barbell', 8, 10)] }));
    assert.ok(built.workouts.some((w) => w.id === 'w-001'), 'the proxy history is part of the input');
    assert.deepEqual(built.database['50DFDFAB'].proxies, [{ templateId: '79D0BB3A', ratio: 0.8, kind: 'related', estimate: true }],
      'kind, ratio and whether the ratio is an estimate travel (a related proxy citing no source is one, D-087); confidence is the author\'s record (8.1 change 127)');
    assert.equal(result.strength.source, 'related');
    assert.equal(result.strength.estimatedRatio, true);
    assert.ok(result.start.flags.includes('estimated_ratio'));
    assert.equal(result.start.weightKg, 47.5, 'the related margin, as for a sourced ratio');
    assert.equal(result.start.confidence, 'low');
  });

  test('D-087: a proxy is an estimate when the database labels it so or when a related proxy cites no source; a variant needs no source', () => {
    const proxiesOf = (proxies) => {
      const entries = TOY.entries.map((e) => (e.id === 'incline_bench_press_barbell' ? { ...e, proxies } : e));
      const db = databaseOf(entries);
      const ctx = { ...ctxFor({ workouts: [], prescriptions: [loadRx('A2', 'incline_bench_press_barbell', 8, 10)] }), db, resolution: resolutionFor(db) };
      return buildStrengthInput(ctx).database['50DFDFAB'].proxies.map((p) => p.estimate);
    };
    const related = { entryId: 'bench_press_barbell', kind: 'related', ratio: 0.8, confidence: 'low' };
    assert.deepEqual(proxiesOf([{ ...related, sources: ['SRC-x-2020#1'] }]), [false], 'a sourced related ratio (D-028)');
    assert.deepEqual(proxiesOf([{ ...related, sources: ['SRC-x-2020#1'], provenance: 'estimate' }]), [true], 'labelled an estimate');
    assert.deepEqual(proxiesOf([{ ...related, sources: [] }]), [true], 'a related ratio with no source');
    assert.deepEqual(proxiesOf([{ ...related, kind: 'variant', ratio: 1, sources: [] }]), [false], 'a variant ratio is fixed by definition');
  });

  test("R-06-103: each row carries injuryStress, the entry's highest joint stress at a region the profile reports (0 when none)", () => {
    const withJoints = TOY.entries.map((e) => (e.id === 'bench_press_barbell' ? { ...e, joints: { shoulder: 2, elbow: 1, wrist: 1, knee: 0 } } : e));
    const db = databaseOf(withJoints);
    const stressWith = (regions) => {
      const profile = profile6c();
      profile.injuries = regions.map((region) => ({ region, severity: 'moderate', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false, description: '', professionalAdvice: null }));
      const ctx = { ...ctxFor({ workouts: E1(), profile, prescriptions: [loadRx('A1', 'bench_press_barbell', 8, 12)] }), db, resolution: resolutionFor(db) };
      const built = buildStrengthInput(ctx);
      return { stress: built.database['79D0BB3A'].injuryStress, result: startingLoads(built, R)[0] };
    };
    assert.equal(stressWith([]).stress, 0);
    assert.equal(stressWith(['knee']).stress, 0, 'stress 0 at the knee');
    assert.equal(stressWith(['elbow']).stress, 1);
    assert.equal(stressWith(['elbow', 'shoulder']).stress, 2, 'the highest of the reported regions');
    assert.equal(stressWith([]).result.start.weightKg, 70);
    assert.equal(stressWith(['knee']).result.start.weightKg, 70, 'an unaffected exercise keeps its start');
    const elbow = stressWith(['elbow']).result;
    assert.equal(elbow.start.weightKg, 67.5, 'E1 one step lower at a reported elbow');
    assert.ok(elbow.start.flags.includes('lowered_for_injury'));
  });

  test("history under the entry's alias counts: three sessions, 50.6667", () => {
    const workouts = [
      workout('a-1', '2026-11-18', [['ohp', sets('40x8', '40x8', '40x7')]]),
      workout('a-2', '2026-11-15', [['0AB12C3D', sets('40x8', '40x7', '40x7')]]),
      workout('a-3', '2026-11-12', [['0AB12C3D', sets('37.5x8', '37.5x8', '37.5x8')]]),
    ];
    const { result } = viaBuilder(ctxFor({ workouts, prescriptions: [loadRx('D1', 'overhead_press_barbell', 6, 10)] }));
    assert.equal(result.strength.sessionsUsed, 3);
    near(result.strength.e1rmKg, 50.6667, D4, 'e1rmKg');
    assert.equal(result.start.weightKg, 37.5);
  });

  test('links: history under a user alias counts as the entry (E1 with 11-15 and 11-12 logged under the custom c-my-bench)', () => {
    const workouts = E1();
    workouts[1].exercises[0].exercise_template_id = 'c-my-bench';
    workouts[2].exercises[0].exercise_template_id = 'c-my-bench';
    const links = { entries: {}, aliases: { 'c-my-bench': 'bench_press_barbell' }, overrides: {} };
    const { built, result } = viaBuilder(ctxFor({ workouts, links, prescriptions: [loadRx('A1', 'bench_press_barbell', 8, 12)] }));
    assert.deepEqual(built.workouts.map((w) => w.id).sort(), ['w-001', 'w-002', 'w-003', 'w-004']);
    assert.equal(result.strength.sessionsUsed, 3);
    near(result.strength.e1rmKg, 100.75, D4, 'e1rmKg');
    assert.equal(result.start.weightKg, 70);
  });

  test('links: a confirmed anatomy override naming the bridge pattern makes a custom barbell template a related source, ratio 1.0 [STR 2.9 item 4]', () => {
    const workouts = ['2026-11-18', '2026-11-14', '2026-11-11'].map((d, i) => workout(`gb-${i + 1}`, d, [['c-glute-bridge', sets('100x10', '100x10', '100x9')]]));
    const links = { entries: {}, aliases: {}, overrides: { 'c-glute-bridge': { primary: ['glutes'], secondary: ['hamstrings'], pattern: 'bridge', confirmedAt: '2026-11-01' } } };
    const prescriptions = [loadRx('H1', 'hip_thrust_barbell', 8, 12)];
    const { built, result } = viaBuilder(ctxFor({ workouts, links, prescriptions }));
    assert.ok(built.workouts.some((w) => w.id === 'gb-1'), 'the override template history is part of the input');
    assert.equal(result.status, 'ok');
    assert.equal(result.strength.source, 'related');
    assert.equal(result.strength.from, 'c-glute-bridge');
    near(result.strength.ratio, 1, 1e-12, 'ratio');
    near(result.strength.e1rmKg, 136.6667, D4, 'e1rmKg');
    near(result.start.targetDisplay, 82.76875, D4, 'targetDisplay (102.5 x 0.95 x 0.85)');
    assert.equal(result.start.margins.find((m) => m.kind === 'related')?.pct, 15);
    assert.equal(result.start.weightKg, 82.5);
    assert.equal(result.start.expectedReps, 17);
    assert.equal(result.start.confidence, 'low');
    const without = viaBuilder(ctxFor({ workouts, prescriptions })).result;
    assert.equal(without.status, 'no_history', 'without a confirmed override the custom template is never used');
  });

  test('overrides reach the input: excludeWorkoutIds drops w-001 (67.5 kg); keepSets keeps E9c\'s 500 set (450 kg)', () => {
    const excluded = viaBuilder(ctxFor({ workouts: E1(), overrides: { ...NO_OVERRIDES(), excludeWorkoutIds: ['w-001'] }, prescriptions: [loadRx('A1', 'bench_press_barbell', 8, 12)] }));
    assert.deepEqual(excluded.built.overrides.excludeWorkoutIds, ['w-001']);
    near(excluded.result.strength.e1rmKg, 98.1667, D4, 'e1rmKg');
    assert.equal(excluded.result.start.weightKg, 67.5);
    const keep = [{ workoutId: 'o-1', exerciseIndex: 0, setIndex: 2 }];
    const kept = viaBuilder(ctxFor({ workouts: [workout('o-1', '2026-11-16', [['ohp', sets('50x6', '50x6', '500x6')]])], overrides: { ...NO_OVERRIDES(), keepSets: keep }, prescriptions: [loadRx('D1', 'overhead_press_barbell', 6, 10)] }));
    assert.deepEqual(kept.built.overrides.keepSets, keep);
    near(kept.result.strength.e1rmKg, 600, D4, 'e1rmKg');
    assert.equal(kept.result.start.weightKg, 450);
  });

  test("history supplies the apparent experience: an apparent beginner loads E1 with the 10 % margin (67.5 kg), naming both levels", () => {
    const { built, result } = viaBuilder(ctxFor({ workouts: E1(), history: historySummary('beginner'), prescriptions: [loadRx('A1', 'bench_press_barbell', 8, 12)] }));
    assert.equal(built.profile.experienceApparent, 'beginner');
    assert.equal(result.start.experienceUsed, 'beginner');
    assert.ok(result.start.experienceNote.includes('intermediate') && result.start.experienceNote.includes('beginner'));
    assert.equal(result.start.weightKg, 67.5);
  });

  test('the input carries profile.population and the confirmed units per template', () => {
    const profile = profile6c({ population: { ageRange: '40_64', ageYears: 50 } });
    profile.units.perEntry = { bench_press_barbell: 'lb' };
    const { built } = viaBuilder(ctxFor({ workouts: E1(), profile, prescriptions: [loadRx('A1', 'bench_press_barbell', 8, 12)] }));
    assert.deepEqual(built.profile.population, { ageRange: '40_64', ageYears: 50 });
    assert.equal(built.profile.unitByTemplate['79D0BB3A'], 'lb');
    assert.equal(built.profile.olderAdult, false);
  });

  test('a squat-pattern exercise outside the prescription halves E4\'s discount through wholeHistory: 0.0675, 77.5 kg', () => {
    const workouts = [...E4(), workout('g-1', '2026-11-15', [['goblet', sets('24x10', '24x10')]]), workout('b-9', '2026-11-19', [['bench', sets('60x8', '60x8')]])];
    const { built, result } = viaBuilder(ctxFor({ workouts, profile: profile6c({ stated: 'beginner' }), prescriptions: [loadRx('A0', 'squat_barbell', 5, 8, [2, 3])] }));
    assert.deepEqual(built.workouts.map((w) => w.id).sort(), ['k-1', 'k-2', 'k-3']);
    assert.equal(built.wholeHistory.lastWorkoutDate, '2026-11-19');
    assert.equal(built.wholeHistory.patternLastTrained.squat, '2026-11-15');
    near(result.strength.gapDiscount, 0.0675, D4, 'gapDiscount');
    assert.equal(result.start.weightKg, 77.5);
  });

  test('another exercise 4 days ago keeps E1 at a 102-day gap from reading as returning: 60 kg, not 57.5', () => {
    const workouts = [...E1(), workout('q-9', '2027-02-25', [['squat', sets('100x5', '100x5', '100x5')]])];
    const { built, result } = viaBuilder(ctxFor({ asOf: '2027-03-01', workouts, prescriptions: [loadRx('A1', 'bench_press_barbell', 8, 12)] }));
    assert.equal(built.wholeHistory.lastWorkoutDate, '2027-02-25');
    assert.equal(result.strength.gapDays, 102);
    assert.equal(result.start.experienceUsed, 'intermediate');
    assert.equal(result.start.weightKg, 60);
  });

  test('taxonomy gives a Smith entry its plate-loaded grid [TAX T6]: 130 x 0.75 x 0.95 = 92.625 rounds to 92.5 kg', () => {
    const workouts = ['2026-11-19', '2026-11-15', '2026-11-12'].map((d, i) => workout(`sm-${i + 1}`, d, [['DDCC3821', sets('100x8', '100x8', '100x7')]]));
    const { built, result } = viaBuilder(ctxFor({ workouts, prescriptions: [loadRx('S1', 'smith_machine_squat', 8, 12)] }));
    assert.equal(built.database.DDCC3821.loadClass, 'plate_loaded');
    near(result.strength.e1rmKg, 130, D4, 'e1rmKg');
    near(result.start.targetDisplay, 92.625, D4, 'targetDisplay');
    assert.equal(result.start.weightKg, 92.5, 'a 5 kg stack grid would give 90');
    assert.equal(result.start.expectedReps, 10);
    assert.deepEqual(pick(result.start.nextUp, ['value', 'expectedReps']), { value: 95, expectedReps: 9 });
  });

  test("LoadPrescription forms: the generator's rx ([lo, hi], [min, max]), effort {rirMin, rirMax}, an entry id alone, a fixed reps", () => {
    const common = { key: 'A1', entryId: 'bench_press_barbell', sets: 3, durationSeconds: null, distanceMeters: null };
    const forms = [
      { ...common, templateId: '79D0BB3A', repRange: [8, 12], rir: [1, 2] },
      { ...common, templateId: '79D0BB3A', repRange: { start: 8, end: 12 }, effort: { rirMin: 1, rirMax: 2 } },
      { ...common, repRange: { start: 8, end: 12 }, rir: { min: 1, max: 2 } },
    ];
    for (const form of forms) {
      const { result } = viaBuilder(ctxFor({ workouts: E1(), prescriptions: [form] }));
      const what = JSON.stringify(form);
      assert.equal(result.templateId, '79D0BB3A', what);
      assert.deepEqual(pick(result.start.target, ['anchorReps', 'rir']), { anchorReps: 8, rir: 2 }, what);
      assert.equal(result.start.weightKg, 70, what);
      assert.equal(result.start.expectedReps, 11, what);
    }
    const fixed = viaBuilder(ctxFor({ workouts: E1(), prescriptions: [{ ...common, reps: 8, rir: { min: 1, max: 2 } }] })).result;
    assert.equal(fixed.start.weightKg, 70);
    assert.equal(fixed.start.expectedReps, 11);
    assert.equal(fixed.start.fit, 'above_range');
  });

  test('E20 through the variant proxy, body weight from the profile, a confirmed dip belt: +3.75 kg, medium; the assisted machine stays no_history', () => {
    const profile = profile6c({ bodyweightKg: 80, confirmed: ['dip_belt'] });
    const { built, result } = viaBuilder(ctxFor({ workouts: E20(), profile, prescriptions: [loadRx('V1', 'pull_up_weighted', 6, 8)] }));
    assert.equal(built.database['729237D1'].addedLoadKit, 'plates');
    assert.equal(result.strength.source, 'variant');
    assert.equal(result.start.weightKg, 3.75);
    assert.equal(result.start.confidence, 'medium');
    const assisted = viaBuilder(ctxFor({ workouts: E20(), profile, prescriptions: [loadRx('V2', 'pull_up_assisted', 8, 12)] })).result;
    assert.equal(assisted.status, 'no_history');
    assert.equal(assisted.start.weightKg, null);
  });

  test('E5 with the body-weight measurements of the cache and a confirmed dip belt: +6.25 kg (R-07-067)', () => {
    const { result } = viaBuilder(ctxFor({ workouts: E5(), bodyWeights: E5_MEASUREMENTS, profile: profile6c({ bodyweightKg: 81, confirmed: ['dip_belt'] }), prescriptions: [loadRx('W1', 'pull_up_weighted', 4, 6)] }));
    assert.equal(result.start.weightKg, 6.25);
    assert.equal(result.start.display.field, 'added');
  });

  test('E5 in a commercial gym without a confirmed dip belt holds a dumbbell: +5 kg on the dumbbell list, never a plate step it cannot hang', () => {
    const { built, result } = viaBuilder(ctxFor({ workouts: E5(), bodyWeights: E5_MEASUREMENTS, profile: profile6c({ bodyweightKg: 81 }), prescriptions: [loadRx('W1', 'pull_up_weighted', 4, 6)] }));
    assert.equal(built.database['729237D1'].addedLoadKit, 'dumbbells');
    assert.equal(result.start.weightKg, 5);
  });

  test('addedLoadKit per entry from the closed inventory (DESIGN 4.16): the first of plates, dumbbells and kettlebells the entry can carry', () => {
    const prescriptions = [loadRx('K1', 'pull_up_weighted', 6, 8), loadRx('K2', 'crunch_weighted', 10, 15), loadRx('K3', 'chest_dip_weighted', 6, 10), loadRx('K4', 'bench_press_barbell', 8, 12)];
    const kits = (equipment) => {
      const profile = profile6c();
      profile.equipment = { ...profile.equipment, ...equipment };
      const { database } = buildStrengthInput(ctxFor({ workouts: [], profile, prescriptions }));
      return Object.fromEntries(['729237D1', 'D928C232', '29472BE1', '79D0BB3A'].map((t) => [t, database[t].addedLoadKit]));
    };
    assert.deepEqual(kits({}), { '729237D1': 'dumbbells', D928C232: 'plates', '29472BE1': 'bodyweight', '79D0BB3A': null },
      'commercial gym: plates and dumbbells are standard, a dip belt is not until confirmed');
    assert.deepEqual(kits({ confirmed: ['dip_belt'] }), { '729237D1': 'plates', D928C232: 'plates', '29472BE1': 'plates', '79D0BB3A': null }, 'a confirmed belt carries a plate');
    assert.deepEqual(kits({ location: 'home_gym', items: ['dumbbells', 'pull_up_bar'] }), { '729237D1': 'dumbbells', D928C232: 'dumbbells', '29472BE1': 'bodyweight', '79D0BB3A': null },
      'a dumbbell-only home gym');
    assert.deepEqual(kits({ location: 'home_gym', items: ['kettlebells', 'dip_belt', 'pull_up_bar', 'dip_station'] }), { '729237D1': 'kettlebells', D928C232: 'bodyweight', '29472BE1': 'kettlebells', '79D0BB3A': null },
      'a belt carries a held kettlebell; the crunch lists no kettlebell');
    assert.deepEqual(kits({ exclude: ['dumbbells'] }), { '729237D1': 'bodyweight', D928C232: 'plates', '29472BE1': 'bodyweight', '79D0BB3A': null }, 'excluded items leave the inventory');
  });

  test('fail closed: a bodyweight_weighted prescription without a taxonomy is INPUT_INVALID; without one the other prescriptions build', () => {
    const weighted = ctxFor({ workouts: E5(), profile: profile6c({ bodyweightKg: 81 }), prescriptions: [loadRx('W1', 'pull_up_weighted', 4, 6)], taxonomy: null });
    assert.throws(() => buildStrengthInput(weighted), { name: 'EngineError', code: 'INPUT_INVALID' });
    const plain = buildStrengthInput(ctxFor({ workouts: E1(), prescriptions: [loadRx('A1', 'bench_press_barbell', 8, 12)], taxonomy: null }));
    assert.equal(plain.database['79D0BB3A'].addedLoadKit, null);
  });

  test("each row carries the entry's rep class (DESIGN 6a) and own repsCap; null without a taxonomy or a stated cap", () => {
    const withMuscles = TOY.entries.map((e) => (e.id === 'triceps_rope_pushdown' ? { ...e, muscles: { primary: ['triceps'], secondary: [] }, repsCap: 25 } : e));
    const db = databaseOf(withMuscles);
    const prescriptions = [loadRx('R1', 'dumbbell_row', 8, 12), loadRx('R2', 'lateral_raise_dumbbell', 10, 15), loadRx('R3', 'triceps_rope_pushdown', 10, 15)];
    const ctx = { ...ctxFor({ workouts: [], prescriptions }), db, resolution: resolutionFor(db) };
    const rows = buildStrengthInput(ctx).database;
    const of = (t) => pick(rows[t], ['repClass', 'repsCap']);
    assert.deepEqual(of('F1E57334'), { repClass: 'compound', repsCap: null });
    assert.deepEqual(of('422B08F1'), { repClass: 'isolation', repsCap: null }, 'an isolation pattern without small primaries');
    assert.deepEqual(of('94B7239B'), { repClass: 'smallIsolation', repsCap: 25 });
    const plain = buildStrengthInput(ctxFor({ workouts: [], prescriptions: [loadRx('A1', 'bench_press_barbell', 8, 12)], taxonomy: null }));
    assert.deepEqual(pick(plain.database['79D0BB3A'], ['repClass', 'repsCap']), { repClass: null, repsCap: null });
  });

  test("reach through the builder (P4-01): rows at 30 kg x 10 on dumbbells up to 25 kg reach 11-15; the entry's repsCap 12 none", () => {
    // e1RM 30 x (1 + 11 / 30) = 41; 8-12: T = 41 x 30 / 40 x 0.95 = 29.21 >= 25 + 2.5, so 25 kg, expected 17 > 12 + 2.
    // 11-15: T = 41 x 30 / 43 x 0.95 = 27.17 < 27.5, so 25 kg, where 11 <= 17 <= 15 + 2.
    const workouts = ['2026-11-18', '2026-11-14', '2026-11-11'].map((d, i) => workout(`dr-${i + 1}`, d, [['dbRow', sets('30x10', '30x10', '30x9')]]));
    const profile = profile6c();
    profile.equipment.grids = { dumbbell: { unit: 'kg', values: Array.from({ length: 10 }, (_, i) => 2.5 * (i + 1)) } };
    const prescriptions = [loadRx('R1', 'dumbbell_row', 8, 12)];
    const { result } = viaBuilder(ctxFor({ workouts, profile, prescriptions, history: historySummary('intermediate') }));
    assert.equal(result.start.weightKg, 25);
    assert.ok(flagsOf(result).has('above_equipment_maximum'));
    assert.equal(result.start.expectedReps, 17);
    assert.deepEqual(result.start.reach, { repsCap: 15, repRange: [11, 15] });
    const capped = databaseOf(TOY.entries.map((e) => (e.id === 'dumbbell_row' ? { ...e, repsCap: 12 } : e)));
    const ctx = { ...ctxFor({ workouts, profile, prescriptions, history: historySummary('intermediate') }), db: capped, resolution: resolutionFor(capped) };
    assert.deepEqual(viaBuilder(ctx).result.start.reach, { repsCap: 12, repRange: null });
  });

  test('an equipment item the taxonomy lacks is INPUT_INVALID when a weighted entry needs the inventory', () => {
    const profile = profile6c({ bodyweightKg: 81 });
    profile.equipment.confirmed = ['not_an_item'];
    assert.throws(() => buildStrengthInput(ctxFor({ workouts: E5(), profile, prescriptions: [loadRx('W1', 'pull_up_weighted', 4, 6)] })), { name: 'EngineError', code: 'INPUT_INVALID' });
  });

  test("E15 with the profile's pair-total convention: routine value 45", () => {
    const workouts = [
      workout('i-1', '2026-11-18', [['inclineDb', sets('50x10', '50x9', '50x8')]]),
      workout('i-2', '2026-11-14', [['inclineDb', sets('50x10', '50x10', '50x9')]]),
      workout('i-3', '2026-11-11', [['inclineDb', sets('45x10', '45x10', '45x10')]]),
    ];
    const { result } = viaBuilder(ctxFor({ workouts, profile: profile6c({ convention: 'pair_total' }), prescriptions: [loadRx('I1', 'incline_bench_press_dumbbell', 8, 12)] }));
    assert.equal(result.start.weightKg, 45);
    assert.equal(result.start.display.value, 22.5);
  });

  test("E18 from the profile's known lifts (entry ids): 82.5 kg, reported, low", () => {
    const knownLifts = [{ entryId: 'hip_thrust_barbell', weightKg: 100, reps: 10, rpe: null, date: '2026-10-22' }];
    const { result } = viaBuilder(ctxFor({ workouts: [], profile: profile6c({ knownLifts }), prescriptions: [loadRx('H1', 'hip_thrust_barbell', 8, 12)] }));
    assert.equal(result.strength.source, 'reported');
    assert.equal(result.start.weightKg, 82.5);
    assert.equal(result.start.confidence, 'low');
  });

  test('E4 with the age range 65_plus and no years: the older-adult factor applies (0.2024, 65 kg)', () => {
    const profile = profile6c({ stated: 'beginner', population: { ageRange: '65_plus', ageYears: null } });
    const { result } = viaBuilder(ctxFor({ workouts: E4(), profile, prescriptions: [loadRx('A0', 'squat_barbell', 5, 8, [2, 3])] }));
    near(result.strength.gapDiscount, 0.2024, D4, 'gapDiscount');
    assert.equal(result.start.weightKg, 65);
  });

  test('a missing asOf is refused (ASOF_MISSING)', () => {
    const ctx = ctxFor({ workouts: E1(), prescriptions: [loadRx('A1', 'bench_press_barbell', 8, 12)] });
    delete ctx.asOf;
    assert.throws(() => startingLoads(buildStrengthInput(ctx), R), { name: 'EngineError', code: 'ASOF_MISSING', exit: 2 });
  });
});
