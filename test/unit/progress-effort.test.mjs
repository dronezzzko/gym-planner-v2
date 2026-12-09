// Effort ([PRO 2.5], E5, edge cases 15 to 17; rules effort.rpeToRir and effort.dropoffHard; DESIGN.md 16.4 #4).
// Known RIR per set: a failure set is 0 even with an RPE; otherwise floor(10 - RPE), RPE 6 as 4. If any set has a
// known RIR, "harder" means the lowest known RIR is below rirMin, and the check-in does not override it. Otherwise
// "harder" holds when the check-in says sessions felt too hard, or when the reps fell from the first to the last
// evaluated set by at least 2 and at least 25 % of the first while rirMin >= 2. Effort can only hold a load
// increase (TOP becomes TOP_HARD, decision HOLD (CONSOLIDATE)); it never causes one.
//
// E5's track: Bench Press (Barbell), BAR, 60 kg, 3 x 8-12, target 12, top(60) = 12 for every rirMin used here
// (need 10). TOP -> LOAD_UP to 62.5 kg, target 8.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, assertDecision, at, decideContext, makeExposure, makeRules, makeTrack, rpeAt, runDecide, s,
} from './progress-harness.test.mjs';

const bench = (effort) => makeTrack({
  templateId: '79D0BB3A', grid: GRID.BAR, range: [8, 12], effort, repsCap: 15, load: 6000, target: 12,
});
const once = (sets) => [makeExposure({ id: 'w-601', trackId: 'tr-79D0BB3A-1', at: '2026-11-10T17:00:00Z', sets })];
const TOO_HARD = decideContext({ checkin: { sessionsFelt: 'too_hard' } });

const LOAD_UP = { kind: 'LOAD_UP', load: 6250, target: 8 };
const HOLD_HARD = { kind: 'HOLD', reason: 'CONSOLIDATE', load: 6000, target: 12 };

describe('E5: effort without RPE, and how logged effort wins', () => {
  test('12, 12, 12 at RIR 2-3, no effort evidence: TOP, LOAD_UP to 62.5', () => {
    assertDecision(runDecide(bench([2, 3]), once(at(60, 12, 12, 12))), LOAD_UP);
  });

  test('16, 13, 12 at RIR 2-3: a drop of 4 = 25 % of 16 reads as at most 1 RIR < 2: TOP_HARD, HOLD (CONSOLIDATE)', () => {
    assertDecision(runDecide(bench([2, 3]), once(at(60, 16, 13, 12))), HOLD_HARD);
  });

  test('16, 13, 12 at RIR 1-2: the same drop-off does not gate (rirMin 1 is below 2): LOAD_UP', () => {
    assertDecision(runDecide(bench([1, 2]), once(at(60, 16, 13, 12))), LOAD_UP);
  });

  test('14, 12, 12 at RIR 1-2: a drop of 2 = 14.3 % is under 25 %: LOAD_UP', () => {
    assertDecision(runDecide(bench([1, 2]), once(at(60, 14, 12, 12))), LOAD_UP);
  });

  test('12, 12, 12 with the last set typed failure at RIR 1-2: 0 RIR < 1, HOLD', () => {
    const sets = [...at(60, 12, 12), s(60, 12, { type: 'failure' })];
    assertDecision(runDecide(bench([1, 2]), once(sets)), HOLD_HARD);
  });

  test('12, 12, 12 with the last set typed failure at RPE 9: failure beats RPE (0 RIR), HOLD', () => {
    const sets = [...at(60, 12, 12), s(60, 12, { type: 'failure', rpe: 9 })];
    assertDecision(runDecide(bench([1, 2]), once(sets)), HOLD_HARD);
  });

  test('12, 12, 12 at RPE 8, 8.5, 9 and RIR 1-2: RIR 2, 1, 1, the lowest 1 is not below 1: LOAD_UP', () => {
    assertDecision(runDecide(bench([1, 2]), once(rpeAt(60, [12, 8], [12, 8.5], [12, 9]))), LOAD_UP);
  });

  test('12, 12, 12 at RPE 8, 8.5, 9 and RIR 2-3: the lowest 1 is below 2: HOLD', () => {
    assertDecision(runDecide(bench([2, 3]), once(rpeAt(60, [12, 8], [12, 8.5], [12, 9]))), HOLD_HARD);
  });

  test('12, 12, 12 with a "too hard" check-in at RIR 1-2: TOP_HARD, HOLD', () => {
    assertDecision(runDecide(bench([1, 2]), once(at(60, 12, 12, 12)), TOO_HARD), HOLD_HARD);
  });

  test('12, 12, 12 at RPE 8, 8, 8 with a "too hard" check-in: the logged RIR 2 wins, LOAD_UP', () => {
    assertDecision(runDecide(bench([1, 2]), once(rpeAt(60, [12, 8], [12, 8], [12, 8])), TOO_HARD), LOAD_UP);
  });

  test('an "about right" or "too easy" check-in never causes a load increase on an exposure that is not at the top', () => {
    for (const sessionsFelt of ['about_right', 'too_easy']) {
      const result = runDecide(bench([1, 2]), once(at(60, 12, 12, 11)), decideContext({ checkin: { sessionsFelt } }));
      assert.notEqual(result.outcome.kind, 'LOAD_UP', sessionsFelt);
      assert.equal(result.stateAfter.rx.load, 6000, sessionsFelt);
    }
  });
});

describe('E5: isolation to failure (Bicep Curl (Dumbbell), DB, 10-15, RIR 0-2, repsCap 20)', () => {
  const curl = () => makeTrack({
    templateId: '37FCC2BB', grid: GRID.DB, range: [10, 15], effort: [0, 2], repsCap: 20, load: 1200, target: 16, shownTop: 17,
    role: 'accessory',
  });
  const curlOnce = (sets) => [makeExposure({ id: 'w-602', trackId: 'tr-37FCC2BB-1', at: '2026-11-10T17:00:00Z', sets })];
  const small = decideContext({ repClass: 'smallIsolation' });

  test('12 kg x 17, 17, 17 with the last set to failure: 0 RIR is not below 0, LOAD_UP to 14 kg, target 10, range 10-16', () => {
    const sets = [...at(12, 17, 17), s(12, 17, { type: 'failure' })];
    assertDecision(runDecide(curl(), curlOnce(sets), small), { kind: 'LOAD_UP', load: 1400, target: 10, repRange: [10, 16] });
  });
});

describe('RPE readings ([PRO 2.5]; DESIGN.md 16.4 #4: the low end of each band)', () => {
  test('RPE 7.5 reads as 2 RIR, not 3: below a target of RIR 3-4 (HOLD), not below RIR 2-3 (LOAD_UP)', () => {
    const sets = rpeAt(60, [12, 7.5], [12, 7.5], [12, 7.5]);
    assertDecision(runDecide(bench([3, 4]), once(sets)), HOLD_HARD);
    assertDecision(runDecide(bench([2, 3]), once(sets)), LOAD_UP);
  });

  test('RPE 6 reads as 4 RIR ("4+"): not below a target of RIR 4-5; RPE 6.5 reads as 3 and is below it', () => {
    assertDecision(runDecide(bench([4, 5]), once(rpeAt(60, [12, 6], [12, 6], [12, 6]))), LOAD_UP);
    assertDecision(runDecide(bench([4, 5]), once(rpeAt(60, [12, 6.5], [12, 6.5], [12, 6.5]))), HOLD_HARD);
  });

  test('RPE 10 reads as 0 RIR and RPE 9.5 as 0: below a target of RIR 1-2', () => {
    assertDecision(runDecide(bench([1, 2]), once(rpeAt(60, [12, 10], [12, 8], [12, 8]))), HOLD_HARD);
    assertDecision(runDecide(bench([1, 2]), once(rpeAt(60, [12, 9.5], [12, 8], [12, 8]))), HOLD_HARD);
  });

  test('RPE on some sets only: the lowest known RIR decides and drop-off is not used (edge case 16)', () => {
    // 16, 13, 12 would gate by drop-off at RIR 2-3, but the first set's RPE 7 (3 RIR) is known and not below 2.
    const sets = [s(60, 16, { rpe: 7 }), s(60, 13), s(60, 12)];
    assertDecision(runDecide(bench([2, 3]), once(sets)), LOAD_UP);
  });

  test('a known RIR on some sets that is below the target holds, whatever the other sets show', () => {
    const sets = [s(60, 12), s(60, 12), s(60, 12, { rpe: 9 })];
    assertDecision(runDecide(bench([2, 3]), once(sets)), HOLD_HARD);
  });
});

describe('drop-off gate boundaries (effort.dropoffHard: at least 2 reps and 25 %, only when rirMin >= 2)', () => {
  test('a drop of exactly 25 % and 4 reps (16 -> 12) gates; 15 -> 12 (20 %) does not', () => {
    assertDecision(runDecide(bench([2, 3]), once(at(60, 16, 14, 12))), HOLD_HARD);
    assertDecision(runDecide(bench([2, 3]), once(at(60, 15, 13, 12))), LOAD_UP);
  });

  test('the drop is measured from the first to the last evaluated set, not the largest drop', () => {
    // 16, 12, 15: first to last is 1 rep, so no gate although the middle set fell by 4.
    assertDecision(runDecide(bench([2, 3]), once(at(60, 16, 12, 15))), LOAD_UP);
  });

  test('the gate reads the rules file: with minDropBp 3000, a 25 % drop no longer gates', () => {
    const rules = makeRules({ 'effort.dropoffHard': { minDropReps: 2, minDropBp: 3000, minTargetRir: 2 } });
    assertDecision(runDecide(bench([2, 3]), once(at(60, 16, 14, 12)), decideContext(), rules), LOAD_UP);
  });

  test('effort never causes an increase: a hard exposure in the range keeps load and target', () => {
    const result = runDecide(bench([2, 3]), once(rpeAt(60, [11, 10], [11, 10], [11, 10])));
    assert.equal(result.stateAfter.rx.load, 6000);
    assert.notEqual(result.outcome.kind, 'LOAD_UP');
  });
});
