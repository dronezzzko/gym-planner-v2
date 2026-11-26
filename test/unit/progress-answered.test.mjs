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
  GRID, answeredInjuryCheck, answeredQuestion, clone, commit, makeDatabase, makePlan, makeProfile, makeRules, makeSession, makeSlot, makeTrack,
  pairFields, pairPlan, pathCovered, recordingGenerator, runRecalc, slotOf, straightPlan, uncoveredPaths,
} from './progress-harness.test.mjs';

const RUN_AT = '2026-11-24T09:00:00Z';
const LAST = '2026-11-20T17:00:00Z';
const covered = (head, candidate) =>
  assert.deepEqual(uncoveredPaths(head.prescription, candidate.plan.prescription, candidate.changelog), [], 'every change against the head is explained');
const decisionsOf = (candidate, code) => candidate.plan.profile.acceptedDecisions.filter((d) => d.code === code);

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
      tracks, sessions, stampRules: OLD, profile: { sessionCapMin: 45 }, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' },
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
  // T = 97.44 x 0.95 x 0.90 = 83.31 -> 82.5 kg on the bar; Hevy prefilled 80 kg, so the start is capped at 80 kg;
  // top(80 kg) at r = 2: need = ceil((8250 x 38 - 8000 x 32) / 8000) = 8 -> 6-10.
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

  test('the squat\'s track: double progression, 6-10, target 6, effort 2-3 (base and rx), Hevy\'s 3 sets, 80 kg (the strength module\'s 82.5 kg capped at the prefill)', () => {
    const { candidate } = run([80, 80, 80]);
    const squat = candidate.plan.prescription.tracks[SQUAT_TRACK];
    assert.equal(squat.method, 'double');
    assert.deepEqual(squat.base.repRange, [6, 10]);
    assert.deepEqual(squat.rx.repRange, [6, 10]);
    assert.equal(squat.rx.target, 6);
    assert.deepEqual(squat.base.effort, { rirMin: 2, rirMax: 3 });
    assert.deepEqual(squat.rx.effort, { rirMin: 2, rirMax: 3 });
    assert.equal(squat.rx.sets, 3);
    assert.equal(squat.rx.load, 8000);
    assert.equal(squat.state, 'PROGRESSING', 'T1: a load is known');
  });

  test('a prefill above the strength module\'s start does not raise it: 90 kg prefilled gives 82.5 kg', () => {
    const { candidate } = run([90, 90, 90]);
    assert.equal(candidate.plan.prescription.tracks[SQUAT_TRACK].rx.load, 8250);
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
