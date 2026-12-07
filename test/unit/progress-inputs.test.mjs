// recalculate() paths that start from the sync's rebased plan, the body weight, the rules file and requests
// (DESIGN.md 4.15; [PRO 2.16] steps 1 to 3 and 10, [PRO 2.17] the no-silent-change invariant, [PRO 2.20] corrections,
// [PRO 2.4] step 5 usable exposures, [PRO 2.22] step 7 requests, [PRO 2.3] T17; [SYN 2.3.9], [SYN 2.4], [SYN 2.5]; E17,
// E18; edge cases 6, 33, 39).
//   No-silent-change: every diff path under /tracks/*/rx, /sessions or /overlays between the parent's (the head's) and
//   the candidate's prescription parts is covered by some changelog item's paths, otherwise the candidate is rejected as
//   an engine bug (SILENT_CHANGE, DESIGN.md 4.14).
//   Corrections: an easier re-decision is applied as a CORRECTION; a harder one and a superseded one are only reported.
//   Adopted edits pin their tracks: the user's values, a new block, and the sync's user-edit decision consumes the
//   track's open exposures (T17). An exposure logged under an older, different prescription is evidence only.
//   Body weight refreshes `bodyweight` on bodyweight-type tracks, with a BODYWEIGHT_UPDATE item when a rendered range
//   changes. A rules change alone is nothing new; APPLY_RULES or new workouts apply it; a decision that differs only
//   because of the rules gets a RULES_UPDATE item.
// The rebased-plan fields beyond {plan, exposures} are open in DESIGN.md 4.15; their shapes are the harness's
// (recalcInput).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, api, at, clone, commit, deepFreeze, makeDatabase, makeExposure, makePlan, makeProfile, makeResolution, makeRules, makeSession,
  makeSlot, makeTrack, recalcInput, runRecalc, toyEntry, uncoveredPaths,
} from './progress-harness.test.mjs';

const BENCH = 'tr-79D0BB3A-1';
const SQUAT = 'tr-D04AC939-1';
const LAST = '2026-11-20T17:00:00Z';

function benchTrack(spec = {}) {
  return makeTrack({
    templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: 8000,
    target: 10, slots: ['A0', 'B0', 'C0'], lastExposureAt: LAST, ...spec,
  });
}
function squatTrack(spec = {}) {
  return makeTrack({
    templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], effort: [1, 2], load: 10000, target: 7,
    slots: ['A1', 'B1', 'C1'], lastExposureAt: LAST, ...spec,
  });
}
function sessionsOf(extra = () => []) {
  return ['A', 'B', 'C'].map((k) => makeSession(k, [
    makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
    makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939' }),
    ...extra(k),
  ]));
}
function plan(spec = {}) {
  return makePlan({
    tracks: spec.tracks ?? [benchTrack(spec.bench), squatTrack()], sessions: spec.sessions ?? sessionsOf(), db: spec.db, profile: spec.profile,
    planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: '2026-09-01T10:00:00Z', ...(spec.runtime ?? {}) },
    header: { createdAt: '2026-11-21T09:00:00Z' },
  });
}

const RUN_AT = '2026-11-24T09:00:00Z';
const track = (candidate, id) => candidate.plan.prescription.tracks[id];
const kinds = (candidate) => candidate.changelog.map((c) => c.kind);
const benchTop = (id = 'w-1122', slot = 'A0', sets = at(80, 12, 12, 12)) =>
  makeExposure({ id, slot, trackId: BENCH, at: '2026-11-22T17:00:00Z', sets });
const covered = (head, candidate) =>
  assert.deepEqual(uncoveredPaths(head.prescription, candidate.plan.prescription, candidate.changelog), [], 'every change against the head is explained');

describe('the no-silent-change check runs against the head (E17, [PRO 2.17])', () => {
  test('a rebased plan that changed bench with no ADOPTED_EDIT to explain it is rejected: SILENT_CHANGE', () => {
    const head = plan();
    const rebasedPlan = clone(head);
    rebasedPlan.prescription.tracks[BENCH].rx.load = 8500;
    const input = recalcInput({ plan: head, rebased: { plan: rebasedPlan }, exposures: [benchTop('w-1122', 'A0', at(85, 10, 10, 10))], runAt: RUN_AT });
    deepFreeze(input.plan);
    deepFreeze(input.rebased);
    assert.throws(() => api('recalculate')(input), (error) => error?.code === 'SILENT_CHANGE');
  });

  test('the same rebased change explained by its ADOPTED_EDIT item passes', () => {
    const head = plan();
    const rebasedPlan = clone(head);
    rebasedPlan.prescription.tracks[BENCH].rx.load = 8500;
    const adopted = [{
      scope: { session: 'A', slot: 'A0', trackId: BENCH }, paths: [`/tracks/${BENCH}/rx`], from: { load: 8000 }, to: { load: 8500 },
      reason: { code: 'USER_EDIT', params: {} },
    }];
    const candidate = runRecalc({
      plan: head, rebased: { plan: rebasedPlan, adopted, pinned: [BENCH] }, exposures: [benchTop('w-1122', 'A0', at(85, 10, 10, 10))], runAt: RUN_AT,
    });
    assert.ok(kinds(candidate).includes('ADOPTED_EDIT'));
    covered(head, candidate);
  });
});

describe('corrections to consumed workouts through the sync repair (E18, [PRO 2.20], [SYN 2.3.9])', () => {
  // E18: head v7's bench LOAD_UP 60 -> 62.5 kg, target 11 -> 8, came from w12 (60 x 12, 12, 12; state before 60 kg,
  // target 11). w12's third set became 10, so the re-run decision is HOLD at 60 kg, target 11: easier, applied.
  const head = () => plan({ bench: { load: 6250, target: 8, lastAnchor: 6000 } });
  const corrected = () => benchTrack({ load: 6000, target: 11, lastAnchor: 6000 });
  const repair = (result, stateAfter) => ({
    decisionId: `run-0006/${BENCH}`, trackId: BENCH, result, ...(stateAfter ? { stateAfter } : {}),
    from: { load: 6250, target: 8 }, to: { load: 6000, target: 11 },
  });

  test('easier: applied as a CORRECTION, bench 62.5 -> 60 kg, target 8 -> 11', () => {
    const h = head();
    const candidate = runRecalc({ plan: h, rebased: { repairs: [repair('corrected', corrected())] }, exposures: [], runAt: RUN_AT });
    assert.equal(track(candidate, BENCH).rx.load, 6000);
    assert.equal(track(candidate, BENCH).rx.target, 11);
    const items = candidate.changelog.filter((c) => c.kind === 'CORRECTION');
    assert.equal(items.length, 1);
    assert.ok(items[0].paths.some((p) => `/tracks/${BENCH}/rx`.startsWith(p) || p.startsWith(`/tracks/${BENCH}/rx`)));
    assert.equal(candidate.kind, 'prescription');
    covered(h, candidate);
  });

  // R-09-001, R-09-010, R-09-015 (Stage 7 audit): the sync's rebase writes the corrected track into the plan it hands
  // over ([SYN 2.3.9]; engine/sync/reconcile.mjs `applyRepairs`, the repair's `stateAfter` is the rebased track), so the
  // change between the head and the rebased plan is the rebase's own, explained by its CORRECTION item. Before the fix
  // only ADOPTED_EDIT items could explain a rebase change, and a deleted or amended processed workout ended the run
  // with SILENT_CHANGE (exit 70).
  test('the rebase\'s form: the rebased plan holds the corrected track, and its CORRECTION item explains it (no SILENT_CHANGE)', () => {
    const h = head();
    const rebasedPlan = clone(h);
    rebasedPlan.prescription.tracks[BENCH] = corrected();
    const candidate = runRecalc({ plan: h, rebased: { plan: rebasedPlan, repairs: [repair('corrected', corrected())] }, exposures: [], runAt: RUN_AT });
    assert.equal(track(candidate, BENCH).rx.load, 6000);
    assert.equal(track(candidate, BENCH).rx.target, 11);
    assert.deepEqual(candidate.changelog.filter((c) => c.kind === 'CORRECTION').map((c) => c.scope.trackId), [BENCH]);
    assert.equal(candidate.kind, 'prescription');
    covered(h, candidate);
  });

  test('a CORRECTION explains only its own track: another rebased change with no item of its own is still SILENT_CHANGE', () => {
    const h = head();
    const rebasedPlan = clone(h);
    rebasedPlan.prescription.tracks[BENCH] = corrected();
    rebasedPlan.prescription.tracks[SQUAT].rx.load = 9500;
    const input = recalcInput({ plan: h, rebased: { plan: rebasedPlan, repairs: [repair('corrected', corrected())] }, exposures: [], runAt: RUN_AT });
    deepFreeze(input.plan);
    deepFreeze(input.rebased);
    assert.throws(() => api('recalculate')(input), (error) => error?.code === 'SILENT_CHANGE' && error.details?.paths?.includes(`/tracks/${SQUAT}/rx/load`));
  });

  for (const result of ['kept', 'superseded']) {
    test(`${result === 'kept' ? 'harder' : 'superseded'}: only reported, bench stays 62.5 kg, target 8`, () => {
      const candidate = runRecalc({ plan: head(), rebased: { repairs: [repair(result)] }, exposures: [], runAt: RUN_AT });
      assert.equal(track(candidate, BENCH).rx.load, 6250);
      assert.equal(track(candidate, BENCH).rx.target, 8);
      assert.ok(!kinds(candidate).includes('CORRECTION'));
    });
  }
});

// Stage 6 finding p9-app-edits FR-02 (T17; §9 "reset the rep target toward the bottom of the range"): a heavier weight
// the user set in the app, kept, restarts the rep target at the range's floor. The rebase makes the restart (the sync
// design's 2.3.9, `targetRestart` on the adopted item); recalculation keeps it: the pinned track's workout at the old
// load is evidence only, so nothing raises the target back. P9's Chest Press (Machine): 35 kg on the 5 kg stack, base
// 8-12 shown 8-14 at 35 kg (top(35) = ceil((4000 x 39 - 3500 x 31) / 3500) = 14), target 13, done 13, 13, 14; the user's 40
// kg kept: target 8, shown 8-13 at 40 kg (ceil((4500 x 39 - 4000 x 31) / 4000) = 13).
describe('a kept heavier weight restarts the rep target, and recalculation keeps it (Stage 6 finding p9-app-edits FR-02)', () => {
  const PRESS = 'tr-7EB3F7C3-1';
  test('35 kg, target 13, sets 13, 13, 14, the user\'s 40 kg kept: the candidate holds 40 kg at target 8 (8-13), never 13', () => {
    const tracks = [makeTrack({ templateId: '7EB3F7C3', entryId: 'chest_press_machine', grid: GRID.STACK, range: [8, 12], load: 3500, target: 13, shownTop: 14, effort: [1, 2], slots: ['A0', 'B0'], role: 'accessory', lastExposureAt: LAST })];
    const sessions = ['A', 'B'].map((k) => makeSession(k, [makeSlot({ key: `${k}0`, entryId: 'chest_press_machine', templateId: '7EB3F7C3' })]));
    const head = plan({ tracks, sessions });
    const rebasedPlan = clone(head);
    Object.assign(rebasedPlan.prescription.tracks[PRESS].rx, { load: 4000, target: 8 });
    const restart = { from: 13, to: 8 };
    const adopted = [{
      kind: 'values', scope: { session: 'A', slot: 'A0', trackId: PRESS }, paths: [`/tracks/${PRESS}/rx`], from: { load: 3500, target: 13 }, to: { load: 4000, target: 8 },
      reason: { code: 'APP_EDIT', params: { items: ['V1'], classes: ['value'], targetRestart: restart } },
    }];
    const done = makeExposure({ id: 'w-1122', slot: 'A0', trackId: PRESS, at: '2026-11-22T17:00:00Z', sets: at(35, 13, 13, 14) });
    const candidate = runRecalc({ plan: head, rebased: { plan: rebasedPlan, adopted, pinned: [PRESS] }, exposures: [done], runAt: RUN_AT });
    const press = track(candidate, PRESS);
    assert.deepEqual([press.rx.load, press.rx.target, press.rx.repRange], [4000, 8, [8, 13]]);
    const item = candidate.changelog.find((c) => c.kind === 'ADOPTED_EDIT' && c.scope?.trackId === PRESS);
    assert.deepEqual(item?.reason.params.targetRestart, restart, 'the restart is told with the user\'s change');
    assert.ok(!candidate.changelog.some((c) => c.scope?.trackId === PRESS && Number.isInteger(c.to?.target) && c.to.target > 8), 'nothing raises the target back');
    covered(head, candidate);
  });
});

describe('adopted edits pin their tracks (T17, [SYN 2.4] step 3, [SYN 2.5] step 1, edge case 33)', () => {
  // The user typed 85 kg for bench in the app; phase 3 adopted it (the rebased plan holds it) and pinned the track. This
  // run's bench workout, 80 x 12, 12, 12, would load up to 82.5 kg if it were decided by the rules.
  function adoptedRun() {
    const head = plan({ bench: { blockBest: { load: 8000, sum: 33 }, counters: { noProgress: 2, noProgressSince: 'w-1' } } });
    const rebasedPlan = clone(head);
    rebasedPlan.prescription.tracks[BENCH].rx.load = 8500;
    const adopted = [{
      scope: { session: 'A', slot: 'A0', trackId: BENCH }, paths: [`/tracks/${BENCH}/rx`], from: { load: 8000 }, to: { load: 8500 },
      reason: { code: 'USER_EDIT', params: {} },
    }];
    const exposure = benchTop();
    const candidate = runRecalc({ plan: head, rebased: { plan: rebasedPlan, adopted, pinned: [BENCH] }, exposures: [exposure], runAt: RUN_AT });
    return { head, candidate, key: `${exposure.workoutId}@${exposure.slotKey}` };
  }

  test("the user's values stay (85 kg), with a new block; no LOAD_UP from the pinned track's workout", () => {
    const { head, candidate } = adoptedRun();
    const bench = track(candidate, BENCH);
    assert.equal(bench.rx.load, 8500);
    assert.equal(bench.blockBest, null, 'new block');
    assert.equal(bench.counters.noProgress, 0);
    assert.ok(kinds(candidate).includes('ADOPTED_EDIT'));
    assert.ok(!candidate.changelog.some((c) => c.kind === 'LOAD_UP' && c.scope?.trackId === BENCH));
    covered(head, candidate);
  });

  test("the track's open exposure is consumed by a user-edit decision ([SYN 2.3.9] 'source: \"user-edit\"')", () => {
    const { candidate, key } = adoptedRun();
    const stored = candidate.plan.runtime.exposures[key];
    assert.ok(stored, 'the exposure is consumed');
    assert.equal(typeof stored.decisionId, 'string');
    assert.equal(candidate.plan.runtime.decisions[stored.decisionId]?.source, 'user-edit');
  });
});

describe('a workout logged late under an older, different prescription is evidence only ([PRO 2.4] step 5, edge case 6)', () => {
  test('80 x 12, 12, 12 marked evidence only: no LOAD_UP, the exposure is consumed, the skip streak resets (a state version)', () => {
    const head = plan({ bench: { counters: { skipStreak: 1 } } });
    const exposure = benchTop();
    const key = `${exposure.workoutId}@${exposure.slotKey}`;
    const candidate = runRecalc({ plan: head, rebased: { evidenceOnly: [key] }, exposures: [exposure], runAt: RUN_AT });
    const bench = track(candidate, BENCH);
    assert.equal(bench.rx.load, 8000);
    assert.equal(bench.rx.target, 10);
    assert.equal(bench.counters.skipStreak, 0, 'any exposure, even an evidence-only one, resets the skip streak');
    assert.ok(candidate.plan.runtime.exposures[key]?.decisionId, 'consumed');
    assert.equal(candidate.kind, 'state', 'consumed workouts with no rendered change');
  });
});

describe('body weight from the sync ([PRO 2.16] step 3, E15)', () => {
  // An assisted pull-up entry added to the toy database (template 2C37EC5E, Pull Up (Assisted)); the plan is stamped
  // with that database, so the inputs are unchanged. 25 kg of assistance, 6-10, RIR 1-2. At 80 kg: effective 55 -> 60
  // with one step less assistance, need = ceil((6000 x 37 - 5500 x 31) / 5500) = 10, top 10. At 60 kg: effective 35 ->
  // 40, need = ceil((4000 x 37 - 3500 x 31) / 3500) = ceil(11.29) = 12, top 12.
  const PULL = 'tr-2C37EC5E-1';
  const pullEntry = {
    ...toyEntry('lat_pulldown_cable'), id: 'pull_up_assisted', name: 'Pull Up (Assisted)',
    hevy: { ...toyEntry('lat_pulldown_cable').hevy, templateId: '2C37EC5E', title: 'Pull Up (Assisted)', type: 'bodyweight_assisted' },
    swaps: [], cautions: [],
  };
  const db = makeDatabase({}, [pullEntry]);
  const pullPlan = () => plan({
    db,
    tracks: [benchTrack(), squatTrack(), makeTrack({
      templateId: '2C37EC5E', entryId: 'pull_up_assisted', templateType: 'bodyweight_assisted', grid: GRID.ASSIST, range: [6, 10],
      effort: [1, 2], load: 2500, target: 8, bodyweight: 8000, slots: ['A2', 'B2', 'C2'], role: 'accessory', lastExposureAt: LAST,
    })],
    sessions: sessionsOf((k) => [makeSlot({ key: `${k}2`, entryId: 'pull_up_assisted', templateId: '2C37EC5E', templateType: 'bodyweight_assisted' })]),
  });

  test('a new body weight of 60 kg refreshes bodyweight and the range 6-10 -> 6-12: a BODYWEIGHT_UPDATE item', () => {
    const head = pullPlan();
    const candidate = runRecalc({ plan: head, db, exposures: [], runAt: RUN_AT, bodyWeight: { date: '2026-11-23', weightKg: 60 } });
    const pull = track(candidate, PULL);
    assert.equal(pull.bodyweight, 6000);
    assert.deepEqual(pull.rx.repRange, [6, 12]);
    assert.equal(pull.rx.load, 2500, 'the assistance is unchanged');
    const items = candidate.changelog.filter((c) => c.kind === 'BODYWEIGHT_UPDATE');
    assert.equal(items.length, 1);
    assert.equal(items[0].scope.trackId, PULL);
    covered(head, candidate);
  });

  test('the body weight already recorded changes nothing: nothing new', () => {
    const head = pullPlan();
    const candidate = runRecalc({ plan: head, db, exposures: [], runAt: RUN_AT, bodyWeight: { date: '2026-11-23', weightKg: 80 } });
    assert.equal(candidate.kind, 'none');
    assert.deepEqual(candidate.plan.prescription, head.prescription);
  });
});

describe('a changed rules file ([PRO 2.16] "Rules policy", [PRO 2.22] step 4, edge case 39)', () => {
  // These runs give no taxonomy, so they use rules whose effect does not depend on an exercise's class. (With the
  // taxonomy the run also checks C7 to C12 on the head, which this two-exercise plan would not pass.)
  // The head already holds a moderate knee injury: the squat (knee stress 2) carries the knee caution and one more rep
  // in reserve (effort 2-3, 95 kg). The tuned rules add 2 reps in reserve at stress 2 instead of 1.
  const tunedExtra = makeRules({ 'effort.injuryExtraRir': { atStress: 2, add: 2 } });
  const KNEE = {
    region: 'knee', severity: 'moderate', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false,
    description: 'synthetic test injury', professionalAdvice: null,
  };
  const injuredHead = () => {
    const sessions = sessionsOf();
    for (const s of sessions) Object.assign(s.slots[1], { cautionIds: ['knees_follow_toes'], extraRir: 1 });
    return plan({ tracks: [benchTrack(), squatTrack({ effort: [2, 3], load: 9500 })], sessions, profile: { injuries: [KNEE] } });
  };

  test('a rules change alone is nothing new: kind none, the prescription unchanged', () => {
    const head = injuredHead();
    const candidate = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, rules: tunedExtra });
    assert.equal(candidate.kind, 'none');
    assert.deepEqual(candidate.plan.prescription, head.prescription);
  });

  test('APPLY_RULES applies it: squat extraRir 2, effort 3-4, load floor(9500 x 39 / 40) -> 92.5 kg, one REFIT item (INPUT_CHANGE)', () => {
    const head = injuredHead();
    const candidate = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, rules: tunedExtra, requests: [{ kind: 'APPLY_RULES' }] });
    const squat = track(candidate, SQUAT);
    assert.deepEqual(squat.rx.effort, { rirMin: 3, rirMax: 4 });
    assert.deepEqual(squat.base.effort, { rirMin: 3, rirMax: 4 });
    // Target 7, rirOld 2, k 1: floor(9500 x (30 + 7 + 2) / (30 + 7 + 2 + 1)) = 9262, on the bar grid in the easier direction.
    assert.equal(squat.rx.load, 9250);
    for (const s of candidate.plan.prescription.sessions) {
      const slot = s.slots.find((x) => x.trackId === SQUAT);
      assert.equal(slot.extraRir, 2, `${slot.key} extraRir`);
      assert.deepEqual(slot.cautionIds, ['knees_follow_toes']);
    }
    const refits = candidate.changelog.filter((c) => c.kind === 'REFIT');
    assert.deepEqual(refits.map((c) => [c.scope?.trackId, c.reason.code]), [[SQUAT, 'INPUT_CHANGE']]);
    assert.deepEqual(track(candidate, BENCH).rx, head.prescription.tracks[BENCH].rx, 'bench (knee stress 0) is untouched');
    assert.equal(candidate.plan.versions.rules.hash, tunedExtra.hash, 'the candidate records the rules it used');
    covered(head, candidate);
  });

  test('a decision that differs only because of the rules gets a RULES_UPDATE item: the lateral raise top 20 -> 19 at an unchanged 8 kg', () => {
    // Lateral Raise (Dumbbell) on the 2 kg list at 8 kg, 10-15, repsCap 30, at the generator's intermediate effort 0-2
    // for a failure-low-risk small isolation ([GEN 2.7]): need = ceil((1000 x 40 - 800 x 30) / 800) = 20, so 10-20.
    // The tuned rules cap small isolations at 19 reps: 10-19 at the same load. 8 x 13, 12, 12 at target 13 holds under
    // both rules. The changed rules open the re-fit's gate (the head's stamp names R), and the re-fit after the
    // decision finds the raise as the generator gives it, so the decision's RULES_UPDATE is the raise's only item.
    const RAISE = 'tr-422B08F1-1';
    const capped = makeRules({ 'loadReps.smallIsolationMaxReps': 19 });
    const head = plan({
      tracks: [benchTrack(), squatTrack(), makeTrack({
        templateId: '422B08F1', entryId: 'lateral_raise_dumbbell', grid: GRID.DB, range: [10, 15], effort: [0, 2], repsCap: 30, load: 800,
        target: 13, shownTop: 20, slots: ['A2', 'B2', 'C2'], role: 'accessory', lastExposureAt: LAST,
      })],
      sessions: sessionsOf((k) => [makeSlot({ key: `${k}2`, entryId: 'lateral_raise_dumbbell', templateId: '422B08F1' })]),
    });
    const exposure = makeExposure({ id: 'w-1122', slot: 'A2', trackId: RAISE, at: '2026-11-22T17:00:00Z', sets: at(8, 13, 12, 12) });
    const candidate = runRecalc({ plan: head, exposures: [exposure], runAt: RUN_AT, rules: capped });
    const raise = track(candidate, RAISE);
    assert.equal(raise.rx.load, 800);
    assert.deepEqual(raise.rx.repRange, [10, 19]);
    const items = candidate.changelog.filter((c) => c.scope?.trackId === RAISE);
    assert.deepEqual(items.map((c) => c.kind), ['RULES_UPDATE']);
    covered(head, candidate);
    const decision = candidate.plan.runtime.decisions[candidate.plan.runtime.exposures['w-1122@A2'].decisionId];
    assert.equal(decision.rulesVersion, capped.version, 'the decision records the rules in use');
  });
});

describe('RESTORE_ROUTINE_NOTE ([PRO 2.22] step 7, DESIGN.md 10.3)', () => {
  test("drops session A's pasted lines; the item covers that path; the routine note payload changes (prescription)", () => {
    const sessions = sessionsOf();
    sessions[0].userRoutineLines = ['Bring the lifting belt'];
    sessions[1].userRoutineLines = ['Park on level 2'];
    const head = plan({ sessions });
    const candidate = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, requests: [{ kind: 'RESTORE_ROUTINE_NOTE', session: 'A' }] });
    const [a, b] = candidate.plan.prescription.sessions;
    assert.deepEqual(a.userRoutineLines, []);
    assert.deepEqual(b.userRoutineLines, ['Park on level 2'], 'only the named session');
    assert.ok(candidate.changelog.some((c) => c.paths.some((p) => '/sessions/0/userRoutineLines'.startsWith(p))));
    assert.equal(candidate.kind, 'prescription');
    covered(head, candidate);
    assert.ok(!JSON.stringify(candidate.changelog).includes('Bring the lifting belt'), 'the changelog never carries the text');
  });
});

describe('local-only mode: every resolved entry is available_unverified ([TAX T4], DESIGN.md C1)', () => {
  const db = makeDatabase();
  const resolution = makeResolution(db, { status: 'available_unverified' });

  test('a top-of-range bench workout loads up as usual: no swap, re-fit or restructure', () => {
    const head = plan();
    const candidate = runRecalc({ plan: head, db, resolution, exposures: [benchTop()], runAt: RUN_AT });
    assert.equal(track(candidate, BENCH).rx.load, 8250);
    for (const kind of ['SWAP', 'REFIT', 'RESTRUCTURE', 'RETIRED']) assert.ok(!kinds(candidate).includes(kind), kind);
    assert.equal(candidate.proposals.filter((p) => p.kind === 'SAFETY_SWAP' || p.kind === 'PROFILE_RESTRUCTURE').length, 0);
    for (const s of candidate.plan.prescription.sessions) {
      assert.deepEqual(s.slots.map((x) => x.entryId), ['bench_press_barbell', 'squat_barbell'], `session ${s.key} keeps its exercises`);
    }
  });

  test('nothing new stays nothing new', () => {
    const head = plan();
    const candidate = runRecalc({ plan: head, db, resolution, exposures: [], runAt: RUN_AT });
    assert.equal(candidate.kind, 'none');
  });
});

describe('FIND_WORKING_WEIGHT answered ENTER_A_WEIGHT with a weight in freeText (S4-14-RR2-09; [PRO 2.3] T3, T4; DESIGN.md 4.15 answers and freeText, 5.4)', () => {
  // Incline Bench Press (Dumbbell), 3 x 8-12 on the lifter's 2 kg dumbbell list, is CALIBRATING with one calibration run;
  // a workout logged with no weight is its second, which asks FIND_WORKING_WEIGHT (T4). The next run's answers file
  // gives ENTER_A_WEIGHT and the weight "as the user logs it" (per dumbbell, or the pair's total under the pair_total
  // convention): recalculate puts it on the track's grid in the easier direction and ends the calibration with a
  // CALIBRATED item; a value it cannot read leaves the question open. 23 kg per dumbbell -> 22 kg; top(22 kg) at r = 1:
  // need = ceil((2400 x 39 - 2200 x 31) / 2200) = ceil(11.55) = 12 -> 8-12.
  const INCLINE = 'tr-07B38369-1';
  function calibratingPlan(convention) {
    return plan({
      tracks: [benchTrack(), makeTrack({
        templateId: '07B38369', entryId: 'incline_press_dumbbell', grid: GRID.DB, range: [8, 12], load: null, target: 8, slots: ['A1', 'B1', 'C1'],
        role: 'accessory', state: 'CALIBRATING', counters: { calibrationRuns: 1 },
      })],
      sessions: ['A', 'B', 'C'].map((k) => makeSession(k, [
        makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
        makeSlot({ key: `${k}1`, entryId: 'incline_press_dumbbell', templateId: '07B38369' }),
      ])),
      profile: { equipment: { ...makeProfile().equipment, dumbbellConvention: convention } },
    });
  }
  function asked(convention = 'per_dumbbell') {
    const unweighed = makeExposure({ id: 'w-1122', slot: 'A1', trackId: INCLINE, at: '2026-11-22T17:00:00Z', sets: at(null, 10, 10, 10) });
    const first = runRecalc({ plan: calibratingPlan(convention), exposures: [unweighed], runAt: '2026-11-23T09:00:00Z' });
    const q = Object.values(first.plan.runtime.questions).find((x) => x.kind === 'FIND_WORKING_WEIGHT');
    assert.ok(q, 'the second calibration run asks FIND_WORKING_WEIGHT (T4)');
    assert.equal(q.scope.trackId, INCLINE);
    return { head: commit(first), q };
  }
  const answer = ({ head, q }, text) => runRecalc({
    plan: head, exposures: [], runAt: RUN_AT, answers: { [q.questionId]: 'ENTER_A_WEIGHT' }, freeText: { [q.questionId]: text },
  });

  test('"23" (per dumbbell): 22 kg, shown 8-12, PROGRESSING, the question closed, a CALIBRATED item for the track', () => {
    const found = asked();
    const candidate = answer(found, '23');
    const incline = track(candidate, INCLINE);
    assert.equal(incline.rx.load, 2200);
    assert.deepEqual(incline.rx.repRange, [8, 12]);
    assert.equal(incline.state, 'PROGRESSING');
    assert.ok(!Object.hasOwn(candidate.plan.runtime.questions, found.q.questionId), 'the question is answered');
    assert.ok(candidate.changelog.some((c) => c.kind === 'CALIBRATED' && c.paths.some((p) => `/tracks/${INCLINE}/rx`.startsWith(p))), 'a CALIBRATED item covers the load');
    assert.equal(candidate.kind, 'prescription');
    covered(found.head, candidate);
    assert.equal(commit(candidate).validation.passed, true, 'the entered load is a grid load (C15) and the candidate passes');
  });

  test('"46" under the pair_total convention is 23 kg per dumbbell: 22 kg', () => {
    const candidate = answer(asked('pair_total'), '46');
    assert.equal(track(candidate, INCLINE).rx.load, 2200);
  });

  test('a value that cannot be read ("about twenty") leaves the question open and the track calibrating', () => {
    const found = asked();
    const candidate = answer(found, 'about twenty');
    assert.ok(Object.hasOwn(candidate.plan.runtime.questions, found.q.questionId), 'the question stays open');
    assert.equal(track(candidate, INCLINE).rx.load, null);
    assert.equal(track(candidate, INCLINE).state, 'CALIBRATING');
    assert.ok(!kinds(candidate).includes('CALIBRATED'));
  });
});

describe('a REFRESH_NOTES request alone builds a state candidate (S4-14-RR2-09; DESIGN.md 4.15 "a REFRESH_NOTES run ... builds a state candidate", 4.19; [PRO 2.17])', () => {
  // The candidate's kind reads the rendered prescription without notes, so the request changes no prescription path;
  // the note step renders HOW and SWAP again afterwards, and a changed note makes the version a prescription version
  // (asPrescriptionVersion, with noteVersion its version).
  test('kind state, a state header with the parent\'s noteVersion, the prescription unchanged', () => {
    const head = plan();
    const candidate = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, requests: [{ kind: 'REFRESH_NOTES' }] });
    assert.equal(candidate.kind, 'state', 'not "nothing new": the note step must run');
    assert.equal(candidate.plan.header.kind, 'state');
    assert.equal(candidate.plan.header.version, head.header.version + 1);
    assert.equal(candidate.plan.header.noteVersion, head.header.noteVersion, 'a state version keeps the routine notes\' version label');
    assert.deepEqual(candidate.plan.prescription, head.prescription);
    const asPrescription = api('asPrescriptionVersion')(deepFreeze(clone(candidate)));
    assert.equal(asPrescription.kind, 'prescription');
    assert.equal(asPrescription.plan.header.noteVersion, candidate.plan.header.version);
  });
});
