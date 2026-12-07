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
// covers the other's own rest (`keepsRest`: C pairs the 2-set hack squat with the 3-set calf raise, whose third set
// rests the 60 s round rest, its own low rest); 6.11's pairs that ran a compound's extra sets on a 60 to 90 s round
// rest (A's row 3 with the press 4, B's calf 3 with the press 4 and dead bug 3 with the pulldown 4) are gone, so A and
// B pair equal sets, the press leading its row (push anchor created first) and the press leading its calf raise.
// rdl_bb (fatigue high) stays at its beginner main-lift count or below. Stage 6 P8-F01: B's dead bug is reps_only, so
// its sets are timed at the middle of its shown range 10-30 (75 s a set, 52.5 at the base 10-15); B now pairs it, at 3
// sets, with the dumbbell RDL (R = snap(max(60, 120 - 90, 60 - 60)) = 60) and runs the pulldown as straight sets. Hand
// check of B (2.8; transitions low 60, medium 90): 300 + (60 + 60 + 3 x (45 + 15) + 3 x 75 + 2 x 60) + leg_press 90 +
// 2 x 45 + 120 + (60 + 90 + 3 x 60 + 3 x 63 + 2 x 60) + (90 + 4 x 45 + 3 x 120) = 300 + 645 + 300 + 639 + 630 = 2,514,
// plus the 360 s of the described ramp sets (D-062: 2 before the RDL, 2 before the press) = 2,874.
const P1_SESSIONS = {
  A: [
    ['rdl_bb', 2, [8, 8], 150, null],
    ['hack_squat', 3, [8, 12], 120, null],
    ['chest_press_m', 3, [8, 12], 0, 0],
    ['cs_row_db', 3, [8, 12], 60, 0],
    ['face_pull', 4, [12, 20], 0, 1],
    ['cable_crunch', 4, [10, 15], 60, 1],
  ],
  B: [
    ['rdl_db', 3, [8, 12], 0, 0],
    ['dead_bug', 3, [10, 15], 60, 0],
    ['leg_press', 2, [8, 12], 120, null],
    ['ohp_db', 3, [8, 12], 0, 1],
    ['calf_machine', 3, [12, 20], 60, 1],
    ['lat_pulldown', 4, [8, 12], 120, null],
  ],
  C: [
    ['rdl_bb', 2, [8, 8], 120, null],
    ['hack_squat', 2, [8, 12], 0, 0],
    ['calf_db', 3, [12, 20], 60, 0],
    ['chest_press_m', 3, [8, 12], 0, 1],
    ['cs_row_db', 3, [8, 12], 60, 1],
    ['lat_raise_cable', 4, [12, 20], 60, null],
  ],
};
// generator.md 6.11 "Weekly fractional sets (direct / indirect sets)" and the sessions where each muscle is trained,
// counted by hand over P1_SESSIONS (for example quads 3 + 2 + 2 direct; side delts the cable raise's 4 direct and the
// dumbbell press's 3 indirect, 5.5; triceps the presses' 3 + 3 + 3 indirect, 4.5; abs the crunch's 4 and the dead bug's
// 3, 7).
const P1_WEEKLY = {
  quads: [7, 7, 0, ['A', 'B', 'C']],
  hamstrings: [7, 7, 0, ['A', 'B', 'C']],
  glutes: [7, 0, 14, ['A', 'B', 'C']],
  chest: [6, 6, 0, ['A', 'C']],
  upper_back: [10, 6, 8, ['A', 'B', 'C']],
  lats: [7, 4, 6, ['A', 'B', 'C']],
  rear_delts: [7, 4, 6, ['A', 'C']],
  calves: [6, 6, 0, ['B', 'C']],
  abs: [7, 7, 0, ['A', 'B']],
  side_delts: [5.5, 4, 3, ['B', 'C']],
  triceps: [4.5, 0, 9, ['A', 'B', 'C']],
  biceps: [5, 0, 10, ['A', 'B', 'C']],
};

const p1 = () => generate(P1).plan;
const optionWith = (plan, change) => (plan.options ?? []).find((o) => canonical(o.change) === canonical(change));

describe('generator.md 6.11: persona 1 end to end', () => {
  test('status needsDecision, a full-body split with alternation, the smallest count 6 and the budget of 45 minutes plus the described warm-up in time mode 2', () => {
    const plan = p1();
    assert.equal(plan.status, 'needsDecision');
    assert.deepEqual(plan.split.kinds, ['FB', 'FB', 'FB']);
    assert.equal(plan.split.planType, 'full_body');
    assert.deepEqual(plan.split.alternation, { push: true, pull: true });
    assert.equal(plan.exerciseCount.smallestCount, 6);
    assert.deepEqual(plan.exerciseCount.perSession, { A: 6, B: 6, C: 6 });
    assert.equal(plan.budget.capMin, 51);
    assert.equal(plan.budget.marginMin, 3);
    assert.equal(plan.budget.budgetSec, 2520 + W_FB);
    assert.equal(plan.budget.timeMode, 2);
  });

  test('sessions A, B and C hold the exercises, sets, ranges, rests and superset groups of 6.11 in order', () => {
    const plan = p1();
    assert.deepEqual(plan.sessions.map((s) => s.key), ['A', 'B', 'C']);
    assert.deepEqual(plan.sessions.map((s) => s.title), ['A - Full Body', 'B - Full Body', 'C - Full Body']);
    for (const key of ['A', 'B', 'C']) assert.deepEqual(summary(sessionOf(plan, key)), P1_SESSIONS[key], `session ${key}`);
  });

  test('estimated seconds are 2,520, 2,514 and 2,506 (B by hand above) plus the described ramp sets, and equal the time model of 2.8', () => {
    const plan = p1();
    assert.deepEqual(plan.sessions.map((s) => s.estimatedSec), [2520 + W_FB, 2514 + W_FB, 2506 + W_FB]);
    for (const s of plan.sessions) assert.equal(s.estimatedSec, oracleSessionSec(s, undefined, undefined, { warmupSets: false }), `session ${s.key}`);
  });

  test('every exercise targets RIR 2-3; the barbell RDL is linear at 8 fixed reps, every other exercise double progression', () => {
    for (const s of p1().sessions) {
      for (const x of s.exercises) {
        assert.deepEqual(rangeOf(x.rir), [2, 3], `${s.key} ${x.entryId} RIR`);
        assert.equal(x.scheme, x.entryId === 'rdl_bb' ? 'linear' : 'double', `${s.key} ${x.entryId} scheme`);
        assert.equal(warmupCountOf(x), 0, `${s.key} ${x.entryId}: no warm-up sets were wanted (the routine note describes them)`);
      }
    }
  });

  test('exercise keys are the session key plus the build position (A0, A1, ...)', () => {
    for (const s of p1().sessions) assert.deepEqual(s.exercises.map((x) => x.key), s.exercises.map((_, i) => `${s.key}${i}`));
  });

  test('A0 is the 4.2 example: the barbell RDL hip anchor, linear 2 x 8, its 150 s default rest (the relax pass restored it), alternatives and because "tier"', () => {
    const a0 = sessionOf(p1(), 'A').exercises[0];
    assert.equal(a0.key, 'A0');
    assert.equal(a0.entryId, 'rdl_bb');
    assert.equal(a0.templateId, '2B4B7310');
    assert.equal(a0.templateType, 'weight_reps');
    assert.equal(a0.role, 'main');
    assert.equal(a0.slot.type, 'anchor');
    assert.equal(a0.slot.anchor, 'hip');
    assert.equal(a0.restSeconds, 150);
    assert.equal(a0.restDefault, 150);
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
    assert.equal(weeklyOf(plan, 'front_delts').sets, 6);
    assert.equal(weeklyOf(plan, 'adductors').sets, 4.5);
    assert.equal(weeklyOf(plan, 'erectors').sets, 3.5);
  });

  test('the weekly report agrees with fractional counting over the printed sessions (direct 1, indirect 0.5)', () => {
    const plan = p1();
    const counted = oracleWeekly(plan);
    for (const m of MAJORS) assert.equal(weeklyOf(plan, m).sets, counted.muscles[m].sets, m);
    assert.deepEqual(plan.weekly.sides, counted.sides);
  });

  test('balance sides push 9, pull 14, knee 7, hip 7; both T9 checks pass; no coverage gap and no missing neglected work', () => {
    const plan = p1();
    assert.deepEqual(plan.weekly.sides, { push: 9, pull: 14, knee: 7, hip: 7 });
    assert.deepEqual(plan.weekly.balance, { pushPull: 'pass', kneeHip: 'pass' });
    assert.deepEqual(plan.weekly.coverageGaps, []);
    assert.deepEqual(plan.weekly.neglectedMissing, []);
  });

  test('findings: below floor for triceps 4.5 and side delts 5.5 (time) and biceps 5 (ceiling) as decisions; below target for eight muscles (abs 7 since P8-F01)', () => {
    const plan = p1();
    const below = findingsOf(plan, 'VOLUME_BELOW_FLOOR');
    assert.deepEqual(below.map((f) => scopeOf(f).muscle).sort(), ['biceps', 'side_delts', 'triceps']);
    for (const f of below) {
      assert.equal(f.severity, 'decision');
      assert.equal(f.accepted, false);
      assert.deepEqual(scopeOf(f), { muscle: scopeOf(f).muscle }, 'VOLUME_* scope is {muscle} (DESIGN.md section 9)');
    }
    const triceps = findingsWith(plan, 'VOLUME_BELOW_FLOOR', { muscle: 'triceps' })[0];
    const side = findingsWith(plan, 'VOLUME_BELOW_FLOOR', { muscle: 'side_delts' })[0];
    const biceps = findingsWith(plan, 'VOLUME_BELOW_FLOOR', { muscle: 'biceps' })[0];
    assert.deepEqual([paramOf(triceps, 'sets'), paramOf(triceps, 'floor'), paramOf(triceps, 'cause')], [4.5, 6, 'time']);
    assert.deepEqual([paramOf(side, 'sets'), paramOf(side, 'floor'), paramOf(side, 'cause')], [5.5, 6, 'time']);
    assert.deepEqual([paramOf(biceps, 'sets'), paramOf(biceps, 'floor'), paramOf(biceps, 'cause')], [5, 6, 'ceiling']);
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

  test('the only decisions are the three floors of arms and side delts; nothing is removed but the deadlift (beginner skill)', () => {
    const plan = p1();
    const floors = ['VOLUME_BELOW_FLOOR:biceps', 'VOLUME_BELOW_FLOOR:side_delts', 'VOLUME_BELOW_FLOOR:triceps'];
    assert.deepEqual(decisionsOf(plan).map((f) => `${f.code}:${scopeOf(f).muscle}`).sort(), floors);
    assert.deepEqual(plan.removed, [{ entryId: 'deadlift_bb', reason: 'beginner_skill' }]);
    assert.equal(plan.validation.passed, false);
    assert.deepEqual([...plan.validation.blocking].sort(), floors);
  });

  // The cap steps price 56, 61 and 66 minutes from the shifted 51. 6.11's {7 exercises, 50 min} left side delts short
  // (46.9 / 46.7 / 46.9 min); at the same budget (56 minutes) the seventh exercises now hold direct work for the muscles
  // the six do not reach (a lateral raise in A, a triceps extension in B, a curl in C; P7-05), so the option is ok five
  // minutes earlier than 6.11's {7, 55}.
  // B at 53.0 since Stage 6 P8-F01 timed its dead bug at its shown range (52.7 before).
  test('options: 7 exercises and 56 min is ok and recommended, at 53.0 / 53.0 / 52.9 min (2.12)', () => {
    const plan = p1();
    const best = optionWith(plan, { exercisesPerSession: 7, sessionCapMin: 56 });
    assert.ok(best, `option {7 exercises, 56 min}; options were ${JSON.stringify((plan.options ?? []).map((o) => o.change))}`);
    assert.equal(best.status, 'ok');
    assert.deepEqual(best.decisions, []);
    assert.deepEqual(best.minutes, [53.0, 53.0, 52.9]);
    assert.equal(best.recommended, true);
    assert.equal(plan.options.filter((o) => o.recommended === true).length, 1, 'exactly one recommended option');
  });

  test('options: 7 exercises alone, and a longer cap alone, do not clear the decisions', () => {
    const plan = p1();
    const seven = optionWith(plan, { exercisesPerSession: 7 });
    assert.ok(seven, 'option {7 exercises}');
    assert.notEqual(seven.status, 'ok');
    assert.match(JSON.stringify(seven.decisions), /COUNT_REDUCED/);
    for (const cap of [56, 61, 66]) {
      const capOnly = optionWith(plan, { sessionCapMin: cap });
      assert.ok(capOnly, `option {cap ${cap}}`);
      assert.notEqual(capOnly.status, 'ok', `cap ${cap} alone leaves biceps at 5`);
      assert.match(JSON.stringify(capOnly.decisions), /biceps/);
    }
  });

  test('re-running with the recommended option gives the option it priced (7 exercises, 56 min: ok, 53.0 / 53.0 / 52.9)', () => {
    const { plan } = generate({ ...P1, count: 7, cap: 56 });
    assert.equal(plan.status, 'ok');
    assert.deepEqual(plan.sessions.map((s) => minutes(s.estimatedSec)), [53.0, 53.0, 52.9]);
    assert.deepEqual(plan.exerciseCount.perSession, { A: 7, B: 7, C: 7 });
  });

  test('a longer cap alone leaves biceps at 5 sets (the six-exercise structure has no slot for direct arm work)', () => {
    for (const cap of [56, 61, 66]) {
      const { plan } = generate({ ...P1, cap });
      assert.equal(weeklyOf(plan, 'biceps').sets, 5, `cap ${cap}`);
      assert.notEqual(plan.status, 'ok', `cap ${cap}`);
    }
  });

  test('accepting the three floors makes the same plan ok; accepting only triceps leaves needsDecision', () => {
    const both = generate({
      ...P1,
      acceptedDecisions: ['biceps', 'side_delts', 'triceps'].map((muscle) => accepted('VOLUME_BELOW_FLOOR', { muscle })),
    }).plan;
    assert.equal(both.status, 'ok');
    for (const key of ['A', 'B', 'C']) assert.deepEqual(summary(sessionOf(both, key)), P1_SESSIONS[key], `session ${key}`);
    for (const f of findingsOf(both, 'VOLUME_BELOW_FLOOR')) assert.equal(f.accepted, true);
    assert.deepEqual(unacceptedDecisions(both), []);

    const one = generate({ ...P1, acceptedDecisions: [accepted('VOLUME_BELOW_FLOOR', { muscle: 'triceps' })] }).plan;
    assert.equal(one.status, 'needsDecision');
    assert.equal(findingsWith(one, 'VOLUME_BELOW_FLOOR', { muscle: 'triceps' })[0].accepted, true);
    assert.equal(findingsWith(one, 'VOLUME_BELOW_FLOOR', { muscle: 'biceps' })[0].accepted, false);
  });

  // Stage 6 P5-06 (DESIGN.md section 9 decisionCovers, as the validator reads it): a floor accepted with the amount the
  // user accepted (`value`, the sets under the floor) covers that shortfall and no deeper one, so the same records at a
  // cap that leaves the arms further short leave those findings open; a record without a value still covers by code and
  // scope (the validator's withoutValue), as before amounts were recorded.
  test('an accepted floor with its amount covers that shortfall and no deeper one (P5-06): the 51-minute amounts at 45 minutes leave the deeper floors open', () => {
    const amounts = { biceps: 1, side_delts: 0.5, triceps: 1.5 };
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

  test('COUNT_TOO_SMALL {requested 3, smallestCount 6, minimumForPatterns 4} with scope {}, and the plan is built at six as 6.11', () => {
    const plan = run();
    const f = findingsOf(plan, 'COUNT_TOO_SMALL');
    assert.equal(f.length, 1);
    assert.equal(f[0].severity, 'decision');
    assert.deepEqual(scopeOf(f[0]), {});
    assert.equal(paramOf(f[0], 'requested'), 3);
    assert.equal(paramOf(f[0], 'smallestCount'), 6);
    assert.equal(paramOf(f[0], 'minimumForPatterns'), 4);
    assert.equal(plan.status, 'needsDecision');
    for (const key of ['A', 'B', 'C']) assert.deepEqual(summary(sessionOf(plan, key)), P1_SESSIONS[key], `session ${key}`);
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

  test('"keep 4" with calves and abs excluded: 4 exercises each, side delts 2, rear delts 4, the frequency, coverage and neglected findings, 36.7 / 39.0 / 36.7 min plus the described ramp sets', () => {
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
    assert.deepEqual(plan.sessions.map((s) => minutes(s.estimatedSec)), [42.7, 45.0, 42.7]);
    for (const f of findingsOf(plan, 'COUNT_TOO_SMALL')) assert.equal(f.accepted, true);
    for (const m of ['abs', 'calves']) assert.equal(weeklyOf(plan, m).class, 'excluded', m);
  });
});

describe('generator.md 6.13: persona 1 with supersets declined', () => {
  const run = () => generate({ ...P1, supersets: 'no' }).plan;

  // B at 47.7 since Stage 6 P8-F01 times its dead bug at its shown 10-30 and the fill lays B out again (48.0 before).
  test('time mode 2, no superset anywhere, sessions 47.9 / 47.7 / 48.0 min (6.13\'s 41.9 / 42.0 / 42.0 plus the described ramp sets; B as P8-F01 times its dead bug)', () => {
    const plan = run();
    assert.equal(plan.budget.timeMode, 2);
    for (const s of plan.sessions) for (const x of s.exercises) assert.equal(x.supersetGroup, null, `${s.key} ${x.entryId}`);
    assert.deepEqual(plan.sessions.map((s) => minutes(s.estimatedSec)), [47.9, 47.7, 48.0]);
    for (const s of plan.sessions) assert.ok(s.estimatedSec <= 2520 + W_FB, `session ${s.key} within the budget`);
    assert.equal(findingsOf(plan, 'SUPERSETS_USED').length, 0);
  });

  // 6.13 had chest 5 and lats 5.5 short as well: C's row and B's press grew for the arms they train at half credit while
  // upper back was already past its target. Under P7-05's fill a row past its own muscles' targets grows for biceps only
  // after a direct exercise could open, so B's pulldown and C's press take those sets and chest and lats reach 6. Since
  // Stage 6 P8-F01 B's dead bug costs 22.5 s more a set, and calves are a set short of their floor too (5).
  test('below floor: abs 5, side delts 4, triceps 4, biceps 4, calves 5 (chest and lats at their floor of 6)', () => {
    const plan = run();
    const expected = { abs: 5, side_delts: 4, triceps: 4, biceps: 4, calves: 5 };
    assert.equal(weeklyOf(plan, 'chest').sets, 6);
    assert.equal(weeklyOf(plan, 'lats').sets, 6);
    assert.deepEqual(scopedMuscles(plan, 'VOLUME_BELOW_FLOOR'), Object.keys(expected).sort());
    for (const [m, sets] of Object.entries(expected)) assert.equal(weeklyOf(plan, m).sets, sets, m);
  });

  test('options include allowing supersets and the cap steps; allowing supersets gives the 6.11 plan', () => {
    const plan = run();
    const allow = (plan.options ?? []).find((o) => o.change?.supersets !== undefined && o.change.supersets !== 'no');
    assert.ok(allow, `an "allow supersets" option; options were ${JSON.stringify((plan.options ?? []).map((o) => o.change))}`);
    assert.match(JSON.stringify(allow.decisions), /biceps/);
    for (const cap of [56, 61, 66]) assert.ok(optionWith(plan, { sessionCapMin: cap }), `option cap ${cap}`);
  });

  // 6.13's caps 50, 55 and 60 are 56, 61 and 66 here; at 61 and 66 the margin is 4 minutes (5 % rounded up), one more
  // than 6.13's. At 61 triceps were half a set short as well until Stage 6 P8-F02: a set moves to them from a muscle
  // above its floor in the same session, and only biceps (ceiling) stay short.
  test('cap 56: side delts 5.5, triceps 5, biceps 4.5 below floor; cap 61 and cap 66: biceps 5 only', () => {
    const fiftySix = generate({ ...P1, supersets: 'no', cap: 56 }).plan;
    assert.deepEqual(scopedMuscles(fiftySix, 'VOLUME_BELOW_FLOOR'), ['biceps', 'side_delts', 'triceps']);
    assert.deepEqual(['side_delts', 'triceps', 'biceps'].map((m) => weeklyOf(fiftySix, m).sets), [5.5, 5, 4.5]);
    const sixtyOne = generate({ ...P1, supersets: 'no', cap: 61 }).plan;
    assert.deepEqual(scopedMuscles(sixtyOne, 'VOLUME_BELOW_FLOOR'), ['biceps']);
    assert.deepEqual(['triceps', 'biceps'].map((m) => weeklyOf(sixtyOne, m).sets), [6, 5]);
    const sixtySix = generate({ ...P1, supersets: 'no', cap: 66 }).plan;
    assert.deepEqual(scopedMuscles(sixtySix, 'VOLUME_BELOW_FLOOR'), ['biceps']);
    assert.equal(weeklyOf(sixtySix, 'biceps').sets, 5);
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
  // set's rest (P5-03, P8-02): the hip thrust (3) leads the dumbbell calf raise (5), whose two extra sets rest the 60 s
  // round rest, its own low rest; the leg extension leads the plank at 3 sets each.
  test('D: squat, RDL (top set and back-off, 4 sets), hip thrust 3 with dumbbell calf raise 5 (round rest 60), seated leg curl 5, leg extension 3 with plank 3 (60)', () => {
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

  // Stage 6 P8-F01: B's dead bug (reps_only, shown 10-30) is timed at 20 reps a set, not 12.5: 5 sets x 3 x 7.5 = 112.5 s
  // more than 4,041.5. Stage 6 P8-F02: floors before targets. R-06-051 (Stage 7): with two push anchors the plan holds
  // the bench alone, so the focus room's first exercise is a close variant: A's close-grip bench (perfVariant, 4 sets)
  // after the heavy bench, made before fit-the-minimum since it costs no floor (R-06-047); C's pushdown and cable fly
  // carry the assistance and the chest's rest (4,241.5 and 4,232.5 before).
  test('sessions 70 / 69.2 / 70.8 / 70.9 min (4,197, 4,154, 4,248 and 4,252.5 s), each equal to the time model', () => {
    const plan = p2();
    assert.deepEqual(plan.sessions.map((s) => s.estimatedSec), [4197, 4154, 4248, 4252.5]);
    assert.deepEqual(plan.sessions.map((s) => minutes(s.estimatedSec)), [70, 69.2, 70.8, 70.9]);
    for (const s of plan.sessions) assert.equal(s.estimatedSec, oracleSessionSec(s, undefined, undefined, { warmupSets: true }), `session ${s.key}`);
    assert.equal(plan.budget.budgetSec, 4260);
  });

  // Stage 6 P8-F02: floors before targets: side delts reach their floor; the assist muscle triceps stays above its floor.
  // R-06-051: the close-grip bench adds chest and triceps work (chest 16 and triceps 12.5 before), so chest ends within a
  // set of its focus target and carries no VOLUME_BELOW_TARGET.
  test('weekly: chest 17 of a focus target 17.5, triceps 13.5 of an assist target 15, side delts 10 at their floor of 10, and the rest of 6.14', () => {
    const plan = p2();
    const chest = weeklyOf(plan, 'chest');
    assert.deepEqual([chest.sets, chest.target, chest.class], [17, 17.5, 'focus']);
    const triceps = weeklyOf(plan, 'triceps');
    assert.deepEqual([triceps.sets, triceps.floor, triceps.target, triceps.class], [13.5, 10, 15, 'assist']);
    const side = weeklyOf(plan, 'side_delts');
    assert.deepEqual([side.sets, side.floor], [10, 10]);
    const expected = { rear_delts: 10.5, calves: 10, abs: 13, glutes: 15, hamstrings: 16.5 };
    for (const [m, sets] of Object.entries(expected)) assert.equal(weeklyOf(plan, m).sets, sets, m);
    assert.equal(weeklyOf(plan, 'abs').target, 15);
    assert.deepEqual(findingsWith(plan, 'VOLUME_BELOW_TARGET', { muscle: 'chest' }), [], 'within one set of its target');
    assert.equal(paramOf(findingsWith(plan, 'VOLUME_BELOW_TARGET', { muscle: 'abs' })[0], 'cause'), 'time');
  });

  // R-06-050 and R-06-051 (Stage 7): the strength goal already locks the bench in both upper sessions, so the focus adds
  // no session (FOCUS_LIMITED, a trade-off, baseline 2) and gives its practice through the close-grip variant.
  test('A holds a close variant of the bench (perfVariant, never paired) and the focus is FOCUS_LIMITED against the strength baseline of two sessions', () => {
    const plan = p2();
    const variant = sessionOf(plan, 'A').exercises.find((x) => x.slot?.lock === 'perfVariant');
    assert.equal(variant?.entryId, 'close_grip_bench');
    assert.equal(variant.supersetGroup, null);
    const limited = findingsOf(plan, 'FOCUS_LIMITED');
    assert.deepEqual(limited.map((f) => [f.severity, f.params.exposures, f.params.baseline, f.params.wanted]), [['tradeoff', 2, 2, 3]]);
  });

  test('sides push 17, pull 21, knee 13, hip 18 and both checks pass; no decision is left (the side-delt floor is met, Stage 6 P8-F02)', () => {
    const plan = p2();
    assert.deepEqual(plan.weekly.sides, { push: 17, pull: 21, knee: 13, hip: 18 });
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
  test('beginner, full body, 7 days, 45 min (51 with the described ramp sets), supersets declined: VOLUME_ABOVE_CEILING (structure) for seven muscles, needsDecision', () => {
    const plan = generate({ level: 'beginner', goals: ['mass'], days: 7, planType: 'full_body', cap: 51, supersets: 'no' }).plan;
    assert.equal(plan.sessions.length, 7);
    const expected = { quads: 14, hamstrings: 14, glutes: 14, chest: 12, upper_back: 15, calves: 12, abs: 12 };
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
  test('persona 1 is ok at 41.4 / 41.9 / 40.7 min plus the described ramp sets', () => {
    const { plan } = generate(P1, { rules: half() });
    assert.equal(plan.status, 'ok');
    assert.deepEqual(plan.sessions.map((s) => minutes(s.estimatedSec)), [47.4, 47.9, 46.7]);
    assert.equal(weeklyOf(plan, 'biceps').floor, 3);
    assert.equal(weeklyOf(plan, 'chest').floor, 6);
  });

  // Stage 6 P8-F01: B's dead bug (5 sets) and glute bridge (2 sets), both reps_only, are timed at their shown ranges
  // (10-30 and 6-15): + 5 x 22.5 + 2 x 7.5 = 127.5 s (66.2 before). Stage 7 R-06-051: the close variant of the bench
  // (70.1 / 68.4 / 69.9 / 70.2 before).
  test('persona 2 is ok at 69.5 / 69.5 / 69.9 / 70.6 min (recomputed with the intermediate session cap of 10 and the Stage 6 and 7 rules)', () => {
    const { plan } = generate(P2, { rules: half() });
    assert.equal(plan.status, 'ok');
    assert.deepEqual(plan.sessions.map((s) => minutes(s.estimatedSec)), [69.5, 69.5, 69.9, 70.6]);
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
