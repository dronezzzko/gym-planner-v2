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

import { GRID, assertDecision, at, makeExposure, makeTrack, runDecide, s } from './progress-harness.test.mjs';

const TRACK_ID = 'tr-C6272009-1';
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

  test('two consecutive top sets without RPE add an observation suggesting RPE tracking (H-APP-6)', () => {
    const result = runDecide(deadlift(), [session('w-812', '10', s(180, 4)), session('w-813', '13', s(180, 4))]);
    assert.ok(result.observations.length >= 1, 'an observation is recorded');
  });
});
