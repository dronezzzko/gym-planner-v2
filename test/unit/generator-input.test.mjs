// deriveProfileFlags and buildGeneratorInput (DESIGN.md 4.11, 8.12; generator.md 2.1 item 2, 4.1, section 5 "Invalid
// input"), and generatePlan's fail-closed input checks (4.11 Throws: INPUT_INVALID before any work: NaN cap, unknown
// muscle, missing rules key; unknown movement tags, which would make the injury filter fail open). Expected flags are
// DESIGN.md 8.12's rules applied by hand.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  AS_OF,
  DB,
  RULES,
  TAXONOMY,
  VERSIONS,
  deepFreeze,
  expectInputInvalid,
  fn,
  makeProfile,
  makeResolution,
  rulesWithout,
} from './generator-harness.test.mjs';

const flags = (o) => fn('deriveProfileFlags')(makeProfile(o));
const sorted = (xs) => [...xs].sort();

describe('deriveProfileFlags (DESIGN.md 8.12)', () => {
  const cases = [
    ['no reason', {}, [], false, 'not_needed'],
    ['returning', { level: 'intermediate', returning: true }, ['returning'], false, 'not_needed'],
    ['heart condition on the screen', { screen: { heartCondition: true } }, ['health_flag'], true, 'recommended'],
    ['chest pain or dizziness', { screen: { chestPainOrDizziness: true } }, ['health_flag'], true, 'recommended'],
    ['advised to limit exercise', { screen: { advisedToLimit: true } }, ['health_flag'], true, 'recommended'],
    ['pregnancy (a screen answer, so also the health flag)', { screen: { pregnancy: true } }, ['health_flag', 'pregnancy'], true, 'recommended'],
    ['recent surgery', { screen: { recentSurgery: true } }, ['health_flag', 'recent_surgery'], true, 'recommended'],
    ['a severe injury', { injuries: [{ region: 'knee', severity: 'severe' }] }, ['health_flag'], true, 'recommended'],
    ['an excluded area (recent surgery site)', { injuries: [{ region: 'shoulder', severity: 'excluded' }] }, ['health_flag'], true, 'recommended'],
    ['advice the tags cannot express', { injuries: [{ region: 'lower_back', severity: 'mild', adviceUnmapped: true }] }, ['health_flag'], true, 'recommended'],
    ['a moderate injury is no flag', { injuries: [{ region: 'knee', severity: 'moderate', tags: ['lunge'] }] }, [], false, 'not_needed'],
    ['a minor by age range', { ageRange: 'under_18' }, ['minor'], false, 'recommended'],
    ['a minor by age in years', { ageYears: 16 }, ['minor'], false, 'recommended'],
    ['an older beginner by range', { level: 'beginner', ageRange: '65_plus' }, ['older_beginner'], false, 'recommended'],
    ['an older lifter returning', { level: 'intermediate', returning: true, ageYears: 70 }, ['returning', 'older_beginner'], false, 'recommended'],
    ['an older intermediate is not an older beginner', { level: 'intermediate', ageRange: '65_plus' }, [], false, 'not_needed'],
    ['years win over the range (64 with 65_plus)', { level: 'beginner', ageRange: '65_plus', ageYears: 64 }, [], false, 'not_needed'],
    ['a physical job', { lifestyle: { physicalJob: true } }, ['physical_job'], false, 'not_needed'],
    ['poor sleep and stress', { lifestyle: { sleepStress: 'poor' } }, ['poor_recovery'], false, 'not_needed'],
    ['ok sleep changes nothing', { lifestyle: { sleepStress: 'ok' } }, [], false, 'not_needed'],
    ['high lower-body cardio is no conservative reason', { lifestyle: { cardio: 'high_lower_body' } }, [], false, 'not_needed'],
    ['a screen answer left unanswered', { screen: { pregnancy: null } }, ['screen_declined'], false, 'not_needed'],
  ];
  for (const [label, o, reasons, flag, clearance] of cases) {
    test(label, () => {
      const out = flags(o);
      assert.deepEqual(sorted(out.conservative.reasons), sorted(reasons));
      assert.equal(out.conservative.value, reasons.length > 0);
      assert.equal(out.health.flag, flag);
      assert.equal(out.health.clearance, clearance);
    });
  }

  test('a clearance the user reports obtained stays obtained while the flag holds', () => {
    const out = flags({ screen: { heartCondition: true }, clearance: 'obtained' });
    assert.equal(out.health.flag, true);
    assert.equal(out.health.clearance, 'obtained');
  });

  test('several reasons together, without duplicates', () => {
    const out = flags({ level: 'beginner', returning: true, ageYears: 67, lifestyle: { physicalJob: true, sleepStress: 'poor' }, injuries: [{ region: 'knee', severity: 'severe' }] });
    assert.deepEqual(sorted(out.conservative.reasons), ['health_flag', 'older_beginner', 'physical_job', 'poor_recovery', 'returning']);
    assert.equal(new Set(out.conservative.reasons).size, out.conservative.reasons.length);
  });

  test('it ignores the stored derived fields and does not change the profile', () => {
    const p = makeProfile({ level: 'intermediate', returning: true });
    p.conservative = { value: false, reasons: [] };
    p.health.flag = true;
    deepFreeze(p);
    const out = fn('deriveProfileFlags')(p);
    assert.deepEqual(out.conservative.reasons, ['returning']);
    assert.equal(out.health.flag, false);
  });
});

const build = (profile, extra = {}) =>
  fn('buildGeneratorInput')({ profile, asOf: AS_OF, resolution: makeResolution(DB), history: null, versions: VERSIONS, ...extra });

describe('buildGeneratorInput (DESIGN.md 4.11, generator.md 4.1)', () => {
  test('a consistent profile gives an input generatePlan accepts, without changing the profile', () => {
    const profile = deepFreeze(makeProfile({ level: 'beginner', days: 3 }));
    const input = build(profile);
    assert.equal(typeof input, 'object');
    assert.equal(input.asOf, AS_OF);
    const plan = fn('generatePlan')(input, DB, RULES, TAXONOMY);
    assert.ok(['ok', 'needsDecision', 'infeasible'].includes(plan.status), plan.status);
  });

  test('refuses a profile whose stored conservative reasons differ from the derived ones (CONSERVATIVE_MISMATCH)', () => {
    const profile = makeProfile({ level: 'intermediate', returning: true, raw: (p) => { p.conservative = { value: false, reasons: [] }; } });
    assert.throws(() => build(profile), (e) => e?.code === 'CONSERVATIVE_MISMATCH');
  });

  test('refuses a profile whose stored health flag differs (a severe injury stored without the flag)', () => {
    const profile = makeProfile({
      injuries: [{ region: 'knee', severity: 'severe' }],
      raw: (p) => {
        p.health.flag = false;
        p.health.clearance = 'not_needed';
        p.conservative = { value: false, reasons: [] };
      },
    });
    assert.throws(() => build(profile), (e) => e?.code === 'CONSERVATIVE_MISMATCH');
  });

  test('refuses a minor stored without the reason, so the health limits cannot be loosened by the skill (C27)', () => {
    const profile = makeProfile({ ageRange: 'under_18', raw: (p) => { p.conservative = { value: false, reasons: [] }; p.health.clearance = 'not_needed'; } });
    assert.throws(() => build(profile), (e) => e?.code === 'CONSERVATIVE_MISMATCH');
  });

  test('the history summary is optional (null when there is no history)', () => {
    assert.doesNotThrow(() => build(makeProfile()));
    assert.doesNotThrow(() => build(makeProfile(), { history: { asOf: AS_OF, byEntry: { rdl_bb: { sessions12w: 6, lastDate: '2026-11-20' } } } }));
  });
});

describe('fail closed before any work (DESIGN.md 4.11 INPUT_INVALID; generator.md section 5)', () => {
  const run = (profile, rules = RULES) => () => fn('generatePlan')(build(profile), DB, rules, TAXONOMY);
  const broken = (edit) => makeProfile({ validate: false, raw: edit });
  const injury = (tags) => ({ region: 'knee', severity: 'moderate', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false, description: 'synthetic test injury', professionalAdvice: null, ...tags });

  test('a NaN session cap', () => expectInputInvalid(run(broken((p) => { p.sessionCapMin = Number.NaN; })), 'NaN cap'));
  test('a cap below 1 minute', () => expectInputInvalid(run(broken((p) => { p.sessionCapMin = 0; })), 'cap 0'));
  test('negative training days', () => expectInputInvalid(run(broken((p) => { p.schedule.days = -1; })), 'days -1'));
  test('zero training days', () => expectInputInvalid(run(broken((p) => { p.schedule.days = 0; })), 'days 0'));
  test('an unknown muscle in a custom layout', () =>
    expectInputInvalid(
      run(broken((p) => { p.planType = 'custom'; p.customSessions = [{ muscles: ['quads', 'not_a_muscle'] }, { kind: 'U' }]; p.schedule.days = 2; })),
      'unknown custom muscle',
    ));
  test('an unknown muscle in a muscle focus', () =>
    expectInputInvalid(run(broken((p) => { p.focus = { kind: 'muscle', muscles: ['bicepz'], preferEmphasis: [] }; })), 'unknown focus muscle'));
  test('an unknown equipment item (taxonomy T5: rejected by code)', () =>
    expectInputInvalid(run(broken((p) => { p.equipment = { ...p.equipment, location: 'home_gym', items: ['dumbbells', 'hover_board'], confirmed: [] }; })), 'unknown item'));
  // The injury filter (2.2 test 5) matches movement-tag ids; an id the taxonomy lacks would match nothing, so the filter
  // would fail open. Like an unknown equipment item, it is rejected by code (the schema checks the id form only).
  test('an unknown movement tag among an injury\'s aggravating tags', () =>
    expectInputInvalid(run(broken((p) => { p.injuries = [injury({ aggravatingTags: ['deep_knee_flex'] })]; })), 'unknown aggravating tag'));
  test('an unknown movement tag among an injury\'s professional restriction tags', () =>
    expectInputInvalid(run(broken((p) => { p.injuries = [injury({ restrictionTags: ['no_overhead_work'] })]; })), 'unknown restriction tag'));
  test('a known movement tag is accepted (the same injury with deep_knee_flexion)', () => {
    const plan = run(makeProfile({ injuries: [{ region: 'knee', severity: 'moderate', tags: ['deep_knee_flexion'] }] }))();
    assert.ok(['ok', 'needsDecision', 'infeasible'].includes(plan.status), plan.status);
  });
  test('a missing rules key (no default is filled in silently)', () => expectInputInvalid(run(makeProfile(), rulesWithout('volume.bands')), 'missing volume.bands'));
  for (const key of ['superset.excludedMainClasses', 'superset.maxFatigue', 'superset.beginnerCompoundPairs']) {
    test(`a missing superset key read from the rules file: ${key} (8.1 change 78)`, () => expectInputInvalid(run(makeProfile(), rulesWithout(key)), `missing ${key}`));
  }
  test('a missing generator key', () => expectInputInvalid(run(makeProfile(), rulesWithout('generator.musclePreference')), 'missing generator.musclePreference'));
  test('a missing time key', () => expectInputInvalid(run(makeProfile(), rulesWithout('time.transitionSec')), 'missing time.transitionSec'));
});
