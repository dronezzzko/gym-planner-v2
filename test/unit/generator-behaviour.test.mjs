// Behaviour of generatePlan against requirement rows that name the generator (REQUIREMENTS R-01-002, R-01-030,
// R-06-083, R-06-084, R-06-048 to R-06-052, R-06-073 to R-06-077) and generator.md test list items 24, 25 and 30.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MAJORS,
  canonical,
  entryOf,
  exercisesOf,
  findingsOf,
  generate,
  rangeOf,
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

  test('two focus muscles both get room: each session holds direct work for both', () => {
    const plan = generate({ ...base, focus: { kind: 'muscle', muscles: ['biceps', 'triceps'], preferEmphasis: [] } }).plan;
    for (const s of plan.sessions) {
      for (const m of ['biceps', 'triceps']) {
        assert.ok(s.exercises.some((x) => entryOf(x.entryId).muscles.primary.includes(m)), `${s.key}: ${m}`);
      }
    }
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
