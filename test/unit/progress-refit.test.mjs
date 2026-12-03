// The re-fit of [PRO 2.22] step 4 through recalculate() and refitPlan (DESIGN.md 4.15): the split rule and who formed
// a pair (DESIGN.md 6c restSource and supersetSource; [PRO 2.22] step 4 "rest" bullet, edge cases 76 and 78; DESIGN.md
// 8.1 changes 90, 95 and 96; C16, C17), the effort sub-step with its load drop (R-06-103, R-10-053), the stamp gate
// (DESIGN.md 4.12 inputsHash and stampMatches) and idempotence ([PRO 7] "Profile changes and requests", the re-fit).
//
// The plan: sessions A, B and C, each Squat (Barbell) first. A pairs Seated Cable Row - V Grip (Cable) (first, rest 0)
// with Chest Press (Machine) (last, its round rest 90 s), a pair the plan formed (the generator's 6.11 layout); B pairs
// Lat Pulldown (Cable) (first, timer off) with the chest press (last, 90 s), a pair the user formed in the app in an
// earlier run (supersetSource user, both rests the user's); C holds the row and the press as straight sets at 120 s.
// Every track is a compound of the toy database at the generator's intermediate effort 1-2 ([GEN 2.7]); the rests
// are inside compound rest.ranges [120, 180], so the head passes the validator before any change.
//
// The split rule ([PRO 2.22] step 4): every member of a pair that splits gets the plan's straight-set rest, its rest
// snapped into its class's rest.ranges on rest.grid (the range's low end, 120 s, for the first member's 0 s and a 90 s
// round rest; a rest inside the range stays), with restSource and supersetSource plan, whoever set it. A pair the user
// formed is never split or changed by the re-fit; its C17 failure is the validator's question (not recalculate's).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, GRID_ANSWERS, PAIR_TRACKS, R, TAXONOMY, api, clone, commit, deepFreeze, makeDatabase, makePlan, makeProfile, makeResolution,
  makeRules, makeSession, makeSlot, makeTrack, pairFields, pairPlan, pathCovered, recordingGenerator, runRecalc, slotOf, straightPlan,
  toyEntry, uncoveredPaths,
} from './progress-harness.test.mjs';

const { SQUAT, ROW, PRESS, PULL } = PAIR_TRACKS;
const RUN_AT = '2026-11-24T09:00:00Z';
const LAST = '2026-11-20T17:00:00Z';
// First applied 10 days before RUN_AT: a window under 14 days gives no plan-level signal ([PRO 2.13]).
const ACTIVE_FROM = '2026-11-14T10:00:00Z';

const covered = (head, candidate) =>
  assert.deepEqual(uncoveredPaths(head.prescription, candidate.plan.prescription, candidate.changelog), [], 'every change against the head is explained');
const refits = (candidate) => candidate.changelog.filter((c) => c.kind === 'REFIT');

describe('the split rule: "no supersets" splits the pair the plan formed (edge case 76, DESIGN.md 8.1 changes 90 and 95)', () => {
  const run = (spec = {}) => {
    const head = pairPlan(spec);
    return { head, candidate: runRecalc({ plan: head, exposures: [], runAt: RUN_AT, profileChanges: { supersets: 'no' } }) };
  };

  test('the row (0 s) and the chest press (round rest 90 s) both get 120 s, restSource and supersetSource plan, no pair', () => {
    const { head, candidate } = run();
    assert.equal(candidate.plan.profile.supersets, 'no');
    assert.deepEqual(pairFields(slotOf(candidate, 'A1')), straightPlan(120));
    assert.deepEqual(pairFields(slotOf(candidate, 'A2')), straightPlan(120));
    assert.deepEqual(candidate.plan.prescription.sessions[2], head.prescription.sessions[2], 'session C (straight sets) is unchanged');
    covered(head, candidate);
  });

  test("the split's REFIT item (auto, PROFILE_CHANGE) covers each member's supersetGroup and restSeconds", () => {
    const { candidate } = run();
    const item = (c) => c.kind === 'REFIT' && c.auto === true && c.reason.code === 'PROFILE_CHANGE';
    for (const path of ['/sessions/0/slots/1/supersetGroup', '/sessions/0/slots/1/restSeconds', '/sessions/0/slots/2/supersetGroup', '/sessions/0/slots/2/restSeconds']) {
      assert.ok(pathCovered(candidate, path, item), `${path} is in the split's REFIT item`);
    }
    assert.ok(!JSON.stringify(refits(candidate).map((c) => c.reason)).includes('"no"'), 'the reason names the changed field, never its value');
  });

  test('a row the user swapped in the app (0 s, restSource user) is split the same: 120 s, restSource plan', () => {
    const { head, candidate } = run({ a1: { restSource: 'user' } });
    assert.deepEqual(pairFields(slotOf(candidate, 'A1')), straightPlan(120));
    assert.deepEqual(pairFields(slotOf(candidate, 'A2')), straightPlan(120));
    assert.ok(pathCovered(candidate, '/sessions/0/slots/1/restSource', (c) => c.kind === 'REFIT'), 'the source change is in the REFIT item');
    covered(head, candidate);
  });

  test('a chest press the user swapped in (its inherited 90 s, restSource user) gets 120 s, now the plan\'s', () => {
    const { head, candidate } = run({ a2: { restSource: 'user' } });
    assert.deepEqual(pairFields(slotOf(candidate, 'A2')), straightPlan(120));
    covered(head, candidate);
  });

  test('a chest press whose timer the user set to 150 s while paired keeps 150 s (inside [120, 180]), now the plan\'s', () => {
    const { head, candidate } = run({ a2: { restSeconds: 150, restSource: 'user' } });
    assert.deepEqual(pairFields(slotOf(candidate, 'A2')), straightPlan(150));
    assert.deepEqual(pairFields(slotOf(candidate, 'A1')), straightPlan(120));
    covered(head, candidate);
  });
});

describe('a pair the user formed is never split or changed by the re-fit (edge case 78, DESIGN.md 8.1 change 96, C17)', () => {
  test('"no supersets" at the check-in: B\'s pair keeps its group, rests and sources, while A\'s plan pair splits', () => {
    const head = pairPlan();
    const candidate = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, profileChanges: { supersets: 'no' } });
    for (const key of ['B1', 'B2']) {
      assert.deepEqual(pairFields(slotOf(candidate, key)), pairFields(head.prescription.sessions[1].slots.find((s) => s.key === key)), `${key} is as the user left it`);
    }
    assert.ok(!candidate.changelog.some((c) => c.kind === 'REFIT' && c.paths.some((p) => p.startsWith('/sessions/1/'))), 'no REFIT path touches session B');
    assert.equal(slotOf(candidate, 'A1').supersetGroup, null, "the plan's pair splits in the same run");
  });

  test('a database release that puts the chest press above superset.maxFatigue: A\'s plan pair splits (INPUT_CHANGE), B\'s stays', () => {
    const head = pairPlan();
    const release = makeDatabase({ chest_press_machine: { fatigue: 'high' } });
    const candidate = runRecalc({ plan: head, db: release, exposures: [], runAt: RUN_AT, requests: [{ kind: 'APPLY_RULES' }] });
    assert.deepEqual(pairFields(slotOf(candidate, 'A1')), straightPlan(120));
    assert.deepEqual(pairFields(slotOf(candidate, 'A2')), straightPlan(120));
    assert.ok(pathCovered(candidate, '/sessions/0/slots/1/supersetGroup', (c) => c.kind === 'REFIT' && c.reason.code === 'INPUT_CHANGE'));
    for (const key of ['B1', 'B2']) {
      assert.deepEqual(pairFields(slotOf(candidate, key)), pairFields(head.prescription.sessions[1].slots.find((s) => s.key === key)), `${key} is as the user left it`);
    }
    covered(head, candidate);
  });
});

describe('the stamp gate and idempotence ([PRO 2.22] step 4, DESIGN.md 4.12 stampMatches, 4.15 refitPlan)', () => {
  const refitPlan = (plan, profile, extra = {}) => {
    const db = extra.db ?? makeDatabase();
    return api('refitPlan')(deepFreeze(clone(plan)), {
      profile: deepFreeze(clone(profile)), db, rules: extra.rules ?? R, resolution: makeResolution(db), taxonomy: TAXONOMY,
      stamp: deepFreeze(clone(plan.validation)), mode: extra.mode ?? 'recalc',
    });
  };

  test('refitPlan with the head\'s own profile and inputs changes nothing: the stamp still matches', () => {
    const head = pairPlan();
    const out = refitPlan(head, head.profile);
    assert.deepEqual(out.plan.prescription, head.prescription);
    assert.deepEqual(out.changelog, []);
  });

  test('refitPlan under the changed profile splits the plan\'s pair, and re-fitting its result changes nothing', () => {
    const head = pairPlan();
    const profile = { ...clone(head.profile), supersets: 'no' };
    const once = refitPlan(head, profile);
    const a = once.plan.prescription.sessions[0].slots;
    assert.deepEqual(pairFields(a[1]), straightPlan(120));
    assert.deepEqual(pairFields(a[2]), straightPlan(120));
    assert.ok(once.changelog.some((c) => c.kind === 'REFIT'));
    const twice = refitPlan({ ...once.plan, validation: head.validation }, profile);
    assert.deepEqual(twice.plan.prescription, once.plan.prescription, 'a re-fitted plan re-fits to itself');
    assert.ok(!twice.changelog.some((c) => c.kind === 'REFIT' && c.paths.length > 0 && JSON.stringify(c.from) !== JSON.stringify(c.to)), 'no change the second time');
  });

  test('the committed re-fitted head under the same profile and inputs: the next run has no REFIT and changes nothing', () => {
    // Without the user's pair, which "no supersets" would leave to an unanswered validator question.
    const first = runRecalc({ plan: pairPlan({ userPair: false }), exposures: [], runAt: RUN_AT, profileChanges: { supersets: 'no' } });
    const head = commit(first);
    const next = runRecalc({ plan: head, exposures: [], runAt: '2026-11-25T09:00:00Z', requests: [{ kind: 'APPLY_RULES' }] });
    assert.deepEqual(refits(next), []);
    assert.deepEqual(next.plan.prescription.sessions, head.prescription.sessions);
  });

  test('the withheld-decision form (C3-NEW-1, DESIGN.md 8.1 change 118): the re-fit of a 100 kg stateBefore drops from 100 kg, never from the step it withholds', () => {
    // Squat 6-10 at 100 kg, target 7, effort 1-2. The health flag is a medical reason, so the re-fit first moves the
    // range up to start at the floor 8 (DESIGN.md 8.12 medicalPrescription, Stage 6 P6-01: 6-10 -> 8-12) with the load
    // of a range change, floor(10000 x (30 + 7 + 1) / (30 + 8 + 1 + 1)) = 9500 -> 95 kg at target 8; then it raises the
    // RIR floor to 2 (k = 1, [GEN 2.7]: +1 conservative, health floor 2): floor(9500 x (30 + 8 + 1) / (30 + 8 + 1 + 1))
    // = 9262 -> 92.5 kg on the bar. From the 102.5 kg a load-up decision would give, the same steps give
    // floor(10250 x 38 / 40) = 9737 -> 97.5 kg, then floor(9750 x 39 / 40) = 9506 -> 95 kg.
    const head = pairPlan();
    const screen = { heartCondition: true, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false };
    const profile = { ...clone(head.profile), health: { screen, flag: true, clearance: 'recommended' }, conservative: { value: true, reasons: ['health_flag'] } };
    const out = refitPlan(head, profile);
    const squat = out.plan.prescription.tracks[SQUAT];
    assert.equal(squat.rx.load, 9250);
    assert.deepEqual(squat.base.repRange, [8, 12]);
    assert.equal(squat.rx.target, 8);
    assert.deepEqual(squat.rx.effort, { rirMin: 2, rirMax: 3 });
    assert.deepEqual(squat.base.effort, { rirMin: 2, rirMax: 3 });
  });
});

describe('the effort sub-step: the generator\'s effort under profile\' with the load drop (R-06-103, R-10-053; S4-14-R02)', () => {
  // lifestyle.physicalJob true adds the conservative reason physical_job (DESIGN.md 8.12): +1 RIR on every track
  // (effort.conservativeRirAdd), compounds 1-2 -> 2-3. A change of the conservative reasons is a case (a) restructure;
  // the generator double offers the current layout, the current plan re-fitted still passes (the band is the same),
  // so KEEP_CURRENT, decline and defer are offered, and a decline keeps the layout while the re-fit still applies.
  //   Loads, floor(L x (30 + t + 1) / (30 + t + 2)) on the grid in the easier direction, then top(L) at rirMin 2:
  //   squat 100 kg, t 7: floor(10000 x 38 / 39) = 9743 -> 95 kg; need ceil((9750 x 38 - 9500 x 32) / 9500) = 7 -> 6-10.
  //   row and press 50 kg, t 10: floor(5000 x 41 / 42) = 4880 -> 45 kg; need ceil((5000 x 40 - 4500 x 32) / 4500) = 13 -> 8-13.
  //   pulldown 55 kg, t 10: floor(5500 x 41 / 42) = 5369 -> 50 kg; need ceil((5500 x 40 - 5000 x 32) / 5000) = 12 -> 8-12.
  const keep = recordingGenerator({
    restructure: (args) => ({
      options: [{ id: 'CONSERVATIVE', prescription: clone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks }), validatorOk: true }],
      recommended: 'CONSERVATIVE',
    }),
  });
  const lifestyle = { sleepStress: null, physicalJob: true, cardio: null };
  const expected = {
    [SQUAT]: { load: 9500, repRange: [6, 10] }, [ROW]: { load: 4500, repRange: [8, 13] },
    [PRESS]: { load: 4500, repRange: [8, 13] }, [PULL]: { load: 5000, repRange: [8, 12] },
  };

  test('KEEP_CURRENT is offered; declined, the layout stays and every track is re-fitted: effort 2-3, the load dropped and top(L) recomputed', () => {
    const head = pairPlan();
    const first = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator: keep, profileChanges: { lifestyle } });
    const p = first.proposals.find((x) => x.kind === 'PROFILE_RESTRUCTURE');
    assert.ok(p, 'a PROFILE_RESTRUCTURE proposal (the conservative reasons changed)');
    assert.ok(p.options.some((o) => o.id === 'KEEP_CURRENT'), 'the current plan, re-fitted, passes under profile\'');
    const declined = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator: keep, profileChanges: { lifestyle }, decisions: { [p.proposalId]: { action: 'decline' } } });
    assert.deepEqual(declined.plan.profile.conservative, { value: true, reasons: ['physical_job'] });
    for (const [id, want] of Object.entries(expected)) {
      const t = declined.plan.prescription.tracks[id];
      assert.deepEqual(t.rx.effort, { rirMin: 2, rirMax: 3 }, `${id} rx effort`);
      assert.deepEqual(t.base.effort, { rirMin: 2, rirMax: 3 }, `${id} base effort`);
      assert.equal(t.rx.load, want.load, `${id} load`);
      assert.deepEqual(t.rx.repRange, want.repRange, `${id} shown range`);
    }
    assert.equal(declined.plan.runtime.proposals[p.proposalId]?.status, 'declined');
    covered(head, declined);
  });
});

describe('a new health flag: no way to keep the intermediate plan (S4-14-R01, [PRO 2.22] step 5, edge case 65)', () => {
  // A plan with no high-skill or high-fatigue entry (C3 keeps every exercise): Goblet Squat, Glute Bridge, Chest Press
  // (Machine) and Seated Cable Row, 4 sets each in A, B and C (12 weekly sets for chest, upper back and quads, inside
  // the intermediate band 10-20 and above the beginner ceiling 10). The health flag is a medical reason: the beginner
  // band, so the current plan fails C8 under profile' and the restructure lists only the generator's option (two
  // sets on every track), with no KEEP_CURRENT, UNDO_CHANGE (health answers) or KEEP_AS_IS, and no decline or defer.
  function healthPlan() {
    const keys = ['A', 'B', 'C'];
    const spec = [
      ['goblet_squat', '3D0C7C75', GRID.DB, 2000], ['glute_bridge', 'CDA23948', null, null],
      ['chest_press_machine', '7EB3F7C3', GRID.STACK, 5000], ['cable_row_v', '0393F233', GRID.STACK, 5000],
    ];
    const tracks = spec.map(([entryId, templateId, grid, load], i) => makeTrack({
      templateId, entryId, grid, load, range: [8, 12], target: 10, sets: 4, slots: keys.map((k) => `${k}${i}`), role: 'accessory', lastExposureAt: LAST,
      templateType: grid === null ? 'reps_only' : 'weight_reps', repsCap: 15, shownTop: grid === null ? 15 : 12,
    }));
    const sessions = keys.map((k) => makeSession(k, spec.map(([entryId, templateId, grid], i) => makeSlot({
      key: `${k}${i}`, entryId, templateId, templateType: grid === null ? 'reps_only' : 'weight_reps',
    }))));
    return makePlan({
      tracks, sessions, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: ACTIVE_FROM }, header: { createdAt: '2026-11-21T09:00:00Z' },
    });
  }
  const screen = { heartCondition: true, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false };
  const health = { screen, flag: false, clearance: 'not_needed' };
  const twoSets = recordingGenerator({
    restructure: (args) => {
      const p = clone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
      for (const t of Object.values(p.tracks)) { t.rx.sets = 2; t.base.sets = 2; }
      return { options: [{ id: 'BEGINNER_BAND', prescription: p, validatorOk: true }], recommended: 'BEGINNER_BAND' };
    },
  });

  test('the proposal lists the generator\'s option only, and a decline still leaves the candidate holding it (2 sets)', () => {
    const head = healthPlan();
    const first = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator: twoSets, profileChanges: { health } });
    const p = first.proposals.find((x) => x.kind === 'PROFILE_RESTRUCTURE');
    assert.ok(p, 'a PROFILE_RESTRUCTURE proposal');
    for (const id of ['KEEP_CURRENT', 'UNDO_CHANGE', 'KEEP_AS_IS']) assert.ok(!p.options.some((o) => o.id === id), `${id} is not offered`);
    const declined = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator: twoSets, profileChanges: { health }, decisions: { [p.proposalId]: { action: 'decline' } } });
    for (const t of Object.values(declined.plan.prescription.tracks)) assert.equal(t.rx.sets, 2, `${t.trackId}: the decline does not keep the intermediate volume`);
    assert.notEqual(declined.plan.runtime.proposals[p.proposalId]?.status, 'declined', 'a decline is not recorded for an unofferable answer');
  });

  test('effort 2-3 on the compounds and their loads dropped for the added reserve (k = 1)', () => {
    // Goblet squat 20 kg per dumbbell, t 10: floor(2000 x 41 / 42) = 1952 -> 18 kg on the 2 kg list; chest press and row
    // 50 kg: 4880 -> 45 kg on the stack.
    const head = healthPlan();
    const candidate = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator: twoSets, profileChanges: { health } });
    assert.equal(candidate.plan.profile.health.flag, true);
    const want = { 'tr-3D0C7C75-1': 1800, 'tr-7EB3F7C3-1': 4500, 'tr-0393F233-1': 4500 };
    for (const [id, load] of Object.entries(want)) {
      const t = candidate.plan.prescription.tracks[id];
      assert.deepEqual(t.rx.effort, { rirMin: 2, rirMax: 3 }, `${id} effort`);
      assert.equal(t.rx.load, load, `${id} load`);
    }
    for (const t of Object.values(candidate.plan.prescription.tracks)) assert.ok(t.rx.effort.rirMin >= 2, `${t.trackId} has no failure target`);
  });
});

describe('the grid sub-step: each track\'s grid rebuilt from the current equipment answers and default grids (S4-14-R04)', () => {
  // [PRO 2.2] a grid is built from the database's smallest practical step and the user's equipment answers, and [PRO
  // 2.22] step 4 puts loads "back on the current grid in the easier direction" with top(L) recomputed. Squat (Barbell)
  // 6-10 at 102.5 kg, target 7, on the default barbell grid (20 kg plus 2.5 kg steps; the lifter gave no barbell
  // answer), and Incline Bench Press (Dumbbell) 8-12 at 22 kg per dumbbell, target 10, on the lifter's 2 kg list
  // (GRID_ANSWERS), effort 1-2, in sessions A, B and C. top(L) at r = rirMin = 1 ([PRO 2.2]):
  //   incline 22 kg, harder 24: need ceil((2400 x 39 - 2200 x 31) / 2200) = ceil(11.55) = 12 -> 8-12 (the head);
  //   on a 2.5 kg list to 25 kg: floor 20 kg, harder 22.5: need ceil((2250 x 39 - 2000 x 31) / 2000) = ceil(12.875) = 13 -> 8-13;
  //   squat 102.5 kg, harder 105: need ceil((10500 x 37 - 10250 x 31) / 10250) = ceil(6.90) = 7 -> 6-10 (the head);
  //   on a 5 kg barbell grid: floor 100 kg, harder 105: need ceil((10500 x 37 - 10000 x 31) / 10000) = ceil(7.85) = 8 -> 6-10.
  const SQUAT_ID = 'tr-D04AC939-1';
  const INCLINE = 'tr-07B38369-1';
  function gridPlan() {
    const trackList = [
      makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], load: 10250, target: 7, slots: ['A0', 'B0', 'C0'], lastExposureAt: LAST }),
      makeTrack({
        templateId: '07B38369', entryId: 'incline_press_dumbbell', grid: GRID.DB, range: [8, 12], load: 2200, target: 10, slots: ['A1', 'B1', 'C1'],
        role: 'accessory', lastExposureAt: LAST,
      }),
    ];
    const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
      makeSlot({ key: `${k}0`, entryId: 'squat_barbell', templateId: 'D04AC939' }),
      makeSlot({ key: `${k}1`, entryId: 'incline_press_dumbbell', templateId: '07B38369' }),
    ]));
    return makePlan({
      tracks: trackList, sessions, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: ACTIVE_FROM },
      header: { createdAt: '2026-11-21T09:00:00Z' },
    });
  }
  const unchanged = (head, candidate, id) => {
    for (const field of ['rx', 'base', 'grid']) {
      assert.deepEqual(candidate.plan.prescription.tracks[id][field], head.prescription.tracks[id][field], `${id} ${field} is unchanged`);
    }
  };
  const refitOf = (candidate, id) => refits(candidate).filter((c) => c.scope?.trackId === id);

  test('new dumbbell answers (2.5 to 25 kg in 2.5 kg steps): the incline takes that list, 22 -> 20 kg, shown 8-13; the squat is untouched', () => {
    const head = gridPlan();
    const grids = { ...clone(GRID_ANSWERS), dumbbell: { unit: 'kg', values: [2.5, 5, 7.5, 10, 12.5, 15, 17.5, 20, 22.5, 25] } };
    const candidate = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, profileChanges: { equipment: { ...makeProfile().equipment, grids } } });
    const incline = candidate.plan.prescription.tracks[INCLINE];
    assert.equal(incline.grid.kind, 'list');
    assert.deepEqual(incline.grid.loads, [250, 500, 750, 1000, 1250, 1500, 1750, 2000, 2250, 2500]);
    assert.equal(incline.rx.load, 2000);
    assert.deepEqual(incline.rx.repRange, [8, 13]);
    assert.equal(incline.rx.target, 10);
    unchanged(head, candidate, SQUAT_ID);
    const items = refitOf(candidate, INCLINE);
    assert.equal(items.length, 1, 'one REFIT item for the incline');
    assert.equal(items[0].auto, true);
    assert.equal(items[0].reason.code, 'PROFILE_CHANGE');
    assert.deepEqual(refitOf(candidate, SQUAT_ID), [], 'nothing to re-fit on the squat');
    covered(head, candidate);
    assert.equal(commit(candidate).validation.passed, true, 'the candidate passes the validator (C15, C18, C23)');
  });

  test('a rules file whose default barbell grid steps by 5 kg (APPLY_RULES): the squat\'s grid steps by 5 kg, 102.5 -> 100 kg, 6-10; the incline, on the lifter\'s answer, is untouched', () => {
    const head = gridPlan();
    const defaults = clone(R.get('startingLoad.defaultGrids'));
    defaults.barbell = { kg: { min: 20, step: 5 }, lb: { min: 45, step: 10 } };
    const tuned = makeRules({ 'startingLoad.defaultGrids': defaults });
    const candidate = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, rules: tuned, requests: [{ kind: 'APPLY_RULES' }] });
    const squat = candidate.plan.prescription.tracks[SQUAT_ID];
    assert.deepEqual(squat.grid, { kind: 'linear', unit: 'kg', base: 2000, step: 500, max: null });
    assert.equal(squat.rx.load, 10000);
    assert.deepEqual(squat.rx.repRange, [6, 10]);
    assert.equal(squat.rx.target, 7);
    unchanged(head, candidate, INCLINE);
    const items = refitOf(candidate, SQUAT_ID);
    assert.equal(items.length, 1, 'one REFIT item for the squat');
    assert.equal(items[0].reason.code, 'INPUT_CHANGE');
    covered(head, candidate);
    assert.equal(commit(candidate, { rules: tuned }).validation.passed, true, 'the candidate passes the validator');
  });
});

describe('a pair the plan formed that C17 still allows keeps its pair and takes C17\'s rests (S4-14-RR2-09, [PRO 2.22] step 4 "rest" bullet, C17)', () => {
  // A tuned rules file raises superset.minRoundRestSec from 60 to 120 s (APPLY_RULES). C17 still allows A's pair (two
  // compounds that do not compete, neither a database-main barbell lift nor above superset.maxFatigue), so the re-fit
  // keeps it and brings its members to C17's rests: the first member 0 s, the last at least the new minimum, so the
  // chest press's 90 s round rest becomes 120 s (the generator's round rest is the same, max(120, 150 - (45 + 15)) =
  // 120, [GEN 2.8]). C17's rest rule covers a pair the plan formed only: B's pair, which the user formed, keeps 90 s.
  const tuned = makeRules({ 'superset.minRoundRestSec': 120 });
  const run = () => {
    const head = pairPlan();
    return { head, candidate: runRecalc({ plan: head, exposures: [], runAt: RUN_AT, rules: tuned, requests: [{ kind: 'APPLY_RULES' }] }) };
  };

  test('A keeps its pair: the row stays first at 0 s and the chest press, last, goes from 90 to 120 s, both still the plan\'s', () => {
    const { candidate } = run();
    assert.deepEqual(pairFields(slotOf(candidate, 'A1')), { restSeconds: 0, restSource: 'plan', supersetGroup: 0, supersetSource: 'plan' });
    assert.deepEqual(pairFields(slotOf(candidate, 'A2')), { restSeconds: 120, restSource: 'plan', supersetGroup: 0, supersetSource: 'plan' });
  });

  test('the user\'s pair in B and the straight sets in C are unchanged; one REFIT item (INPUT_CHANGE, auto) covers the press\'s rest in A; the candidate passes', () => {
    const { head, candidate } = run();
    for (const key of ['B1', 'B2']) {
      assert.deepEqual(pairFields(slotOf(candidate, key)), pairFields(head.prescription.sessions[1].slots.find((s) => s.key === key)), `${key} is as the user left it`);
    }
    assert.deepEqual(candidate.plan.prescription.sessions[2], head.prescription.sessions[2], 'session C is unchanged');
    const items = refits(candidate);
    assert.equal(items.length, 1, `one REFIT item (${items.map((c) => c.paths.join(' ')).join(' | ')})`);
    assert.equal(items[0].reason.code, 'INPUT_CHANGE');
    assert.equal(items[0].auto, true);
    assert.ok(pathCovered(candidate, '/sessions/0/slots/2/restSeconds', (c) => c.kind === 'REFIT'));
    covered(head, candidate);
    assert.equal(commit(candidate, { rules: tuned }).validation.passed, true, 'the candidate passes the validator (C16, C17)');
  });
});

describe('a database release that clears failure.lowRisk: the effort re-fit from 0-2 to 1-2 with the load drop (S4-14-RR2-09, edge case 66, [PRO 2.22] step 4)', () => {
  // Bench Press (Barbell) 3 x 8-12 at 80 kg, Squat (Barbell) 3 x 6-10 at 100 kg and Lateral Raise (Dumbbell) 3 x 10-15
  // at 8 kg (target 12, repsCap 30, 90 s) in A, B and C. The raise had the generator's intermediate effort for a
  // failure-low-risk small isolation, 0-2 ([GEN 2.7]); the release clears its failure.lowRisk, so the generator now
  // gives 1-2 (C19: a 0 lower bound only on failure-low-risk entries). The lower bound rose by k = 1 at target 12:
  // floor(800 x (30 + 12 + 0) / (30 + 12 + 0 + 1)) = floor(781.4) = 781 -> 6 kg on the 2 kg list, in the easier
  // direction; top(6 kg) at r = 1: need = ceil((800 x 41 - 600 x 31) / 600) = ceil(23.67) = 24 -> shown 10-24 (cap 30).
  const RAISE = 'tr-422B08F1-1';
  const keys = ['A', 'B', 'C'];
  function raisePlan() {
    const trackList = [
      makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], load: 8000, target: 10, slots: keys.map((k) => `${k}0`), lastExposureAt: LAST }),
      makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], load: 10000, target: 7, slots: keys.map((k) => `${k}1`), lastExposureAt: LAST }),
      makeTrack({
        templateId: '422B08F1', entryId: 'lateral_raise_dumbbell', grid: GRID.DB, range: [10, 15], effort: [0, 2], repsCap: 30, load: 800, target: 12,
        shownTop: 20, slots: keys.map((k) => `${k}2`), role: 'accessory', lastExposureAt: LAST,
      }),
    ];
    const sessions = keys.map((k) => makeSession(k, [
      makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
      makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939' }),
      makeSlot({ key: `${k}2`, entryId: 'lateral_raise_dumbbell', templateId: '422B08F1', restSeconds: 90 }),
    ]));
    return makePlan({
      tracks: trackList, sessions, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: ACTIVE_FROM },
      header: { createdAt: '2026-11-21T09:00:00Z' },
    });
  }
  const release = makeDatabase({ lateral_raise_dumbbell: { failure: { lowRisk: false, note: 'Stop short of failure here.' } } });

  test('the raise: effort 1-2 (base and rx), 8 -> 6 kg, shown 10-24, target 12; one REFIT item (INPUT_CHANGE, auto) for it alone; the candidate passes', () => {
    const head = raisePlan();
    const candidate = runRecalc({ plan: head, db: release, exposures: [], runAt: RUN_AT, requests: [{ kind: 'APPLY_RULES' }] });
    const raise = candidate.plan.prescription.tracks[RAISE];
    assert.deepEqual(raise.base.effort, { rirMin: 1, rirMax: 2 });
    assert.deepEqual(raise.rx.effort, { rirMin: 1, rirMax: 2 });
    assert.equal(raise.rx.load, 600);
    assert.deepEqual(raise.rx.repRange, [10, 24]);
    assert.equal(raise.rx.target, 12);
    assert.deepEqual(raise.base.repRange, [10, 15], 'the base range is inside C18\'s limit and stays');
    for (const id of ['tr-79D0BB3A-1', 'tr-D04AC939-1']) {
      assert.deepEqual(candidate.plan.prescription.tracks[id].rx, head.prescription.tracks[id].rx, `${id} is untouched (compound effort 1-2 either way)`);
    }
    const items = refits(candidate);
    assert.deepEqual(items.map((c) => [c.scope?.trackId, c.reason.code, c.auto]), [[RAISE, 'INPUT_CHANGE', true]]);
    assert.ok(!candidate.proposals.some((p) => p.kind === 'SAFETY_SWAP' || p.kind === 'PROFILE_RESTRUCTURE'), 'the raise still passes the pool; the re-fit is enough');
    covered(head, candidate);
    assert.equal(commit(candidate, { db: release }).validation.passed, true, 'the candidate passes the validator under the release (C19)');
  });
});

// DESIGN.md 16.4 #33 and 8.1 change 133 ([PRO 2.22] step 4, [PRO 2.23]; C2): a carry at a reported region at stress 2
// or more keeps its load and its distance at the re-fit. Its injury reserve is the slot's extraRir
// (effort.injuryExtraRir.add) and the effort its track stores ([GEN 2.7]: the compound RIR plus that reserve), shown in
// words on the DO line; the load drop for a risen RIR bound needs a rep target, which a carry has none of, so the re-fit
// never lowers it. Farmers Walk (toy), a short_distance_weight carry built from the toy goblet squat, knee 2, at 25 kg
// per hand on the 2.5 kg dumbbell list for 30 m, effort 1-2, under a new moderate knee injury (injury.maxStress 2, so it
// stays in the pool).
describe('a carry at a reported region at stress 2 keeps its load and distance at the re-fit (16.4 #33, change 133)', () => {
  const FARMER = 'tr-AAAA0002-1';
  const squat = toyEntry('squat_barbell');
  const goblet = toyEntry('goblet_squat');
  const farmersWalk = {
    ...goblet, id: 'farmers_walk_toy', name: 'Farmers Walk (toy)',
    hevy: { ...goblet.hevy, templateId: 'AAAA0002', title: 'Farmers Walk', type: 'short_distance_weight' },
    muscles: { primary: ['forearms', 'traps'], secondary: [], emphasis: [] },
    movementPattern: 'carry', implements: 2, repsCap: null, distanceCapM: 60, swaps: [],
    joints: { shoulder: 1, elbow: 0, wrist: 1, neck: 0, lower_back: 1, hip: 1, knee: 2, ankle: 1 },
    cautions: [{ ...squat.cautions.find((c) => c.region === 'knee'), id: 'short_even_steps', noteText: 'Short, even steps.' }],
  };
  const db = makeDatabase({}, [farmersWalk]);
  const KNEE = {
    region: 'knee', severity: 'moderate', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false,
    description: 'synthetic test injury', professionalAdvice: null,
  };
  const carryPlan = () => {
    const tracks = [
      makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], load: 8000, target: 10, slots: ['A0', 'B0', 'C0'], lastExposureAt: '2026-11-20T17:00:00Z' }),
      makeTrack({
        templateId: 'AAAA0002', entryId: 'farmers_walk_toy', templateType: 'short_distance_weight', method: 'carry', grid: GRID.DB25, range: null,
        effort: [1, 2], load: 2500, target: null, distanceM: 30, slots: ['A1', 'B1', 'C1'], role: 'accessory', lastExposureAt: '2026-11-20T17:00:00Z',
      }),
    ];
    const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
      makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
      makeSlot({ key: `${k}1`, entryId: 'farmers_walk_toy', templateId: 'AAAA0002', templateType: 'short_distance_weight', scheme: 'carry', restSeconds: 90 }),
    ]));
    return makePlan({ tracks, sessions, db, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: ACTIVE_FROM }, header: { createdAt: '2026-11-21T09:00:00Z' } });
  };

  test('25 kg and 30 m stay; every slot carries the knee caution and extraRir 1; the stored effort is 2-3; the candidate passes', () => {
    const head = carryPlan();
    const candidate = runRecalc({ plan: head, db, exposures: [], runAt: RUN_AT, profileChanges: { injuries: [KNEE] } });
    const add = R.get('effort.injuryExtraRir').add;
    const track = candidate.plan.prescription.tracks[FARMER];
    assert.equal(track.state, 'PROGRESSING', 'the carry passes the pool at knee 2 under a moderate injury and stays');
    assert.equal(track.rx.load, 2500, 'no load is taken off for the reserve');
    assert.equal(track.rx.distanceM, 30, 'nor any distance');
    assert.deepEqual(track.grid, GRID.DB25);
    assert.deepEqual(track.rx.effort, { rirMin: 1 + add, rirMax: 2 + add });
    assert.deepEqual(track.base.effort, { rirMin: 1 + add, rirMax: 2 + add });
    for (const key of ['A1', 'B1', 'C1']) {
      assert.deepEqual(slotOf(candidate, key).cautionIds, ['short_even_steps'], `${key} carries the knee caution`);
      assert.equal(slotOf(candidate, key).extraRir, add, `${key} extraRir`);
    }
    assert.deepEqual(candidate.plan.prescription.tracks['tr-79D0BB3A-1'].rx, head.prescription.tracks['tr-79D0BB3A-1'].rx, 'the bench is untouched');
    assert.deepEqual(refits(candidate).map((c) => [c.scope?.trackId, c.reason.code, c.auto]), [[FARMER, 'PROFILE_CHANGE', true]]);
    covered(head, candidate);
    assert.equal(commit(candidate, { db }).validation.passed, true, 'the candidate passes the validator (C2, C14)');
  });
});
