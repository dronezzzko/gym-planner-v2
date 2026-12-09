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
  shippedContext,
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

  // Stage 7 R-06-047 and R-06-048 (the lead's rules of the Stage 7 round 2: a focus never takes a floor the plan without
  // it meets and is limited and disclosed instead; a focus muscle never ends below its volume without the focus): a
  // room for both arms in every session would take the side delts' slots and time (7.5 of a floor of 10), and every
  // session holds its 8 exercises at this cap. Both arms still get direct work and the focus adds volume; each arm
  // gains over the plan without the focus or keeps that volume with FOCUS_LIMITED naming the side delts' floor it
  // keeps; no other muscle is crowded out.
  test('two focus muscles both get room without crowding out a floor: direct work for each, the volume without the focus or more (FOCUS_LIMITED where a gain would take a floor), every other floor kept', () => {
    const plain = generate(base).plan;
    const plan = generate({ ...base, focus: { kind: 'muscle', muscles: ['biceps', 'triceps'], preferEmphasis: [] } }).plan;
    for (const m of ['biceps', 'triceps']) {
      assert.ok(plan.sessions.some((s) => s.exercises.some((x) => entryOf(x.entryId).muscles.primary.includes(m))), `${m}: direct work`);
      const [now, was] = [weeklyOf(plan, m).sets, weeklyOf(plain, m).sets];
      assert.ok(now >= was, `${m}: ${now} >= ${was}`);
      if (now > was) continue;
      const limited = findingsWith(plan, 'FOCUS_LIMITED', { muscle: m });
      assert.equal(limited.length, 1, `${m}: no gain, and FOCUS_LIMITED says why`);
      assert.equal(limited[0].severity, 'tradeoff');
      assert.ok(limited[0].params.floors.includes('side_delts'), JSON.stringify(limited[0].params));
    }
    assert.ok(['biceps', 'triceps'].some((m) => weeklyOf(plan, m).sets > weeklyOf(plain, m).sets), 'the focus adds volume');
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
  // A focus muscle gains over the plan without the focus or, where a gain would take a floor that plan meets (the lead's
  // rule for R-06-047), keeps its volume and FOCUS_LIMITED says so; the focus as a whole adds volume.
  for (const [name, run, o, focus, top] of cases) {
    test(`${name}: every focus muscle gains over the plan without the focus or is FOCUS_LIMITED${top ? ', and sits in the band\'s top half' : ', its shortfall disclosed'}; no other floor is lost`, () => {
      const plain = run(o).plan;
      const plan = run({ ...o, focus }).plan;
      assert.ok(focus.muscles.some((m) => weeklyOf(plan, m).sets > weeklyOf(plain, m).sets), 'the focus adds volume');
      for (const m of focus.muscles) {
        const w = weeklyOf(plan, m);
        assert.ok(w.sets >= weeklyOf(plain, m).sets, `${m}: ${w.sets} >= ${weeklyOf(plain, m).sets}`);
        if (w.sets === weeklyOf(plain, m).sets) assert.equal(findingsWith(plan, 'FOCUS_LIMITED', { muscle: m }).length, 1, `${m}: no gain, and FOCUS_LIMITED says why`);
        if (top) assert.ok(w.sets >= (w.floor + w.ceiling) / 2, `${m}: ${w.sets} at least the band's middle ${(w.floor + w.ceiling) / 2}`);
        else if (w.target - w.sets >= 1) assert.equal(findingsWith(plan, 'VOLUME_BELOW_TARGET', { muscle: m }).length, 1, `${m}: the shortfall is a trade-off with its cause`);
      }
      for (const m of MAJORS.filter((x) => !focus.muscles.includes(x))) {
        const w = weeklyOf(plan, m);
        if (weeklyOf(plain, m).sets >= w.floor) assert.ok(w.sets >= w.floor, `${m}: ${w.sets} of a floor of ${w.floor}`);
      }
    });
  }

  // The lead's rule for R-06-047 (Stage 7 round 2): a focus no longer takes a floor the plan without it meets, so a
  // shortfall outside the focus is often the profile's own. The plan without the focus is priced only when it settles a
  // decision the focus plan leaves open or meets a floor the focus plan leaves short (options.mjs; D-101, the Stage 7
  // re-audit's bench focus moved a shortfall from one muscle to another with no option priced): here once where the
  // plan without the focus is short of the same floors, once where a bench focus's heavy exposure, its least practice,
  // still costs a floor at 60 minutes (FOCUS_LIMITED `takes`). The Stage 7 final round changed the second profile
  // (advanced lean full body 3 days at 75 minutes before): a performance focus now limits its practice to keep the
  // floors of the plan without it, and there it keeps every one.
  test('a focus that leaves a muscle outside it below its floor prices the plan without the focus exactly when that plan settles a decision or meets a floor the focus plan misses, never recommended (R-06-047)', () => {
    const BENCH = { kind: 'performance', entryId: 'barbell_bench_press' };
    const priced = [];
    for (const o of [{ level: 'beginner', goals: ['mass'], days: 2, planType: 'full_body', cap: 60 }, { level: 'intermediate', goals: ['mass'], days: 4, planType: 'full_body', cap: 60 }]) {
      const { plan } = generateShipped({ ...o, focus: BENCH });
      const plain = generateShipped(o).plan;
      assert.ok(findingsOf(plan, 'VOLUME_BELOW_FLOOR').some((f) => f.params.class === undefined), `${JSON.stringify(o)}: a muscle outside the focus is short`);
      const taken = MAJORS.some((m) => weeklyOf(plan, m).sets < weeklyOf(plan, m).floor && weeklyOf(plain, m).sets >= weeklyOf(plain, m).floor);
      const settles = plain.validation.blocking.length < plan.validation.blocking.length || taken;
      const without = (plan.options ?? []).filter((x) => x.change.focus === null);
      assert.equal(without.length, settles ? 1 : 0, JSON.stringify(o));
      if (settles) {
        assert.equal(without[0].recommended, false);
        assert.deepEqual(Object.keys(without[0].change), ['focus']);
        assert.deepEqual(without[0].decisions, plain.validation.blocking);
      }
      priced.push(settles);
    }
    assert.deepEqual(priced, [false, true], 'one profile of each kind');
  });

  test('an ok plan or a plan without a focus prices no option that drops the focus', () => {
    const { plan } = generateShipped({ level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 45 });
    assert.ok((plan.options ?? []).length > 0);
    assert.ok(plan.options.every((o) => !Object.hasOwn(o.change, 'focus')));
  });
});

// The lead's rules for R-06-047, R-06-048, R-06-010 and R-06-009 (Stage 7 round 2; BRIEF §6 Volume, Focus and Balance,
// §1's order), as properties over a bounded sample of the Stage 7 re-audit's sweep on the shipped database (3 levels x
// 4 goal sets x 4 caps x 9 splits x the 12 major muscles and the arms): a fixed rotation through every level, goal
// set, split, cap and focus, plus the profiles the re-audit names. (1) A muscle outside a muscle focus whose floor the
// plan without the focus meets keeps it. (2) A focus muscle never ends below its volume without the focus. Where the
// focus's own slot at the front of its sessions would cost either, that session keeps the order of the plan without
// the focus (FOCUS_LIMITED `order`; the Stage 7 re-audit's last round changed rules 1 and 2, which accepted
// FOCUS_LIMITED `takes` and `without` before; D-101). (3) A floor, or a focus or assistance target, is never left short
// for want of sets (cause `sets`) while a session that may train the muscle has room for another exercise (the auto
// count, raised to the structure's smallest count). A FOCUS_LIMITED `floors` list names muscles the plan holds at or
// above their floor.
describe('focus and floors over a sample of the shipped database (R-06-047, R-06-048, R-06-010, R-06-009)', () => {
  const LEVELS = ['beginner', 'intermediate', 'advanced'];
  const GOALS = [['mass'], ['lean'], ['strength'], ['mass', 'strength']];
  const SPLITS = [['full_body', 2], ['full_body', 3], ['full_body', 4], ['upper_lower', 4], ['balanced', 4], ['balanced', 5], ['balanced', 6], ['push_pull_legs', 3], ['push_pull_legs', 6]];
  const CAPS = [45, 60, 75, 90];
  const FOCI = [...MAJORS.map((m) => [m]), ['biceps', 'triceps']];
  const sample = Array.from({ length: 24 }, (_, i) => [
    { level: LEVELS[i % 3], goals: GOALS[i % 4], planType: SPLITS[i % 9][0], days: SPLITS[i % 9][1], cap: CAPS[(i * 3) % 4] },
    FOCI[(i * 5) % 13],
  ]);
  const named = [
    [{ level: 'intermediate', goals: ['mass', 'strength'], planType: 'full_body', days: 3, cap: 90 }, ['glutes']],
    [{ level: 'intermediate', goals: ['mass'], planType: 'upper_lower', days: 4, cap: 60 }, ['lats']],
    [{ level: 'intermediate', goals: ['mass'], planType: 'balanced', days: 5, cap: 90 }, ['biceps', 'triceps']],
    [{ level: 'beginner', goals: ['mass'], planType: 'full_body', days: 2, cap: 90 }, ['hamstrings']],
    [{ level: 'beginner', goals: ['lean'], planType: 'upper_lower', days: 4, cap: 75 }, ['glutes']],
    [{ level: 'intermediate', goals: ['mass'], planType: 'balanced', days: 6, cap: 90 }, ['triceps']],
    [{ level: 'advanced', goals: ['mass', 'strength'], planType: 'balanced', days: 6, cap: 90 }, ['biceps']],
    [{ level: 'intermediate', goals: ['mass'], planType: 'push_pull_legs', days: 3, cap: 75 }, ['biceps', 'triceps']],
    [{ level: 'beginner', goals: ['mass'], planType: 'full_body', days: 3, cap: 75 }, ['biceps', 'triceps']],
    [{ level: 'advanced', goals: ['lean'], planType: 'full_body', days: 3, cap: 90 }, ['glutes']],
  ];
  const pairs = [...sample, ...named].map(([o, muscles]) => ({ o, muscles, label: `${o.level} ${o.goals.join('+')} ${o.planType} ${o.days} days at ${o.cap} min, ${muscles.join('+')} focus` }));
  const run = ({ o, muscles }) => ({ plain: generateShipped(o).plan, plan: generateShipped({ ...o, focus: { kind: 'muscle', muscles, preferEmphasis: [] } }).plan });

  test('rule 1: a muscle outside the focus keeps every floor the plan without the focus meets', () => {
    for (const p of pairs) {
      const { plain, plan } = run(p);
      for (const m of MAJORS.filter((x) => !p.muscles.includes(x))) {
        const [was, now] = [weeklyOf(plain, m), weeklyOf(plan, m)];
        if (was.sets < was.floor) continue;
        assert.ok(now.sets >= now.floor, `${p.label}: ${m} ${was.sets} -> ${now.sets} of a floor of ${now.floor}`);
      }
    }
  });

  test('rule 2: a focus muscle never ends below its volume without the focus', () => {
    for (const p of pairs) {
      const { plain, plan } = run(p);
      for (const m of p.muscles) {
        const [was, now] = [weeklyOf(plain, m).sets, weeklyOf(plan, m).sets];
        assert.ok(now >= was, `${p.label}: ${m} ${was} -> ${now}`);
      }
    }
  });

  test('rule 3: no floor, focus or assistance target is short for want of sets while a session that may train the muscle has room for another exercise', () => {
    const R = shippedContext().rules;
    const kinds = R.get('split.kinds');
    const checked = new Set();
    for (const p of pairs) {
      for (const [plan, o] of Object.entries(run(p)).map(([, x]) => [x, p.o])) {
        const key = canonical(plan.sessions.map((s) => s.exercises.map((x) => x.entryId)));
        if (checked.has(key)) continue;
        checked.add(key);
        const cap = Math.max(R.get('generator.countAutoMax')[o.level], plan.exerciseCount.smallestCount);
        for (const f of plan.findings) {
          const counted = f.code === 'VOLUME_BELOW_FLOOR' || (f.code === 'VOLUME_BELOW_TARGET' && ['focus', 'assist'].includes(f.params.class));
          if (!counted || f.params.cause !== 'sets') continue;
          const m = scopeOf(f).muscle;
          const room = plan.sessions.filter((s) => (kinds[s.kind].muscles === 'all' || kinds[s.kind].muscles.includes(m)) && s.exercises.length < cap);
          assert.deepEqual(room.map((s) => s.key), [], `${p.label}: ${f.code} ${m} for sets with room`);
        }
      }
    }
  });

  test('FOCUS_LIMITED floors names muscles the plan holds at or above their floor, and the finding is a trade-off with the focus muscle\'s sets and target', () => {
    let seen = 0;
    for (const p of pairs) {
      const { plan } = run(p);
      for (const f of findingsOf(plan, 'FOCUS_LIMITED')) {
        seen += 1;
        assert.equal(f.severity, 'tradeoff');
        const w = weeklyOf(plan, scopeOf(f).muscle);
        assert.deepEqual([f.params.sets, f.params.target], [w.sets, w.target], p.label);
        for (const m of f.params.floors ?? []) assert.ok(weeklyOf(plan, m).sets >= weeklyOf(plan, m).floor, `${p.label}: ${m}`);
      }
    }
    assert.ok(seen > 0, 'the sample holds a limited focus');
  });

  // R-06-009 (the re-audit's beginner push/pull/legs 3 days, calves and side delts 4 for sets with time and a free slot
  // left): the floor takes a second isolation exercise in the only session that may train the muscle.
  for (const goals of [['mass'], ['lean']]) {
    for (const cap of [60, 75, 90]) {
      test(`beginner ${goals.join('+')} push/pull/legs 3 days at ${cap} min: every major within the beginner band's floor of 6`, () => {
        const { plan } = generateShipped({ level: 'beginner', goals, days: 3, planType: 'push_pull_legs', cap });
        for (const m of MAJORS) assert.ok(weeklyOf(plan, m).sets >= 6, `${m}: ${weeklyOf(plan, m).sets}`);
        assert.deepEqual(findingsOf(plan, 'VOLUME_BELOW_FLOOR'), []);
      });
    }
  }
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
        // The practice form of FOCUS_LIMITED (scope {entryId}); its volume form (scope {muscle}, R-06-047) may stand
        // beside it.
        const limited = findingsOf(out.plan, 'FOCUS_LIMITED').filter((f) => scopeOf(f).entryId !== undefined);
        if (familySessions(out.plan, out.db) <= familySessions(plain.plan, plain.db)) {
          assert.equal(limited.length, 1, 'the focus adds no session, and says so');
          assert.equal(limited[0].severity, 'tradeoff');
        }
        if (goals.includes('strength') && limited.length > 0 && limited[0].params.exposures >= 2) assert.ok(limited[0].params.baseline >= 2, JSON.stringify(limited[0].params));
        // R-06-047 (Stage 7 final round) changed the last assertion, which asked for a close variant in every profile:
        // time allows one only where it takes no floor the plan without the focus meets; otherwise the practice is
        // limited and its FOCUS_LIMITED names the floors it keeps (`floors`).
        const variants = out.plan.sessions.flatMap((s) => s.exercises).filter((x) => x.entryId !== 'barbell_bench_press' && out.db.entries.get(x.entryId).liftFamily === 'bench_press');
        const keptFloors = limited[0]?.params.floors ?? [];
        assert.ok(variants.length >= 1 || keptFloors.length > 0, `a close variant: ${out.plan.sessions.map((s) => s.exercises.map((x) => x.entryId).join(',')).join(' | ')}`);
        for (const m of keptFloors) assert.ok(weeklyOf(out.plan, m).sets >= weeklyOf(out.plan, m).floor, `${m}: a floor the limited practice keeps`);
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

// The Stage 7 re-audit's generator residuals (R-06-047, R-06-009, R-06-010) and D-098, as properties over bounded
// samples of the shipped database (seconds to run; the full sweeps are in docs/design/generator.md 2.4 and 2.9).
describe('Stage 7 final round: the re-audit\'s generator residuals over samples of the shipped database (R-06-047, R-06-009, R-06-010, D-098)', () => {
  const BENCH = { kind: 'performance', entryId: 'barbell_bench_press' };
  const limitedOf = (plan) => findingsOf(plan, 'FOCUS_LIMITED');

  // R-06-047 (1): a bench focus takes no floor the plan without the focus meets: it locks fewer exposures of the lift
  // (FOCUS_LIMITED {entryId} with the floors that keeps), and where even its heavy exposure costs one, FOCUS_LIMITED
  // {muscle} `takes` names it. The sample holds the re-audit's two examples (full body 4 and upper/lower 4 at 60 minutes,
  // whose plans without the focus are ok) and profiles where the focus's practice was limited or still takes a floor.
  const benchSample = [
    { level: 'intermediate', goals: ['mass'], planType: 'full_body', days: 4, cap: 60 },
    { level: 'intermediate', goals: ['mass'], planType: 'upper_lower', days: 4, cap: 60 },
    { level: 'intermediate', goals: ['lean'], planType: 'full_body', days: 3, cap: 75 },
    { level: 'beginner', goals: ['strength'], planType: 'full_body', days: 2, cap: 75 },
    { level: 'advanced', goals: ['mass'], planType: 'balanced', days: 5, cap: 45 },
  ];
  const label = (o) => `${o.level} ${o.goals.join('+')} ${o.planType} ${o.days} days at ${o.cap} min`;

  test('R-06-047: a bench focus keeps every floor the plan without the focus meets, or FOCUS_LIMITED takes names it; a limited practice names the floors it keeps', () => {
    for (const o of benchSample) {
      const plain = generateShipped(o).plan;
      const { plan } = generateShipped({ ...o, focus: BENCH });
      const takes = new Set(limitedOf(plan).flatMap((f) => f.params.takes ?? []));
      for (const m of MAJORS) {
        const [was, now] = [weeklyOf(plain, m), weeklyOf(plan, m)];
        if (was.sets < was.floor || now.sets >= now.floor) continue;
        assert.ok(takes.has(m), `${label(o)}: ${m} ${was.sets} -> ${now.sets} of a floor of ${now.floor}, undisclosed`);
      }
      for (const f of limitedOf(plan).filter((x) => scopeOf(x).entryId !== undefined && x.params.floors)) {
        assert.ok(f.params.exposures < f.params.wanted && f.params.exposures >= 1, `${label(o)}: ${JSON.stringify(f.params)}`);
        for (const m of f.params.floors) assert.ok(weeklyOf(plan, m).sets >= weeklyOf(plan, m).floor, `${label(o)}: ${m} is a floor the limit keeps`);
      }
      assert.ok(plan.sessions.some((s) => s.exercises.some((x) => x.entryId === 'barbell_bench_press' && x.slot?.lock === 'perfHeavy')), `${label(o)}: the lift keeps its heavy exposure`);
    }
  });

  test('R-06-047, the re-audit\'s example: intermediate mass full body 4 days at 60 minutes keeps side delts, abs and rear delts at their floors by locking the bench in two sessions of four', () => {
    const o = benchSample[0];
    const plain = generateShipped(o).plan;
    const { plan } = generateShipped({ ...o, focus: BENCH });
    assert.equal(plain.status, 'ok');
    for (const m of ['side_delts', 'abs', 'rear_delts', 'calves']) assert.ok(weeklyOf(plan, m).sets >= weeklyOf(plan, m).floor, `${m}: ${weeklyOf(plan, m).sets}`);
    const practice = findingsWith(plan, 'FOCUS_LIMITED', { entryId: 'barbell_bench_press' });
    assert.deepEqual(practice.map((f) => [f.severity, f.params.exposures, f.params.wanted]), [['tradeoff', 2, 4]]);
    assert.ok(practice[0].params.floors.includes('side_delts'), JSON.stringify(practice[0].params));
    // The heavy exposure still costs biceps one set at 60 minutes: disclosed, and the plan without the focus priced.
    assert.ok(findingsOf(plan, 'FOCUS_LIMITED').some((f) => f.params.takes?.includes('biceps')));
    assert.ok((plan.options ?? []).some((x) => x.change.focus === null && x.status === 'ok' && x.recommended === false));
  });

  // R-06-009 (2): the lead's rule of the Stage 7 final round: a beginner's floor short for want of sets while a session
  // has the time is given the sets or an exercise beyond the engine-chosen count before a decision, so every floor a
  // beginner's plan leaves short is short for time; the count it raises is the plan's smallest count, reported, and
  // read by the validator as the plan's own (no COUNT_REDUCED).
  test('R-06-009: beginner full body 2 and 3, balanced 2 and 3 and push/pull/legs 3 at 60 to 90 minutes leave a floor short only for time, and a raised count is reported and valid', () => {
    const autoMax = shippedContext().rules.get('generator.countAutoMax').beginner;
    for (const goals of [['strength'], ['mass', 'strength'], ['mass'], ['lean']]) {
      for (const [planType, days] of [['full_body', 2], ['full_body', 3], ['balanced', 2], ['balanced', 3], ['push_pull_legs', 3]]) {
        for (const cap of [60, 75, 90]) {
          const o = { level: 'beginner', goals, planType, days, cap };
          const { plan } = generateShipped(o);
          for (const f of findingsOf(plan, 'VOLUME_BELOW_FLOOR')) assert.equal(f.params.cause, 'time', `${label(o)}: ${scopeOf(f).muscle} ${f.params.sets}`);
          const counts = plan.sessions.map((s) => s.exercises.length);
          assert.ok(Math.max(...counts) <= Math.max(autoMax, plan.exerciseCount.smallestCount), `${label(o)}: ${counts}`);
          if (Math.max(...counts) > autoMax) assert.equal(findingsWith(plan, 'AUTO_COUNT_RAISED').length, 1, label(o));
          assert.equal(plan.validation.blocking.some((k) => k.startsWith('COUNT_')), false, `${label(o)}: ${plan.validation.blocking}`);
        }
      }
    }
  });

  // The first floor beyond the count is a structural slot (rotation, reason floor) in a session of structural slots
  // only; it raises the plan's smallest count to 7, which every session may then hold, so the other two floors open
  // their exercise in the other sessions as Open does.
  test('R-06-009: the re-audit\'s beginner strength full body 3 days at 75 minutes reaches every arm and shoulder floor with a seventh exercise in each session', () => {
    const { plan } = generateShipped({ level: 'beginner', goals: ['strength'], planType: 'full_body', days: 3, cap: 75 });
    for (const m of ['triceps', 'biceps', 'side_delts']) assert.ok(weeklyOf(plan, m).sets >= 6, `${m}: ${weeklyOf(plan, m).sets}`);
    const floors = plan.sessions.flatMap((s) => s.exercises.filter((x) => x.slot?.reason === 'floor').map((x) => [s.key, x.slot.type, x.slot.muscle]));
    assert.equal(floors.length, 1);
    assert.equal(floors[0][1], 'rotation');
    assert.deepEqual(plan.sessions.map((s) => s.exercises.length), [7, 7, 7]);
    assert.deepEqual(findingsWith(plan, 'AUTO_COUNT_RAISED').map((f) => f.params), [{ autoMax: 6, smallestCount: 7 }]);
    for (const s of plan.sessions) assert.ok(s.estimatedSec <= plan.budget.budgetSec, s.key);
  });

  // R-06-009 (3): a beginner's glutes are kept within the band where the structure allows. Four full-body sessions each
  // need a hip-dominant lift, and every hinge a beginner may do trains the glutes as a primary muscle (Stage 6 FR-01
  // keeps it so), so the least the structure gives is 4 x 2 x 1 + 4 x 2 x 1/2 = 12 sets: the knee anchors are glute
  // secondary (the belt squat, glutes primary, gave 13 before), and 12 stays a disclosed decision.
  test('R-06-009: a beginner\'s full body 4 holds the glutes at the structure\'s least of 12, every knee anchor glute-secondary and every hip anchor a glute or hamstring lift', () => {
    for (const goals of [['mass'], ['lean']]) {
      for (const cap of [45, 60, 75, 90]) {
        const o = { level: 'beginner', goals, planType: 'full_body', days: 4, cap };
        const { plan, db } = generateShipped(o);
        assert.equal(weeklyOf(plan, 'glutes').sets, 12, label(o));
        assert.deepEqual(findingsWith(plan, 'VOLUME_ABOVE_CEILING', { muscle: 'glutes' }).map((f) => [f.params.sets, f.params.cause]), [[12, 'structure']], label(o));
        for (const s of plan.sessions) {
          const knee = db.entries.get(s.exercises.find((x) => x.slot?.anchor === 'knee').entryId);
          const hip = db.entries.get(s.exercises.find((x) => x.slot?.anchor === 'hip').entryId);
          assert.ok(!knee.muscles.primary.includes('glutes') && knee.muscles.secondary.includes('glutes'), `${label(o)} ${s.key}: ${knee.id}`);
          assert.ok(hip.muscles.primary.some((m) => ['glutes', 'hamstrings'].includes(m)), `${label(o)} ${s.key}: ${hip.id}`);
        }
        assert.ok(plan.sessions.some((s) => s.exercises.some((x) => x.slot?.anchor === 'knee' && x.because === 'ceiling')), `${label(o)}: an anchor gave way for the ceiling`);
      }
    }
  });

  test('R-06-009: where a beginner\'s glutes stay above their ceiling, no knee anchor the selection chose trains them as a primary muscle (a glute-secondary knee lift is in the pool)', () => {
    for (const goals of [['strength'], ['mass', 'strength'], ['mass']]) {
      for (const [planType, days] of [['full_body', 2], ['full_body', 3], ['full_body', 4], ['upper_lower', 4], ['balanced', 5], ['push_pull_legs', 6]]) {
        const o = { level: 'beginner', goals, planType, days, cap: 60 };
        const { plan, db } = generateShipped(o);
        if (findingsWith(plan, 'VOLUME_ABOVE_CEILING', { muscle: 'glutes' }).length === 0) continue;
        for (const s of plan.sessions) {
          for (const x of s.exercises.filter((y) => y.slot?.anchor === 'knee' && y.slot.lock === undefined && y.slot.pinned !== true)) {
            assert.ok(!db.entries.get(x.entryId).muscles.primary.includes('glutes'), `${label(o)} ${s.key}: ${x.entryId}`);
          }
        }
      }
    }
  });

  // D-098 (amends D-092): a focus below its target opens the out-of-order escalation as a floor does. An intermediate's
  // push/pull/legs week of six days at 60 minutes meets every floor in exercise order; its quads focus stood at 15 of 20
  // in mode 2 before. The escalation's mode 4 gives it 18 with one out-of-order pair, reported; the same profile without
  // the focus does not escalate.
  test('D-098: a focus below its target takes the escalation\'s out-of-order pair, reported as SUPERSET_OUT_OF_ORDER; without the focus the plan stays in order', () => {
    const o = { level: 'intermediate', goals: ['mass'], planType: 'push_pull_legs', days: 6, cap: 60 };
    const plain = generateShipped(o).plan;
    const { plan } = generateShipped({ ...o, focus: { kind: 'muscle', muscles: ['quads'], preferEmphasis: [] } });
    assert.ok(plain.budget.timeMode <= 2, `without the focus: mode ${plain.budget.timeMode}`);
    assert.deepEqual(findingsOf(plain, 'SUPERSET_OUT_OF_ORDER'), []);
    assert.equal(plan.budget.timeMode, 4);
    assert.equal(plan.status, 'ok');
    assert.deepEqual(findingsOf(plan, 'VOLUME_BELOW_FLOOR'), []);
    assert.equal(weeklyOf(plan, 'quads').sets, 18);
    const pairs = findingsOf(plan, 'SUPERSET_OUT_OF_ORDER');
    assert.equal(pairs.length, 1);
    assert.equal(pairs[0].severity, 'tradeoff');
  });
});

// The Stage 7 re-audit's last focus residuals (R-06-047, R-06-048; D-100, D-101) on the shipped database, one or two
// profiles of each finding. A muscle focus never leaves a focus muscle below its volume in the plan without the focus
// (R-06-048 (a) to (d): triceps 10.5 -> 9.5 at 60 minutes, triceps 6 -> 4.5, rear delts 10.5 -> 9.5, calves 10 -> 8)
// and never takes another major muscle's floor that plan meets (R-06-047 (2): rear delts, quads, calves). Where the
// focus exercise's freshest slot (generator.md 2.10 step 1) would cost a session the time the plan without the focus
// filled, that session keeps the order of the plan without the focus and FOCUS_LIMITED `order` names it (2.9, the kept
// way in the reference's order). Wherever a focus, muscle or performance, leaves a major muscle below a floor the plan
// without the focus meets, the options price the plan without the focus, never recommended (2.12; R-06-047 (1): the
// bench focus's rear delts in two full-body sessions at 90 minutes, its chest in push/pull/legs 3 at 75 and 90).
describe('the re-audit\'s focus residuals: a muscle focus keeps its volume and every floor of the plan without it, and a floor a focus takes prices that plan (R-06-047, R-06-048, shipped database)', () => {
  const muscle = (...muscles) => ({ kind: 'muscle', muscles, preferEmphasis: [] });
  const BENCH = { kind: 'performance', entryId: 'barbell_bench_press' };
  const label = (o, focus) => `${o.level} ${o.goals.join('+')} ${o.planType} ${o.days} days at ${o.cap} min, ${focus.muscles?.join('+') ?? focus.entryId} focus`;
  const meets = (plan, m) => weeklyOf(plan, m).sets >= weeklyOf(plan, m).floor;
  // [profile, focus, the re-audit's finding and numbers before this round]
  const muscleCases = [
    [{ level: 'intermediate', goals: ['mass'], planType: 'upper_lower', days: 4, cap: 60 }, muscle('triceps'), 'R-06-048 (a), triceps 10.5 -> 9.5, ok -> needsDecision'],
    [{ level: 'advanced', goals: ['lean'], planType: 'balanced', days: 4, cap: 60 }, muscle('triceps'), 'R-06-048 (a), triceps 10.5 -> 9.5, ok -> needsDecision'],
    [{ level: 'intermediate', goals: ['strength'], planType: 'full_body', days: 4, cap: 45 }, muscle('triceps'), 'R-06-048 (b), triceps 6 -> 4.5'],
    [{ level: 'advanced', goals: ['mass', 'strength'], planType: 'full_body', days: 4, cap: 45 }, muscle('biceps', 'triceps'), 'R-06-048 (b), triceps 6 -> 4.5'],
    [{ level: 'intermediate', goals: ['mass'], planType: 'upper_lower', days: 4, cap: 45 }, muscle('rear_delts'), 'R-06-048 (c), rear delts 10.5 -> 9.5'],
    [{ level: 'intermediate', goals: ['mass'], planType: 'balanced', days: 6, cap: 45 }, muscle('calves'), 'R-06-048 (d), calves 10 -> 8'],
    [{ level: 'advanced', goals: ['lean'], planType: 'push_pull_legs', days: 6, cap: 45 }, muscle('calves'), 'R-06-048 (d), calves 10 -> 8'],
    [{ level: 'intermediate', goals: ['strength'], planType: 'full_body', days: 3, cap: 75 }, muscle('lats'), 'R-06-047 (2), rear delts 10.5 -> 9.5'],
    [{ level: 'intermediate', goals: ['mass'], planType: 'balanced', days: 5, cap: 45 }, muscle('calves'), 'R-06-047 (2), quads 10 -> 9'],
    [{ level: 'beginner', goals: ['mass'], planType: 'full_body', days: 2, cap: 60 }, muscle('side_delts'), 'R-06-047 (2), calves 6 -> 5'],
  ];

  for (const [o, focus, finding] of muscleCases) {
    test(`${label(o, focus)} (${finding}): each focus muscle ends at least at its volume without the focus, every floor that plan meets is kept, and an ok plan without the focus stays ok`, () => {
      const plain = generateShipped(o).plan;
      const { plan } = generateShipped({ ...o, focus });
      for (const m of focus.muscles) assert.ok(weeklyOf(plan, m).sets >= weeklyOf(plain, m).sets, `${m} ${weeklyOf(plain, m).sets} -> ${weeklyOf(plan, m).sets}`);
      for (const m of MAJORS.filter((x) => !focus.muscles.includes(x))) {
        if (meets(plain, m)) assert.ok(meets(plan, m), `${m} ${weeklyOf(plain, m).sets} -> ${weeklyOf(plan, m).sets} of a floor of ${weeklyOf(plan, m).floor}`);
      }
      if (plain.status === 'ok') assert.equal(plan.status, 'ok');
    });
  }

  // Independent review, 2026-12-09: FOCUS_LIMITED `order` names only sessions in which, as laid out, the focus muscle's
  // first exercise comes after work other than a strength main lift or a performance focus's heavy lift (the validator's
  // ORDER_FOCUS_LATE rule), since the skill tells the user that the focus exercise does not go first there.
  for (const [o, focus, finding] of muscleCases) {
    test(`${label(o, focus)} (${finding}): every session FOCUS_LIMITED order names has its focus exercise after other work`, () => {
      const { plan, db } = generateShipped({ ...o, focus });
      for (const f of findingsOf(plan, 'FOCUS_LIMITED').filter((x) => Array.isArray(x.params?.order))) {
        const m = scopeOf(f).muscle;
        for (const key of f.params.order) {
          const ex = sessionOf(plan, key).exercises;
          const first = ex.findIndex((x) => db.entries.get(x.entryId).muscles.primary.includes(m));
          assert.ok(first > 0, `${m} in ${key}: first at ${first}`);
          assert.ok(ex.slice(0, first).some((x) => x.because !== 'lock'), `${m} in ${key}: only main lifts before it`);
        }
      }
    });
  }

  // R-06-048 (a): the triceps exercise put first in upper day A broke the pair that let the plan without the focus fit
  // 60 minutes, and the time came out of the triceps (9.5 sets, below their floor of 10). Day A now keeps the order of
  // the plan without the focus and says so; every other session with a triceps exercise still opens with it.
  test('R-06-048 (a): intermediate mass upper/lower 4 days at 60 minutes with a triceps focus keeps the triceps at 10.5 sets; the session that keeps the order without the focus is named, the others open with the focus', () => {
    const [o, focus] = muscleCases[0];
    const { plan, db } = generateShipped({ ...o, focus });
    assert.equal(plan.status, 'ok');
    assert.equal(weeklyOf(plan, 'triceps').sets, 10.5);
    const limited = findingsWith(plan, 'FOCUS_LIMITED', { muscle: 'triceps' });
    assert.equal(limited.length, 1);
    assert.equal(limited[0].severity, 'tradeoff');
    const kept = limited[0].params.order;
    assert.ok(Array.isArray(kept) && kept.length > 0, JSON.stringify(limited[0].params));
    const triceps = (x) => db.entries.get(x.entryId).muscles.primary.includes('triceps');
    for (const key of kept) assert.ok(sessionOf(plan, key).exercises.some(triceps), `${key} holds a triceps exercise`);
    for (const s of plan.sessions.filter((x) => !kept.includes(x.key) && x.exercises.some(triceps))) {
      const i = s.exercises.findIndex(triceps);
      const opensPair = i === 1 && s.exercises[0].supersetGroup !== null && s.exercises[0].supersetGroup === s.exercises[1].supersetGroup;
      assert.ok(i === 0 || opensPair, `session ${s.key}: the first triceps exercise at ${i}`);
    }
  });

  // [profile, the re-audit's finding before this round: the floor taken, and no option priced]
  const benchCases = [
    [{ level: 'intermediate', goals: ['mass'], planType: 'full_body', days: 2, cap: 90 }, 'rear delts 11.5 -> 7.5, 3 decisions with and without the focus'],
    [{ level: 'advanced', goals: ['lean'], planType: 'balanced', days: 2, cap: 90 }, 'rear delts 10.5 -> 9.5'],
    [{ level: 'intermediate', goals: ['mass'], planType: 'push_pull_legs', days: 3, cap: 75 }, 'chest 10 -> 9 for the session cap, ok without the focus'],
  ];
  for (const [o, finding] of benchCases) {
    test(`R-06-047 (1), ${label(o, BENCH)} (${finding}): a floor the plan without the focus meets is taken, and the options price that plan, never recommended, as its re-run gives it`, () => {
      const plain = generateShipped(o).plan;
      const { plan } = generateShipped({ ...o, focus: BENCH });
      const taken = MAJORS.filter((m) => meets(plain, m) && !meets(plan, m));
      assert.ok(taken.length > 0, 'a floor taken');
      const without = (plan.options ?? []).filter((x) => x.change.focus === null);
      assert.equal(without.length, 1, `${taken} taken; options ${(plan.options ?? []).map((x) => x.label)}`);
      assert.deepEqual(Object.keys(without[0].change), ['focus']);
      assert.equal(without[0].recommended, false);
      assert.equal(without[0].status, plain.status);
      assert.deepEqual(without[0].decisions, plain.validation.blocking);
      for (const m of taken) assert.deepEqual(without[0].restores.find((r) => r.muscle === m), { muscle: m, sets: weeklyOf(plain, m).sets, withFocus: weeklyOf(plan, m).sets });
    });
  }

  // D-139 (the owner's answer): a muscle focus may deepen a shortfall the plan without the focus has too (the re-audit's
  // intermediate mass full body 2 days at 60 minutes with a calves focus: chest 8 -> 6, said only as "cause time"); the
  // options then price the plan without the focus, never recommended, and `restores` names what the focus costs.
  test('D-139: intermediate mass full body 2 days at 60 minutes with a calves focus prices the plan without the focus and names each muscle below its floor that the focus costs sets', () => {
    const o = { level: 'intermediate', goals: ['mass'], planType: 'full_body', days: 2, cap: 60 };
    const plain = generateShipped(o).plan;
    const { plan } = generateShipped({ ...o, focus: muscle('calves') });
    const deepened = MAJORS.filter((m) => m !== 'calves' && !meets(plain, m) && weeklyOf(plan, m).sets < weeklyOf(plain, m).sets);
    assert.ok(deepened.includes('chest'), `deepened: ${deepened}`);
    const without = (plan.options ?? []).filter((x) => x.change.focus === null);
    assert.equal(without.length, 1, `options ${(plan.options ?? []).map((x) => x.label)}`);
    assert.equal(without[0].recommended, false);
    for (const m of deepened) assert.deepEqual(without[0].restores.find((r) => r.muscle === m), { muscle: m, sets: weeklyOf(plain, m).sets, withFocus: weeklyOf(plan, m).sets });
    for (const r of without[0].restores) assert.ok(r.sets > r.withFocus, JSON.stringify(r));
  });
});

// Independent review, 2026-12-09: fit-the-minimum recorded COUNT_REDUCED when it dropped an exercise, and the fill or the
// top-up then added exercises back, so a plan could ask the user to accept "fewer exercises than agreed" for a session
// that holds the agreed count, or state a count the session does not have.
describe('COUNT_REDUCED states the session\'s final count, and a session at its count carries none (shipped database)', () => {
  const cases = [
    [{ level: 'beginner', goals: ['strength'], planType: 'full_body', days: 3, cap: 45, count: 6 }, 'agreed count 6: session B held 6 under COUNT_REDUCED {count 5}'],
    [{ level: 'intermediate', goals: ['strength'], planType: 'full_body', days: 4, cap: 45 }, '"you decide": session A held 7 under COUNT_REDUCED {count 6}'],
  ];
  for (const [o, before] of cases) {
    test(`${o.level} ${o.goals.join('+')} ${o.planType} ${o.days} days at ${o.cap} min (${before})`, () => {
      const { plan } = generateShipped(o);
      const R = shippedContext().rules;
      for (const s of plan.sessions) {
        const reduced = findingsWith(plan, 'COUNT_REDUCED', { session: s.key });
        assert.ok(reduced.length <= 1, `${s.key}: ${reduced.length} COUNT_REDUCED`);
        const full = o.count !== undefined ? Math.max(o.count, plan.exerciseCount.smallestCount) : Math.max(R.get('generator.countAutoMax')[o.level], plan.exerciseCount.smallestCount);
        for (const f of reduced) {
          assert.equal(f.params.count, s.exercises.length, `${s.key}: COUNT_REDUCED says ${f.params.count}, the session holds ${s.exercises.length}`);
          assert.ok(s.exercises.length < full || (f.params.pinned ?? []).length > 0, `${s.key}: COUNT_REDUCED on a session holding ${s.exercises.length} of ${full}`);
        }
      }
    });
  }
});
