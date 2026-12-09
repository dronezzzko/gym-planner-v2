// Golden tests of generatePlan (DESIGN.md 4.11) on the generator.md Appendix A fixture: the worked examples 6.11
// (persona 1), 6.12 (agreed count 3 and "keep 4"), 6.13 (supersets declined), 6.14 (persona 2), 6.15 (persona 3),
// and test list items 19 to 22 (persona 4 and 5 shapes, the structure above a ceiling, the personas under the interim
// small-muscle floor multiplier). Every expected value is the design's own (generator.md section 6) or a hand
// calculation with its formulas; the plan shape is generator.md 4.2. Section 6 marks 6.11 to 6.16 for recomputation
// after the rule changes of DESIGN.md 8.1 changes 78 and 79; where a figure moved, the value here is S4-10T's
// recomputation (the fill traced with an independent reference of section 2 that reproduces every earlier figure under
// the earlier rules, and the session times and weekly sets checked by hand with 2.8 and T7).
//
// D-062 (Stage 6 P8-03; DESIGN.md 8.3, 8.5): a profile that does not write its warm-up sets has the routine note's 2
// ramp sets (90 s each) before the first loaded compound of each region timed in every session estimate. The worked
// examples were computed without them, so each persona below that describes its warm-up is generated at the cap whose
// budget is the example's plus exactly that warm-up: every full-body session of personas 1, 4 and 5 and of item 21 has a
// loaded first compound in both regions (W = 360 s), every session of persona 3 in one (W = 180 s). Persona 1's 45
// minutes become 51 (budget 2,880 = 2,520 + 360 s; the margin stays 3 minutes), persona 4's 30 become 36 (1,980 =
// 1,620 + 360), persona 3's 60 become 64 and persona 5's 60 become 67 (60 and 63 minutes, the 4-minute margin of a cap
// above 60), item 21's 45 become 51. Every comparison of the fill and every hand-checked figure then holds as written,
// each session time plus W; the options, which price cap steps from the shifted cap (where a margin can change), and
// the plans the Stage 6 fill rules change (P7-05: an exercise grows for a muscle it trains indirectly past its own
// muscles' targets only after a direct exercise could open; P4-05: a loved exercise is dropped last) are recomputed.
// Persona 2 writes its ramp sets (warmupSets true), so its figures are unchanged.
const W_FB = 360;
const W_SPLIT = 180;

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MAJORS,
  accepted,
  canonical,
  decisionsOf,
  findingsOf,
  findingsWith,
  generate,
  makeProfile,
  minutes,
  oracleSessionSec,
  oracleWeekly,
  paramOf,
  rangeOf,
  rulesWith,
  scopeOf,
  scopedMuscles,
  sessionOf,
  summary,
  unacceptedDecisions,
  weeklyOf,
  workingSetsOf,
  warmupCountOf,
} from './generator-harness.test.mjs';

// Persona 1 (generator.md 6.11): beginner, no history, mass, 3 reliable days, 45 min, full body, "you decide",
// supersets acceptable, warm-up described in the routine note (no warm-up sets written); at 51 minutes, 6.11's 45 plus
// the 6 minutes of the described ramp sets (D-062, above).
const P1 = { level: 'beginner', goals: ['mass'], days: 3, reliable: true, cap: 51, planType: 'full_body', count: 'auto', supersets: 'if_needed' };

// [entryId, working sets, [lo, hi], rest (s), superset group]; generator.md 6.11's table, recomputed under the Stage 6
// rules (S4-10, persona findings P5-03, P5-04, P7-03, P8-02, P8-05): an engine pair keeps every set's rest, so its
// members have equal sets, or the member with fewer sets is also the one the order key ranks first and the round rest
// covers the other's own rest (`keepsRest`); rdl_bb (fatigue high) stays at its beginner main-lift count or below;
// Stage 6 P8-F01 times B's dead bug (reps_only) at the middle of its shown range 10-30 (75 s a set).
//
// Recomputed (2026-12-07) for D-092 (R-06-031) on the working tree that also holds D-091 (a beginner's loaded compound
// anchor lift is linear at 8 fixed reps): pairs keep the order classes, so persona 1's in-order modes (straight sets,
// in-order supersets, their low rests) leave floors short and the plan comes from the escalation's mode 4, whose one
// out-of-order pair is B's shoulder press with the machine calf raise, ahead of the pulldown (SUPERSET_OUT_OF_ORDER).
//
// Recomputed again for the Stage 7 final round (R-06-009, the lead's rule: a floor short for want of sets while a
// session has the time takes an exercise beyond the engine-chosen count before a decision). Biceps, whose only
// exercises are the rows and the pulldown, which stop at upper back's ceiling (cause `ceiling`, 5 sets before), take a
// dumbbell curl beyond the beginner's count of 6 in A (a structural slot: rotation, reason floor), so the plan's smallest
// count is 7 (AUTO_COUNT_RAISED). A holds the curl 2 (225 s), the hack squat 2 at its low 120 s and the face pull 4 and
// the cable crunch 3 as straight sets (the relax pass unpairs them: A fits at 2,879.5 s without the pair); B the
// pulldown 3 and the dead bug 3. Before, A held the hack squat 3 at 150 s and the face pull 4 paired with the cable
// crunch 4, B the pulldown 4 and the dead bug 2 (2,866 and 2,880 s); C is unchanged.
// Hand check (2.8; transitions low 60, medium 90, high 120; work 15 + 3 x mid(reps): 8 fixed 39 s, 12-20 63 s, 10-15
// 52.5 s, the dead bug 75 s, the unilateral cable raise 15 + 3 x 16 x 2 + 10 = 121 s; 300 s of general warm-up and the
// 360 s of described ramp sets, D-062, in every session):
// A = 660 + rdl_bb 2 (120 + 2 x 39 + 120 = 318) + hack_squat 2 (90 + 78 + 120 = 288) + chest_press_m 3 with cs_row_db 3
//   at their low 120 s (R = snap(max(60, 120 - 54, 120 - 54)) = 65: 90 + 60 + 3 x 54 + 3 x 39 + 2 x 65 = 559) +
//   face_pull 4 (60 + 4 x 63 + 3 x 60 = 492) + curl_db 2 (60 + 2 x 52.5 + 60 = 225) + cable_crunch 3 (60 + 3 x 52.5 +
//   2 x 60 = 337.5) = 2,879.5 within the 2,880 s budget;
// B = 660 + rdl_db 2 (60 + 78 + 120 = 258) + leg_press 2 (90 + 78 + 120 = 288) + ohp_db 4 with calf_machine 4 (R =
//   snap(max(60, 120 - 78, 60 - 54)) = 60: 60 + 90 + 4 x 54 + 4 x 63 + 3 x 60 = 798) + lat_pulldown 3 (90 + 3 x 39 +
//   2 x 120 = 447) + dead_bug 3 (60 + 3 x 75 + 2 x 60 = 405) = 2,856;
// C = 660 + rdl_bb 318 + hack_squat 2 (90 + 78 + 150 = 318) + the press and row 559 + calf_db 3 leading
//   lat_raise_cable 4 (R = snap(max(60, 75 - 136, 60 - 78)) = 60: 60 + 60 + 3 x 78 + 4 x 121 + 3 x 60 = 1,018) = 2,873.
const P1_SESSIONS = {
  A: [
    ['rdl_bb', 2, [8, 8], 120, null],
    ['hack_squat', 2, [8, 8], 120, null],
    ['chest_press_m', 3, [8, 8], 0, 0],
    ['cs_row_db', 3, [8, 8], 65, 0],
    ['face_pull', 4, [12, 20], 60, null],
    ['curl_db', 2, [10, 15], 60, null],
    ['cable_crunch', 3, [10, 15], 60, null],
  ],
  B: [
    ['rdl_db', 2, [8, 8], 120, null],
    ['leg_press', 2, [8, 8], 120, null],
    ['ohp_db', 4, [8, 8], 0, 0],
    ['calf_machine', 4, [12, 20], 60, 0],
    ['lat_pulldown', 3, [8, 8], 120, null],
    ['dead_bug', 3, [10, 15], 60, null],
  ],
  C: [
    ['rdl_bb', 2, [8, 8], 120, null],
    ['hack_squat', 2, [8, 8], 150, null],
    ['chest_press_m', 3, [8, 8], 0, 0],
    ['cs_row_db', 3, [8, 8], 65, 0],
    ['calf_db', 3, [12, 20], 0, 1],
    ['lat_raise_cable', 4, [12, 20], 60, 1],
  ],
};
// The six-exercise layout of 6.11 as recomputed for D-092 and D-091, which an agreed count of six still gives (an agreed
// count is the user's, so no floor takes an exercise beyond it): A's hack squat 3 at 150 s and the face pull 4 paired
// with the cable crunch 4 (R 60: 60 + 60 + 4 x 78 + 4 x 52.5 + 3 x 60 = 822), B's pulldown 4 and dead bug 2; 2,866,
// 2,880 and 2,873 s. 6.12 builds its count of 3 at this smallest count of six.
const P1_SIX = {
  A: [...P1_SESSIONS.A.slice(0, 1), ['hack_squat', 3, [8, 8], 150, null], ...P1_SESSIONS.A.slice(2, 4), ['face_pull', 4, [12, 20], 0, 1], ['cable_crunch', 4, [10, 15], 60, 1]],
  B: [...P1_SESSIONS.B.slice(0, 4), ['lat_pulldown', 4, [8, 8], 120, null], ['dead_bug', 2, [10, 15], 60, null]],
  C: P1_SESSIONS.C,
};
// generator.md 6.11 "Weekly fractional sets (direct / indirect sets)" and the sessions where each muscle is trained,
// counted by hand over P1_SESSIONS (direct 1, indirect 1/2 a set): quads the hack squats 2 + 2 and the leg press 2;
// hamstrings the RDLs 2 + 2 + 2; glutes indirect only, the RDLs 6 / 2 and the hack squats and leg press 6 / 2 = 6;
// chest the machine press 3 + 3; upper back the rows 3 + 3 direct and the face pull 4 and pulldown 3 indirect = 9.5;
// lats the pulldown 3 and the rows 6 / 2 = 6; rear delts the face pull 4 and the rows 6 / 2 = 7; calves 4 + 3; abs the
// crunch 3 and the dead bug 3; side delts the cable raise 4 and the dumbbell press 4 / 2 = 6; triceps the presses
// 3 + 3 + 4, indirect, 5; biceps the curl 2 and the rows and the pulldown 9 / 2 = 6.5.
const P1_WEEKLY = {
  quads: [6, 6, 0, ['A', 'B', 'C']],
  hamstrings: [6, 6, 0, ['A', 'B', 'C']],
  glutes: [6, 0, 12, ['A', 'B', 'C']],
  chest: [6, 6, 0, ['A', 'C']],
  upper_back: [9.5, 6, 7, ['A', 'B', 'C']],
  lats: [6, 3, 6, ['A', 'B', 'C']],
  rear_delts: [7, 4, 6, ['A', 'C']],
  calves: [7, 7, 0, ['B', 'C']],
  abs: [6, 6, 0, ['A', 'B']],
  side_delts: [6, 4, 4, ['B', 'C']],
  triceps: [5, 0, 10, ['A', 'B', 'C']],
  biceps: [6.5, 2, 9, ['A', 'B', 'C']],
};

const p1 = () => generate(P1).plan;
const optionWith = (plan, change) => (plan.options ?? []).find((o) => canonical(o.change) === canonical(change));

describe('generator.md 6.11: persona 1 end to end', () => {
  // D-092 (R-06-031) changed the time mode (2 before): the in-order modes leave floors short, and the escalation's mode 4
  // (out-of-order pairs only where no in-order pair takes the exercises, low rests) wins. R-06-009 (Stage 7 final round)
  // changed the count (6, 6, 6 before): the biceps floor's curl beyond the beginner's count makes the smallest count 7.
  test('status needsDecision, a full-body split with alternation, the smallest count 7 (the biceps floor\'s curl) and the budget of 45 minutes plus the described warm-up in time mode 4', () => {
    const plan = p1();
    assert.equal(plan.status, 'needsDecision');
    assert.deepEqual(plan.split.kinds, ['FB', 'FB', 'FB']);
    assert.equal(plan.split.planType, 'full_body');
    assert.deepEqual(plan.split.alternation, { push: true, pull: true });
    assert.equal(plan.exerciseCount.smallestCount, 7);
    assert.deepEqual(plan.exerciseCount.perSession, { A: 7, B: 6, C: 6 });
    const curl = sessionOf(plan, 'A').exercises.find((x) => x.entryId === 'curl_db');
    assert.deepEqual(curl.slot, { type: 'rotation', muscle: 'biceps', reason: 'floor' });
    assert.deepEqual(findingsOf(plan, 'AUTO_COUNT_RAISED').map((f) => [f.severity, f.params]), [['info', { autoMax: 6, smallestCount: 7 }]]);
    assert.equal(plan.budget.capMin, 51);
    assert.equal(plan.budget.marginMin, 3);
    assert.equal(plan.budget.budgetSec, 2520 + W_FB);
    assert.equal(plan.budget.timeMode, 4);
  });

  test('the escalation\'s one out-of-order pair is reported: B\'s shoulder press with the machine calf raise, which comes ahead of the pulldown (SUPERSET_OUT_OF_ORDER, D-092)', () => {
    const found = findingsOf(p1(), 'SUPERSET_OUT_OF_ORDER');
    assert.deepEqual(found.map((f) => [f.severity, scopeOf(f), f.params]), [['tradeoff', { session: 'B', slots: ['B2', 'B3'] }, { slot: 'B3', entryId: 'calf_machine', ahead: ['B4'] }]]);
  });

  test('sessions A, B and C hold the exercises, sets, ranges, rests and superset groups of 6.11 in order', () => {
    const plan = p1();
    assert.deepEqual(plan.sessions.map((s) => s.key), ['A', 'B', 'C']);
    assert.deepEqual(plan.sessions.map((s) => s.title), ['A - Full Body', 'B - Full Body', 'C - Full Body']);
    for (const key of ['A', 'B', 'C']) assert.deepEqual(summary(sessionOf(plan, key)), P1_SESSIONS[key], `session ${key}`);
  });

  test('estimated seconds are 2,519.5, 2,496 and 2,513 (by hand above) plus the described ramp sets, and equal the time model of 2.8', () => {
    const plan = p1();
    assert.deepEqual(plan.sessions.map((s) => s.estimatedSec), [2519.5 + W_FB, 2496 + W_FB, 2513 + W_FB]);
    for (const s of plan.sessions) assert.equal(s.estimatedSec, oracleSessionSec(s, undefined, undefined, { warmupSets: false }), `session ${s.key}`);
  });

  // D-091 (R-06-057) changed this test, which read "the barbell RDL is linear at 8 fixed reps, every other exercise
  // double progression": every loaded compound anchor lift of a beginner is a main lift on a linear track whatever its
  // database role, so the four anchors of each session (the RDLs, the hack squat and the leg press, the presses, the row
  // and the pulldown) are linear and the rotation exercises keep double progression.
  test('every exercise targets RIR 2-3; the four anchors of each session are linear at 8 fixed reps (D-091), every other exercise double progression', () => {
    const LINEAR = new Set(['rdl_bb', 'hack_squat', 'chest_press_m', 'cs_row_db', 'rdl_db', 'leg_press', 'ohp_db', 'lat_pulldown']);
    for (const s of p1().sessions) {
      assert.deepEqual(s.exercises.filter((x) => x.slot.type === 'anchor').map((x) => x.entryId).sort(), s.exercises.filter((x) => LINEAR.has(x.entryId)).map((x) => x.entryId).sort(), `${s.key}: the linear lifts are the anchors`);
      for (const x of s.exercises) {
        assert.deepEqual(rangeOf(x.rir), [2, 3], `${s.key} ${x.entryId} RIR`);
        assert.equal(x.scheme, LINEAR.has(x.entryId) ? 'linear' : 'double', `${s.key} ${x.entryId} scheme`);
        assert.equal(warmupCountOf(x), 0, `${s.key} ${x.entryId}: no warm-up sets were wanted (the routine note describes them)`);
      }
    }
  });

  test('exercise keys are the session key plus the build position (A0, A1, ...)', () => {
    for (const s of p1().sessions) assert.deepEqual(s.exercises.map((x) => x.key), s.exercises.map((_, i) => `${s.key}${i}`));
  });

  // D-091 changed the rest (150 s before): its 2 sets at the low 120 s, the relax pass restores the hack squat's 150 s
  // first (the largest restoration, 2 x 30 s, A at 2,866 s), and the RDL's 30 s more would pass the 2,880 s budget.
  test('A0 is the 4.2 example: the barbell RDL hip anchor, linear 2 x 8, its low rest of 120 s (the relax pass restores the hack squat\'s instead), alternatives and because "tier"', () => {
    const a0 = sessionOf(p1(), 'A').exercises[0];
    assert.equal(a0.key, 'A0');
    assert.equal(a0.entryId, 'rdl_bb');
    assert.equal(a0.templateId, '2B4B7310');
    assert.equal(a0.templateType, 'weight_reps');
    assert.equal(a0.role, 'main');
    assert.equal(a0.slot.type, 'anchor');
    assert.equal(a0.slot.anchor, 'hip');
    assert.equal(a0.restSeconds, 120);
    assert.equal(a0.restDefault, 150);
    assert.equal(a0.restLow, 120);
    assert.equal(a0.extraRir, 0);
    assert.deepEqual(a0.modifications, []);
    assert.deepEqual(a0.alternatives, ['rdl_db', 'hip_thrust_bb', 'glute_bridge']);
    assert.equal(a0.because, 'tier');
    assert.deepEqual(rangeOf(a0.repRange), [8, 8]);
    for (const set of a0.sets) {
      assert.equal(set.type, 'normal');
      assert.deepEqual(rangeOf(set.repRange), [8, 8]);
    }
  });

  test('the knee anchor of A is the hack squat, ranked over the leg press by id alone (6.4), with the next three as alternatives', () => {
    const a1 = sessionOf(p1(), 'A').exercises[1];
    assert.equal(a1.entryId, 'hack_squat');
    assert.deepEqual(a1.alternatives, ['leg_press', 'goblet_squat', 'squat_bb']);
    assert.equal(a1.because, 'id');
  });

  test('weekly fractional sets per muscle, with band 6 / 8 / 10, class normal and the sessions trained (6.11 table)', () => {
    const plan = p1();
    for (const [m, [sets, direct, indirect, trainedIn]] of Object.entries(P1_WEEKLY)) {
      const w = weeklyOf(plan, m);
      assert.ok(w, `weekly ${m}`);
      assert.equal(w.sets, sets, `${m} sets`);
      assert.equal(w.direct, direct, `${m} direct sets`);
      assert.equal(w.indirect, indirect, `${m} indirect sets`);
      assert.deepEqual([...w.trainedIn].sort(), trainedIn, `${m} trained in`);
      assert.deepEqual([w.floor, w.target, w.ceiling, w.class], [6, 8, 10, 'normal'], `${m} band`);
    }
    // Minor muscles: front delts the dumbbell press 4 and the machine press 6 / 2 = 7; adductors the RDLs 6 / 2 and the
    // leg press 2 / 2 = 4; erectors the RDLs 6 / 2 = 3.
    assert.equal(weeklyOf(plan, 'front_delts').sets, 7);
    assert.equal(weeklyOf(plan, 'adductors').sets, 4);
    assert.equal(weeklyOf(plan, 'erectors').sets, 3);
  });

  test('the weekly report agrees with fractional counting over the printed sessions (direct 1, indirect 0.5)', () => {
    const plan = p1();
    const counted = oracleWeekly(plan);
    for (const m of MAJORS) assert.equal(weeklyOf(plan, m).sets, counted.muscles[m].sets, m);
    assert.deepEqual(plan.weekly.sides, counted.sides);
  });

  // push: the machine press 3 + 3 and the dumbbell press 4; pull: the rows 3 + 3, the pulldown 3 and the face pull 4;
  // knee: the hack squats 2 + 2 and the leg press 2; hip: the RDLs 2 + 2 + 2 (the curl is on no side).
  test('balance sides push 10, pull 13, knee 6, hip 6; both T9 checks pass; no coverage gap and no missing neglected work', () => {
    const plan = p1();
    assert.deepEqual(plan.weekly.sides, { push: 10, pull: 13, knee: 6, hip: 6 });
    assert.deepEqual(plan.weekly.balance, { pushPull: 'pass', kneeHip: 'pass' });
    assert.deepEqual(plan.weekly.coverageGaps, []);
    assert.deepEqual(plan.weekly.neglectedMissing, []);
  });

  // D-092 with D-091: side delts reach their floor (6, 5.5 before); triceps are at 5 (4.5 before). R-06-009 (Stage 7
  // final round): biceps reach theirs with the curl (5 for ceiling before) and are below their target for time.
  test('findings: below floor for triceps 5 (time) alone, as a decision; below target for ten muscles', () => {
    const plan = p1();
    const below = findingsOf(plan, 'VOLUME_BELOW_FLOOR');
    assert.deepEqual(below.map((f) => scopeOf(f).muscle).sort(), ['triceps']);
    for (const f of below) {
      assert.equal(f.severity, 'decision');
      assert.equal(f.accepted, false);
      assert.deepEqual(scopeOf(f), { muscle: scopeOf(f).muscle }, 'VOLUME_* scope is {muscle} (DESIGN.md section 9)');
    }
    const triceps = findingsWith(plan, 'VOLUME_BELOW_FLOOR', { muscle: 'triceps' })[0];
    assert.deepEqual([paramOf(triceps, 'sets'), paramOf(triceps, 'floor'), paramOf(triceps, 'cause')], [5, 6, 'time']);
    const causes = Object.fromEntries(findingsOf(plan, 'VOLUME_BELOW_TARGET').map((f) => [scopeOf(f).muscle, paramOf(f, 'cause')]));
    assert.deepEqual(causes, {
      quads: 'time',
      hamstrings: 'time',
      glutes: 'time',
      chest: 'time',
      calves: 'time',
      abs: 'time',
      lats: 'ceiling',
      rear_delts: 'ceiling',
      side_delts: 'time',
      biceps: 'time',
    });
    for (const f of findingsOf(plan, 'VOLUME_BELOW_TARGET')) assert.equal(f.severity, 'tradeoff');
  });

  test('supersets and shortened rests are reported as trade-offs, in every session where findings are per session', () => {
    const plan = p1();
    for (const code of ['SUPERSETS_USED', 'REST_SHORTENED']) {
      const found = findingsOf(plan, code);
      assert.ok(found.length > 0, `${code} reported`);
      for (const f of found) assert.equal(f.severity, 'tradeoff', code);
      const sessions = found.map((f) => scopeOf(f).session).filter((s) => s !== undefined);
      if (sessions.length > 0) assert.deepEqual([...new Set(sessions)].sort(), ['A', 'B', 'C'], code);
    }
  });

  test('the only decision is the triceps floor; nothing is removed but the deadlift (beginner skill)', () => {
    const plan = p1();
    const floors = ['VOLUME_BELOW_FLOOR:triceps'];
    assert.deepEqual(decisionsOf(plan).map((f) => `${f.code}:${scopeOf(f).muscle}`).sort(), floors);
    assert.deepEqual(plan.removed, [{ entryId: 'deadlift_bb', reason: 'beginner_skill' }]);
    assert.equal(plan.validation.passed, false);
    assert.deepEqual([...plan.validation.blocking].sort(), floors);
  });

  // The cap steps price 56, 61 and 66 minutes from the shifted 51, and the count step 8, one more than the largest
  // session's 7. R-06-009 (Stage 7 final round) changed the options ({7 exercises, 56 min} was the ok one, a longer cap
  // alone left biceps at 5): with the curl beyond the count, the cap of 56 minutes alone clears the triceps floor and is
  // the recommended option. Its plan, by hand (2.8, time mode 4; 660 s of general warm-up and described ramp sets a
  // session; 8 fixed reps 39 s, 10-15 52.5 s, 12-20 63 s, the dead bug at its shown 10-30 75 s, the unilateral cable
  // raise 121 s):
  // A = 660 + rdl_bb 2 (120 + 78 + 120 = 318) + hack_squat 3 (90 + 117 + 240 = 447) + chest_press_m 4 at 150 (90 + 156 +
  //   450 = 696) + cs_row_db 3 leading cable_crunch 3 (R = snap(max(60, 120 - 67.5, 60 - 54)) = 60: 60 + 60 + 3 x 54 +
  //   3 x 52.5 + 2 x 60 = 559.5) + face_pull 4 (492) = 3,172.5 s, 52.9 min;
  // B = 660 + rdl_db 3 (60 + 117 + 240 = 417) + leg_press 3 with dead_bug 3 (R = snap(max(60, 120 - 90, 60 - 54)) = 60:
  //   90 + 60 + 3 x 54 + 3 x 75 + 2 x 60 = 657) + ohp_db 4 with calf_machine 4 (R = snap(150 - 78) = 70: 60 + 90 +
  //   4 x 54 + 4 x 63 + 3 x 70 = 828) + lat_pulldown 4 (90 + 156 + 360 = 606) = 3,168 s, 52.8 min;
  // C = 660 + rdl_bb 2 (318) + hack_squat 2 with curl_db 2 (R = snap(max(60, 150 - 67.5, 60 - 54)) = 80: 90 + 60 +
  //   2 x 54 + 2 x 52.5 + 80 = 443) + chest_press_m 4 at 120 (90 + 156 + 360 = 606) + cs_row_db 2 with calf_db 2 (R =
  //   snap(150 - 78) = 70: 60 + 60 + 2 x 54 + 2 x 63 + 70 = 424) + lat_raise_cable 4 (60 + 484 + 180 = 724) = 3,175 s,
  //   52.9 min.
  test('options: a cap of 56 min alone is ok and recommended, at 52.9 / 52.8 / 52.9 min (2.12)', () => {
    const plan = p1();
    const best = optionWith(plan, { sessionCapMin: 56 });
    assert.ok(best, `option {cap 56}; options were ${JSON.stringify((plan.options ?? []).map((o) => o.change))}`);
    assert.equal(best.status, 'ok');
    assert.deepEqual(best.decisions, []);
    assert.deepEqual(best.minutes, [52.9, 52.8, 52.9]);
    assert.equal(best.recommended, true);
    assert.equal(plan.options.filter((o) => o.recommended === true).length, 1, 'exactly one recommended option');
    const { plan: rerun } = generate({ ...P1, cap: 56 });
    assert.deepEqual(rerun.sessions.map((s) => s.estimatedSec), [3172.5, 3168, 3175], 'by hand above');
    for (const s of rerun.sessions) assert.equal(s.estimatedSec, oracleSessionSec(s, undefined, undefined, { warmupSets: false }), `session ${s.key}`);
  });

  test('options: 8 exercises alone does not clear the decision; every longer cap alone does', () => {
    const plan = p1();
    const eight = optionWith(plan, { exercisesPerSession: 8 });
    assert.ok(eight, 'option {8 exercises}');
    assert.notEqual(eight.status, 'ok');
    assert.match(JSON.stringify(eight.decisions), /COUNT_REDUCED/);
    for (const cap of [56, 61, 66]) {
      const capOnly = optionWith(plan, { sessionCapMin: cap });
      assert.ok(capOnly, `option {cap ${cap}}`);
      assert.equal(capOnly.status, 'ok', `cap ${cap}`);
    }
  });

  test('re-running with the recommended option gives the option it priced (7 exercises, 56 min: ok, 51.3 / 51.2 / 52.1)', () => {
    const { plan } = generate({ ...P1, count: 7, cap: 56 });
    assert.equal(plan.status, 'ok');
    assert.deepEqual(plan.sessions.map((s) => s.estimatedSec), [3080, 3074, 3128], 'by hand above');
    for (const s of plan.sessions) assert.equal(s.estimatedSec, oracleSessionSec(s, undefined, undefined, { warmupSets: false }), `session ${s.key}`);
    assert.deepEqual(plan.sessions.map((s) => minutes(s.estimatedSec)), [51.3, 51.2, 52.1]);
    assert.deepEqual(plan.exerciseCount.perSession, { A: 7, B: 7, C: 7 });
  });

  // R-06-009 (Stage 7 final round) changed these two tests (a longer cap alone left biceps at 5; both arm floors were
  // decisions): the curl beyond the count reaches the biceps floor at every longer cap, and triceps is the one floor.
  test('a longer cap alone reaches every floor: the curl beyond the count holds biceps at 6 or more', () => {
    for (const cap of [56, 61, 66]) {
      const { plan } = generate({ ...P1, cap });
      assert.ok(weeklyOf(plan, 'biceps').sets >= 6, `cap ${cap}: ${weeklyOf(plan, 'biceps').sets}`);
      assert.equal(plan.status, 'ok', `cap ${cap}`);
    }
  });

  test('accepting the triceps floor makes the same plan ok; accepting nothing leaves needsDecision', () => {
    const accepting = generate({ ...P1, acceptedDecisions: [accepted('VOLUME_BELOW_FLOOR', { muscle: 'triceps' })] }).plan;
    assert.equal(accepting.status, 'ok');
    for (const key of ['A', 'B', 'C']) assert.deepEqual(summary(sessionOf(accepting, key)), P1_SESSIONS[key], `session ${key}`);
    for (const f of findingsOf(accepting, 'VOLUME_BELOW_FLOOR')) assert.equal(f.accepted, true);
    assert.deepEqual(unacceptedDecisions(accepting), []);
    const none = p1();
    assert.equal(none.status, 'needsDecision');
    assert.equal(findingsWith(none, 'VOLUME_BELOW_FLOOR', { muscle: 'triceps' })[0].accepted, false);
  });

  // Stage 6 P5-06 (DESIGN.md section 9 decisionCovers, as the validator reads it): a floor accepted with the amount the
  // user accepted (`value`, the sets under the floor) covers that shortfall and no deeper one, so the same records at a
  // cap that leaves the arms further short leave those findings open; a record without a value still covers by code and
  // scope (the validator's withoutValue), as before amounts were recorded. D-092 with D-091: at 51 minutes biceps and
  // triceps were each a set short (side delts at their floor); R-06-009 (Stage 7 final round) leaves triceps alone a set
  // short at 51 minutes (the curl beyond the count holds biceps); at 45 minutes triceps is at 4.
  test('an accepted floor with its amount covers that shortfall and no deeper one (P5-06): the 51-minute amount at 45 minutes leaves the deeper floor open', () => {
    const amounts = { triceps: 1 };
    const withValue = Object.entries(amounts).map(([muscle, value]) => ({ ...accepted('VOLUME_BELOW_FLOOR', { muscle }), value }));
    const here = generate({ ...P1, acceptedDecisions: withValue }).plan;
    for (const [muscle, value] of Object.entries(amounts)) {
      const f = findingsWith(here, 'VOLUME_BELOW_FLOOR', { muscle })[0];
      assert.equal(paramOf(f, 'floor') - paramOf(f, 'sets'), value, `${muscle}: the amount accepted`);
      assert.equal(f.accepted, true, muscle);
    }
    assert.equal(here.status, 'ok');
    const shorter = generate({ ...P1, cap: 45, acceptedDecisions: withValue }).plan;
    for (const muscle of Object.keys(amounts)) {
      const f = findingsWith(shorter, 'VOLUME_BELOW_FLOOR', { muscle })[0];
      assert.ok(paramOf(f, 'floor') - paramOf(f, 'sets') > amounts[muscle], `${muscle} is further short at 45 minutes`);
      assert.equal(f.accepted, false, `${muscle}: a deeper shortfall is a new decision`);
      assert.ok(shorter.validation.blocking.includes(`VOLUME_BELOW_FLOOR:${muscle}`), muscle);
    }
    const unvalued = generate({ ...P1, cap: 45, acceptedDecisions: Object.keys(amounts).map((muscle) => accepted('VOLUME_BELOW_FLOOR', { muscle })) }).plan;
    for (const muscle of Object.keys(amounts)) assert.equal(findingsWith(unvalued, 'VOLUME_BELOW_FLOOR', { muscle })[0].accepted, true, `${muscle}: no value, covered by code and scope`);
  });
});

describe('generator.md 6.12: persona 1 with an agreed count of 3', () => {
  const run = () => generate({ ...P1, count: 3 }).plan;

  // R-06-009 (Stage 7 final round) changed the comparison (P1_SESSIONS before): 6.11 now holds the biceps floor's curl
  // beyond the engine-chosen count, which an agreed count does not take; the plan built at six is P1_SIX.
  test('COUNT_TOO_SMALL {requested 3, smallestCount 6, minimumForPatterns 4} with scope {}, and the plan is built at six as 6.11 was', () => {
    const plan = run();
    const f = findingsOf(plan, 'COUNT_TOO_SMALL');
    assert.equal(f.length, 1);
    assert.equal(f[0].severity, 'decision');
    assert.deepEqual(scopeOf(f[0]), {});
    assert.equal(paramOf(f[0], 'requested'), 3);
    assert.equal(paramOf(f[0], 'smallestCount'), 6);
    assert.equal(paramOf(f[0], 'minimumForPatterns'), 4);
    assert.equal(plan.status, 'needsDecision');
    for (const key of ['A', 'B', 'C']) assert.deepEqual(summary(sessionOf(plan, key)), P1_SIX[key], `session ${key}`);
  });

  test('the four-pattern option carries the whole profile fields the user would accept: 4 exercises, the COUNT_TOO_SMALL keep record and the excluded calves and abs (2.6, 2.12; DESIGN.md 5.3)', () => {
    const plan = run();
    const four = (plan.options ?? []).find((o) => o.change?.exercisesPerSession === 4);
    assert.ok(four, `an option at 4 exercises; options were ${JSON.stringify((plan.options ?? []).map((o) => o.change))}`);
    const keep = (four.change.acceptedDecisions ?? []).filter((d) => d.code === 'COUNT_TOO_SMALL');
    assert.deepEqual(keep.map((d) => [d.scope, d.choice]), [[{}, 'keep']]);
    assert.deepEqual([...four.change.excludedMuscles].sort(), ['abs', 'calves'], 'the never-zero guard needs them excluded, which the user confirms');
  });

  test('the option "6 exercises" leaves only the floors to decide', () => {
    const plan = run();
    const six = optionWith(plan, { exercisesPerSession: 6 });
    assert.ok(six, `option {6 exercises}; options were ${JSON.stringify((plan.options ?? []).map((o) => o.change))}`);
    const text = JSON.stringify(six.decisions);
    assert.match(text, /biceps/);
    assert.match(text, /triceps/);
    assert.doesNotMatch(text, /COUNT_TOO_SMALL/);
  });

  // D-091 changed the minutes (36.7 / 39.0 / 36.7 before): the anchors are linear at 8 fixed reps (39 s a set), and the
  // fill lays the sessions out again on those times. By hand (2.8; 660 s of general warm-up and described ramp sets a
  // session): A = 660 + rdl_bb 3 (120 + 117 + 300 = 537) + hack_squat 3 (90 + 117 + 300 = 507) + chest_press_m 4 with
  // cs_row_db 4 (R = snap(150 - 54) = 95: 807) = 2,511 s; B = 660 + rdl_db 3 (60 + 117 + 300 = 477) + leg_press 2 (90 + 78
  // + 150 = 318) + ohp_db 4 (60 + 156 + 450 = 666) + lat_pulldown 4 (90 + 156 + 450 = 696) = 2,817 s; C = 660 + rdl_bb 2
  // (348) + hack_squat 3 (507) + chest_press_m 4 (696) + cs_row_db 4 (666) = 2,877 s, straight (the relax pass unpairs it).
  test('"keep 4" with calves and abs excluded: 4 exercises each, side delts 2, rear delts 4, the frequency, coverage and neglected findings, 35.9 / 41.0 / 42.0 min plus the described ramp sets', () => {
    const plan = generate({
      ...P1,
      count: 4,
      excludedMuscles: ['abs', 'calves'],
      acceptedDecisions: [accepted('COUNT_TOO_SMALL', {}, 'keep')],
    }).plan;
    assert.deepEqual(plan.exerciseCount.perSession, { A: 4, B: 4, C: 4 });
    for (const s of plan.sessions) assert.equal(s.exercises.length, 4, `session ${s.key}`);
    assert.equal(weeklyOf(plan, 'side_delts').sets, 2);
    assert.equal(weeklyOf(plan, 'rear_delts').sets, 4);
    assert.equal(findingsWith(plan, 'FREQUENCY_ONCE', { muscle: 'side_delts' }).length, 1);
    assert.equal(findingsWith(plan, 'FREQUENCY_ONCE', { muscle: 'side_delts' })[0].severity, 'decision');
    assert.ok(findingsWith(plan, 'COVERAGE_GAP', { muscle: 'side_delts' }).length >= 1, 'COVERAGE_GAP for side delts');
    assert.equal(findingsWith(plan, 'NEGLECTED_MISSING', { group: 'rear_delts' }).length, 1);
    assert.deepEqual(plan.sessions.map((s) => s.estimatedSec), [2511, 2817, 2877], 'by hand above');
    assert.deepEqual(plan.sessions.map((s) => minutes(s.estimatedSec)), [41.9, 47.0, 48.0]);
    for (const f of findingsOf(plan, 'COUNT_TOO_SMALL')) assert.equal(f.accepted, true);
    for (const m of ['abs', 'calves']) assert.equal(weeklyOf(plan, m).class, 'excluded', m);
  });
});

describe('generator.md 6.13: persona 1 with supersets declined', () => {
  const run = () => generate({ ...P1, supersets: 'no' }).plan;

  // B at 47.7 since Stage 6 P8-F01 times its dead bug at its shown 10-30 and the fill lays B out again (48.0 before).
  // D-091: A at 47.8 (47.9 before). By hand (2.8, time mode 2: the low rests, the relax pass restoring what fits; 660 s
  // of general warm-up and described ramp sets a session): A = 660 + rdl_bb 2 at 120 (318) + hack_squat 2 at 150 (90 +
  // 78 + 150 = 318) + chest_press_m 3 at 120 (90 + 117 + 240 = 447) + cs_row_db 3 at 120 (60 + 117 + 240 = 417) +
  // face_pull 3 at 60 (60 + 189 + 120 = 369) + cable_crunch 3 at 60 (60 + 157.5 + 120 = 337.5) = 2,866.5 s; B = 660 +
  // rdl_db 2 (60 + 78 + 120 = 258) + leg_press 2 (90 + 78 + 120 = 288) + ohp_db 2 (258) + lat_pulldown 4 (90 + 156 + 360
  // = 606) + calf_machine 4 at 60 (90 + 252 + 180 = 522) + dead_bug 2 (60 + 150 + 60 = 270) = 2,862 s; C = 660 + rdl_bb
  // 2 at 150 (348) + hack_squat 2 at 150 (318) + chest_press_m 3 at 150 (90 + 117 + 300 = 507) + cs_row_db 2 at 120 (258)
  // + calf_db 2 at 60 (60 + 126 + 60 = 246) + lat_raise_cable 3 at 60 (60 + 363 + 120 = 543) = 2,880 s.
  test('time mode 2, no superset anywhere, sessions 47.8 / 47.7 / 48.0 min (6.13\'s 41.9 / 42.0 / 42.0 plus the described ramp sets, recomputed under D-091; B as P8-F01 times its dead bug)', () => {
    const plan = run();
    assert.equal(plan.budget.timeMode, 2);
    for (const s of plan.sessions) for (const x of s.exercises) assert.equal(x.supersetGroup, null, `${s.key} ${x.entryId}`);
    assert.deepEqual(plan.sessions.map((s) => s.estimatedSec), [2866.5, 2862, 2880], 'by hand above');
    assert.deepEqual(plan.sessions.map((s) => minutes(s.estimatedSec)), [47.8, 47.7, 48.0]);
    for (const s of plan.sessions) assert.ok(s.estimatedSec <= 2520 + W_FB, `session ${s.key} within the budget`);
    assert.equal(findingsOf(plan, 'SUPERSETS_USED').length, 0);
  });

  // 6.13 had chest 5 and lats 5.5 short as well: C's row and B's press grew for the arms they train at half credit while
  // upper back was already past its target. Under P7-05's fill a row past its own muscles' targets grows for biceps only
  // after a direct exercise could open, so B's pulldown and C's press take those sets and chest and lats reach 6. Since
  // Stage 6 P8-F01 B's dead bug costs 22.5 s more a set, and calves are a set short of their floor too (5).
  // D-091 changed the shortfalls (calves 5 and biceps 4 before, lats at 6, rear delts not short): counted by hand over
  // the sessions of the test above, calves 6 (the machine calf raise 4 and the dumbbell one 2), lats 6.5 (the pulldown 4
  // and the rows 5 / 2), biceps 4.5 (the rows and the pulldown 9 / 2), rear delts 5.5 (the face pull 3 and the rows
  // 5 / 2), abs 5 (the crunch 3 and the dead bug 2), side delts 4 (the cable raise 3 and the dumbbell press 2 / 2),
  // triceps 4 (the presses 8 / 2).
  test('below floor: abs 5, side delts 4, triceps 4, biceps 4.5, rear delts 5.5 (chest at its floor of 6, lats 6.5, calves 6)', () => {
    const plan = run();
    const expected = { abs: 5, side_delts: 4, triceps: 4, biceps: 4.5, rear_delts: 5.5 };
    assert.equal(weeklyOf(plan, 'chest').sets, 6);
    assert.equal(weeklyOf(plan, 'lats').sets, 6.5);
    assert.equal(weeklyOf(plan, 'calves').sets, 6);
    assert.deepEqual(scopedMuscles(plan, 'VOLUME_BELOW_FLOOR'), Object.keys(expected).sort());
    for (const [m, sets] of Object.entries(expected)) assert.equal(weeklyOf(plan, m).sets, sets, m);
  });

  // R-06-009 (Stage 7 final round) changed the allowed-supersets plan's decision (the two arm floors before): the 6.11
  // plan leaves only the triceps floor.
  test('options include allowing supersets and the cap steps; allowing supersets gives the 6.11 plan', () => {
    const plan = run();
    const allow = (plan.options ?? []).find((o) => o.change?.supersets !== undefined && o.change.supersets !== 'no');
    assert.ok(allow, `an "allow supersets" option; options were ${JSON.stringify((plan.options ?? []).map((o) => o.change))}`);
    assert.deepEqual(allow.decisions, ['VOLUME_BELOW_FLOOR:triceps']);
    assert.deepEqual(allow.minutes, p1().sessions.map((s) => minutes(s.estimatedSec)));
    for (const cap of [56, 61, 66]) assert.ok(optionWith(plan, { sessionCapMin: cap }), `option cap ${cap}`);
  });

  // 6.13's caps 50, 55 and 60 are 56, 61 and 66 here; at 61 and 66 the margin is 4 minutes (5 % rounded up), one more
  // than 6.13's. At 61 triceps were half a set short as well until Stage 6 P8-F02: a set moves to them from a muscle
  // above its floor in the same session. R-06-009 (Stage 7 final round) changed 61 and 66 (biceps 5 for ceiling before):
  // the biceps floor takes a curl beyond the count where the session has the time, and both plans are ok; at 56 the
  // curl's time costs more than it gives, so biceps stay short there, now for time.
  test('cap 56: side delts 5.5, triceps 5, biceps 4.5 below floor (time); cap 61 and cap 66: every floor met, with the curl beyond the count', () => {
    const fiftySix = generate({ ...P1, supersets: 'no', cap: 56 }).plan;
    assert.deepEqual(scopedMuscles(fiftySix, 'VOLUME_BELOW_FLOOR'), ['biceps', 'side_delts', 'triceps']);
    assert.deepEqual(['side_delts', 'triceps', 'biceps'].map((m) => weeklyOf(fiftySix, m).sets), [5.5, 5, 4.5]);
    for (const f of findingsOf(fiftySix, 'VOLUME_BELOW_FLOOR')) assert.equal(paramOf(f, 'cause'), 'time', scopeOf(f).muscle);
    for (const cap of [61, 66]) {
      const plan = generate({ ...P1, supersets: 'no', cap }).plan;
      assert.deepEqual(scopedMuscles(plan, 'VOLUME_BELOW_FLOOR'), [], `cap ${cap}`);
      assert.equal(plan.status, 'ok', `cap ${cap}`);
      assert.ok(plan.sessions.some((s) => s.exercises.some((x) => x.entryId === 'curl_db' && x.slot.reason === 'floor')), `cap ${cap}: the curl`);
    }
  });
});

// Persona 2 (generator.md 6.14): intermediate, mass + strength, performance focus bench_bb, moderate shoulder
// aggravated by overhead pressing, 4 days (balanced: U L U L), 75 minutes, "you decide", warm-up sets wanted.
const P2 = {
  level: 'intermediate',
  goals: ['mass', 'strength'],
  focus: { kind: 'performance', entryId: 'bench_bb' },
  injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }],
  days: 4,
  reliable: true,
  planType: 'balanced',
  cap: 75,
  count: 'auto',
  warmupSets: true,
};
const p2 = () => generate(P2).plan;

describe('generator.md 6.14: persona 2 shape', () => {
  test('balanced 4 days gives U L U L; the injury removes both overhead presses (injury_pattern) and nothing else', () => {
    const plan = p2();
    assert.deepEqual(plan.split.kinds, ['U', 'L', 'U', 'L']);
    assert.deepEqual(plan.sessions.map((s) => s.title), ['A - Upper', 'B - Lower', 'C - Upper', 'D - Lower']);
    assert.deepEqual([...plan.removed].sort((a, b) => (a.entryId < b.entryId ? -1 : 1)), [
      { entryId: 'ohp_bb', reason: 'injury_pattern' },
      { entryId: 'ohp_db', reason: 'injury_pattern' },
    ]);
    const presses = plan.sessions.flatMap((s) => s.exercises).filter((x) => ['ohp_bb', 'ohp_db'].includes(x.entryId));
    assert.deepEqual(presses, []);
  });

  test('A opens with the heavy bench: top set 3-5 at RIR 2-3, three back-off sets 5-6 at RIR 3-4, three ramp sets, the shoulder caution', () => {
    const bench = sessionOf(p2(), 'A').exercises[0];
    assert.equal(bench.entryId, 'bench_bb');
    assert.equal(bench.scheme, 'top_backoff');
    assert.equal(workingSetsOf(bench), 4);
    assert.deepEqual(rangeOf(bench.repRange), [3, 5]);
    assert.deepEqual(rangeOf(bench.rir), [2, 3]);
    assert.deepEqual(rangeOf(bench.backoff.repRange ?? bench.backoff), [5, 6]);
    assert.deepEqual(rangeOf(bench.backoff.rir), [3, 4]);
    assert.equal(bench.extraRir, 1);
    assert.ok(bench.modifications.includes('moderate_grip_controlled_lowering'), JSON.stringify(bench.modifications));
    const warm = bench.sets.filter((s) => s.type === 'warmup');
    assert.deepEqual(warm.map((s) => [rangeOf(s.repRange), s.loadPct]), [[[8, 8], 50], [[5, 5], 70], [[3, 3], 85]]);
    assert.deepEqual(bench.sets.slice(0, 3).map((s) => s.type), ['warmup', 'warmup', 'warmup'], 'warm-up sets come first');
    const working = bench.sets.filter((s) => s.type !== 'warmup').map((s) => rangeOf(s.repRange));
    assert.deepEqual(working, [[3, 5], [5, 6], [5, 6], [5, 6]]);
  });

  test('C opens with the volume bench: double progression 5 x 6-10 at RIR 2-3 with two ramp sets', () => {
    const bench = sessionOf(p2(), 'C').exercises[0];
    assert.equal(bench.entryId, 'bench_bb');
    assert.equal(bench.scheme, 'double');
    assert.equal(workingSetsOf(bench), 5);
    assert.deepEqual(rangeOf(bench.repRange), [6, 10]);
    assert.deepEqual(rangeOf(bench.rir), [2, 3]);
    assert.deepEqual(bench.sets.filter((s) => s.type === 'warmup').map((s) => [rangeOf(s.repRange), s.loadPct]), [[[8, 8], 50], [[5, 5], 70]]);
  });

  test('B holds the deadlift and the squat as strength main lifts (top set and back-off), the deadlift first with the ramp', () => {
    const b = sessionOf(p2(), 'B').exercises;
    assert.deepEqual(b.slice(0, 2).map((x) => x.entryId), ['deadlift_bb', 'squat_bb']);
    for (const x of b.slice(0, 2)) {
      assert.equal(x.scheme, 'top_backoff', x.entryId);
      assert.equal(workingSetsOf(x), 4, x.entryId);
      assert.equal(x.restSeconds, 180, x.entryId);
      assert.equal(x.supersetGroup, null, x.entryId);
    }
    assert.deepEqual([warmupCountOf(b[0]), warmupCountOf(b[1])], [3, 0]);
  });

  // 6.14 recomputed with the intermediate sessionDirectCap of 10 (8.1 change 79), then under the Stage 6 rules (S4-10):
  // the bench's assistance muscle (triceps) fills right after chest at every level and joins it in L1 (P2-02), a
  // fatigue-high entry (the fixture's barbell RDL) grows no past sets.main (P3-10), and an engine pair keeps every
  // set's rest (P5-03, P8-02). D-092 (R-06-031) recomputed it again (time mode 2, no escalation).
  // D-098 (Stage 7 final round: a focus below its target opens the escalation as a floor does) changed D and the time
  // mode: chest stood at 15 of its focus target 17.5 in the in-order modes, so the escalation runs, and its mode 4 (low
  // rests, in-order pairs first) gives the assistance triceps 13.5 (11.5 before) with C's extra dumbbell skull crusher;
  // the relax pass then unpairs every out-of-order pair the cap does not need, so none is kept or reported. D holds the
  // seated leg curl at 5 (4 before) and pairs the hip thrust with the calf raise at the low rests (round rest R =
  // snap(max(60, 120 - (63 + 15), 60 - (39 + 15))) = 60; 70 at the default rests before) and the leg extension 3 with the
  // plank 3 (R = snap(max(60, 60 - 67.5, 60 - 67.5)) = 60).
  test('D: squat, RDL (top set and back-off, 4 sets), hip thrust 3 with dumbbell calf raise 5 (round rest 60), seated leg curl 5, leg extension 3 with plank 3 (round rest 60)', () => {
    const d = sessionOf(p2(), 'D');
    assert.deepEqual(summary(d), [
      ['squat_bb', 4, [3, 5], 180, null],
      ['rdl_bb', 4, [3, 5], 180, null],
      ['hip_thrust_bb', 3, [6, 10], 0, 0],
      ['calf_db', 5, [12, 20], 60, 0],
      ['leg_curl_seated', 5, [10, 15], 60, null],
      ['leg_ext', 3, [10, 15], 0, 1],
      ['plank', 3, [30, 45], 60, 1],
    ]);
    assert.deepEqual(d.exercises.map((x) => x.scheme), ['top_backoff', 'top_backoff', 'double', 'double', 'double', 'double', 'duration']);
    assert.deepEqual(d.exercises.map((x) => warmupCountOf(x)), [3, 0, 0, 0, 0, 0, 0]);
  });

  // Stage 6 P8-F01: B's dead bug (reps_only, shown 10-30) is timed at 20 reps a set, not 12.5. R-06-051 (Stage 7): A's
  // close-grip bench (perfVariant) after the heavy bench. D-098 (Stage 7 final round) changed C and D (4,202.5 and
  // 4,255 s before). Hand check (2.8; transitions low 60, medium 90, high 120; ramp sets 90 s; work 15 + 3 x mid(reps)
  // x sides, + 10 unilateral; a plank set 37.5 + 15 = 52.5 s): A = 300 + bench_bb (120 + 3 x 90 + 27 + 3 x 31.5 + 3 x
  // 180 = 1,051.5) + close_grip_bench 2 x 6-10 (120 + 2 x 39 + 150 = 348) + cs_row_db 5 (60 + 5 x 39 + 4 x 150 = 855) +
  // db_row 5 with lat_raise_cable 5 (both unilateral, work 73 and 121, R = snap(max(60, 150 - 136, 75 - 88)) = 60: 60 +
  // 60 + 5 x 88 + 5 x 121 + 4 x 60 = 1,405) + cable_crunch 2 (60 + 2 x 52.5 + 60 = 225) = 4,184.5; B unchanged, 4,154;
  // C = 300 + bench_bb 5 at its low 120 s (120 + 2 x 90 + 5 x 39 + 4 x 120 = 975) + lat_pulldown 5 with face_pull 5 (R =
  // snap(max(60, 150 - 78, 75 - 54)) = 70: 90 + 60 + 5 x 54 + 5 x 63 + 4 x 70 = 1,015) + lat_raise_db 5 with
  // pushdown_rope 5 (R = 60: 60 + 60 + 5 x 78 + 5 x 52.5 + 4 x 60 = 1,012.5) + curl_db 3 leading cable_fly 4 at their
  // low 60 s (R = snap(max(60, 60 - 67.5, 60 - 67.5)) = 60: 60 + 60 + 3 x 67.5 + 4 x 52.5 + 3 x 60 = 712.5) + skull_db 2
  // (60 + 2 x 52.5 + 60 = 225) = 4,240; D = 300 + squat_bb (120 + 3 x 90 + 121.5 + 540 = 1,051.5) + rdl_bb (120 + 121.5
  // + 540 = 781.5) + hip_thrust_bb 3 with calf_db 5 (R 60: 120 + 60 + 3 x 54 + 5 x 63 + 4 x 60 = 897) + leg_curl_seated
  // 5 (90 + 5 x 52.5 + 4 x 60 = 592.5) + leg_ext 3 with plank 3 (R 60: 90 + 60 + 3 x 67.5 + 3 x 52.5 + 2 x 60 = 630) =
  // 4,252.5.
  test('sessions 69.7 / 69.2 / 70.7 / 70.9 min (4,184.5, 4,154, 4,240 and 4,252.5 s), each equal to the time model', () => {
    const plan = p2();
    assert.deepEqual(plan.sessions.map((s) => s.estimatedSec), [4184.5, 4154, 4240, 4252.5]);
    assert.deepEqual(plan.sessions.map((s) => minutes(s.estimatedSec)), [69.7, 69.2, 70.7, 70.9]);
    for (const s of plan.sessions) assert.equal(s.estimatedSec, oracleSessionSec(s, undefined, undefined, { warmupSets: true }), `session ${s.key}`);
    assert.equal(plan.budget.budgetSec, 4260);
  });

  // Stage 6 P8-F02: floors before targets: side delts reach their floor; the assist muscle triceps stays above its floor.
  // R-06-051: the close-grip bench adds chest and triceps work. D-098 (Stage 7 final round): the focus opens the
  // escalation, mode 4; chest stays at 15 of its focus target 17.5 (VOLUME_BELOW_TARGET, time) and triceps rise to 13.5
  // (11.5 before). By hand (direct 1, indirect 1/2 a set): chest bench 4 + 5, close-grip 2, cable fly 4 = 15; triceps
  // the close-grip 2, pushdown 5 and skull crusher 2 and the benches 9 / 2 = 13.5; side delts the two raises 5 + 5; rear
  // delts face pull 5 + the rows 5 / 2 + 5 / 2 = 10; calves 5 + 5; abs crunch 2 + dead bug 5 + plank 3 = 10; glutes
  // deadlift 4, split squat 2, hip thrust 3, RDL 4 / 2, squats 8 / 2 = 15; hamstrings deadlift 4, RDL 4, leg curls 2 + 5,
  // hip thrust 3 / 2 = 16.5.
  test('weekly: chest 15 of a focus target 17.5, triceps 13.5 of an assist target 15, side delts 10 at their floor of 10, and the rest of 6.14', () => {
    const plan = p2();
    const chest = weeklyOf(plan, 'chest');
    assert.deepEqual([chest.sets, chest.target, chest.class], [15, 17.5, 'focus']);
    const triceps = weeklyOf(plan, 'triceps');
    assert.deepEqual([triceps.sets, triceps.floor, triceps.target, triceps.class], [13.5, 10, 15, 'assist']);
    const side = weeklyOf(plan, 'side_delts');
    assert.deepEqual([side.sets, side.floor], [10, 10]);
    const expected = { rear_delts: 10, calves: 10, abs: 10, glutes: 15, hamstrings: 16.5 };
    for (const [m, sets] of Object.entries(expected)) assert.equal(weeklyOf(plan, m).sets, sets, m);
    assert.equal(weeklyOf(plan, 'abs').target, 15);
    assert.equal(paramOf(findingsWith(plan, 'VOLUME_BELOW_TARGET', { muscle: 'chest' })[0], 'cause'), 'time');
    assert.equal(paramOf(findingsWith(plan, 'VOLUME_BELOW_TARGET', { muscle: 'abs' })[0], 'cause'), 'time');
    assert.equal(plan.budget.timeMode, 4, 'the focus opens the escalation (D-098)');
    assert.deepEqual(findingsOf(plan, 'SUPERSET_OUT_OF_ORDER'), [], 'the relax pass keeps no out-of-order pair');
  });

  // R-06-050 and R-06-051 (Stage 7): the strength goal already locks the bench in both upper sessions, so the focus adds
  // no session (FOCUS_LIMITED {entryId}, a trade-off, baseline 2) and gives its practice through the close-grip variant.
  // The lead's rule for R-06-047 (Stage 7 round 2) adds FOCUS_LIMITED's volume form {muscle}: chest (15 of 17.5) stays
  // below its target because a way that gave it more would cut a floor this plan keeps; by hand (the weekly test above)
  // the floors it can name are those held exactly at 10, rear and side delts. D-098 (Stage 7 final round) leaves the
  // assistance triceps (13.5 of 15) without one: no way that cut a floor gives it more.
  test('A holds a close variant of the bench (perfVariant, never paired) and the focus is FOCUS_LIMITED against the strength baseline of two sessions', () => {
    const plan = p2();
    const variant = sessionOf(plan, 'A').exercises.find((x) => x.slot?.lock === 'perfVariant');
    assert.equal(variant?.entryId, 'close_grip_bench');
    assert.equal(variant.supersetGroup, null);
    const limited = findingsOf(plan, 'FOCUS_LIMITED').filter((f) => scopeOf(f).entryId !== undefined);
    assert.deepEqual(limited.map((f) => [f.severity, f.params.exposures, f.params.baseline, f.params.wanted]), [['tradeoff', 2, 2, 3]]);
    const volume = findingsOf(plan, 'FOCUS_LIMITED').filter((f) => scopeOf(f).muscle !== undefined);
    assert.deepEqual(volume.map((f) => [scopeOf(f).muscle, f.severity, f.params.sets, f.params.target]).sort(), [['chest', 'tradeoff', 15, 17.5]]);
    for (const f of volume) {
      assert.ok(f.params.floors.length > 0 && f.params.floors.every((m) => ['rear_delts', 'side_delts'].includes(m)), JSON.stringify(f.params));
      assert.equal(f.params.without, undefined);
      assert.equal(f.params.takes, undefined);
    }
  });

  // D-092 (R-06-031): push 15 (bench 4 + 5, close-grip 2, cable fly 4), pull 20 (the two rows, the pulldown and the face
  // pull, 5 each), knee 13 (squats 4 + 4, split squat 2, leg extension 3), hip 18 (deadlift 4, RDL 4, hip thrust 3, leg
  // curls 2 + 5; 17 with the seated curl at 4 before D-098).
  test('sides push 15, pull 20, knee 13, hip 18 and both checks pass; no decision is left (the side-delt floor is met, Stage 6 P8-F02)', () => {
    const plan = p2();
    assert.deepEqual(plan.weekly.sides, { push: 15, pull: 20, knee: 13, hip: 18 });
    assert.deepEqual(plan.weekly.balance, { pushPull: 'pass', kneeHip: 'pass' });
    assert.deepEqual(decisionsOf(plan).map((f) => `${f.code}:${scopeOf(f).muscle}`), []);
    assert.equal(plan.status, 'ok');
  });

  // Before Stage 6 P8-F02 the side-delt floor was a decision whose recommended option was the cap of 80 minutes; the
  // plan is now ok, so no option is priced (2.12).
  test('an ok plan prices no options', () => {
    assert.deepEqual(p2().options ?? [], []);
  });

  test('the bench is never paired in a superset (performance-focus lifts are never paired, 2.9)', () => {
    for (const s of p2().sessions) for (const x of s.exercises) if (x.entryId === 'bench_bb') assert.equal(x.supersetGroup, null, s.key);
  });
});

// Persona 3 (generator.md 6.15): advanced, lean, 5 days (balanced: U L PUSH PULL LEGS), 60 minutes, moderate knee
// aggravated by deep knee flexion; warm-up described, so at 64 minutes (budget 60 = 6.15's 57 plus the 3 minutes of
// the described ramp sets of each session's one region, D-062).
const P3 = {
  level: 'advanced',
  goals: ['lean'],
  days: 5,
  reliable: true,
  planType: 'balanced',
  cap: 64,
  injuries: [{ region: 'knee', severity: 'moderate', tags: ['deep_knee_flexion'] }],
};

describe('generator.md 6.15: persona 3 shape', () => {
  test('U L PUSH PULL LEGS; the knee injury removes the five deep-knee-flexion entries and the knee anchors use the reverse lunge', () => {
    const plan = generate(P3).plan;
    assert.deepEqual(plan.split.kinds, ['U', 'L', 'PUSH', 'PULL', 'LEGS']);
    assert.deepEqual(
      [...plan.removed].map((r) => `${r.entryId}:${r.reason}`).sort(),
      ['bss_db:injury_pattern', 'goblet_squat:injury_pattern', 'hack_squat:injury_pattern', 'leg_press:injury_pattern', 'squat_bb:injury_pattern'],
    );
    const kneeAnchors = plan.sessions.flatMap((s) => s.exercises).filter((x) => x.slot?.anchor === 'knee');
    assert.ok(kneeAnchors.length >= 2, 'a knee anchor in each lower session');
    for (const x of kneeAnchors) assert.equal(x.entryId, 'reverse_lunge_db');
  });

  // Stage 6 P8-F01: A's pull-up (5 sets) and D's dead bug (5 sets) are reps_only, timed at the middle of their shown
  // ranges (6-15 and 10-30): A + 5 x 3 x 2.5 = 37.5 s (58.7 before), D + 5 x 3 x 7.5 = 112.5 s (57.1 before).
  test('time mode 1 with supersets in A and B only; sessions 56.3 / 52.0 / 56.0 / 56.0 / 54.7 min plus 3 minutes of described ramp sets', () => {
    const plan = generate(P3).plan;
    assert.equal(plan.budget.timeMode, 1);
    assert.equal(plan.budget.budgetSec, 3420 + W_SPLIT);
    const withPairs = plan.sessions.filter((s) => s.exercises.some((x) => x.supersetGroup !== null)).map((s) => s.key);
    assert.deepEqual(withPairs, ['A', 'B']);
    assert.deepEqual(plan.sessions.map((s) => minutes(s.estimatedSec)), [59.3, 55.0, 59.0, 59.0, 57.7]);
    for (const s of plan.sessions) assert.equal(s.estimatedSec, oracleSessionSec(s, undefined, undefined, { warmupSets: false }), `session ${s.key}`);
  });

  test('every major at or above its floor with lean targets 12.5; calves and side delts at 10, below target for sets', () => {
    const plan = generate(P3).plan;
    for (const m of MAJORS) {
      const w = weeklyOf(plan, m);
      assert.ok(w.sets >= w.floor, `${m}: ${w.sets} >= ${w.floor}`);
      assert.equal(w.target, 12.5, `${m} target`);
    }
    for (const m of ['calves', 'side_delts']) {
      assert.equal(weeklyOf(plan, m).sets, 10, m);
      assert.equal(paramOf(findingsWith(plan, 'VOLUME_BELOW_TARGET', { muscle: m })[0], 'cause'), 'sets', m);
    }
    assert.equal(findingsOf(plan, 'VOLUME_BELOW_FLOOR').length, 0);
  });

  test('sides push 14, pull 20, knee 13, hip 13, both checks pass, status ok', () => {
    const plan = generate(P3).plan;
    assert.deepEqual(plan.weekly.sides, { push: 14, pull: 20, knee: 13, hip: 13 });
    assert.deepEqual(plan.weekly.balance, { pushPull: 'pass', kneeHip: 'pass' });
    assert.equal(plan.status, 'ok');
    assert.deepEqual(unacceptedDecisions(plan), []);
    assert.equal(plan.validation.passed, true);
  });
});

// Persona 4 (test list item 19): intermediate, a home gym of dumbbells and a bench, 30 minutes. The design states no
// days, plan type or goal for it; read here as 3 days, balanced, mass (the default goal of section 6's setup); warm-up
// described, so at 36 minutes (budget 1,980 = 1,620 + 360 s, D-062).
const P4 = {
  level: 'intermediate',
  goals: ['mass'],
  days: 3,
  planType: 'balanced',
  cap: 36,
  unit: 'lb',
  equipment: { location: 'home_gym', items: ['dumbbells', 'flat_bench'] },
};
// Persona 5 (test list item 20): returning after a layoff, 2 days, 60 minutes, no supersets; read as a returning
// intermediate on the balanced split (FB FB), goal mass; warm-up described, so at 67 minutes (budget 63 = 57 + 6
// minutes, D-062).
const P5 = { level: 'intermediate', returning: true, goals: ['mass'], days: 2, planType: 'balanced', cap: 67, supersets: 'no' };

describe('test list items 19 and 20: persona 4 and 5 shapes', () => {
  test('persona 4: needsDecision with floors short for time only, and no cap option up to +15 min is ok', () => {
    const plan = generate(P4).plan;
    assert.equal(plan.status, 'needsDecision');
    assert.ok(findingsOf(plan, 'VOLUME_BELOW_FLOOR').length > 0, 'floors are short');
    for (const f of findingsOf(plan, 'VOLUME_BELOW_FLOOR')) assert.equal(paramOf(f, 'cause'), 'time', scopeOf(f).muscle);
    for (const s of plan.sessions) assert.ok(s.estimatedSec <= plan.budget.budgetSec, `session ${s.key} within the cap`);
    for (const cap of [41, 46, 51]) {
      const option = optionWith(plan, { sessionCapMin: cap });
      assert.ok(option, `option cap ${cap}`);
      assert.notEqual(option.status, 'ok', `cap ${cap}`);
    }
  });

  test('persona 5: smallest count 8 raised above the beginner maximum (AUTO_COUNT_RAISED), conservative targets 6, arm floors short', () => {
    const plan = generate(P5).plan;
    assert.deepEqual(plan.split.kinds, ['FB', 'FB']);
    assert.equal(plan.exerciseCount.smallestCount, 8);
    for (const s of plan.sessions) {
      assert.ok(s.exercises.length <= 8, `session ${s.key}: at most max(countAutoMax beginner 6, smallest count 8)`);
      assert.equal(plan.exerciseCount.perSession[s.key], s.exercises.length, `session ${s.key}: perSession is the count used`);
    }
    assert.equal(findingsOf(plan, 'AUTO_COUNT_RAISED').length, 1);
    assert.equal(findingsOf(plan, 'AUTO_COUNT_RAISED')[0].severity, 'info');
    for (const m of MAJORS) {
      const w = weeklyOf(plan, m);
      assert.deepEqual([w.floor, w.target, w.ceiling], [6, 6, 10], `${m}: beginner band, anchor 0 (returning)`);
    }
    for (const m of ['biceps', 'triceps']) assert.equal(findingsWith(plan, 'VOLUME_BELOW_FLOOR', { muscle: m }).length, 1, m);
    for (const s of plan.sessions) for (const x of s.exercises) assert.equal(x.supersetGroup, null);
  });

  // P7-05: with 15 more minutes, A's free eighth slot opens a triceps extension once the presses that give triceps
  // half credit are past their own muscles' targets, so triceps reach the floor there; biceps, whose rows still serve
  // their own muscles, stay short at every longer cap tried.
  test('persona 5: biceps stay short at every longer cap tried; at 15 more minutes a direct triceps exercise brings triceps to the floor', () => {
    for (const cap of [72, 77, 82]) {
      const plan = generate({ ...P5, cap }).plan;
      const short = scopedMuscles(plan, 'VOLUME_BELOW_FLOOR');
      assert.ok(short.includes('biceps'), `cap ${cap}: ${short}`);
      assert.equal(short.includes('triceps'), cap < 82, `cap ${cap}: ${short}`);
      if (cap === 82) assert.ok(sessionOf(plan, 'A').exercises.some((x) => x.entryId === 'oh_ext_cable' && x.slot.type === 'volume'), 'a direct triceps exercise opened in A');
    }
  });
});

describe('test list item 21: a structure above the ceiling', () => {
  // R-06-009 (Stage 7 final round: the alternation choice weighs the half-sets the structure takes above the ceilings
  // before its total count, generator.md 2.4 steps 2 and 9) changed upper back (15 before, every pull anchor a row):
  // the pull anchors alternate, rows in A, C, E and G (upper back primary) and pulldowns in B, D and F (secondary), so
  // upper back holds the rows 4 x 2 = 8 direct sets and the pulldowns 3 x 2, the face pull 2 and the rear fly 2 at half
  // credit: 8 + 10 / 2 = 13.
  test('beginner, full body, 7 days, 45 min (51 with the described ramp sets), supersets declined: VOLUME_ABOVE_CEILING (structure) for seven muscles, needsDecision', () => {
    const plan = generate({ level: 'beginner', goals: ['mass'], days: 7, planType: 'full_body', cap: 51, supersets: 'no' }).plan;
    assert.equal(plan.sessions.length, 7);
    assert.deepEqual(plan.split.alternation, { push: true, pull: true });
    const expected = { quads: 14, hamstrings: 14, glutes: 14, chest: 12, upper_back: 13, calves: 12, abs: 12 };
    assert.deepEqual(scopedMuscles(plan, 'VOLUME_ABOVE_CEILING'), Object.keys(expected).sort());
    for (const f of findingsOf(plan, 'VOLUME_ABOVE_CEILING')) {
      assert.equal(f.severity, 'decision');
      assert.equal(paramOf(f, 'cause'), 'structure');
    }
    for (const [m, sets] of Object.entries(expected)) assert.equal(weeklyOf(plan, m).sets, sets, m);
    assert.equal(plan.status, 'needsDecision');
  });
});

describe('test list item 22 and 6.16: the personas under bandFloorMultiplier small 1/2', () => {
  const half = () => rulesWith({ 'volume.bandFloorMultiplier': { large: 1, small: 0.5 } });

  // Stage 6 P8-F01: B's dead bug (2 sets, reps_only) is timed at its shown 10-30: + 2 x 22.5 s (47.1 before).
  // D-091: the anchors are linear at 8 fixed reps (41.4 / 41.9 / 40.7 before). By hand (2.8, time mode 0: straight sets
  // at default rests; 660 s of general warm-up and described ramp sets a session): A = 660 + rdl_bb 2 (348) + hack_squat
  // 3 (507) + chest_press_m 3 (507) + cs_row_db 2 (60 + 78 + 150 = 288) + face_pull 2 at 75 (60 + 126 + 75 = 261) +
  // cable_crunch 2 at 60 (60 + 105 + 60 = 225) = 2,796 s; B = 660 + rdl_db 2 (288) + leg_press 2 (318) + ohp_db 2 (288) +
  // lat_pulldown 4 (696) + calf_machine 2 at 75 (90 + 126 + 75 = 291) + dead_bug 2 (270) = 2,811 s; C = 660 + rdl_bb 2
  // (348) + hack_squat 2 (318) + chest_press_m 3 (507) + cs_row_db 2 (288) + calf_db 2 at 75 (261) + lat_raise_cable 2 at
  // 75 (60 + 242 + 75 = 377) = 2,759 s.
  test('persona 1 is ok at 40.6 / 40.9 / 40.0 min plus the described ramp sets', () => {
    const { plan } = generate(P1, { rules: half() });
    assert.equal(plan.status, 'ok');
    assert.deepEqual(plan.sessions.map((s) => s.estimatedSec), [2796, 2811, 2759], 'by hand above');
    assert.deepEqual(plan.sessions.map((s) => minutes(s.estimatedSec)), [46.6, 46.9, 46.0]);
    assert.equal(weeklyOf(plan, 'biceps').floor, 3);
    assert.equal(weeklyOf(plan, 'chest').floor, 6);
  });

  // Stage 6 P8-F01: B's dead bug (5 sets) and glute bridge (2 sets), both reps_only, are timed at their shown ranges
  // (10-30 and 6-15): + 5 x 22.5 + 2 x 7.5 = 127.5 s (66.2 before). Stage 7 R-06-051: the close variant of the bench
  // (70.1 / 68.4 / 69.9 / 70.2 before). D-092 (R-06-031): pairs in exercise order, time mode 1 (69.5 and 69.9 before for
  // A and C, which paired the cable crunch ahead of the rows and the cable fly ahead of the cable row). By hand (2.8, as
  // 6.14 above, default rests): A = 300 + bench_bb 1,051.5 + close_grip_bench 4 (120 + 4 x 39 + 3 x 150 = 726) +
  // cs_row_db 5 (855) + db_row 3 with lat_raise_cable 3 (R 60: 60 + 60 + 3 x 88 + 3 x 121 + 2 x 60 = 867) +
  // cable_crunch 4 (60 + 4 x 52.5 + 3 x 60 = 450) = 4,249.5 s, 70.8 min; C = 300 + bench_bb 5 at 150 s with two ramp
  // sets (120 + 2 x 90 + 5 x 39 + 4 x 150 = 1,095) + lat_pulldown 5 (90 + 195 + 600 = 885) + cable_row 2 with
  // lat_raise_db 2 (R = snap(max(60, 150 - 78, 75 - 54)) = 70: 90 + 60 + 2 x 54 + 2 x 63 + 70 = 454) + face_pull 4 with
  // pushdown_rope 4 (R 60: 60 + 60 + 4 x 78 + 4 x 52.5 + 3 x 60 = 822) + cable_fly 5 (60 + 5 x 52.5 + 4 x 90 = 682.5) =
  // 4,238.5 s, 70.6 min; B and D unchanged.
  test('persona 2 is ok at 70.8 / 69.5 / 70.6 / 70.6 min (recomputed with the intermediate session cap of 10, the Stage 6 and 7 rules and D-092)', () => {
    const { plan } = generate(P2, { rules: half() });
    assert.equal(plan.status, 'ok');
    assert.deepEqual(plan.sessions.map((s) => minutes(s.estimatedSec)), [70.8, 69.5, 70.6, 70.6]);
  });

  test('persona 5 is ok and persona 3 stays ok', () => {
    assert.equal(generate(P5, { rules: half() }).plan.status, 'ok');
    assert.equal(generate(P3, { rules: half() }).plan.status, 'ok');
  });

  test('persona 4 stays short on floors, every one for time (the cap still wins)', () => {
    const { plan } = generate(P4, { rules: half() });
    const short = findingsOf(plan, 'VOLUME_BELOW_FLOOR');
    assert.ok(short.length > 0);
    for (const f of short) assert.equal(paramOf(f, 'cause'), 'time');
    assert.notEqual(plan.status, 'ok');
  });

  test('the profile shapes used here are valid profile/1 documents', () => {
    for (const o of [P1, P2, P3, P4, P5]) assert.doesNotThrow(() => makeProfile(o));
  });
});
