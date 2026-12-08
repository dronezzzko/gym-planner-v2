// Properties of generatePlan (generator.md 6.10, 6.16 and test list items 12, 26, 29, 34, 35, 37, 40, 41, 43, 44;
// DESIGN.md 5.3, 8.8, 8.9, 8.12, section 9): determinism and purity (repeated runs; shuffled database, catalog and rules
// key order; reordered equipment and preference lists), options that never add a decision when the cap grows,
// decisions scoped exactly, the never-zero guard, conservative volume, and the balance steering and waiver runs of
// 6.10. The 1,344-profile matrix of 6.16 (item 36) runs in full in generator-matrix-*.test.mjs, with the invariants of
// the harness's checkPlanInvariants and a second, seeded sample over injuries, focus, equipment and preferences.
//
// The 6.10 runs with a "severe knee" predate DESIGN.md 8.12, which makes a severe injury raise the health flag (beginner
// band, floors x 0.75, high-skill and high-fatigue lifts removed); their structural findings are checked, their numbers
// (sides, minutes, hamstrings 17) are not, since the flag changes them.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DB,
  FIXTURE_ENTRIES,
  MAJORS,
  RULES,
  TAXONOMY,
  accepted,
  canonical,
  decisionsOf,
  deepFreeze,
  exercisesOf,
  findingsOf,
  findingsWith,
  fn,
  generate,
  makeDb,
  makeProfile,
  makeResolution,
  minutes,
  oracleWeekly,
  paramOf,
  rangeOf,
  rulesShuffled,
  rulesWith,
  scopeOf,
  scopedMuscles,
  shuffledKeys,
  taxonomyShuffled,
  weeklyOf,
  workingSetsOf,
  AS_OF,
  VERSIONS,
} from './generator-harness.test.mjs';

const P1 = { level: 'beginner', goals: ['mass'], days: 3, reliable: true, cap: 45, planType: 'full_body', count: 'auto', supersets: 'if_needed' };
const P2 = { level: 'intermediate', goals: ['mass', 'strength'], focus: { kind: 'performance', entryId: 'bench_bb' }, injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }], days: 4, planType: 'balanced', cap: 75, warmupSets: true };
const P3 = { level: 'advanced', goals: ['lean'], days: 5, planType: 'balanced', cap: 60, injuries: [{ region: 'knee', severity: 'moderate', tags: ['deep_knee_flexion'] }] };
/** Persona shapes for the order-independence tests: the golden personas plus a muscle focus with preferences and preferred supersets. */
const ORDER_PERSONAS = [
  P1,
  P2,
  P3,
  { level: 'intermediate', goals: ['mass'], days: 3, planType: 'balanced', cap: 30, equipment: { location: 'home_gym', items: ['dumbbells', 'flat_bench'] } },
  { level: 'intermediate', returning: true, goals: ['mass'], days: 2, planType: 'balanced', cap: 60, supersets: 'no' },
  {
    level: 'intermediate', goals: ['lean', 'strength'], days: 6, planType: 'push_pull_legs', cap: 50, supersets: 'preferred', count: 6,
    focus: { kind: 'muscle', muscles: ['biceps', 'traps'], preferEmphasis: [] }, loved: ['face_pull', 'curl_db'], disliked: ['lat_pulldown'],
    mustInclude: ['plank', 'ohp_db'], mustExclude: ['cable_crunch'], injuries: [{ region: 'elbow', severity: 'moderate', tags: [] }, { region: 'knee', severity: 'mild', tags: [] }],
  },
];
const withoutInputHash = (plan) => {
  const copy = structuredClone(plan);
  if (copy.generator) delete copy.generator.inputSha256;
  return copy;
};

describe('determinism (generator.md 2.0, 6.16; test list item 35; R-07-077)', () => {
  test('persona 1 gives byte-identical output on repeated runs', () => {
    const a = generate(P1, { db: DB }).plan;
    const b = generate(P1, { db: DB }).plan;
    assert.equal(canonical(a), canonical(b));
  });

  test('five seeded shuffles of the database and catalog order give the same output, for every persona shape', () => {
    for (const o of ORDER_PERSONAS) {
      const base = canonical(generate(o, { db: DB }).plan);
      for (const seed of [1, 2, 3, 4, 5]) {
        const db = makeDb(undefined, { seed });
        const resolution = makeResolution(db, { seed: seed + 100 });
        assert.equal(canonical(generate(o, { db, resolution }).plan), base, `${JSON.stringify(o)} seed ${seed}`);
      }
    }
  });

  test('the rules file with every object key in another order gives the same output (2.0: no reliance on object key order)', () => {
    for (const o of ORDER_PERSONAS) {
      const base = canonical(generate(o, { db: DB }).plan);
      for (const seed of [1, 2, 3]) {
        assert.equal(canonical(generate(o, { db: DB, rules: rulesShuffled(seed) }).plan), base, `${JSON.stringify(o)} rules key order seed ${seed}`);
      }
    }
  });

  test('the taxonomy, every database entry and the profile with their object keys in another order give the same output', () => {
    for (const o of [P1, P2, ORDER_PERSONAS.at(-1)]) {
      const base = canonical(generate(o, { db: DB }).plan);
      for (const seed of [11, 12]) {
        const db = makeDb(FIXTURE_ENTRIES.map((e, i) => shuffledKeys(e, seed * 100 + i)));
        const profile = shuffledKeys(makeProfile(o), seed);
        const taxonomy = taxonomyShuffled(seed);
        const out = generate({ profile }, { db, taxonomy, resolution: makeResolution(db) });
        assert.equal(canonical(out.plan), base, `${JSON.stringify(o)} key order seed ${seed}`);
      }
    }
  });

  test('a reversed equipment list gives the same plan', () => {
    const base = withoutInputHash(generate(P1, { db: DB }).plan);
    const reversed = makeProfile({ ...P1, raw: (p) => { p.equipment.items.reverse(); } });
    assert.equal(canonical(withoutInputHash(generate({ profile: reversed }, { db: DB }).plan)), canonical(base));
  });

  test('reordered preference, injury, focus and opt-out lists give the same plan (must-includes are placed in id order, 2.4 step 4)', () => {
    const o = ORDER_PERSONAS.at(-1);
    const base = withoutInputHash(generate(o, { db: DB }).plan);
    const reordered = makeProfile({
      ...o,
      optOuts: ['calves', 'rear_delts'],
      raw: (p) => {
        for (const list of [p.preferences.loved, p.preferences.disliked, p.preferences.mustInclude, p.preferences.mustExclude, p.injuries, p.focus.muscles, p.optOuts]) list.reverse();
      },
    });
    const plain = makeProfile({ ...o, optOuts: ['calves', 'rear_delts'] });
    assert.equal(canonical(withoutInputHash(generate({ profile: reordered }, { db: DB }).plan)), canonical(withoutInputHash(generate({ profile: plain }, { db: DB }).plan)));
    assert.ok(base.sessions.length > 0);
  });

  test('the generator is pure: deep-frozen inputs are read, never written, and give the same output', () => {
    const profile = makeProfile(P1);
    const db = makeDb();
    const resolution = makeResolution(db);
    const input = fn('buildGeneratorInput')({ profile, asOf: AS_OF, resolution, history: null, versions: VERSIONS });
    const plain = canonical(fn('generatePlan')(structuredClone(input), db, RULES, TAXONOMY));
    const frozenDb = makeDb();
    for (const e of frozenDb.entries.values()) deepFreeze(e);
    const frozen = fn('generatePlan')(deepFreeze(structuredClone(input)), frozenDb, RULES, TAXONOMY);
    assert.equal(canonical(frozen), plain);
  });
});

describe('golden personas under a growing cap: no new decision for the same count (test list item 37)', () => {
  const personas = [
    P1,
    { level: 'intermediate', goals: ['mass', 'strength'], focus: { kind: 'performance', entryId: 'bench_bb' }, injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }], days: 4, planType: 'balanced', cap: 75, warmupSets: true },
    { level: 'advanced', goals: ['lean'], days: 5, planType: 'balanced', cap: 60, injuries: [{ region: 'knee', severity: 'moderate', tags: ['deep_knee_flexion'] }] },
    // Persona 4 at 36 minutes, its 30 plus the 6 that the routine note's ramp sets take in each of its full-body sessions
    // (D-062): at 30 the anchors alone no longer fit, and an infeasible base has only CAP_TOO_SHORT to compare.
    { level: 'intermediate', goals: ['mass'], days: 3, planType: 'balanced', cap: 36, equipment: { location: 'home_gym', items: ['dumbbells', 'flat_bench'] } },
    { level: 'intermediate', returning: true, goals: ['mass'], days: 2, planType: 'balanced', cap: 60, supersets: 'no' },
  ];
  const decisionKeys = (plan) => new Set(decisionsOf(plan).map((f) => `${f.code}:${canonical(scopeOf(f))}`));
  for (const o of personas) {
    test(JSON.stringify(o), () => {
      const base = decisionKeys(generate(o).plan);
      for (const step of [5, 10, 15]) {
        const more = decisionKeys(generate({ ...o, cap: o.cap + step }).plan);
        for (const k of more) assert.ok(base.has(k), `cap ${o.cap + step} adds ${k}`);
      }
    });
  }
});

describe('the full-body rule (generator.md 2.4; DESIGN.md 8.8; test list items 26 and 44)', () => {
  test('a skipped session in any position leaves every major trained within the next two (every pair covered, wrap-around included)', () => {
    for (const days of [2, 3, 4, 5]) {
      const { plan } = generate({ level: 'beginner', goals: ['mass'], days, planType: 'full_body', cap: 90 });
      const counted = oracleWeekly(plan);
      const keys = plan.sessions.map((s) => s.key);
      for (const m of MAJORS) {
        const trained = new Set(counted.muscles[m]?.trainedIn ?? []);
        for (let skip = 0; skip < keys.length; skip += 1) {
          const next = [keys[(skip + 1) % keys.length], keys[(skip + 2) % keys.length]];
          assert.ok(next.some((k) => trained.has(k)), `${days} days, ${m}: skipping ${keys[skip]} leaves ${next}`);
        }
      }
      assert.deepEqual(plan.weekly.coverageGaps, [], `${days} days`);
    }
  });

  test('a balanced plan on an unreliable schedule is full body: the same every-pair structure as full_body (smallest 7 on 4 days)', () => {
    const balanced = generate({ level: 'beginner', goals: ['mass'], days: 4, reliable: false, planType: 'balanced', cap: 90 }).plan;
    const fullBody = generate({ level: 'beginner', goals: ['mass'], days: 4, reliable: true, planType: 'full_body', cap: 90 }).plan;
    assert.deepEqual(balanced.split.kinds, ['FB', 'FB', 'FB', 'FB']);
    assert.equal(balanced.exerciseCount.smallestCount, 7);
    assert.equal(balanced.exerciseCount.smallestCount, fullBody.exerciseCount.smallestCount);
  });

  test('an upper/lower plan is never checked for the full-body rule (no PATTERN_WAIVED for missing lower slots in U sessions)', () => {
    const plan = generate({ level: 'intermediate', goals: ['mass'], days: 4, planType: 'upper_lower', cap: 60 }).plan;
    assert.equal(findingsOf(plan, 'PATTERN_WAIVED').length, 0);
    assert.equal(findingsOf(plan, 'COVERAGE_GAP').length, 0);
  });
});

describe('generator.md 6.10: balance steering and the waiver (test list item 12)', () => {
  // Stage 6 P8-F01: the push-up and the glute bridge are reps_only, so their sets are timed at the middle of their shown
  // ranges ([lo, 15]), and one set fewer of each fits the 45 minutes than at their base ranges (14 and 14 before).
  test('bodyweight only, intermediate, full body, 3 days, 45 min: sides 13, 0, 0, 13; knee and pull waived as decisions; both checks out of tolerance', () => {
    const { plan } = generate({ level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 45, equipment: { location: 'home_gym', items: [] } });
    assert.deepEqual(plan.weekly.sides, { push: 13, pull: 0, knee: 0, hip: 13 });
    for (const key of ['A', 'B', 'C']) {
      for (const anchor of ['knee', 'pull']) {
        const f = findingsWith(plan, 'PATTERN_WAIVED', { session: key, anchor });
        assert.equal(f.length, 1, `${key} ${anchor}`);
        assert.equal(f[0].severity, 'decision');
        assert.equal(paramOf(f[0], 'reason'), 'no_exercise');
        assert.deepEqual(scopeOf(f[0]), { session: key, anchor });
      }
    }
    for (const check of ['pushPull', 'kneeHip']) {
      const f = findingsWith(plan, 'BALANCE_OUT_OF_TOLERANCE', { check });
      assert.equal(f.length, 1, check);
      assert.equal(f[0].severity, 'decision');
      assert.equal(paramOf(f[0], 'cause'), 'no_exercise');
      assert.deepEqual(scopeOf(f[0]), { check });
    }
    assert.equal(plan.status, 'needsDecision');
  });

  test('the same bodyweight run comes out in straight sets: decisions no time mode can change do not stop mode 0 from winning at once (2.9 step 5; DESIGN.md 16.4 #24 (a), (g))', () => {
    // PATTERN_WAIVED and BALANCE_OUT_OF_TOLERANCE with no pool entry on the deficient side are left out of the mode
    // score, so mode 0, which meets every floor, wins: §6 "supersets only when time is short". The push-up anchor
    // trains chest in every session, so chest is not MUSCLE_NOT_SCHEDULED although no other chest candidate is left.
    const { plan } = generate({ level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 45, equipment: { location: 'home_gym', items: [] } });
    assert.equal(plan.budget.timeMode, 0);
    for (const s of plan.sessions) for (const x of s.exercises) assert.equal(x.supersetGroup, null, `${s.key} ${x.entryId}`);
    assert.equal(findingsOf(plan, 'SUPERSETS_USED').length, 0);
    assert.deepEqual(findingsOf(plan, 'MUSCLE_NOT_SCHEDULED'), []);
    assert.deepEqual([...weeklyOf(plan, 'chest').trainedIn].sort(), ['A', 'B', 'C']);
  });

  test('severe knee aggravated by lunges, upper/lower 4 days: knee waived in B and D (trade-off, injury), quads excused, knee/hip waived', () => {
    const { plan } = generate({ level: 'intermediate', goals: ['mass'], days: 4, planType: 'balanced', cap: 60, injuries: [{ region: 'knee', severity: 'severe', tags: ['lunge'] }] });
    assert.deepEqual(plan.split.kinds, ['U', 'L', 'U', 'L']);
    assert.deepEqual(findingsOf(plan, 'PATTERN_WAIVED').map((f) => `${scopeOf(f).session}:${scopeOf(f).anchor}`).sort(), ['B:knee', 'D:knee']);
    for (const f of findingsOf(plan, 'PATTERN_WAIVED')) {
      assert.equal(f.severity, 'tradeoff');
      assert.equal(paramOf(f, 'reason'), 'injury');
    }
    assert.deepEqual(scopedMuscles(plan, 'MUSCLE_EXCUSED'), ['quads']);
    assert.equal(plan.weekly.sides.knee, 0);
    assert.ok(plan.weekly.sides.hip > 0, 'the healthy side is kept');
    assert.equal(plan.weekly.balance.kneeHip, 'waived');
    const waived = findingsWith(plan, 'BALANCE_WAIVED', { check: 'kneeHip' });
    assert.equal(waived.length, 1);
    assert.equal(waived[0].severity, 'tradeoff');
    for (const m of ['hamstrings', 'glutes']) {
      const w = weeklyOf(plan, m);
      assert.ok(w.sets >= w.floor, `${m}: the healthy side is not cut to match (${w.sets} >= ${w.floor})`);
    }
  });

  test('the same knee, beginner, full body, 3 days, 45 min: knee waived in A, B and C (trade-off, both patterns restricted)', () => {
    const { plan } = generate({ level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 45, injuries: [{ region: 'knee', severity: 'severe', tags: ['lunge'] }] });
    assert.deepEqual(findingsOf(plan, 'PATTERN_WAIVED').map((f) => `${scopeOf(f).session}:${scopeOf(f).anchor}`).sort(), ['A:knee', 'B:knee', 'C:knee']);
    for (const f of findingsOf(plan, 'PATTERN_WAIVED')) assert.equal(f.severity, 'tradeoff');
    assert.equal(plan.weekly.sides.knee, 0);
    assert.equal(plan.weekly.balance.kneeHip, 'waived');
    assert.equal(findingsWith(plan, 'BALANCE_OUT_OF_TOLERANCE', { check: 'kneeHip' }).length, 0);
  });
});

describe('accepted decisions match the whole scope (test list item 40; COR-11)', () => {
  const bodyweight = { level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 45, equipment: { location: 'home_gym', items: [] } };

  test('accepting PATTERN_WAIVED for B\'s knee anchor leaves B\'s pull anchor and A\'s knee anchor unaccepted', () => {
    const { plan } = generate({ ...bodyweight, acceptedDecisions: [accepted('PATTERN_WAIVED', { session: 'B', anchor: 'knee' })] });
    assert.equal(findingsWith(plan, 'PATTERN_WAIVED', { session: 'B', anchor: 'knee' })[0].accepted, true);
    assert.equal(findingsWith(plan, 'PATTERN_WAIVED', { session: 'B', anchor: 'pull' })[0].accepted, false);
    assert.equal(findingsWith(plan, 'PATTERN_WAIVED', { session: 'A', anchor: 'knee' })[0].accepted, false);
    assert.equal(plan.status, 'needsDecision');
  });

  test('accepting BALANCE_OUT_OF_TOLERANCE for pushPull leaves kneeHip unaccepted', () => {
    const { plan } = generate({ ...bodyweight, acceptedDecisions: [accepted('BALANCE_OUT_OF_TOLERANCE', { check: 'pushPull' })] });
    assert.equal(findingsWith(plan, 'BALANCE_OUT_OF_TOLERANCE', { check: 'pushPull' })[0].accepted, true);
    assert.equal(findingsWith(plan, 'BALANCE_OUT_OF_TOLERANCE', { check: 'kneeHip' })[0].accepted, false);
  });

  test('accepting one MUST_INCLUDE_UNAVAILABLE leaves the other unaccepted', () => {
    const o = { level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 60, injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }], mustInclude: ['ohp_bb', 'ohp_db'] };
    const { plan } = generate({ ...o, acceptedDecisions: [accepted('MUST_INCLUDE_UNAVAILABLE', { entryId: 'ohp_bb' })] });
    assert.equal(findingsWith(plan, 'MUST_INCLUDE_UNAVAILABLE', { entryId: 'ohp_bb' })[0].accepted, true);
    assert.equal(findingsWith(plan, 'MUST_INCLUDE_UNAVAILABLE', { entryId: 'ohp_db' })[0].accepted, false);
  });

  test('a decision accepted with a different scope relaxes nothing (biceps accepted, triceps still open)', () => {
    const { plan } = generate({ ...P1, acceptedDecisions: [accepted('VOLUME_BELOW_FLOOR', { muscle: 'biceps' }), accepted('VOLUME_BELOW_FLOOR', { muscle: 'chest' })] });
    assert.equal(findingsWith(plan, 'VOLUME_BELOW_FLOOR', { muscle: 'triceps' })[0].accepted, false);
    assert.equal(plan.status, 'needsDecision');
  });
});

describe('the never-zero guard on "keep N" (generator.md 2.6; test list item 41)', () => {
  test('no option of 6.12 (agreed count 3) leaves a checked major at zero when re-run as the user would accept it', () => {
    const { plan } = generate({ ...P1, count: 3 });
    assert.ok((plan.options ?? []).length > 0, 'options are priced');
    for (const option of plan.options) {
      const profile = makeProfile({ ...P1, count: 3, raw: (p) => Object.assign(p, structuredClone(option.change)) });
      const rerun = generate({ profile }).plan;
      for (const m of MAJORS) {
        if (profile.excludedMuscles.includes(m)) continue;
        const w = weeklyOf(rerun, m);
        if (w.class === 'excluded' || w.class === 'excused') continue;
        assert.ok(w.sets > 0, `${JSON.stringify(option.change)}: ${m} at zero`);
      }
    }
  });

  test('keeping 4 without excluding calves and abs never zeroes them: the guard stops the removal above 4', () => {
    const { plan } = generate({ ...P1, count: 4, acceptedDecisions: [accepted('COUNT_TOO_SMALL', {}, 'keep')] });
    for (const m of ['calves', 'abs']) assert.ok(weeklyOf(plan, m).sets > 0, m);
    assert.ok(plan.sessions.some((s) => s.exercises.length > 4), 'some session keeps more than 4');
  });
});

describe('conservative volume and lifestyle (DESIGN.md 8.12; test list item 43)', () => {
  const strength = { level: 'intermediate', goals: ['strength'], days: 3, planType: 'full_body', cap: 90 };
  const mainSets = (plan) => exercisesOf(plan).filter((x) => x.scheme === 'top_backoff' && ['squat_bb', 'bench_bb', 'ohp_bb', 'deadlift_bb'].includes(x.entryId)).map(workingSetsOf);
  const weeklyTotal = (plan) => MAJORS.reduce((t, m) => t + weeklyOf(plan, m).sets, 0);

  test('a strength-only profile with a physical job gets one main set fewer (3, not 4)', () => {
    const plain = generate(strength).plan;
    const flagged = generate({ ...strength, lifestyle: { physicalJob: true } }).plan;
    assert.ok(mainSets(plain).length > 0 && mainSets(plain).every((n) => n === 4));
    assert.ok(mainSets(flagged).length > 0 && mainSets(flagged).every((n) => n === 3));
  });

  test('a strength-only profile with a medical reason gets fewer main sets and fewer weekly sets (floors x 0.75 on the beginner band)', () => {
    const plain = generate(strength).plan;
    const flagged = generate({ ...strength, screen: { advisedToLimit: true } }).plan;
    // Stage 6 P6-01 (8.12 medicalPrescription): the flagged main lifts are moderate straight sets, never top sets, so
    // they are read by entry here; their count is still sets.main less one.
    const mainLifts = exercisesOf(flagged).filter((x) => ['squat_bb', 'bench_bb', 'ohp_bb', 'deadlift_bb'].includes(x.entryId));
    assert.ok(mainLifts.length > 0 && mainLifts.every((x) => x.scheme !== 'top_backoff' && workingSetsOf(x) === 3));
    assert.ok(weeklyTotal(flagged) < weeklyTotal(plain), `${weeklyTotal(flagged)} < ${weeklyTotal(plain)}`);
  });

  test('returning alone keeps sets.main (every reason except returning alone lowers it)', () => {
    assert.ok(mainSets(generate({ ...strength, returning: true }).plan).every((n) => n === 4));
  });

  test('a medical reason uses the beginner band with every floor x 0.75: floor 4.5, target 4.5 (anchor 0), ceiling 10', () => {
    const { plan } = generate({ level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 60, screen: { heartCondition: true } });
    for (const m of MAJORS) {
      const w = weeklyOf(plan, m);
      if (w.class === 'excused') continue;
      assert.deepEqual([w.floor, w.target, w.ceiling], [4.5, 4.5, 10], m);
    }
  });

  test('high lower-body cardio keeps quads, hamstrings, glutes and calves at the floor; other muscles keep the mass anchor', () => {
    const { plan } = generate({ level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 60, lifestyle: { cardio: 'high_lower_body' } });
    for (const m of ['quads', 'hamstrings', 'glutes', 'calves']) assert.equal(weeklyOf(plan, m).target, weeklyOf(plan, m).floor, m);
    assert.equal(weeklyOf(plan, 'chest').target, 15);
  });
});

describe('a medical reason keeps every slot moderate (DESIGN.md 8.12 medicalPrescription; Stage 6 P6-01)', () => {
  // BRIEF §10: a flagged screen or injury answers mean "keep the plan conservative". Every medical reason (health
  // flag, pregnancy, recent surgery, minor, older beginner) takes no top set, no 5-rep linear work, ranges from the
  // low end of rx.doubleCompound.beginner (8) up, and at least effort.healthMinRir (2) in reserve on every set.
  const FLOOR = RULES.get('rx.doubleCompound').beginner[0];
  const MIN_RIR = RULES.get('effort.healthMinRir');
  const trained = { level: 'intermediate', goals: ['strength', 'mass'], days: 3, planType: 'full_body', cap: 90 };
  const novice = { level: 'beginner', goals: ['strength'], days: 3, planType: 'full_body', cap: 90 };
  const CASES = [
    ['health_flag', { screen: { heartCondition: true } }],
    ['pregnancy', { screen: { pregnancy: true } }],
    ['recent_surgery', { screen: { recentSurgery: true } }],
    ['minor', { ageYears: 16 }],
    ['older_beginner', { ageYears: 70, returning: true }],
  ];
  const repRanges = (x) => x.sets.filter((s) => s.type !== 'warmup' && s.repRange).map((s) => rangeOf(s.repRange));
  function moderate(plan, label) {
    const xs = exercisesOf(plan);
    assert.ok(xs.length > 0, `${label}: exercises`);
    for (const x of xs) {
      const at = `${label} ${x.key} ${x.entryId}`;
      assert.notEqual(x.scheme, 'top_backoff', `${at}: no top set`);
      for (const [lo] of repRanges(x)) assert.ok(lo >= FLOOR, `${at}: a range from ${lo}, below ${FLOOR}`);
      if (x.rir) assert.ok(rangeOf(x.rir)[0] >= MIN_RIR, `${at}: RIR ${rangeOf(x.rir)}`);
    }
  }

  test('control: without a medical reason the trained strength lifter gets top sets and the novice 5-rep linear lifts', () => {
    assert.ok(exercisesOf(generate(trained).plan).some((x) => x.scheme === 'top_backoff'));
    assert.ok(exercisesOf(generate(novice).plan).some((x) => x.scheme === 'linear' && rangeOf(x.repRange)[0] === RULES.get('rx.linear').repsStrength));
  });

  for (const [reason, o] of CASES) {
    test(`${reason}: an intermediate strength lifter gets moderate straight sets, never a top set`, () => {
      const { plan, profile } = generate({ ...trained, ...o });
      assert.ok(profile.conservative.reasons.includes(reason), `the profile derives ${reason}`);
      moderate(plan, reason);
      const mains = exercisesOf(plan).filter((x) => DB.entries.get(x.entryId).role === 'main');
      assert.ok(mains.every((x) => x.scheme === 'double'), `${reason}: main lifts progress by double progression`);
    });

    test(`${reason}: a heavy performance-focus exposure is prescribed moderately too`, () => {
      const { plan } = generate({ ...trained, ...o, focus: { kind: 'performance', entryId: 'bench_bb' } });
      moderate(plan, `${reason} focus`);
    });
  }

  test('older beginner and minor beginners: main lifts stay linear at rx.linear.repsOther, never 5s', () => {
    for (const o of [{ ageYears: 70 }, { ageYears: 15 }]) {
      const { plan, profile } = generate({ ...novice, ...o });
      assert.ok(profile.conservative.reasons.some((r) => r === 'older_beginner' || r === 'minor'));
      moderate(plan, JSON.stringify(o));
      const linear = exercisesOf(plan).filter((x) => x.scheme === 'linear');
      assert.ok(linear.length > 0 && linear.every((x) => rangeOf(x.repRange)[0] === RULES.get('rx.linear').repsOther), JSON.stringify(o));
    }
  });

  test('medicalRange: a range below the floor moves up within the entry cap; a range at or above it is kept', () => {
    const medicalRange = fn('medicalRange');
    assert.deepEqual(medicalRange([8, 12], 8, 15, false), [8, 12]);
    assert.deepEqual(medicalRange([10, 15], 8, 15, false), [10, 15]);
    assert.deepEqual(medicalRange([6, 10], 8, 15, false), [8, 12], 'keeps its width');
    assert.deepEqual(medicalRange([5, 8], 8, 10, false), [8, 10], 'the cap shortens it');
    assert.deepEqual(medicalRange([5, 8], 8, 9, false), [8, 9], 'at least two counts');
    assert.deepEqual(medicalRange([3, 6], 8, 8, false), [7, 8], 'a cap at the floor gives its two highest counts');
    assert.deepEqual(medicalRange([5, 5], 8, 15, true), [8, 8], 'linear stays fixed reps at the floor');
    assert.deepEqual(medicalRange([5, 5], 8, 6, true), [6, 6], 'or at a cap below it');
  });
});

describe('high lower-body cardio caps class-normal leg muscles only, each with CARDIO_LIMITED (generator.md 2.1 step 3; test list item 43; DESIGN.md 8.1 change 84)', () => {
  // Intermediate band 10-20, goal mass (anchor 0.5): a class-normal leg muscle's target 15 falls to the floor 10
  // (volume.cardioLowerBodyPosition 0), and each such muscle carries the tradeoff CARDIO_LIMITED {muscle}.
  const LEGS = ['quads', 'hamstrings', 'glutes', 'calves'];
  const base = { level: 'intermediate', days: 3, planType: 'full_body', cap: 60, lifestyle: { cardio: 'high_lower_body' } };
  const limited = (plan) => findingsOf(plan, 'CARDIO_LIMITED').map((f) => scopeOf(f).muscle).sort();
  const targets = (plan) => Object.fromEntries(LEGS.map((m) => [m, [weeklyOf(plan, m).target, weeklyOf(plan, m).class]]));

  test('mass: the four leg muscles at their floor, each CARDIO_LIMITED {muscle} (tradeoff); no finding without the cardio answer', () => {
    const { plan } = generate({ ...base, goals: ['mass'] });
    assert.deepEqual(limited(plan), ['calves', 'glutes', 'hamstrings', 'quads']);
    for (const f of findingsOf(plan, 'CARDIO_LIMITED')) {
      assert.equal(f.severity, 'tradeoff');
      assert.deepEqual(Object.keys(scopeOf(f)), ['muscle']);
    }
    const plain = generate({ ...base, goals: ['mass'], lifestyle: {} }).plan;
    assert.deepEqual(limited(plain), []);
    for (const m of LEGS) assert.equal(weeklyOf(plain, m).target, 15, m);
  });

  test('strength only: the anchor is already 0, so the cap lowers no target and nothing is reported', () => {
    const { plan } = generate({ ...base, goals: ['strength'] });
    assert.deepEqual(limited(plan), []);
    for (const m of LEGS) assert.equal(weeklyOf(plan, m).target, 10, m);
  });

  test('a glutes muscle focus keeps its focus position (target 20); the other leg muscles are maintenance, not normal, so nothing is capped or reported', () => {
    const { plan } = generate({ ...base, goals: ['mass'], focus: { kind: 'muscle', muscles: ['glutes'], preferEmphasis: [] } });
    assert.deepEqual(targets(plan), { quads: [10, 'maintenance'], hamstrings: [10, 'maintenance'], glutes: [20, 'focus'], calves: [10, 'maintenance'] });
    assert.deepEqual(limited(plan), []);
  });

  test('a squat performance focus keeps the prime position of its primary (quads 17.5) and the assist position of its assistance muscle (glutes 15); only hamstrings and calves are capped', () => {
    // squat_bb's database assistance list is empty in the Appendix A fixture; this copy lists glutes as its assistance
    // muscle, so perfAssist (0.5) applies to it: max(0.5, 0.5) = 0.5 -> 15. Quads: max(0.5, perfPrime 0.75) -> 17.5.
    const db = makeDb(FIXTURE_ENTRIES.map((e) => (e.id === 'squat_bb' ? { ...structuredClone(e), assistance: ['glutes'] } : e)));
    const { plan } = generate({ ...base, goals: ['mass'], focus: { kind: 'performance', entryId: 'squat_bb' } }, { db });
    assert.deepEqual(targets(plan), { quads: [17.5, 'focus'], hamstrings: [10, 'normal'], glutes: [15, 'assist'], calves: [10, 'normal'] });
    assert.deepEqual(limited(plan), ['calves', 'hamstrings']);
  });
});

describe('options are priced by one re-run each with the changed input (generator.md 2.12; DESIGN.md 5.3, C5)', () => {
  /** The profile the user would hold after picking the option: its change's whole fields replace the stored ones. */
  const picked = (profile, change) => {
    const p = structuredClone(profile);
    Object.assign(p, structuredClone(change));
    return p;
  };
  const priced = (option, rerun) => [option.status, option.minutes];
  const ran = (plan) => [plan.status, plan.sessions.map((s) => minutes(s.estimatedSec))];
  const cases = [
    ['persona 1', P1],
    ['persona 1, agreed count 3', { ...P1, count: 3 }],
    ['persona 1, supersets declined', { ...P1, supersets: 'no' }],
    // Persona 2 is ok at 75 minutes since Stage 6 P8-F02 (no options), and at 72 since Stage 7 R-06-047 (its focus room
    // is made where it costs no floor), and at 66 since the Stage 7 final round (R-06-047: its practice is limited to the
    // heavy exposure where more would take a floor the plan without the focus meets); at 64 it needs a decision.
    ['persona 2 at 64 minutes', { ...P2, cap: 64 }],
  ];

  for (const [name, o] of cases) {
    test(`${name}: every option's status and minutes are those of the plan its change produces`, () => {
      const out = generate(o);
      assert.ok((out.plan.options ?? []).length > 0, 'options are priced when the status is not ok');
      for (const option of out.plan.options) {
        const rerun = generate({ profile: picked(out.profile, option.change) }).plan;
        assert.deepEqual(priced(option, rerun), ran(rerun), `${option.label}: ${JSON.stringify(option.change)}`);
        assert.deepEqual([...option.decisions].sort(), [...rerun.validation.blocking].sort(), `${option.label}: decisions lists the re-run's blocking findings`);
      }
    });
  }

  test('with an accepted CAP_OVERRIDE, a cap option prices its own cap: its change drops the override, and the re-run of that change gives its numbers', () => {
    // Persona 1 at 45 minutes with a recorded cap override of 50 (budget 2,820 s). C5: an option that sets sessionCapMin
    // drops the CAP_OVERRIDE (5.3: the change holds the whole acceptedDecisions field without it), so each cap option is
    // priced at the minutes it names, not at the override.
    const override = { code: 'CAP_OVERRIDE', scope: {}, choice: 'accept', value: 50, at: '2026-11-24' };
    const out = generate({ ...P1, acceptedDecisions: [override] });
    assert.equal(out.plan.budget.budgetSec, (50 - 3) * 60);
    const capOptions = (out.plan.options ?? []).filter((x) => typeof x.change?.sessionCapMin === 'number');
    assert.ok(capOptions.length > 0, `cap options are offered; options were ${JSON.stringify((out.plan.options ?? []).map((x) => x.change))}`);
    const budgets = new Set();
    for (const option of capOptions) {
      assert.ok(Array.isArray(option.change.acceptedDecisions), `${option.label}: the change carries acceptedDecisions without the override`);
      assert.equal(option.change.acceptedDecisions.some((d) => d.code === 'CAP_OVERRIDE'), false, option.label);
      const rerun = generate({ profile: picked(out.profile, option.change) }).plan;
      assert.equal(rerun.budget.budgetSec, (option.change.sessionCapMin - Math.max(3, Math.ceil(0.05 * option.change.sessionCapMin))) * 60, `${option.label}: the re-run runs at the option's cap`);
      assert.deepEqual(priced(option, rerun), ran(rerun), option.label);
      budgets.add(rerun.budget.budgetSec);
    }
    assert.equal(budgets.size, new Set(capOptions.map((x) => x.change.sessionCapMin)).size, 'each cap is priced at its own budget');
  });
});

describe('generator.md 6.1: targets per muscle (floor / target / ceiling in sets)', () => {
  const band = (o, m) => {
    const w = weeklyOf(generate({ days: 3, planType: 'full_body', cap: 90, ...o }).plan, m);
    return [w.floor, w.target, w.ceiling, w.class];
  };
  test('beginner chest normal 6 / 8 / 10', () => assert.deepEqual(band({ level: 'beginner' }, 'chest'), [6, 8, 10, 'normal']));
  test('intermediate chest normal 10 / 15 / 20', () => assert.deepEqual(band({ level: 'intermediate' }, 'chest'), [10, 15, 20, 'normal']));
  test('intermediate, mass + strength, focus biceps and triceps: focus 10 / 20 / 20, chest maintenance 10 / 10 / 20', () => {
    const o = { level: 'intermediate', goals: ['mass', 'strength'], focus: { kind: 'muscle', muscles: ['biceps', 'triceps'], preferEmphasis: [] } };
    assert.deepEqual(band(o, 'biceps'), [10, 20, 20, 'focus']);
    assert.deepEqual(band(o, 'triceps'), [10, 20, 20, 'focus']);
    assert.deepEqual(band(o, 'chest'), [10, 10, 20, 'maintenance']);
  });
  test('intermediate, lean, focus glutes: glutes focus 10 / 17.5 / 20; quads maintenance 10 / 10 / 20', () => {
    const o = { level: 'intermediate', goals: ['lean'], focus: { kind: 'muscle', muscles: ['glutes'], preferEmphasis: [] } };
    assert.deepEqual(band(o, 'glutes'), [10, 17.5, 20, 'focus']);
    assert.deepEqual(band(o, 'quads'), [10, 10, 20, 'maintenance']);
  });
  test('intermediate, strength only: quads normal 10 / 10 / 20 (anchor 0)', () => assert.deepEqual(band({ level: 'intermediate', goals: ['strength'] }, 'quads'), [10, 10, 20, 'normal']));
  test('advanced, mass + strength, performance focus bench: chest focus 10 / 17.5 / 20, triceps assist 10 / 15 / 20, lats normal 10 / 15 / 20', () => {
    const o = { level: 'advanced', goals: ['mass', 'strength'], focus: { kind: 'performance', entryId: 'bench_bb' } };
    assert.deepEqual(band(o, 'chest'), [10, 17.5, 20, 'focus']);
    assert.deepEqual(band(o, 'triceps'), [10, 15, 20, 'assist']);
    assert.deepEqual(band(o, 'lats'), [10, 15, 20, 'normal']);
  });
  test('returning intermediate, mass: chest normal 6 / 6 / 10 (beginner band, anchor 0)', () =>
    assert.deepEqual(band({ level: 'intermediate', returning: true }, 'chest'), [6, 6, 10, 'normal']));
  test('intermediate, lean + mass: chest 10 / 12.5 / 20 (lean binds)', () => assert.deepEqual(band({ level: 'intermediate', goals: ['lean', 'mass'] }, 'chest'), [10, 12.5, 20, 'normal']));
  test('beginner, lean: chest 6 / 7 / 10', () => assert.deepEqual(band({ level: 'beginner', goals: ['lean'] }, 'chest'), [6, 7, 10, 'normal']));
  test('intermediate, calves opted out: class excluded, never "at zero", no band finding', () => {
    const { plan } = generate({ level: 'intermediate', days: 3, planType: 'full_body', cap: 90, optOuts: ['calves'] });
    assert.equal(weeklyOf(plan, 'calves').class, 'excluded');
    assert.deepEqual(['floor', 'target', 'ceiling'].map((k) => weeklyOf(plan, 'calves')[k]), [null, null, null], 'DESIGN.md 5.3: an excluded muscle has no band');
    assert.deepEqual([weeklyOf(plan, 'front_delts').class, weeklyOf(plan, 'front_delts').floor, weeklyOf(plan, 'front_delts').ceiling], ['minor', null, null], 'a minor muscle no focus promotes: no band');
    for (const code of ['VOLUME_BELOW_FLOOR', 'VOLUME_BELOW_TARGET', 'VOLUME_ABOVE_CEILING', 'FREQUENCY_ONCE', 'COVERAGE_GAP', 'MUSCLE_ZERO']) {
      assert.equal(findingsWith(plan, code, { muscle: 'calves' }).length, 0, code);
    }
    assert.equal(findingsWith(plan, 'NEGLECTED_MISSING', { group: 'calves' }).length, 0);
  });
});

describe('a rules value changes the output without a code change (test list item 34; R-06-003)', () => {
  test('a beginner band of 8-12 moves every beginner floor to 8', () => {
    const rules = rulesWith({ 'volume.bands': { beginner: [8, 12], intermediate: [10, 20], advanced: [10, 20] } });
    const { plan } = generate(P1, { rules });
    for (const m of MAJORS) assert.equal(weeklyOf(plan, m).floor, 8, m);
  });

  test('a longer general warm-up adds exactly its difference to every session estimate when nothing else changes', () => {
    const o = { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 120 };
    const base = generate(o).plan;
    const longer = generate(o, { rules: rulesWith({ 'time.generalWarmupSec': 360 }) }).plan;
    assert.deepEqual(longer.sessions.map((s) => s.estimatedSec - 60), base.sessions.map((s) => s.estimatedSec));
  });
});

describe('neglected areas (test list item 29; R-06-041 to R-06-046)', () => {
  test('every neglected area gets direct work unless opted out; an opt-out removes direct calf work', () => {
    const { plan } = generate({ level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 60 });
    for (const m of ['rear_delts', 'upper_back', 'hamstrings', 'calves', 'abs']) assert.ok(weeklyOf(plan, m).direct >= 2, m);
    assert.deepEqual(plan.weekly.neglectedMissing, []);
    const opted = generate({ level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 60, optOuts: ['calves'] }).plan;
    assert.equal(weeklyOf(opted, 'calves').direct, 0);
    assert.equal(findingsOf(opted, 'NEGLECTED_MISSING').length, 0);
  });
});
