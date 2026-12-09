// RETURN_TO_LEVEL: the end of the returning lifter's re-entry block ([PRO 2.13] priority 4 row, 3 reentry.ceilingMaxDays,
// edge case 77; DESIGN.md 8.1 change 85, 8.12, 8.14; [PRO 7] "Plan level"). Offered when the profile's
// experience.returning is true, at least reentry.ceilingMaxDays (28) days have passed since the profile became
// returning (here the plan's first apply), adherence in the window is at least signals.adherence.threshold (0.75), and
// there is no broad drop, no pain, no active easy week and no track under a re-entry ceiling. Its options are the
// generator's restructure (GeneratorApi kind RETURN_TO_LEVEL) under the profile with returning false, recommended
// first; decline and defer are offered. Accepting an option is that profile change (a PROFILE_UPDATE item) together
// with the option; declining keeps the plan and snoozes the proposal 14 days.
//
// The plan is the harness's superset plan (sessions A, B and C, three days a week), its tracks at the returning
// profile's effort: the generator's intermediate compound 1-2 plus effort.conservativeRirAdd for the `returning`
// reason, 2-3 ([GEN 2.7], DESIGN.md 8.12); at rirMin 2 every shown range is unchanged (need 7 for the squat, 12 for
// the others). Adherence is counted over the 28-day window from the ledger's plan workouts and this run's one: three
// days a week give 12 expected; 9 + 1 performed is 0.83, 7 + 1 is 0.67.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  at, clone, commit, ledgerEntry, makeExposure, pairPlan, recordingGenerator, runRecalc,
} from './progress-harness.test.mjs';

const RUN_AT = '2026-11-24T09:00:00Z';
const SQUAT = 'tr-D04AC939-1';
const RETURNING = {
  experience: { stated: 'returning', confirmed: 'intermediate', returning: true },
  conservative: { value: true, reasons: ['returning'] },
};
const EFFORT = { effort: [2, 3], lastExposureAt: '2026-11-20T17:00:00Z' };
const NINE = ['10-28', '10-30', '11-01', '11-04', '11-06', '11-08', '11-11', '11-13', '11-20'];

function returningPlan({ activeFrom = '2026-10-27T09:00:00Z', workouts = NINE, overlays, squat = {}, profile = {} } = {}) {
  const head = pairPlan({
    profile: { ...RETURNING, ...profile }, tracks: { squat: { ...EFFORT, ...squat }, row: EFFORT, press: EFFORT, pull: EFFORT },
  });
  // pairPlan stamps its own runtime; the window and the ledger are this file's, so the head is rebuilt around them.
  const plan = clone(head);
  plan.runtime.activeFrom = activeFrom;
  plan.runtime.ledger = Object.fromEntries(workouts.map((d, i) => [`w-${d}`, ledgerEntry(`2026-${d}T17:00:00Z`, ['A', 'B', 'C'][i % 3])]));
  if (overlays) plan.prescription.overlays = overlays;
  return commit({ plan });
}

const squatWorkout = (day = '2026-11-23') => makeExposure({ id: `w-${day.slice(5)}`, slot: 'A0', trackId: SQUAT, at: `${day}T17:00:00Z`, sets: at(100, 8, 8, 7) });
const generator = () => recordingGenerator({
  restructure: (args) => {
    const p = clone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
    for (const t of Object.values(p.tracks)) { t.rx.sets = 4; t.base.sets = 4; }
    return { options: [{ id: 'INTERMEDIATE_BAND', prescription: p, validatorOk: true }], recommended: 'INTERMEDIATE_BAND' };
  },
});
const returnOf = (candidate) => candidate.proposals.filter((p) => p.kind === 'RETURN_TO_LEVEL');

describe('RETURN_TO_LEVEL is offered 28 days into a returning profile with adherence (edge case 77)', () => {
  test('28 days after the first apply, adherence 10 / 12: offered, its option the generator\'s restructure under returning false', () => {
    const gen = generator();
    const candidate = runRecalc({ plan: returningPlan(), exposures: [squatWorkout()], runAt: RUN_AT, generator: gen });
    const [p] = returnOf(candidate);
    assert.ok(p, `RETURN_TO_LEVEL is offered (proposals: ${candidate.proposals.map((x) => x.kind).join(', ') || 'none'})`);
    assert.equal(p.recommended, 'INTERMEDIATE_BAND');
    const call = gen.calls.find((c) => c.member === 'restructure' && c.args.kind === 'RETURN_TO_LEVEL');
    assert.ok(call, 'the generator builds the options with kind RETURN_TO_LEVEL');
    assert.equal(call.args.profile.experience.returning, false, 'under the profile with returning false');
    assert.equal(candidate.plan.profile.experience.returning, true, 'nothing ends the flag without the user\'s answer');
    for (const t of Object.values(candidate.plan.prescription.tracks)) assert.equal(t.rx.sets, 3, `${t.trackId}: the option is not applied`);
  });

  test('accepted: the returning flag and reason end (PROFILE_UPDATE), the candidate holds the option and the compounds return to effort 1-2', () => {
    const head = returningPlan();
    const offer = runRecalc({ plan: head, exposures: [squatWorkout()], runAt: RUN_AT, generator: generator() });
    const [p] = returnOf(offer);
    assert.ok(p, 'RETURN_TO_LEVEL is offered');
    const accepted = runRecalc({
      plan: head, exposures: [squatWorkout()], runAt: RUN_AT, generator: generator(), decisions: { [p.proposalId]: { action: 'accept', option: 'INTERMEDIATE_BAND' } },
    });
    assert.equal(accepted.plan.profile.experience.returning, false);
    assert.ok(!accepted.plan.profile.conservative.reasons.includes('returning'));
    assert.equal(accepted.plan.profile.conservative.value, false);
    assert.ok(accepted.changelog.some((c) => c.kind === 'PROFILE_UPDATE'), 'a PROFILE_UPDATE item');
    for (const t of Object.values(accepted.plan.prescription.tracks)) {
      assert.equal(t.rx.sets, 4, `${t.trackId} holds the option`);
      assert.deepEqual(t.rx.effort, { rirMin: 1, rirMax: 2 }, `${t.trackId}: the conservative RIR ends`);
    }
  });

  // Stage 6 finding CR-01: the returning block's end is recorded, and a planned easy week counts its weeks from it.
  test('accepted: the block\'s end is recorded (runtime.snoozes.RETURNING_BLOCK.ended, the run\'s instant) and kept by later runs', () => {
    const head = returningPlan();
    const [p] = returnOf(runRecalc({ plan: head, exposures: [squatWorkout()], runAt: RUN_AT, generator: generator() }));
    const accepted = runRecalc({
      plan: head, exposures: [squatWorkout()], runAt: RUN_AT, generator: generator(), decisions: { [p.proposalId]: { action: 'accept', option: 'INTERMEDIATE_BAND' } },
    });
    assert.deepEqual(accepted.plan.runtime.snoozes.RETURNING_BLOCK, { ended: RUN_AT });
    // A later run on a plan whose block has ended keeps the record.
    const ended = returningPlan({ profile: { experience: { stated: 'returning', confirmed: 'intermediate', returning: false }, conservative: { value: false, reasons: [] } } });
    ended.runtime.snoozes.RETURNING_BLOCK = { ended: RUN_AT };
    const later = runRecalc({ plan: ended, exposures: [squatWorkout('2026-11-26')], runAt: '2026-11-27T09:00:00Z', generator: generator() });
    assert.deepEqual(later.plan.runtime.snoozes.RETURNING_BLOCK, { ended: RUN_AT }, 'the end stays for the planned easy week\'s count');
  });

  test('declined: the plan and the flag stay, the proposal is declined and is not offered again 5 days later', () => {
    const head = returningPlan();
    const offer = runRecalc({ plan: head, exposures: [squatWorkout()], runAt: RUN_AT, generator: generator() });
    const [p] = returnOf(offer);
    assert.ok(p, 'RETURN_TO_LEVEL is offered');
    const declined = runRecalc({ plan: head, exposures: [squatWorkout()], runAt: RUN_AT, generator: generator(), decisions: { [p.proposalId]: { action: 'decline' } } });
    assert.equal(declined.plan.profile.experience.returning, true);
    assert.equal(declined.plan.runtime.proposals[p.proposalId]?.status, 'declined');
    for (const t of Object.values(declined.plan.prescription.tracks)) assert.equal(t.rx.sets, 3);
    // Five days later, with the sync's ledger now holding 11-23, 11-25 and 11-27 and a workout on 11-28: adherence
    // stays above 0.75 and the snooze holds.
    const next = commit(declined);
    const rebasedPlan = clone(next);
    for (const d of ['11-23', '11-25', '11-27']) rebasedPlan.runtime.ledger[`w-${d}`] = ledgerEntry(`2026-${d}T17:00:00Z`, 'A');
    const later = runRecalc({
      plan: next, rebased: { plan: rebasedPlan }, exposures: [squatWorkout('2026-11-28')], runAt: '2026-11-29T09:00:00Z', generator: generator(),
    });
    assert.deepEqual(returnOf(later), [], 'snoozed for 14 days');
  });
});

describe('RETURN_TO_LEVEL decides as the user may at build (DESIGN.md 4.15 GeneratorApi, 11.3 step 6, section 9; BRIEF §1, §6)', () => {
  // The confirmed level's band can sit above what two or three days and the cap give a muscle, so the generator lays
  // the option out with the volume decisions accepted (`profileEffects`) and lists them in `effect.decisions`: taking
  // the option accepts them, as the user may at build, and the band ends.
  const BELOW = [{ code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'biceps' } }, { code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'triceps' } }];
  const deciding = () => recordingGenerator({
    restructure: (args) => {
      const p = clone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
      for (const t of Object.values(p.tracks)) { t.rx.sets = 4; t.base.sets = 4; }
      return { options: [{ id: 'GENERATED', prescription: p, validatorOk: true, effect: { sessions: 3, decisions: clone(BELOW) } }], recommended: 'GENERATED' };
    },
  });

  test('the generator is asked to decide (profileEffects), and the offer records nothing', () => {
    const gen = deciding();
    const candidate = runRecalc({ plan: returningPlan(), exposures: [squatWorkout()], runAt: RUN_AT, generator: gen });
    const call = gen.calls.find((c) => c.member === 'restructure' && c.args.kind === 'RETURN_TO_LEVEL');
    assert.equal(call?.args.profileEffects, true, 'RETURN_TO_LEVEL lays out its options with the decisions the user may accept');
    const [p] = returnOf(candidate);
    assert.deepEqual(p.options.find((o) => o.id === 'GENERATED').effect.decisions, BELOW, 'the option lists the decisions it relies on');
    assert.deepEqual(candidate.plan.profile.acceptedDecisions, returningPlan().profile.acceptedDecisions, 'nothing is accepted before the user answers');
  });

  // Stage 6 finding P5-06 (the lead's rule): the head's biceps decision was recorded without its amount, so it would
  // cover any shortfall; the band rises with the level, so it is dropped and the option's decision records it again on
  // the run's day. One held with its amount covers only that amount and keeps its record.
  const acceptOn = (head) => {
    const [p] = returnOf(runRecalc({ plan: head, exposures: [squatWorkout()], runAt: RUN_AT, generator: deciding() }));
    return runRecalc({
      plan: head, exposures: [squatWorkout()], runAt: RUN_AT, generator: deciding(), decisions: { [p.proposalId]: { action: 'accept', option: 'GENERATED' } },
    });
  };
  const volumeOf = (profile) => profile.acceptedDecisions.filter((d) => d.code === 'VOLUME_BELOW_FLOOR');
  const otherOf = (profile) => profile.acceptedDecisions.filter((d) => d.code !== 'VOLUME_BELOW_FLOOR');

  test('accepted: the option\'s new decisions are recorded (choice accept, the run\'s day) with the profile change, so the band can end; one held without its amount is taken again (P5-06)', () => {
    const head = returningPlan();
    const held = head.profile.acceptedDecisions.find((d) => d.code === 'VOLUME_BELOW_FLOOR' && d.scope.muscle === 'biceps');
    assert.ok(held && held.at !== '2026-11-24' && held.value === undefined, 'the head already holds the biceps decision, without its amount');
    assert.ok(!head.profile.acceptedDecisions.some((d) => d.code === 'VOLUME_BELOW_FLOOR' && d.scope.muscle === 'triceps'));
    const accepted = acceptOn(head);
    assert.equal(accepted.plan.profile.experience.returning, false);
    assert.deepEqual(otherOf(accepted.plan.profile), otherOf(head.profile), 'every other decision keeps its record');
    assert.deepEqual(volumeOf(accepted.plan.profile), BELOW.map((d) => ({ ...d, choice: 'accept', at: '2026-11-24' })));
    const returned = accepted.changelog.find((c) => c.kind === 'PROFILE_UPDATE' && c.reason.code === 'RETURN_TO_LEVEL');
    assert.deepEqual(returned.reason.params.decisionsDropped, ['VOLUME_BELOW_FLOOR:biceps']);
    const item = accepted.changelog.find((c) => c.kind === 'PROFILE_UPDATE' && c.reason.code !== 'RETURN_TO_LEVEL' && c.scope.fields.includes('acceptedDecisions'));
    assert.ok(item, `a PROFILE_UPDATE names acceptedDecisions: ${JSON.stringify(accepted.changelog.filter((c) => c.kind === 'PROFILE_UPDATE'))}`);
    assert.deepEqual(item.reason.params.decisions, ['VOLUME_BELOW_FLOOR']);
    assert.equal(item.auto, false);
    for (const t of Object.values(accepted.plan.prescription.tracks)) assert.equal(t.rx.sets, 4, `${t.trackId} holds the option`);
  });

  test('a volume decision held with its amount covers only that amount, so it keeps its record (P5-06)', () => {
    const plan = returningPlan();
    plan.profile.acceptedDecisions = plan.profile.acceptedDecisions.map((d) => (d.code === 'VOLUME_BELOW_FLOOR' && d.scope.muscle === 'biceps' ? { ...d, value: 10 } : d));
    const head = commit({ plan });
    const held = head.profile.acceptedDecisions.find((d) => d.code === 'VOLUME_BELOW_FLOOR' && d.scope.muscle === 'biceps');
    const accepted = acceptOn(head);
    assert.deepEqual(volumeOf(accepted.plan.profile), [held, { ...BELOW[1], choice: 'accept', at: '2026-11-24' }]);
  });

  test('an option whose layout deepens a shortfall held with its amount records the deeper amount on the run\'s day (P5-06)', () => {
    const plan = returningPlan();
    plan.profile.acceptedDecisions = plan.profile.acceptedDecisions.map((d) => (d.code === 'VOLUME_BELOW_FLOOR' && d.scope.muscle === 'biceps' ? { ...d, value: 10 } : d));
    const head = commit({ plan });
    const deeper = [{ ...BELOW[0], value: 12.5 }, { ...BELOW[1], value: 3 }];
    const gen = () => recordingGenerator({
      restructure: (args) => {
        const p = clone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
        return { options: [{ id: 'GENERATED', prescription: p, validatorOk: true, effect: { decisions: clone(deeper) } }], recommended: 'GENERATED' };
      },
    });
    const [offer] = returnOf(runRecalc({ plan: head, exposures: [squatWorkout()], runAt: RUN_AT, generator: gen() }));
    const accepted = runRecalc({
      plan: head, exposures: [squatWorkout()], runAt: RUN_AT, generator: gen(), decisions: { [offer.proposalId]: { action: 'accept', option: 'GENERATED' } },
    });
    assert.deepEqual(volumeOf(accepted.plan.profile), deeper.map((d) => ({ ...d, choice: 'accept', at: '2026-11-24' })));
  });
});

describe('RETURN_TO_LEVEL is not offered before its conditions hold ([PRO 2.13])', () => {
  test('27 days after the first apply: not yet', () => {
    const candidate = runRecalc({ plan: returningPlan({ activeFrom: '2026-10-28T09:00:00Z' }), exposures: [squatWorkout()], runAt: RUN_AT, generator: generator() });
    assert.deepEqual(returnOf(candidate), []);
  });

  test('adherence 8 / 12 (0.67, under 0.75): not offered', () => {
    const candidate = runRecalc({ plan: returningPlan({ workouts: NINE.slice(0, 7) }), exposures: [squatWorkout()], runAt: RUN_AT, generator: generator() });
    assert.deepEqual(returnOf(candidate), []);
  });

  test('during an easy week: not offered', () => {
    const overlays = {
      'ov-0003': {
        id: 'ov-0003', kind: 'EASY_WEEK', scope: 'plan', effects: { setsBp: 5000, loadBp: 9000, rirAdd: 2 }, expires: { sessions: 3, days: 7 },
        progress: { sessions: 0 }, appliedIn: 7, appliedAt: '2026-11-21T09:02:00Z', reason: { code: 'POOR_RECOVERY', params: {} },
      },
    };
    const head = returningPlan({ overlays });
    head.prescription.planState.state = 'EASY_WEEK';
    const candidate = runRecalc({ plan: commit({ plan: head }), exposures: [squatWorkout()], runAt: RUN_AT, generator: generator() });
    assert.deepEqual(returnOf(candidate), []);
  });

  test('while a track is under a re-entry ceiling: not offered', () => {
    // A re-entry on 11-10 discounted the squat and left its pre-gap ceiling of 110 kg (ceiling in C, reentryAt).
    const head = returningPlan({ squat: { ceiling: 11000, reentryAt: '2026-11-10T09:00:00Z' } });
    const candidate = runRecalc({ plan: head, exposures: [squatWorkout()], runAt: RUN_AT, generator: generator() });
    assert.deepEqual(returnOf(candidate), []);
  });
});

describe('RETURN_TO_LEVEL ranks before VOLUME_UP under the one-plan-proposal budget ([PRO 2.13], [PRO 7] "Plan level")', () => {
  // A lats focus, recovery "good" and eleven ledger workouts plus this run's, 12 of the 12 expected: VOLUME_UP's gates
  // hold as well (mass goal; adherence 1.0, at least 0.9; progressShare 1 of 1, the squat's exposure improving on no
  // block best, [PRO 2.11]; no broad drop, no pain, no volume change before). Its set goes to Lat Pulldown (Cable), the
  // one lats track: weekly lats 3 (B) + 0.5 x 6 (the row's secondary credit, A and C) = 6 -> 7, inside the returning
  // lifter's beginner band 6-10 (volume.returningBandLevel). Of the non-safety plan proposals at most one is shown, the
  // highest priority: RETURN_TO_LEVEL comes before VOLUME_UP.
  const ELEVEN = [...NINE.slice(0, 8), '11-15', '11-18', '11-20'];
  const focus = { kind: 'muscle', muscles: ['lats'], preferEmphasis: [] };
  const planKinds = (candidate) => candidate.proposals.filter((p) => p.kind === 'RETURN_TO_LEVEL' || p.kind === 'VOLUME_UP').map((p) => p.kind);
  const run = (activeFrom) => runRecalc({
    plan: returningPlan({ activeFrom, workouts: ELEVEN, profile: { focus } }), exposures: [squatWorkout()], runAt: RUN_AT, generator: generator(),
    checkin: { recovery: 'good' },
  });

  test('27 days after the first apply, RETURN_TO_LEVEL not yet due: VOLUME_UP is the plan proposal shown, one more pulldown set (3 -> 4)', () => {
    const candidate = run('2026-10-28T09:00:00Z');
    assert.deepEqual(planKinds(candidate), ['VOLUME_UP']);
    const [volume] = candidate.proposals.filter((p) => p.kind === 'VOLUME_UP');
    const add = volume.options.find((o) => o.id === volume.recommended);
    assert.deepEqual(add.effect.tracks.map((x) => [x.trackId, x.sets]), [['tr-6A6C31A5-1', 4]]);
  });

  test('28 days after: RETURN_TO_LEVEL is shown and VOLUME_UP waits', () => {
    assert.deepEqual(planKinds(run('2026-10-27T09:00:00Z')), ['RETURN_TO_LEVEL']);
  });
});
