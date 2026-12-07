// Unit tests for the starting load of S4-06 (DESIGN.md 4.6 and 5.4; strength-and-starting-load.md 2.10 to 2.12, 2.15,
// 4.2, 6 and test list items 10 to 14 and 16; DECISIONS D-022; REQUIREMENTS R-07-101 to R-07-112, R-07-115,
// R-07-120 to R-07-122). Every expected value comes from the design's worked examples or from hand calculation with
// its formulas (node used as a calculator), never from running the implementation.
//
// Readings of points the design leaves open (each is listed in the package's design gaps):
// - DESIGN.md 4.6 names four modules but not which one exports each function, so each export is looked up across all
//   four; startingLoads takes the StartingLoadInput of [STR 4.1] as written plus 4.6's `wholeHistory`, which these
//   tests derive from the workouts they pass, since those workouts are the whole history.
// - Values the design shows to 4 (or 2) decimals are compared within half a unit of that decimal; loads, reps, units
//   and statuses exactly. `lossPct` is in percent, as 4.2 and E5 show it.
// - Flags are collected from the result, its `strength` and its `start` block. Note instructions are checked on the
//   fields 4.6's NoteInstruction names; a needs_input result carries `needs` and `fallback` beside its status.
// - The calibration margin is one margin of kind "calibration" whose pct is 5 or 10; source margins are kinds
//   "related" and "reported".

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
const LB_PER_KG = 2.20462;
const DAY_MS = 86_400_000;
const dayOf = (text) => Math.floor(Date.parse(text.length === 10 ? `${text}T00:00:00Z` : text) / DAY_MS);
const isoOf = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);

// ---------------------------------------------------------------------------------------------------------------
// Input builders ([STR 4.1]). A set is written "80x8", "80x8@8" (RPE), "w40x10" (warm-up), "f55x9" (failure),
// "d40x8" (drop set), "-x6" (no weight).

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
const lbSets = (...specs) =>
  sets(...specs).map((s) => ({ ...s, weight_kg: s.weight_kg === null ? null : s.weight_kg / LB_PER_KG }));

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
const D2 = 5.1e-3;
const near = (actual, expected, tolerance, what) =>
  assert.ok(typeof actual === 'number' && Math.abs(actual - expected) <= tolerance, `${what}: expected ${expected} ± ${tolerance}, got ${actual}`);
const flagsOf = (r) => new Set([...(r.flags ?? []), ...(r.strength?.flags ?? []), ...(r.start?.flags ?? [])]);
const pick = (value, keys) => Object.fromEntries(keys.map((k) => [k, value?.[k]]));
const marginPct = (r, kind) => r.start.margins.find((m) => m.kind === kind)?.pct;
const FIND_FIELDS = ['kind', 'reps', 'rir'];

// [STR K3], DESIGN.md 4.6 NoteInstruction: on load paths `step` is the grid step at the rounded value and `unit` its unit.
function assertCalibrate(r, up, down, rir, step, unit) {
  const expected = { kind: 'calibrate', upIfRepsAbove: up, downIfRepsBelow: down, rir };
  if (step !== undefined) expected.step = step;
  if (unit !== undefined) expected.unit = unit;
  assert.deepEqual(pick(r.start.noteInstruction, Object.keys(expected)), expected);
}

function assertFind(instruction, reps, rir) {
  assert.deepEqual(pick(instruction, FIND_FIELDS), { kind: 'find_working_weight', reps, rir });
}

// DESIGN.md 4.6: the strength block of a no_history or needs_input result, and its empty start.
function assertEmptyResult(r, { kind, lastTrained, gapDays, reps, rir }) {
  assert.deepEqual(pick(r.strength, ['kind', 'source', 'lastTrained', 'gapDays']), { kind, source: null, lastTrained, gapDays });
  assert.ok(Array.isArray(r.strength.setAside) && Array.isArray(r.strength.possibleTypos), 'setAside and possibleTypos are lists');
  assert.equal(r.start.weightKg, null);
  assert.equal(r.start.confidence, null);
  assertFind(r.start.noteInstruction, reps, rir);
}

// [STR 6] histories.
const E1 = () => [
  workout('w-001', '2026-11-19', [['bench', sets('40x10', '60x5', '80x8', '80x7', '80x6')]]),
  workout('w-002', '2026-11-15', [['bench', sets('77.5x8', '77.5x8', '77.5x7')]]),
  workout('w-003', '2026-11-12', [['bench', sets('77.5x8', '77.5x7', '77.5x6')]]),
  workout('w-004', '2026-07-01', [['bench', sets('90x8', '90x8', '90x8')]]),
];
const e1Input = (extra = {}) => input({ workouts: E1(), rows: ['bench'], prescriptions: [rx('A1', 'bench', 8, 12)], ...extra });

const E16 = () => [
  workout('l-1', '2026-11-19', [['latPulldown', sets('w30x12', '55x12', '55x11', '55x10', 'd40x8')]]),
  workout('l-2', '2026-11-15', [['latPulldown', sets('55x12', '55x10', 'f55x9')]]),
  workout('l-3', '2026-11-12', [['latPulldown', sets('50x12', '50x12', '50x11')]]),
];
const e16Input = (extra = {}) => input({ workouts: E16(), rows: ['latPulldown'], prescriptions: [rx('L1', 'latPulldown', 10, 15)], ...extra });

const E3 = () => [
  workout('b-1', '2026-11-17', [['dbBench', lbSets('60x10', '60x9', '60x8')]]),
  workout('b-2', '2026-11-13', [['dbBench', lbSets('60x9', '60x9', '60x8')]]),
  workout('b-3', '2026-11-10', [['dbBench', lbSets('55x10', '55x10', '55x9')]]),
];
const e3Input = (extra = {}) => input({ workouts: E3(), rows: ['dbBench'], weightUnit: 'lbs', prescriptions: [rx('P1', 'dbBench', 8, 12)], ...extra });

const OHP_E11 = () => [
  workout('m-1', '2026-11-18', [['ohp', sets('20x12', '20x11')]]),
  workout('m-2', '2026-11-15', [['ohp', sets('20x12', '20x10')]]),
  workout('m-3', '2026-11-12', [['ohp', sets('20x11', '20x10')]]),
];
const BEGINNER = { experienceStated: 'beginner', experienceApparent: 'beginner' };

const E15 = () => [
  workout('i-1', '2026-11-18', [['inclineDb', sets('50x10', '50x9', '50x8')]]),
  workout('i-2', '2026-11-14', [['inclineDb', sets('50x10', '50x10', '50x9')]]),
  workout('i-3', '2026-11-11', [['inclineDb', sets('45x10', '45x10', '45x10')]]),
];

const E9 = () => [
  workout('d-1', '2026-10-31', [['deadlift', sets('140x5', '140x5', '140x5')]]),
  workout('d-2', '2026-11-07', [['deadlift', sets('245x5', '145x5', '145x5')]]),
  workout('d-3', '2026-11-14', [['deadlift', sets('145x5', '545x5', '145x4')]]),
];

const E22 = (top) => [
  workout('j-1', '2026-07-01', [['bench', sets('80x8', '80x8', '80x7')]]),
  workout('j-2', '2026-07-04', [['bench', sets('80x8', '80x8', '80x7')]]),
  workout('j-3', '2026-07-08', [['bench', sets('80x8', '80x8', '80x7')]]),
  workout('k-1', '2026-11-18', [['bench', sets(`${top}x8`, `${top}x8`, `${top}x7`)]]),
];

// ---------------------------------------------------------------------------------------------------------------

describe('E1: every field of the result [STR 4.2]', () => {
  const r = only(e1Input());

  test('status and the start block', () => {
    assert.equal(r.status, 'ok');
    const s = r.start;
    assert.equal(s.weightKg, 70);
    assert.deepEqual(pick(s.display, ['value', 'unit', 'field', 'routineValue']), { value: 70, unit: 'kg', field: 'load', routineValue: 70 });
    assert.deepEqual(pick(s.target, ['anchorReps', 'rir']), { anchorReps: 8, rir: 2 });
    near(s.rawDisplay, 75.5625, D4, 'rawDisplay');
    near(s.targetDisplay, 71.7844, D4, 'targetDisplay');
    near(s.lossPct, 2.49, D2, 'lossPct');
    assert.deepEqual(s.margins.map((m) => pick(m, ['kind', 'pct'])), [{ kind: 'calibration', pct: 5 }]);
    assert.equal(s.expectedReps, 11);
    assert.equal(s.fit, 'in_range');
    assert.deepEqual(pick(s.nextUp, ['value', 'expectedReps']), { value: 72.5, expectedReps: 9 });
    assert.equal(s.experienceUsed, 'intermediate');
    assert.equal(s.experienceNote, null);
    assert.equal(s.confidence, 'high');
    assert.deepEqual(s.confidenceReasons, []);
    assert.deepEqual(s.flags, []);
    assert.equal(s.noteInstruction, null);
    assert.equal(s.hint, null);
  });

  test('every load carries its basis and a confidence (R-07-128, R-07-129)', () => {
    assert.ok(r.strength.basisSet !== null && typeof r.strength.basisSet === 'object');
    assert.ok(['high', 'medium', 'low'].includes(r.start.confidence));
  });

  test('no workout id beyond the basis set is returned (DESIGN 4.6 "Never")', () => {
    const text = JSON.stringify(r);
    assert.ok(text.includes('w-002'));
    for (const id of ['w-001', 'w-003', 'w-004']) assert.ok(!text.includes(id), `${id} appears in the result`);
  });

  test('E9: only the basis and the sets set aside name their workouts (DESIGN 4.6 "Never")', () => {
    const text = JSON.stringify(only(input({ workouts: E9(), rows: ['deadlift'], prescriptions: [rx('C1', 'deadlift', 3, 5, [2, 3])] })));
    assert.ok(text.includes('d-3') && text.includes('d-2'), 'the basis (d-3) and the 245 set (d-2)');
    assert.ok(!text.includes('d-1'), 'd-1 is neither the basis nor set aside');
  });
});

describe('worked examples: the starting load [STR 6]', () => {
  test('E1b: from exercise_history, 73.625 x 0.95 = 69.9437 rounds down to 67.5 kg; expected 11; calibrate', () => {
    const r = only(e1Input({ orderKnown: false }));
    near(r.start.rawDisplay, 73.625, D4, 'rawDisplay');
    near(r.start.targetDisplay, 69.9437, D4, 'targetDisplay');
    assert.equal(r.start.weightKg, 67.5);
    assert.equal(r.start.expectedReps, 11);
    assertCalibrate(r, 12, 8, 2, 2.5, 'kg');
  });

  test('E2: squat 4 x 3-5 at RIR 2-3, advanced: 112.5 kg, expected 5, next 115 with 4', () => {
    const workouts = [
      workout('s-1', '2026-11-18', [['squat', sets('120x5@8', '120x5@8.5', '120x5@9')]]),
      workout('s-2', '2026-11-14', [['squat', sets('117.5x5@8', '117.5x5@8', '117.5x5@9')]]),
      workout('s-3', '2026-11-11', [['squat', sets('115x5@7.5', '115x5@8', '115x5@8.5')]]),
    ];
    const r = only(input({ workouts, rows: ['squat'], profile: { experienceStated: 'advanced', experienceApparent: 'advanced' }, prescriptions: [rx('B1', 'squat', 3, 5, [2, 3])] }));
    assert.deepEqual(pick(r.start.target, ['anchorReps', 'rir']), { anchorReps: 3, rir: 3 });
    near(r.start.rawDisplay, 120.7639, D4, 'rawDisplay');
    near(r.start.targetDisplay, 114.7257, D4, 'targetDisplay');
    assert.equal(r.start.weightKg, 112.5);
    assert.equal(r.start.expectedReps, 5);
    assert.equal(r.start.fit, 'in_range');
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 115, expectedReps: 4 });
    assert.equal(r.start.experienceUsed, 'advanced');
    assert.equal(r.start.noteInstruction, null);
  });

  test('E3: a pounds user on 5-lb dumbbells gets 55 lb per dumbbell, stored as 55 / 2.20462 kg', () => {
    const r = only(e3Input());
    near(r.strength.e1rmKg, 36.2874, D4, 'e1rmKg');
    assert.equal(r.strength.display.unit, 'lb');
    near(r.strength.display.e1rm, 80, D4, 'display.e1rm (lb)');
    assert.equal(r.strength.basisSet.workoutId, 'b-1', 'the tie goes to the newer 11-17');
    assert.deepEqual(pick(r.start.display, ['value', 'unit', 'field', 'routineValue']), { value: 55, unit: 'lb', field: 'per_dumbbell', routineValue: 55 });
    near(r.start.rawDisplay, 60, D4, 'rawDisplay (lb)');
    near(r.start.targetDisplay, 57, D4, 'targetDisplay (lb)');
    assert.equal(r.start.weightKg, 55 / LB_PER_KG);
    assert.equal(r.start.weightKg, 24.947610018960187);
    assert.equal(Math.round(r.start.weightKg * LB_PER_KG * 100) / 100, 55, 'Hevy shows 55.00 (R-07-106, R-07-107)');
    assert.equal(r.start.expectedReps, 11);
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 60, expectedReps: 8 });
    assert.equal(r.start.confidence, 'high');
    assert.ok(!flagsOf(r).has('unit_differs_from_account'));
  });

  test('E3 read without order: 78 lb, 58.5 x 0.95 = 55.575 lb rounds to 55 lb; medium, so calibrate in lb with a 5-lb step', () => {
    const r = only(e3Input({ orderKnown: false }));
    near(r.strength.display.e1rm, 78, D4, 'display.e1rm (lb)');
    near(r.start.rawDisplay, 58.5, D4, 'rawDisplay (lb)');
    near(r.start.targetDisplay, 55.575, D4, 'targetDisplay (lb)');
    assert.equal(r.start.weightKg, 55 / LB_PER_KG);
    assert.equal(r.start.expectedReps, 10);
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 60, expectedReps: 7 });
    assert.equal(r.start.confidence, 'medium');
    assertCalibrate(r, 12, 8, 2, 5, 'lb');
  });

  test('E4: a 100-day layoff, stated beginner: 79.9060 x 0.90 = 71.9154 rounds to 70 kg; expected 10; calibrate', () => {
    const workouts = [
      workout('k-1', '2026-08-13', [['squat', sets('100x5', '100x5', '100x4')]]),
      workout('k-2', '2026-08-10', [['squat', sets('97.5x5', '97.5x5', '97.5x5')]]),
      workout('k-3', '2026-08-06', [['squat', sets('95x5', '95x5', '95x5')]]),
    ];
    const r = only(input({ workouts, rows: ['squat'], profile: { experienceStated: 'beginner', experienceApparent: 'intermediate' }, prescriptions: [rx('A0', 'squat', 5, 8, [2, 3])] }));
    near(r.start.rawDisplay, 79.906, D4, 'rawDisplay');
    near(r.start.targetDisplay, 71.9154, D4, 'targetDisplay');
    assert.equal(marginPct(r, 'calibration'), 10);
    assert.equal(r.start.weightKg, 70);
    assert.equal(r.start.expectedReps, 10);
    assert.equal(r.start.fit, 'in_range', '10 is the end of the range plus two');
    assert.equal(r.start.confidence, 'medium');
    assertCalibrate(r, 8, 5, 3, 2.5, 'kg');
  });

  test('E7: a related lift: 80.6 x 30 / 40 x 0.95 x 0.85 = 48.8134 rounds to 47.5 kg; low; expected 18 (R-07-110 to R-07-112)', () => {
    const r = only(input({ workouts: E1(), rows: ['inclineBarbell', 'bench'], prescriptions: [rx('A2', 'inclineBarbell', 8, 10)] }));
    assert.equal(r.status, 'ok');
    assert.equal(r.strength.source, 'related');
    assert.equal(r.strength.from, '79D0BB3A');
    near(r.strength.ratio, 0.8, 1e-12, 'ratio');
    near(r.strength.e1rmKg, 80.6, D4, 'e1rmKg');
    near(r.start.rawDisplay, 60.45, D4, 'rawDisplay');
    near(r.start.targetDisplay, 48.8134, D4, 'targetDisplay');
    assert.equal(marginPct(r, 'calibration'), 5);
    assert.equal(marginPct(r, 'related'), 15);
    assert.ok(!flagsOf(r).has('jump_cap'), 'the cap 1.10 x 80 x 0.80 = 70.4 does not bind');
    assert.equal(r.start.weightKg, 47.5);
    assert.equal(r.start.confidence, 'low');
    assert.equal(r.start.expectedReps, 18);
    assert.equal(r.start.fit, 'above_range');
    assertCalibrate(r, 10, 8, 2, 2.5, 'kg');
  });

  test('E8: no history at all leaves the weight empty with a find-your-working-weight instruction (R-07-113, R-07-114)', () => {
    const r = only(input({ workouts: [], rows: ['hipThrust'], prescriptions: [rx('H1', 'hipThrust', 8, 12)] }));
    assert.equal(r.status, 'no_history');
    assertEmptyResult(r, { kind: 'load', lastTrained: null, gapDays: null, reps: 10, rir: 2 });
    assert.deepEqual(r.strength.setAside, []);
    assert.deepEqual(r.strength.possibleTypos, []);
  });

  test('E9: deadlift 3 x 3-5 at RIR 2-3: 140.9722 x 0.95 = 133.9236 rounds to 132.5 kg; expected 5; calibrate', () => {
    const r = only(input({ workouts: E9(), rows: ['deadlift'], prescriptions: [rx('C1', 'deadlift', 3, 5, [2, 3])] }));
    near(r.start.rawDisplay, 140.9722, D4, 'rawDisplay');
    near(r.start.targetDisplay, 133.9236, D4, 'targetDisplay');
    assert.ok(!flagsOf(r).has('jump_cap'), 'the cap 1.10 x 145 = 159.5 does not bind');
    assert.equal(r.start.weightKg, 132.5);
    assert.equal(r.start.expectedReps, 5);
    assertCalibrate(r, 5, 3, 3, 2.5, 'kg');
  });

  test('E9c: 48.6842 x 0.95 = 46.25 rounds to 45 kg; expected 9; calibrate', () => {
    const r = only(input({ workouts: [workout('o-1', '2026-11-16', [['ohp', sets('50x6', '50x6', '500x6')]])], rows: ['ohp'], prescriptions: [rx('D1', 'ohp', 6, 10)] }));
    near(r.start.rawDisplay, 48.6842, D4, 'rawDisplay');
    near(r.start.targetDisplay, 46.25, D4, 'targetDisplay');
    assert.equal(r.start.weightKg, 45);
    assert.equal(r.start.expectedReps, 9);
    assertCalibrate(r, 10, 6, 2, 2.5, 'kg');
  });

  test('E10: the jump cap 1.10 x 60 = 66.0 binds; 65 kg; expected 13 is above the range; calibrate', () => {
    const workouts = [
      workout('t-1', '2026-11-18', [['squat', sets('60x20', '60x20')]]),
      workout('t-2', '2026-11-14', [['squat', sets('60x20', '60x18')]]),
      workout('t-3', '2026-11-11', [['squat', sets('57.5x20', '57.5x20')]]),
    ];
    const r = only(input({ workouts, rows: ['squat'], prescriptions: [rx('A0', 'squat', 3, 5, [2, 3])] }));
    near(r.start.rawDisplay, 83.3333, D4, 'rawDisplay');
    near(r.start.targetDisplay, 66, D4, 'targetDisplay');
    assert.ok(flagsOf(r).has('jump_cap'));
    near(r.strength.heaviestRecentKg, 60, 1e-9, 'heaviestRecentKg');
    assert.equal(r.start.weightKg, 65);
    near(r.start.lossPct, 1.52, D2, 'lossPct');
    assert.equal(r.start.expectedReps, 13);
    assert.equal(r.start.fit, 'above_range');
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 67.5, expectedReps: 11 });
    assertCalibrate(r, 5, 3, 3, 2.5, 'kg');
  });

  test('E11a: below the empty bar, the bar is used because 20 <= raw 21.0: rounded_up_to_minimum; expected 10', () => {
    const r = only(input({ workouts: OHP_E11(), rows: ['ohp'], profile: BEGINNER, prescriptions: [rx('D2', 'ohp', 8, 12)] }));
    near(r.strength.e1rmKg, 28, D4, 'e1rmKg');
    near(r.start.rawDisplay, 21, D4, 'rawDisplay');
    near(r.start.targetDisplay, 18.9, D4, 'targetDisplay');
    assert.equal(r.start.weightKg, 20);
    assert.ok(flagsOf(r).has('rounded_up_to_minimum'));
    assert.equal(r.start.expectedReps, 10);
    assert.equal(r.start.fit, 'in_range');
    assert.equal(r.start.confidence, 'high');
    assertCalibrate(r, 12, 8, 2, 2.5, 'kg');
  });

  test('E11b: 12-15 gives raw 19.0909 < 20: the weight stays empty, below_equipment_minimum; status stays ok', () => {
    const r = only(input({ workouts: OHP_E11(), rows: ['ohp'], profile: BEGINNER, prescriptions: [rx('D3', 'ohp', 12, 15)] }));
    assert.equal(r.status, 'ok');
    near(r.start.rawDisplay, 19.0909, D4, 'rawDisplay');
    assert.equal(r.start.weightKg, null);
    assert.ok(flagsOf(r).has('below_equipment_minimum'));
    assert.ok(!flagsOf(r).has('rounded_up_to_minimum'));
    assertFind(r.start.noteInstruction, 13, 2);
  });

  test('E15: pair-total logging: 22.5 kg per dumbbell, routine value 45; expected 12 (R-07-120)', () => {
    const r = only(input({ workouts: E15(), rows: ['inclineDb'], profile: { dumbbellConvention: 'pair_total' }, prescriptions: [rx('I1', 'inclineDb', 8, 12)] }));
    near(r.strength.e1rmKg, 33.3333, D4, 'e1rmKg (per dumbbell)');
    near(r.start.rawDisplay, 25, D4, 'rawDisplay');
    near(r.start.targetDisplay, 23.75, D4, 'targetDisplay');
    assert.deepEqual(pick(r.start.display, ['value', 'unit', 'field', 'routineValue']), { value: 22.5, unit: 'kg', field: 'per_dumbbell', routineValue: 45 });
    assert.equal(r.start.weightKg, 45);
    assert.equal(r.start.expectedReps, 12);
    assert.equal(r.start.confidence, 'high');
  });

  test('E15 with an unknown convention: every value abstains, so needs_input with dumbbell_convention (R-07-121)', () => {
    const r = only(input({ workouts: E15(), rows: ['inclineDb'], profile: { dumbbellConvention: 'unknown' }, prescriptions: [rx('I1', 'inclineDb', 8, 12)] }));
    assert.equal(r.status, 'needs_input');
    assert.equal(r.needs, 'dumbbell_convention', 'needs is one string (DESIGN 4.6)');
    assertFind(r.fallback, 10, 2);
    assertEmptyResult(r, { kind: 'load', lastTrained: '2026-11-18', gapDays: 3, reps: 10, rir: 2 });
  });

  test('E16: warm-up and drop set out, before_dropset and failure read as 0: 50 kg, expected 14, next 55 with 10', () => {
    const r = only(e16Input());
    near(r.strength.e1rmKg, 77, D4, 'e1rmKg');
    assert.equal(r.strength.basisSet.workoutId, 'l-1');
    near(r.start.rawDisplay, 55, D4, 'rawDisplay');
    near(r.start.targetDisplay, 52.25, D4, 'targetDisplay');
    near(r.start.lossPct, 4.31, D2, 'lossPct');
    assert.equal(r.start.weightKg, 50);
    assert.equal(r.start.expectedReps, 14);
    assert.equal(r.start.fit, 'in_range');
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 55, expectedReps: 10 });
    assert.equal(r.start.confidence, 'high');
    assert.equal(r.start.noteInstruction, null);
  });

  test('E17: stated advanced, history beginner: 49.5 rounds to 45 kg, expected 19 above the range (R-07-016)', () => {
    const r = only(e16Input({ profile: { experienceStated: 'advanced', experienceApparent: 'beginner' } }));
    assert.equal(r.start.experienceUsed, 'beginner');
    assert.equal(typeof r.start.experienceNote, 'string');
    assert.ok(r.start.experienceNote.includes('advanced') && r.start.experienceNote.includes('beginner'));
    assert.equal(marginPct(r, 'calibration'), 10);
    near(r.start.targetDisplay, 49.5, D4, 'targetDisplay');
    assert.equal(r.start.weightKg, 45);
    near(r.start.lossPct, 9.09, D2, 'lossPct');
    assert.ok(!flagsOf(r).has('large_rounding_loss'), '9.09 % is not above 10 %');
    assert.equal(r.start.expectedReps, 19);
    assert.equal(r.start.fit, 'above_range');
    assertCalibrate(r, 15, 10, 2, 5, 'kg');
  });

  test('E18: a self-reported lift: 100 x 10 thirty days ago gives 82.5 kg, low, expected 15 (R-07-115)', () => {
    const r = only(input({
      workouts: [], rows: ['hipThrust'], prescriptions: [rx('H1', 'hipThrust', 8, 12)],
      knownLifts: [{ templateId: 'D57C2EC7', weightKg: 100, reps: 10, rpe: null, date: '2026-10-22' }],
    }));
    assert.equal(r.status, 'ok');
    assert.equal(r.strength.source, 'reported');
    near(r.strength.e1rmAtLastSessionKg, 133.3333, D4, 'e1rmAtLastSessionKg');
    near(r.strength.e1rmKg, 129.9048, D4, 'e1rmKg');
    assert.equal(r.strength.gapDays, 30);
    near(r.strength.gapDiscount, 0.025714, D4, 'gapDiscount');
    near(r.start.rawDisplay, 97.4286, D4, 'rawDisplay');
    near(r.start.targetDisplay, 83.3014, D4, 'targetDisplay');
    assert.equal(marginPct(r, 'calibration'), 5);
    assert.equal(marginPct(r, 'reported'), 10);
    assert.equal(r.start.weightKg, 82.5);
    assert.equal(r.start.confidence, 'low');
    assert.equal(r.start.expectedReps, 15);
    assert.equal(r.start.fit, 'above_range');
    assertCalibrate(r, 12, 8, 2, 2.5, 'kg');
  });

  test('E19: a one-implement unilateral row uses the per-implement grid: 30 kg, expected 11 per side (R-07-122)', () => {
    const workouts = [
      workout('u-1', '2026-11-18', [['dbRow', sets('32.5x10', '32.5x10', '32.5x9')]]),
      workout('u-2', '2026-11-14', [['dbRow', sets('32.5x10', '32.5x9', '32.5x8')]]),
      workout('u-3', '2026-11-11', [['dbRow', sets('30x10', '30x10', '30x10')]]),
    ];
    const r = only(input({ workouts, rows: ['dbRow'], prescriptions: [rx('R1', 'dbRow', 8, 12)] }));
    near(r.strength.e1rmKg, 43.3333, D4, 'e1rmKg');
    near(r.start.rawDisplay, 32.5, D4, 'rawDisplay');
    near(r.start.targetDisplay, 30.875, D4, 'targetDisplay');
    assert.equal(r.start.weightKg, 30);
    assert.equal(r.start.display.routineValue, 30);
    assert.equal(r.start.expectedReps, 11);
  });

  test('E21: the return session alone: 108 x 30 / 38 = 85.2632, x 0.95 = 81.0 rounds to 80 kg; expected 8; calibrate (persona 5)', () => {
    const workouts = [
      workout('r-1', '2026-10-01', [['squat', sets('100x5', '100x5', '100x5')]]),
      workout('r-2', '2026-10-04', [['squat', sets('100x5', '100x5', '100x5')]]),
      workout('r-3', '2026-11-19', [['squat', sets('90x5', '90x5', '90x4')]]),
    ];
    const r = only(input({ workouts, rows: ['squat'], prescriptions: [rx('A0', 'squat', 6, 10)] }));
    assert.deepEqual(pick(r.start.target, ['anchorReps', 'rir']), { anchorReps: 6, rir: 2 });
    near(r.start.rawDisplay, 85.2632, D4, 'rawDisplay');
    near(r.start.targetDisplay, 81, D4, 'targetDisplay');
    assert.ok(!flagsOf(r).has('jump_cap'), 'the cap 1.10 x 90 = 99 does not bind');
    assert.equal(r.start.weightKg, 80);
    near(r.start.lossPct, 1.23, D2, 'lossPct');
    assert.equal(r.start.expectedReps, 8);
    assert.equal(r.start.fit, 'in_range');
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 82.5, expectedReps: 7 });
    assert.equal(r.start.confidence, 'medium');
    assertCalibrate(r, 10, 6, 2, 2.5, 'kg');
  });

  test('E22: all three sets set aside: weight empty, find_working_weight {reps 10, RIR 2}, the preview asks', () => {
    const r = only(input({ workouts: E22('121'), rows: ['bench'], prescriptions: [rx('A1', 'bench', 8, 12)] }));
    assert.equal(r.status, 'no_history');
    assert.ok(flagsOf(r).has('all_sets_set_aside'));
    assertEmptyResult(r, { kind: 'load', lastTrained: '2026-11-18', gapDays: 3, reps: 10, rir: 2 });
    assert.equal(r.strength.setAside.length, 3);
  });

  test('E22 logged correctly: 71.5 x 0.75 = 53.625, x 0.95 = 50.94375 rounds to 50 kg; expected 10; calibrate', () => {
    const r = only(input({ workouts: E22('55'), rows: ['bench'], prescriptions: [rx('A1', 'bench', 8, 12)] }));
    near(r.start.rawDisplay, 53.625, D4, 'rawDisplay');
    near(r.start.targetDisplay, 50.94375, D4, 'targetDisplay (E22 prints 50.9375; 53.625 x 0.95 is 50.94375)');
    assert.equal(r.start.weightKg, 50);
    assert.equal(r.start.expectedReps, 10);
    assert.equal(r.start.fit, 'in_range');
    assert.equal(r.start.confidence, 'medium');
    assertCalibrate(r, 12, 8, 2, 2.5, 'kg');
  });
});

describe('step I: the target [STR 2.10; test list item 10]', () => {
  test('the same estimate gives a lower load for 10-12 at 1 RIR than for 6-8 at 2 RIR (R-07-101)', () => {
    const light = only(e1Input({ prescriptions: [rx('A1', 'bench', 10, 12, [1, 1])] }));
    const heavy = only(e1Input({ prescriptions: [rx('A1', 'bench', 6, 8, [2, 2])] }));
    near(light.start.rawDisplay, 73.7195, D4, '10-12 at 1 RIR');
    near(heavy.start.rawDisplay, 79.5395, D4, '6-8 at 2 RIR');
    assert.equal(light.start.weightKg, 70);
    assert.equal(heavy.start.weightKg, 75);
    assert.equal(light.start.expectedReps, 12);
    assert.equal(heavy.start.expectedReps, 8);
  });

  test('the starting load is below the unadjusted conversion by the rules margin (R-07-102)', () => {
    const r = only(e1Input());
    near(r.start.targetDisplay, r.start.rawDisplay * 0.95, 1e-4, 'T = raw x 0.95');
    const wider = only(e1Input(), makeRules({ 'startingLoad.margins': { ...R.get('startingLoad.margins'), calibration: 0.2 } }));
    near(wider.start.targetDisplay, 60.45, D4, 'a 20 % calibration margin from the rules file');
    assert.equal(wider.start.weightKg, 60);
    assert.equal(marginPct(wider, 'calibration'), 20);
  });

  test('a failure target (RIR 0) uses RIR 1 in week one', () => {
    const r = only(e1Input({ prescriptions: [rx('A1', 'bench', 8, 12, [0, 0])] }));
    assert.deepEqual(pick(r.start.target, ['anchorReps', 'rir']), { anchorReps: 8, rir: 1 });
    near(r.start.rawDisplay, 77.5, D4, 'rawDisplay');
    assert.equal(r.start.weightKg, 72.5);
    assert.equal(r.start.expectedReps, 10);
  });

  test('a prescription without an effort target uses the rules default of 2 RIR', () => {
    const r = only(e1Input({ prescriptions: [rx('A1', 'bench', 8, 12, null)] }));
    assert.deepEqual(pick(r.start.target, ['anchorReps', 'rir']), { anchorReps: 8, rir: 2 });
    assert.equal(r.start.weightKg, 70);
  });

  test('a related lift has a wider margin and lower confidence than the direct estimate (R-07-111, R-07-112)', () => {
    const direct = only(e1Input());
    const related = only(input({ workouts: E1(), rows: ['inclineBarbell', 'bench'], prescriptions: [rx('A2', 'inclineBarbell', 8, 12)] }));
    const total = (r) => r.start.margins.reduce((sum, m) => sum + m.pct, 0);
    assert.ok(total(related) > total(direct), `related ${total(related)} % against direct ${total(direct)} %`);
    assert.equal(related.start.confidence, 'low');
    assert.equal(direct.start.confidence, 'high');
  });

  test('a reported lift is used for an exercise with history only when it gives a lower target', () => {
    const higher = only(e1Input({ knownLifts: [{ templateId: '79D0BB3A', weightKg: 100, reps: 10, rpe: null, date: null }] }));
    assert.equal(higher.strength.source, 'own_history');
    assert.equal(higher.start.weightKg, 70);
    const lower = only(e1Input({ knownLifts: [{ templateId: '79D0BB3A', weightKg: 60, reps: 8, rpe: null, date: null }] }));
    assert.equal(lower.strength.source, 'reported');
    near(lower.start.targetDisplay, 48.735, D4, 'targetDisplay');
    assert.equal(lower.start.weightKg, 47.5);
    assert.equal(lower.start.expectedReps, 16);
    assert.equal(lower.start.confidence, 'low');
  });

  test('history from another gym on a machine class: no weight, a hint with the old value; status stays ok', () => {
    const r = only(e16Input({ profile: { gymChanged: true } }));
    assert.equal(r.status, 'ok');
    assert.equal(r.start.weightKg, null);
    assertFind(r.start.noteInstruction, 12, 2);
    assert.notEqual(r.start.hint ?? null, null);
    assert.ok(JSON.stringify(r.start.hint).includes('50'), `hint ${JSON.stringify(r.start.hint)}`);
  });

  test('history from another gym does not matter for a barbell', () => {
    assert.equal(only(e1Input({ profile: { gymChanged: true } })).start.weightKg, 70);
  });
});

describe('a known lift on a two-implement entry follows the dumbbell convention [DESIGN 5.4; STR 2.3, 2.9 item 3, J5]', () => {
  const lift = (weightKg) => [{ templateId: '07B38369', weightKg, reps: 10, rpe: null, date: null }];
  const run = (convention, weightKg) => only(input({
    workouts: [], rows: ['inclineDb'], profile: { dumbbellConvention: convention }, knownLifts: lift(weightKg), prescriptions: [rx('I1', 'inclineDb', 8, 12)],
  }));

  test('per dumbbell: 25 kg x 10 is 33.3333 per dumbbell; 25 x 0.95 x 0.90 = 21.375 rounds to 20 kg each; low', () => {
    const r = run('per_dumbbell', 25);
    assert.equal(r.status, 'ok');
    assert.equal(r.strength.source, 'reported');
    near(r.strength.e1rmKg, 33.3333, D4, 'e1rmKg');
    near(r.start.targetDisplay, 21.375, D4, 'targetDisplay');
    assert.deepEqual(pick(r.start.display, ['value', 'field', 'routineValue']), { value: 20, field: 'per_dumbbell', routineValue: 20 });
    assert.equal(r.start.weightKg, 20);
    assert.equal(r.start.expectedReps, 18);
    assert.equal(r.start.confidence, 'low');
  });

  test('pair total: a reported 50 kg is 25 per dumbbell, so the routine value is the pair, 40 kg', () => {
    const r = run('pair_total', 50);
    near(r.strength.e1rmKg, 33.3333, D4, 'e1rmKg per dumbbell');
    assert.deepEqual(pick(r.start.display, ['value', 'field', 'routineValue']), { value: 20, field: 'per_dumbbell', routineValue: 40 });
    assert.equal(r.start.weightKg, 40);
  });

  test('an unknown convention leaves the lift unused: needs_input with dumbbell_convention', () => {
    const r = run('unknown', 25);
    assert.equal(r.status, 'needs_input');
    assert.equal(r.needs, 'dumbbell_convention');
    assertFind(r.fallback, 10, 2);
    assert.equal(r.start?.weightKg ?? null, null);
  });
});

describe('step J: units, grids, rounding and storage [STR 2.11, 2.15, 3.1; test list items 12 to 14]', () => {
  test('a barbell answer with 0.5 kg plates rounds 71.7844 down to 71 kg (R-07-103, R-07-105)', () => {
    const r = only(e1Input({ profile: { equipment: { barbell: { unit: 'kg', bar: 20, smallestPlate: 0.5 } } } }));
    assert.equal(r.start.weightKg, 71);
    assert.equal(r.start.expectedReps, 10);
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 72, expectedReps: 9 });
  });

  test("a dumbbell answer: rounding goes down to the user's own dumbbells (R-07-105)", () => {
    const workouts = [
      workout('u-1', '2026-11-18', [['dbRow', sets('32.5x10', '32.5x10', '32.5x9')]]),
      workout('u-2', '2026-11-14', [['dbRow', sets('32.5x10', '32.5x9', '32.5x8')]]),
      workout('u-3', '2026-11-11', [['dbRow', sets('30x10', '30x10', '30x10')]]),
    ];
    const r = only(input({ workouts, rows: ['dbRow'], profile: { equipment: { dumbbell: { unit: 'kg', values: [10, 20, 24, 28, 32] } } }, prescriptions: [rx('R1', 'dbRow', 8, 12)] }));
    assert.equal(r.start.weightKg, 28);
    assert.equal(r.start.expectedReps, 14);
    assert.equal(r.start.fit, 'in_range', '14 is the end of the range plus two');
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 32, expectedReps: 8 });
  });

  test("a stack's maximum clamps the load", () => {
    const r = only(e16Input({ profile: { equipment: { machine: { unit: 'kg', min: 5, step: 5, max: 45 } } } }));
    assert.equal(r.start.weightKg, 45);
    assert.equal(r.start.expectedReps, 19);
  });

  test('a kilogram account with an exercise logged in pounds: the history votes lb (R-07-104, R-07-109)', () => {
    const r = only(e3Input({ weightUnit: 'kg' }));
    assert.equal(r.start.display.unit, 'lb');
    assert.equal(r.start.display.value, 55);
    assert.equal(r.start.weightKg, 55 / LB_PER_KG);
    assert.ok(flagsOf(r).has('unit_differs_from_account'));
  });

  test("the equipment answer's unit wins over the history's unit", () => {
    const kgDumbbells = Array.from({ length: 20 }, (_, i) => 2.5 * (i + 1));
    const r = only(e3Input({ profile: { equipment: { dumbbell: { unit: 'kg', values: kgDumbbells } } } }));
    assert.equal(r.start.display.unit, 'kg');
    assert.equal(r.start.weightKg, 25);
    assert.equal(r.start.expectedReps, 11);
    assert.ok(flagsOf(r).has('unit_differs_from_history'));
  });

  test('a rounding loss above 10 % is flagged, and the load still rounds down', () => {
    const workouts = [
      workout('p-1', '2026-11-19', [['pushdown', sets('12x12', '12x11', '12x10')]]),
      workout('p-2', '2026-11-15', [['pushdown', sets('12x12', '12x11', '12x10')]]),
      workout('p-3', '2026-11-12', [['pushdown', sets('12x12', '12x12', '12x10')]]),
    ];
    const r = only(input({ workouts, rows: ['pushdown'], prescriptions: [rx('T1', 'pushdown', 10, 15)] }));
    near(r.start.targetDisplay, 11.4, D4, 'targetDisplay');
    assert.equal(r.start.weightKg, 10);
    near(r.start.lossPct, 12.28, D2, 'lossPct');
    assert.ok(flagsOf(r).has('large_rounding_loss'));
    assert.equal(r.start.expectedReps, 18);
    assert.equal(r.start.fit, 'above_range');
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 15, expectedReps: 1 });
    assertCalibrate(r, 15, 10, 2, 5, 'kg');
  });

  // Review finding P4-01: a target past the heaviest load the equipment holds by at least its last step starts at that
  // heaviest load, flagged above_equipment_maximum, at low confidence; the loss is the limit's, not rounding's.
  const LB_DUMBBELLS = (top) => ({ dumbbell: { unit: 'lb', values: Array.from({ length: top / 5 }, (_, i) => 5 * (i + 1)) } });

  test('above the heaviest dumbbell: E3 on 5-50 lb dumbbells starts at 50 lb, flagged, low, expected 16 above the range', () => {
    // E3: e1RM 80 lb, raw 60 lb, T 57 lb. 57 >= 50 + 5, so the dumbbells stop the start, not the rounding.
    const r = only(e3Input({ profile: { equipment: LB_DUMBBELLS(50) } }));
    assert.deepEqual(pick(r.start.display, ['value', 'unit', 'field', 'routineValue']), { value: 50, unit: 'lb', field: 'per_dumbbell', routineValue: 50 });
    assert.equal(r.start.weightKg, 50 / LB_PER_KG);
    near(r.start.targetDisplay, 57, D4, 'targetDisplay (lb)');
    near(r.start.lossPct, 12.28, D2, 'lossPct: (57 - 50) / 57');
    assert.ok(flagsOf(r).has('above_equipment_maximum'));
    assert.ok(!flagsOf(r).has('large_rounding_loss'), 'the loss is the equipment limit, which the other flag names');
    assert.equal(r.start.expectedReps, 16, '30 x (80 / 50 - 1) - 2 = 16');
    assert.equal(r.start.fit, 'above_range');
    assert.equal(r.start.nextUp, null, 'no heavier dumbbell');
    assert.equal(r.start.confidence, 'low', 'E3 alone is high');
    assert.ok(r.start.confidenceReasons.includes('above_equipment_maximum'));
    assertCalibrate(r, 12, 8, 2, 5, 'lb');
  });

  test('a target past the heaviest dumbbell by less than a step rounds down as on any grid: E3 on 5-55 lb is E3 (55 lb, high)', () => {
    // 57 < 55 + 5: 55 lb is also what the default grid gives.
    const r = only(e3Input({ profile: { equipment: LB_DUMBBELLS(55) } }));
    assert.equal(r.start.display.value, 55);
    assert.ok(!flagsOf(r).has('above_equipment_maximum'));
    assert.equal(r.start.expectedReps, 11);
    assert.equal(r.start.confidence, 'high');
    assert.equal(r.start.noteInstruction, null);
  });

  test("above a stack's maximum: E16 at a 45 kg top (T 52.25 >= 50) is flagged and low; at a 50 kg top it is E16", () => {
    const capped = only(e16Input({ profile: { equipment: { machine: { unit: 'kg', min: 5, step: 5, max: 45 } } } }));
    assert.equal(capped.start.weightKg, 45);
    assert.ok(flagsOf(capped).has('above_equipment_maximum'));
    assert.ok(!flagsOf(capped).has('large_rounding_loss'), 'a loss of 13.88 % that the limit, not rounding, made');
    assert.equal(capped.start.expectedReps, 19, '30 x (77 / 45 - 1) - 2 = 19.33');
    assert.equal(capped.start.confidence, 'low');
    assertCalibrate(capped, 15, 10, 2, 5, 'kg');
    const top = only(e16Input({ profile: { equipment: { machine: { unit: 'kg', min: 5, step: 5, max: 50 } } } }));
    assert.equal(top.start.weightKg, 50);
    assert.ok(!flagsOf(top).has('above_equipment_maximum'), '52.25 < 50 + 5');
    assert.equal(top.start.confidence, 'high');
    assert.equal(top.start.noteInstruction, null);
  });

  test('a single dumbbell: any target above it is above the maximum (no step to continue the list by)', () => {
    const r = only(e3Input({ profile: { equipment: { dumbbell: { unit: 'lb', values: [50] } } } }));
    assert.equal(r.start.display.value, 50);
    assert.ok(flagsOf(r).has('above_equipment_maximum'));
    assert.equal(r.start.confidence, 'low');
  });

  test('barbell loads logged below the bar weight are flagged logged_below_bar', () => {
    const workouts = ['2026-11-19', '2026-11-15', '2026-11-12'].map((d, i) => workout(`lb-${i}`, d, [['bench', sets('15x10', '15x10', '15x9')]]));
    assert.ok(flagsOf(only(input({ workouts, rows: ['bench'], prescriptions: [rx('A1', 'bench', 8, 12)] }))).has('logged_below_bar'));
  });
});

// Review finding P4-01: a start held at the heaviest load whose fit is above_range reports `reach`, the highest range of
// the prescription's width within the entry's rep cap whose own start is still that load in range, or a null range
// when none is; the module never applies it (D-061). Held means no heavier load exists, flagged above_equipment_maximum
// or not (D-075). Hand calculations: T(lo) = e1RM x 30 / (30 + lo + 2) x 0.95 (x 0.9 for a beginner).
describe('reach: the rep range a start held at the heaviest load meets its effort target in [STR K2; P4-01]', () => {
  const LB_DUMBBELLS = (top) => ({ dumbbell: { unit: 'lb', values: Array.from({ length: top / 5 }, (_, i) => 5 * (i + 1)) } });
  const STACK_45 = { machine: { unit: 'kg', min: 5, step: 5, max: 45 } };
  const withRow = (inputValue, fields) => {
    const t = inputValue.prescriptions[0].templateId;
    inputValue.database[t] = { ...inputValue.database[t], ...fields };
    return inputValue;
  };

  test('E3 on 5-50 lb with 8-12 (expected 16 at 50 lb): 11-15, the compound cap; that range starts at 50 lb in range', () => {
    // 11-15: T = 80 x 30 / 43 x 0.95 = 53.02 lb, below 50 + 5, so 50 lb, where 16 <= 15 + 2.
    const r = only(e3Input({ profile: { equipment: LB_DUMBBELLS(50) } }));
    assert.deepEqual(r.start.reach, { repsCap: 15, repRange: [11, 15] });
    const again = only(e3Input({ profile: { equipment: LB_DUMBBELLS(50) }, prescriptions: [rx('P1', 'dbBench', 11, 15)] }));
    assert.equal(again.start.weightKg, r.start.weightKg, 'the same heaviest dumbbell');
    assert.equal(again.start.display.value, 50);
    assert.equal(again.start.expectedReps, 16);
    assert.equal(again.start.fit, 'in_range');
    assert.ok(!flagsOf(again).has('above_equipment_maximum'), '53.02 < 50 + 5');
    assert.equal(again.start.reach, null, 'nothing left to reach');
  });

  test('held at the heaviest load without the flag (D-075): E3 for a beginner on 5-50 lb starts at 50 lb above 8-12 and reaches 11-15', () => {
    // A beginner's calibration margin is 10 %: T = 80 x 30 / 40 x 0.9 = 54 lb < 50 + 5, so 50 lb rounds down as on any
    // grid, without above_equipment_maximum, yet no heavier dumbbell exists and 30 x (80 / 50 - 1) - 2 = 16 > 12 + 2.
    // 11-15: T = 80 x 30 / 43 x 0.9 = 50.23 lb, so 50 lb, where 16 <= 15 + 2.
    const r = only(e3Input({ profile: { ...BEGINNER, equipment: LB_DUMBBELLS(50) } }));
    assert.equal(r.start.display.value, 50);
    near(r.start.targetDisplay, 54, D4, 'targetDisplay (lb)');
    assert.ok(!flagsOf(r).has('above_equipment_maximum'), '54 < 50 + 5');
    assert.equal(r.start.nextUp, null, 'no heavier dumbbell');
    assert.equal(r.start.expectedReps, 16);
    assert.equal(r.start.fit, 'above_range');
    assert.deepEqual(r.start.reach, { repsCap: 15, repRange: [11, 15] });
    const again = only(e3Input({ profile: { ...BEGINNER, equipment: LB_DUMBBELLS(50) }, prescriptions: [rx('P1', 'dbBench', 11, 15)] }));
    assert.equal(again.start.weightKg, r.start.weightKg, 'the same heaviest dumbbell');
    assert.equal(again.start.fit, 'in_range');
    assert.equal(again.start.reach, null);
  });

  test('below the heaviest load nothing holds the start: E3 for a beginner on 5-55 lb starts at 50 lb above its range, 55 lb next, no reach', () => {
    // T = 54 lb rounds down to 50 lb; 55 lb lies above it, where 30 x (80 / 55 - 1) - 2 = 11.64, so calibration reaches it.
    const r = only(e3Input({ profile: { ...BEGINNER, equipment: LB_DUMBBELLS(55) } }));
    assert.equal(r.start.display.value, 50);
    assert.equal(r.start.fit, 'above_range');
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 55, expectedReps: 11 });
    assert.equal(r.start.reach, null);
  });

  test('the highest range whose start stays the heaviest load: E16 at a 45 kg top as small isolation (cap 30) gives 16-21', () => {
    // e1RM 77, expected 19 at 45 kg. 17-22: T = 2310 / 49 x 0.95 = 44.79, which rounds to 40 kg; 16-21: T = 45.72, so
    // 45 kg, where 16 <= 19 <= 21 + 2.
    const r = only(withRow(e16Input({ profile: { equipment: STACK_45 } }), { repClass: 'smallIsolation' }));
    assert.equal(r.start.expectedReps, 19);
    assert.equal(r.start.fit, 'above_range');
    assert.deepEqual(r.start.reach, { repsCap: 30, repRange: [16, 21] });
    const again = only(withRow(e16Input({ profile: { equipment: STACK_45 }, prescriptions: [rx('L1', 'latPulldown', 16, 21)] }), { repClass: 'smallIsolation' }));
    assert.equal(again.start.weightKg, 45);
    assert.equal(again.start.fit, 'in_range');
  });

  test("the entry's own repsCap lowers the cap: small isolation with repsCap 20 gives 15-20 (T 46.69, so 45 kg)", () => {
    const r = only(withRow(e16Input({ profile: { equipment: STACK_45 } }), { repClass: 'smallIsolation', repsCap: 20 }));
    assert.deepEqual(r.start.reach, { repsCap: 20, repRange: [15, 20] });
  });

  test('no range within the cap: a range already at the cap (E16 10-15 as compound or isolation) or a repsCap at its end', () => {
    const compound = only(e16Input({ profile: { equipment: STACK_45 } }));
    assert.deepEqual(compound.start.reach, { repsCap: 15, repRange: null }, 'a row without a rep class takes loadReps.maxReps');
    assert.deepEqual(only(withRow(e16Input({ profile: { equipment: STACK_45 } }), { repClass: 'isolation' })).start.reach, { repsCap: 15, repRange: null });
    const ownCap = only(withRow(e3Input({ profile: { equipment: LB_DUMBBELLS(50) } }), { repsCap: 12 }));
    assert.equal(ownCap.start.fit, 'above_range');
    assert.deepEqual(ownCap.start.reach, { repsCap: 12, repRange: null });
  });

  test('no range at the heaviest load: E3 at a fixed 5 reps (expected 16 at 50 lb) gives none', () => {
    // 13: T = 50.67 lb, so 50 lb, but 16 > 13 + 2; 14 and 15: T = 49.57 and 48.51 lb, so 45 lb.
    const r = only(e3Input({ profile: { equipment: LB_DUMBBELLS(50) }, prescriptions: [rx('P1', 'dbBench', 5, 5)] }));
    assert.ok(flagsOf(r).has('above_equipment_maximum'));
    assert.equal(r.start.fit, 'above_range');
    assert.deepEqual(r.start.reach, { repsCap: 15, repRange: null });
  });

  test('property: over dumbbell tops, ranges, efforts and experience, reach is exactly the highest range the definition admits', () => {
    // Brute force through the public function: every range of the prescription's width whose top lies past its end
    // and within the cap, highest first; the first whose own start is the held start's load, in range, is reach. A
    // start is held when no heavier dumbbell exists (nextUp null), with or without above_equipment_maximum (D-075).
    let reached = 0;
    let none = 0;
    let unflagged = 0;
    for (const top of [20, 25, 30, 35, 40, 45, 50]) {
      for (const [start, end] of [[5, 5], [6, 10], [8, 12], [10, 15], [12, 20]]) {
        for (const rir of [[0, 1], [1, 2], [2, 3]]) {
          for (const profile of [{}, BEGINNER]) {
            const base = { profile: { ...profile, equipment: LB_DUMBBELLS(top) }, prescriptions: [rx('P1', 'dbBench', start, end, rir)] };
            for (const repClass of [undefined, 'smallIsolation']) {
              const fields = repClass === undefined ? {} : { repClass };
              const r = only(withRow(e3Input(base), fields));
              const held = r.start.weightKg !== null && r.start.nextUp === null && r.start.fit === 'above_range';
              if (!held) {
                assert.equal(r.start.reach, null);
                continue;
              }
              if (!flagsOf(r).has('above_equipment_maximum')) unflagged += 1;
              const cap = repClass === 'smallIsolation' ? 30 : 15;
              let expected = null;
              for (let hi = cap; hi > end && expected === null; hi -= 1) {
                const alt = only(withRow(e3Input({ ...base, prescriptions: [rx('P1', 'dbBench', hi - (end - start), hi, rir)] }), fields));
                if (alt.start.weightKg === r.start.weightKg && alt.start.fit === 'in_range') expected = [hi - (end - start), hi];
              }
              assert.deepEqual(r.start.reach, { repsCap: cap, repRange: expected }, JSON.stringify({ top, start, end, rir, profile, repClass }));
              if (expected === null) none += 1;
              else reached += 1;
            }
          }
        }
      }
    }
    assert.ok(reached > 0 && none > 0, `both outcomes occur (reached ${reached}, none ${none})`);
    assert.ok(unflagged > 0, `starts held without the flag occur (${unflagged})`);
  });

  test('null when nothing is to be reached: an uncapped start (E1, E3), an empty start, a start below the top (E3 on 5-55 lb)', () => {
    assert.equal(only(e1Input()).start.reach, null);
    assert.equal(only(e3Input()).start.reach, null);
    assert.equal(only(e3Input({ profile: { equipment: LB_DUMBBELLS(55) } })).start.reach, null);
    const empty = only(input({ workouts: [], rows: ['hipThrust'], prescriptions: [rx('H1', 'hipThrust', 6, 9, [2, 3])] }));
    assert.equal(empty.start.reach, null);
  });
});

describe('step K: expected reps, fit, next step and the note instruction [STR 2.12; test list item 16]', () => {
  test("K1's 1e-9 tolerance: E3's next step at 60 lb gives 8, E11a gives 10, E16's next step at 55 kg gives 10", () => {
    assert.equal(only(e3Input()).start.nextUp.expectedReps, 8);
    assert.equal(only(input({ workouts: OHP_E11(), rows: ['ohp'], profile: BEGINNER, prescriptions: [rx('D2', 'ohp', 8, 12)] })).start.expectedReps, 10);
    assert.equal(only(e16Input()).start.nextUp.expectedReps, 10);
  });

  test('no instruction at high confidence, in range, without a minimum or cap flag (E1, E2, E16)', () => {
    assert.equal(only(e1Input()).start.noteInstruction, null);
    assert.equal(only(e16Input()).start.noteInstruction, null);
  });

  test('calibrate when confidence is below high, the fit is off, or the minimum or the cap was used', () => {
    assert.equal(only(e1Input({ orderKnown: false })).start.noteInstruction.kind, 'calibrate');
    assert.equal(only(e16Input({ profile: { experienceStated: 'advanced', experienceApparent: 'beginner' } })).start.noteInstruction.kind, 'calibrate');
    assert.equal(only(input({ workouts: OHP_E11(), rows: ['ohp'], profile: BEGINNER, prescriptions: [rx('D2', 'ohp', 8, 12)] })).start.noteInstruction.kind, 'calibrate');
  });

  test('find_working_weight whenever the weight is empty, with reps at the middle of the range', () => {
    const r = only(input({ workouts: [], rows: ['hipThrust'], prescriptions: [rx('H1', 'hipThrust', 6, 9, [2, 3])] }));
    assertFind(r.start?.noteInstruction ?? r.noteInstruction, 7, 3);
  });
});

describe('the dumbbell convention [STR 2.15, J5; R-07-120, R-07-121]', () => {
  test('per-dumbbell logging: the routine value is the per-dumbbell value', () => {
    const r = only(input({ workouts: E15(), rows: ['inclineDb'], prescriptions: [rx('I1', 'inclineDb', 8, 12)] }));
    // Per dumbbell 50, 50 and 45 kg: 50 x 10 with falling reps scores 66.6667 and is the lower median.
    near(r.strength.e1rmKg, 66.6667, D4, 'e1rmKg');
    assert.equal(r.start.display.field, 'per_dumbbell');
    assert.equal(r.start.display.value, r.start.display.routineValue);
    assert.equal(r.start.weightKg, r.start.display.routineValue);
  });

  test('an unknown convention with pair-total votes (55 kg is off the 2.5-to-50 list, 27.5 on it) reads as pair total', () => {
    const workouts = [
      workout('v-1', '2026-11-18', [['inclineDb', sets('55x10', '55x9', '55x8')]]),
      workout('v-2', '2026-11-14', [['inclineDb', sets('55x10', '55x10', '55x9')]]),
      workout('v-3', '2026-11-11', [['inclineDb', sets('55x10', '55x10', '55x10')]]),
    ];
    const r = only(input({ workouts, rows: ['inclineDb'], profile: { dumbbellConvention: 'unknown' }, prescriptions: [rx('I1', 'inclineDb', 8, 12)] }));
    assert.equal(r.status, 'ok');
    near(r.strength.e1rmKg, 37.5833, D4, 'e1rmKg per dumbbell');
    assert.deepEqual(pick(r.start.display, ['value', 'field', 'routineValue']), { value: 25, field: 'per_dumbbell', routineValue: 50 });
    assert.equal(r.start.weightKg, 50);
    assert.equal(r.start.expectedReps, 13);
  });

  test('an unknown convention without history is simply no history', () => {
    const r = only(input({ workouts: [], rows: ['inclineDb'], profile: { dumbbellConvention: 'unknown' }, prescriptions: [rx('I1', 'inclineDb', 8, 12)] }));
    assert.equal(r.status, 'no_history');
  });
});

// D-087 (amends D-028): a related lift may seed a start with a ratio no verified claim backs. buildStrengthInput marks
// such a proxy `estimate: true`; the start takes the related margin on top of the calibration margin, is low
// confidence, always calibrates and says so (flag and reason `estimated_ratio`, `strength.estimatedRatio`).
const DB_BENCH = () => [
  workout('db-1', '2026-11-19', [['dbBench', sets('30x10', '30x9', '30x8')]]),
  workout('db-2', '2026-11-16', [['dbBench', sets('30x10', '30x9', '30x8')]]),
  workout('db-3', '2026-11-13', [['dbBench', sets('30x10', '30x9', '30x8')]]),
];

function inclineFromFlat(proxy, extra = {}) {
  const inp = input({ workouts: DB_BENCH(), rows: ['inclineDb', 'dbBench'], prescriptions: [rx('I1', 'inclineDb', 8, 12)], ...extra });
  inp.database[ROWS.inclineDb.templateId].proxies = [{ templateId: ROWS.dbBench.templateId, ratio: 0.8, ...proxy }];
  return inp;
}

describe('a related lift with an estimated ratio [D-087; STR 2.9; R-07-110 to R-07-112]', () => {
  test('incline dumbbell press with no history, from the flat dumbbell press: 40 x 0.8 = 32; 32 x 30 / 40 x 0.95 x 0.85 = 19.38 -> 17.5 kg; low; calibrate', () => {
    // Flat: each session's best is 30 x 10 at 0 RIR (no later set matched 10 reps; falling reps are effort evidence):
    // 30 x (1 + 10 / 30) = 40, three sessions within 21 days, so high. Ratio 0.8: 32, heaviest 24 (cap 26.4 does not bind).
    const r = only(inclineFromFlat({ kind: 'related', estimate: true }));
    assert.equal(r.status, 'ok');
    assert.equal(r.strength.source, 'related');
    assert.equal(r.strength.from, ROWS.dbBench.templateId);
    near(r.strength.ratio, 0.8, 1e-12, 'ratio');
    assert.equal(r.strength.estimatedRatio, true);
    near(r.strength.e1rmKg, 32, D4, 'e1rmKg');
    near(r.start.rawDisplay, 24, D4, 'rawDisplay');
    near(r.start.targetDisplay, 19.38, D4, 'targetDisplay');
    assert.equal(marginPct(r, 'calibration'), 5);
    assert.equal(marginPct(r, 'related'), 15, 'the wider safety margin of BRIEF §7 on top of the calibration margin');
    assert.equal(r.start.weightKg, 17.5);
    assert.deepEqual(pick(r.start.display, ['value', 'unit', 'field']), { value: 17.5, unit: 'kg', field: 'per_dumbbell' });
    assert.equal(r.start.expectedReps, 22, 'floor(30 x (32 / 17.5 - 1) - 2)');
    assert.equal(r.start.confidence, 'low');
    assert.ok(r.start.confidenceReasons.includes('related_source'));
    assert.ok(r.start.confidenceReasons.includes('estimated_ratio'));
    assert.ok(r.start.flags.includes('estimated_ratio'), 'the label reaches the plan summary through start.flags');
    assertCalibrate(r, 12, 8, 2, 2.5, 'kg');
  });

  test('the same proxy with a sourced ratio keeps D-028: the same start, low and calibrated, without the estimate label', () => {
    const r = only(inclineFromFlat({ kind: 'related', estimate: false }));
    assert.equal(r.strength.source, 'related');
    assert.equal(r.strength.estimatedRatio, false);
    assert.equal(r.start.weightKg, 17.5);
    assert.equal(r.start.confidence, 'low');
    assert.ok(!r.start.flags.includes('estimated_ratio'));
    assert.ok(!r.start.confidenceReasons.includes('estimated_ratio'));
    assertCalibrate(r, 12, 8, 2, 2.5, 'kg');
  });

  test('a variant whose ratio is labelled an estimate is handled as a related lift: 17.5 kg low, not the variant 22.8 -> 22.5 kg medium', () => {
    const plain = only(inclineFromFlat({ kind: 'variant', estimate: false }));
    near(plain.start.targetDisplay, 22.8, D4, '24 x 0.95, no source margin');
    assert.equal(plain.start.weightKg, 22.5);
    assert.equal(plain.start.confidence, 'medium');
    const estimated = only(inclineFromFlat({ kind: 'variant', estimate: true }));
    assert.equal(estimated.strength.source, 'variant');
    assert.equal(estimated.strength.estimatedRatio, true);
    near(estimated.start.targetDisplay, 19.38, D4, '24 x 0.95 x 0.85');
    assert.equal(marginPct(estimated, 'related'), 15);
    assert.equal(estimated.start.weightKg, 17.5);
    assert.equal(estimated.start.confidence, 'low');
    assert.ok(estimated.start.flags.includes('estimated_ratio'));
  });
});

// R-06-103 (BRIEF §6 "lower the loads"): an exercise that loads a reported region (`injuryStress` 1 or more, which
// buildStrengthInput derives from the profile's injuries and the entry's joints) starts one grid step below the rounded
// start, so its start always lies below the one it gets without the reported region, also where the slot's extra RIR
// alone left it unchanged (the Stage 7 audit's four cases).
function injured(inp, templateId, stress) {
  inp.database[templateId].injuryStress = stress;
  return inp;
}

describe('a reported problem area lowers the start one load step [R-06-103; BRIEF §6]', () => {
  test('E1 bench at stress 1: 70 -> 67.5 kg, lowered_for_injury, an injury margin of 2.5 / 70; expected 12, next 70 with 11', () => {
    const r = only(injured(e1Input(), ROWS.bench.templateId, 1));
    assert.equal(r.start.weightKg, 67.5);
    assert.ok(r.start.flags.includes('lowered_for_injury'));
    near(marginPct(r, 'injury'), 3.57, D2, 'injury margin');
    near(r.start.lossPct, 2.49, D2, 'the rounding loss stays the rounded 70 kg\'s: (71.7844 - 70) / 71.7844');
    assert.ok(!r.start.flags.includes('large_rounding_loss'));
    assert.equal(r.start.expectedReps, 12, 'floor(30 x (100.75 / 67.5 - 1) - 2)');
    assert.equal(r.start.fit, 'in_range');
    assert.deepEqual(pick(r.start.nextUp, ['value', 'expectedReps']), { value: 70, expectedReps: 11 });
    assert.equal(r.start.confidence, 'high', 'the estimate is unchanged');
  });

  test('stress 2 with the slot\'s extra RIR (2-3 for 1-2): the starts the extra RIR alone left unchanged now drop a step', () => {
    // Without a reported region (RIR 1-2) and with the extra RIR alone, the audit found the same start; the step now
    // lowers it. Bench: 100.75 x 30 / 41 x 0.95 = 70.03 -> 70 -> 67.5 kg. Lat pulldown: 77 x 30 / 43 x 0.95 = 51.03 -> 50
    // -> 45 kg. Dumbbell bench in pounds: 80 x 30 / 41 x 0.95 = 55.61 -> 55 -> 50 lb.
    const cases = [
      { what: 'bench 8-12', make: (rir) => e1Input({ prescriptions: [rx('A1', 'bench', 8, 12, rir)] }), t: ROWS.bench.templateId, before: 70, after: 67.5 },
      { what: 'lat pulldown 10-15', make: (rir) => e16Input({ prescriptions: [rx('L1', 'latPulldown', 10, 15, rir)] }), t: ROWS.latPulldown.templateId, before: 50, after: 45 },
      { what: 'dumbbell bench 8-12 (lb)', make: (rir) => e3Input({ prescriptions: [rx('P1', 'dbBench', 8, 12, rir)] }), t: ROWS.dbBench.templateId, before: 55, after: 50 },
    ];
    for (const c of cases) {
      const plain = only(c.make([1, 2]));
      const reserveOnly = only(c.make([2, 3]));
      const withStep = only(injured(c.make([2, 3]), c.t, 2));
      assert.equal(plain.start.display.value, c.before, `${c.what}: without a reported region`);
      assert.equal(reserveOnly.start.display.value, c.before, `${c.what}: the extra RIR alone`);
      assert.equal(withStep.start.display.value, c.after, `${c.what}: with the injury step`);
      assert.ok(withStep.start.weightKg < plain.start.weightKg, `${c.what}: lower than without the reported region`);
      assert.ok(withStep.start.flags.includes('lowered_for_injury'), c.what);
    }
  });

  test('at the lightest load there is no step left: E11a stays on the empty bar with injury_at_lightest_load', () => {
    const inp = input({ workouts: OHP_E11(), rows: ['ohp'], profile: BEGINNER, prescriptions: [rx('D2', 'ohp', 8, 12)] });
    const r = only(injured(inp, ROWS.ohp.templateId, 2));
    assert.equal(r.start.weightKg, 20);
    assert.ok(r.start.flags.includes('injury_at_lightest_load'));
    assert.ok(!r.start.flags.includes('lowered_for_injury'));
    assert.equal(marginPct(r, 'injury'), undefined, 'no step, no injury margin');
    assertCalibrate(r, 12, 8, 2, 2.5, 'kg');
  });

  test('stress 0 (the exercise loads no reported region) changes nothing', () => {
    const r = only(injured(e1Input(), ROWS.bench.templateId, 0));
    assert.equal(r.start.weightKg, 70);
    assert.ok(!r.start.flags.includes('lowered_for_injury'));
    assert.equal(marginPct(r, 'injury'), undefined);
  });

  test('a start held at the heaviest dumbbell steps below it: the equipment no longer sets it, so no above_equipment_maximum', () => {
    // E3 in pounds on dumbbells up to 40 lb: 57 lb >= 40 + 5, so 40 lb, above_equipment_maximum, low; injured: 35 lb.
    const upTo40 = { dumbbell: { unit: 'lb', values: [5, 10, 15, 20, 25, 30, 35, 40] } };
    const capped = only(e3Input({ profile: { equipment: upTo40 } }));
    assert.equal(capped.start.display.value, 40);
    assert.ok(capped.start.flags.includes('above_equipment_maximum'));
    const r = only(injured(e3Input({ profile: { equipment: upTo40 } }), ROWS.dbBench.templateId, 1));
    assert.equal(r.start.display.value, 35);
    assert.ok(r.start.flags.includes('lowered_for_injury'));
    assert.ok(!r.start.flags.includes('above_equipment_maximum'));
    assert.ok(!r.start.flags.includes('large_rounding_loss'), 'the equipment, not rounding, set the 40 lb');
    assert.deepEqual(pick(r.start.nextUp, ['value']), { value: 40 });
  });
});

describe('errors [DESIGN 4.6 "Throws"]', () => {
  test('INVALID_PRESCRIPTION for start above end and for start below 1', () => {
    for (const [start, end] of [[12, 8], [0, 5]]) {
      assert.throws(() => startingLoads(e1Input({ prescriptions: [rx('A1', 'bench', start, end)] }), R), { name: 'EngineError', code: 'INVALID_PRESCRIPTION', exit: 2 }, `${start}-${end}`);
    }
  });

  test('a fixed rep count (start = end) is a valid prescription; 11 expected reps lie above 8 + 2', () => {
    const r = only(e1Input({ prescriptions: [rx('A1', 'bench', 8, 8)] }));
    assert.equal(r.start.weightKg, 70);
    assert.equal(r.start.expectedReps, 11);
    assert.equal(r.start.fit, 'above_range');
    assertCalibrate(r, 8, 8, 2, 2.5, 'kg');
  });
});
