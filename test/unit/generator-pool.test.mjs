// The candidate pool G1 (generator.md 2.2, 6.2, test list items 2, 31 and 38; DESIGN.md 4.11 buildPool, 8.10, 8.11):
// first failing reason per entry, cautions and extra reserve on kept entries, excused muscles, restricted and empty
// balance sides, must-include and must-exclude, a consented custom exercise (DESIGN.md 4.11 buildPool, C1) and a
// must-include the database lacks (16.4 #26). Mostly read through generatePlan's `removed` list and its exercises
// (generator.md 4.2); buildPool is also called directly with the validator's context (its `ctx` is not specified:
// read as {profile, db, rules, taxonomy, resolution}, what validatePlan holds, since the validator recomputes the pool).
//
// DESIGN.md 8.12 makes a severe injury raise the health flag, which the generator.md 6.2 row "shoulder, severe" predates:
// that row is checked for its injury reasons, and the health removals 8.12 adds are named explicitly.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { indexTaxonomy, inventoryOf as loadInventoryOf } from '../../engine/db/load.mjs';
import {
  DB,
  FIXTURE_ENTRIES,
  RULES,
  TAXONOMY,
  accepted,
  compareIds,
  entriesWith,
  exercisesOf,
  findingsOf,
  findingsWith,
  fn,
  generate,
  generateShipped,
  makeDb,
  makeProfile,
  makeResolution,
  paramOf,
  poolReasons,
  rangeOf,
  scopeOf,
  toyEntry,
  weeklyOf,
} from './generator-harness.test.mjs';

const ALL_IDS = FIXTURE_ENTRIES.map((e) => e.id).sort(compareIds);
const removedMap = (plan) => Object.fromEntries(plan.removed.map((r) => [r.entryId, r.reason]));
const usedIds = (plan) => new Set(exercisesOf(plan).map((x) => x.entryId));
const INTERMEDIATE = { level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 60 };

describe('generator.md 6.2: the pool, read through generatePlan', () => {
  test('moderate shoulder aggravated by overhead pressing: both overhead presses go (injury_pattern), the barbell bench stays', () => {
    const { plan } = generate({ ...INTERMEDIATE, injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }] });
    assert.deepEqual(removedMap(plan), { ohp_bb: 'injury_pattern', ohp_db: 'injury_pattern' });
  });

  test('the same shoulder, severe: the bench and the pull-up also go (injury_stress 2 > 1); 8.12 health removals are the fatigue-3 and skill-3 lifts', () => {
    const { plan } = generate({ ...INTERMEDIATE, injuries: [{ region: 'shoulder', severity: 'severe', tags: ['overhead_press'] }] });
    assert.deepEqual(removedMap(plan), {
      ohp_bb: 'injury_pattern',
      ohp_db: 'injury_pattern',
      bench_bb: 'injury_stress',
      pull_up: 'injury_stress',
      deadlift_bb: 'health',
      rdl_bb: 'health',
      squat_bb: 'health',
    });
  });

  test('moderate knee aggravated by deep knee flexion: five entries go; the reverse lunge, leg extension and both leg curls stay', () => {
    const { plan } = generate({ ...INTERMEDIATE, injuries: [{ region: 'knee', severity: 'moderate', tags: ['deep_knee_flexion'] }] });
    assert.deepEqual(removedMap(plan), {
      bss_db: 'injury_pattern',
      goblet_squat: 'injury_pattern',
      hack_squat: 'injury_pattern',
      leg_press: 'injury_pattern',
      squat_bb: 'injury_pattern',
    });
  });

  test('mild knee with no tags removes nothing (mild allows stress 3)', () => {
    const { plan } = generate({ ...INTERMEDIATE, injuries: [{ region: 'knee', severity: 'mild' }] });
    assert.deepEqual(plan.removed, []);
  });

  test('a beginner loses the deadlift (beginner_skill); a must-include keeps it with HIGH_SKILL_KEPT', () => {
    const plain = generate({ level: 'beginner', days: 3, cap: 60 }).plan;
    assert.deepEqual(removedMap(plain), { deadlift_bb: 'beginner_skill' });
    const kept = generate({ level: 'beginner', days: 3, cap: 60, mustInclude: ['deadlift_bb'] }).plan;
    assert.deepEqual(kept.removed, []);
    assert.ok(usedIds(kept).has('deadlift_bb'), 'the must-include is placed');
    const info = findingsOf(kept, 'HIGH_SKILL_KEPT');
    assert.equal(info.length, 1);
    assert.equal(info[0].severity, 'info');
  });

  test('a health flag removes the deadlift, barbell RDL and squat (fatigue 3)', () => {
    const { plan } = generate({ ...INTERMEDIATE, screen: { heartCondition: true } });
    assert.deepEqual(removedMap(plan), { deadlift_bb: 'health', rdl_bb: 'health', squat_bb: 'health' });
  });

  test('a minor loses the same high-fatigue and high-skill lifts (the conservative reason minor)', () => {
    const { plan } = generate({ ...INTERMEDIATE, ageRange: 'under_18' });
    assert.deepEqual(removedMap(plan), { deadlift_bb: 'health', rdl_bb: 'health', squat_bb: 'health' });
  });

  test('a home gym of dumbbells and a bench leaves exactly the 19 entries of 6.2; the rest go for equipment', () => {
    const { plan } = generate({ ...INTERMEDIATE, equipment: { location: 'home_gym', items: ['dumbbells', 'flat_bench'] } });
    const pool = [
      'bench_db', 'bss_db', 'calf_db', 'cs_row_db', 'curl_db', 'db_row', 'dead_bug', 'glute_bridge', 'goblet_squat', 'hammer_curl',
      'incline_db', 'lat_raise_db', 'ohp_db', 'plank', 'push_up', 'rdl_db', 'rear_fly_db', 'reverse_lunge_db', 'skull_db',
    ];
    const removed = removedMap(plan);
    assert.deepEqual(Object.keys(removed).sort(compareIds), ALL_IDS.filter((id) => !pool.includes(id)));
    for (const reason of Object.values(removed)) assert.equal(reason, 'equipment');
    for (const id of usedIds(plan)) assert.ok(pool.includes(id), `${id} is in the home pool`);
  });

  test('a catalog without D04AC939 removes the barbell squat (template_unavailable)', () => {
    const { plan } = generate(INTERMEDIATE, { unavailable: { squat_bb: 'not_found' } });
    assert.deepEqual(removedMap(plan), { squat_bb: 'template_unavailable' });
  });

  test('a must-include the injury removes is MUST_INCLUDE_UNAVAILABLE {entryId}, with its reason and pool-safe database swaps', () => {
    const { plan } = generate({ ...INTERMEDIATE, injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }], mustInclude: ['ohp_bb'] });
    const f = findingsOf(plan, 'MUST_INCLUDE_UNAVAILABLE');
    assert.equal(f.length, 1);
    assert.equal(f[0].severity, 'decision');
    assert.deepEqual(scopeOf(f[0]), { entryId: 'ohp_bb' });
    assert.equal(paramOf(f[0], 'reason'), 'injury_pattern');
    // ohp_bb's swaps in database order are ohp_db (removed), lat_raise_cable, lat_raise_db.
    assert.deepEqual(paramOf(f[0], 'alternatives'), ['lat_raise_cable', 'lat_raise_db']);
    assert.equal(usedIds(plan).has('ohp_bb'), false);
    assert.equal(plan.status, 'needsDecision');
  });

  // R-07-063 (Stage 7 audit): on the shipped database every swap of these must-includes shares the tag or the item that
  // removed it, so the swaps alone left the user no alternative. The list goes on with the pool's other entries for the
  // same muscles: the same movement first, then the must-include's first primary muscle, each by the selection key.
  test('shipped database: a removed must-include whose swaps are all removed still gets up to three pool-safe alternatives for its muscles', () => {
    const cases = [
      ['barbell_overhead_press', { injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }] }, 'injury_pattern'],
      ['barbell_back_squat', { injuries: [{ region: 'knee', severity: 'moderate', tags: ['deep_knee_flexion'] }] }, 'injury_pattern'],
      ['barbell_bench_press', { injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['horizontal_press'] }] }, 'injury_pattern'],
      ['lat_pulldown', { equipment: { location: 'home_gym', items: ['dumbbells', 'flat_bench'] } }, 'equipment'],
    ];
    for (const [id, extra, reason] of cases) {
      const { plan, db } = generateShipped({ ...INTERMEDIATE, mustInclude: [id], ...extra });
      const f = findingsWith(plan, 'MUST_INCLUDE_UNAVAILABLE', { entryId: id });
      assert.equal(f.length, 1, id);
      assert.equal(paramOf(f[0], 'reason'), reason, id);
      const alternatives = paramOf(f[0], 'alternatives');
      assert.ok(alternatives.length >= 1 && alternatives.length <= 3, `${id}: ${JSON.stringify(alternatives)}`);
      const removed = new Set(plan.removed.map((r) => r.entryId));
      const primaries = db.entries.get(id).muscles.primary;
      for (const alt of alternatives) {
        assert.equal(removed.has(alt), false, `${id}: ${alt} is in the pool`);
        assert.ok(db.entries.get(alt).muscles.primary.some((m) => primaries.includes(m)), `${id}: ${alt} shares a primary muscle`);
      }
    }
  });
});

describe('a consented custom exercise passes the template test (DESIGN.md 4.11 buildPool, C1)', () => {
  // A toy unresolved entry (exercise.schema.json hevyUnresolved: no built-in fits, planned under its custom title), a
  // copy of the dumbbell curl. Its resolution is unavailable not_found when no template of its custom title exists;
  // with the user's consent (consents.customExercises) apply creates the template, and the slot holds custom:<entryId>
  // until then. Consent covers only not_found: ambiguous_title, type_mismatch or local-only mode's no_catalog still
  // remove it (template_unavailable).
  const custom = toyEntry('curl_db', { id: 'toy_custom_curl', templateId: 'F000000A', title: 'Toy Custom Curl' }, (e) => {
    e.hevy = { status: 'unresolved', customTitle: 'Toy Custom Curl', type: 'weight_reps', reason: 'synthetic test entry' };
  });
  const db = makeDb([...FIXTURE_ENTRIES, custom]);
  const run = (reason, consented) =>
    generate(
      { level: 'beginner', days: 3, cap: 60, mustInclude: ['toy_custom_curl'], customConsents: consented ? ['toy_custom_curl'] : [] },
      { db, resolution: makeResolution(db, { unavailable: { toy_custom_curl: reason } }) },
    );

  test('consented and not_found: kept in the pool and planned with the template id custom:toy_custom_curl', () => {
    const { plan } = run('not_found', true);
    assert.equal(removedMap(plan).toy_custom_curl, undefined);
    const x = exercisesOf(plan).find((y) => y.entryId === 'toy_custom_curl');
    assert.ok(x, 'the must-include is placed');
    assert.equal(x.templateId, 'custom:toy_custom_curl');
    assert.equal(x.templateType, 'weight_reps');
    assert.equal(findingsOf(plan, 'MUST_INCLUDE_UNAVAILABLE').length, 0);
  });

  test('not consented, or unavailable for another reason: removed as template_unavailable, the must-include reported', () => {
    for (const [reason, consented] of [['not_found', false], ['ambiguous_title', true], ['type_mismatch', true], ['no_catalog', true]]) {
      const { plan } = run(reason, consented);
      assert.equal(removedMap(plan).toy_custom_curl, 'template_unavailable', `${reason}, consent ${consented}`);
      assert.equal(exercisesOf(plan).some((y) => y.entryId === 'toy_custom_curl'), false, reason);
      assert.deepEqual(findingsOf(plan, 'MUST_INCLUDE_UNAVAILABLE').map((f) => scopeOf(f)), [{ entryId: 'toy_custom_curl' }], reason);
    }
  });

  test('buildPool keeps the consented entry, as the validator recomputes it', () => {
    const profile = makeProfile({ ...INTERMEDIATE, customConsents: ['toy_custom_curl'] });
    const out = fn('buildPool')({ profile, db, rules: RULES, taxonomy: TAXONOMY, resolution: makeResolution(db, { unavailable: { toy_custom_curl: 'not_found' } }) });
    assert.ok(out.pool.some((e) => (typeof e === 'string' ? e : e.id) === 'toy_custom_curl'));
    assert.equal(out.removed.some((r) => r.entryId === 'toy_custom_curl'), false);
  });
});

describe('a must-include the database lacks (DESIGN.md 16.4 #26)', () => {
  test('MUST_INCLUDE_UNAVAILABLE {entryId} with reason not_in_database; the plan is still built', () => {
    const { plan } = generate({ ...INTERMEDIATE, mustInclude: ['zz_not_in_the_database'] });
    const f = findingsOf(plan, 'MUST_INCLUDE_UNAVAILABLE');
    assert.deepEqual(f.map((x) => [scopeOf(x), x.severity, paramOf(x, 'reason')]), [[{ entryId: 'zz_not_in_the_database' }, 'decision', 'not_in_database']]);
    assert.equal(plan.status, 'needsDecision');
    assert.ok(plan.sessions.length === 3 && plan.sessions.every((s) => s.exercises.length > 0));
  });
});

describe('generator.md 2.2: the first failing test is the reason', () => {
  test('must-exclude (test 3) comes before equipment (test 4)', () => {
    const { plan } = generate({ ...INTERMEDIATE, equipment: { location: 'home_gym', items: ['dumbbells', 'flat_bench'] }, mustExclude: ['cable_row', 'bench_db'] });
    const removed = removedMap(plan);
    assert.equal(removed.cable_row, 'must_exclude');
    assert.equal(removed.bench_db, 'must_exclude');
  });

  test('template_unavailable (test 2) comes before must-exclude (test 3)', () => {
    const { plan } = generate({ ...INTERMEDIATE, mustExclude: ['squat_bb'] }, { unavailable: { squat_bb: 'not_found' } });
    assert.equal(removedMap(plan).squat_bb, 'template_unavailable');
  });

  test('an unsupported template type (test 1) comes first and never crashes the generator (D-015)', () => {
    const db = makeDb(entriesWith((entries, byId) => { byId('plank').hevy.type = 'steps_duration'; }));
    const { plan } = generate(INTERMEDIATE, { db, resolution: makeResolution(db, { unavailable: { plank: 'not_found' } }) });
    assert.equal(removedMap(plan).plank, 'type_unsupported');
  });

  test('injury_pattern (test 5) comes before injury_stress (test 6): the barbell press at shoulder 3', () => {
    const { plan } = generate({ ...INTERMEDIATE, injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }] });
    assert.equal(removedMap(plan).ohp_bb, 'injury_pattern');
  });

  test('a professional restriction tag removes like an aggravating tag', () => {
    const { plan } = generate({ ...INTERMEDIATE, injuries: [{ region: 'lower_back', severity: 'mild', restrictionTags: ['hinge'] }] });
    const removed = removedMap(plan);
    for (const id of ['rdl_bb', 'rdl_db', 'deadlift_bb']) assert.equal(removed[id], 'injury_pattern', id);
  });

  test('an excluded area (recent surgery) removes every entry that loads it at all (maxStress 0)', () => {
    const { plan } = generate({ ...INTERMEDIATE, injuries: [{ region: 'ankle', severity: 'excluded' }] });
    const removed = removedMap(plan);
    for (const id of ['calf_machine', 'calf_db']) assert.equal(removed[id], 'injury_stress', id);
    assert.equal(usedIds(plan).has('calf_db') || usedIds(plan).has('calf_machine'), false);
  });

  test('banned entries (overrides.ban) leave the pool as must_exclude and never appear', () => {
    const { plan } = generate({ ...INTERMEDIATE, overrides: { ban: ['hack_squat', 'leg_press'] } });
    assert.equal(removedMap(plan).hack_squat, 'must_exclude');
    assert.equal(removedMap(plan).leg_press, 'must_exclude');
    assert.equal(usedIds(plan).has('hack_squat') || usedIds(plan).has('leg_press'), false);
  });
});

describe('kept entries at a reported region carry its caution and extra reserve (2.2, 8.10 step 4)', () => {
  test('the barbell bench at shoulder stress 2 carries moderate_grip_controlled_lowering and one more rep in reserve', () => {
    const { plan } = generate({ ...INTERMEDIATE, days: 1, mustInclude: ['bench_bb'], injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }] });
    const bench = exercisesOf(plan).find((x) => x.entryId === 'bench_bb');
    assert.ok(bench, 'the must-included bench is placed');
    assert.deepEqual(bench.modifications, ['moderate_grip_controlled_lowering']);
    assert.equal(bench.extraRir, 1);
    assert.deepEqual(rangeOf(bench.rir), [2, 3], 'compound 1-2 for an intermediate, +1 at stress 2 (6.8)');
  });

  test('an entry at stress 1 carries its caution when it has one, without extra reserve', () => {
    const db = makeDb(
      entriesWith((entries, byId) => {
        const press = byId('chest_press_m');
        press.cautions = [{ ...structuredClone(byId('bench_bb').cautions[0]), id: 'seat_height_handles_mid_chest', noteText: 'Handles at mid-chest height.' }];
      }),
    );
    const { plan } = generate(
      { ...INTERMEDIATE, days: 1, mustInclude: ['chest_press_m'], injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }] },
      { db },
    );
    const press = exercisesOf(plan).find((x) => x.entryId === 'chest_press_m');
    assert.ok(press, 'the must-included chest press is placed');
    assert.deepEqual(press.modifications, ['seat_height_handles_mid_chest']);
    assert.equal(press.extraRir, 0);
  });

  test('no injury, no modification and no extra reserve anywhere', () => {
    for (const x of exercisesOf(generate(INTERMEDIATE).plan)) {
      assert.deepEqual(x.modifications, [], x.entryId);
      assert.equal(x.extraRir, 0, x.entryId);
    }
  });

  test('every kept exercise that loads a reported region at 2 or more carries that region\'s first caution and +1 RIR', () => {
    const profile = { ...INTERMEDIATE, injuries: [{ region: 'knee', severity: 'moderate', tags: ['deep_knee_flexion'] }] };
    const { plan } = generate(profile);
    for (const x of exercisesOf(plan)) {
      const e = DB.entries.get(x.entryId);
      if (e.joints.knee >= 2) {
        assert.ok(x.modifications.includes(e.cautions.find((c) => c.region === 'knee').id), `${x.entryId} carries the knee caution`);
        assert.equal(x.extraRir, 1, x.entryId);
      } else {
        assert.equal(x.extraRir, 0, x.entryId);
      }
    }
  });
});

describe('excused muscles (2.2): a major with no pool entry listing it as primary', () => {
  test('a triceps focus with dumbbells only excuses triceps, lats and upper back, and the focus is FOCUS_UNAVAILABLE (6.16)', () => {
    const { plan } = generate({
      ...INTERMEDIATE,
      equipment: { location: 'home_gym', items: ['dumbbells'] },
      focus: { kind: 'muscle', muscles: ['triceps'], preferEmphasis: [] },
    });
    const excused = findingsOf(plan, 'MUSCLE_EXCUSED').map((f) => scopeOf(f).muscle).sort();
    assert.deepEqual(excused, ['lats', 'triceps', 'upper_back']);
    for (const f of findingsOf(plan, 'MUSCLE_EXCUSED')) assert.equal(f.severity, 'tradeoff');
    const focus = findingsOf(plan, 'FOCUS_UNAVAILABLE');
    assert.equal(focus.length, 1);
    assert.match(JSON.stringify(focus[0]), /triceps/);
    for (const m of excused) {
      assert.equal(findingsWith(plan, 'VOLUME_BELOW_FLOOR', { muscle: m }).length, 0, `${m}: an excused muscle has no floor`);
      assert.equal(findingsWith(plan, 'COVERAGE_GAP', { muscle: m }).length, 0, `${m}: and no coverage demand`);
      const w = weeklyOf(plan, m);
      assert.deepEqual([w.class, w.floor, w.target, w.ceiling], ['excused', 0, 0, null], `${m}: DESIGN.md 5.3's excused band`);
    }
  });

  test('an excused muscle is still counted from indirect work', () => {
    const { plan } = generate({ ...INTERMEDIATE, equipment: { location: 'home_gym', items: ['dumbbells'] } });
    const w = weeklyOf(plan, 'triceps');
    assert.equal(w.direct, 0);
    assert.ok(w.indirect > 0, 'push-ups train triceps indirectly');
  });
});

describe('must-include and must-exclude (generator.md 2.4 step 4; test list item 31)', () => {
  test('a pool must-include is present; an excluded one never appears', () => {
    const { plan } = generate({ level: 'beginner', days: 3, cap: 60, mustInclude: ['curl_db'], mustExclude: ['hack_squat'] });
    assert.ok(usedIds(plan).has('curl_db'));
    assert.equal(usedIds(plan).has('hack_squat'), false);
    assert.equal(removedMap(plan).hack_squat, 'must_exclude');
  });

  test('two unavailable must-includes give two findings, each scoped to its own entry', () => {
    const { plan } = generate({ ...INTERMEDIATE, injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }], mustInclude: ['ohp_bb', 'ohp_db'] });
    assert.deepEqual(findingsOf(plan, 'MUST_INCLUDE_UNAVAILABLE').map((f) => scopeOf(f).entryId).sort(), ['ohp_bb', 'ohp_db']);
  });

  test('a must-include no session allows is MUST_INCLUDE_NO_SLOT {entryId}', () => {
    const { plan } = generate({
      level: 'intermediate',
      days: 2,
      cap: 60,
      planType: 'custom',
      customSessions: [{ kind: 'U' }, { kind: 'U' }],
      mustInclude: ['calf_db'],
    });
    const f = findingsOf(plan, 'MUST_INCLUDE_NO_SLOT');
    assert.equal(f.length, 1);
    assert.deepEqual(scopeOf(f[0]), { entryId: 'calf_db' });
    assert.equal(f[0].severity, 'decision');
  });

  test('a pin naming an entry outside the pool never re-admits it (route 1 is refused with the safety reason)', () => {
    const injuries = [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }];
    let plan;
    try {
      plan = generate({ ...INTERMEDIATE, injuries, overrides: { pin: [{ session: 'B', entryId: 'ohp_db' }] } }).plan;
    } catch (error) {
      assert.equal(error?.name, 'EngineError', `a refusal is an EngineError, got ${error}`);
      assert.match(`${error.message} ${JSON.stringify(error.details ?? {})}`, /injury_pattern|overhead_press|pool/);
      return;
    }
    assert.equal(usedIds(plan).has('ohp_db'), false);
  });
});

describe('the safety invariant (test list item 38): every exercise passed G1 for its profile', () => {
  const profiles = [
    { level: 'beginner', days: 3, cap: 45 },
    { level: 'beginner', days: 3, cap: 45, injuries: [{ region: 'knee', severity: 'moderate', tags: ['deep_knee_flexion'] }] },
    { ...INTERMEDIATE, injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }] },
    { ...INTERMEDIATE, injuries: [{ region: 'elbow', severity: 'moderate' }] },
    { ...INTERMEDIATE, screen: { advisedToLimit: true } },
    { ...INTERMEDIATE, equipment: { location: 'home_gym', items: ['dumbbells', 'flat_bench', 'pull_up_bar'] } },
    { level: 'advanced', goals: ['strength'], days: 4, planType: 'upper_lower', cap: 75, injuries: [{ region: 'lower_back', severity: 'mild', tags: ['axial_load'] }] },
    { level: 'intermediate', days: 5, planType: 'push_pull_legs', cap: 60, mustExclude: ['bench_bb', 'squat_bb'] },
  ];
  for (const o of profiles) {
    test(JSON.stringify(o), () => {
      const { plan, profile, resolution } = generate(o);
      for (const x of exercisesOf(plan)) {
        assert.deepEqual(poolReasons(DB.entries.get(x.entryId), profile, resolution), [], `${x.session} ${x.entryId}`);
      }
      for (const r of plan.removed) {
        assert.ok(poolReasons(DB.entries.get(r.entryId), profile, resolution).includes(r.reason), `${r.entryId}: ${r.reason}`);
      }
    });
  }
});

describe('buildPool called directly (DESIGN.md 4.11: {pool, removed, restrictedSides, emptySides, excused})', () => {
  const pool = (o) => {
    const profile = makeProfile({ ...INTERMEDIATE, ...o });
    return fn('buildPool')({ profile, db: DB, rules: RULES, taxonomy: TAXONOMY, resolution: makeResolution(DB) });
  };
  const ids = (out) => out.pool.map((e) => (typeof e === 'string' ? e : e.id)).sort(compareIds);

  test('no injury: the whole fixture, nothing removed, no restricted or empty side', () => {
    const out = pool({});
    assert.deepEqual(ids(out), ALL_IDS);
    assert.deepEqual(out.removed, []);
    assert.deepEqual([...out.restrictedSides], []);
    assert.deepEqual([...out.emptySides], []);
    assert.deepEqual([...out.excused], []);
  });

  test('restrictedSides: moderate shoulder {push}; severe shoulder {push, pull}; moderate knee {knee} (test list item 2)', () => {
    assert.deepEqual([...pool({ injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }] }).restrictedSides].sort(), ['push']);
    assert.deepEqual([...pool({ injuries: [{ region: 'shoulder', severity: 'severe', tags: ['overhead_press'] }] }).restrictedSides].sort(), ['pull', 'push']);
    assert.deepEqual([...pool({ injuries: [{ region: 'knee', severity: 'moderate', tags: ['deep_knee_flexion'] }] }).restrictedSides].sort(), ['knee']);
  });

  test('equipment empties sides without restricting them: bodyweight only empties pull and knee', () => {
    const out = pool({ equipment: { location: 'home_gym', items: [] } });
    assert.deepEqual([...out.emptySides].sort(), ['knee', 'pull']);
    assert.deepEqual([...out.restrictedSides], []);
    assert.deepEqual(ids(out), ['dead_bug', 'glute_bridge', 'plank', 'push_up']);
  });

  test('the removed list carries the first failing reason, as generatePlan reports it', () => {
    const out = pool({ injuries: [{ region: 'knee', severity: 'moderate', tags: ['deep_knee_flexion'] }] });
    assert.deepEqual(
      Object.fromEntries(out.removed.map((r) => [r.entryId, r.reason])),
      { bss_db: 'injury_pattern', goblet_squat: 'injury_pattern', hack_squat: 'injury_pattern', leg_press: 'injury_pattern', squat_bb: 'injury_pattern' },
    );
  });

  test('excused: dumbbells only excuses lats, triceps and upper back', () => {
    const out = pool({ equipment: { location: 'home_gym', items: ['dumbbells'] } });
    assert.deepEqual([...out.excused].map((x) => (typeof x === 'string' ? x : x.muscle)).sort(), ['lats', 'triceps', 'upper_back']);
  });

  test('excused: a control drill (hardSets false) credits no muscle (DESIGN.md 8.2), so a major whose only pool entry is a drill is excused; the same drill with hard sets keeps it banded', () => {
    const profile = makeProfile({ ...INTERMEDIATE, mustExclude: ['cable_crunch', 'plank'] });
    const excusedWith = (db) => [...fn('buildPool')({ profile, db, rules: RULES, taxonomy: TAXONOMY, resolution: makeResolution(db) }).excused];
    const drill = makeDb(entriesWith((entries, byId) => {
      byId('dead_bug').hardSets = false;
    }));
    assert.deepEqual(excusedWith(drill), ['abs']);
    assert.deepEqual(excusedWith(DB), []);
  });

  test('the pool\'s inventory is the one inventoryOf of engine/db/load.mjs, which select.mjs imports and re-exports (DESIGN.md 4.16, 8.1 change 125)', () => {
    assert.equal(fn('inventoryOf'), loadInventoryOf);
    const profile = makeProfile({ ...INTERMEDIATE, equipment: { location: 'home_gym', items: ['dumbbells', 'flat_bench'] } });
    const out = fn('analysePool')({ profile, db: DB, rules: RULES, taxonomy: TAXONOMY, resolution: makeResolution(DB) });
    assert.deepEqual([...out.inventory].sort(compareIds), [...loadInventoryOf(profile, indexTaxonomy(TAXONOMY))].sort(compareIds));
  });
});

// Stage 6 P4-09: calves, a commonly neglected area (BRIEF §6: direct work "unless the user opts out"), got zero sets
// because the account's catalog held no calf exercise, and only a trade-off (MUSCLE_EXCUSED) said so, so the user was
// never asked. A neglected area whose muscles the pool excuses for a reason other than an injury (the catalog, the
// equipment, the user's exclusions) is now NEGLECTED_MISSING {group}, a decision with cause no_exercise and the
// database entries the plan could create as custom exercises; one the injury handling excused stays a trade-off.
describe('a neglected area left at zero by the catalog or equipment is a decision (generator.md 2.11; Stage 6 P4-09)', () => {
  const BOTH_CALVES = { calf_db: 'not_found', calf_machine: 'not_found' };
  const calvesOut = (o = {}, unavailable = BOTH_CALVES, db = DB) => generate({ ...INTERMEDIATE, ...o }, { db, resolution: makeResolution(db, { unavailable }) }).plan;

  test('no calf exercise in the catalog: NEGLECTED_MISSING {group: calves}, a decision with direct 0 and cause no_exercise, beside MUSCLE_EXCUSED', () => {
    const plan = calvesOut();
    assert.equal(weeklyOf(plan, 'calves').class, 'excused');
    const f = findingsWith(plan, 'NEGLECTED_MISSING', { group: 'calves' });
    assert.equal(f.length, 1);
    assert.equal(f[0].severity, 'decision');
    assert.deepEqual(scopeOf(f[0]), { group: 'calves' });
    assert.deepEqual(f[0].params, { direct: 0, min: RULES.get('volume.neglectedDirectMin'), cause: 'no_exercise', customCandidates: [] }, 'built-in calf raises cannot be created as custom exercises');
    assert.equal(findingsWith(plan, 'MUSCLE_EXCUSED', { muscle: 'calves' })[0].severity, 'tradeoff');
    assert.ok(plan.weekly.neglectedMissing.includes('calves'));
    assert.equal(plan.status, 'needsDecision');
  });

  test('the user decides: accepting it, or opting out of the area, leaves no open decision about calves', () => {
    const acceptedPlan = calvesOut({ acceptedDecisions: [accepted('NEGLECTED_MISSING', { group: 'calves' })] });
    assert.equal(findingsWith(acceptedPlan, 'NEGLECTED_MISSING', { group: 'calves' })[0].accepted, true);
    const optedOut = calvesOut({ optOuts: ['calves'] });
    assert.equal(findingsWith(optedOut, 'NEGLECTED_MISSING', { group: 'calves' }).length, 0);
    assert.equal(weeklyOf(optedOut, 'calves').class, 'excluded');
    for (const plan of [acceptedPlan, optedOut]) {
      assert.deepEqual(plan.findings.filter((f) => f.severity === 'decision' && !f.accepted && f.code === 'NEGLECTED_MISSING'), []);
    }
  });

  test('an injury that removes every calf exercise leaves a trade-off only (safety, generator.md 5): no NEGLECTED_MISSING', () => {
    // An ankle area excluded after surgery (stress limit 0): both calf raises (ankle 1) leave the pool for injury_stress.
    const plan = calvesOut({ injuries: [{ region: 'ankle', severity: 'excluded', tags: [] }] }, {});
    assert.deepEqual(['calf_db', 'calf_machine'].map((id) => removedMap(plan)[id]), ['injury_stress', 'injury_stress']);
    assert.equal(weeklyOf(plan, 'calves').class, 'excused');
    assert.equal(findingsWith(plan, 'MUSCLE_EXCUSED', { muscle: 'calves' }).length, 1);
    assert.equal(findingsWith(plan, 'NEGLECTED_MISSING', { group: 'calves' }).length, 0);
  });

  test('a database calf raise the plan may create as a custom exercise is offered (customCandidates); consenting plans it and clears the decision', () => {
    const toyCalf = toyEntry('calf_db', { id: 'toy_custom_calf', templateId: 'F000000C', title: 'Toy Custom Calf Raise' }, (e) => {
      e.hevy = { status: 'unresolved', customTitle: 'Toy Custom Calf Raise', type: 'weight_reps', reason: 'synthetic test entry' };
    });
    const db = makeDb([...FIXTURE_ENTRIES, toyCalf]);
    const unavailable = { ...BOTH_CALVES, toy_custom_calf: 'not_found' };
    const offered = calvesOut({}, unavailable, db);
    assert.deepEqual(paramOf(findingsWith(offered, 'NEGLECTED_MISSING', { group: 'calves' })[0], 'customCandidates'), ['toy_custom_calf']);
    const consented = calvesOut({ customConsents: ['toy_custom_calf'] }, unavailable, db);
    assert.equal(findingsWith(consented, 'NEGLECTED_MISSING', { group: 'calves' }).length, 0);
    assert.ok(exercisesOf(consented).some((x) => x.entryId === 'toy_custom_calf' && x.templateId === 'custom:toy_custom_calf'));
  });
});
