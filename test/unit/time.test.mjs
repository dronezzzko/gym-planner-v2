// Unit tests for engine/plan/time.mjs (DESIGN.md 4.10 and 8.3; generator.md 2.8, 2.10, 6.6, 6.9 and test list items 7
// and 8; REQUIREMENTS R-06-028 and R-06-078 to R-06-082). Every expected value comes from the design's worked examples
// or from hand calculation with the formulas of generator.md 2.8, never from running the implementation.
//
// TimedExercise and TimedSession are those of DESIGN.md 4.10: the baseline-plan exercise of generator.md 4.2
// (workingSets, warmupSets, repRange, backoff, durationSec, distanceM, restSeconds, supersetGroup, and sets listing
// warm-ups first) plus the entry's setup (a key of time.transitionSec) and unilateral, with ranges as {start, end},
// [lo, hi] or a number. A paired exercise carries its own prescribed rest, as generator.md 6.6 computes pairs, or,
// laid out as the plan stores the pair (generator.md 2.10), rest 0 on the first member and the round rest on the other;
// the members of a superset share a supersetGroup. Input that cannot be timed throws an EngineError INPUT_INVALID
// (exit 2); a time constant that is not a number 0 or more in steps of 0.5, or a rest grid with nothing to snap to,
// throws RULES_INVALID (exit 3) naming the rules key in details.key (DESIGN.md 4.10).
//
// Loaded carries (generator.md 2.7: a distance or a duration per set, no reps, rest 90) are timed by generator.md 2.8. A
// carry by duration (weight_duration) holds seconds and is timed by the duration line. A carry by distance
// (short_distance_weight, `distanceM`) is timed as a duration set of mid(metres) x time.carrySecPerMetre seconds
// (CARRY_PACE_KEY; DESIGN.md 6b, default 1 s per metre; 4.10, 8.3, 8.1 change 93), so the default rules time it. Rules
// without that key make a carry by distance fail closed with RULES_INVALID naming the key: no key is filled with a
// default (DESIGN.md 4.8), and the time constants change only through the rules file (8.3).
//
// An alternating carry by distance (DESIGN.md 6a `alternating`, a walking lunge; generator.md 2.8, 8.1 change 135) is
// timed at mid(metres) x time.alternatingSecPerMetre (ALTERNATING_PACE_KEY, default 3 s per metre) instead, with sides
// 1: it is never unilateral, so an exercise both alternating and unilateral, or with a non-boolean alternating, is
// INPUT_INVALID. Absent means false, and the field changes only sets timed by distance. Each pace is read only when a
// carry at that pace is timed, so rules without one still time every other exercise.
//
// Ramp sets the routine note describes instead of writing (`describedWarmupSets`; profile.warmupSets false, DESIGN.md
// 8.5) are timed exactly as written warm-up sets, time.warmupSetSec (90 s) each, so the estimate holds the warm-up the
// lifter is told to do whether or not the routine writes it (BRIEF §6; Stage 6 P8-03). They add to the written ones,
// are never sets of the exercise (its work, rests and round rest stay as they were), and absent or null means 0; a
// count that is not a whole number 0 or more is INPUT_INVALID.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  budgetSec,
  snapRest,
  workSec,
  singleSec,
  pairSec,
  sessionSec,
  loggedMinutes,
} from '../../engine/plan/time.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RULES_FIXTURE = path.join(HERE, '..', 'fixtures', 'engine', 'rules-defaults.json');
const RULE_PARAMETERS = JSON.parse(readFileSync(RULES_FIXTURE, 'utf8')).parameters;

function makeRules(overrides = {}, { omit = [] } = {}) {
  const values = new Map(Object.entries(RULE_PARAMETERS).map(([key, record]) => [key, record.value]));
  for (const [key, value] of Object.entries(overrides)) {
    if (!values.has(key)) throw new Error(`test override names an unknown rules key: ${key}`);
    values.set(key, value);
  }
  for (const key of omit) values.delete(key);
  return Object.freeze({
    version: 'test-defaults',
    hash: 'sha256:test-defaults',
    get(key) {
      if (!values.has(key)) throw new RangeError(`rules key not defined: ${key}`);
      return structuredClone(values.get(key));
    },
    meta(key) {
      if (!values.has(key)) throw new RangeError(`rules key not defined: ${key}`);
      const { value: _value, ...record } = RULE_PARAMETERS[key] ?? {};
      return structuredClone(record);
    },
  });
}

const CARRY_PACE_KEY = 'time.carrySecPerMetre';
const paced = (secPerMetre, overrides = {}) => makeRules({ ...overrides, [CARRY_PACE_KEY]: secPerMetre });

const ALTERNATING_PACE_KEY = 'time.alternatingSecPerMetre';
const alternatingAt = (secPerMetre, overrides = {}) => makeRules({ ...overrides, [ALTERNATING_PACE_KEY]: secPerMetre });

const R = makeRules();
const P1 = paced(1);
const NO_PACE = makeRules({}, { omit: [CARRY_PACE_KEY] });
const NO_ALTERNATING_PACE = makeRules({}, { omit: [ALTERNATING_PACE_KEY] });
const INPUT_INVALID = { name: 'EngineError', code: 'INPUT_INVALID' };

function rulesInvalidAt(key, message = null) {
  return (error) => {
    assert.equal(error?.name, 'EngineError', String(error));
    assert.equal(error.code, 'RULES_INVALID', error.message);
    assert.equal(error.exit, 3, error.message);
    assert.equal(error.details?.key, key, error.message);
    if (message) assert.match(error.message, message);
    return true;
  };
}

const PACE_MISSING = rulesInvalidAt(CARRY_PACE_KEY, new RegExp(CARRY_PACE_KEY.replaceAll('.', '\\.')));
const ALTERNATING_PACE_MISSING = rulesInvalidAt(ALTERNATING_PACE_KEY, new RegExp(ALTERNATING_PACE_KEY.replaceAll('.', '\\.')));

// ---------------------------------------------------------------------------------------------------------------
// Builders.

const span = ([start, end]) => ({ start, end });
const WARMUP_RAMP = [[8, 50], [5, 70], [3, 85]];

function exercise({
  setup, sets, reps = null, backoff = null, seconds = null, rest, warmups = 0, unilateral = false, group = null,
}) {
  const working = Array.from({ length: sets }, (_, i) => (seconds
    ? { type: 'normal', repRange: null, durationSec: span(seconds) }
    : { type: 'normal', repRange: span(backoff && i > 0 ? backoff : reps) }));
  const warm = Array.from({ length: warmups }, (_, i) => {
    const [n, loadPct] = WARMUP_RAMP[i % WARMUP_RAMP.length];
    return { type: 'warmup', repRange: span([n, n]), loadPct };
  });
  return {
    templateType: seconds ? 'duration' : 'weight_reps',
    setup,
    unilateral,
    workingSets: sets,
    warmupSets: warmups,
    repRange: seconds ? null : span(reps),
    backoff: backoff ? { repRange: span(backoff) } : null,
    durationSec: seconds ? span(seconds) : null,
    restSeconds: rest,
    supersetGroup: group,
    sets: [...warm, ...working],
  };
}

const session = (key, exercises) => ({ key, exercises });

function workout(startTime, endTime) {
  return { id: 'w-1', routineId: 'r-1', startTime, endTime, createdAt: startTime, updatedAt: endTime, exercises: [] };
}

function pairOf(a, b, rules = R) {
  const p = pairSec(a, b, rules);
  return { sec: p.sec, roundRestSec: p.roundRestSec };
}

function withoutClock(fn) {
  const RealDate = globalThis.Date;
  class NoClockDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) throw new Error('the clock was read');
      super(...args);
    }

    static now() {
      throw new Error('the clock was read');
    }
  }
  globalThis.Date = NoClockDate;
  try {
    return fn();
  } finally {
    globalThis.Date = RealDate;
  }
}

function steps(from, to, by) {
  const out = [];
  for (let v = from; v <= to; v += by) out.push(v);
  return out;
}

const GRID = [0, ...steps(5, 120, 5), ...steps(135, 300, 15)];

function nearestOnGrid(x) {
  let best = GRID[0];
  for (const g of GRID) if (Math.abs(g - x) < Math.abs(best - x)) best = g;
  return best;
}

// The exercises of generator.md 6.6 (intermediate; setup classes from its Appendix A).
const BENCH = (o = {}) => exercise({ setup: 'high', sets: 3, reps: [6, 10], rest: 150, ...o });
const SQUAT_TOP_BACKOFF = () => exercise({ setup: 'high', sets: 4, reps: [3, 5], backoff: [5, 6], rest: 180 });
const LATERAL_RAISE = (o = {}) => exercise({ setup: 'low', sets: 3, reps: [12, 20], rest: 75, ...o });
const BSS = (o = {}) => exercise({ setup: 'low', sets: 3, reps: [6, 10], rest: 150, unilateral: true, ...o });
const PLANK = (o = {}) => exercise({ setup: 'low', sets: 3, seconds: [30, 45], rest: 60, ...o });
const CS_ROW = (o = {}) => exercise({ setup: 'low', sets: 3, reps: [6, 10], rest: 150, ...o });
const CURL = (o = {}) => exercise({ setup: 'low', sets: 3, reps: [10, 15], rest: 90, ...o });

// The exercises of generator.md 6.9 (beginner: compounds 8-12 with rest 150, isolation 10-15 with rest 90).
const LEG_PRESS = (sets) => exercise({ setup: 'medium', sets, reps: [8, 12], rest: 150 });
const BENCH_DB = (sets) => exercise({ setup: 'low', sets, reps: [8, 12], rest: 150 });
const CS_ROW_DB = (sets) => exercise({ setup: 'low', sets, reps: [8, 12], rest: 150 });
const LEG_CURL_SEATED = (sets) => exercise({ setup: 'medium', sets, reps: [10, 15], rest: 90 });
const INCLINE_DB = (sets) => exercise({ setup: 'low', sets, reps: [8, 12], rest: 150 });
const CABLE_ROW = (sets) => exercise({ setup: 'medium', sets, reps: [8, 12], rest: 150 });

const gen69A = (lp, bench, row) => session('A', [LEG_PRESS(lp), BENCH_DB(bench), CS_ROW_DB(row)]);
const gen69B = (curl, incline, row) => session('B', [LEG_CURL_SEATED(curl), INCLINE_DB(incline), CABLE_ROW(row)]);

function carry({ setup, sets = 3, metres = null, seconds = null, rest = 90, unilateral = false, alternating, group = null }) {
  const measure = () => (metres ? { distanceM: span(metres) } : { durationSec: span(seconds) });
  return {
    templateType: metres ? 'short_distance_weight' : 'weight_duration',
    setup,
    unilateral,
    ...(alternating === undefined ? {} : { alternating }),
    workingSets: sets,
    warmupSets: 0,
    repRange: null,
    backoff: null,
    durationSec: null,
    distanceM: null,
    ...measure(),
    restSeconds: rest,
    supersetGroup: group,
    sets: Array.from({ length: sets }, () => ({ type: 'normal', repRange: null, ...measure() })),
  };
}

const FARMERS_WALK = (o = {}) => carry({ setup: 'medium', metres: [40, 40], ...o });
const SUITCASE_CARRY = (o = {}) => carry({ setup: 'low', metres: [20, 20], unilateral: true, ...o });
const CARRY_FOR_TIME = (o = {}) => carry({ setup: 'low', seconds: [30, 30], ...o });
// generator.md 6.6: Walking Lunge (Dumbbell), an alternating carry by distance, setup low, 3 x 15 m, rest 90.
const WALKING_LUNGE = (o = {}) => carry({ setup: 'low', metres: [15, 15], alternating: true, ...o });

// ---------------------------------------------------------------------------------------------------------------

test('the rules fixture holds the section 6b defaults these expectations rest on', () => {
  assert.equal(R.get('time.generalWarmupSec'), 300);
  assert.equal(R.get('time.warmupSetSec'), 90);
  assert.deepEqual(R.get('time.transitionSec'), { low: 60, medium: 90, high: 120 });
  assert.equal(R.get('time.setOverheadSec'), 15);
  assert.equal(R.get('time.secPerRep'), 3);
  assert.equal(R.get('time.unilateralSwitchSec'), 10);
  assert.equal(R.get('time.changeoverSec'), 15);
  assert.equal(R.get(CARRY_PACE_KEY), 1);
  assert.equal(R.get(ALTERNATING_PACE_KEY), 3);
  assert.deepEqual(R.get('time.margin'), { minMinutes: 3, pct: 5 });
  assert.equal(R.get('superset.minRoundRestSec'), 60);
  assert.deepEqual(R.get('rest.grid'), { segments: [[0, 0, 0], [5, 120, 5], [135, 300, 15]], max: 300 });
});

test('the shipped rules file holds the same time defaults, both carry paces as 6b\'s engineering keys in s/m (F-1)', () => {
  const shipped = JSON.parse(readFileSync(path.join(HERE, '..', '..', 'data', 'rules.json'), 'utf8')).parameters;
  const timeKeys = [
    'time.generalWarmupSec', 'time.warmupSetSec', 'time.transitionSec', 'time.setOverheadSec', 'time.secPerRep',
    'time.unilateralSwitchSec', 'time.changeoverSec', CARRY_PACE_KEY, ALTERNATING_PACE_KEY, 'time.margin',
    'superset.minRoundRestSec', 'rest.grid',
  ];
  for (const key of timeKeys) assert.deepEqual(shipped[key]?.value, R.get(key), key);
  for (const key of [CARRY_PACE_KEY, ALTERNATING_PACE_KEY]) {
    for (const record of [shipped[key], R.meta(key)]) {
      assert.equal(record.unit, 's/m', key);
      assert.equal(record.kind, 'engineering', key);
    }
  }
});

describe('budgetSec: (cap - max(3, ceil(5 % x cap))) x 60', () => {
  for (const [cap, budget] of [[30, 1620], [45, 2520], [60, 3420], [75, 4260], [90, 5100]]) {
    test(`generator 6.6: ${cap} min -> ${budget} s`, () => {
      assert.equal(budgetSec(cap, R), budget);
    });
  }

  test('generator 6.9: 35 min -> 1,920 s', () => {
    assert.equal(budgetSec(35, R), 1920);
  });

  test('the margin is never below 3 minutes on short caps', () => {
    assert.equal(budgetSec(15, R), 720);
    assert.equal(budgetSec(20, R), 1020);
    assert.equal(budgetSec(59, R), 3360);
  });

  test('5 % is rounded up to whole minutes above 60 minutes', () => {
    assert.equal(budgetSec(61, R), 3420);
    assert.equal(budgetSec(62, R), 3480);
    assert.equal(budgetSec(80, R), 4560);
    assert.equal(budgetSec(81, R), 4560);
    assert.equal(budgetSec(100, R), 5700);
    assert.equal(budgetSec(101, R), 5700);
    assert.equal(budgetSec(120, R), 6840);
    assert.equal(budgetSec(180, R), 10260);
  });

  test('every cap from 15 to 180 minutes follows the formula, in whole minutes, never shrinking as the cap grows', () => {
    let previous = -Infinity;
    for (let cap = 15; cap <= 180; cap += 1) {
      const marginMin = Math.max(3, Math.floor((5 * cap + 99) / 100));
      const got = budgetSec(cap, R);
      assert.equal(got, (cap - marginMin) * 60, `cap ${cap}`);
      assert.ok(got >= previous, `cap ${cap}`);
      previous = got;
    }
  });

  test('the margin comes from the rules file (time.margin 5 min or 10 %)', () => {
    const rules = makeRules({ 'time.margin': { minMinutes: 5, pct: 10 } });
    assert.equal(budgetSec(30, rules), 1500);
    assert.equal(budgetSec(45, rules), 2400);
    assert.equal(budgetSec(60, rules), 3240);
    assert.equal(budgetSec(90, rules), 4860);
  });
});

describe("snapRest: Hevy's rest grid (0, 5 to 120 by 5, 135 to 300 by 15), nearest, ties to the lower, at most 300", () => {
  const GEN_6_6 = [[3, 5], [62, 60], [117, 115], [127, 120], [128, 135], [140, 135], [142.5, 135], [157, 150], [310, 300]];
  for (const [sec, snapped] of GEN_6_6) {
    test(`generator 6.6: ${sec} -> ${snapped}`, () => {
      assert.equal(snapRest(sec, R), snapped);
    });
  }

  test('every grid value maps to itself (37 values)', () => {
    assert.equal(GRID.length, 37);
    for (const g of GRID) assert.equal(snapRest(g, R), g, `${g}`);
  });

  test('ties go to the lower value, in both segments and across the 120 to 135 gap', () => {
    assert.equal(snapRest(2.5, R), 0);
    assert.equal(snapRest(7.5, R), 5);
    assert.equal(snapRest(57.5, R), 55);
    assert.equal(snapRest(117.5, R), 115);
    assert.equal(snapRest(127.5, R), 120);
    assert.equal(snapRest(292.5, R), 285);
  });

  test('values between 120 and 135 go to the nearer of the two', () => {
    assert.equal(snapRest(121, R), 120);
    assert.equal(snapRest(122.5, R), 120);
    assert.equal(snapRest(123, R), 120);
    assert.equal(snapRest(128, R), 135);
    assert.equal(snapRest(130, R), 135);
  });

  test('nothing above 300', () => {
    for (const sec of [300, 301, 307.5, 310, 1000]) assert.equal(snapRest(sec, R), 300, `${sec}`);
  });

  test('the round rests of generator 6.6 (72 -> 70, 96 -> 95) and a tie inside a pair (82.5 -> 80)', () => {
    assert.equal(snapRest(72, R), 70);
    assert.equal(snapRest(96, R), 95);
    assert.equal(snapRest(82.5, R), 80);
  });

  test('every value from 0 to 400 s in half seconds lands on the nearest grid value, ties to the lower', () => {
    for (let i = 0; i <= 800; i += 1) {
      const sec = i / 2;
      const got = snapRest(sec, R);
      assert.ok(GRID.includes(got), `${sec} -> ${got} is off the grid`);
      assert.equal(got, nearestOnGrid(sec), `${sec}`);
    }
  });

  test('the grid comes from the rules file (rest.grid 0 and 30 to 180 by 30, at most 180)', () => {
    const rules = makeRules({ 'rest.grid': { segments: [[0, 0, 0], [30, 180, 30]], max: 180 } });
    const cases = [[0, 0], [10, 0], [15, 0], [16, 30], [44, 30], [45, 30], [46, 60], [105, 90], [106, 120], [179, 180], [200, 180]];
    for (const [sec, snapped] of cases) assert.equal(snapRest(sec, rules), snapped, `${sec}`);
  });

  test('the upper limit comes from the rules file (rest.grid max 240 on the default segments)', () => {
    const rules = makeRules({ 'rest.grid': { segments: [[0, 0, 0], [5, 120, 5], [135, 300, 15]], max: 240 } });
    for (const sec of [240, 241, 250, 300, 1000]) assert.equal(snapRest(sec, rules), 240, `${sec}`);
    assert.equal(snapRest(232.5, rules), 225);
    assert.equal(snapRest(157, rules), 150);
  });
});

describe('workSec: one set, 15 + 3 x mid(reps) x sides (+ 10 unilateral); duration mid(seconds) x sides + 15', () => {
  test('the generator 6.6 exercises', () => {
    assert.equal(workSec(BENCH(), R), 39);
    assert.equal(workSec(CS_ROW(), R), 39);
    assert.equal(workSec(LATERAL_RAISE(), R), 63);
    assert.equal(workSec(CURL(), R), 52.5);
    assert.equal(workSec(BSS(), R), 73);
    assert.equal(workSec(PLANK(), R), 52.5);
  });

  test('generator 6.9: a beginner compound set (8-12) works 45 s, a leg-curl set (10-15) 52.5 s', () => {
    assert.equal(workSec(LEG_PRESS(2), R), 45);
    assert.equal(workSec(LEG_CURL_SEATED(2), R), 52.5);
  });

  test('fixed reps use their single value and an odd range its half-rep middle', () => {
    assert.equal(workSec(exercise({ setup: 'high', sets: 5, reps: [5, 5], rest: 180 }), R), 30);
    assert.equal(workSec(exercise({ setup: 'high', sets: 3, reps: [8, 8], rest: 150 }), R), 39);
    assert.equal(workSec(exercise({ setup: 'low', sets: 3, reps: [6, 9], rest: 150 }), R), 37.5);
  });

  test('a unilateral duration set counts both sides without the switch allowance (side plank 20-30 s)', () => {
    const sidePlank = exercise({ setup: 'low', sets: 3, seconds: [20, 30], rest: 60, unilateral: true });
    assert.equal(workSec(sidePlank, R), 65);
    assert.equal(workSec(sidePlank, makeRules({ 'time.unilateralSwitchSec': 20 })), 65);
  });

  test('the per-set constants come from the rules file', () => {
    assert.equal(workSec(BENCH(), makeRules({ 'time.setOverheadSec': 20 })), 44);
    assert.equal(workSec(BENCH(), makeRules({ 'time.secPerRep': 4 })), 47);
    assert.equal(workSec(BSS(), makeRules({ 'time.unilateralSwitchSec': 20 })), 83);
    assert.equal(workSec(PLANK(), makeRules({ 'time.setOverheadSec': 20 })), 57.5);
  });
});

describe('singleSec: transition + 90 x warm-up sets + the work of every set + (sets - 1) x rest', () => {
  test('generator 6.6: Bench Press (Barbell) 3 x 6-10, rest 150, high setup -> 537', () => {
    assert.equal(singleSec(BENCH(), R), 537);
  });

  test('generator 6.6: Squat (Barbell), top set 3-5 then 3 back-off sets 5-6, rest 180 -> 781.5', () => {
    assert.equal(singleSec(SQUAT_TOP_BACKOFF(), R), 781.5);
  });

  test('generator 6.6: Lateral Raise (Dumbbell) 3 x 12-20, rest 75 -> 399', () => {
    assert.equal(singleSec(LATERAL_RAISE(), R), 399);
  });

  test('generator 6.6: Bulgarian Split Squat (Dumbbell), unilateral, 3 x 6-10 -> 579', () => {
    assert.equal(singleSec(BSS(), R), 579);
  });

  test('generator 6.6: Plank 3 x 30-45 s, rest 60 -> 337.5', () => {
    assert.equal(singleSec(PLANK(), R), 337.5);
  });

  test('generator 6.6: Chest Supported Incline Row (Dumbbell) 3 x 6-10 -> 477', () => {
    assert.equal(singleSec(CS_ROW(), R), 477);
  });

  test('generator 6.6: Bicep Curl (Dumbbell) 3 x 10-15, rest 90 -> 397.5', () => {
    assert.equal(singleSec(CURL(), R), 397.5);
  });

  test('generator 6.6: Bench Press (Barbell) with 2 warm-up sets -> 717 (warm-ups 90 s each, never work time)', () => {
    assert.equal(singleSec(BENCH({ warmups: 2 }), R), 717);
    assert.equal(singleSec(BENCH({ warmups: 1 }), R), 627);
    assert.equal(singleSec(BENCH({ warmups: 3 }), R), 807);
  });

  test('the transition follows the setup class: low 60, medium 90, high 120', () => {
    assert.equal(singleSec(CURL({ setup: 'low' }), R), 397.5);
    assert.equal(singleSec(CURL({ setup: 'medium' }), R), 427.5);
    assert.equal(singleSec(CURL({ setup: 'high' }), R), 457.5);
  });

  test('one set has no rest after it: 120 + 39', () => {
    assert.equal(singleSec(BENCH({ sets: 1 }), R), 159);
  });

  test('adding a set adds its work and one rest (R-06-079): 4 bench sets -> 726', () => {
    assert.equal(singleSec(BENCH({ sets: 4 }), R), 726);
    assert.equal(singleSec(BENCH({ sets: 4 }), R) - singleSec(BENCH(), R), 39 + 150);
  });

  test('raising the rest raises the estimate (R-06-080): rest 180 -> 597', () => {
    assert.equal(singleSec(BENCH({ rest: 180 }), R), 597);
  });

  test('fixed-rep schemes: 5 x 5 at rest 180 -> 990; 3 x 8 at rest 150 -> 537', () => {
    assert.equal(singleSec(exercise({ setup: 'high', sets: 5, reps: [5, 5], rest: 180 }), R), 990);
    assert.equal(singleSec(exercise({ setup: 'high', sets: 3, reps: [8, 8], rest: 150 }), R), 537);
  });

  test('a unilateral duration exercise: side plank 3 x 20-30 s, rest 60 -> 375', () => {
    assert.equal(singleSec(exercise({ setup: 'low', sets: 3, seconds: [20, 30], rest: 60, unilateral: true }), R), 375);
  });

  test('a control drill (hardSets false) still counts for time (DESIGN.md 8.2): bird dog 3 x 8-12 a side, rest 60 -> 435', () => {
    const birdDog = exercise({ setup: 'low', sets: 3, reps: [8, 12], rest: 60, unilateral: true });
    const flagged = { ...birdDog, hardSets: false };
    assert.equal(workSec(flagged, R), 85);
    assert.equal(singleSec(flagged, R), 435);
    assert.equal(singleSec(birdDog, R), 435);
    assert.equal(sessionSec(session('A', [flagged]), R), 735);
  });

  test('generator 6.9 singles: leg press 2 sets 330, bench_db 300, leg curl 285, cable row 330', () => {
    assert.equal(singleSec(LEG_PRESS(2), R), 330);
    assert.equal(singleSec(BENCH_DB(2), R), 300);
    assert.equal(singleSec(LEG_CURL_SEATED(2), R), 285);
    assert.equal(singleSec(CABLE_ROW(2), R), 330);
  });

  test('generator 6.9: one more compound set adds 45 + 150 = 195 s, one more leg-curl set 52.5 + 90 = 142.5 s', () => {
    assert.equal(singleSec(LEG_PRESS(3), R) - singleSec(LEG_PRESS(2), R), 195);
    assert.equal(singleSec(LEG_CURL_SEATED(3), R) - singleSec(LEG_CURL_SEATED(2), R), 142.5);
  });

  test('every constant comes from the rules file', () => {
    assert.equal(singleSec(BENCH(), makeRules({ 'time.transitionSec': { low: 30, medium: 45, high: 60 } })), 477);
    assert.equal(singleSec(BENCH({ warmups: 2 }), makeRules({ 'time.warmupSetSec': 60 })), 657);
    assert.equal(singleSec(BSS(), makeRules({ 'time.unilateralSwitchSec': 20 })), 609);
    assert.equal(singleSec(BENCH(), makeRules({ 'time.setOverheadSec': 20 })), 552);
    assert.equal(singleSec(BENCH(), makeRules({ 'time.secPerRep': 4 })), 561);
  });

  test('over a sweep of ranges, sets, rests, setups and sides: exact half seconds and the 2.8 formula', () => {
    const transition = { low: 60, medium: 90, high: 120 };
    for (const setup of ['low', 'medium', 'high']) {
      for (const unilateral of [false, true]) {
        for (const [lo, hi] of [[1, 1], [3, 5], [5, 6], [6, 9], [8, 12], [10, 15], [12, 20], [15, 30]]) {
          for (let sets = 1; sets <= 5; sets += 1) {
            for (const rest of [0, 60, 75, 90, 120, 135, 150, 180, 300]) {
              const x = exercise({ setup, sets, reps: [lo, hi], rest, unilateral });
              const sides = unilateral ? 2 : 1;
              const work = 15 + 1.5 * (lo + hi) * sides + (unilateral ? 10 : 0);
              const label = `${setup} ${unilateral} ${lo}-${hi} x ${sets} rest ${rest}`;
              assert.equal(workSec(x, R), work, label);
              const got = singleSec(x, R);
              assert.equal(got, transition[setup] + sets * work + (sets - 1) * rest, label);
              assert.ok(Number.isInteger(got * 2), label);
            }
          }
        }
      }
    }
  });

  test('singleSec and workSec leave their input unchanged', () => {
    const x = SQUAT_TOP_BACKOFF();
    const before = structuredClone(x);
    singleSec(x, R);
    workSec(BENCH(), R);
    assert.deepEqual(x, before);
  });

  test('a rest is required only on a multi-set or superset exercise: one straight set without one -> 120 + 39', () => {
    assert.equal(singleSec(BENCH({ sets: 1, rest: null }), R), 159);
    assert.equal(sessionSec(session('A', [BENCH({ sets: 1, rest: null })]), R), 459);
  });
});

describe('TimedExercise (DESIGN.md 4.10): ranges as {start, end}, [lo, hi] or a number; an exercise given by its sets', () => {
  const straight = (setup, sets, rest, fields) => ({ setup, workingSets: sets, warmupSets: 0, restSeconds: rest, ...fields });
  const rows = (n, set) => Array.from({ length: n }, () => ({ type: 'normal', ...set }));

  test('[lo, hi] ranges (a track\'s base.repRange) time like {start, end}: bench 537, squat 781.5, plank 337.5, walk 435', () => {
    const bench = straight('high', 3, 150, { repRange: [6, 10] });
    assert.equal(workSec(bench, R), 39);
    assert.equal(singleSec(bench, R), 537);
    assert.equal(singleSec(straight('high', 4, 180, { repRange: [3, 5], backoff: { repRange: [5, 6] } }), R), 781.5);
    assert.equal(singleSec(straight('low', 3, 60, { durationSec: [30, 45] }), R), 337.5);
    assert.equal(singleSec(straight('medium', 3, 90, { distanceM: [40, 40] }), R), 435);
  });

  test('a number is a fixed value: 5 reps 30 s a set (5 x 5 at rest 180 -> 990), 8 reps 39 s, 30 s held 45 s, 40 m 55 s', () => {
    assert.equal(workSec(straight('high', 5, 180, { repRange: 5 }), R), 30);
    assert.equal(singleSec(straight('high', 5, 180, { repRange: 5 }), R), 990);
    assert.equal(singleSec(straight('high', 3, 150, { repRange: 8 }), R), 537);
    assert.equal(workSec(straight('low', 3, 60, { durationSec: 30 }), R), 45);
    assert.equal(singleSec(straight('low', 3, 60, { durationSec: 30 }), R), 315);
    assert.equal(workSec(straight('medium', 3, 90, { distanceM: 40 }), R), 55);
    assert.equal(singleSec(straight('medium', 3, 90, { distanceM: 40 }), R), 435);
  });

  test('the first working set is timed on repRange, else durationSec, else distanceM', () => {
    const all = { repRange: [10, 15], durationSec: [20, 30], distanceM: [40, 40] };
    assert.equal(workSec(straight('low', 3, 60, all), R), 52.5);
    assert.equal(workSec(straight('low', 3, 60, { ...all, repRange: null }), R), 40);
    assert.equal(workSec(straight('low', 3, 60, { ...all, repRange: null, durationSec: null }), R), 55);
    assert.equal(singleSec(straight('low', 3, 60, all), R), 60 + 3 * 52.5 + 2 * 60);
  });

  test('without workingSets each set of `sets` is timed on its own range, warm-ups being the sets typed warmup', () => {
    const benchBySets = {
      setup: 'high',
      restSeconds: 150,
      sets: [
        { type: 'warmup', repRange: { start: 8, end: 8 }, loadPct: 50 },
        { type: 'warmup', repRange: { start: 5, end: 5 }, loadPct: 70 },
        ...rows(3, { repRange: { start: 6, end: 10 } }),
      ],
    };
    assert.equal(singleSec(benchBySets, R), 717);
    assert.equal(sessionSec(session('A', [benchBySets]), R), 1017);
    const squatBySets = { setup: 'high', restSeconds: 180, sets: [...rows(1, { repRange: [3, 5] }), ...rows(3, { repRange: [5, 6] })] };
    assert.equal(singleSec(squatBySets, R), 781.5);
    assert.equal(singleSec({ ...squatBySets, repRange: [3, 5] }, R), 781.5);
    assert.equal(singleSec({ setup: 'low', restSeconds: 60, sets: rows(3, { durationSec: [30, 45] }) }, R), 337.5);
    assert.equal(singleSec({ setup: 'medium', restSeconds: 90, sets: rows(3, { distanceM: 40 }) }, R), 435);
  });

  test('every set not typed warmup is a working set: curl 2 normal + 1 failure set of 10-15, rest 90 -> 397.5', () => {
    const curl = {
      setup: 'low', restSeconds: 90, sets: [...rows(2, { repRange: [10, 15] }), { type: 'failure', repRange: [10, 15] }],
    };
    assert.equal(singleSec(curl, R), 397.5);
  });

  test('a pair given by its sets: row (3 x 6-10, rest 150) + lateral raise (3 x 12-20, rest 75) -> 611, R 70', () => {
    const rowBySets = { setup: 'low', restSeconds: 150, supersetGroup: 0, sets: rows(3, { repRange: [6, 10] }) };
    const raiseBySets = { setup: 'low', restSeconds: 75, supersetGroup: 0, sets: rows(3, { repRange: [12, 20] }) };
    assert.deepEqual(pairOf(rowBySets, raiseBySets), { sec: 611, roundRestSec: 70 });
    assert.equal(sessionSec({ exercises: [rowBySets, raiseBySets] }, R), 911);
  });
});

describe('pairSec: supersets with a round rest that counts the partner\'s work', () => {
  test('generator 6.6: row (3) + lateral raise (3): R = snap(max(60, 150 - 78, 75 - 54)) = 70 -> 611 (straight 876)', () => {
    assert.deepEqual(pairOf(CS_ROW(), LATERAL_RAISE()), { sec: 611, roundRestSec: 70 });
    assert.equal(singleSec(CS_ROW(), R) + singleSec(LATERAL_RAISE(), R), 876);
  });

  test('generator 6.6: row (3) + lateral raise (4), row first -> 744 (straight 1,014)', () => {
    assert.deepEqual(pairOf(CS_ROW(), LATERAL_RAISE({ sets: 4 })), { sec: 744, roundRestSec: 70 });
    assert.equal(singleSec(CS_ROW(), R) + singleSec(LATERAL_RAISE({ sets: 4 }), R), 1014);
  });

  test('generator 6.6: the same pair at low rest (120, 60): R = max(60, 42, 6) = 60 -> 591', () => {
    assert.deepEqual(pairOf(CS_ROW({ rest: 120 }), LATERAL_RAISE({ rest: 60 })), { sec: 591, roundRestSec: 60 });
  });

  test('generator 6.6: bench + row, R 95, saves 365 against straight sets', () => {
    const pair = pairOf(BENCH(), CS_ROW());
    assert.deepEqual(pair, { sec: 649, roundRestSec: 95 });
    assert.equal(singleSec(BENCH(), R) + singleSec(CS_ROW(), R) - pair.sec, 365);
  });

  test('generator 6.6: lateral raise + curl, R 60, saves 165 against straight sets', () => {
    const pair = pairOf(LATERAL_RAISE(), CURL());
    assert.deepEqual(pair, { sec: 631.5, roundRestSec: 60 });
    assert.equal(singleSec(LATERAL_RAISE(), R) + singleSec(CURL(), R) - pair.sec, 165);
  });

  test('with equal sets the argument order does not matter', () => {
    assert.deepEqual(pairOf(CURL(), LATERAL_RAISE()), { sec: 631.5, roundRestSec: 60 });
    assert.deepEqual(pairOf(LATERAL_RAISE(), CS_ROW()), { sec: 611, roundRestSec: 70 });
    assert.deepEqual(pairOf(CS_ROW(), BENCH()), { sec: 649, roundRestSec: 95 });
  });

  test('the member with fewer sets is timed first whatever the argument order (generator 2.8, 2.10): 744', () => {
    assert.deepEqual(pairOf(LATERAL_RAISE({ sets: 4 }), CS_ROW()), { sec: 744, roundRestSec: 70 });
  });

  test('warm-up sets of either member add 90 s each: row with 2 warm-ups + lateral raise -> 791', () => {
    assert.deepEqual(pairOf(CS_ROW({ warmups: 2 }), LATERAL_RAISE()), { sec: 791, roundRestSec: 70 });
    assert.deepEqual(pairOf(CS_ROW(), LATERAL_RAISE({ warmups: 1 })), { sec: 701, roundRestSec: 70 });
  });

  test('the round rest is snapped: row + curl needs 82.5 s, a tie that snaps down to 80 -> 599.5', () => {
    assert.deepEqual(pairOf(CS_ROW(), CURL()), { sec: 599.5, roundRestSec: 80 });
  });

  test('a unilateral member: Bulgarian split squat (3) + lateral raise (3) -> 713, R 70', () => {
    assert.deepEqual(pairOf(BSS(), LATERAL_RAISE()), { sec: 713, roundRestSec: 70 });
  });

  test('the changeover, the minimum round rest, transitions and warm-up sets come from the rules file', () => {
    assert.deepEqual(pairOf(CS_ROW(), LATERAL_RAISE(), makeRules({ 'time.changeoverSec': 20 })), { sec: 616, roundRestSec: 65 });
    assert.deepEqual(
      pairOf(CS_ROW(), LATERAL_RAISE(), makeRules({ 'superset.minRoundRestSec': 90 })),
      { sec: 651, roundRestSec: 90 },
    );
    assert.deepEqual(
      pairOf(CS_ROW(), LATERAL_RAISE(), makeRules({ 'time.transitionSec': { low: 30, medium: 45, high: 60 } })),
      { sec: 551, roundRestSec: 70 },
    );
    assert.deepEqual(
      pairOf(CS_ROW({ warmups: 2 }), LATERAL_RAISE(), makeRules({ 'time.warmupSetSec': 60 })),
      { sec: 731, roundRestSec: 70 },
    );
  });

  test('work(x) in the round rest is the first working set, a top_backoff member\'s top set (DESIGN.md 4.10)', () => {
    // Leg press 3 x 12-20 (63 s a set), rest 150, medium setup, with the 6.6 squat (top 27 s, back-offs 31.5 s, rest
    // 180): R = snap(max(60, 150 - (27 + 15), 180 - (63 + 15))) = snap(108) = 110; the back-off set would give 105.
    // 90 + 120 + 3 x (63 + 15) + (27 + 3 x 31.5) + 3 x 110 = 895.5, against 579 + 781.5 as straight sets.
    const legPress = exercise({ setup: 'medium', sets: 3, reps: [12, 20], rest: 150 });
    assert.deepEqual(pairOf(legPress, SQUAT_TOP_BACKOFF()), { sec: 895.5, roundRestSec: 110 });
    assert.deepEqual(pairOf(SQUAT_TOP_BACKOFF(), legPress), { sec: 895.5, roundRestSec: 110 });
    assert.equal(singleSec(legPress, R) + singleSec(SQUAT_TOP_BACKOFF(), R), 1360.5);
    const s = session('A', [{ ...SQUAT_TOP_BACKOFF(), supersetGroup: 0 }, { ...legPress, supersetGroup: 0 }]);
    assert.equal(sessionSec(s, R), 300 + 895.5);
  });

  test('two members both at rest 0 are not a laid-out pair (no member holds the round rest): R = max(60, -78, -54) = 60 -> 591', () => {
    assert.deepEqual(pairOf(CS_ROW({ rest: 0 }), LATERAL_RAISE({ rest: 0 })), { sec: 591, roundRestSec: 60 });
  });

  test('pairSec leaves its inputs unchanged', () => {
    const a = CS_ROW();
    const b = LATERAL_RAISE({ sets: 4 });
    const before = structuredClone([a, b]);
    pairSec(b, a, R);
    assert.deepEqual([a, b], before);
  });
});

describe('sessionSec: 300 s of general warm-up plus every single and every pair', () => {
  const straight = () => session('A', [BENCH(), CS_ROW(), LATERAL_RAISE(), CURL()]);
  const mode1 = () => session('A', [
    BENCH({ group: 0 }), CS_ROW({ group: 0 }), LATERAL_RAISE({ group: 1 }), CURL({ group: 1 }),
  ]);

  test('generator 6.6: bench, row, lateral raise and curl as straight sets -> 2,110.5', () => {
    assert.equal(sessionSec(straight(), R), 2110.5);
  });

  test('generator 6.6: the same session in mode 1 (pairs bench + row and lateral raise + curl) -> 1,580.5', () => {
    assert.equal(sessionSec(mode1(), R), 1580.5);
  });

  test('one pair beside two straight exercises -> 1,745.5', () => {
    const s = session('A', [BENCH({ group: 0 }), CS_ROW({ group: 0 }), LATERAL_RAISE(), CURL()]);
    assert.equal(sessionSec(s, R), 1745.5);
  });

  test('two pairs and a straight plank -> 1,918', () => {
    const s = session('A', [...mode1().exercises, PLANK()]);
    assert.equal(sessionSec(s, R), 1918);
  });

  test('a pair listed with its larger member first is timed with the fewer-sets member first -> 1,044', () => {
    const s = session('A', [LATERAL_RAISE({ sets: 4, group: 0 }), CS_ROW({ group: 0 })]);
    assert.equal(sessionSec(s, R), 1044);
  });

  test('an empty session is the general warm-up alone', () => {
    assert.equal(sessionSec(session('A', []), R), 300);
  });

  test('warm-up sets count in the session (bench with 2 warm-ups -> 1,017)', () => {
    assert.equal(sessionSec(session('A', [BENCH({ warmups: 2 })]), R), 1017);
  });

  test('the general warm-up comes from the rules file and adds exactly its change (R-06-078)', () => {
    assert.equal(sessionSec(straight(), makeRules({ 'time.generalWarmupSec': 600 })), 2410.5);
  });

  test('adding an exercise adds a transition beyond its sets and rest (R-06-081): + curl = 337.5 + 60', () => {
    const without = sessionSec(session('A', [BENCH(), CS_ROW(), LATERAL_RAISE()]), R);
    assert.equal(without, 1713);
    assert.equal(sessionSec(straight(), R) - without, 397.5);
  });

  test('the order of straight exercises does not change the estimate', () => {
    assert.equal(sessionSec(session('A', [CURL(), LATERAL_RAISE(), CS_ROW(), BENCH()]), R), 2110.5);
  });

  const GEN_6_9_A = [[[2, 2, 2], 1230], [[3, 2, 2], 1425], [[4, 2, 2], 1620], [[4, 3, 2], 1815], [[4, 3, 3], 2010]];
  for (const [[lp, bench, row], sec] of GEN_6_9_A) {
    test(`generator 6.9 session A: leg press ${lp}, bench_db ${bench}, cs_row_db ${row} -> ${sec}`, () => {
      assert.equal(sessionSec(gen69A(lp, bench, row), R), sec);
    });
  }

  const GEN_6_9_B = [[[2, 2, 2], 1215], [[3, 2, 2], 1357.5], [[4, 2, 2], 1500], [[4, 2, 3], 1695], [[4, 3, 3], 1890]];
  for (const [[curl, incline, row], sec] of GEN_6_9_B) {
    test(`generator 6.9 session B: leg curl ${curl}, incline_db ${incline}, cable_row ${row} -> ${sec}`, () => {
      assert.equal(sessionSec(gen69B(curl, incline, row), R), sec);
    });
  }

  test('generator 6.9 at 35 min (1,920 s): A fits at 1,815 but not with another row set (2,010); B fits at 1,890', () => {
    const budget = budgetSec(35, R);
    assert.ok(sessionSec(gen69A(4, 3, 2), R) <= budget);
    assert.ok(sessionSec(gen69A(4, 3, 3), R) > budget);
    assert.ok(sessionSec(gen69B(4, 3, 3), R) <= budget);
  });

  test('generator 6.9 at 30 min (1,620 s): A fits exactly at 1,620, one more set does not; B stops at 1,500', () => {
    const budget = budgetSec(30, R);
    assert.equal(budget, 1620);
    assert.ok(sessionSec(gen69A(4, 2, 2), R) <= budget);
    assert.ok(sessionSec(gen69A(4, 3, 2), R) > budget);
    assert.ok(sessionSec(gen69B(4, 2, 2), R) <= budget);
    assert.ok(sessionSec(gen69B(4, 3, 2), R) > budget);
    assert.ok(sessionSec(gen69B(4, 2, 3), R) > budget);
  });

  test('sessionSec leaves the session unchanged, repeats exactly and never reads the clock', () => {
    const s = mode1();
    const before = structuredClone(s);
    const first = withoutClock(() => sessionSec(s, R));
    assert.equal(first, 1580.5);
    assert.equal(sessionSec(s, R), first);
    assert.deepEqual(s, before);
  });
});

describe('a laid-out pair (generator 2.10: rest 0 first, the round rest last) times as its prescription (DESIGN.md 8.3, C5)', () => {
  test('row (3, rest 0) + lateral raise (3, rest 70) -> 611, R 70, in either argument order', () => {
    assert.deepEqual(pairOf(CS_ROW({ rest: 0 }), LATERAL_RAISE({ rest: 70 })), { sec: 611, roundRestSec: 70 });
    assert.deepEqual(pairOf(LATERAL_RAISE({ rest: 70 }), CS_ROW({ rest: 0 })), { sec: 611, roundRestSec: 70 });
  });

  test('unequal sets: row (3, rest 0) + lateral raise (4, rest 70) -> 744, also with the larger member passed first', () => {
    assert.deepEqual(pairOf(CS_ROW({ rest: 0 }), LATERAL_RAISE({ sets: 4, rest: 70 })), { sec: 744, roundRestSec: 70 });
    assert.deepEqual(pairOf(LATERAL_RAISE({ sets: 4, rest: 70 }), CS_ROW({ rest: 0 })), { sec: 744, roundRestSec: 70 });
  });

  test('the low-rest pair laid out: row (3, rest 0) + lateral raise (3, rest 60) -> 591', () => {
    assert.deepEqual(pairOf(CS_ROW({ rest: 0 }), LATERAL_RAISE({ rest: 60 })), { sec: 591, roundRestSec: 60 });
  });

  test('the mode-1 pairs laid out: bench (rest 0) + row (rest 95) -> 649; lateral raise (rest 0) + curl (rest 60) -> 631.5', () => {
    assert.deepEqual(pairOf(BENCH({ rest: 0 }), CS_ROW({ rest: 95 })), { sec: 649, roundRestSec: 95 });
    assert.deepEqual(pairOf(LATERAL_RAISE({ rest: 0 }), CURL({ rest: 60 })), { sec: 631.5, roundRestSec: 60 });
  });

  test('row + curl laid out with the snapped round rest 80 -> 599.5; split squat + lateral raise with 70 -> 713', () => {
    assert.deepEqual(pairOf(CS_ROW({ rest: 0 }), CURL({ rest: 80 })), { sec: 599.5, roundRestSec: 80 });
    assert.deepEqual(pairOf(BSS({ rest: 0 }), LATERAL_RAISE({ rest: 70 })), { sec: 713, roundRestSec: 70 });
  });

  test('warm-up sets still add 90 s each in the laid-out form: row with 2 warm-ups (rest 0) + lateral raise (rest 70) -> 791', () => {
    assert.deepEqual(pairOf(CS_ROW({ rest: 0, warmups: 2 }), LATERAL_RAISE({ rest: 70 })), { sec: 791, roundRestSec: 70 });
  });

  test('sessions: the row + lateral raise pair gives 911 in both forms', () => {
    assert.equal(sessionSec(session('A', [CS_ROW({ group: 0 }), LATERAL_RAISE({ group: 0 })]), R), 911);
    assert.equal(sessionSec(session('A', [CS_ROW({ rest: 0, group: 0 }), LATERAL_RAISE({ rest: 70, group: 0 })]), R), 911);
  });

  test('generator 6.6 mode 1 laid out (bench 0 + row 95, lateral raise 0 + curl 60) -> 1,580.5, as prescribed', () => {
    const laidOut = session('A', [
      BENCH({ rest: 0, group: 0 }), CS_ROW({ rest: 95, group: 0 }), LATERAL_RAISE({ rest: 0, group: 1 }), CURL({ rest: 60, group: 1 }),
    ]);
    assert.equal(sessionSec(laidOut, R), 1580.5);
  });

  test('a laid-out pair beside two straight exercises -> 1,745.5, as prescribed', () => {
    const s = session('A', [BENCH({ rest: 0, group: 0 }), CS_ROW({ rest: 95, group: 0 }), LATERAL_RAISE(), CURL()]);
    assert.equal(sessionSec(s, R), 1745.5);
  });

  test('unequal sets laid out -> 1,044, also when the larger member is listed first (an app reorder keeps each rest)', () => {
    assert.equal(sessionSec(session('A', [CS_ROW({ rest: 0, group: 0 }), LATERAL_RAISE({ sets: 4, rest: 70, group: 0 })]), R), 1044);
    assert.equal(sessionSec(session('A', [LATERAL_RAISE({ sets: 4, rest: 70, group: 0 }), CS_ROW({ rest: 0, group: 0 })]), R), 1044);
  });

  test('the stored round rest is snapped to the grid: row (rest 0) + lateral raise (rest 72) is timed on 70 -> 611', () => {
    assert.deepEqual(pairOf(CS_ROW({ rest: 0 }), LATERAL_RAISE({ rest: 72 })), { sec: 611, roundRestSec: 70 });
    assert.deepEqual(pairOf(LATERAL_RAISE({ rest: 72 }), CS_ROW({ rest: 0 })), { sec: 611, roundRestSec: 70 });
    assert.equal(sessionSec(session('A', [CS_ROW({ rest: 0, group: 0 }), LATERAL_RAISE({ rest: 72, group: 0 })]), R), 911);
  });

  test('the pair is timed on the stored round rest, also one below superset.minRoundRestSec (a user\'s pair): 30 -> 531', () => {
    assert.deepEqual(pairOf(CS_ROW({ rest: 0 }), LATERAL_RAISE({ rest: 30 })), { sec: 531, roundRestSec: 30 });
    assert.equal(sessionSec(session('A', [CS_ROW({ rest: 0, group: 0 }), LATERAL_RAISE({ rest: 30, group: 0 })]), R), 831);
  });
});

describe('sessionSec: a superset group of three or more members, and a group of one (DESIGN.md 4.10)', () => {
  // A group of k members: members sorted by fewest sets, a changeover after every member but the last, and
  // R = snapRest(max(superset.minRoundRestSec, rest_i - (the other members' work + (k - 1) x changeoverSec))).
  const HEAVY_PRESS = (o = {}) => exercise({ setup: 'high', sets: 3, reps: [3, 5], rest: 240, ...o });

  test('three members of 3 sets: R = snap(max(60, 240 - (39 + 52.5 + 30), 150 - 109.5, 90 - 96)) = snap(118.5) = 120', () => {
    // 120 + 60 + 60 + 3 x (27 + 15) + 3 x (39 + 15) + 3 x 52.5 + 2 x 120 = 925.5, against 681 + 477 + 397.5 straight.
    const trio = session('A', [HEAVY_PRESS({ group: 0 }), CS_ROW({ group: 0 }), CURL({ group: 0 })]);
    assert.equal(sessionSec(trio, R), 300 + 925.5);
    assert.equal(sessionSec(session('A', [HEAVY_PRESS(), CS_ROW(), CURL()]), R), 300 + 681 + 477 + 397.5);
  });

  test('the changeover enters the round rest (k - 1) times: at changeoverSec 20, R = snap(108.5) = 110 -> 935.5', () => {
    const trio = session('A', [HEAVY_PRESS({ group: 0 }), CS_ROW({ group: 0 }), CURL({ group: 0 })]);
    assert.equal(sessionSec(trio, makeRules({ 'time.changeoverSec': 20 })), 300 + 935.5);
  });

  test('unequal sets go fewest first, whatever the listed order: curl (2), row (3), lateral raise (4), R 60 -> 909', () => {
    // R = snap(max(60, 150 - (63 + 52.5 + 30), 75 - (39 + 52.5 + 30), 90 - (39 + 63 + 30))) = 60;
    // 3 x 60 + 2 x (52.5 + 15) + 3 x (39 + 15) + 4 x 63 + 3 x 60 = 909.
    const members = [CS_ROW({ group: 0 }), LATERAL_RAISE({ sets: 4, group: 0 }), CURL({ sets: 2, group: 0 })];
    assert.equal(sessionSec(session('A', members), R), 300 + 909);
    assert.equal(sessionSec(session('A', [members[1], members[2], members[0]]), R), 300 + 909);
    assert.equal(sessionSec(session('A', [members[2], members[0], members[1]]), R), 300 + 909);
  });

  test('a group of three beside a pair and a straight exercise', () => {
    const s = session('A', [
      HEAVY_PRESS({ group: 0 }), CS_ROW({ group: 0 }), CURL({ group: 0 }), BENCH({ group: 1 }), LATERAL_RAISE({ group: 1 }), PLANK(),
    ]);
    // Bench + lateral raise: R = snap(max(60, 150 - 78, 75 - 54)) = 70; 120 + 60 + 3 x 54 + 3 x 63 + 2 x 70 = 671.
    assert.equal(sessionSec(s, R), 300 + 925.5 + 671 + 337.5);
  });

  test('a group of one is timed as straight sets, its own rest between its sets (rest 150 -> 537; rest 0 -> 237)', () => {
    assert.equal(sessionSec(session('A', [BENCH({ group: 0 })]), R), 300 + 537);
    assert.equal(sessionSec(session('A', [BENCH({ rest: 0, group: 0 })]), R), 300 + 237);
    assert.equal(sessionSec(session('A', [BENCH({ group: 0 }), CS_ROW({ group: 1 }), LATERAL_RAISE({ group: 1 })]), R), 300 + 537 + 611);
  });
});

describe('ramp sets the routine note describes (describedWarmupSets) are timed as written ones (DESIGN.md 8.5; Stage 6 P8-03)', () => {
  const described = (x, n) => ({ ...x, describedWarmupSets: n });

  test('singleSec: bench 3 x 6-10 with 2 described ramp sets -> 717, as with 2 written (1 -> 627, 3 -> 807)', () => {
    assert.equal(singleSec(described(BENCH(), 2), R), 717);
    assert.equal(singleSec(described(BENCH(), 2), R), singleSec(BENCH({ warmups: 2 }), R));
    assert.equal(singleSec(described(BENCH(), 1), R), 627);
    assert.equal(singleSec(described(BENCH(), 3), R), 807);
  });

  test('absent, null or 0 adds nothing: bench -> 537', () => {
    assert.equal(singleSec(BENCH(), R), 537);
    assert.equal(singleSec(described(BENCH(), null), R), 537);
    assert.equal(singleSec(described(BENCH(), 0), R), 537);
  });

  test('described ramp sets add to written ones: 1 written + 2 described -> 537 + 3 x 90 = 807', () => {
    assert.equal(singleSec(described(BENCH({ warmups: 1 }), 2), R), 807);
  });

  test('an exercise given by its sets: 3 working rows and 2 described ramp sets -> 717, as with 2 warm-up rows', () => {
    const rows = (n, set) => Array.from({ length: n }, () => ({ type: 'normal', ...set }));
    const benchBySets = { setup: 'high', restSeconds: 150, sets: rows(3, { repRange: { start: 6, end: 10 } }) };
    assert.equal(singleSec(benchBySets, R), 537);
    assert.equal(singleSec(described(benchBySets, 2), R), 717);
    const written = { ...benchBySets, sets: [{ type: 'warmup', repRange: [8, 8] }, { type: 'warmup', repRange: [5, 5] }, ...benchBySets.sets] };
    assert.equal(singleSec(written, R), 717);
  });

  test('they are never sets of the exercise: its work (39 s) and its rests stay, only 90 s a ramp set is added', () => {
    assert.equal(workSec(described(BENCH(), 3), R), 39);
    // 120 + 2 x 90 + 3 x 39 + 2 x 150: no rest follows a ramp set, and no working set is added.
    assert.equal(singleSec(described(BENCH(), 2), R), 120 + 2 * 90 + 3 * 39 + 2 * 150);
  });

  test('each costs time.warmupSetSec from the rules file: 60 s -> 537 + 2 x 60 = 657', () => {
    assert.equal(singleSec(described(BENCH(), 2), makeRules({ 'time.warmupSetSec': 60 })), 657);
  });

  test('pairSec: row with 2 described ramp sets + lateral raise -> 791, R 70, in either argument order', () => {
    assert.deepEqual(pairOf(described(CS_ROW(), 2), LATERAL_RAISE()), { sec: 791, roundRestSec: 70 });
    assert.deepEqual(pairOf(LATERAL_RAISE(), described(CS_ROW(), 2)), { sec: 791, roundRestSec: 70 });
    assert.deepEqual(pairOf(described(CS_ROW(), 2), LATERAL_RAISE()), pairOf(CS_ROW({ warmups: 2 }), LATERAL_RAISE()));
  });

  test('they never change which member goes first nor the round rest: lateral raise (4) with 2 + row (3) -> 744 + 180', () => {
    assert.deepEqual(pairOf(described(LATERAL_RAISE({ sets: 4 }), 2), CS_ROW()), { sec: 924, roundRestSec: 70 });
  });

  test('sessionSec: bench with 2 described ramp sets -> 1,017, as with 2 written', () => {
    assert.equal(sessionSec(session('A', [described(BENCH(), 2)]), R), 1017);
    assert.equal(sessionSec(session('A', [BENCH({ warmups: 2 })]), R), 1017);
  });

  test('a session in mode 1 with 2 described ramp sets on the bench, a pair member: 1,580.5 + 180 = 1,760.5', () => {
    const s = session('A', [
      described(BENCH({ group: 0 }), 2), CS_ROW({ group: 0 }), LATERAL_RAISE({ group: 1 }), CURL({ group: 1 }),
    ]);
    assert.equal(sessionSec(s, R), 1760.5);
  });

  test('a group of three with 2 described ramp sets on the row: 909 + 180, its round rest unchanged', () => {
    const members = [described(CS_ROW({ group: 0 }), 2), LATERAL_RAISE({ sets: 4, group: 0 }), CURL({ sets: 2, group: 0 })];
    assert.equal(sessionSec(session('A', members), R), 300 + 909 + 180);
  });

  test('P8-03: a session that fits a 30-minute cap on the general warm-up alone does not once its note\'s ramp sets count', () => {
    // generator 6.9 session A (leg press 4, bench_db 2, cs_row_db 2) fits exactly at 1,620 s. The routine note's
    // warm-up adds 2 ramp sets before the first lower-body lift (the leg press) and 2 before the first upper-body lift
    // (the bench): 1,620 + 4 x 90 = 1,980 s, over the budget, the same as with the 4 ramp sets written into the routine.
    const budget = budgetSec(30, R);
    const plain = gen69A(4, 2, 2);
    assert.equal(sessionSec(plain, R), budget);
    const [legPress, bench, row] = plain.exercises;
    const withNote = session('A', [described(legPress, 2), described(bench, 2), row]);
    assert.equal(sessionSec(withNote, R), 1980);
    assert.ok(sessionSec(withNote, R) > budget);
    const written = session('A', [
      exercise({ setup: 'medium', sets: 4, reps: [8, 12], rest: 150, warmups: 2 }),
      exercise({ setup: 'low', sets: 2, reps: [8, 12], rest: 150, warmups: 2 }),
      row,
    ]);
    assert.equal(sessionSec(written, R), 1980);
  });

  test('two ramp sets are the whole time.margin at a 50- or 60-minute cap (3 min = 180 s)', () => {
    assert.equal(50 * 60 - budgetSec(50, R), 2 * R.get('time.warmupSetSec'));
    assert.equal(60 * 60 - budgetSec(60, R), 2 * R.get('time.warmupSetSec'));
  });

  test('singleSec, pairSec and sessionSec leave an exercise with described ramp sets unchanged', () => {
    const a = described(CS_ROW({ group: 0 }), 2);
    const b = LATERAL_RAISE({ group: 0 });
    const before = structuredClone([a, b]);
    singleSec(a, R);
    pairSec(a, b, R);
    sessionSec(session('A', [a, b]), R);
    assert.deepEqual([a, b], before);
  });
});

describe('carries (generator 2.7): by duration as 2.8 duration sets; by distance as duration sets of mid(m) x pace', () => {
  test('a carry by duration (weight_duration) 3 x 30 s, rest 90: 45 a set -> 60 + 135 + 180 = 375, with or without a pace', () => {
    for (const [label, rules] of [['defaults', R], ['no pace', NO_PACE], ['1.5 s/m', paced(1.5)]]) {
      assert.equal(workSec(CARRY_FOR_TIME(), rules), 45, label);
      assert.equal(singleSec(CARRY_FOR_TIME(), rules), 375, label);
    }
  });

  test('a unilateral carry by duration (3 x 30 s a side) counts both sides without the switch allowance -> 75 a set, 465', () => {
    assert.equal(workSec(CARRY_FOR_TIME({ unilateral: true }), R), 75);
    assert.equal(singleSec(CARRY_FOR_TIME({ unilateral: true }), R), 465);
    assert.equal(singleSec(CARRY_FOR_TIME({ unilateral: true }), makeRules({ 'time.unilateralSwitchSec': 20 })), 465);
  });

  test("farmer's walk 3 x 40 m, rest 90, medium setup, at 1 s/m: 40 x 1 + 15 = 55 a set -> 90 + 165 + 180 = 435", () => {
    assert.equal(workSec(FARMERS_WALK(), P1), 55);
    assert.equal(singleSec(FARMERS_WALK(), P1), 435);
  });

  test('a distance range is timed at its middle: 30-50 m as 40 m', () => {
    assert.equal(workSec(FARMERS_WALK({ metres: [30, 50] }), P1), 55);
    assert.equal(singleSec(FARMERS_WALK({ metres: [30, 50] }), P1), 435);
  });

  test('a unilateral suitcase carry 3 x 20 m a side: 20 x 1 x 2 + 15 = 55 a set, no switch allowance -> 60 + 165 + 180 = 405', () => {
    assert.equal(workSec(SUITCASE_CARRY(), P1), 55);
    assert.equal(singleSec(SUITCASE_CARRY(), P1), 405);
    const slowSwitch = paced(1, { 'time.unilateralSwitchSec': 20 });
    assert.equal(workSec(SUITCASE_CARRY(), slowSwitch), 55);
    assert.equal(singleSec(SUITCASE_CARRY(), slowSwitch), 405);
  });

  test('the pace, the set overhead and the transition come from the rules file', () => {
    assert.equal(workSec(FARMERS_WALK(), paced(1.5)), 75);
    assert.equal(singleSec(FARMERS_WALK(), paced(1.5)), 495);
    assert.equal(workSec(SUITCASE_CARRY(), paced(1.5)), 75);
    assert.equal(singleSec(SUITCASE_CARRY(), paced(1.5)), 465);
    assert.equal(workSec(FARMERS_WALK(), paced(1, { 'time.setOverheadSec': 20 })), 60);
    assert.equal(singleSec(FARMERS_WALK(), paced(1, { 'time.setOverheadSec': 20 })), 450);
    assert.equal(singleSec(FARMERS_WALK(), paced(1, { 'time.transitionSec': { low: 30, medium: 45, high: 60 } })), 390);
  });

  test('another carry set adds its work and one rest (R-06-079): + 55 + 90; 10 m more on each of 3 sets adds 30 s at 1 s/m', () => {
    assert.equal(singleSec(FARMERS_WALK({ sets: 4 }), P1), 580);
    assert.equal(singleSec(FARMERS_WALK({ sets: 4 }), P1) - singleSec(FARMERS_WALK(), P1), 55 + 90);
    assert.equal(singleSec(FARMERS_WALK({ metres: [50, 50] }), P1), 465);
  });

  test('sessions holding a carry: bench, row and the walk -> 300 + 537 + 477 + 435 = 1,749; with the carry by duration -> 1,689', () => {
    assert.equal(sessionSec(session('A', [BENCH(), CS_ROW(), FARMERS_WALK()]), P1), 1749);
    assert.equal(sessionSec(session('A', [BENCH(), CS_ROW(), CARRY_FOR_TIME()]), R), 1689);
    assert.equal(sessionSec(session('A', [BENCH(), CS_ROW(), CARRY_FOR_TIME()]), NO_PACE), 1689);
  });

  test("a carry in a superset: bench + walk, R = snap(max(60, 150 - (55 + 15), 90 - (39 + 15))) = 80 -> 697; laid out the same", () => {
    assert.deepEqual(pairOf(BENCH(), FARMERS_WALK(), P1), { sec: 697, roundRestSec: 80 });
    assert.deepEqual(pairOf(FARMERS_WALK(), BENCH(), P1), { sec: 697, roundRestSec: 80 });
    assert.deepEqual(pairOf(BENCH({ rest: 0 }), FARMERS_WALK({ rest: 80 }), P1), { sec: 697, roundRestSec: 80 });
    assert.equal(sessionSec(session('A', [BENCH({ group: 0 }), FARMERS_WALK({ group: 0 })]), P1), 997);
  });

  test("the partner's longer carry counts as rest: at 1.5 s/m the walk works 75 s, R = max(60, 150 - 90, 90 - 54) = 60 -> 717", () => {
    assert.deepEqual(pairOf(BENCH(), FARMERS_WALK(), paced(1.5)), { sec: 717, roundRestSec: 60 });
  });

  test('generator 6.6: Farmers Walk (a toy carry by distance, setup low) 3 x 40 m, rest 90, at the default 1 s/m -> 60 + 3 x 55 + 2 x 90 = 405', () => {
    assert.equal(workSec(FARMERS_WALK({ setup: 'low' }), R), 55);
    assert.equal(singleSec(FARMERS_WALK({ setup: 'low' }), R), 405);
  });

  test('under the default rules (6b time.carrySecPerMetre 1), 3 x 20-30 m, setup low, rest 90: 25 x 1 + 15 = 40 a set -> 60 + 3 x 40 + 2 x 90 = 360', () => {
    const walk = (o = {}) => carry({ setup: 'low', metres: [20, 30], ...o });
    assert.equal(workSec(walk(), R), 40);
    assert.equal(singleSec(walk(), R), 360);
    assert.equal(sessionSec(session('A', [BENCH(), CS_ROW(), walk()]), R), 300 + 537 + 477 + 360);
    // In a pair with bench: R = snap(max(60, 150 - (40 + 15), 90 - (39 + 15))) = 95; 120 + 60 + 3 x 54 + 3 x 40 + 2 x 95.
    assert.deepEqual(pairOf(BENCH(), walk(), R), { sec: 652, roundRestSec: 95 });
    assert.deepEqual(pairOf(walk(), BENCH(), R), { sec: 652, roundRestSec: 95 });
    assert.equal(sessionSec(session('A', [BENCH({ group: 0 }), walk({ group: 0 })]), R), 300 + 652);
  });

  test('the default rules time every carry by distance above at 1 s/m, wherever it is timed; another pace changes the work exactly', () => {
    const atDefaults = [
      ['workSec', () => workSec(FARMERS_WALK(), R), 55],
      ['singleSec', () => singleSec(FARMERS_WALK(), R), 435],
      ['singleSec, unilateral', () => singleSec(SUITCASE_CARRY(), R), 405],
      ['pairSec', () => pairOf(BENCH(), FARMERS_WALK(), R), { sec: 697, roundRestSec: 80 }],
      ['pairSec, the carry passed first', () => pairOf(FARMERS_WALK(), BENCH(), R), { sec: 697, roundRestSec: 80 }],
      ['sessionSec', () => sessionSec(session('A', [BENCH(), CS_ROW(), FARMERS_WALK()]), R), 1749],
      ['sessionSec, paired', () => sessionSec(session('A', [BENCH({ group: 0 }), FARMERS_WALK({ group: 0 })]), R), 997],
    ];
    for (const [label, call, expected] of atDefaults) assert.deepEqual(call(), expected, label);
    for (const pace of [0.5, 1, 1.5, 2, 2.5, 3]) {
      const rules = paced(pace);
      const work = 40 * pace + 15;
      const label = `${pace} s/m`;
      assert.equal(workSec(FARMERS_WALK(), rules), work, label);
      assert.equal(singleSec(FARMERS_WALK(), rules), 90 + 3 * work + 2 * 90, label);
      assert.equal(sessionSec(session('A', [BENCH(), CS_ROW(), FARMERS_WALK()]), rules), 300 + 537 + 477 + 90 + 3 * work + 2 * 90, label);
    }
  });
});

describe('an alternating carry by distance (6a, a walking lunge): mid(metres) x time.alternatingSecPerMetre + 15, sides 1', () => {
  const straight = (setup, sets, rest, fields) => ({ setup, workingSets: sets, warmupSets: 0, restSeconds: rest, ...fields });
  const rows = (distances) => distances.map((m) => ({ type: 'normal', repRange: null, distanceM: [m, m] }));

  test('generator 6.6: Walking Lunge (Dumbbell) 3 x 15 m, rest 90, setup low, at 3 s/m: 15 x 3 + 15 = 60 a set -> 60 + 3 x 60 + 2 x 90 = 420', () => {
    assert.equal(workSec(WALKING_LUNGE(), R), 60);
    assert.equal(singleSec(WALKING_LUNGE(), R), 420);
  });

  test('8.1 change 135: a 15 m set works 60 s where the walking pace gives 30 s; a 30 m set 105 s where it gives 45 s', () => {
    assert.equal(workSec(WALKING_LUNGE({ alternating: false }), R), 30);
    assert.equal(workSec(WALKING_LUNGE({ metres: [30, 30] }), R), 105);
    assert.equal(workSec(WALKING_LUNGE({ metres: [30, 30], alternating: false }), R), 45);
    assert.equal(singleSec(WALKING_LUNGE({ metres: [30, 30] }), R), 60 + 3 * 105 + 2 * 90);
  });

  test('alternating false, or absent, is the walking pace: 3 x 15 m, setup low -> 30 a set, 60 + 90 + 180 = 330', () => {
    assert.equal(singleSec(WALKING_LUNGE({ alternating: false }), R), 330);
    const absent = carry({ setup: 'low', metres: [15, 15] });
    assert.equal(Object.hasOwn(absent, 'alternating'), false);
    assert.equal(singleSec(absent, R), 330);
  });

  test('ranges as elsewhere: 10-20 m as 15 m -> 60; 12-15 m as 13.5 m -> 55.5; [lo, hi] and a number as {start, end}', () => {
    assert.equal(workSec(WALKING_LUNGE({ metres: [10, 20] }), R), 60);
    assert.equal(singleSec(WALKING_LUNGE({ metres: [10, 20] }), R), 420);
    assert.equal(workSec(WALKING_LUNGE({ metres: [12, 15] }), R), 55.5);
    assert.equal(singleSec(WALKING_LUNGE({ metres: [12, 15] }), R), 60 + 3 * 55.5 + 2 * 90);
    assert.equal(singleSec(straight('low', 3, 90, { distanceM: [15, 15], alternating: true }), R), 420);
    assert.equal(workSec(straight('low', 3, 90, { distanceM: 15, alternating: true }), R), 60);
    assert.equal(singleSec(straight('low', 3, 90, { distanceM: 15, alternating: true }), R), 420);
  });

  test('given by its sets, each set at its own distance and the alternating pace: 10, 15, 20 m -> 45 + 60 + 75; a warm-up set adds 90', () => {
    const bySets = { setup: 'low', restSeconds: 90, alternating: true, sets: rows([10, 15, 20]) };
    assert.equal(workSec(bySets, R), 45);
    assert.equal(singleSec(bySets, R), 60 + 45 + 60 + 75 + 2 * 90);
    const warmed = { ...bySets, sets: [{ type: 'warmup', repRange: null, distanceM: [10, 10] }, ...bySets.sets] };
    assert.equal(singleSec(warmed, R), 510);
  });

  test('another set adds its work and one rest (R-06-079): 4 x 15 m -> 420 + 60 + 90 = 570', () => {
    assert.equal(singleSec(WALKING_LUNGE({ sets: 4 }), R), 570);
  });

  test('alternating changes only sets timed by distance: reps, holds and a carry by duration time as before', () => {
    assert.equal(workSec({ ...BENCH(), alternating: true }, R), 39);
    assert.equal(singleSec({ ...BENCH(), alternating: true }, R), 537);
    assert.equal(singleSec({ ...PLANK(), alternating: true }, R), 337.5);
    assert.equal(singleSec(CARRY_FOR_TIME({ alternating: true }), R), 375);
    assert.equal(workSec(straight('low', 3, 60, { repRange: [10, 15], distanceM: [15, 15], alternating: true }), R), 52.5);
    for (const [label, rules] of [['no alternating pace', NO_ALTERNATING_PACE], ['alternating pace 5', alternatingAt(5)]]) {
      assert.equal(singleSec({ ...BENCH(), alternating: true }, rules), 537, label);
      assert.equal(singleSec(CARRY_FOR_TIME({ alternating: true }), rules), 375, label);
    }
  });

  test('one side and no switch allowance: time.unilateralSwitchSec and time.secPerRep leave it at 420', () => {
    assert.equal(singleSec(WALKING_LUNGE(), makeRules({ 'time.unilateralSwitchSec': 20 })), 420);
    assert.equal(singleSec(WALKING_LUNGE(), makeRules({ 'time.secPerRep': 4 })), 420);
  });

  test('the pace comes from the rules file, separately from the walking pace', () => {
    assert.equal(workSec(WALKING_LUNGE(), alternatingAt(2.5)), 52.5);
    assert.equal(singleSec(WALKING_LUNGE(), alternatingAt(2.5)), 397.5);
    assert.equal(singleSec(WALKING_LUNGE(), alternatingAt(2)), 375);
    assert.equal(singleSec(WALKING_LUNGE(), paced(1.5)), 420);
    assert.equal(singleSec(FARMERS_WALK(), alternatingAt(2)), 435);
    assert.equal(singleSec(WALKING_LUNGE({ alternating: false }), alternatingAt(2)), 330);
    assert.equal(workSec(WALKING_LUNGE(), alternatingAt(3, { 'time.setOverheadSec': 20 })), 65);
    assert.equal(singleSec(WALKING_LUNGE(), alternatingAt(3, { 'time.transitionSec': { low: 30, medium: 45, high: 60 } })), 390);
    for (let pace = 0; pace <= 4; pace += 0.5) {
      const work = 15 * pace + 15;
      assert.equal(workSec(WALKING_LUNGE(), alternatingAt(pace)), work, `${pace} s/m`);
      assert.equal(singleSec(WALKING_LUNGE(), alternatingAt(pace)), 60 + 3 * work + 2 * 90, `${pace} s/m`);
    }
  });

  test('sessions: bench, row and the lunge -> 300 + 537 + 477 + 420 = 1,734; bench, lunge and the walk, each at its pace -> 1,692', () => {
    assert.equal(sessionSec(session('A', [BENCH(), CS_ROW(), WALKING_LUNGE()]), R), 1734);
    assert.equal(sessionSec(session('A', [BENCH(), WALKING_LUNGE(), FARMERS_WALK()]), R), 300 + 537 + 420 + 435);
  });

  test('in a superset: bench + lunge, R = snap(max(60, 150 - (60 + 15), 90 - (39 + 15))) = 75 -> 672; laid out the same', () => {
    // 120 + 60 + 3 x (39 + 15) + 3 x 60 + 2 x 75 = 672.
    assert.deepEqual(pairOf(BENCH(), WALKING_LUNGE()), { sec: 672, roundRestSec: 75 });
    assert.deepEqual(pairOf(WALKING_LUNGE(), BENCH()), { sec: 672, roundRestSec: 75 });
    assert.deepEqual(pairOf(BENCH({ rest: 0 }), WALKING_LUNGE({ rest: 75 })), { sec: 672, roundRestSec: 75 });
    assert.equal(sessionSec(session('A', [BENCH({ group: 0 }), WALKING_LUNGE({ group: 0 })]), R), 972);
  });

  test("the partner's work in the round rest is the lunge's own: at the walking pace R would be snap(150 - 45) = 105 -> 642", () => {
    // 120 + 60 + 3 x (39 + 15) + 3 x 30 + 2 x 105 = 642.
    assert.deepEqual(pairOf(BENCH(), WALKING_LUNGE({ alternating: false })), { sec: 642, roundRestSec: 105 });
  });

  test('the rules need only the pace they time with: no alternating pace still times the walk, no walking pace the lunge', () => {
    assert.equal(singleSec(FARMERS_WALK(), NO_ALTERNATING_PACE), 435);
    assert.equal(singleSec(SUITCASE_CARRY(), NO_ALTERNATING_PACE), 405);
    assert.equal(sessionSec(session('A', [BENCH(), FARMERS_WALK()]), NO_ALTERNATING_PACE), 300 + 537 + 435);
    assert.equal(singleSec(WALKING_LUNGE(), NO_PACE), 420);
    assert.deepEqual(pairOf(BENCH(), WALKING_LUNGE(), NO_PACE), { sec: 672, roundRestSec: 75 });
    assert.throws(() => singleSec(FARMERS_WALK(), NO_PACE), PACE_MISSING);
  });

  test('workSec, singleSec, pairSec and sessionSec leave the lunge unchanged', () => {
    const x = WALKING_LUNGE();
    const before = structuredClone(x);
    workSec(x, R);
    singleSec(x, R);
    pairSec(BENCH(), x, R);
    sessionSec(session('A', [x]), R);
    assert.deepEqual(x, before);
  });
});

describe('loggedMinutes: end - start in minutes; null when either is missing or does not parse, or the end is before the start', () => {
  test('a 47-minute workout', () => {
    assert.equal(loggedMinutes(workout('2026-11-26T18:00:00.000Z', '2026-11-26T18:47:00.000Z')), 47);
  });

  test('seconds count: 47 min 30 s -> 47.5; 30 s -> 0.5', () => {
    assert.equal(loggedMinutes(workout('2026-11-26T18:00:00.000Z', '2026-11-26T18:47:30.000Z')), 47.5);
    assert.equal(loggedMinutes(workout('2026-11-26T18:00:00.000Z', '2026-11-26T18:00:30.000Z')), 0.5);
  });

  test('across midnight UTC: 23:30 to 00:45 -> 75', () => {
    assert.equal(loggedMinutes(workout('2026-11-26T23:30:00.000Z', '2026-11-27T00:45:00.000Z')), 75);
  });

  test('a timer left running for six hours -> 360', () => {
    assert.equal(loggedMinutes(workout('2026-11-26T10:00:00.000Z', '2026-11-26T16:00:00.000Z')), 360);
  });

  test('start equal to end -> 0', () => {
    assert.equal(loggedMinutes(workout('2026-11-26T18:00:00.000Z', '2026-11-26T18:00:00.000Z')), 0);
  });

  test('a missing end, a missing start or both -> null', () => {
    assert.equal(loggedMinutes(workout('2026-11-26T18:00:00.000Z', null)), null);
    assert.equal(loggedMinutes(workout(null, '2026-11-26T18:47:00.000Z')), null);
    assert.equal(loggedMinutes(workout(null, null)), null);
    assert.equal(loggedMinutes({ id: 'w-2', routineId: null, exercises: [] }), null);
    assert.equal(loggedMinutes({ id: 'w-3', routineId: null, startTime: '2026-11-26T18:00:00.000Z', exercises: [] }), null);
  });

  test('a time that does not parse, or names a day that does not exist, -> null', () => {
    for (const bad of ['', 'yesterday', '2026-11-31T18:00:00.000Z', '2026-11-26T25:00:00.000Z', '26/11/2026 18:00']) {
      assert.equal(loggedMinutes(workout(bad, '2026-11-26T18:47:00.000Z')), null, `start ${bad}`);
      assert.equal(loggedMinutes(workout('2026-11-26T18:00:00.000Z', bad)), null, `end ${bad}`);
    }
  });

  test('an end before the start -> null', () => {
    assert.equal(loggedMinutes(workout('2026-11-26T18:47:00.000Z', '2026-11-26T18:00:00.000Z')), null);
    assert.equal(loggedMinutes(workout('2026-11-27T00:00:00.000Z', '2026-11-26T23:59:59.000Z')), null);
  });

  test('instants are compared, never their text: offsets on either time give the elapsed minutes', () => {
    assert.equal(loggedMinutes(workout('2026-11-26T20:00:00+02:00', '2026-11-26T18:47:00.000Z')), 47);
    assert.equal(loggedMinutes(workout('2026-11-26T18:00:00.000Z', '2026-11-26T14:15:00-05:00')), 75);
    assert.equal(loggedMinutes(workout('2026-11-26T18:00:00.000Z', '2026-11-26T19:30:00+02:00')), null);
  });

  test('loggedMinutes never reads the clock and leaves the workout unchanged', () => {
    const w = workout('2026-11-26T18:00:00.000Z', '2026-11-26T18:47:00.000Z');
    const before = structuredClone(w);
    assert.equal(withoutClock(() => loggedMinutes(w)), 47);
    assert.equal(withoutClock(() => loggedMinutes(workout('2026-11-26T18:00:00.000Z', null))), null);
    assert.deepEqual(w, before);
  });
});

describe('failures: INPUT_INVALID for input that cannot be timed; RULES_INVALID for a malformed time constant or rest grid', () => {
  test('budgetSec: a cap that is zero, negative or not a finite number', () => {
    for (const cap of [0, -45, Number.NaN, Number.POSITIVE_INFINITY, '45', null, undefined]) {
      assert.throws(() => budgetSec(cap, R), INPUT_INVALID, String(cap));
    }
  });

  test('snapRest: a rest that is not a finite number', () => {
    for (const sec of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '90', null, undefined]) {
      assert.throws(() => snapRest(sec, R), INPUT_INVALID, String(sec));
    }
  });

  test('a missing or unknown setup class, alone, in a pair and in a session', () => {
    const { setup: _setup, ...noSetup } = BENCH();
    for (const x of [noSetup, BENCH({ setup: 'extreme' }), BENCH({ setup: null })]) {
      assert.throws(() => singleSec(x, R), INPUT_INVALID, String(x.setup));
      assert.throws(() => pairSec(x, CS_ROW(), R), INPUT_INVALID, String(x.setup));
      assert.throws(() => sessionSec(session('A', [x]), R), INPUT_INVALID, String(x.setup));
    }
  });

  test('a malformed range: low above high, negative, not numbers, or missing an end', () => {
    const malformed = [{ start: 10, end: 6 }, { start: -1, end: 5 }, { start: Number.NaN, end: 8 }, { start: '6', end: '10' }, [8], {}];
    for (const repRange of malformed) {
      const x = { ...BENCH(), repRange };
      const label = JSON.stringify(repRange);
      assert.throws(() => workSec(x, R), INPUT_INVALID, label);
      assert.throws(() => singleSec(x, R), INPUT_INVALID, label);
    }
    assert.throws(() => singleSec({ ...PLANK(), durationSec: { start: 45, end: 30 } }, R), INPUT_INVALID);
    assert.throws(() => singleSec(FARMERS_WALK({ metres: [50, 30] }), P1), INPUT_INVALID);
    assert.throws(() => workSec(FARMERS_WALK({ metres: [-10, 40] }), P1), INPUT_INVALID);
  });

  test('an exercise with more than one set, or in a pair, and no rest; a negative rest', () => {
    assert.throws(() => singleSec(BENCH({ rest: null }), R), INPUT_INVALID);
    assert.throws(() => singleSec(BENCH({ rest: undefined }), R), INPUT_INVALID);
    assert.throws(() => singleSec(BENCH({ rest: -30 }), R), INPUT_INVALID);
    assert.throws(() => singleSec(BENCH({ rest: Number.NaN }), R), INPUT_INVALID);
    assert.throws(() => pairSec(CS_ROW({ rest: null }), LATERAL_RAISE(), R), INPUT_INVALID);
    assert.throws(() => pairSec(CS_ROW(), LATERAL_RAISE({ sets: 1, rest: null }), R), INPUT_INVALID);
    assert.throws(() => sessionSec(session('A', [BENCH({ rest: null })]), R), INPUT_INVALID);
  });

  test('an exercise with neither workingSets nor a list of sets', () => {
    const { workingSets: _workingSets, sets: _sets, ...bare } = BENCH();
    assert.throws(() => singleSec(bare, R), INPUT_INVALID);
    assert.throws(() => sessionSec(session('A', [bare]), R), INPUT_INVALID);
  });

  test('a set count that is not a whole number, 0 or more', () => {
    for (const n of [-1, 2.5, '3', Number.NaN]) {
      assert.throws(() => singleSec({ ...BENCH(), workingSets: n }, R), INPUT_INVALID, `workingSets ${n}`);
      assert.throws(() => singleSec({ ...BENCH(), warmupSets: n }, R), INPUT_INVALID, `warmupSets ${n}`);
    }
  });

  test('a described ramp-set count that is not a whole number, 0 or more, alone, in a pair, in a session and by its sets', () => {
    const { workingSets: _workingSets, warmupSets: _warmupSets, ...bySets } = BENCH();
    for (const n of [-1, 2.5, '2', Number.NaN, Number.POSITIVE_INFINITY, true]) {
      const label = `describedWarmupSets ${String(n)}`;
      assert.throws(() => singleSec({ ...BENCH(), describedWarmupSets: n }, R), INPUT_INVALID, label);
      assert.throws(() => singleSec({ ...bySets, describedWarmupSets: n }, R), INPUT_INVALID, label);
      assert.throws(() => pairSec({ ...CS_ROW(), describedWarmupSets: n }, LATERAL_RAISE(), R), INPUT_INVALID, label);
      assert.throws(() => sessionSec(session('A', [{ ...BENCH(), describedWarmupSets: n }]), R), INPUT_INVALID, label);
    }
  });

  test('an exercise with no rep range, duration or distance to time', () => {
    const x = { setup: 'low', workingSets: 3, warmupSets: 0, restSeconds: 90 };
    assert.throws(() => workSec(x, R), INPUT_INVALID);
    assert.throws(() => singleSec(x, R), INPUT_INVALID);
  });

  test('sessionSec: a session that is not an object or has no list of exercises', () => {
    assert.throws(() => sessionSec({ key: 'A' }, R), INPUT_INVALID);
    assert.throws(() => sessionSec({ key: 'A', exercises: {} }, R), INPUT_INVALID);
    assert.throws(() => sessionSec(null, R), INPUT_INVALID);
  });

  test('RULES_INVALID (details.key rest.grid) when rest.grid holds no value at or below its max, wherever a rest is snapped', () => {
    const gridInvalid = rulesInvalidAt('rest.grid');
    for (const grid of [{ segments: [[310, 400, 10]], max: 300 }, { segments: [], max: 300 }]) {
      const rules = makeRules({ 'rest.grid': grid });
      const label = JSON.stringify(grid);
      assert.throws(() => snapRest(90, rules), gridInvalid, label);
      assert.throws(() => pairSec(CS_ROW(), LATERAL_RAISE(), rules), gridInvalid, label);
      const paired = session('A', [CS_ROW({ group: 0 }), LATERAL_RAISE({ group: 0 })]);
      assert.throws(() => sessionSec(paired, rules), gridInvalid, label);
    }
  });

  test('RULES_INVALID naming the key for a time constant that is not a number 0 or more in steps of 0.5', () => {
    const bad = [15.25, -15, Number.NaN, '15', null];
    const where = [
      ['time.setOverheadSec', () => BENCH(), (x, rules) => workSec(x, rules)],
      ['time.secPerRep', () => BENCH(), (x, rules) => workSec(x, rules)],
      ['time.unilateralSwitchSec', () => BSS(), (x, rules) => workSec(x, rules)],
      ['time.warmupSetSec', () => BENCH({ warmups: 2 }), (x, rules) => singleSec(x, rules)],
      ['time.generalWarmupSec', () => BENCH(), (x, rules) => sessionSec(session('A', [x]), rules)],
      ['time.changeoverSec', () => CS_ROW(), (x, rules) => pairSec(x, LATERAL_RAISE(), rules)],
      ['superset.minRoundRestSec', () => CS_ROW(), (x, rules) => pairSec(x, LATERAL_RAISE(), rules)],
      [CARRY_PACE_KEY, () => FARMERS_WALK(), (x, rules) => workSec(x, rules)],
      [ALTERNATING_PACE_KEY, () => WALKING_LUNGE(), (x, rules) => workSec(x, rules)],
    ];
    for (const [key, make, call] of where) {
      for (const value of bad) {
        const rules = makeRules({ [key]: value });
        assert.throws(() => call(make(), rules), rulesInvalidAt(key), `${key} ${String(value)}`);
      }
    }
    for (const value of bad) {
      const rules = makeRules({ 'time.transitionSec': { low: 60, medium: 90, high: value } });
      assert.throws(() => singleSec(BENCH(), rules), rulesInvalidAt('time.transitionSec'), `time.transitionSec.high ${String(value)}`);
    }
  });

  test('a half-second constant is exact and accepted: time.setOverheadSec 15.5 -> 39.5 a bench set, time.carrySecPerMetre 1.5', () => {
    assert.equal(workSec(BENCH(), makeRules({ 'time.setOverheadSec': 15.5 })), 39.5);
    assert.equal(singleSec(BENCH(), makeRules({ 'time.setOverheadSec': 15.5 })), 538.5);
    assert.equal(workSec(FARMERS_WALK(), paced(1.5)), 75);
  });

  test('RULES_INVALID naming the pace key when the rules hold no pace: no default is filled in (generator 4.1, DESIGN.md 4.8)', () => {
    const calls = [
      ['workSec', () => workSec(FARMERS_WALK(), NO_PACE)],
      ['singleSec', () => singleSec(FARMERS_WALK(), NO_PACE)],
      ['singleSec, unilateral', () => singleSec(SUITCASE_CARRY(), NO_PACE)],
      ['pairSec', () => pairSec(BENCH(), FARMERS_WALK(), NO_PACE)],
      ['sessionSec', () => sessionSec(session('A', [BENCH(), CS_ROW(), FARMERS_WALK()]), NO_PACE)],
      ['sessionSec, paired', () => sessionSec(session('A', [BENCH({ group: 0 }), FARMERS_WALK({ group: 0 })]), NO_PACE)],
    ];
    for (const [label, call] of calls) assert.throws(call, PACE_MISSING, label);
    assert.equal(singleSec(BENCH(), NO_PACE), 537);
    assert.equal(singleSec(PLANK(), NO_PACE), 337.5);
    assert.equal(sessionSec(session('A', [BENCH({ group: 0 }), CS_ROW({ group: 0 })]), NO_PACE), 949);
  });

  test('INPUT_INVALID for an exercise both alternating and unilateral, wherever it is timed (DESIGN.md 4.10)', () => {
    const both = [WALKING_LUNGE({ unilateral: true }), { ...BSS(), alternating: true }, CARRY_FOR_TIME({ unilateral: true, alternating: true })];
    for (const x of both) {
      const label = JSON.stringify(x.templateType);
      assert.throws(() => workSec(x, R), INPUT_INVALID, label);
      assert.throws(() => singleSec(x, R), INPUT_INVALID, label);
      assert.throws(() => pairSec(BENCH(), x, R), INPUT_INVALID, label);
      assert.throws(() => sessionSec(session('A', [x]), R), INPUT_INVALID, label);
      assert.throws(() => sessionSec(session('A', [BENCH({ group: 0 }), { ...x, supersetGroup: 0 }]), R), INPUT_INVALID, label);
    }
    assert.equal(singleSec(WALKING_LUNGE({ unilateral: true, alternating: false }), R), 60 + 3 * (15 * 2 + 15) + 2 * 90);
  });

  test('INPUT_INVALID for an alternating that is not true or false, on any exercise (absent means false)', () => {
    for (const value of ['true', 1, 0, null, {}, []]) {
      const label = JSON.stringify(value);
      const lunge = WALKING_LUNGE({ alternating: value });
      assert.throws(() => workSec(lunge, R), INPUT_INVALID, label);
      assert.throws(() => singleSec(lunge, R), INPUT_INVALID, label);
      assert.throws(() => pairSec(BENCH(), lunge, R), INPUT_INVALID, label);
      assert.throws(() => sessionSec(session('A', [lunge]), R), INPUT_INVALID, label);
      assert.throws(() => singleSec({ ...BENCH(), alternating: value }, R), INPUT_INVALID, label);
    }
  });

  test('a bad alternating pace fails only the alternating carry, naming its key', () => {
    for (const value of [3.25, -3, Number.NaN, '3', null]) {
      const rules = alternatingAt(value);
      const label = String(value);
      const atKey = rulesInvalidAt(ALTERNATING_PACE_KEY);
      assert.throws(() => singleSec(WALKING_LUNGE(), rules), atKey, label);
      assert.throws(() => pairSec(BENCH(), WALKING_LUNGE(), rules), atKey, label);
      assert.throws(() => sessionSec(session('A', [BENCH(), WALKING_LUNGE()]), rules), atKey, label);
      assert.equal(singleSec(FARMERS_WALK(), rules), 435, label);
      assert.equal(singleSec(WALKING_LUNGE({ alternating: false }), rules), 330, label);
    }
  });

  test('RULES_INVALID naming the alternating pace when the rules hold none: no default is filled in (DESIGN.md 4.8)', () => {
    const calls = [
      ['workSec', () => workSec(WALKING_LUNGE(), NO_ALTERNATING_PACE)],
      ['singleSec', () => singleSec(WALKING_LUNGE(), NO_ALTERNATING_PACE)],
      ['pairSec', () => pairSec(BENCH(), WALKING_LUNGE(), NO_ALTERNATING_PACE)],
      ['pairSec, the lunge passed first', () => pairSec(WALKING_LUNGE(), BENCH(), NO_ALTERNATING_PACE)],
      ['sessionSec', () => sessionSec(session('A', [BENCH(), WALKING_LUNGE()]), NO_ALTERNATING_PACE)],
      ['sessionSec, paired', () => sessionSec(session('A', [BENCH({ group: 0 }), WALKING_LUNGE({ group: 0 })]), NO_ALTERNATING_PACE)],
    ];
    for (const [label, call] of calls) assert.throws(call, ALTERNATING_PACE_MISSING, label);
  });
});

// D-081 (Stage 6 P6L-01): under the health flag every routine note says "Cool-down: 5 min easy.", and every session
// estimate counts it once, at time.cooldownSec, like the general warm-up; a session without one counts none. Expected
// seconds by hand from generator.md 6.6 (straight 2,110.5, mode 1 1,580.5) plus 300.
describe('the cool-down the routine note prescribes (TimedSession.cooldown, D-081) counts once in the session', () => {
  const straight66 = () => session('A', [BENCH(), CS_ROW(), LATERAL_RAISE(), CURL()]);
  const paired66 = () => session('A', [BENCH({ group: 0 }), CS_ROW({ group: 0 }), LATERAL_RAISE({ group: 1 }), CURL({ group: 1 })]);
  const flagged = (s) => ({ ...s, cooldown: true });
  const COOLDOWN_KEY = 'time.cooldownSec';

  test('the rules fixture and the shipped rules file hold 300 s, an engineering key in seconds; the shipped one is sourced', () => {
    assert.equal(R.get(COOLDOWN_KEY), 300);
    const shipped = JSON.parse(readFileSync(path.join(HERE, '..', '..', 'data', 'rules.json'), 'utf8')).parameters[COOLDOWN_KEY];
    assert.equal(shipped.value, 300);
    for (const record of [shipped, R.meta(COOLDOWN_KEY)]) {
      assert.equal(record.unit, 's');
      assert.equal(record.kind, 'engineering');
      assert.equal(record.confidence, null);
    }
    assert.deepEqual(shipped.sources, ['SRC-izquierdo-2025#3'], 'the statement that advises a warm-up and a cool-down');
  });

  test('a flagged session adds 300 s to the estimate; the same session without the flag adds none', () => {
    assert.equal(sessionSec(flagged(straight66()), R), 2410.5);
    assert.equal(sessionSec(straight66(), R), 2110.5);
    assert.equal(sessionSec({ ...straight66(), cooldown: false }, R), 2110.5);
    assert.equal(sessionSec({ ...straight66(), cooldown: null }, R), 2110.5);
    assert.equal(sessionSec(flagged(paired66()), R), 1880.5);
    assert.equal(sessionSec(paired66(), R), 1580.5);
  });

  test('it is counted once per session, whatever the session holds: an empty one is the warm-up and the cool-down', () => {
    assert.equal(sessionSec(flagged(session('A', [])), R), 600);
    assert.equal(sessionSec(flagged(session('A', [BENCH()])), R) - sessionSec(session('A', [BENCH()]), R), 300);
    assert.equal(sessionSec(flagged(gen69A(4, 3, 3)), R) - sessionSec(gen69A(4, 3, 3), R), 300);
  });

  test('the cool-down comes from the rules file and adds exactly its value (600 s, 60 s)', () => {
    assert.equal(sessionSec(flagged(straight66()), makeRules({ [COOLDOWN_KEY]: 600 })), 2710.5);
    assert.equal(sessionSec(flagged(straight66()), makeRules({ [COOLDOWN_KEY]: 60 })), 2170.5);
    assert.equal(sessionSec(straight66(), makeRules({ [COOLDOWN_KEY]: 600 })), 2110.5, 'unread without the flag');
  });

  test('P6L-01: a session that fits a 60-minute cap\'s 57-minute budget without the cool-down can pass it with the cool-down', () => {
    // 300 + leg press 4 x 8-12 (720) + bench 4 (690) + row 4 (690) + seated leg curl 3 x 10-15 (427.5) + cable row 2 (330).
    const budget = budgetSec(60, R);
    const s = session('A', [LEG_PRESS(4), BENCH_DB(4), CS_ROW_DB(4), LEG_CURL_SEATED(3), CABLE_ROW(2)]);
    assert.equal(budget, 3420);
    assert.equal(sessionSec(s, R), 3157.5, 'fits the budget without the cool-down');
    assert.equal(sessionSec(flagged(s), R), 3457.5, 'the cool-down the note prescribes takes it past the budget');
  });

  test('INPUT_INVALID for a cooldown that is not true, false or null', () => {
    for (const value of ['yes', 1, 0, {}, [], 'true']) {
      assert.throws(() => sessionSec({ ...straight66(), cooldown: value }, R), INPUT_INVALID, JSON.stringify(value));
    }
  });

  test('RULES_INVALID naming time.cooldownSec for a flagged session when the rules hold none or a malformed value; other sessions unaffected', () => {
    const none = makeRules({}, { omit: [COOLDOWN_KEY] });
    assert.throws(() => sessionSec(flagged(straight66()), none), rulesInvalidAt(COOLDOWN_KEY, /time\.cooldownSec/));
    assert.equal(sessionSec(straight66(), none), 2110.5);
    for (const value of [300.25, -300, Number.NaN, '300', null]) {
      const rules = makeRules({ [COOLDOWN_KEY]: value });
      assert.throws(() => sessionSec(flagged(straight66()), rules), rulesInvalidAt(COOLDOWN_KEY), String(value));
      assert.equal(sessionSec(straight66(), rules), 2110.5, String(value));
    }
  });
});
