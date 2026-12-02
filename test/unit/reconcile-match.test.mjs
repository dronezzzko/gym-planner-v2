/**
 * Matching performed work to planned slots (DESIGN.md 4.13 `matchWorkout`; the reconciliation design 2.3.3, 7 item 8,
 * E1, E7 pass 1 and E12; R-09-012, R-09-013), and the version a NEW workout is matched against through `reconcile`
 * (`PLAN_VERSION_MISSING`), with the ledger entry the run commits (`matchedVersion`, 2.3.2) read from `rebase`'s plan.
 *
 * `matchWorkout`'s `version` is read as the plan of the version in force at the workout's start (DESIGN.md 6c), and
 * its `ctx` as `{rules, runId}`. Exposures follow schemas/plan.schema.json $defs/exposure; slot keys are the exposure
 * unit and tracks the progression unit (DESIGN.md 8.1 change 4).
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { EngineError } from '../../engine/util/errors.mjs';
import {
  R,
  RS_WORKOUT_ID,
  T,
  deepFreeze,
  fixtureF,
  liveEntries,
  readsFor,
  reconcileCtx,
  routineStatesPlan,
  rsWorkout,
  substitutedSlot,
  syncFn,
  versionsOf,
  withNoClock,
  workout,
  workoutCache,
  ws,
  wx,
} from './reconcile-fixtures.test.mjs';

const matchWorkout = (...args) => syncFn('matchWorkout')(...args);
const reconcile = (...args) => syncFn('reconcile')(...args);

const CTX = Object.freeze({ rules: R, runId: 'run-0007' });

function match(w, plan) {
  return matchWorkout(w, plan, CTX);
}

const setsOf = (list) => list.map((s) => [s.type, s.weightKg, s.reps, s.rpe]);

function bySlot(result) {
  return Object.fromEntries(result.exposures.map((e) => [e.slotKey, e]));
}

function sortedSlots(result) {
  return result.exposures.map((e) => e.slotKey).sort();
}

function substitutions(result) {
  return result.substituted.map((s) => [substitutedSlot(s), s.by]);
}

const plan = fixtureF();

const w108 = workout({
  id: 'w-108',
  routineId: null,
  start: '2026-11-27T18:00:00+00:00',
  created: '2026-11-27T19:00:00.000Z',
  exercises: [wx(T.BENCH, [[70, 11], [70, 10], [70, 10]]), wx(T.TRICEPS_PUSHDOWN, [[30, 12], [30, 12], [30, 10]])],
});

const w109 = workout({
  id: 'w-109',
  routineId: 'routine-A',
  start: '2026-11-28T18:00:00+00:00',
  created: '2026-11-28T19:00:00.000Z',
  exercises: [wx(T.BENCH, [[80, 8], [80, 8], [80, 7]]), wx(T.ROW, [[70, 12], [70, 11], [70, 10]]), wx(T.BENCH, [[65, 12], [65, 12], [65, 12]])],
});

const w103 = workout({
  id: 'w-103',
  routineId: 'routine-B',
  start: '2026-11-24T18:15:00+00:00',
  created: '2026-11-24T19:30:00.000Z',
  exercises: [
    wx(T.SQUAT, [ws(60, 5, { type: 'warmup' }), ws(102.5, 8), ws(102.5, 7), ws(102.5, 6)]),
    wx(T.HACK_SQUAT, [[120, 12], [120, 11], [120, 10]]),
    wx(T.RDL, [[90, 10], [90, 9], [90, 9]]),
  ],
});

function benchOnly(id, sets, extra = {}) {
  return workout({ id, routineId: null, start: '2026-11-27T18:00:00+00:00', created: '2026-11-27T19:00:00.000Z', exercises: [wx(T.BENCH, sets)], ...extra });
}

describe('matching by routine first (2.3.3 step 3)', () => {
  test('E1: every exercise of the routine-states workout is an exposure of its slot, matched by routine', () => {
    const rs = routineStatesPlan();
    const result = match(rsWorkout(), rs);
    assert.deepEqual(sortedSlots(result), ['A0', 'A1', 'A2', 'A3', 'A4', 'A5']);
    const e = bySlot(result);
    assert.deepEqual(setsOf(e.A0.sets), [['normal', 80, 10, 8], ['normal', 80, 9, 8.5], ['normal', 80, 8, 9]]);
    assert.deepEqual(setsOf(e.A1.sets), [['normal', 60, 10, 8], ['normal', 60, 9, 8.5], ['normal', 60, 8, 9]]);
    assert.deepEqual(setsOf(e.A2.sets), [['normal', 45, 12, null], ['normal', 45, 12, null], ['normal', 45, 10, null]]);
    assert.deepEqual(setsOf(e.A3.sets), [['normal', 50, 15, null], ['normal', 50, 13, null], ['normal', 50, 12, null]]);
    assert.deepEqual(setsOf(e.A4.sets), [['normal', 8, 20, null], ['normal', 8, 18, null], ['normal', 8, 16, null]]);
    assert.deepEqual(setsOf(e.A5.sets), [['normal', 20, 15, null], ['normal', 20, 14, null], ['normal', 20, 12, null]]);
    const tracks = { A0: 'tr-D04AC939-1', A1: 'tr-79D0BB3A-1', A2: 'tr-75A4F6C4-1', A3: 'tr-6A6C31A5-1', A4: 'tr-422B08F1-1', A5: 'tr-94B7239B-1' };
    for (const [slot, exposure] of Object.entries(e)) {
      assert.equal(exposure.workoutId, RS_WORKOUT_ID);
      assert.equal(exposure.trackId, tracks[slot]);
      assert.equal(exposure.matchedBy, 'routine');
      assert.equal(new Date(exposure.startTime).getTime(), new Date('2026-11-17T18:05:31+00:00').getTime());
      assert.deepEqual(exposure.extras, []);
      assert.equal(exposure.droppedSets, 0);
      assert.equal(exposure.possiblePlaceholder, false);
      assert.equal(exposure.decisionId, null);
    }
    assert.deepEqual(result.substituted, []);
    assert.deepEqual(result.skipped, []);
    assert.deepEqual(result.unplanned, []);
  });

  test('E12 (w-109): the second Bench entry fills Incline\'s gap; its sets become A0\'s extras', () => {
    const result = match(w109, plan);
    assert.deepEqual(sortedSlots(result), ['A0', 'A1']);
    const e = bySlot(result);
    assert.equal(e.A0.matchedBy, 'routine');
    assert.deepEqual(setsOf(e.A0.sets), [['normal', 80, 8, null], ['normal', 80, 8, null], ['normal', 80, 7, null]]);
    assert.deepEqual(setsOf(e.A0.extras), [['normal', 65, 12, null], ['normal', 65, 12, null], ['normal', 65, 12, null]]);
    assert.equal(e.A1.matchedBy, 'routine');
    assert.deepEqual(setsOf(e.A1.sets), [['normal', 70, 12, null], ['normal', 70, 11, null], ['normal', 70, 10, null]]);
    assert.deepEqual(substitutions(result), [['A2', T.BENCH]]);
    assert.deepEqual([...result.skipped].sort(), ['A3', 'A4']);
    assert.deepEqual(result.unplanned, []);
  });

  test('E7 pass 1 (w-103): B0 and B2 matched, B1 substituted by Hack Squat, B3 skipped, Hack Squat unplanned', () => {
    const result = match(w103, plan);
    assert.deepEqual(sortedSlots(result), ['B0', 'B2']);
    const e = bySlot(result);
    assert.deepEqual(setsOf(e.B0.sets), [['normal', 102.5, 8, null], ['normal', 102.5, 7, null], ['normal', 102.5, 6, null]], 'the warm-up is not a working set');
    assert.deepEqual(setsOf(e.B2.sets), [['normal', 90, 10, null], ['normal', 90, 9, null], ['normal', 90, 9, null]]);
    for (const exposure of result.exposures) assert.equal(exposure.matchedBy, 'routine');
    assert.deepEqual(substitutions(result), [['B1', T.HACK_SQUAT]]);
    assert.deepEqual(result.skipped, ['B3']);
    assert.deepEqual(result.unplanned, [T.HACK_SQUAT]);
  });

  test('a workout from an earlier routine id of the session (routineIdHistory) is matched by routine', () => {
    const p = fixtureF((spec) => { spec.sessions[0].routineIdHistory = ['routine-A-old']; });
    const w = workout({ id: 'w-110', routineId: 'routine-A-old', start: '2026-11-28T18:00:00+00:00', created: '2026-11-28T19:00:00.000Z', exercises: [wx(T.BENCH, [[80, 9], [80, 8], [80, 8]])] });
    const result = match(w, p);
    assert.deepEqual(sortedSlots(result), ['A0']);
    assert.equal(result.exposures[0].matchedBy, 'routine');
    assert.deepEqual([...result.skipped].sort(), ['A1', 'A2', 'A3', 'A4']);
  });
});

describe('matching by exercise wherever it was performed (2.3.3 step 4, FIT_ORDER)', () => {
  test('E12 (w-108, routine_id null): median 10 lies in both A0 (6-10) and C0 (10-12); C0 is nearer the midpoint; the pushdown is unplanned', () => {
    const result = match(w108, plan);
    assert.deepEqual(sortedSlots(result), ['C0']);
    const [exposure] = result.exposures;
    assert.equal(exposure.matchedBy, 'exercise');
    assert.equal(exposure.trackId, 'tr-79D0BB3A-2');
    assert.deepEqual(setsOf(exposure.sets), [['normal', 70, 11, null], ['normal', 70, 10, null], ['normal', 70, 10, null]]);
    assert.deepEqual(result.unplanned, [T.TRICEPS_PUSHDOWN]);
    assert.deepEqual(result.substituted, []);
    assert.deepEqual(result.skipped, []);
  });

  test('a workout from a routine outside the plan is matched by exercise', () => {
    const result = match({ ...w108, id: 'w-111', routineId: 'someone-elses-routine' }, plan);
    assert.deepEqual(sortedSlots(result), ['C0']);
    assert.equal(result.exposures[0].matchedBy, 'exercise');
    assert.deepEqual(result.skipped, []);
  });

  test('a median outside every range goes to the nearer bound: 14 is 2 from C0 (10-12) and 4 from A0 (6-10)', () => {
    assert.deepEqual(sortedSlots(match(benchOnly('w-112', [[70, 14], [70, 14], [70, 13]]), plan)), ['C0']);
  });

  test('a median of 4 is 2 from A0 (6-10) and 6 from C0 (10-12)', () => {
    assert.deepEqual(sortedSlots(match(benchOnly('w-113', [[50, 4], [50, 4], [50, 5]]), plan)), ['A0']);
  });

  test('equal distance and midpoint distance fall back to session order', () => {
    const p = fixtureF((spec) => { spec.sessions[2].slots[0].range = [6, 10]; });
    assert.deepEqual(sortedSlots(match(benchOnly('w-114', [[70, 8], [70, 8], [70, 8]]), p)), ['A0']);
  });

  // Stage 6 finding P9-01: a free workout done as session C (its routine deleted in the app) credited C's exercises to
  // A's tracks, since equal fits fell back to session order.
  /** Fixture F with C0's range made A0's (6-10), so a Bench set fits both slots alike. */
  const sameBenchRange = () => fixtureF((spec) => { spec.sessions[2].slots[0].range = [6, 10]; });
  const freeWorkout = (id, exercises, routineId = null) => workout({ id, routineId, start: '2026-11-27T18:00:00+00:00', created: '2026-11-27T19:00:00.000Z', exercises });
  const sessionC = (benchSets) => [wx(T.BENCH, benchSets), wx(T.LAT_PULLDOWN, [[60, 11], [60, 10], [60, 10]]), wx(T.PULL_UP_ASSISTED, [[20, 8], [20, 8], [20, 7]])];

  test('a free workout done as session C (Bench, Lat Pulldown, Pull Up Assisted): Bench fits A0 and C0 alike, and goes to C0, since C plans all three of its templates and A one', () => {
    const result = match(freeWorkout('w-130', sessionC([[70, 8], [70, 8], [70, 8]])), sameBenchRange());
    assert.deepEqual(sortedSlots(result), ['C0', 'C1', 'C2']);
    assert.equal(result.session, null);
    for (const exposure of result.exposures) assert.equal(exposure.matchedBy, 'exercise');
  });

  test('the same workout from a routine outside the plan also goes to C0', () => {
    assert.deepEqual(sortedSlots(match(freeWorkout('w-131', sessionC([[70, 8], [70, 8], [70, 8]]), 'someone-elses-routine'), sameBenchRange())), ['C0', 'C1', 'C2']);
  });

  test('the session a free workout resembles never overrides the rep fit: Bench at 7 reps lies in A0 (6-10) and 3 below C0 (10-12), so it goes to A0', () => {
    assert.deepEqual(sortedSlots(match(freeWorkout('w-132', sessionC([[70, 7], [70, 7], [70, 7]])), fixtureF())), ['A0', 'C1', 'C2']);
  });

  test('Bench alone fits A0 and C0 alike and both sessions plan it: the slot whose planned set count is nearer the sets performed wins (C0 plans 4, A0 3, and 4 sets were done)', () => {
    const p = fixtureF((spec) => { Object.assign(spec.sessions[2].slots[0], { range: [6, 10], sets: 4 }); });
    assert.deepEqual(sortedSlots(match(benchOnly('w-133', [[70, 8], [70, 8], [70, 8], [70, 8]]), p)), ['C0']);
    assert.deepEqual(sortedSlots(match(benchOnly('w-134', [[70, 8], [70, 8], [70, 8]]), p)), ['A0']);
  });

  test('a workout matched by routine sends an exercise outside its session by the rep fit and session order alone: Bench and Lat Pulldown added to routine-B\'s workout give Bench to A0, not to C0 for sharing Lat Pulldown with C', () => {
    const w = freeWorkout('w-135', [wx(T.SQUAT, [[100, 6], [100, 6], [100, 6]]), wx(T.BENCH, [[70, 8], [70, 8], [70, 8]]), wx(T.LAT_PULLDOWN, [[60, 11], [60, 10], [60, 10]])], 'routine-B');
    const result = match(w, sameBenchRange());
    assert.equal(result.session, 'B');
    assert.deepEqual(sortedSlots(result), ['A0', 'B0', 'C1']);
  });

  test('through reconcile: with routine-C deleted in the app, a free workout of session C\'s exercises gives exposures to C\'s slots only', () => {
    const p = sameBenchRange();
    const w = freeWorkout('w-136', sessionC([[70, 8], [70, 8], [70, 8]]));
    const report = reconcile(p, workoutCache(liveEntries(w)), readsFor(p, { C: 'deleted' }), reconcileCtx(p));
    const line = report.workouts.find((x) => x.id === 'w-136');
    assert.deepEqual([line.session, [...line.exposures].sort()], [null, ['C0', 'C1', 'C2']]);
  });

  test('a second entry of the same template becomes the first exposure\'s extras, never a second track\'s exposure', () => {
    const w = workout({
      id: 'w-115',
      routineId: null,
      start: '2026-11-27T18:00:00+00:00',
      created: '2026-11-27T19:00:00.000Z',
      exercises: [wx(T.BENCH, [[70, 11], [70, 10], [70, 10]]), wx(T.BENCH, [[60, 12], [60, 12], [60, 12]])],
    });
    const result = match(w, plan);
    assert.deepEqual(sortedSlots(result), ['C0']);
    assert.deepEqual(setsOf(result.exposures[0].extras), [['normal', 60, 12, null], ['normal', 60, 12, null], ['normal', 60, 12, null]]);
  });
});

describe('exposure content (2.3.3 step 5)', () => {
  const fromA = (id, sets) => workout({ id, routineId: 'routine-A', start: '2026-11-28T18:00:00+00:00', created: '2026-11-28T19:00:00.000Z', exercises: [wx(T.BENCH, sets)] });

  test('working sets are non-warm-up sets with reps > 0; other non-warm-up sets are counted in droppedSets', () => {
    const w = fromA('w-116', [ws(40, 10, { type: 'warmup' }), ws(80, 10), ws(80, 0), ws(80, null), ws(80, 6, { type: 'failure' })]);
    const a0 = bySlot(match(w, plan)).A0;
    assert.deepEqual(setsOf(a0.sets), [['normal', 80, 10, null], ['failure', 80, 6, null]]);
    assert.equal(a0.droppedSets, 2);
  });

  test('possiblePlaceholder: every working set at its target weight and range start with no RPE (ticked without typing)', () => {
    assert.equal(bySlot(match(fromA('w-117', [[80, 6], [80, 6], [80, 6]]), plan)).A0.possiblePlaceholder, true);
    assert.equal(bySlot(match(fromA('w-118', [[80, 6], [80, 6, 8], [80, 6]]), plan)).A0.possiblePlaceholder, false, 'an RPE was typed');
    assert.equal(bySlot(match(fromA('w-119', [[80, 7], [80, 6], [80, 6]]), plan)).A0.possiblePlaceholder, false, 'a rep count was typed');
    assert.equal(bySlot(match(fromA('w-120', [[82.5, 6], [82.5, 6], [82.5, 6]]), plan)).A0.possiblePlaceholder, false, 'a weight was typed');
  });

  test('matchWorkout reads no clock and leaves its inputs unchanged', () => {
    const frozenPlan = deepFreeze(fixtureF());
    const w = deepFreeze(structuredClone(w109));
    const first = withNoClock(() => matchWorkout(w, frozenPlan, CTX));
    assert.deepEqual(withNoClock(() => matchWorkout(w, frozenPlan, CTX)), first);
  });
});

describe('the version a NEW workout is matched against (2.3.3 step 1)', () => {
  /** Version 2, applied 2026-11-28: Bench at 4 x 82.5 kg, and RDL (B2) raised from 90 to 92.5 kg. */
  function v2() {
    return fixtureF((spec) => {
      spec.version = 2;
      spec.appliedAt = '2026-11-28T18:00:00.000Z';
      spec.sessions[0].baselineAt = '2026-11-28T18:00:05.000Z';
      spec.sessions[1].baselineAt = '2026-11-28T18:00:05.000Z';
      Object.assign(spec.sessions[0].slots[0], { kg: 82.5, sets: 4 });
      Object.assign(spec.sessions[1].slots[2], { kg: 92.5 });
    });
  }
  // Ticked without typing under version 1: every working set at v1's 90 kg target and range start 8, no RPE.
  const before = workout({ id: 'w-121', routineId: 'routine-B', start: '2026-11-25T18:00:00+00:00', created: '2026-11-25T19:00:00.000Z', exercises: [wx(T.RDL, [[90, 8], [90, 8], [90, 8]])] });
  const answersOf = (plan, report) => ({ schema: 'answers/1', planId: plan.planId, runId: report.runId, reconcile: {}, freeText: {}, checkin: {}, profileChanges: {}, decisions: {}, answers: {}, requests: [] });

  test('a workout that started before the head was applied is matched against the earlier version from the index, and the ledger records that version', () => {
    const head = v2();
    const report = reconcile(head, workoutCache(liveEntries(before)), readsFor(head), reconcileCtx(head, { versions: versionsOf(fixtureF(), head) }));
    const wr = report.workouts.find((w) => w.id === 'w-121');
    assert.equal(wr.transition, 'NEW');
    assert.deepEqual(wr.exposures, ['B2']);
    const committed = syncFn('rebase')(head, report, answersOf(head, report)).plan.runtime;
    assert.equal(committed.ledger['w-121'].matchedVersion, 1, 'the ledger stores the version used (version 1, not the head)');
    assert.equal(committed.exposures['w-121@B2'].possiblePlaceholder, true, 'v1\'s 90 kg targets: the sets look ticked; against v2\'s 92.5 kg they would not');
  });

  test('the same sets matched against the head itself are no placeholder: the version decides the exposure', () => {
    const head = v2();
    const result = matchWorkout({ ...before, startTime: '2026-11-29T18:00:00.000Z' }, head, CTX);
    assert.deepEqual(sortedSlots(result), ['B2']);
    assert.equal(result.exposures[0].possiblePlaceholder, false);
  });

  test('PLAN_VERSION_MISSING (exit 3) when the version in force at its start is not in the index', () => {
    const head = v2();
    assert.throws(
      () => reconcile(head, workoutCache(liveEntries(before)), readsFor(head), reconcileCtx(head, { versions: versionsOf(head) })),
      (error) => error instanceof EngineError && error.code === 'PLAN_VERSION_MISSING' && error.exit === 3,
    );
  });

  test('a workout that started before activeFrom is pre-plan: not matched, and nothing of it is committed (2.3.2: PRE_PLAN changes nothing)', () => {
    const p = fixtureF();
    const early = workout({ id: 'w-099', routineId: 'routine-A', start: '2026-11-20T18:00:00+00:00', created: '2026-11-20T19:00:00.000Z', exercises: [wx(T.BENCH, [[80, 10], [80, 9], [80, 8]])] });
    const cache = workoutCache(liveEntries(early));
    assert.deepEqual(syncFn('transitions')(cache, p.runtime.ledger, p.runtime.activeFrom).map((t) => [t.id, t.kind]), [['w-099', 'PRE_PLAN']]);
    const report = reconcile(p, cache, readsFor(p), reconcileCtx(p));
    assert.deepEqual(report.workouts.filter((w) => w.id === 'w-099').flatMap((w) => w.exposures), [], 'no exposure is reported for it');
    assert.equal(report.nothingNew, true, 'a pre-plan workout changes nothing (2.8)');
    const committed = syncFn('rebase')(p, report, answersOf(p, report));
    assert.ok(!Object.hasOwn(committed.plan.runtime.ledger, 'w-099'), 'no ledger entry');
    assert.deepEqual(Object.keys(committed.plan.runtime.exposures), [], 'no exposure');
    assert.deepEqual(committed.exposures, []);
  });
});
