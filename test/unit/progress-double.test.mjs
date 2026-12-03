// decide() on double-progression tracks (DESIGN.md 4.15; [PRO 2.4] exposure evaluation, [PRO 2.6] classification,
// [PRO 2.7] the period decision, [PRO 2.11] counters, [PRO 5] edge cases 9 to 14, 20, 23 to 26, and the worked
// examples E1 to E4 and E9 P1 to P10; brief §9 "Recalculate"). Loads are C (hundredths of a kilogram here); logged
// weights are kilograms as Hevy stores them. Every expected value is the design's or a hand calculation with
// top(L) of [PRO 2.2] (worked in progress-top.test.mjs): bench and pulldown 8-12 show 8-12 at every load used here,
// squat 6-10 shows 6-10, the 8 kg lateral raise shows 10-21 and the 10 kg one 10-19.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, assertDecision, at, decideContext, makeExposure, makeTrack, proposalOf, questionOf, runChain, runDecide, s,
  sameInstant, series,
} from './progress-harness.test.mjs';

const BENCH_ID = 'tr-79D0BB3A-1';
const bench = (spec) => makeTrack({
  templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], effort: [1, 2], repsCap: 15, ...spec,
});
const exp = (id, when, sets, extra = {}) => makeExposure({ id, trackId: BENCH_ID, at: when, sets, ...extra });

describe('E1: top of the range on every set adds the smallest step and restarts at the bottom', () => {
  test('60 x 12, 12, 12 at target 11: LOAD_UP 60 -> 62.5 kg, target 8, range 8-12 (ALL_SETS_AT_TOP)', () => {
    const before = bench({ load: 6000, target: 11, blockBest: { load: 6000, sum: 33 } });
    const result = runDecide(before, [exp('w-201', '2026-11-17T17:05:12Z', at(60, 12, 12, 12))]);
    assertDecision(result, {
      kind: 'LOAD_UP', reason: 'ALL_SETS_AT_TOP', load: 6250, target: 8, repRange: [8, 12], sets: 3, state: 'PROGRESSING',
    });
    assert.equal(result.outcome.load, 6250);
    assert.equal(result.outcome.target, 8);
    assert.deepEqual(result.outcome.repRange, [8, 12]);
    // The exposure improved the block (36 > 33); a LOAD_UP keeps blockBest and resets noProgress ([PRO 2.11]).
    assert.deepEqual(result.stateAfter.blockBest, { load: 6000, sum: 36 });
    assert.equal(result.stateAfter.counters.noProgress, 0);
    assert.equal(result.stateAfter.lastAnchor, 6000);
    sameInstant(result.stateAfter.lastExposureAt, '2026-11-17T17:05:12Z');
    assert.deepEqual(result.proposals, []);
  });
});

describe('E2: within the range the target rises; a weaker session holds but still counts as progress', () => {
  test('62.5 x 10, 9, 9 then 62.5 x 11, 10, 9: REPS_UP 8 -> 10, then HOLD (REPEAT); blockBest (62.5, 28) then (62.5, 30)', () => {
    const before = bench({ load: 6250, target: 8, blockBest: { load: 6000, sum: 36 } });
    const [run1, run2] = runChain(before, [
      [exp('w-202', '2026-11-20T17:00:00Z', at(62.5, 10, 9, 9))],
      [exp('w-203', '2026-11-23T17:00:00Z', at(62.5, 11, 10, 9))],
    ]);
    assertDecision(run1, { kind: 'REPS_UP', reason: 'TARGET_MET', load: 6250, target: 10, repRange: [8, 12] });
    assert.deepEqual(run1.stateAfter.blockBest, { load: 6250, sum: 28 });
    assert.equal(run1.stateAfter.counters.noProgress, 0);
    assertDecision(run2, { kind: 'HOLD', reason: 'REPEAT', load: 6250, target: 10, repRange: [8, 12] });
    assert.deepEqual(run2.stateAfter.blockBest, { load: 6250, sum: 30 });
    assert.equal(run2.stateAfter.counters.noProgress, 0);
    assert.equal(run2.stateAfter.counters.noProgressSince, null);
  });
});

describe('E3: below the range in two consecutive exposures reduces the load', () => {
  const squat = () => makeTrack({
    templateId: 'D04AC939', entryId: 'squat_barbell', trackId: 'tr-D04AC939-1', grid: GRID.BAR, range: [6, 10], effort: [1, 3],
    load: 10250, target: 6,
  });
  const sq = (id, when, sets) => makeExposure({ id, trackId: 'tr-D04AC939-1', at: when, sets });

  test('one run per workout: HOLD (BELOW_ONCE) with belowStreak 1, then LOAD_DOWN 102.5 -> 90 kg, target 6', () => {
    const [run1, run2] = runChain(squat(), [
      [sq('w-301', '2026-11-03T17:00:00Z', at(102.5, 5, 5, 4))],
      [sq('w-302', '2026-11-06T17:00:00Z', at(102.5, 5, 4, 4))],
    ]);
    assertDecision(run1, { kind: 'HOLD', reason: 'BELOW_ONCE', load: 10250, target: 6, counters: { belowStreak: 1 } });
    // min(floor(102.5 x 0.9 = 92.25) = 90, below(102.5) = 100) = 90: the grid floor makes the cut 12.2 %.
    assertDecision(run2, {
      kind: 'LOAD_DOWN', reason: 'BELOW_RANGE_TWICE', load: 9000, target: 6, repRange: [6, 10],
      counters: { belowStreak: 0, lighterStreak: 0, noProgress: 0 }, blockBest: null,
    });
  });

  test('both workouts in one run give the same LOAD_DOWN to 90 kg', () => {
    const result = runDecide(squat(), [
      sq('w-301', '2026-11-03T17:00:00Z', at(102.5, 5, 5, 4)),
      sq('w-302', '2026-11-06T17:00:00Z', at(102.5, 5, 4, 4)),
    ]);
    assertDecision(result, { kind: 'LOAD_DOWN', reason: 'BELOW_RANGE_TWICE', load: 9000, target: 6, repRange: [6, 10] });
  });

  test('one exposure with two of three sets below the range is BELOW; one of three is not', () => {
    const below = runDecide(squat(), [sq('w-303', '2026-11-03T17:00:00Z', at(102.5, 6, 5, 5))]);
    assertDecision(below, { kind: 'HOLD', reason: 'BELOW_ONCE', counters: { belowStreak: 1 } });
    const inRange = runDecide(squat(), [sq('w-304', '2026-11-03T17:00:00Z', at(102.5, 7, 6, 5))]);
    assert.notEqual(inRange.reason.code, 'BELOW_ONCE');
    assert.equal(inRange.stateAfter.counters.belowStreak, 0);
  });
});

describe('E4: widen before adding load; a step that is too coarse becomes a proposal', () => {
  const LATERAL_ID = 'tr-422B08F1-1';
  const lateral = (load, target, shownTop) => makeTrack({
    templateId: '422B08F1', entryId: 'lateral_raise_dumbbell', grid: GRID.DB, range: [10, 15], effort: [1, 2], repsCap: 30,
    role: 'accessory', load, target, shownTop,
  });
  const lat = (id, sets) => makeExposure({ id, trackId: LATERAL_ID, at: '2026-11-10T17:00:00Z', sets });
  const small = decideContext({ repClass: 'smallIsolation' });

  test('8 kg x 15, 15, 15 in 10-21 is in the range: REPS_UP 15 -> 16', () => {
    const result = runDecide(lateral(800, 15, 21), [lat('w-401', at(8, 15, 15, 15))], small);
    assertDecision(result, { kind: 'REPS_UP', load: 800, target: 16, repRange: [10, 21] });
  });

  test('8 kg x 21, 21, 21: LOAD_UP 8 -> 10 kg, target 10, range 10-19', () => {
    const result = runDecide(lateral(800, 20, 21), [lat('w-402', at(8, 21, 21, 21))], small);
    assertDecision(result, { kind: 'LOAD_UP', reason: 'ALL_SETS_AT_TOP', load: 1000, target: 10, repRange: [10, 19] });
  });

  // Stage 6 findings P4F-04 and P4F-03 change this test: the load holds and the target moves to the top every set
  // reached (12 -> 15), so the plan never shows a target below what the lifter does at a coarse step (it was HOLD at 12).
  test('a 6 kg incline press at 15, 15, 15 (top 15, coarse): no load change, the target at the top (REPS_UP 12 -> 15) and a COARSE_STEP proposal', () => {
    const incline = makeTrack({
      templateId: '07B38369', entryId: 'incline_bench_press_dumbbell', grid: GRID.DB, range: [8, 12], effort: [1, 2], repsCap: 15,
      load: 600, target: 12, shownTop: 15,
    });
    const result = runDecide(incline, [makeExposure({ id: 'w-403', trackId: 'tr-07B38369-1', at: '2026-11-10T17:00:00Z', sets: at(6, 15, 15, 15) })]);
    assertDecision(result, { kind: 'REPS_UP', reason: 'ALL_SETS_AT_TOP', load: 600, target: 15, repRange: [8, 15], state: 'STALLED' });
    const p = proposalOf(result, 'COARSE_STEP');
    assert.equal(p.scope.trackId, 'tr-07B38369-1');
    assert.equal(p.reason.code, 'JUMP_TOO_LARGE');
    assert.equal(p.status, 'open');
    assert.equal(result.stateAfter.pending, p.proposalId);
  });

  // P4F-04: the target moves from 29 to the top, 30 (it was HOLD at 29).
  test('the heaviest dumbbell at the top of the range opens PROGRESS_BEYOND, keeps the load and sets the target to the top', () => {
    const result = runDecide(lateral(3000, 29, 30), [lat('w-404', at(30, 30, 30, 30))], small);
    assertDecision(result, { kind: 'REPS_UP', reason: 'ALL_SETS_AT_TOP', load: 3000, target: 30, repRange: [10, 30], state: 'STALLED' });
    assert.equal(proposalOf(result, 'PROGRESS_BEYOND').scope.trackId, LATERAL_ID);
  });

  test('the lightest dumbbell below the range twice opens AT_MINIMUM_LOAD and keeps the load', () => {
    const result = runDecide(lateral(200, 10, 30), [
      makeExposure({ id: 'w-405', trackId: LATERAL_ID, at: '2026-11-03T17:00:00Z', sets: at(2, 8, 8, 8) }),
      makeExposure({ id: 'w-406', trackId: LATERAL_ID, at: '2026-11-06T17:00:00Z', sets: at(2, 8, 7, 7) }),
    ], small);
    assertDecision(result, { kind: 'HOLD', load: 200, state: 'STALLED' });
    assert.equal(proposalOf(result, 'AT_MINIMUM_LOAD').scope.trackId, LATERAL_ID);
  });

  test('4 kg below the range twice drops to 2 kg: min(floor(3.6) = 2, below(4) = 2)', () => {
    const result = runDecide(lateral(400, 10, 30), [
      makeExposure({ id: 'w-407', trackId: LATERAL_ID, at: '2026-11-03T17:00:00Z', sets: at(4, 8, 8, 8) }),
      makeExposure({ id: 'w-408', trackId: LATERAL_ID, at: '2026-11-06T17:00:00Z', sets: at(4, 8, 7, 7) }),
    ], small);
    assertDecision(result, { kind: 'LOAD_DOWN', load: 200, target: 10 });
  });
});

describe('E9: several workouts in one run equal one run per workout (bench, 3 x 8-12, RIR 1-2)', () => {
  const day = (i) => `2026-11-${String(2 + 2 * i).padStart(2, '0')}T17:00:00Z`;
  const groups = (list) => list.map((sets, i) => [exp(`w-9${i + 1}`, day(i), sets)]);
  const batch = (list) => list.map((sets, i) => exp(`w-9${i + 1}`, day(i), sets));

  test('P1: 11,10,10; 12,11,11; 12,12,12 at 60 (target 10): one run LOAD_UP to 62.5 target 8; per workout REPS_UP 11, 12, LOAD_UP', () => {
    const list = [at(60, 11, 10, 10), at(60, 12, 11, 11), at(60, 12, 12, 12)];
    const one = runDecide(bench({ load: 6000, target: 10 }), batch(list));
    assertDecision(one, { kind: 'LOAD_UP', load: 6250, target: 8, repRange: [8, 12] });
    const [r1, r2, r3] = runChain(bench({ load: 6000, target: 10 }), groups(list));
    assertDecision(r1, { kind: 'REPS_UP', load: 6000, target: 11 });
    assertDecision(r2, { kind: 'REPS_UP', load: 6000, target: 12 });
    assertDecision(r3, { kind: 'LOAD_UP', load: 6250, target: 8 });
  });

  test('P2: 60: 12,12,12; 62.5: 10,9,9; 62.5: 10,10,10 (target 11): one run REBASED to 62.5 target 11; per workout ends the same', () => {
    const list = [at(60, 12, 12, 12), at(62.5, 10, 9, 9), at(62.5, 10, 10, 10)];
    const one = runDecide(bench({ load: 6000, target: 11 }), batch(list));
    assertDecision(one, { kind: 'REBASED', reason: 'USER_WENT_HEAVIER', load: 6250, target: 11, repRange: [8, 12] });
    const [r1, r2, r3] = runChain(bench({ load: 6000, target: 11 }), groups(list));
    assertDecision(r1, { kind: 'LOAD_UP', load: 6250, target: 8 });
    assertDecision(r2, { kind: 'REPS_UP', load: 6250, target: 10 });
    assertDecision(r3, { kind: 'REPS_UP', load: 6250, target: 11 });
  });

  test('P3: 60: 12,12,12; 62.5: 12,12,11; 62.5: 11,10,10 (target 11): 62.5 kg target 12 either way', () => {
    const list = [at(60, 12, 12, 12), at(62.5, 12, 12, 11), at(62.5, 11, 10, 10)];
    const one = runDecide(bench({ load: 6000, target: 11 }), batch(list));
    assertDecision(one, { kind: 'REBASED', load: 6250, target: 12 });
    const chain = runChain(bench({ load: 6000, target: 11 }), groups(list));
    assertDecision(chain[0], { kind: 'LOAD_UP', load: 6250, target: 8 });
    assertDecision(chain[1], { kind: 'REPS_UP', load: 6250, target: 12 });
    assertDecision(chain[2], { kind: 'HOLD', load: 6250, target: 12 });
  });

  test('P4 unseen change: 60: 12,12,12; 60: 12,12,11 (target 11): LOAD_UP to 62.5, target 8', () => {
    const result = runDecide(bench({ load: 6000, target: 11 }), batch([at(60, 12, 12, 12), at(60, 12, 12, 11)]));
    assertDecision(result, { kind: 'LOAD_UP', reason: 'ALL_SETS_AT_TOP', load: 6250, target: 8 });
  });

  test('P5 contradicted: 60: 12,12,12; 60: 8,7,7 (target 11): HOLD (CONTRADICTED), belowStreak 1', () => {
    const result = runDecide(bench({ load: 6000, target: 11 }), batch([at(60, 12, 12, 12), at(60, 8, 7, 7)]));
    assertDecision(result, { kind: 'HOLD', reason: 'CONTRADICTED', load: 6000, target: 11, counters: { belowStreak: 1 } });
  });

  test('P6 lighter once: 62.5 in force (target 9), 60: 10,10,9: HOLD (LIGHTER_ONCE), lighterStreak 1', () => {
    const result = runDecide(bench({ load: 6250, target: 9 }), batch([at(60, 10, 10, 9)]));
    assertDecision(result, { kind: 'HOLD', reason: 'LIGHTER_ONCE', load: 6250, target: 9, counters: { lighterStreak: 1 } });
  });

  test('P7 lighter twice: 60: 10,10,9; 60: 11,10,10 (target 9): REBASED to 60, target 11 (USER_WENT_LIGHTER_TWICE)', () => {
    const result = runDecide(bench({ load: 6250, target: 9 }), batch([at(60, 10, 10, 9), at(60, 11, 10, 10)]));
    assertDecision(result, { kind: 'REBASED', reason: 'USER_WENT_LIGHTER_TWICE', load: 6000, target: 11, repRange: [8, 12] });
  });

  test('P7 with the first lighter exposure carried in lighterStreak 1: the second alone gives the same REBASED', () => {
    const result = runDecide(bench({ load: 6250, target: 9, counters: { lighterStreak: 1 } }), batch([at(60, 11, 10, 10)]));
    assertDecision(result, { kind: 'REBASED', reason: 'USER_WENT_LIGHTER_TWICE', load: 6000, target: 11 });
  });

  test('P7 chained: HOLD (LIGHTER_ONCE) then REBASED to 60, target 11', () => {
    const [r1, r2] = runChain(bench({ load: 6250, target: 9 }), groups([at(60, 10, 10, 9), at(60, 11, 10, 10)]));
    assertDecision(r1, { kind: 'HOLD', reason: 'LIGHTER_ONCE', load: 6250 });
    assertDecision(r2, { kind: 'REBASED', load: 6000, target: 11 });
  });

  test('P8 heavier: 65: 9,9,8 at 60 in force (target 10): REBASED to 65, target 9 (USER_WENT_HEAVIER)', () => {
    const result = runDecide(bench({ load: 6000, target: 10 }), batch([at(65, 9, 9, 8)]));
    assertDecision(result, { kind: 'REBASED', reason: 'USER_WENT_HEAVIER', load: 6500, target: 9, repRange: [8, 12] });
  });

  test('P9 typo: 600: 12,12,12 at 60 in force: sets excluded (600 > max(65, 78)), HOLD and a PROBABLE_TYPO question', () => {
    const result = runDecide(bench({ load: 6000, target: 10 }), batch([at(600, 12, 12, 12)]));
    assertDecision(result, { kind: 'HOLD', load: 6000, target: 10 });
    assert.equal(questionOf(result, 'PROBABLE_TYPO').scope.trackId, BENCH_ID);
  });

  test('P10 calibrating: empty load, 40: 10,9,8: REBASED (CALIBRATED) to 40, target 9, PROGRESSING (T3)', () => {
    const calibrating = bench({ load: null, target: 8, state: 'CALIBRATING' });
    const result = runDecide(calibrating, batch([at(40, 10, 9, 8)]));
    assertDecision(result, { kind: 'REBASED', reason: 'CALIBRATED', load: 4000, target: 9, repRange: [8, 12], state: 'PROGRESSING' });
  });

  test('exposures are judged in (start time, workout id) order, whatever order they arrive in', () => {
    const list = batch([at(60, 12, 12, 12), at(62.5, 10, 9, 9), at(62.5, 10, 10, 10)]);
    const forward = runDecide(bench({ load: 6000, target: 11 }), list);
    const reversed = runDecide(bench({ load: 6000, target: 11 }), [...list].reverse());
    assert.deepEqual(reversed.outcome, forward.outcome);
    assert.deepEqual(reversed.stateAfter, forward.stateAfter);
  });

  test('two workouts at the same start time are ordered by workout id', () => {
    const same = '2026-11-10T17:00:00Z';
    const a = exp('w-a', same, at(60, 12, 12, 12));
    const b = exp('w-b', same, at(60, 8, 7, 7));
    const ab = runDecide(bench({ load: 6000, target: 11 }), [b, a]);
    assertDecision(ab, { kind: 'HOLD', reason: 'CONTRADICTED' });
  });
});

describe('exposure evaluation ([PRO 2.4], edge cases 9 to 14, 20 and 26)', () => {
  test('typo band, upper edge: 77.5 kg at 60 in force is admitted (below 78), so the lifter is followed up', () => {
    const result = runDecide(bench({ load: 6000, target: 10 }), [exp('w-501', '2026-11-10T17:00:00Z', at(77.5, 8, 8, 8))]);
    assertDecision(result, { kind: 'REBASED', reason: 'USER_WENT_HEAVIER', load: 7750, target: 9 });
    assert.deepEqual(result.questions, []);
  });

  test('typo band, upper edge: 80 kg at 60 in force is excluded (above max(65, 78)): HOLD and PROBABLE_TYPO', () => {
    const result = runDecide(bench({ load: 6000, target: 10 }), [exp('w-502', '2026-11-10T17:00:00Z', at(80, 8, 8, 8))]);
    assertDecision(result, { kind: 'HOLD', load: 6000, target: 10 });
    questionOf(result, 'PROBABLE_TYPO');
  });

  test('typo band, lower edge: 30 kg is exactly 50 % of 60 and is admitted (a lighter exposure, held once)', () => {
    const result = runDecide(bench({ load: 6000, target: 10 }), [exp('w-503', '2026-11-10T17:00:00Z', at(30, 12, 12, 12))]);
    assertDecision(result, { kind: 'HOLD', reason: 'LIGHTER_ONCE', load: 6000, counters: { lighterStreak: 1 } });
    assert.deepEqual(result.questions, []);
  });

  test('typo band, lower edge: 27.5 kg is below 50 % of 60 and is excluded with a PROBABLE_TYPO question', () => {
    const result = runDecide(bench({ load: 6000, target: 10 }), [exp('w-504', '2026-11-10T17:00:00Z', at(27.5, 12, 12, 12))]);
    assertDecision(result, { kind: 'HOLD', load: 6000, counters: { lighterStreak: 0 } });
    questionOf(result, 'PROBABLE_TYPO');
  });

  test('typo band on a light dumbbell: two grid steps above 8 kg (12 kg) is admitted, 14 kg is not', () => {
    const lateral = makeTrack({
      templateId: '422B08F1', grid: GRID.DB, range: [10, 15], effort: [1, 2], repsCap: 30, load: 800, target: 12, shownTop: 21,
    });
    const ctx = decideContext({ repClass: 'smallIsolation' });
    const admitted = runDecide(lateral, [makeExposure({ id: 'w-505', trackId: 'tr-422B08F1-1', at: '2026-11-10T17:00:00Z', sets: at(12, 12, 12, 12) })], ctx);
    assertDecision(admitted, { kind: 'REBASED', load: 1200 });
    const excluded = runDecide(lateral, [makeExposure({ id: 'w-506', trackId: 'tr-422B08F1-1', at: '2026-11-10T17:00:00Z', sets: at(14, 12, 12, 12) })], ctx);
    assertDecision(excluded, { kind: 'HOLD', load: 800 });
    questionOf(excluded, 'PROBABLE_TYPO');
  });

  test('the typo band is skipped while the track has no exposure and a low-confidence load', () => {
    const fresh = bench({ load: 6000, target: 8, confidence: 'low', lastAnchor: null, lastExposureAt: null });
    const result = runDecide(fresh, [exp('w-507', '2026-11-10T17:00:00Z', at(100, 8, 8, 8))]);
    assertDecision(result, { kind: 'REBASED', load: 10000, target: 9 });
    assert.deepEqual(result.questions, []);
  });

  test('ramp-up sets typed normal sit outside the anchor group and are ignored (edge case 11)', () => {
    const sets = [s(40, 5), s(50, 3), ...at(60, 12, 12, 12)];
    const result = runDecide(bench({ load: 6000, target: 11 }), [exp('w-508', '2026-11-10T17:00:00Z', sets)]);
    assertDecision(result, { kind: 'LOAD_UP', load: 6250, target: 8 });
  });

  test('drop sets are excluded: a drop row logged first does not spoil the top-of-range exposure', () => {
    const sets = [s(60, 6, { type: 'dropset' }), ...at(60, 12, 12, 12)];
    const result = runDecide(bench({ load: 6000, target: 11 }), [exp('w-509', '2026-11-10T17:00:00Z', sets)]);
    assertDecision(result, { kind: 'LOAD_UP', load: 6250, target: 8 });
  });

  test('zero-rep and null-rep sets are dropped (edge case 14)', () => {
    const zero = runDecide(bench({ load: 6000, target: 11 }), [exp('w-510', '2026-11-10T17:00:00Z', [s(60, 0), ...at(60, 12, 12, 12)])]);
    assertDecision(zero, { kind: 'LOAD_UP', load: 6250 });
    const nul = runDecide(bench({ load: 6000, target: 11 }), [exp('w-511', '2026-11-10T17:00:00Z', [s(60, null), ...at(60, 12, 12, 12)])]);
    assertDecision(nul, { kind: 'LOAD_UP', load: 6250 });
  });

  test('extras from a second entry of the same template complete the exposure (edge case 9)', () => {
    const result = runDecide(bench({ load: 6000, target: 11 }), [
      exp('w-512', '2026-11-10T17:00:00Z', at(60, 12, 12), { extras: at(60, 12) }),
    ]);
    assertDecision(result, { kind: 'LOAD_UP', load: 6250, target: 8 });
  });

  test('extras at another load (back-off sets) are filtered out by the anchor group', () => {
    const result = runDecide(bench({ load: 6000, target: 11 }), [
      exp('w-513', '2026-11-10T17:00:00Z', at(60, 12, 12, 12), { extras: at(50, 8, 8) }),
    ]);
    assertDecision(result, { kind: 'LOAD_UP', load: 6250, target: 8 });
  });

  test('anchor ties go to the harder load: 60 x 12, 12 and 62.5 x 10, 10 on a 2-set track rebase to 62.5', () => {
    const twoSets = bench({ load: 6000, target: 10, sets: 2 });
    const result = runDecide(twoSets, [exp('w-514', '2026-11-10T17:00:00Z', [...at(60, 12, 12), ...at(62.5, 10, 10)])]);
    assertDecision(result, { kind: 'REBASED', load: 6250, target: 11 });
  });

  test('a load off the grid within tol of the anchor joins the anchor group (61 kg with 60 kg sets)', () => {
    const sets = [...at(60, 12, 12), s(61, 12)];
    const result = runDecide(bench({ load: 6000, target: 11 }), [exp('w-515', '2026-11-10T17:00:00Z', sets)]);
    assertDecision(result, { kind: 'LOAD_UP', load: 6250, target: 8 });
  });

  test('fewer sets than prescribed is partial: no load-up and no target raise (edge case 26)', () => {
    const result = runDecide(bench({ load: 6000, target: 10, counters: { noProgress: 1, noProgressSince: 'w-500' } }), [
      exp('w-516', '2026-11-10T17:00:00Z', at(60, 12, 12)),
    ]);
    assertDecision(result, { kind: 'HOLD', load: 6000, target: 10 });
    // Partial exposures make no stall count ([PRO 2.11]: the walk skips partial exposures).
    assert.equal(result.stateAfter.counters.noProgress, 1);
  });

  test('a partial exposure can still be BELOW: 60 x 7, 7 counts toward the streak', () => {
    const result = runDecide(bench({ load: 6000, target: 10 }), [exp('w-517', '2026-11-10T17:00:00Z', at(60, 7, 7))]);
    assertDecision(result, { kind: 'HOLD', reason: 'BELOW_ONCE', counters: { belowStreak: 1 } });
  });

  test('fewer than ceil(n x 0.5) evaluated sets is INCOMPLETE: evidence only, HOLD, the exposure date still recorded', () => {
    const result = runDecide(bench({ load: 6000, target: 10 }), [exp('w-518', '2026-11-10T17:00:00Z', at(60, 12))]);
    assertDecision(result, { kind: 'HOLD', reason: 'NO_USABLE_EXPOSURE', load: 6000, target: 10 });
    sameInstant(result.stateAfter.lastExposureAt, '2026-11-10T17:00:00Z');
  });

  test('null weights on a loaded exercise are unusable sets: all null is INCOMPLETE (edge case 13)', () => {
    const result = runDecide(bench({ load: 6000, target: 10 }), [exp('w-519', '2026-11-10T17:00:00Z', at(null, 12, 12, 12))]);
    assertDecision(result, { kind: 'HOLD', reason: 'NO_USABLE_EXPOSURE', load: 6000, target: 10 });
  });

  test('a unilateral exercise logged as 2n sets is paired, keeping the lower reps of each pair (edge case 20)', () => {
    const row = makeTrack({
      templateId: 'F1E57334', trackId: 'tr-F1E57334-1', grid: GRID.DB, range: [8, 12], effort: [1, 2], unilateral: true,
      load: 2400, target: 10, role: 'accessory',
    });
    // Pairs (12, 12), (12, 12), (12, 11) -> 12, 12, 11: in the range, target 10 -> 12; unpaired, the first three
    // sets would read as all at the top and load up.
    const result = runDecide(row, [makeExposure({
      id: 'w-520', trackId: 'tr-F1E57334-1', at: '2026-11-10T17:00:00Z', sets: at(24, 12, 12, 12, 12, 12, 11),
    })]);
    assertDecision(result, { kind: 'REPS_UP', load: 2400, target: 12, repRange: [8, 12] });
  });

  test('E14: a pound load stored either way (55 / 2.20462 or 55 x 0.45359237 kg) reads as 55 lb and loads up to 60 lb', () => {
    const incline = makeTrack({
      templateId: '07B38369', unit: 'lb', grid: GRID.LBDB, range: [8, 12], effort: [1, 2], repsCap: 15, load: 5500, target: 11,
    });
    for (const kg of [55 / 2.20462, 55 * 0.45359237]) {
      const result = runDecide(incline, [makeExposure({
        id: 'w-521', trackId: 'tr-07B38369-1', at: '2026-11-10T17:00:00Z', sets: at(kg, 12, 12, 12),
      })]);
      assertDecision(result, { kind: 'LOAD_UP', reason: 'ALL_SETS_AT_TOP', load: 6000, target: 8, repRange: [8, 12] });
    }
  });
});

describe('the period decision is pure and replayable ([PRO 2.20], E18)', () => {
  test('the same state, exposures and context give the same result twice', () => {
    const before = bench({ load: 6000, target: 11 });
    const list = series(BENCH_ID, [{ sets: at(60, 12, 12, 10) }, { sets: at(60, 12, 12, 12) }]);
    assert.deepEqual(runDecide(before, list), runDecide(before, list));
  });

  test('E18: re-deciding w12 after the edit (12, 12, 10) from the stored state gives HOLD at 60 kg, target 11', () => {
    const before = bench({ load: 6000, target: 11 });
    const original = runDecide(before, [exp('w12', '2026-11-12T17:00:00Z', at(60, 12, 12, 12))]);
    assertDecision(original, { kind: 'LOAD_UP', load: 6250, target: 8 });
    const corrected = runDecide(before, [exp('w12', '2026-11-12T17:00:00Z', at(60, 12, 12, 10))]);
    assertDecision(corrected, { kind: 'HOLD', load: 6000, target: 11 });
  });
});

// Stage 6 findings P4F-04 and P4F-03 ([PRO 2.7] `up` at a ceiling or a coarse step): the load holds and the rep target
// is the top every set reached, so neither the local plan nor a swapped-in track shows a target below what the lifter
// does. P4's Incline Bench Press (Dumbbell): dumbbells 5 to 50 lb, 8-12 widened to the cap 15 at the heaviest (no heavier
// load), 2 sets, effort 1-2. After the step up to 50 lb the target was 8; 15, 15 there keeps 50 lb and opens
// PROGRESS_BEYOND, and the target goes to 15. The same holds for the kept swap's new track in C, created at the
// heaviest dumbbell with its week-one calibration and given its own logged sets (the sync's second pass, E7): its first
// decision is the ceiling at 15, never a week-one restart at 8.
describe('a ceiling or a coarse step keeps the load and sets the target to the top reached (Stage 6 P4F-04, P4F-03)', () => {
  const INCLINE = 'tr-07B38369-1';
  const LB50 = { kind: 'list', unit: 'lb', loads: Array.from({ length: 10 }, (_, i) => (i + 1) * 500) };
  const incline = (spec = {}) => makeTrack({
    templateId: '07B38369', entryId: 'incline_bench_press_dumbbell', grid: LB50, range: [8, 12], effort: [1, 2], repsCap: 15, sets: 2,
    load: 5000, target: 8, shownTop: 15, ...spec,
  });
  const done = (id, date, ...reps) => makeExposure({ id, slot: 'A2', trackId: INCLINE, at: `${date}T17:00:00Z`, sets: at(50, ...reps) });

  test('50 lb x 15, 15 at the heaviest dumbbell, target 8: REPS_UP to 15 (ALL_SETS_AT_TOP), 50 lb kept, PROGRESS_BEYOND opened', () => {
    const result = runDecide(incline(), [done('w-1', '2026-12-17', 15, 15)]);
    assertDecision(result, { kind: 'REPS_UP', reason: 'ALL_SETS_AT_TOP', load: 5000, target: 15, repRange: [8, 15], state: 'STALLED' });
    const p = proposalOf(result, 'PROGRESS_BEYOND');
    assert.equal(p.reason.code, 'NO_HEAVIER_LOAD');
    assert.deepEqual(p.trigger, { load: 5000 });
  });

  test('the kept swap\'s new track at 50 lb with a week-one calibration and its own 15, 15 twice: target 15, no week one, PROGRESS_BEYOND', () => {
    const swapped = { ...incline({ trackId: 'tr-07B38369-2', confidence: 'low' }), weekOne: { kind: 'calibrate', upIfRepsAbove: 10, downIfRepsBelow: 8, rir: 2, step: 5, unit: 'lb' } };
    const own = (id, date) => makeExposure({ id, slot: 'C3', trackId: 'tr-07B38369-2', at: `${date}T17:00:00Z`, sets: at(50, 15, 15) });
    const result = runDecide(swapped, [own('w-301', '2026-12-17'), own('w-302', '2026-12-24')]);
    assertDecision(result, { kind: 'REPS_UP', load: 5000, target: 15, state: 'STALLED' });
    assert.equal(Object.hasOwn(result.stateAfter, 'weekOne'), false);
    assert.equal(proposalOf(result, 'PROGRESS_BEYOND').scope.trackId, 'tr-07B38369-2');
  });

  test('already at the top (target 15): HOLD, nothing to change', () => {
    const result = runDecide(incline({ target: 15 }), [done('w-2', '2026-12-17', 15, 15)]);
    assertDecision(result, { kind: 'HOLD', reason: 'NO_HEAVIER_LOAD', load: 5000, target: 15, state: 'STALLED' });
  });

  test('a top reached with too much effort (TOP_HARD) moves nothing: HOLD at target 8, no proposal', () => {
    const hard = makeExposure({ id: 'w-3', slot: 'A2', trackId: INCLINE, at: '2026-12-17T17:00:00Z', sets: [s(50, 15, { rpe: 10 }), s(50, 15, { rpe: 10 })] });
    const result = runDecide(incline(), [hard]);
    assertDecision(result, { kind: 'HOLD', load: 5000, target: 8, proposals: [] });
  });
});
