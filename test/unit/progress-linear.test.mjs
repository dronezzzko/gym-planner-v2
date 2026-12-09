// decide() on linear tracks ([PRO 2.8], E7, edge case 19; T20; rules progression.linear). Range [R, R], n sets,
// linearSteps grid steps per increase (default 1, the smallest step). Per exposure: success = not partial, every
// evaluated set at least R and not harder than the target; fail = some evaluated set below R; otherwise neutral.
// Two trailing fails (counting the carried failStreak when every exposure of the run failed) reset the load to the
// easier of 90 % (grid floor) and one step down; the second reset opens STALL (LINEAR_EXHAUSTED) recommending
// SWITCH_TO_DOUBLE. Otherwise the hardest successful anchor goes up by linearSteps.
//
// E7: Squat (Barbell), BAR, 3 x 5, RIR 2-3, one 2.5 kg step.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, assertDecision, at, decideContext, makeExposure, makeRules, makeTrack, proposalOf, rpeAt, runChain, runDecide,
} from './progress-harness.test.mjs';

const TRACK_ID = 'tr-D04AC939-1';
const squat = (load, spec = {}) => makeTrack({
  templateId: 'D04AC939', entryId: 'squat_barbell', method: 'linear', grid: GRID.BAR, range: [5, 5], effort: [2, 3],
  load, target: 5, ...spec,
});
const ex = (id, day, sets, extra = {}) => makeExposure({ id, trackId: TRACK_ID, at: `2026-11-${day}T17:00:00Z`, sets, ...extra });
const BEGINNER = () => decideContext({ level: 'beginner', goals: ['strength'] });

describe('E7: linear progression for a beginner squat', () => {
  test('runs 1 to 4: 62.5, HOLD (failStreak 1), LINEAR_RESET to 55 (resets 1), then 57.5', () => {
    const [r1, r2, r3, r4] = runChain(squat(6000), [
      [ex('w-701', '02', at(60, 5, 5, 5))],
      [ex('w-702', '04', at(62.5, 5, 5, 4))],
      [ex('w-703', '06', at(62.5, 5, 4, 4))],
      [ex('w-704', '09', at(55, 5, 5, 5))],
    ], BEGINNER);
    assertDecision(r1, { kind: 'LOAD_UP_LINEAR', load: 6250, target: 5, repRange: [5, 5] });
    assertDecision(r2, { kind: 'HOLD', load: 6250, counters: { failStreak: 1 } });
    // min(floor(62.5 x 0.9 = 56.25) = 55, below(62.5) = 60) = 55.
    assertDecision(r3, { kind: 'LINEAR_RESET', load: 5500, repRange: [5, 5], counters: { resets: 1, failStreak: 0 } });
    assertDecision(r4, { kind: 'LOAD_UP_LINEAR', load: 5750, counters: { resets: 1 } });
    for (const r of [r1, r2, r3, r4]) assert.deepEqual(r.proposals, []);
  });

  test('later: 75 kg with resets 1 and failStreak 1, then 5, 4, 3: LINEAR_RESET to 67.5, resets 2, STALL (LINEAR_EXHAUSTED)', () => {
    const before = squat(7500, { counters: { resets: 1, failStreak: 1 } });
    const result = runDecide(before, [ex('w-705', '16', at(75, 5, 4, 3))], BEGINNER());
    // min(floor(75 x 0.9 = 67.5) = 67.5, below(75) = 72.5) = 67.5.
    assertDecision(result, { kind: 'LINEAR_RESET', load: 6750, counters: { resets: 2 }, state: 'STALLED' });
    const p = proposalOf(result, 'STALL');
    assert.equal(p.reason.code, 'LINEAR_EXHAUSTED');
    assert.equal(p.scope.trackId, TRACK_ID);
    assert.equal(p.recommended, 'SWITCH_TO_DOUBLE');
    assert.ok(p.options.some((o) => o.id === 'SWITCH_TO_DOUBLE'), 'SWITCH_TO_DOUBLE is listed');
    assert.equal(result.stateAfter.pending, p.proposalId);
  });

  test('one run with three fails at 65 kg resets once to 57.5: min(floor(58.5) = 57.5, below(65) = 62.5)', () => {
    const result = runDecide(squat(6500), [
      ex('w-706', '02', at(65, 5, 5, 4)), ex('w-707', '04', at(65, 5, 4, 4)), ex('w-708', '06', at(65, 4, 4, 4)),
    ], BEGINNER());
    assertDecision(result, { kind: 'LINEAR_RESET', load: 5750, counters: { resets: 1 } });
  });

  test('one run with two successes at 60 adds one increment, not two: 62.5', () => {
    const result = runDecide(squat(6000), [ex('w-709', '02', at(60, 5, 5, 5)), ex('w-710', '04', at(60, 5, 5, 5))], BEGINNER());
    assertDecision(result, { kind: 'LOAD_UP_LINEAR', load: 6250 });
  });

  test('a success at 60 then a self-chosen success at 65 builds on the harder one: 67.5', () => {
    const result = runDecide(squat(6000), [ex('w-711', '02', at(60, 5, 5, 5)), ex('w-712', '04', at(65, 5, 5, 5))], BEGINNER());
    assertDecision(result, { kind: 'LOAD_UP_LINEAR', load: 6750 });
  });

  test('a fail at the load of the last success, later in the run, contradicts it: HOLD (CONTRADICTED)', () => {
    const result = runDecide(squat(6000), [ex('w-713', '02', at(60, 5, 5, 5)), ex('w-714', '04', at(60, 5, 4, 4))], BEGINNER());
    assertDecision(result, { kind: 'HOLD', reason: 'CONTRADICTED', load: 6000 });
  });

  test('two fails in one run with no carried streak reset at once', () => {
    const result = runDecide(squat(6250), [ex('w-715', '02', at(62.5, 5, 5, 4)), ex('w-716', '04', at(62.5, 4, 4, 4))], BEGINNER());
    assertDecision(result, { kind: 'LINEAR_RESET', load: 5500, counters: { resets: 1 } });
  });

  test('a lighter exposure than prescribed is followed only the second time in a row (LIGHTER_ONCE)', () => {
    const result = runDecide(squat(6250), [ex('w-717', '02', at(60, 5, 5, 5))], BEGINNER());
    assertDecision(result, { kind: 'HOLD', reason: 'LIGHTER_ONCE', load: 6250, counters: { lighterStreak: 1 } });
  });
});

describe('linear success, fail and neutral exposures ([PRO 2.8])', () => {
  test('a harder-than-target success is neutral: no increase (RPE 10 at RIR 2-3)', () => {
    const result = runDecide(squat(6000), [ex('w-720', '02', rpeAt(60, [5, 10], [5, 10], [5, 10]))], BEGINNER());
    assertDecision(result, { kind: 'HOLD', load: 6000, counters: { failStreak: 0 } });
  });

  test('a partial exposure with every set at R is neutral: no increase and no fail', () => {
    const result = runDecide(squat(6000), [ex('w-721', '02', at(60, 5, 5))], BEGINNER());
    assertDecision(result, { kind: 'HOLD', load: 6000, counters: { failStreak: 0 } });
  });

  test('more reps than R on every set is a success, not a widening: still R, R', () => {
    // 7, 7, 6 falls by 1 rep, under the drop-off gate (2 reps and 25 %), so it is not harder than RIR 2-3.
    const result = runDecide(squat(6000), [ex('w-722', '02', at(60, 7, 7, 6))], BEGINNER());
    assertDecision(result, { kind: 'LOAD_UP_LINEAR', load: 6250, repRange: [5, 5], target: 5 });
  });

  test('edge case 19: sets ticked without typing count as a success on a linear track, with no TICKED_DEFAULTS question', () => {
    const result = runDecide(squat(6000), [ex('w-723', '02', at(60, 5, 5, 5), { placeholder: true })], BEGINNER());
    assertDecision(result, { kind: 'LOAD_UP_LINEAR', load: 6250, questions: [] });
    assert.equal(result.stateAfter.counters.placeholderStreak, 0);
  });

  test('a larger step (two grid steps) comes from the track and the rules file, never from code', () => {
    const rules = makeRules({
      'progression.linear': { stepsLowerBody: 2, stepsOther: 2, failsToReset: 2, resetBp: 9000, resetsToStall: 2 },
    });
    const result = runDecide(squat(6000, { linearSteps: 2 }), [ex('w-724', '02', at(60, 5, 5, 5))], BEGINNER(), rules);
    assertDecision(result, { kind: 'LOAD_UP_LINEAR', load: 6500 });
  });

  test('the reset fraction comes from the rules file: resetBp 8000 resets 62.5 to 50 kg', () => {
    const rules = makeRules({
      'progression.linear': { stepsLowerBody: 1, stepsOther: 1, failsToReset: 2, resetBp: 8000, resetsToStall: 2 },
    });
    const result = runDecide(squat(6250), [ex('w-725', '02', at(62.5, 5, 5, 4)), ex('w-726', '04', at(62.5, 4, 4, 4))], BEGINNER(), rules);
    assertDecision(result, { kind: 'LINEAR_RESET', load: 5000 });
  });
});
