// Behaviour of generatePlan against requirement rows that name the generator (REQUIREMENTS R-01-002, R-01-030,
// R-06-083, R-06-084, R-06-048 to R-06-052, R-06-073 to R-06-077) and generator.md test list items 24, 25 and 30.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MAJORS,
  canonical,
  entryOf,
  exercisesOf,
  expectInputInvalid,
  findingsOf,
  findingsWith,
  fn,
  generate,
  generateShipped,
  rangeOf,
  scopeOf,
  sessionOf,
  weeklyOf,
  workingSetsOf,
} from './generator-harness.test.mjs';

const P1 = { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 45 };
const sessionsOnly = (plan) => canonical(plan.sessions);

describe('R-01-002: the plan follows the goal, the constraints and the history', () => {
  test('only the goal changes: a different plan', () => {
    assert.notEqual(sessionsOnly(generate(P1).plan), sessionsOnly(generate({ ...P1, goals: ['strength'] }).plan));
  });

  test('only the time cap changes: a different plan', () => {
    assert.notEqual(sessionsOnly(generate(P1).plan), sessionsOnly(generate({ ...P1, cap: 60 }).plan));
  });

  test('only the history changes (a cautious lifter\'s familiar exercise): a different plan', () => {
    const o = { level: 'intermediate', returning: true, goals: ['mass'], days: 1, planType: 'full_body', cap: 90 };
    const history = { asOf: '2026-11-24', byEntry: { rdl_db: { sessions12w: 8, lastDate: '2026-11-21' } } };
    assert.notEqual(sessionsOnly(generate(o).plan), sessionsOnly(generate(o, { history }).plan));
  });
});

describe('R-01-030: a loved, safe exercise is kept over a higher-tier one', () => {
  test('a loved goblet squat (tier middle) takes the knee anchor over the hack squat and leg press (tier top)', () => {
    const plan = generate({ level: 'intermediate', goals: ['mass'], days: 1, planType: 'full_body', cap: 90, loved: ['goblet_squat'] }).plan;
    assert.equal(sessionOf(plan, 'A').exercises.find((x) => x.slot?.anchor === 'knee').entryId, 'goblet_squat');
    assert.equal(findingsOf(plan, 'LOVED_NOT_USED').length, 0);
  });
});

describe('R-06-083 and R-06-084: an agreed count that does not fit is flagged, with priced trade-offs', () => {
  // 30 minutes plus the 6 the routine note's described ramp sets take in every full-body session (D-062, Stage 6
  // P8-03): at 30 the four anchors alone no longer fit with the warm-up, so the plan is CAP_TOO_SHORT, not a count
  // that does not fit.
  test('8 exercises in 36 minutes (30 plus the described warm-up): COUNT_REDUCED decisions, every session within the cap, options with minutes per session', () => {
    const { plan } = generate({ level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 36, count: 8 });
    const reduced = findingsOf(plan, 'COUNT_REDUCED');
    assert.ok(reduced.length > 0, 'the count does not fit');
    for (const f of reduced) assert.equal(f.severity, 'decision');
    if (plan.status !== 'infeasible') for (const s of plan.sessions) assert.ok(s.estimatedSec <= plan.budget.budgetSec, s.key);
    const options = plan.options ?? [];
    for (const step of [5, 10, 15]) {
      const option = options.find((o) => canonical(o.change) === canonical({ sessionCapMin: 36 + step }));
      assert.ok(option, `a cap +${step} option; options were ${JSON.stringify(options.map((o) => o.change))}`);
      assert.equal(option.minutes.length, plan.sessions.length, 'minutes per session');
      assert.ok(['ok', 'needsDecision', 'infeasible'].includes(option.status));
    }
  });

  test('with supersets declined the options also price allowing them', () => {
    const { plan } = generate({ ...P1, supersets: 'no' });
    assert.ok((plan.options ?? []).some((o) => o.change?.supersets !== undefined && o.change.supersets !== 'no'));
  });

  test('an ok plan carries no options (options are computed only when the status is not ok, 2.12)', () => {
    const { plan } = generate({ level: 'advanced', goals: ['lean'], days: 5, planType: 'balanced', cap: 60, injuries: [{ region: 'knee', severity: 'moderate', tags: ['deep_knee_flexion'] }] });
    assert.equal(plan.status, 'ok');
    assert.deepEqual(plan.options ?? [], []);
  });
});

describe('focus (generator.md 2.1, 2.9 step 1, 8.7; test list items 24 and 25)', () => {
  const base = { level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 75 };

  test('a muscle focus raises the focus muscle\'s target and weekly sets, and puts every other banded muscle at maintenance', () => {
    const plain = generate(base).plan;
    const focus = generate({ ...base, focus: { kind: 'muscle', muscles: ['biceps'], preferEmphasis: [] } }).plan;
    assert.equal(weeklyOf(plain, 'biceps').target, 15);
    assert.equal(weeklyOf(focus, 'biceps').target, 20);
    assert.equal(weeklyOf(focus, 'biceps').class, 'focus');
    assert.ok(weeklyOf(focus, 'biceps').sets > weeklyOf(plain, 'biceps').sets, `${weeklyOf(focus, 'biceps').sets} > ${weeklyOf(plain, 'biceps').sets}`);
    for (const m of MAJORS.filter((x) => x !== 'biceps')) {
      const w = weeklyOf(focus, m);
      assert.equal(w.class, 'maintenance', m);
      assert.equal(w.target, w.floor, m);
    }
  });

  // Stage 7 R-06-047: the focus room is made before the floors only where it costs none; here a room for both arms in
  // every session would take the side delts' slots and time (7.5 of a floor of 10 before), so it is made after the
  // floors: both arms still get direct work and more volume than without the focus, and no other muscle is crowded out.
  test('two focus muscles both get room without crowding out a floor: direct work for each, more volume than without the focus, every other floor kept', () => {
    const plain = generate(base).plan;
    const plan = generate({ ...base, focus: { kind: 'muscle', muscles: ['biceps', 'triceps'], preferEmphasis: [] } }).plan;
    for (const m of ['biceps', 'triceps']) {
      assert.ok(plan.sessions.some((s) => s.exercises.some((x) => entryOf(x.entryId).muscles.primary.includes(m))), `${m}: direct work`);
      assert.ok(weeklyOf(plan, m).sets > weeklyOf(plain, m).sets, `${m}: ${weeklyOf(plan, m).sets} > ${weeklyOf(plain, m).sets}`);
    }
    for (const m of MAJORS.filter((x) => x !== 'biceps' && x !== 'triceps')) {
      const w = weeklyOf(plan, m);
      assert.ok(w.sets >= w.floor, `${m}: ${w.sets} of a floor of ${w.floor}`);
    }
    assert.equal(plan.status, 'ok');
  });

  test('a performance focus gives more exposures of the lift than the same profile without it, and raises its assistance muscles', () => {
    const plain = generate(base).plan;
    const focus = generate({ ...base, focus: { kind: 'performance', entryId: 'bench_bb' } }).plan;
    const count = (plan) => exercisesOf(plan).filter((x) => x.entryId === 'bench_bb').length;
    assert.ok(count(focus) >= 2 && count(focus) > count(plain), `${count(focus)} > ${count(plain)}`);
    assert.equal(weeklyOf(focus, 'triceps').class, 'assist');
    assert.equal(weeklyOf(focus, 'triceps').target, 15);
    assert.equal(weeklyOf(focus, 'chest').target, 17.5);
  });
});

describe('route 1: overrides and recorded decisions (generator.md 2.1 item 5, 2.14)', () => {
  test('a pin places the entry in the named session ("keep hip thrusts on day B")', () => {
    const plan = generate({ ...P1, cap: 60, overrides: { pin: [{ session: 'B', entryId: 'hip_thrust_bb' }] } }).plan;
    assert.ok(sessionOf(plan, 'B').exercises.some((x) => x.entryId === 'hip_thrust_bb'));
  });

  test('setsDelta fixes an exercise\'s sets, which the fill does not change ("two sets of chest press on day A")', () => {
    const plan = generate({ ...P1, overrides: { setsDelta: [{ session: 'A', entryId: 'chest_press_m', sets: 2 }] } }).plan;
    assert.equal(workingSetsOf(sessionOf(plan, 'A').exercises.find((x) => x.entryId === 'chest_press_m')), 2);
  });

  test('forbidPair keeps two exercises out of one superset', () => {
    const plan = generate({ ...P1, overrides: { forbidPair: [['cs_row_db', 'chest_press_m']] } }).plan;
    for (const s of plan.sessions) {
      const row = s.exercises.find((x) => x.entryId === 'cs_row_db');
      const press = s.exercises.find((x) => x.entryId === 'chest_press_m');
      if (row && press && row.supersetGroup !== null) assert.notEqual(row.supersetGroup, press.supersetGroup, s.key);
    }
  });

  test('an accepted CAP_OVERRIDE with a value replaces the cap: 55 minutes give a 3,120 s budget', () => {
    const plan = generate({ ...P1, acceptedDecisions: [{ code: 'CAP_OVERRIDE', scope: {}, choice: 'accept', value: 55, at: '2026-11-24' }] }).plan;
    assert.equal(plan.budget.budgetSec, (55 - 3) * 60);
  });
});

describe('lean and blended goals (DESIGN.md 8.12; test list item 30; R-06-073 to R-06-077)', () => {
  const blend = { level: 'intermediate', goals: ['mass', 'strength'], days: 3, planType: 'full_body', cap: 90, supersets: 'no' };
  const mains = (plan) =>
    exercisesOf(plan)
      .filter((x) => x.scheme === 'top_backoff' && ['squat_bb', 'deadlift_bb', 'bench_bb', 'ohp_bb'].includes(x.entryId))
      .map((x) => ({ s: x.session, e: x.entryId, n: workingSetsOf(x), reps: rangeOf(x.repRange), rir: rangeOf(x.rir) }));

  test('lean keeps the strength main lifts exactly and lowers only the volume targets', () => {
    const plain = generate(blend).plan;
    const lean = generate({ ...blend, goals: ['mass', 'strength', 'lean'] }).plan;
    assert.ok(mains(plain).length > 0);
    assert.deepEqual(mains(lean), mains(plain));
    for (const m of MAJORS) assert.ok(weeklyOf(lean, m).target <= weeklyOf(plain, m).target, m);
    assert.equal(weeklyOf(lean, 'chest').target, 12.5);
    assert.equal(weeklyOf(plain, 'chest').target, 15);
  });

  test('a blend puts the heavy compounds first in every session', () => {
    const plan = generate(blend).plan;
    for (const s of plan.sessions) assert.equal(s.exercises[0].scheme, 'top_backoff', `session ${s.key}`);
  });
});

// D-075 (Stage 6 P4-01): a start held at the heaviest load of a bounded grid whose fit is above its range reports
// start.reach {repsCap, repRange}; run again with those hints (`reach` in the generator input, `reachOf` gathering them
// from the starting loads), the generator prefers, in order: the reach range as the base range of a double track, a
// harder same-stimulus variation the pool and the session allow (a swap listed with the reason harder that shares a
// primary muscle), then keeping the exercise with the trade-off disclosed (START_HELD_AT_MAXIMUM, a trade-off).
describe('a start held at the heaviest load: the reach range, a harder variation, then the trade-off disclosed (D-075, P4-01)', () => {
  const I3 = { level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 60 };
  const withReach = (o, reach) => generate(o, { input: { reach } }).plan;
  const slotsOf = (plan, entryId) => plan.sessions.flatMap((s) => s.exercises.filter((x) => x.entryId === entryId).map((x) => ({ session: s.key, x })));

  test('step 1: a double track takes the reach range as its base range, and nothing is disclosed', () => {
    const before = slotsOf(generate(I3).plan, 'incline_db');
    assert.ok(before.length > 0 && before.every(({ x }) => canonical(rangeOf(x.repRange)) === canonical([6, 10])), 'the incline press at 6-10 without the hint');
    const plan = withReach(I3, [{ entryId: 'incline_db', repsCap: 15, repRange: [11, 15] }]);
    const after = slotsOf(plan, 'incline_db');
    assert.ok(after.length > 0);
    for (const { x } of after) {
      assert.equal(x.scheme, 'double');
      assert.deepEqual(rangeOf(x.repRange), [11, 15]);
    }
    assert.equal(findingsOf(plan, 'START_HELD_AT_MAXIMUM').length, 0);
  });

  test('step 2: without a range to take, the dumbbell RDL gives way to its harder same-stimulus swap, the barbell RDL (because reach)', () => {
    const before = generate(I3).plan;
    const b = sessionOf(before, 'B').exercises.find((x) => x.slot?.anchor === 'hip');
    assert.equal(b.entryId, 'rdl_db');
    const plan = withReach(I3, [{ entryId: 'rdl_db', repsCap: 15, repRange: null }]);
    const hip = sessionOf(plan, 'B').exercises.find((x) => x.slot?.anchor === 'hip');
    assert.deepEqual([hip.entryId, hip.because], ['rdl_bb', 'reach']);
    assert.equal(slotsOf(plan, 'rdl_db').length, 0, 'no session keeps the held dumbbell RDL');
    assert.equal(findingsOf(plan, 'START_HELD_AT_MAXIMUM').length, 0);
  });

  test('step 3: with no harder variation in the pool (dumbbells and a bench at home) the exercise stays, and START_HELD_AT_MAXIMUM discloses it', () => {
    const home = { ...I3, equipment: { location: 'home_gym', items: ['dumbbells', 'flat_bench'] } };
    const held = slotsOf(generate(home).plan, 'rdl_db');
    assert.ok(held.length > 0, 'the home plan holds the dumbbell RDL');
    const plan = withReach(home, [{ entryId: 'rdl_db', repsCap: 15, repRange: null }]);
    const kept = slotsOf(plan, 'rdl_db');
    assert.ok(kept.length > 0);
    const found = findingsOf(plan, 'START_HELD_AT_MAXIMUM');
    assert.deepEqual(found.map((f) => [scopeOf(f).session, scopeOf(f).slot]).sort(), kept.map(({ session, x }) => [session, x.key]).sort());
    for (const f of found) {
      assert.equal(f.severity, 'tradeoff');
      assert.deepEqual([f.params.entryId, f.params.repsCap, f.params.repRange], ['rdl_db', 15, null]);
    }
    assert.notEqual(plan.status, 'infeasible');
  });

  test('a linear track cannot take a range: the beginner\'s barbell RDL (no harder swap) stays with the trade-off disclosed', () => {
    const P1 = { level: 'beginner', goals: ['mass'], days: 3, reliable: true, cap: 51, planType: 'full_body', count: 'auto', supersets: 'if_needed' };
    const plan = withReach(P1, [{ entryId: 'rdl_bb', repsCap: 15, repRange: [9, 12] }]);
    const kept = slotsOf(plan, 'rdl_bb');
    assert.ok(kept.length > 0 && kept.every(({ x }) => x.scheme === 'linear' && canonical(rangeOf(x.repRange)) === canonical([8, 8])));
    assert.equal(findingsOf(plan, 'START_HELD_AT_MAXIMUM').length, kept.length);
  });

  test('reachOf gathers the hints from the starting loads by slot key, once per entry, after the hints given', () => {
    const baseline = generate(I3).plan;
    const a = sessionOf(baseline, 'A').exercises;
    const loads = [
      { key: a[0].key, start: { reach: { repsCap: 15, repRange: [11, 15] } } },
      { key: a[1].key, start: { reach: null } },
      { key: a[3].key, start: { reach: { repsCap: 12, repRange: null } } },
    ];
    const first = fn('reachOf')(baseline, loads);
    assert.deepEqual(first.reach, [{ entryId: a[0].entryId, repsCap: 15, repRange: [11, 15] }, { entryId: a[3].entryId, repsCap: 12, repRange: null }]);
    assert.deepEqual(first.added, [a[0].entryId, a[3].entryId]);
    const again = fn('reachOf')(baseline, loads, first.reach);
    assert.deepEqual(again.added, [], 'nothing new: the caller stops');
    assert.deepEqual(again.reach, first.reach);
  });

  test('a malformed hint is INPUT_INVALID', () => {
    for (const reach of [{}, [{ entryId: 'no_such_entry', repRange: null }], [{ entryId: 'incline_db', repRange: [12, 10] }], [{ entryId: 'incline_db', repRange: [0, 10] }]]) {
      expectInputInvalid(() => withReach(I3, reach), JSON.stringify(reach));
    }
  });
});

// Stage 7 audit, focus items (BRIEF §6 Volume, Focus and Balance). R-06-048: a muscle focus gives that muscle more weekly
// volume than the same profile without it; R-06-010: focus muscles sit in the top part of the band (at least its
// middle; a conservative profile's focus position is capped there); R-06-047: a focus never crowds out another muscle's
// floor, and the plan without the focus is priced when one is short. A focus below its target tries supersets and the
// low end of the rest ranges as a floor would, and grows the other side of a balance check that holds it back.
describe('a muscle focus adds volume to its muscles and crowds out no floor (R-06-047, R-06-048, R-06-010)', () => {
  const ARMS = { kind: 'muscle', muscles: ['biceps', 'triceps'], preferEmphasis: [] };
  const CHEST = { kind: 'muscle', muscles: ['chest'], preferEmphasis: [] };
  const TRICEPS = { kind: 'muscle', muscles: ['triceps'], preferEmphasis: [] };
  // `top`: the cap holds the band's top half for the focus; otherwise the plan says what holds it below its target.
  const cases = [
    ['fixture, upper/lower 4 days at 75 min, arms', generate, { level: 'intermediate', goals: ['mass'], days: 4, planType: 'upper_lower', cap: 75 }, ARMS, false],
    ['fixture, full body 3 days at 75 min, arms', generate, { level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 75 }, ARMS, false],
    ['fixture, full body 3 days at 90 min, arms', generate, { level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 90 }, ARMS, true],
    ['shipped, full body 4 days at 75 min, chest', generateShipped, { level: 'intermediate', goals: ['mass'], days: 4, planType: 'full_body', cap: 75 }, CHEST, true],
    ['shipped, upper/lower 4 days at 75 min, triceps', generateShipped, { level: 'intermediate', goals: ['mass'], days: 4, planType: 'upper_lower', cap: 75 }, TRICEPS, false],
    ['shipped, upper/lower 4 days at 90 min, arms', generateShipped, { level: 'intermediate', goals: ['mass'], days: 4, planType: 'upper_lower', cap: 90 }, ARMS, true],
    ['shipped, balanced 5 days at 90 min, chest (strength blend)', generateShipped, { level: 'intermediate', goals: ['mass', 'strength'], days: 5, planType: 'balanced', cap: 90 }, CHEST, true],
  ];
  for (const [name, run, o, focus, top] of cases) {
    test(`${name}: every focus muscle gains over the plan without the focus${top ? ' and sits in the band\'s top half' : ', its shortfall disclosed'}; no other floor is lost`, () => {
      const plain = run(o).plan;
      const plan = run({ ...o, focus }).plan;
      for (const m of focus.muscles) {
        const w = weeklyOf(plan, m);
        assert.ok(w.sets > weeklyOf(plain, m).sets, `${m}: ${w.sets} > ${weeklyOf(plain, m).sets}`);
        if (top) assert.ok(w.sets >= (w.floor + w.ceiling) / 2, `${m}: ${w.sets} at least the band's middle ${(w.floor + w.ceiling) / 2}`);
        else if (w.target - w.sets >= 1) assert.equal(findingsWith(plan, 'VOLUME_BELOW_TARGET', { muscle: m }).length, 1, `${m}: the shortfall is a trade-off with its cause`);
      }
      for (const m of MAJORS.filter((x) => !focus.muscles.includes(x))) {
        const w = weeklyOf(plan, m);
        if (weeklyOf(plain, m).sets >= w.floor) assert.ok(w.sets >= w.floor, `${m}: ${w.sets} of a floor of ${w.floor}`);
      }
    });
  }

  test('a focus whose practice leaves a muscle outside it below its floor prices the plan without the focus, never recommended (R-06-047)', () => {
    const { plan } = generateShipped({ level: 'beginner', goals: ['mass'], days: 2, planType: 'full_body', cap: 60, focus: { kind: 'performance', entryId: 'barbell_bench_press' } });
    assert.ok(findingsOf(plan, 'VOLUME_BELOW_FLOOR').some((f) => f.params.class === undefined), 'a muscle outside the focus is short');
    const without = (plan.options ?? []).filter((o) => o.change.focus === null);
    assert.equal(without.length, 1);
    assert.equal(without[0].recommended, false);
    assert.deepEqual(Object.keys(without[0].change), ['focus']);
  });

  test('an ok plan or a plan without a focus prices no option that drops the focus', () => {
    const { plan } = generateShipped({ level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 45 });
    assert.ok((plan.options ?? []).length > 0);
    assert.ok(plan.options.every((o) => !Object.hasOwn(o.change, 'focus')));
  });
});

// R-06-050 and R-06-051 (Stage 7 audit; BRIEF §6 Focus: "more frequent practice of that lift and its close variations
// plus targeted assistance, not only more sets"). A bench focus trains the bench family in more sessions than the same
// profile without it, or says why not (FOCUS_LIMITED; with a strength goal its `baseline` is the main-lift rule's
// sessions); and it holds a close variant of the bench (another entry of its family) whenever the time allows one.
describe('a performance focus means more practice and close variations (R-06-050, R-06-051, shipped database)', () => {
  const BENCH = { kind: 'performance', entryId: 'barbell_bench_press' };
  const familySessions = (plan, db) => plan.sessions.filter((s) => s.exercises.some((x) => db.entries.get(x.entryId).liftFamily === 'bench_press')).length;
  const splits = [['full_body', 2], ['full_body', 3], ['upper_lower', 4], ['balanced', 4], ['balanced', 5], ['balanced', 6], ['push_pull_legs', 3], ['push_pull_legs', 6]];
  for (const goals of [['mass'], ['strength'], ['mass', 'strength']]) {
    for (const [planType, days] of splits) {
      test(`${goals.join('+')}, ${planType} ${days} days at 90 min: more bench sessions than without the focus, or FOCUS_LIMITED; a close variant of the bench`, () => {
        const o = { level: 'intermediate', goals, days, planType, cap: 90 };
        const plain = generateShipped(o);
        const out = generateShipped({ ...o, focus: BENCH });
        const limited = findingsOf(out.plan, 'FOCUS_LIMITED');
        if (familySessions(out.plan, out.db) <= familySessions(plain.plan, plain.db)) {
          assert.equal(limited.length, 1, 'the focus adds no session, and says so');
          assert.equal(limited[0].severity, 'tradeoff');
        }
        if (goals.includes('strength') && limited.length > 0 && limited[0].params.exposures >= 2) assert.ok(limited[0].params.baseline >= 2, JSON.stringify(limited[0].params));
        const variants = out.plan.sessions.flatMap((s) => s.exercises).filter((x) => x.entryId !== 'barbell_bench_press' && out.db.entries.get(x.entryId).liftFamily === 'bench_press');
        assert.ok(variants.length >= 1, `a close variant: ${out.plan.sessions.map((s) => s.exercises.map((x) => x.entryId).join(',')).join(' | ')}`);
      });
    }
  }
});

// R-06-012 (Stage 7 audit) reading, DESIGN.md 16.4 #5 (the lead records it): "fewer, heavier sets" for a strength goal
// is the band floor for every muscle (goal anchor 0, below the mass goal's mid-band target) and the main lifts at fixed
// sets.main in the strength range (1-6 reps) instead of grown double-progression sets at 6 or more. The weekly sets a
// main lift's muscles end with are not guaranteed below a time-limited mass plan's: the strength goal trains its main
// lifts in more sessions (R-06-071), and a mass plan at a short cap may not reach its own target.
describe('strength: fewer, heavier sets on the main lifts (R-06-012 as DESIGN.md 16.4 #5 reads it, shipped database)', () => {
  for (const [planType, days] of [['upper_lower', 4], ['full_body', 3]]) {
    test(`${planType} ${days} days at 75 min: every strength target at the floor, below the mass target; main lifts fixed at sets.main in 1-6 reps, where a mass plan prescribes the same lifts at 6 reps or more`, () => {
      const o = { level: 'intermediate', days, planType, cap: 75 };
      const strength = generateShipped({ ...o, goals: ['strength'] });
      const mass = generateShipped({ ...o, goals: ['mass'] });
      const setsMain = strength.rules.get('sets.main').other;
      const [lo, hi] = strength.rules.get('loadReps.strengthReps');
      for (const m of MAJORS) {
        assert.equal(weeklyOf(strength.plan, m).target, weeklyOf(strength.plan, m).floor, m);
        assert.ok(weeklyOf(strength.plan, m).target < weeklyOf(mass.plan, m).target, m);
      }
      const mains = strength.plan.sessions.flatMap((s) => s.exercises).filter((x) => x.slot?.lock === 'strengthMain');
      assert.ok(mains.length >= 4);
      for (const x of mains) {
        assert.equal(workingSetsOf(x), setsMain, x.entryId);
        const r = rangeOf(x.repRange);
        assert.ok(r[0] >= lo && r[1] <= hi, `${x.entryId}: ${r} within ${lo}-${hi}`);
      }
      const ids = new Set(mains.map((x) => x.entryId));
      for (const x of mass.plan.sessions.flatMap((s) => s.exercises).filter((y) => ids.has(y.entryId))) assert.ok(rangeOf(x.repRange)[0] >= 6, `${x.entryId} in the mass plan: ${rangeOf(x.repRange)}`);
    });
  }
});

// R-06-009 (Stage 7 audit) with DESIGN.md 16.4 #13 (the lead records it): a beginner's band is 6 to 10 sets. Where the
// cap holds it, the plan reaches it or prices the one change that does while keeping the cap (here a seventh exercise,
// the beginner's exercise count being what binds); at persona 1's 45 minutes the cap wins (BRIEF §1), each shortfall a
// VOLUME_BELOW_FLOOR decision for time that the user accepts or settles with an option.
describe('the beginner band: met when the cap holds it, a priced decision when it does not (R-06-009, shipped database)', () => {
  const P1 = { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body' };
  for (const cap of [60, 90]) {
    test(`full body 3 days at ${cap} min: every major muscle within 6-10 sets, or a recommended option that keeps the cap reaches it`, () => {
      const { plan } = generateShipped({ ...P1, cap });
      for (const m of MAJORS) assert.deepEqual([weeklyOf(plan, m).floor, weeklyOf(plan, m).ceiling], [6, 10], m);
      const short = findingsOf(plan, 'VOLUME_BELOW_FLOOR');
      if (short.length === 0) return;
      const option = (plan.options ?? []).find((o) => o.recommended);
      assert.ok(option, 'a recommended option');
      assert.equal(option.status, 'ok');
      assert.equal(Object.hasOwn(option.change, 'sessionCapMin'), false, 'it keeps the cap');
    });
  }

  test('at 45 minutes each muscle below its floor is a decision for time, and the plan stays within the cap', () => {
    const { plan } = generateShipped({ ...P1, cap: 45 });
    const short = findingsOf(plan, 'VOLUME_BELOW_FLOOR');
    assert.ok(short.length > 0);
    for (const f of short) assert.deepEqual([f.severity, f.params.cause], ['decision', 'time'], scopeOf(f).muscle);
    for (const s of plan.sessions) assert.ok(s.estimatedSec <= plan.budget.budgetSec, s.key);
  });
});
