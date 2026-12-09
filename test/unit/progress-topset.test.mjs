// decide() on top-set-plus-back-off tracks ([PRO 2.9], E8, edge case 63; rules progression.topSet). The top set is
// the heaviest working set (ties: the first by index); back-off sets never drive progression. When the latest
// exposure's top set has a known RIR: append floor(A x (30 + reps + RIR) / 30) to e1rmRecent for each such exposure
// and keep the last 3; eRef is their median (the lower middle of two); raw = floor(eRef x 60 / (60 + 2T + rirMin +
// rirMax)); the next top load is the grid floor of raw, clamped between two grid loads below and one above the latest
// top load (TOP_SET_AUTOREG). Otherwise [PRO 2.7] runs on the top set alone (n = 1) with top = hi (never widened).
// Back-off load: the top load L moved by the shared relation from the top set's target T (at the middle of its effort)
// to the middle of the back-off range at the middle of its effort, floor(L x (60 + 2T + rirMin + rirMax) / (60 + bLo +
// bHi + bRirMin + bRirMax)), one floor, then on the grid in the easier direction and never above L (the rules'
// rx.topBackoff back-off 5-6 at RIR 2-3: denominator 76; the former backoffBp and rx.backoff.bp are retired).
//
// E8: Deadlift (Barbell) C6272009, BAR; top set 1 x 3-5, target 4, RIR 1-2 (60 + 8 + 3 = 71); back-off 3 sets of 5-6 at
// RIR 2-3; in force top 180 kg (back-off floor(18000 x 71 / 76) = 16815 -> 167.5 kg); e1rmRecent [215, 218] kg.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, assertDecision, at, commit, makeExposure, makePlan, makeSession, makeSlot, makeTrack, runDecide, runRecalc, s,
} from './progress-harness.test.mjs';

const TRACK_ID = 'tr-C6272009-1';
// [PRO 2.9] "Two consecutive top sets without RPE add an observation suggesting RPE tracking (H-APP-6)". The design
// names no code for the observation; this reading takes the package's SUGGEST_RPE_TRACKING with the track's id in
// params, in DecisionResult.observations ([PRO 4.2]) and in the Candidate's suggestions (DESIGN.md 4.15).
const RPE_SUGGESTION = 'SUGGEST_RPE_TRACKING';
const rpeSuggestions = (list) => list.filter((o) => o.code === RPE_SUGGESTION);
const deadlift = (spec = {}) => makeTrack({
  templateId: 'C6272009', entryId: 'deadlift_barbell', method: 'top_backoff', grid: GRID.BAR, range: [3, 5], effort: [1, 2],
  sets: 1, load: 18000, target: 4,
  topSet: { repRange: [3, 5], target: 4 },
  backoff: { sets: 3, repRange: [5, 6], load: 16750 },
  e1rmRecent: [21500, 21800],
  ...spec,
});
const session = (id, day, top, backoff = at(160, 6, 6, 6)) =>
  makeExposure({ id, trackId: TRACK_ID, at: `2026-11-${day}T17:00:00Z`, sets: [top, ...backoff] });
const topTarget = (rx) => rx.topSet?.target ?? rx.target;

describe('E8: autoregulated top set with RPE', () => {
  test('180 x 5 at RPE 8: e1RM 22200, median of [21500, 21800, 22200] is 21800 -> 182.5 kg; back-off 170 kg', () => {
    const result = runDecide(deadlift(), [session('w-801', '10', s(180, 5, { rpe: 8 }))]);
    // raw = floor(21800 x 60 / 71) = 18422 -> grid 182.5, inside [175, 182.5].
    assertDecision(result, { kind: 'TOP_SET_AUTOREG', load: 18250, repRange: [3, 5] });
    assert.equal(result.outcome.load, 18250);
    assert.deepEqual(result.stateAfter.e1rmRecent, [21500, 21800, 22200]);
    // floor(18250 x 71 / 76) = 17049 on the bar grid, easier: 170.
    assert.equal(result.stateAfter.rx.backoff.load, 17000);
    assert.equal(result.stateAfter.rx.backoff.sets, 3);
    assert.deepEqual(result.stateAfter.rx.backoff.repRange, [5, 6]);
  });

  test('180 x 5 at RPE 6 (4 RIR): e1RM 23400, but the median is still 21800 -> 182.5 kg again, back-off 170 kg', () => {
    const result = runDecide(deadlift(), [session('w-802', '10', s(180, 5, { rpe: 6 }))]);
    assertDecision(result, { kind: 'TOP_SET_AUTOREG', load: 18250 });
    assert.deepEqual(result.stateAfter.e1rmRecent, [21500, 21800, 23400]);
    assert.equal(result.stateAfter.rx.backoff.load, 17000);
  });

  test('two hard days, 180 x 3 at RPE 10: [21800, 19800, 19800], median 19800 -> raw 16732 -> clamped to 175 kg; back-off 162.5', () => {
    const result = runDecide(deadlift(), [
      session('w-803', '10', s(180, 3, { rpe: 10 })),
      session('w-804', '13', s(180, 3, { rpe: 10 })),
    ]);
    assertDecision(result, { kind: 'TOP_SET_AUTOREG', load: 17500 });
    assert.deepEqual(result.stateAfter.e1rmRecent, [21800, 19800, 19800]);
    // floor(17500 x 71 / 76) = 16348: 162.5.
    assert.equal(result.stateAfter.rx.backoff.load, 16250);
  });

  test('no RPE on the top set: [PRO 2.7] on the top set alone; top(180) for 3-5 is 5, so 180 x 5 loads up to 182.5, target 3', () => {
    const result = runDecide(deadlift(), [session('w-805', '10', s(180, 5))]);
    assertDecision(result, { kind: 'LOAD_UP', reason: 'ALL_SETS_AT_TOP', load: 18250, repRange: [3, 5] });
    assert.equal(topTarget(result.stateAfter.rx), 3);
    // The target fell to 3, so the share is 69 / 76: floor(18250 x 69 / 76) = 16569 -> 165.
    assert.equal(result.stateAfter.rx.backoff.load, 16500);
  });
});

describe('top-set details', () => {
  test('the median of two is the lower middle value: [21800, 21000] -> 21000 -> raw 17746 -> 175 kg', () => {
    // 180 x 5 at RPE 10: floor(18000 x 35 / 30) = 21000. Upper middle (21800) would give 182.5; the mean 180.
    const result = runDecide(deadlift({ e1rmRecent: [21800] }), [session('w-806', '10', s(180, 5, { rpe: 10 }))]);
    assertDecision(result, { kind: 'TOP_SET_AUTOREG', load: 17500 });
    assert.deepEqual(result.stateAfter.e1rmRecent, [21800, 21000]);
  });

  test('the upward clamp is one grid load: a lone e1RM of 23400 gives raw 19774, clamped to 182.5', () => {
    const result = runDecide(deadlift({ e1rmRecent: [] }), [session('w-807', '10', s(180, 5, { rpe: 6 }))]);
    assertDecision(result, { kind: 'TOP_SET_AUTOREG', load: 18250 });
    assert.deepEqual(result.stateAfter.e1rmRecent, [23400]);
  });

  test('the top set is the heaviest set, not the most frequent load: back-off sets never drive progression', () => {
    // Top set 180 x 4 (in the range, target 4 -> 5); back-offs at 160 x 10 would read as "all at the top" if they counted.
    const result = runDecide(deadlift(), [session('w-808', '10', s(180, 4), at(160, 10, 10, 10))]);
    assertDecision(result, { kind: 'REPS_UP', load: 18000, repRange: [3, 5] });
    assert.equal(topTarget(result.stateAfter.rx), 5);
  });

  test('a light top set is never widened (edge case 63): 25 kg x 5 in 3-5 loads up and keeps 3-5', () => {
    const light = deadlift({
      load: 2500, e1rmRecent: [], backoff: { sets: 3, repRange: [5, 6], load: 2250 },
    });
    const result = runDecide(light, [session('w-809', '10', s(25, 5), at(22.5, 6, 6, 6))]);
    assertDecision(result, { kind: 'LOAD_UP', load: 2750, repRange: [3, 5] });
    assert.equal(topTarget(result.stateAfter.rx), 3);
  });

  test('when only an earlier exposure of the run has RPE, the latest decides the path: no RPE -> [PRO 2.7]', () => {
    const result = runDecide(deadlift(), [
      session('w-810', '10', s(180, 5, { rpe: 8 })),
      session('w-811', '13', s(180, 5)),
    ]);
    assertDecision(result, { kind: 'LOAD_UP', load: 18250 });
  });

  test('two consecutive top sets without RPE add one observation suggesting RPE tracking for the track (H-APP-6)', () => {
    const result = runDecide(deadlift(), [session('w-812', '10', s(180, 4)), session('w-813', '13', s(180, 4))]);
    assert.deepEqual(rpeSuggestions(result.observations).map((o) => o.params.trackId), [TRACK_ID]);
  });

  test('one top set without RPE is not two in a row: no suggestion', () => {
    const result = runDecide(deadlift(), [session('w-814', '10', s(180, 4))]);
    assert.deepEqual(rpeSuggestions(result.observations), []);
  });

  test('a top set with RPE between two without: no suggestion', () => {
    const result = runDecide(deadlift(), [
      session('w-815', '10', s(180, 4)), session('w-816', '13', s(180, 4, { rpe: 8 })), session('w-817', '16', s(180, 4)),
    ]);
    assert.deepEqual(rpeSuggestions(result.observations), []);
  });

  test('RPE logged on the back-off sets only: the top sets are still without RPE, so the suggestion is made', () => {
    const backoff = [s(160, 6, { rpe: 7 }), s(160, 6, { rpe: 7 }), s(160, 6, { rpe: 8 })];
    const result = runDecide(deadlift(), [session('w-818', '10', s(180, 4), backoff), session('w-819', '13', s(180, 4), backoff)]);
    assert.deepEqual(rpeSuggestions(result.observations).map((o) => o.params.trackId), [TRACK_ID]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The suggestion through recalculate, one exposure per run (S4-14-R20; [PRO 2.9], edge case 17 "No RPE anywhere:
// drop-off and check-in gates only; an observation suggests RPE tracking (H-APP-6)"). A run decides only its own
// exposures, so "two consecutive" is counted on from the exposures earlier runs consumed (the committed head's
// runtime.exposures): with one workout per run the second run makes the suggestion. Edge case 17 covers every method,
// so a double track (no RPE on any set) and a beginner's linear track get it the same way; its count is read as 2.9's
// two. Plans: Squat (Barbell) first in sessions A, B and C, then Bench Press (Barbell); first applied 2026-11-14, so
// no plan-level signal has its 14-day window yet.

describe('the RPE-tracking suggestion is counted across runs (S4-14-R20, edge case 17)', () => {
  const SQUAT = 'tr-D04AC939-1';
  const BENCH = 'tr-79D0BB3A-1';
  const LAST = '2026-11-20T17:00:00Z';
  function rpePlan({ beginner = false } = {}) {
    // Intermediate, mass and strength: squat 1 top set 3-5 at 100 kg and 3 back-off sets 5-6 (rx.sets 4 counts every
    // working set, as the generator stores a top set; back-off floor(10000 x 71 / 76) = 9342 -> 92.5 kg), bench double 8-12
    // at 80 kg. Beginner, strength: squat linear 3 x 5 at 80 kg, bench double 8-12 at 60 kg, RIR 2-3.
    const squat = beginner
      ? { method: 'linear', range: [5, 5], effort: [2, 3], load: 8000, target: 5 }
      : { method: 'top_backoff', range: [3, 5], effort: [1, 2], sets: 4, load: 10000, target: 4, topSet: { repRange: [3, 5], target: 4 }, backoff: { sets: 3, repRange: [5, 6], load: 9250 } };
    const tracks = [
      makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, slots: ['A0', 'B0', 'C0'], lastExposureAt: LAST, ...squat }),
      makeTrack({
        templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], effort: beginner ? [2, 3] : [1, 2],
        load: beginner ? 6000 : 8000, target: 10, slots: ['A1', 'B1', 'C1'], lastExposureAt: LAST,
      }),
    ];
    const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
      makeSlot({ key: `${k}0`, entryId: 'squat_barbell', templateId: 'D04AC939', scheme: squat.method, restSeconds: 180 }),
      makeSlot({ key: `${k}1`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
    ]));
    const profile = beginner
      ? { experience: { stated: 'beginner', confirmed: 'beginner', returning: false }, goals: ['strength'] }
      : { goals: ['mass', 'strength'] };
    return makePlan({
      tracks, sessions, profile, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: '2026-11-14T10:00:00Z' },
      header: { createdAt: '2026-11-21T09:00:00Z' },
    });
  }
  const squatSets = (beginner, rpe) => (beginner ? at(80, 5, 5, 5) : [s(100, 4, rpe === undefined ? {} : { rpe }), ...at(92.5, 6, 6, 6)]);
  const workout = (day, { beginner = false, squatRpe } = {}) => [
    makeExposure({ id: `w-11${day}`, slot: 'A0', trackId: SQUAT, at: `2026-11-${day}T17:00:00Z`, sets: squatSets(beginner, squatRpe) }),
    makeExposure({ id: `w-11${day}`, slot: 'A1', trackId: BENCH, at: `2026-11-${day}T17:00:00Z`, sets: at(beginner ? 60 : 80, 10, 10, 10) }),
  ];
  const suggested = (candidate) => rpeSuggestions(candidate.suggestions).map((o) => o.params.trackId).sort();
  const twoRuns = (opts = {}) => {
    const first = runRecalc({ plan: rpePlan(opts), exposures: workout('22', opts), runAt: '2026-11-23T09:00:00Z' });
    const second = runRecalc({ plan: commit(first), exposures: workout('24', { ...opts, squatRpe: opts.secondRpe }), runAt: '2026-11-25T09:00:00Z' });
    return { first, second };
  };

  test('no RPE anywhere: nothing in the first run; in the second, one suggestion for the top-set squat and one for the double bench', () => {
    const { first, second } = twoRuns();
    assert.deepEqual(suggested(first), []);
    assert.deepEqual(suggested(second), [SQUAT, BENCH].sort());
  });

  test('an RPE on the second run\'s top set: no suggestion for the squat; the bench, still without RPE on any set, gets one', () => {
    const { second } = twoRuns({ secondRpe: 8 });
    assert.deepEqual(suggested(second), [BENCH]);
  });

  test('a beginner\'s linear squat and double bench: nothing in the first run, both in the second', () => {
    const { first, second } = twoRuns({ beginner: true });
    assert.deepEqual(suggested(first), []);
    assert.deepEqual(suggested(second), [SQUAT, BENCH].sort());
  });
});
