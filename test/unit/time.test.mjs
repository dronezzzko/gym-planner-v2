// Unit tests for engine/plan/time.mjs (DESIGN.md 4.10 and 8.3; generator.md 2.8, 2.10, 6.6, 6.9 and test list items 7
// and 8; REQUIREMENTS R-06-028 and R-06-078 to R-06-082). Every expected value comes from the design's worked examples
// or from hand calculation with the formulas of generator.md 2.8, never from running the implementation.
//
// The design names TimedExercise and TimedSession without defining them. They are read here as the baseline-plan
// exercise and session of generator.md 4.2 (workingSets, warmupSets, repRange, backoff, durationSec, restSeconds,
// supersetGroup, and sets listing warm-ups first) plus the two entry fields the model needs: setup (low, medium, high,
// the keys of time.transitionSec) and unilateral. A paired exercise carries its own prescribed rest, as generator.md
// 6.6 computes pairs, or, laid out as the plan stores the pair (generator.md 2.10), rest 0 on the first member and the
// round rest on the other; the two members of a pair share a supersetGroup. Only exercise(), carry(), session() and
// workout() below build these shapes. Input that cannot be timed throws an EngineError with code INPUT_INVALID, and a rest grid
// with nothing to snap to RULES_INVALID (DESIGN.md section 4 and 4.11 fail closed; section 5.1).
//
// Loaded carries (generator.md 2.7: a distance or a duration per set, no reps, rest 90) are timed by generator.md 2.8. A
// carry by duration (weight_duration) holds seconds and is timed by the duration line. A carry by distance
// (short_distance_weight, `distanceM`) is timed as a duration set of mid(metres) x time.carrySecPerMetre seconds
// (CARRY_PACE_KEY; DESIGN.md 6b, default 1 s per metre; 4.10, 8.3), so the default rules time it. Rules without that
// key make a carry by distance fail closed with RULES_INVALID naming the key: no key is filled with a default
// (DESIGN.md 4.8), and the time constants change only through the rules file (8.3).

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

const R = makeRules();
const P1 = paced(1);
const NO_PACE = makeRules({}, { omit: [CARRY_PACE_KEY] });
const INPUT_INVALID = { name: 'EngineError', code: 'INPUT_INVALID' };
const RULES_INVALID = { name: 'EngineError', code: 'RULES_INVALID' };
const PACE_MISSING = { ...RULES_INVALID, message: new RegExp(CARRY_PACE_KEY.replaceAll('.', '\\.')) };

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

function carry({ setup, sets = 3, metres = null, seconds = null, rest = 90, unilateral = false, group = null }) {
  const measure = () => (metres ? { distanceM: span(metres) } : { durationSec: span(seconds) });
  return {
    templateType: metres ? 'short_distance_weight' : 'weight_duration',
    setup,
    unilateral,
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
  assert.deepEqual(R.get('time.margin'), { minMinutes: 3, pct: 5 });
  assert.equal(R.get('superset.minRoundRestSec'), 60);
  assert.deepEqual(R.get('rest.grid'), { segments: [[0, 0, 0], [5, 120, 5], [135, 300, 15]], max: 300 });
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

describe('loggedMinutes: end - start in minutes, null when either is missing', () => {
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

  test('loggedMinutes never reads the clock and leaves the workout unchanged', () => {
    const w = workout('2026-11-26T18:00:00.000Z', '2026-11-26T18:47:00.000Z');
    const before = structuredClone(w);
    assert.equal(withoutClock(() => loggedMinutes(w)), 47);
    assert.equal(withoutClock(() => loggedMinutes(workout('2026-11-26T18:00:00.000Z', null))), null);
    assert.deepEqual(w, before);
  });
});

describe('failures: INPUT_INVALID for input that cannot be timed, RULES_INVALID for a rest grid with nothing to snap to', () => {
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

  test('RULES_INVALID when rest.grid holds no value at or below its max, wherever a rest is snapped', () => {
    for (const grid of [{ segments: [[310, 400, 10]], max: 300 }, { segments: [], max: 300 }]) {
      const rules = makeRules({ 'rest.grid': grid });
      const label = JSON.stringify(grid);
      assert.throws(() => snapRest(90, rules), RULES_INVALID, label);
      assert.throws(() => pairSec(CS_ROW(), LATERAL_RAISE(), rules), RULES_INVALID, label);
      const paired = session('A', [CS_ROW({ group: 0 }), LATERAL_RAISE({ group: 0 })]);
      assert.throws(() => sessionSec(paired, rules), RULES_INVALID, label);
    }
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
});
