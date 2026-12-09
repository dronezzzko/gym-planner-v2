// This run's answers to `validator` and `injury-check` questions, applied at [PRO 2.16] step 3: to profile' right after
// [PRO 2.22] step 1 and before its pool, safety swaps, trial and restructure (DESIGN.md 4.15 `answered`; 8.1 changes 104,
// 107 and 113; 8.11; C2, C6, C16, C17, section 9 "At recalculation"; [PRO 2.16] step 3, 2.22 intro and steps 1, 3 and 5,
// 4.5, edge cases 75, 78 and 79; [SYN 2.3.10]; [PRO 7] "Profile changes and requests").
//   "Put plan's back" on a value the user set in an earlier run gives the plan's: a rest snapped into its class's
//   rest.ranges on rest.grid as the re-fit snaps it, with restSource plan and a REFIT item of its own (auto false)
//   covering restSeconds and restSource; a pair the user formed split by the split rule, with a REFIT item (auto false)
//   covering both members' supersetGroup, supersetSource, restSeconds and restSource.
//   "Keep my change" records an accepted decision for every listed code with its finding's scope in profile'. On
//   SUPERSET_DECLINED it also sets supersets to if_needed, except when this run's profileChanges set supersets to
//   "no": then supersets stays "no", the decision covers the user's pair alone, the re-fit still splits the plan's own
//   pairs and none is formed.
//   "Drop it", "Keep mine unmanaged" and "Doesn't bother it", and the more cautious of two answers on one exercise, as
//   [SYN 2.3.10] says (below).
// The answered questions are built by answeredQuestion and answeredInjuryCheck (the harness's reading of the option ids,
// which the design names by label only).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, answeredInjuryCheck, answeredQuestion, at, clone, commit, headValidation, makeDatabase, makeExposure, makePlan, makeProfile, makeRules, makeSession, makeSlot,
  makeTrack, pairFields, pairPlan, pathCovered, recordingGenerator, runRecalc, slotOf, straightPlan, uncoveredPaths,
} from './progress-harness.test.mjs';

const RUN_AT = '2026-11-24T09:00:00Z';
const LAST = '2026-11-20T17:00:00Z';
const covered = (head, candidate) =>
  assert.deepEqual(uncoveredPaths(head.prescription, candidate.plan.prescription, candidate.changelog), [], 'every change against the head is explained');
const decisionsOf = (candidate, code) => candidate.plan.profile.acceptedDecisions.filter((d) => d.code === code);
// D-062 (Stage 6 finding P8-03): with profile.warmupSets false the routine note describes 2 ramp sets before the first
// upper-body and the first lower-body compound of each session, and every session estimate counts them at
// time.warmupSetSec (90 s). In a session with Bench Press (Barbell) and Squat (Barbell) that is 4 x 90 = 360 s, in one
// whose only compound is the bench 180 s. The figures below are worked without them, as before; the caps are raised by
// whole minutes that add exactly those seconds to each budget (the margin stays 180 s), and the estimates the validator
// reports are the figure plus those seconds.
const RAMPS_SEC = 360;
const RAMPS_MIN = 6;

describe('a rest the user set in an earlier run, rejected by a tuned rest.ranges (edge case 75, DESIGN.md C16)', () => {
  // Bench in A rests 120 s, set by the user in the app inside the then compound range [120, 180] and adopted with no
  // question (restSource user). The tuned rules give compounds [150, 210]: the plan's own 120 s rests snap to 150 s,
  // the user's stays 120 s and is the validator's question (REST_OUTSIDE_RANGE, scope {session, slot}).
  const tuned = makeRules({ 'rest.ranges': { compound: [150, 210], heavyStrength: [180, 300], isolation: [60, 120] } });
  const finding = { code: 'REST_OUTSIDE_RANGE', scope: { session: 'A', slot: 'A0' } };
  function benchPlan() {
    const keys = ['A', 'B', 'C'];
    const sessions = keys.map((k) => makeSession(k, [
      makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A', ...(k === 'A' ? { restSource: 'user' } : {}) }),
      makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939' }),
    ]));
    const tracks = [
      makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], load: 8000, target: 10, slots: ['A0', 'B0', 'C0'], role: 'main', lastExposureAt: LAST }),
      makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], load: 10000, target: 7, slots: ['A1', 'B1', 'C1'], role: 'main', lastExposureAt: LAST }),
    ];
    return makePlan({
      tracks, sessions, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: '2026-11-14T10:00:00Z' },
      header: { createdAt: '2026-11-21T09:00:00Z' },
    });
  }
  const run = (answered = []) => {
    const head = benchPlan();
    return { head, candidate: runRecalc({ plan: head, exposures: [], runAt: RUN_AT, rules: tuned, requests: [{ kind: 'APPLY_RULES' }], answered }) };
  };

  test('unanswered: the re-fit leaves the user\'s 120 s and snaps the plan\'s rests to 150 s', () => {
    const { head, candidate } = run();
    assert.deepEqual(pairFields(slotOf(candidate, 'A0')), { restSeconds: 120, restSource: 'user', supersetGroup: null, supersetSource: 'plan' });
    for (const key of ['B0', 'C0', 'A1', 'B1', 'C1']) assert.equal(slotOf(candidate, key).restSeconds, 150, `${key} (restSource plan)`);
    assert.ok(!pathCovered(candidate, '/sessions/0/slots/0/restSeconds', (c) => c.kind === 'REFIT'), 'no REFIT touches the user\'s rest');
    covered(head, candidate);
  });

  test('"Put plan\'s back": 150 s with restSource plan, in a REFIT item of its own (auto false) covering both paths', () => {
    const { head, candidate } = run([answeredQuestion({ session: 'A', findings: [finding], option: 'use-plan' })]);
    assert.deepEqual(pairFields(slotOf(candidate, 'A0')), straightPlan(150));
    const own = (c) => c.kind === 'REFIT' && c.auto === false;
    assert.ok(pathCovered(candidate, '/sessions/0/slots/0/restSeconds', own), 'restSeconds is in an auto: false REFIT item');
    assert.ok(pathCovered(candidate, '/sessions/0/slots/0/restSource', own), 'restSource is in an auto: false REFIT item');
    assert.deepEqual(decisionsOf(candidate, 'REST_OUTSIDE_RANGE'), [], 'no decision is recorded');
    covered(head, candidate);
  });

  test('"Keep my change": REST_OUTSIDE_RANGE recorded for {session: A, slot: A0} in profile\', and the rest stays 120 s, the user\'s', () => {
    const { candidate } = run([answeredQuestion({ session: 'A', findings: [finding], option: 'keep-change' })]);
    assert.deepEqual(decisionsOf(candidate, 'REST_OUTSIDE_RANGE').map((d) => d.scope), [{ session: 'A', slot: 'A0' }]);
    assert.deepEqual(pairFields(slotOf(candidate, 'A0')), { restSeconds: 120, restSource: 'user', supersetGroup: null, supersetSource: 'plan' });
  });
});

describe('a pair the user formed in an earlier run, under this run\'s "no supersets" (edge case 78, DESIGN.md 8.1 change 113)', () => {
  const finding = { code: 'SUPERSET_DECLINED', scope: { session: 'B', slots: ['B1', 'B2'] } };
  const run = (option) => {
    const head = pairPlan();
    const answered = option === null ? [] : [answeredQuestion({ session: 'B', findings: [finding], option })];
    return { head, candidate: runRecalc({ plan: head, exposures: [], runAt: RUN_AT, profileChanges: { supersets: 'no' }, answered }) };
  };

  test('"Put plan\'s back" splits it by the split rule (both 120 s, sources plan), with a REFIT item (auto false) for both members', () => {
    const { head, candidate } = run('use-plan');
    assert.deepEqual(pairFields(slotOf(candidate, 'B1')), straightPlan(120));
    assert.deepEqual(pairFields(slotOf(candidate, 'B2')), straightPlan(120));
    const own = (c) => c.kind === 'REFIT' && c.auto === false;
    for (const j of [1, 2]) {
      for (const field of ['supersetGroup', 'supersetSource', 'restSeconds', 'restSource']) {
        assert.ok(pathCovered(candidate, `/sessions/1/slots/${j}/${field}`, own), `B${j} ${field} in the answer's REFIT item`);
      }
    }
    assert.deepEqual(pairFields(slotOf(candidate, 'A1')), straightPlan(120), 'the plan\'s own pair is split by the re-fit');
    covered(head, candidate);
  });

  test('"Keep my change": supersets stays "no", the decision covers the user\'s pair alone, the plan\'s pair is still split and none is formed', () => {
    const { head, candidate } = run('keep-change');
    assert.equal(candidate.plan.profile.supersets, 'no', 'no answer changes a field this run\'s profileChanges set');
    assert.deepEqual(decisionsOf(candidate, 'SUPERSET_DECLINED').map((d) => d.scope), [{ session: 'B', slots: ['B1', 'B2'] }]);
    for (const key of ['B1', 'B2']) {
      assert.deepEqual(pairFields(slotOf(candidate, key)), pairFields(head.prescription.sessions[1].slots.find((s) => s.key === key)), `${key} kept as the user formed it`);
    }
    assert.deepEqual(pairFields(slotOf(candidate, 'A1')), straightPlan(120));
    assert.deepEqual(pairFields(slotOf(candidate, 'A2')), straightPlan(120));
    const grouped = candidate.plan.prescription.sessions.flatMap((s) => s.slots.filter((x) => x.supersetGroup !== null).map((x) => x.key));
    assert.deepEqual(grouped.sort(), ['B1', 'B2'], 'no pair is formed');
    covered(head, candidate);
  });
});

describe('"Keep my change" on a pair adopted under an earlier run\'s "no" sets supersets to if_needed ([PRO 2.16] step 3)', () => {
  test('the user\'s newer word: supersets if_needed, SUPERSET_DECLINED recorded, the pair kept', () => {
    // An earlier run's check-in set supersets to "no" (the head holds no pair); in the app the user paired the pulldown
    // with the chest press in B, which this run adopts (supersetSource user, the rests taken from Hevy).
    const head = pairPlan({ planPair: false, userPair: false, profile: { supersets: 'no' } });
    const rebasedPlan = clone(head);
    Object.assign(rebasedPlan.prescription.sessions[1].slots[1], { supersetGroup: 0, supersetSource: 'user', restSeconds: 0, restSource: 'user' });
    Object.assign(rebasedPlan.prescription.sessions[1].slots[2], { supersetGroup: 0, supersetSource: 'user', restSeconds: 90, restSource: 'user' });
    const fields = ['supersetGroup', 'supersetSource', 'restSeconds', 'restSource'];
    const adopted = [{
      kind: 'ADOPTED_EDIT', scope: { session: 'B', slots: ['B1', 'B2'] },
      paths: [1, 2].flatMap((j) => fields.map((f) => `/sessions/1/slots/${j}/${f}`)),
      from: { pair: null }, to: { pair: ['B1', 'B2'] }, reason: { code: 'USER_EDIT', params: {} },
    }];
    const finding = { code: 'SUPERSET_DECLINED', scope: { session: 'B', slots: ['B1', 'B2'] } };
    const candidate = runRecalc({
      plan: head, rebased: { plan: rebasedPlan, adopted }, exposures: [], runAt: RUN_AT,
      answered: [answeredQuestion({ session: 'B', findings: [finding], option: 'keep-change' })],
    });
    assert.equal(candidate.plan.profile.supersets, 'if_needed');
    assert.deepEqual(decisionsOf(candidate, 'SUPERSET_DECLINED').map((d) => d.scope), [{ session: 'B', slots: ['B1', 'B2'] }]);
    assert.equal(slotOf(candidate, 'B1').supersetGroup, 0);
    assert.equal(slotOf(candidate, 'B2').supersetGroup, 0);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The other answers of [SYN 2.3.10] (S4-14-RR-10). The plans: Bench Press (Barbell) 3 x 8-12 and Squat (Barbell) 4 x
// 6-10 in sessions A, B and C, first applied 2026-11-14 (no plan-level window yet). Option ids are the harness's
// reading (ANSWER_OPTIONS).

const injury = (region, spec = {}) => ({
  region, severity: 'moderate', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false, description: 'synthetic test injury',
  professionalAdvice: null, ...spec,
});
function liftPlan({ profile = {}, extraB = null, catalog } = {}) {
  const tracks = [
    makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], load: 8000, target: 10, slots: ['A0', 'B0', 'C0'], role: 'main', lastExposureAt: LAST }),
    makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], load: 10000, target: 7, sets: 4, slots: ['A1', 'B1', 'C1'], role: 'main', lastExposureAt: LAST }),
    ...(extraB ? [extraB.track] : []),
  ];
  // agreedCount counts the managed exercises only (C6).
  const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
    makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
    makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939' }),
    ...(extraB && k === 'B' ? [extraB.slot] : []),
  ], { agreedCount: 2 }));
  return makePlan({
    tracks, sessions, profile, catalog, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: '2026-11-14T10:00:00Z' },
    header: { createdAt: '2026-11-21T09:00:00Z' },
  });
}
const keysOf = (candidate, session) => candidate.plan.prescription.sessions.find((s) => s.key === session).slots.map((s) => s.key);
const sessionOf = (candidate, key) => candidate.plan.prescription.sessions.find((s) => s.key === key);

describe('"Drop it" and "Keep mine unmanaged" on an exercise the user added in the app this run ([SYN 2.3.10] validator row, DESIGN.md 8.11)', () => {
  // The rebase adopts Lateral Raise (Dumbbell) added to session B as B2 ([SYN 2.4]: a new track with needsTargets, the
  // rest the user's, B's agreedCount 3), so B2 is one of the run's adoptedSlots and the validator asks about it
  // ([PRO 2.22]: never a safety swap). "Drop it": the exercise leaves its session and the session's agreedCount follows
  // (C6), its track no longer referenced (T18). "Keep mine unmanaged": copied unchanged into every write, never
  // prescribed, and not counted toward agreedCount (DESIGN.md 8.11, C6). Neither records a decision. Whether the
  // unmanaged must-exclude entry then passes C4 is the validator's: C4 checks every slot's entry, so it still blocks
  // (the design gap reported with these tests), and only the run's own effects are asserted for it.
  const LATERAL = 'tr-422B08F1-1';
  function added(head) {
    const rebasedPlan = clone(head);
    const b = rebasedPlan.prescription.sessions[1];
    b.slots.push(makeSlot({ key: 'B2', entryId: 'lateral_raise_dumbbell', templateId: '422B08F1', restSeconds: 60, restSource: 'user', slotType: 'adopted' }));
    b.agreedCount = 3;
    rebasedPlan.prescription.tracks[LATERAL] = makeTrack({
      templateId: '422B08F1', entryId: 'lateral_raise_dumbbell', grid: GRID.DB, range: [12, 20], load: null, target: 12, slots: ['B2'], role: 'accessory',
      repsCap: 30, state: 'CALIBRATING',
    });
    const adopted = [{
      kind: 'add', scope: { session: 'B', slot: 'B2', trackId: LATERAL }, paths: ['/sessions', `/tracks/${LATERAL}`], from: null,
      to: { slot: 'B2', templateId: '422B08F1', entryId: 'lateral_raise_dumbbell', title: 'Lateral Raise (Dumbbell)', templateType: 'weight_reps' },
      reason: { code: 'USER_EDIT', params: {} }, needsTargets: true, added: true, prefill: [],
    }];
    return { plan: rebasedPlan, adopted, adoptedSlots: ['B2'] };
  }
  const run = (head, findings, option, options) => runRecalc({
    plan: head, rebased: added(head), exposures: [], runAt: RUN_AT, answered: [answeredQuestion({ session: 'B', findings, option, itemKeys: ['added:B2'], options })],
  });

  test('a safety-class failure (C2: a neck injury that lateral raises aggravate), "Drop it": B2 leaves session B, agreedCount 2, its track retired, no decision', () => {
    const head = liftPlan({ profile: { injuries: [injury('neck', { aggravatingTags: ['lateral_raise'] })] } });
    const candidate = run(head, [{ code: 'INJURY_EXCLUDED', scope: { session: 'B', slot: 'B2' } }], 'drop', ['use-plan', 'drop']);
    assert.deepEqual(keysOf(candidate, 'B'), ['B0', 'B1']);
    assert.equal(sessionOf(candidate, 'B').agreedCount, 2);
    assert.equal(candidate.plan.prescription.tracks[LATERAL]?.state ?? 'RETIRED', 'RETIRED', 'no active slot references the lateral raise\'s track');
    assert.deepEqual(candidate.plan.profile.acceptedDecisions, head.profile.acceptedDecisions, 'no decision is recorded');
    covered(head, candidate);
    assert.equal(commit(candidate).validation.passed, true, 'the candidate passes the validator');
  });

  // Stage 6 finding s1/F1: "Drop it" sticks. A restructure of the same run (here for a goal change made with the answer)
  // and of every later run is asked to leave the dropped exercise out of its session (`exclude`), and lays out under a
  // profile that bans it while no continuing slot holds it; the plan's own profile gains no ban. The drop is recorded in
  // runtime.snoozes.DROPPED_BY_ANSWER until the exercise is in that session again.
  const restructured = () => recordingGenerator({
    restructure: (args) => ({
      options: [{ id: 'GENERATED', prescription: clone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks }), validatorOk: true }],
      recommended: 'GENERATED',
    }),
  });
  const DROPPED = [{ session: 'B', entryId: 'lateral_raise_dumbbell' }];
  const restructureCall = (gen) => gen.calls.find((c) => c.member === 'restructure' && c.args.kind === 'PROFILE_RESTRUCTURE');

  test('"Drop it" with a restructure in the same run: the generator is asked to leave the raise out of B, under a ban the plan\'s profile never holds; the drop is recorded (s1/F1)', () => {
    const head = liftPlan({ profile: { injuries: [injury('neck', { aggravatingTags: ['lateral_raise'] })] } });
    const gen = restructured();
    const candidate = runRecalc({
      plan: head, rebased: added(head), exposures: [], runAt: RUN_AT, generator: gen, profileChanges: { goals: ['strength'] },
      answered: [answeredQuestion({ session: 'B', findings: [{ code: 'INJURY_EXCLUDED', scope: { session: 'B', slot: 'B2' } }], option: 'drop', itemKeys: ['added:B2'], options: ['use-plan', 'drop'] })],
    });
    const call = restructureCall(gen);
    assert.ok(call, 'the goal change restructures');
    assert.deepEqual(call.args.exclude, DROPPED);
    assert.ok(call.args.profile.overrides.ban.includes('lateral_raise_dumbbell'), 'no continuing slot holds it, so the layout bans it');
    assert.ok(!candidate.plan.profile.overrides.ban.includes('lateral_raise_dumbbell'), 'the plan\'s profile bans nothing');
    assert.deepEqual(candidate.plan.runtime.snoozes.DROPPED_BY_ANSWER, { sessions: { B: ['lateral_raise_dumbbell'] } });
  });

  test('a later run\'s restructure leaves it out of B too; once it is in B again the record ends (s1/F1)', () => {
    const head = liftPlan();
    head.runtime.snoozes.DROPPED_BY_ANSWER = { sessions: { B: ['lateral_raise_dumbbell'] } };
    const gen = restructured();
    const later = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator: gen, profileChanges: { goals: ['strength'] } });
    assert.deepEqual(restructureCall(gen).args.exclude, DROPPED);
    assert.deepEqual(later.plan.runtime.snoozes.DROPPED_BY_ANSWER, { sessions: { B: ['lateral_raise_dumbbell'] } });
    const back = runRecalc({ plan: head, rebased: added(head), exposures: [], runAt: RUN_AT, generator: restructured() });
    assert.equal(Object.hasOwn(back.plan.runtime.snoozes, 'DROPPED_BY_ANSWER'), false, 'the user added it back to B in the app');
  });

  test('a must-exclude entry (C4, another block), "Keep mine unmanaged": B2 stays in B unmanaged, which C6 does not count: agreedCount 2; no decision', () => {
    const head = liftPlan({ profile: { preferences: { ...makeProfile().preferences, mustExclude: ['lateral_raise_dumbbell'] } } });
    const candidate = run(head, [{ code: 'EXERCISE_EXCLUDED', scope: { session: 'B', slot: 'B2' } }], 'keep-unmanaged', ['use-plan', 'keep-unmanaged']);
    assert.deepEqual(keysOf(candidate, 'B'), ['B0', 'B1', 'B2']);
    assert.equal(slotOf(candidate, 'B2').managed, false);
    assert.equal(sessionOf(candidate, 'B').agreedCount, 2);
    assert.ok(pathCovered(candidate, '/sessions/1/slots/2/managed'), 'a changelog item explains the change');
    assert.deepEqual(candidate.plan.profile.acceptedDecisions, head.profile.acceptedDecisions, 'no decision is recorded');
  });
});

// An exercise outside the database (DESIGN.md 8.11): Belt Squat (Machine), a custom template in the synced catalog
// that Hevy files under quadriceps, kept unmanaged in an earlier run in session B (B2, rest 120 s). With an injury
// reported, C2 needs every reported region in its clearedRegions, which the injury-check question asks for ([SYN
// 2.3.10]): one question per slot naming every region it is not cleared for, "Doesn't bother it" clearing them all.
const CATALOG = {
  schema: 'catalog/1', fetchedAt: '2026-11-01T00:00:00Z',
  templates: [{ id: 'ABCD1234', title: 'Belt Squat (Machine)', type: 'weight_reps', primary_muscle_group: 'quadriceps', secondary_muscle_groups: [], equipment: 'machine', is_custom: true, thumbnail_url: null }],
};
const unmanagedCustom = () => ({
  slot: {
    ...makeSlot({ key: 'B2', entryId: null, templateId: 'ABCD1234', trackId: 'tr-ABCD1234-1', restSeconds: 120, restSource: 'user', slotType: 'adopted' }),
    managed: false, noteMode: 'user',
  },
  track: makeTrack({ templateId: 'ABCD1234', entryId: null, grid: null, range: [8, 12], load: null, target: 8, slots: ['B2'], role: 'accessory', state: 'CALIBRATING' }),
});

describe('"Doesn\'t bother it" on an exercise outside the database (injury-check, [SYN 2.3.10], DESIGN.md 8.11, C2)', () => {
  const injuries = [injury('knee'), injury('lower_back')];

  test('knee and lower-back injuries reported, answered "Doesn\'t bother it": both regions join B2\'s clearedRegions and C2 passes', () => {
    const head = liftPlan({ extraB: unmanagedCustom(), catalog: CATALOG });
    const candidate = runRecalc({
      plan: head, catalog: CATALOG, exposures: [], runAt: RUN_AT, profileChanges: { injuries },
      answered: [answeredInjuryCheck({ session: 'B', slot: 'B2', regions: ['knee', 'lower_back'], option: 'doesnt-bother' })],
    });
    assert.deepEqual(slotOf(candidate, 'B2').clearedRegions, ['knee', 'lower_back']);
    assert.equal(slotOf(candidate, 'B2').managed, false);
    covered(head, candidate);
    assert.equal(commit(candidate, { catalog: CATALOG }).validation.passed, true, 'the candidate passes the validator');
  });

  test('unanswered, the clearance is the injury-check\'s to ask: no restructure is laid out for it and B2 stays as it was', () => {
    const head = liftPlan({ extraB: unmanagedCustom(), catalog: CATALOG });
    const candidate = runRecalc({ plan: head, catalog: CATALOG, exposures: [], runAt: RUN_AT, profileChanges: { injuries }, generator: recordingGenerator() });
    assert.deepEqual(slotOf(candidate, 'B2').clearedRegions, []);
    assert.ok(!candidate.proposals.some((p) => p.kind === 'PROFILE_RESTRUCTURE'), 'no PROFILE_RESTRUCTURE');
  });
});

describe('two answers on one exercise: the more cautious applies ([SYN 2.3.10] "Two answers on one exercise", [SYN 7] item 15)', () => {
  // This run the user set B2's rest to 30 s in the app, which compound rest.ranges [120, 180] rejects (C16's
  // REST_OUTSIDE_RANGE, "Keep my change" first: a value the user may keep), and the check-in reports a knee injury (its
  // injury-check). "Drop it", then "Put plan's back", then "Keep mine unmanaged", then "Keep my change" and "Doesn't
  // bother it": the drop applies, and a "Keep my change" that does not apply records no decision.
  test('"Keep my change" on the rest and "Drop it" on the injury check: B2 is dropped and no REST_OUTSIDE_RANGE is recorded', () => {
    const head = liftPlan({ extraB: unmanagedCustom(), catalog: CATALOG });
    const rebasedPlan = clone(head);
    Object.assign(rebasedPlan.prescription.sessions[1].slots[2], { restSeconds: 30, restSource: 'user' });
    const adopted = [{
      kind: 'rest', scope: { session: 'B', slot: 'B2' }, paths: ['/sessions/1/slots/2/restSeconds'], from: { rest: 120 }, to: { rest: 30 },
      reason: { code: 'USER_EDIT', params: {} },
    }];
    const candidate = runRecalc({
      plan: head, catalog: CATALOG, rebased: { plan: rebasedPlan, adopted }, exposures: [], runAt: RUN_AT, profileChanges: { injuries: [injury('knee')] },
      answered: [
        answeredQuestion({ session: 'B', findings: [{ code: 'REST_OUTSIDE_RANGE', scope: { session: 'B', slot: 'B2' } }], option: 'keep-change', itemKeys: ['rest:B2'] }),
        answeredInjuryCheck({ session: 'B', slot: 'B2', regions: ['knee'], option: 'drop' }),
      ],
    });
    assert.deepEqual(keysOf(candidate, 'B'), ['B0', 'B1']);
    assert.equal(sessionOf(candidate, 'B').agreedCount, 2);
    assert.deepEqual(decisionsOf(candidate, 'REST_OUTSIDE_RANGE'), [], 'the superseded "Keep my change" records nothing');
    assert.equal(commit(candidate, { catalog: CATALOG }).validation.passed, true, 'the candidate passes the validator');
  });
});

describe('"Put plan\'s back" on a rest that takes its session past the cap: a restructure, not a C5 failure (edge case 79)', () => {
  // Under a 45-minute cap (budget 2,700 - max(180, 135) = 2,520 s). Session A: Bench Press (Barbell) 4 x 8-12 at 90 s, a
  // rest the user set in an earlier run, inside the then compound rest.ranges [90, 180]; then Lateral Raise (Dumbbell)
  // 3 x 12-20, Bicep Curl (Dumbbell) and (Cable) 3 x 10-15, Crunch 3 x 10-15 and Dead Bug 2 x 10-15, all at 60 s
  // (isolation [60, 120], untouched). B and C: bench and Squat (Barbell) 3 x 6-10 at the plan's 120 s. A tuned rules file
  // sets compound [150, 210] (APPLY_RULES): the re-fit snaps the plan's rests to 150 s and leaves the user's 90 s, which
  // C16 rejects ([PRO 2.22] step 4). [GEN 2.8] times, work 15 + 3 x mid(reps) a set (low setup 60 s, high 120 s):
  //   A: 300 + (120 + 4 x 45 + 3 x 90) + (60 + 3 x 63 + 2 x 60) + 2 x (60 + 3 x 52.5 + 2 x 60) + (60 + 3 x 52.5 + 2 x 60)
  //      + (60 + 2 x 52.5 + 60) = 300 + 570 + 369 + 675 + 337.5 + 225 = 2,476.5 s, inside 2,520 s;
  //   "Put plan's back" gives the plan's 150 s: + 3 x 60 = 2,656.5 s, past it (edge case 79: "the plan's 150 s rest adds
  //   3 x 60 = 180 s"); B and C at 150 s: 300 + (120 + 180 + 450) + (120 + 117 + 300) = 1,587 s.
  // The answer is applied at [PRO 2.16] step 3, before 2.22 step 5's trial, so the C5 breach is case (b): the candidate
  // holds the generator's recommended option (here one exercise fewer in A: Dead Bug out, 2,431.5 s).
  // D-062: A's only compound is the bench, so its note describes 2 ramp sets (+ 180 s) and the cap is 45 + 3 minutes
  // (budget 2,520 + 180 = 2,700 s); B and C gain 360 s, 1,947 s.
  // Stage 6 finding p8-name-clash/final/P8-F01: the crunch and the dead bug, reps_only entries, are timed on the range
  // their DO line shows, 10-30 (repsCap 30): 15 + 3 x 20 = 75 s a set, 22.5 s more than at 10-15, so A gains 5 x 22.5 =
  // 112.5 s (2,769 s with the ramp sets, 2,949 s with the plan's 150 s) and the cap is 47 + 3 minutes (budget 2,820 s),
  // which again holds the user's 90 s and not the plan's 150 s; without Dead Bug (60 + 2 x 75 + 60 = 270 s) A is 2,679 s.
  const OLD = makeRules({ 'rest.ranges': { compound: [90, 180], heavyStrength: [180, 300], isolation: [60, 120] } });
  const TUNED = makeRules({ 'rest.ranges': { compound: [150, 210], heavyStrength: [180, 300], isolation: [60, 120] } });
  const ISOLATION = [
    ['lateral_raise_dumbbell', '422B08F1', GRID.DB, 800, [12, 20], 3, [0, 2], 23],
    ['bicep_curl_dumbbell', '37FCC2BB', GRID.DB, 1200, [10, 15], 3, [0, 2], 17],
    ['bicep_curl_cable', 'ADA8623C', GRID.STACK, 2000, [10, 15], 3, [0, 2], 20],
    ['crunch', 'DCF3B31B', null, null, [10, 15], 3, [1, 2], 30],
    ['dead_bug', 'D8911FC4', null, null, [10, 15], 2, [1, 2], 30],
  ];
  function budgetPlan() {
    // shownTop is top(L) of [PRO 2.2] at r = rirMin: lateral raise 8 kg (harder 10) ceil((1000 x 42 - 800 x 30) / 800) = 23;
    // curl 12 kg (harder 14) ceil((1400 x 40 - 1200 x 30) / 1200) = 17; cable curl 20 kg (harder 25) 20; reps_only: the cap 30.
    const tracks = [
      makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], load: 8000, target: 10, sets: 4, slots: ['A0', 'B0', 'C0'], lastExposureAt: LAST }),
      makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], load: 10000, target: 7, slots: ['B1', 'C1'], lastExposureAt: LAST }),
      ...ISOLATION.map(([entryId, templateId, grid, load, range, sets, effort, shownTop], i) => makeTrack({
        templateId, entryId, grid, load, range, sets, effort, shownTop, repsCap: 30, target: range[0], slots: [`A${i + 1}`], role: 'accessory',
        templateType: grid === null ? 'reps_only' : 'weight_reps', lastExposureAt: LAST,
      })),
    ];
    const sessions = [
      makeSession('A', [
        makeSlot({ key: 'A0', entryId: 'bench_press_barbell', templateId: '79D0BB3A', restSeconds: 90, restSource: 'user' }),
        ...ISOLATION.map(([entryId, templateId, grid], i) => makeSlot({ key: `A${i + 1}`, entryId, templateId, templateType: grid === null ? 'reps_only' : 'weight_reps', restSeconds: 60 })),
      ]),
      ...['B', 'C'].map((k) => makeSession(k, [
        makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }), makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939' }),
      ])),
    ];
    return makePlan({
      tracks, sessions, stampRules: OLD, profile: { sessionCapMin: 47 + 3 }, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' },
      runtime: { activeFrom: '2026-11-14T10:00:00Z' }, header: { createdAt: '2026-11-21T09:00:00Z' },
    });
  }
  const fewerExercises = () => recordingGenerator({
    restructure: (args) => {
      const p = clone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
      const a = p.sessions[0];
      const out = a.slots.find((s) => s.entryId === 'dead_bug');
      a.slots = a.slots.filter((s) => s !== out);
      a.agreedCount = a.slots.length;
      delete p.tracks[out.trackId];
      return { options: [{ id: 'FEWER_EXERCISES', prescription: p, validatorOk: true }], recommended: 'FEWER_EXERCISES' };
    },
  });
  const finding = { code: 'REST_OUTSIDE_RANGE', scope: { session: 'A', slot: 'A0' } };

  test('unanswered: the user\'s 90 s stays and nothing is restructured (the rest is the validator\'s question)', () => {
    const candidate = runRecalc({ plan: budgetPlan(), exposures: [], runAt: RUN_AT, rules: TUNED, requests: [{ kind: 'APPLY_RULES' }], generator: recordingGenerator() });
    assert.deepEqual(pairFields(slotOf(candidate, 'A0')), { restSeconds: 90, restSource: 'user', supersetGroup: null, supersetSource: 'plan' });
    assert.ok(!candidate.proposals.some((p) => p.kind === 'PROFILE_RESTRUCTURE'));
  });

  test('answered "Put plan\'s back": A0 at 150 s (plan) breaks C5, so the candidate holds the recommended PROFILE_RESTRUCTURE option and passes the validator', () => {
    const head = budgetPlan();
    const candidate = runRecalc({
      plan: head, exposures: [], runAt: RUN_AT, rules: TUNED, requests: [{ kind: 'APPLY_RULES' }], generator: fewerExercises(),
      answered: [answeredQuestion({ session: 'A', findings: [finding], option: 'use-plan' })],
    });
    const [p] = candidate.proposals.filter((x) => x.kind === 'PROFILE_RESTRUCTURE');
    assert.ok(p, 'a PROFILE_RESTRUCTURE proposal');
    assert.equal(p.recommended, 'FEWER_EXERCISES');
    assert.deepEqual(pairFields(slotOf(candidate, 'A0')), straightPlan(150));
    assert.ok(!sessionOf(candidate, 'A').slots.some((s) => s.entryId === 'dead_bug'), 'the candidate holds the recommended option');
    assert.equal(sessionOf(candidate, 'A').agreedCount, 5);
    covered(head, candidate);
    assert.equal(commit(candidate, { rules: TUNED }).validation.passed, true, 'C5 and every other check pass');
  });
});

describe('"Put plan\'s back" on a set count, warm-up, rep range or rest adopted from the app this run that takes its session past the cap (C5)', () => {
  // A 33-minute cap leaves 1,980 - max(180, 99) = 1,800 s. The head: Bench Press (Barbell) 3 x 8-12 and Squat (Barbell)
  // 4 x 6-10 at the plan's 120 s in A, B and C, and in A also Bicep Curl (Dumbbell) 3 x 10-15 at 60 s. [GEN 2.8] times
  // (work 15 + 3 x mid(reps) a set, setup 120 s for the barbell lifts and 60 s for the curl):
  //   A: 300 + (120 + 3 x 45 + 2 x 120) + (120 + 4 x 39 + 3 x 120) + (60 + 3 x 52.5 + 2 x 60) = 1,768.5 s, inside 1,800 s.
  // This run the rebase adopts one app edit in A that pins no track ([SYN 2.4] steps 3 and 4: classes S3 and E1), each
  // past the budget: a fourth curl set (+ 52.5 + 60 = 1,881 s), a warm-up set on the curl (+ time.warmupSetSec 90 s =
  // 1,858.5 s), the curl's range 15-20 (+ 3 x 15 = 1,813.5 s) or the curl's rest at 90 s, inside isolation rest.ranges
  // (+ 2 x 30 = 1,828.5 s). The validator asks one question for A's CAP_TOO_SHORT listing the edit's diff items ("Put
  // plan's back", then "Keep mine unmanaged", [SYN 2.3.10]); answered "Put plan's back", the head's value comes back
  // before the trial ([PRO 2.16] step 3), so A fits again with nothing restructured.
  // D-062: every figure here is + RAMPS_SEC (the bench's and the squat's described ramp sets) and the cap is 33 +
  // RAMPS_MIN (budget 1,800 + 360 = 2,160 s). The warm-up set is written on the curl: one written on the bench, the
  // first upper-body compound, stands in for one of the 2 ramp sets its note describes and adds no time.
  const CURL = 'tr-37FCC2BB-1';
  const BENCH = 'tr-79D0BB3A-1';
  const capFinding = { code: 'CAP_TOO_SHORT', scope: { session: 'A' } };
  function capPlan() {
    const tracks = [
      makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], load: 8000, target: 10, slots: ['A0', 'B0', 'C0'], role: 'main', lastExposureAt: LAST }),
      makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], load: 10000, target: 7, sets: 4, slots: ['A1', 'B1', 'C1'], role: 'main', lastExposureAt: LAST }),
      makeTrack({
        templateId: '37FCC2BB', entryId: 'bicep_curl_dumbbell', grid: GRID.DB, range: [10, 15], load: 1200, target: 10, shownTop: 17, effort: [0, 2], repsCap: 30,
        slots: ['A2'], role: 'accessory', lastExposureAt: LAST,
      }),
    ];
    const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
      makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
      makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939' }),
      ...(k === 'A' ? [makeSlot({ key: 'A2', entryId: 'bicep_curl_dumbbell', templateId: '37FCC2BB', restSeconds: 60 })] : []),
    ]));
    return makePlan({
      tracks, sessions, profile: { sessionCapMin: 33 + RAMPS_MIN }, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' },
      runtime: { activeFrom: '2026-11-14T10:00:00Z' }, header: { createdAt: '2026-11-21T09:00:00Z' },
    });
  }
  const trackOf = (plan, id) => plan.prescription.tracks[id];
  const slotIn = (plan, key) => plan.prescription.sessions.flatMap((s) => s.slots).find((s) => s.key === key);
  const rxRecord = (track, warmups) => ({ load: track.rx.load, sets: track.rx.sets, repRange: clone(track.rx.repRange), target: track.rx.target, warmups: clone(warmups) });
  // Each edit as the rebase adopts it: the rebased plan and its adopted record (kind, scope, paths and diff items).
  const EDITS = {
    sets: {
      slot: 'A2', trackId: CURL, kind: 'sets', items: ['setAdded:37FCC2BB#0:s3'],
      apply: (p) => Object.assign(trackOf(p, CURL), { rx: { ...trackOf(p, CURL).rx, sets: 4 }, base: { ...trackOf(p, CURL).base, sets: 4 } }),
    },
    warmup: {
      slot: 'A2', trackId: CURL, kind: 'sets', items: ['setAdded:37FCC2BB#0:s3', 'setType:37FCC2BB#0:s0'],
      apply: (p) => { slotIn(p, 'A2').warmups = [{ reps: 8, loadPct: 50 }]; },
    },
    range: {
      slot: 'A2', trackId: CURL, kind: 'range', items: ['repRange:37FCC2BB#0:s0', 'repRange:37FCC2BB#0:s1', 'repRange:37FCC2BB#0:s2'],
      apply: (p) => Object.assign(trackOf(p, CURL), { rx: { ...trackOf(p, CURL).rx, repRange: [15, 20], target: 15 }, base: { ...trackOf(p, CURL).base, repRange: [15, 20] } }),
    },
    rest: {
      slot: 'A2', trackId: CURL, kind: 'rest', items: ['rest:37FCC2BB#0'],
      apply: (p) => Object.assign(slotIn(p, 'A2'), { restSeconds: 90, restSource: 'user' }),
    },
  };
  function adoptedEdit(head, name, rebasedPlan = clone(head)) {
    const e = EDITS[name];
    e.apply(rebasedPlan);
    const index = head.prescription.sessions[0].slots.findIndex((s) => s.key === e.slot);
    const slotPaths = [`/sessions/A/slots/${e.slot}`, `/sessions/0/slots/${index}`];
    const record = e.kind === 'rest'
      ? {
        kind: 'rest', scope: { session: 'A', slot: e.slot, trackId: e.trackId }, paths: slotPaths, from: { restSeconds: 60, restSource: 'plan' },
        to: { restSeconds: 90, restSource: 'user' }, reason: { code: 'APP_REST', params: { rest: 90 } }, items: e.items,
      }
      : {
        kind: e.kind, scope: { session: 'A', slot: e.slot, trackId: e.trackId }, paths: [...slotPaths, `/tracks/${e.trackId}/rx`, `/tracks/${e.trackId}/base`],
        from: rxRecord(trackOf(head, e.trackId), slotIn(head, e.slot).warmups), to: rxRecord(trackOf(rebasedPlan, e.trackId), slotIn(rebasedPlan, e.slot).warmups),
        reason: { code: 'APP_EDIT', params: { items: [], classes: [] } }, items: e.items,
      };
    return { plan: rebasedPlan, adopted: [record] };
  }
  const putBack = (name) => answeredQuestion({
    session: 'A', findings: [capFinding], option: 'use-plan', itemKeys: [...EDITS[name].items].sort(), options: ['use-plan', 'keep-unmanaged'], slots: [EDITS[name].slot],
  });
  const capOpen = (plan, sessions = ['A']) => headValidation(plan, { db: makeDatabase() }).findings
    .some((f) => f.code === 'CAP_TOO_SHORT' && sessions.includes(f.scope.session) && f.accepted !== true);
  const notApplied = (candidate) => candidate.suggestions.filter((s) => s.code === 'ANSWER_NOT_APPLIED');

  test('the head fits: A is inside the budget and the head passes the validator', () => {
    const head = capPlan();
    assert.equal(capOpen(head), false);
    assert.equal(head.validation.passed, true);
  });

  for (const name of Object.keys(EDITS)) {
    test(`${name}: unanswered, the adopted edit stays and A is past its budget (the validator's question)`, () => {
      const head = capPlan();
      const candidate = runRecalc({ plan: head, rebased: adoptedEdit(head, name), exposures: [], runAt: RUN_AT, generator: recordingGenerator() });
      assert.equal(capOpen(candidate.plan), true, 'CAP_TOO_SHORT for A, not accepted');
      assert.ok(!candidate.proposals.some((p) => p.kind === 'PROFILE_RESTRUCTURE'), 'the adopted edit is asked about, never restructured away');
    });

    test(`${name}: answered "Put plan's back", the head's value comes back, A fits and the candidate passes the validator`, () => {
      const head = capPlan();
      const candidate = runRecalc({ plan: head, rebased: adoptedEdit(head, name), exposures: [], runAt: RUN_AT, generator: recordingGenerator(), answered: [putBack(name)] });
      const { slot, trackId } = EDITS[name];
      const track = trackOf(candidate.plan, trackId);
      const headTrack = trackOf(head, trackId);
      assert.deepEqual(notApplied(candidate), [], 'the answer is applied');
      assert.deepEqual({ sets: track.rx.sets, baseSets: track.base.sets, repRange: track.rx.repRange, baseRange: track.base.repRange, target: track.rx.target },
        { sets: headTrack.rx.sets, baseSets: headTrack.base.sets, repRange: headTrack.rx.repRange, baseRange: headTrack.base.repRange, target: headTrack.rx.target });
      assert.deepEqual(slotOf(candidate, slot).warmups, slotIn(head, slot).warmups);
      assert.deepEqual(pairFields(slotOf(candidate, slot)), pairFields(slotIn(head, slot)));
      assert.equal(capOpen(candidate.plan), false, 'A fits again');
      assert.ok(!candidate.proposals.some((p) => p.kind === 'PROFILE_RESTRUCTURE'), 'nothing is restructured');
      covered(head, candidate);
      assert.equal(commit(candidate).validation.passed, true, 'C5 and every other check pass');
    });
  }

  // Stage 6 finding P2-03: the changelog names the restoration. The edit's ADOPTED_EDIT item ("your change in the app,
  // kept") is superseded in place, same id and paths, by OPTION_APPLIED with reason PUT_PLAN_BACK, from the app's value
  // back to the plan's; the preview's change list reads the same items.
  for (const name of Object.keys(EDITS)) {
    test(`${name}: answered "Put plan's back", the changelog reads the edit as put back, not kept (P2-03)`, () => {
      const head = capPlan();
      const rebased = adoptedEdit(head, name);
      const [record] = rebased.adopted;
      const candidate = runRecalc({ plan: head, rebased, exposures: [], runAt: RUN_AT, generator: recordingGenerator(), answered: [putBack(name)] });
      assert.deepEqual(candidate.changelog.filter((c) => c.kind === 'ADOPTED_EDIT'), [], 'no item says the app edit was kept');
      const restored = candidate.changelog.filter((c) => c.reason.code === 'PUT_PLAN_BACK');
      assert.equal(restored.length, 1);
      assert.deepEqual(
        { kind: restored[0].kind, scope: restored[0].scope, paths: restored[0].paths, from: restored[0].from, to: restored[0].to, auto: restored[0].auto, rule: restored[0].rule },
        { kind: 'OPTION_APPLIED', scope: record.scope, paths: record.paths, from: record.to, to: record.from, auto: false, rule: 'progression.answers.putBack' },
      );
      assert.equal(restored[0].reason.params.questionId, putBack(name).question.questionId);
      assert.equal(restored[0].reason.params.edit, record.reason.code, 'the edit it undid');
      assert.deepEqual(restored[0].reason.params.codes, ['CAP_TOO_SHORT']);
      covered(head, candidate);
    });
  }

  test('a load edited in the app (pinning the curl) and a set added with it, both put back: one PUT_PLAN_BACK item, the head\'s track and warm-ups (P2-03)', () => {
    const head = capPlan();
    const rebasedPlan = clone(head);
    const curl = trackOf(rebasedPlan, CURL);
    Object.assign(curl.rx, { load: 1400, sets: 4 });
    curl.base.sets = 4;
    const items = ['setAdded:37FCC2BB#0:s3', 'value:37FCC2BB#0:s0'];
    const adopted = [{
      kind: 'sets+values', scope: { session: 'A', slot: 'A2', trackId: CURL }, paths: ['/sessions/A/slots/A2', '/sessions/0/slots/2', `/tracks/${CURL}/rx`, `/tracks/${CURL}/base`],
      from: rxRecord(trackOf(head, CURL), []), to: rxRecord(curl, []), reason: { code: 'APP_EDIT', params: { items: ['value:37FCC2BB#0:s0'], classes: ['E1'] } }, items,
    }];
    const candidate = runRecalc({
      plan: head, rebased: { plan: rebasedPlan, adopted, pinned: [CURL] }, exposures: [], runAt: RUN_AT, generator: recordingGenerator(),
      answered: [answeredQuestion({ session: 'A', findings: [capFinding], option: 'use-plan', itemKeys: items, options: ['use-plan', 'keep-unmanaged'], slots: ['A2'] })],
    });
    assert.deepEqual([trackOf(candidate.plan, CURL).rx.load, trackOf(candidate.plan, CURL).rx.sets], [1200, 3], "the head's load and sets");
    assert.deepEqual(candidate.changelog.filter((c) => c.kind === 'ADOPTED_EDIT'), []);
    assert.deepEqual(candidate.changelog.filter((c) => c.reason.code === 'PUT_PLAN_BACK').map((c) => [c.kind, c.from.sets, c.to.sets, c.from.load, c.to.load]), [['OPTION_APPLIED', 4, 3, 1400, 1200]]);
    covered(head, candidate);
  });

  test('sets put back and the rest kept: only the set edit reads as put back; the rest stays "your change in the app, kept" (P2-03)', () => {
    const head = capPlan();
    const rebased = adoptedEdit(head, 'sets');
    const rest = adoptedEdit(head, 'rest', rebased.plan);
    const candidate = runRecalc({
      plan: head, rebased: { plan: rest.plan, adopted: [...rest.adopted, ...rebased.adopted] }, exposures: [], runAt: RUN_AT, generator: recordingGenerator(),
      answered: [putBack('sets')],
    });
    assert.deepEqual(candidate.changelog.filter((c) => c.kind === 'ADOPTED_EDIT').map((c) => c.reason.code), ['APP_REST']);
    assert.deepEqual(candidate.changelog.filter((c) => c.reason.code === 'PUT_PLAN_BACK').map((c) => c.reason.params.edit), ['APP_EDIT']);
    covered(head, candidate);
  });

  test('sets: a question that lists only the added set puts back the set count and leaves the rest the user set on the same exercise', () => {
    const head = capPlan();
    const rebased = adoptedEdit(head, 'sets');
    const rest = adoptedEdit(head, 'rest', rebased.plan);
    const candidate = runRecalc({
      plan: head, rebased: { plan: rest.plan, adopted: [...rest.adopted, ...rebased.adopted] }, exposures: [], runAt: RUN_AT, generator: recordingGenerator(),
      answered: [putBack('sets')],
    });
    assert.equal(trackOf(candidate.plan, CURL).rx.sets, 3);
    assert.deepEqual(pairFields(slotOf(candidate, 'A2')), { restSeconds: 90, restSource: 'user', supersetGroup: null, supersetSource: 'plan' });
    assert.deepEqual(notApplied(candidate), []);
  });

  test('sets: the put-back takes the set count alone back, so a repair of this run on the same track stays (WORKOUT_AMENDED, [SYN 2.3.9])', () => {
    const head = capPlan();
    const rebased = adoptedEdit(head, 'sets');
    // The amended workout's re-decision: 10 kg, with top(10 kg) = ceil((1200 x 40 - 1000 x 30) / 1000) = 18 shown.
    const repaired = clone(trackOf(rebased.plan, CURL));
    Object.assign(repaired.rx, { load: 1000, repRange: [10, 18] });
    repaired.lastAnchor = 1000;
    const repairs = [{ decisionId: 'd-0001', trackId: CURL, result: 'corrected', stateAfter: repaired, from: { load: 1200 }, to: { load: 1000 } }];
    const candidate = runRecalc({
      plan: head, rebased: { ...rebased, repairs }, exposures: [], runAt: RUN_AT, generator: recordingGenerator(), answered: [putBack('sets')],
    });
    const track = trackOf(candidate.plan, CURL);
    assert.equal(track.rx.sets, 3, 'the head\'s set count');
    assert.equal(track.base.sets, 3);
    assert.deepEqual([track.rx.load, track.rx.repRange], [1000, [10, 18]], 'the corrected load and its shown range stay');
    assert.ok(candidate.changelog.some((c) => c.kind === 'CORRECTION' && c.scope?.trackId === CURL), 'the CORRECTION item');
    covered(head, candidate);
  });

  test('top set: a back-off set added to bench in A, which all three sessions share, is put back as 1 top set and 3 back-off sets', () => {
    // An intermediate with a strength goal: Bench Press (Barbell) and Squat (Barbell) as 1 top set 3-5 and 3 back-off
    // sets 5-6 at 180 s in A, B and C (rx.sets 4), 1,863 s a session. A fifth bench set in A's routine is adopted for the
    // one bench track ([SYN 2.4] step 3: rx.sets 5, rx.backoff.sets 4), 2,074.5 s a session, past a 35-minute cap's
    // 2,100 - 180 = 1,920 s. D-062: each figure + RAMPS_SEC, under a cap of 35 + RAMPS_MIN (budget 2,280 s).
    const top = (templateId, entryId, load, backoffLoad, keys) => makeTrack({
      templateId, entryId, method: 'top_backoff', grid: GRID.BAR, range: [3, 5], effort: [1, 2], sets: 4, load, target: 4,
      topSet: { repRange: [3, 5], target: 4 }, backoff: { sets: 3, repRange: [5, 6], load: backoffLoad }, slots: keys, lastExposureAt: LAST,
    });
    const head = makePlan({
      tracks: [top('79D0BB3A', 'bench_press_barbell', 8000, 7250, ['A0', 'B0', 'C0']), top('D04AC939', 'squat_barbell', 10000, 9250, ['A1', 'B1', 'C1'])],
      sessions: ['A', 'B', 'C'].map((k) => makeSession(k, [
        makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A', scheme: 'top_backoff', restSeconds: 180 }),
        makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939', scheme: 'top_backoff', restSeconds: 180 }),
      ])),
      profile: { goals: ['strength'], sessionCapMin: 35 + RAMPS_MIN }, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' },
      runtime: { activeFrom: '2026-11-14T10:00:00Z' }, header: { createdAt: '2026-11-21T09:00:00Z' },
    });
    assert.equal(capOpen(head, ['A', 'B', 'C']), false, 'the head fits');
    const rebasedPlan = clone(head);
    const bench = trackOf(rebasedPlan, BENCH);
    Object.assign(bench.rx, { sets: 5, backoff: { ...bench.rx.backoff, sets: 4 } });
    bench.base.sets = 5;
    const items = ['setAdded:79D0BB3A#0:s4'];
    const adopted = [{
      kind: 'sets', scope: { session: 'A', slot: 'A0', trackId: BENCH }, paths: ['/sessions/A/slots/A0', '/sessions/0/slots/0', `/tracks/${BENCH}/rx`, `/tracks/${BENCH}/base`],
      from: rxRecord(trackOf(head, BENCH), []), to: rxRecord(bench, []), reason: { code: 'APP_EDIT', params: { items: [], classes: [] } }, items,
    }];
    const unanswered = runRecalc({ plan: head, rebased: { plan: rebasedPlan, adopted }, exposures: [], runAt: RUN_AT, generator: recordingGenerator() });
    assert.equal(capOpen(unanswered.plan), true, 'unanswered, A is past its budget');
    const candidate = runRecalc({
      plan: head, rebased: { plan: rebasedPlan, adopted }, exposures: [], runAt: RUN_AT, generator: recordingGenerator(),
      answered: [answeredQuestion({ session: 'A', findings: [capFinding], option: 'use-plan', itemKeys: items, options: ['use-plan', 'keep-unmanaged'], slots: ['A0'] })],
    });
    const track = trackOf(candidate.plan, BENCH);
    assert.deepEqual({ sets: track.rx.sets, baseSets: track.base.sets, backoff: track.rx.backoff, topSet: track.rx.topSet },
      { sets: 4, baseSets: 4, backoff: trackOf(head, BENCH).rx.backoff, topSet: trackOf(head, BENCH).rx.topSet });
    assert.deepEqual(notApplied(candidate), []);
    assert.equal(capOpen(candidate.plan, ['A', 'B', 'C']), false, 'every session fits again');
    covered(head, candidate);
    assert.equal(commit(candidate).validation.passed, true);
  });
});

describe('"Put plan\'s back" restores a head exercise that a new injury of the same run excludes: its safety swap follows ([PRO 2.16] step 3, [PRO 7])', () => {
  // This run the user swapped bench in session B for Lateral Raise (Dumbbell) in the app (the rebase's B2, replacing
  // B0), and the check-in reports a moderate shoulder injury that lateral raises aggravate and that a professional
  // restricted for deep shoulder extension (bench's tag). The swap-in fails C2: the validator asks ("Put plan's back"
  // first, then "Drop it"). Answered "Put plan's back", bench is back in B before the safety swaps run, so bench, which
  // the same injury excludes, takes its safety swap in A, B and C: the first passing database swap, joint-friendlier
  // first for an injury ([PRO 2.22] step 3): Incline Bench Press (Dumbbell) (shoulder stress 1, no excluded tag).
  const LATERAL = 'tr-422B08F1-1';
  const shoulder = injury('shoulder', { aggravatingTags: ['lateral_raise'], restrictionTags: ['deep_shoulder_extension'] });
  function swappedInApp(head) {
    const rebasedPlan = clone(head);
    rebasedPlan.prescription.sessions[1].slots[0] = makeSlot({
      key: 'B2', entryId: 'lateral_raise_dumbbell', templateId: '422B08F1', trackId: LATERAL, restSeconds: 60, restSource: 'user', slotType: 'adopted',
    });
    rebasedPlan.prescription.tracks['tr-79D0BB3A-1'].slots = ['A0', 'C0'];
    rebasedPlan.prescription.tracks[LATERAL] = makeTrack({
      templateId: '422B08F1', entryId: 'lateral_raise_dumbbell', grid: GRID.DB, range: [12, 20], load: null, target: 12, slots: ['B2'], role: 'accessory',
      repsCap: 30, state: 'CALIBRATING',
    });
    const adopted = [{
      kind: 'swap', scope: { session: 'B', slot: 'B2', trackId: LATERAL }, paths: ['/sessions', `/tracks/${LATERAL}`, '/tracks/tr-79D0BB3A-1'],
      from: { slot: 'B0', templateId: '79D0BB3A', entryId: 'bench_press_barbell' },
      to: { slot: 'B2', templateId: '422B08F1', entryId: 'lateral_raise_dumbbell', title: 'Lateral Raise (Dumbbell)', templateType: 'weight_reps' },
      reason: { code: 'USER_EDIT', params: {} }, needsTargets: true, swapped: true, replaces: 'B0', prefill: [],
    }];
    return { plan: rebasedPlan, adopted, adoptedSlots: ['B2'] };
  }

  test('bench, restored in B, is swapped with A and C for Incline Bench Press (Dumbbell); the lateral raise is gone; a SAFETY_SWAP lists the alternatives', () => {
    const head = liftPlan();
    const candidate = runRecalc({
      plan: head, rebased: swappedInApp(head), exposures: [], runAt: RUN_AT, profileChanges: { injuries: [shoulder] }, generator: recordingGenerator(),
      answered: [answeredQuestion({ session: 'B', findings: [{ code: 'INJURY_EXCLUDED', scope: { session: 'B', slot: 'B2' } }], option: 'use-plan', itemKeys: ['swap:B2'], options: ['use-plan', 'drop'] })],
    });
    const active = candidate.plan.prescription.sessions.flatMap((s) => s.slots);
    assert.equal(active.filter((s) => s.entryId === 'bench_press_barbell' || s.entryId === 'lateral_raise_dumbbell').length, 0);
    const incline = active.filter((s) => s.entryId === 'incline_press_dumbbell');
    assert.equal(incline.length, 3, 'one incline press in each of A, B and C');
    assert.equal(new Set(incline.map((s) => s.trackId)).size, 1, 'sharing one track');
    for (const k of ['A', 'B', 'C']) assert.equal(sessionOf(candidate, k).slots.length, 2, `${k} holds two exercises`);
    assert.ok(candidate.changelog.some((c) => c.kind === 'SWAP' && c.reason.code === 'PROFILE_CHANGE'), 'a SWAP item with reason PROFILE_CHANGE');
    assert.ok(candidate.proposals.some((p) => p.kind === 'SAFETY_SWAP'), 'a SAFETY_SWAP proposal');
    assert.equal(commit(candidate).validation.passed, true, 'the candidate passes the validator');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The targets of an exercise the user swapped in in the app (S4-14-RR2-09; [SYN 2.4] step 2 "Swap-ins and additions
// become new tracks with needsTargets: true. Their starting targets come from history ... capped at the values Hevy
// prefilled"; [PRO 2.22]: the fields no app edit can set, a slot's caution set and extra reserve and a track's effort,
// are the engine's under profile' when its track is created, T1 or T2; [PRO 2.3] T1 "prescription from build-plan or the
// strength module"; [GEN 2.7]; DESIGN.md 4.15 `strength`).

describe('an exercise swapped in in the app gets the engine\'s targets under profile\' (needsTargets)', () => {
  // The head: Bench Press (Barbell) 3 x 8-12 and Leg Press 3 x 8-12 in A, B and C, with a moderate knee injury (leg
  // press knee stress 1, no caution). In the app the user swapped B's Leg Press for Squat (Barbell); the rebase adopts it
  // as B2 (replacing B1) on a CALIBRATING stand-in track with Hevy's 3 sets and the rest the user's (150 s, restSource
  // user). The lifter told the interview a squat of 100 kg x 8 (knownLifts, no RPE). For an intermediate with a mass
  // goal, [GEN 2.7] gives the database-main squat double progression (top sets need a strength goal), compound reps 6-10
  // narrowed by the entry's hypertrophy default 6-10, effort 1-2 plus one rep in reserve at knee stress 2 (2-3), the
  // knee caution and extraRir 1, and up to three alternatives, each safety-checked for profile' and none already in the
  // session ([GEN 2.5] runners-up; the squat's own swaps, Goblet Squat and Leg Press, pass at knee stress 1). Starting
  // load ([STR 2.9] step H3 and 2.10 step I): e1RM 100 x 38 / 30 = 126.67 kg, raw = 126.67 x 30 / (30 + 6 + 3) = 97.44,
  // T = 97.44 x 0.95 x 0.90 = 83.31 -> 82.5 kg on the bar, then one bar step lower for the reported knee (R-06-103: the
  // squat loads the knee at stress 2, at least 1) -> 80 kg. Hevy prefilled 77.5 kg, so the start is capped at 77.5 kg;
  // top(77.5 kg) at r = 2: need = ceil((8000 x 38 - 7750 x 32) / 7750) = 8 -> 6-10. A prefill at or above the start
  // (80 or 90 kg) leaves it at 80 kg.
  const SQUAT_TRACK = 'tr-D04AC939-1';
  const PRESS_TRACK = 'tr-C7973E0E-1';
  const PLATE = { kind: 'linear', unit: 'kg', base: 0, step: 250, max: null };
  const knee = injury('knee');
  function legPlan() {
    const keys = ['A', 'B', 'C'];
    const tracks = [
      makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], load: 8000, target: 10, slots: keys.map((k) => `${k}0`), role: 'main', lastExposureAt: LAST }),
      makeTrack({ templateId: 'C7973E0E', entryId: 'leg_press', grid: PLATE, range: [8, 12], load: 12000, target: 10, slots: keys.map((k) => `${k}1`), role: 'accessory', lastExposureAt: LAST }),
    ];
    const sessions = keys.map((k) => makeSession(k, [
      makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
      makeSlot({ key: `${k}1`, entryId: 'leg_press', templateId: 'C7973E0E' }),
    ]));
    return makePlan({
      tracks, sessions, profile: { injuries: [knee], knownLifts: [{ entryId: 'squat_barbell', weightKg: 100, reps: 8, rpe: null, date: null }] },
      planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: '2026-11-14T10:00:00Z' }, header: { createdAt: '2026-11-21T09:00:00Z' },
    });
  }
  function swappedIn(head, prefillKg) {
    const rebasedPlan = clone(head);
    rebasedPlan.prescription.sessions[1].slots[1] = makeSlot({
      key: 'B2', entryId: 'squat_barbell', templateId: 'D04AC939', trackId: SQUAT_TRACK, restSeconds: 150, restSource: 'user', slotType: 'adopted',
    });
    rebasedPlan.prescription.tracks[PRESS_TRACK].slots = ['A1', 'C1'];
    rebasedPlan.prescription.tracks[SQUAT_TRACK] = makeTrack({
      templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [8, 12], load: null, target: 8, sets: 3, slots: ['B2'], role: 'main', state: 'CALIBRATING',
    });
    const adopted = [{
      kind: 'swap', scope: { session: 'B', slot: 'B2', trackId: SQUAT_TRACK }, paths: ['/sessions', `/tracks/${SQUAT_TRACK}`, `/tracks/${PRESS_TRACK}`],
      from: { slot: 'B1', templateId: 'C7973E0E', entryId: 'leg_press' },
      to: { slot: 'B2', templateId: 'D04AC939', entryId: 'squat_barbell', title: 'Squat (Barbell)', templateType: 'weight_reps' },
      reason: { code: 'USER_EDIT', params: {} }, needsTargets: true, swapped: true, replaces: 'B1',
      prefill: prefillKg.map((weightKg) => ({ weightKg, reps: 8 })),
    }];
    return { plan: rebasedPlan, adopted, adoptedSlots: ['B2'] };
  }
  const strength = { account: null, cache: { workouts: {} } };
  const run = (prefillKg) => {
    const head = legPlan();
    return { head, candidate: runRecalc({ plan: head, rebased: swappedIn(head, prefillKg), exposures: [], runAt: RUN_AT, strength }) };
  };

  test('the squat\'s track: double progression, 6-10, target 6, effort 2-3 (base and rx), Hevy\'s 3 sets, 77.5 kg (the strength module\'s 80 kg, 82.5 kg one step lower for the knee, capped at the prefill)', () => {
    const { candidate } = run([77.5, 77.5, 77.5]);
    const squat = candidate.plan.prescription.tracks[SQUAT_TRACK];
    assert.equal(squat.method, 'double');
    assert.deepEqual(squat.base.repRange, [6, 10]);
    assert.deepEqual(squat.rx.repRange, [6, 10]);
    assert.equal(squat.rx.target, 6);
    assert.deepEqual(squat.base.effort, { rirMin: 2, rirMax: 3 });
    assert.deepEqual(squat.rx.effort, { rirMin: 2, rirMax: 3 });
    assert.equal(squat.rx.sets, 3);
    assert.equal(squat.rx.load, 7750);
    assert.equal(squat.state, 'PROGRESSING', 'T1: a load is known');
  });

  test('a prefill above the strength module\'s start does not raise it: 90 kg prefilled gives 80 kg (82.5 kg one step lower for the knee)', () => {
    const { candidate } = run([90, 90, 90]);
    assert.equal(candidate.plan.prescription.tracks[SQUAT_TRACK].rx.load, 8000);
  });

  test('B2 carries the knee caution, one more rep in reserve, the double scheme and the pool-safe alternatives; its rest stays the user\'s', () => {
    const { candidate } = run([80, 80, 80]);
    const slot = slotOf(candidate, 'B2');
    assert.deepEqual(slot.cautionIds, ['knees_follow_toes']);
    assert.equal(slot.extraRir, 1);
    assert.equal(slot.scheme, 'double');
    assert.ok(slot.alternatives.length >= 1 && slot.alternatives.length <= 3, `one to three alternatives (${slot.alternatives.join(', ')})`);
    const inSession = sessionOf(candidate, 'B').slots.map((s) => s.entryId);
    for (const id of slot.alternatives) {
      const entry = makeDatabase().entries.get(id);
      assert.ok(entry, `${id} is a database entry`);
      assert.ok(!inSession.includes(id), `${id} is not already in session B`);
      assert.ok((entry.joints.knee ?? 0) <= 2, `${id} passes the moderate knee injury's pool`);
    }
    assert.equal(slot.restSeconds, 150);
    assert.equal(slot.restSource, 'user');
    assert.equal(slot.managed, true);
  });

  test('an engine item (auto, not the ADOPTED_EDIT) explains the targets: the track\'s rx and base and B2\'s caution and reserve; the candidate passes C2', () => {
    const { head, candidate } = run([80, 80, 80]);
    const engine = (c) => c.kind !== 'ADOPTED_EDIT' && c.auto === true;
    for (const path of [`/tracks/${SQUAT_TRACK}/rx`, `/tracks/${SQUAT_TRACK}/base`, '/sessions/1/slots/1/cautionIds', '/sessions/1/slots/1/extraRir']) {
      assert.ok(pathCovered(candidate, path, engine), `${path} is in an engine item`);
    }
    assert.ok(candidate.changelog.some((c) => c.kind === 'CALIBRATED' && c.scope?.trackId === SQUAT_TRACK), 'the stand-in track leaves calibration with a CALIBRATED item');
    covered(head, candidate);
    assert.equal(commit(candidate).validation.passed, true, 'the candidate passes the validator (C2: caution and reserve at knee stress 2)');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Stage 6 findings P2-04 and P2 N2 on this run's answers ([PRO 2.16] step 3; DESIGN.md section 9 "At recalculation";
// [SYN 2.3.10], [SYN 2.4] step 3). The plans: Bench Press (Barbell) 3 x 8-12 and Squat (Barbell) 4 x 6-10, one track
// each, shared by sessions A, B and C, at the plan's 120 s, and in A also Bicep Curl (Dumbbell) 3 x 10-15 at 60 s
// (and, where `cable`, Bicep Curl (Cable) 3 x 10-15 at 60 s). [GEN 2.8] times (work 15 + 3 x mid(reps) a set, setup
// 120 s for the barbell lifts and 60 s for the curls), as the C5 describe above computes them:
//   A: 300 + 495 + 636 + 337.5 = 1,768.5 s (+ 337.5 s with the cable curl: 2,106 s); B and C: 300 + 495 + 636 = 1,431 s;
//   one more squat set: + 39 + 120 = 159 s; one more dumbbell curl set: + 52.5 + 60 = 112.5 s.

const SHARED_SQUAT = 'tr-D04AC939-1';
const OWN_SQUAT = 'tr-D04AC939-2';
const capOf = (plan, session) => headValidation(plan, { db: makeDatabase() }).findings.find((f) => f.code === 'CAP_TOO_SHORT' && f.scope.session === session) ?? null;
const notAppliedOf = (candidate) => candidate.suggestions.filter((s) => s.code === 'ANSWER_NOT_APPLIED');
const trackIn = (candidate, id) => candidate.plan.prescription.tracks[id];
const rxOf = (track, warmups = []) => ({ load: track.rx.load, sets: track.rx.sets, repRange: clone(track.rx.repRange), target: track.rx.target, warmups: clone(warmups) });

// `cap` is the cap the figures are worked for; the profile's is RAMPS_MIN more (D-062, above).
function sharedPlan({ cap, cable = false, overlays }) {
  const tracks = [
    makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], load: 8000, target: 10, slots: ['A0', 'B0', 'C0'], role: 'main', lastExposureAt: LAST }),
    makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], load: 10000, target: 7, sets: 4, slots: ['A1', 'B1', 'C1'], role: 'main', lastExposureAt: LAST }),
    makeTrack({
      templateId: '37FCC2BB', entryId: 'bicep_curl_dumbbell', grid: GRID.DB, range: [10, 15], load: 1200, target: 10, shownTop: 17, effort: [0, 2], repsCap: 30,
      slots: ['A2'], role: 'accessory', lastExposureAt: LAST,
    }),
    ...(cable ? [makeTrack({
      templateId: 'ADA8623C', entryId: 'bicep_curl_cable', grid: GRID.STACK, range: [10, 15], load: 2000, target: 10, shownTop: 20, effort: [0, 2], repsCap: 30,
      slots: ['A3'], role: 'accessory', lastExposureAt: LAST,
    })] : []),
  ];
  const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
    makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
    makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939' }),
    ...(k === 'A' ? [makeSlot({ key: 'A2', entryId: 'bicep_curl_dumbbell', templateId: '37FCC2BB', restSeconds: 60 })] : []),
    ...(k === 'A' && cable ? [makeSlot({ key: 'A3', entryId: 'bicep_curl_cable', templateId: 'ADA8623C', restSeconds: 60 })] : []),
  ]));
  return makePlan({
    tracks, sessions, overlays, profile: { sessionCapMin: cap + RAMPS_MIN }, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' },
    runtime: { activeFrom: '2026-11-14T10:00:00Z' }, header: { createdAt: '2026-11-21T09:00:00Z' },
  });
}

describe('"Keep my change" on a session past the plan\'s time but within the cap itself records the estimate the question lists (Stage 6 P2-04, DESIGN.md section 9, C5)', () => {
  // A 33-minute cap leaves 1,980 - max(180, 99) = 1,800 s. A fourth curl set added in A's routine (the curl's own
  // track) takes A to 1,881 s: past 1,800 s, within 1,980 s. The validator's question offers "Keep my change" first and
  // lists the finding with the estimate the validator's decisionFor records as its value ([SYN 2.3.10]); the answer
  // records that value, so the accepted CAP_TOO_SHORT relaxes exactly this session's estimate (decisionCovers) and the
  // next validation passes instead of asking the same question again.
  const CURL = 'tr-37FCC2BB-1';
  const item = 'setAdded:37FCC2BB#0:s3';
  function curlSetAdded(head) {
    const plan = clone(head);
    const curl = plan.prescription.tracks[CURL];
    curl.rx.sets = 4;
    curl.base.sets = 4;
    return {
      plan,
      adopted: [{
        kind: 'sets', scope: { session: 'A', slot: 'A2', trackId: CURL }, paths: ['/sessions/A/slots/A2', '/sessions/0/slots/2', `/tracks/${CURL}/rx`, `/tracks/${CURL}/base`],
        from: rxOf(head.prescription.tracks[CURL]), to: rxOf(curl), reason: { code: 'APP_EDIT', params: { items: [], classes: [] } }, items: [item],
      }],
    };
  }
  const keep = (value) => answeredQuestion({
    session: 'A', findings: [{ code: 'CAP_TOO_SHORT', scope: { session: 'A' }, ...(value === undefined ? {} : { value }) }], option: 'keep-change', itemKeys: [item],
    options: ['keep-change', 'use-plan'], slots: ['A2'],
  });

  test('unanswered: A is estimated at 1,881 s, past the 1,800 s the plan allows and within the 33-minute cap, and C5 blocks', () => {
    const head = sharedPlan({ cap: 33 });
    assert.equal(capOf(head, 'A'), null, 'the head fits');
    const candidate = runRecalc({ plan: head, rebased: curlSetAdded(head), exposures: [], runAt: RUN_AT });
    const finding = capOf(candidate.plan, 'A');
    assert.deepEqual([finding?.params.estimatedSec, finding?.params.budgetSec, finding?.params.capMin, finding?.accepted], [1881 + RAMPS_SEC, 1800 + RAMPS_SEC, 33 + RAMPS_MIN, false]);
  });

  test('answered with the estimate: CAP_TOO_SHORT {session: A} recorded with value 1,881, the fourth set stays, and the candidate passes the validator', () => {
    const head = sharedPlan({ cap: 33 });
    const candidate = runRecalc({ plan: head, rebased: curlSetAdded(head), exposures: [], runAt: RUN_AT, answered: [keep(1881 + RAMPS_SEC)] });
    assert.deepEqual(decisionsOf(candidate, 'CAP_TOO_SHORT'), [{ code: 'CAP_TOO_SHORT', scope: { session: 'A' }, choice: 'keep', value: 1881 + RAMPS_SEC, at: '2026-11-24' }]);
    assert.equal(trackIn(candidate, CURL).rx.sets, 4, 'the user\'s set stays');
    assert.equal(capOf(candidate.plan, 'A')?.accepted, true, 'the decision covers A\'s estimate');
    covered(head, candidate);
    assert.equal(commit(candidate).validation.passed, true, 'C5 and every other check pass');
  });

  test('an estimate below this run\'s (a question priced on a shorter session) relaxes nothing: C5 still blocks, so the longer session is asked about again', () => {
    const head = sharedPlan({ cap: 33 });
    const candidate = runRecalc({ plan: head, rebased: curlSetAdded(head), exposures: [], runAt: RUN_AT, answered: [keep(1850 + RAMPS_SEC)] });
    assert.deepEqual(decisionsOf(candidate, 'CAP_TOO_SHORT').map((d) => d.value), [1850 + RAMPS_SEC]);
    assert.equal(capOf(candidate.plan, 'A')?.accepted, false);
  });
});

describe('answers on an edit made on one slot of a track other sessions share, which the rebase moved to a track of its own (Stage 6 P2 N2, [SYN 2.4] step 3 `splitFrom`)', () => {
  // The user changed Squat's set count in some sessions' routines only. The rebase moves those slots, edited alike, to
  // OWN_SQUAT, a copy of the head's Squat track with the user's count and no pending proposal, extends to it every
  // overlay that covers the head's track and moves the slots' open exposures to it; each moved slot's adopted record
  // names OWN_SQUAT and `splitFrom` SHARED_SQUAT (its paths: the slot, /tracks/OWN_SQUAT, /tracks/SHARED_SQUAT/slots and
  // the overlays extended). Edited slots that keep the head's track (`stays`, when the user edited every slot of it)
  // change SHARED_SQUAT itself, with no `splitFrom`.
  const itemFor = (sets) => (sets > 4 ? `setAdded:D04AC939#0:s${sets - 1}` : `setRemoved:D04AC939#0:s${sets}`);
  function squatEdit(head, { moved, sets, stays = null, load = null, exposures = [] }) {
    const plan = clone(head);
    const p = plan.prescription;
    const record = (slotKey, trackId, extra) => {
      const si = p.sessions.findIndex((s) => s.key === slotKey[0]);
      return {
        scope: { session: slotKey[0], slot: slotKey, trackId }, from: rxOf(head.prescription.tracks[SHARED_SQUAT]), to: rxOf(p.tracks[trackId]),
        reason: { code: 'APP_EDIT', params: { items: [], classes: [] } }, ...extra,
        paths: [`/sessions/${slotKey[0]}/slots/${slotKey}`, `/sessions/${si}/slots/1`, ...extra.paths],
      };
    };
    if (stays !== null) Object.assign(p.tracks[SHARED_SQUAT], { rx: { ...p.tracks[SHARED_SQUAT].rx, sets: stays.sets }, base: { ...p.tracks[SHARED_SQUAT].base, sets: stays.sets } });
    p.tracks[OWN_SQUAT] = { ...clone(head.prescription.tracks[SHARED_SQUAT]), trackId: OWN_SQUAT, slots: [...moved], pending: null };
    Object.assign(p.tracks[OWN_SQUAT].rx, { sets, ...(load === null ? {} : { load }) });
    p.tracks[OWN_SQUAT].base.sets = sets;
    p.tracks[SHARED_SQUAT].slots = p.tracks[SHARED_SQUAT].slots.filter((k) => !moved.includes(k));
    for (const k of moved) p.sessions.find((s) => s.key === k[0]).slots[1].trackId = OWN_SQUAT;
    const overlays = [];
    for (const [id, o] of Object.entries(p.overlays)) {
      if (!o.scope?.tracks?.includes(SHARED_SQUAT)) continue;
      o.scope = { ...o.scope, tracks: [...o.scope.tracks, OWN_SQUAT].sort() };
      overlays.push(`/overlays/${id}`);
    }
    for (const x of exposures) plan.runtime.exposures[`${x.workoutId}@${x.slotKey}`] = clone(x);
    const adopted = [
      ...(stays === null ? [] : stays.slots.map((k) => record(k, SHARED_SQUAT, { kind: 'sets', items: [itemFor(stays.sets)], paths: [`/tracks/${SHARED_SQUAT}/rx`, `/tracks/${SHARED_SQUAT}/base`] }))),
      ...moved.map((k) => record(k, OWN_SQUAT, {
        kind: load === null ? 'sets' : 'values', items: [load === null ? itemFor(sets) : 'value:D04AC939#0:s0'], splitFrom: SHARED_SQUAT,
        paths: [`/tracks/${OWN_SQUAT}`, `/tracks/${SHARED_SQUAT}/slots`, ...overlays],
      })),
    ];
    return { plan, adopted, ...(load === null ? {} : { pinned: [OWN_SQUAT] }) };
  }
  const question = (session, slot, option, { findings = [{ code: 'CAP_TOO_SHORT', scope: { session } }], item = itemFor(5), options = ['keep-change', 'use-plan'] } = {}) => answeredQuestion({
    session, findings, option, itemKeys: [item], options, slots: [slot],
  });
  const pain = () => ({
    id: 'ov-0004', kind: 'PAIN_REDUCTION', scope: { tracks: [SHARED_SQUAT] }, effects: { setsBp: 10000, loadBp: 8000, rirAdd: 2 }, expires: null,
    progress: { sessions: 0 }, appliedIn: 1, appliedAt: '2026-11-17T09:02:00Z', reason: { code: 'PAIN_REPORTED', params: { checkinVersion: 1 } },
  });
  // A's workout of this run, five squat sets as the user's routine had them, logged under A1 on its split track.
  const workout = () => [makeExposure({ id: 'w-201', slot: 'A1', trackId: OWN_SQUAT, at: '2026-11-22T17:00:00Z', sets: at(100, 8, 8, 8, 8, 8) })];
  const trackOfSlot = (candidate, key) => slotOf(candidate, key).trackId;

  test('the premise: a fifth squat set in A alone takes A to 1,927.5 s, past the plan\'s 1,800 s and within the 33-minute cap; B and C keep the head\'s track', () => {
    const head = sharedPlan({ cap: 33 });
    assert.equal(capOf(head, 'A'), null, 'the head fits');
    const candidate = runRecalc({ plan: head, rebased: squatEdit(head, { moved: ['A1'], sets: 5 }), exposures: [], runAt: RUN_AT });
    assert.deepEqual([capOf(candidate.plan, 'A')?.params.estimatedSec, capOf(candidate.plan, 'A')?.accepted], [1927.5 + RAMPS_SEC, false]);
    assert.deepEqual(['A1', 'B1', 'C1'].map((k) => trackOfSlot(candidate, k)), [OWN_SQUAT, SHARED_SQUAT, SHARED_SQUAT]);
  });

  test('"Put plan\'s back": A1 goes back onto the head\'s Squat track with its 4 sets, its workout is decided there, the split track is retired and the pain reduction lists only the head\'s track again', () => {
    const head = sharedPlan({ cap: 33, overlays: { 'ov-0004': pain() } });
    const rebased = squatEdit(head, { moved: ['A1'], sets: 5, exposures: workout() });
    assert.deepEqual(rebased.plan.prescription.overlays['ov-0004'].scope.tracks, [SHARED_SQUAT, OWN_SQUAT], 'the premise: the split extended the overlay');
    const candidate = runRecalc({ plan: head, rebased, exposures: workout(), runAt: RUN_AT, answered: [question('A', 'A1', 'use-plan')] });
    assert.deepEqual(notAppliedOf(candidate), [], 'the answer is applied');
    assert.deepEqual(['A1', 'B1', 'C1'].map((k) => trackOfSlot(candidate, k)), [SHARED_SQUAT, SHARED_SQUAT, SHARED_SQUAT]);
    const shared = trackIn(candidate, SHARED_SQUAT);
    assert.deepEqual([shared.slots, shared.rx.sets, shared.base.sets], [['A1', 'B1', 'C1'], 4, 4], 'the head\'s track, its slot list as the head had it');
    assert.deepEqual([trackIn(candidate, OWN_SQUAT).slots, trackIn(candidate, OWN_SQUAT).state], [[], 'RETIRED']);
    const logged = candidate.plan.runtime.exposures['w-201@A1'];
    assert.equal(logged.trackId, SHARED_SQUAT, 'A1\'s open exposure follows it back');
    assert.ok(logged.decisionId?.endsWith(`/${SHARED_SQUAT}`), `the head's track decides it (${logged.decisionId})`);
    assert.deepEqual(candidate.plan.prescription.overlays['ov-0004'].scope.tracks, [SHARED_SQUAT]);
    const [record] = rebased.adopted;
    assert.deepEqual(candidate.changelog.filter((c) => c.kind === 'ADOPTED_EDIT'), [], 'no item says the app edit was kept');
    assert.deepEqual(candidate.changelog.filter((c) => c.reason.code === 'PUT_PLAN_BACK').map((c) => [c.kind, c.scope, c.paths]), [['OPTION_APPLIED', record.scope, record.paths]]);
    assert.equal(capOf(candidate.plan, 'A'), null, 'A fits again');
    covered(head, candidate);
    assert.equal(commit(candidate).validation.passed, true);
  });

  test('"Keep my change": A1 keeps its own track with 5 sets and A\'s estimate is recorded; B1 and C1 keep the head\'s 4 sets', () => {
    const head = sharedPlan({ cap: 33 });
    const candidate = runRecalc({
      plan: head, rebased: squatEdit(head, { moved: ['A1'], sets: 5 }), exposures: [], runAt: RUN_AT,
      answered: [question('A', 'A1', 'keep-change', { findings: [{ code: 'CAP_TOO_SHORT', scope: { session: 'A' }, value: 1927.5 + RAMPS_SEC }] })],
    });
    assert.deepEqual(['A1', 'B1', 'C1'].map((k) => trackOfSlot(candidate, k)), [OWN_SQUAT, SHARED_SQUAT, SHARED_SQUAT]);
    assert.deepEqual([trackIn(candidate, OWN_SQUAT).rx.sets, trackIn(candidate, SHARED_SQUAT).rx.sets, trackIn(candidate, SHARED_SQUAT).slots], [5, 4, ['B1', 'C1']]);
    assert.deepEqual(decisionsOf(candidate, 'CAP_TOO_SHORT').map((d) => [d.scope, d.value]), [[{ session: 'A' }, 1927.5 + RAMPS_SEC]]);
    covered(head, candidate);
    assert.equal(commit(candidate).validation.passed, true);
  });

  test('"Keep mine unmanaged" (two sets added in A, past the cap itself): A1 is the user\'s on its own track; B1 and C1 keep the head\'s track and 4 sets', () => {
    // A 39-minute cap leaves 2,340 - 180 = 2,160 s; A with the cable curl takes 2,106 s and with two more squat sets
    // 2,424 s, past the cap itself, so the question offers "Put plan's back" and "Keep mine unmanaged". Kept unmanaged,
    // the user's six sets still take their time: the session is restructured (here the cable curl out, 2,086.5 s).
    const head = sharedPlan({ cap: 39, cable: true });
    assert.equal(capOf(head, 'A'), null, 'the head fits');
    const generator = recordingGenerator({
      restructure: (args) => {
        const p = clone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
        const a = p.sessions[0];
        a.slots = a.slots.filter((s) => s.key !== 'A3');
        a.agreedCount = a.slots.filter((s) => s.managed).length;
        delete p.tracks['tr-ADA8623C-1'];
        return { options: [{ id: 'FEWER_EXERCISES', prescription: p, validatorOk: true }], recommended: 'FEWER_EXERCISES' };
      },
    });
    const candidate = runRecalc({
      plan: head, rebased: squatEdit(head, { moved: ['A1'], sets: 6 }), exposures: [], runAt: RUN_AT, generator,
      answered: [question('A', 'A1', 'keep-unmanaged', { item: itemFor(6), options: ['use-plan', 'keep-unmanaged'] })],
    });
    assert.deepEqual([slotOf(candidate, 'A1').managed, trackOfSlot(candidate, 'A1'), trackIn(candidate, OWN_SQUAT).rx.sets], [false, OWN_SQUAT, 6]);
    for (const key of ['B1', 'C1']) assert.equal(trackOfSlot(candidate, key), SHARED_SQUAT, key);
    assert.deepEqual([trackIn(candidate, SHARED_SQUAT).rx.sets, trackIn(candidate, SHARED_SQUAT).slots], [4, ['B1', 'C1']]);
    covered(head, candidate);
    assert.equal(commit(candidate).validation.passed, true);
  });

  test('a fifth set added in A and in B alike, "Put plan\'s back" answered in A only: A1 goes back, B1 keeps the split track and its fifth set', () => {
    const head = sharedPlan({ cap: 33 });
    const rebased = squatEdit(head, { moved: ['A1', 'B1'], sets: 5 });
    const candidate = runRecalc({ plan: head, rebased, exposures: [], runAt: RUN_AT, answered: [question('A', 'A1', 'use-plan')] });
    assert.deepEqual(notAppliedOf(candidate), []);
    assert.deepEqual(['A1', 'B1', 'C1'].map((k) => trackOfSlot(candidate, k)), [SHARED_SQUAT, OWN_SQUAT, SHARED_SQUAT]);
    assert.deepEqual([trackIn(candidate, SHARED_SQUAT).slots, trackIn(candidate, SHARED_SQUAT).rx.sets], [['A1', 'C1'], 4]);
    assert.deepEqual([trackIn(candidate, OWN_SQUAT).slots, trackIn(candidate, OWN_SQUAT).rx.sets, trackIn(candidate, OWN_SQUAT).state], [['B1'], 5, 'PROGRESSING']);
    assert.deepEqual(candidate.changelog.filter((c) => c.kind === 'ADOPTED_EDIT').map((c) => c.scope.slot), ['B1'], 'B\'s edit is still the user\'s, kept');
    covered(head, candidate);
  });

  test('every slot edited: a set added in A and C keeps the head\'s track at 5 sets, one removed in B moved B1; "Put plan\'s back" in B gives B1 the head\'s 4 sets, never A\'s and C\'s 5', () => {
    const head = sharedPlan({ cap: 33 });
    const rebased = squatEdit(head, { moved: ['B1'], sets: 3, stays: { slots: ['A1', 'C1'], sets: 5 } });
    const candidate = runRecalc({
      plan: head, rebased, exposures: [], runAt: RUN_AT,
      answered: [
        question('B', 'B1', 'use-plan', { findings: [{ code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'quads' } }], item: itemFor(3), options: ['use-plan', 'keep-change'] }),
        question('A', 'A1', 'keep-change', { findings: [{ code: 'CAP_TOO_SHORT', scope: { session: 'A' }, value: 1927.5 + RAMPS_SEC }] }),
      ],
    });
    assert.deepEqual(notAppliedOf(candidate), []);
    assert.deepEqual(['A1', 'B1', 'C1'].map((k) => trackOfSlot(candidate, k)), [SHARED_SQUAT, OWN_SQUAT, SHARED_SQUAT]);
    assert.deepEqual([trackIn(candidate, OWN_SQUAT).rx.sets, trackIn(candidate, OWN_SQUAT).base.sets], [4, 4], 'B1 has the head\'s set count');
    assert.deepEqual([trackIn(candidate, SHARED_SQUAT).rx.sets, trackIn(candidate, SHARED_SQUAT).slots], [5, ['A1', 'C1']], 'A\'s and C\'s edit stays');
    assert.deepEqual(candidate.changelog.filter((c) => c.reason.code === 'PUT_PLAN_BACK').map((c) => c.scope.slot), ['B1']);
    covered(head, candidate);
    assert.equal(commit(candidate).validation.passed, true);
  });

  test('a load raised in A alone (the split track pinned), "Put plan\'s back": A1 is back on the head\'s track at its 100 kg and the split track is retired', () => {
    const head = sharedPlan({ cap: 33 });
    const rebased = squatEdit(head, { moved: ['A1'], sets: 4, load: 10250 });
    const candidate = runRecalc({
      plan: head, rebased, exposures: [], runAt: RUN_AT,
      answered: [question('A', 'A1', 'use-plan', { item: 'value:D04AC939#0:s0', options: ['use-plan', 'keep-unmanaged'] })],
    });
    assert.deepEqual(notAppliedOf(candidate), []);
    assert.deepEqual([trackOfSlot(candidate, 'A1'), trackIn(candidate, SHARED_SQUAT).rx.load, trackIn(candidate, SHARED_SQUAT).slots], [SHARED_SQUAT, 10000, ['A1', 'B1', 'C1']]);
    assert.equal(trackIn(candidate, OWN_SQUAT).state, 'RETIRED');
    covered(head, candidate);
    assert.equal(commit(candidate).validation.passed, true);
  });
});
