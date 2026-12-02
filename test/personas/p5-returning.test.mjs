// Persona P5 (DESIGN.md 13.3; BRIEF §11 persona 5): someone returning after a long layoff, 2 days a week. Build: the
// returning band (beginner band, goal anchor 0), loads below the pre-layoff loads with a cautious margin and lowered
// confidence. Eight weeks: build-back, RETURN_TO_LEVEL once four weeks of training have passed (taken), a stall,
// two weeks missed in a row (one break, so no adherence proposal), and in-app edits: a reorder, an Update Routine
// result and the automatic value update switched off.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { activeSessions, designData } from './driver/design.mjs';
import { PersonaRun, assertNoProblems, loadScript } from './driver/harness.mjs';

const script = loadScript('p5-returning');

describe('persona P5: returning after a long layoff, 2 days a week', () => {
  let run;
  let built;
  const weeks = [];

  before(async () => {
    run = await PersonaRun.start(script);
  });
  after(async () => {
    if (run) await run.close();
  });

  test('build: returning band, loads below the pre-layoff loads, cautious confidence', async () => {
    built = await run.build();
    const { plan, summary } = built;
    assert.ok(plan.profile.conservative.reasons.includes('returning'), 'the returning reason (8.12)');
    assert.equal(activeSessions(plan).length, 2, 'two sessions for two days');
    const [lo, hi] = designData().value('volume.bands').beginner;
    const problems = [];
    for (const [muscle, w] of Object.entries(summary.weekly)) {
      if (w.class !== 'normal') continue;
      if (w.floor !== lo || w.ceiling !== hi) problems.push(`${muscle}: band ${w.floor}-${w.ceiling}, the returning band is the beginner ${lo}-${hi} (volume.returningBandLevel)`);
      if (w.target !== w.floor) problems.push(`${muscle}: target ${w.target}, conservative anchor 0 puts it at the floor ${w.floor}`);
    }
    const heaviest = new Map();
    for (const workout of run.fake.control.snapshot().workouts) {
      if (workout.start_time >= script.weeks.startDate) continue;
      for (const e of workout.exercises) {
        for (const s of e.sets.filter((x) => x.type !== 'warmup' && x.weight_kg !== null)) {
          heaviest.set(e.exercise_template_id, Math.max(heaviest.get(e.exercise_template_id) ?? 0, s.weight_kg));
        }
      }
    }
    let compared = 0;
    for (const track of Object.values(plan.prescription.tracks)) {
      if (track.rx.load === null || !heaviest.has(track.templateId) || track.templateType !== 'weight_reps') continue;
      compared += 1;
      const kg = track.rx.load / 100;
      if (!(kg < heaviest.get(track.templateId))) problems.push(`${track.entryId}: starts at ${kg} kg, not below the ${heaviest.get(track.templateId)} kg lifted before the layoff (BRIEF §6)`);
    }
    assert.ok(compared >= 4, `loads compared with the history: ${compared}`);
    for (const load of summary.loads.filter((l) => l.value !== null)) {
      if (load.confidence === 'high') problems.push(`${load.slot}: confidence high after a gap of more than 21 days ([STR 2.8])`);
    }
    assertNoProblems('P5 build', problems);
  });

  for (let n = 1; n <= script.weeks.count; n += 1) {
    test(`week ${n}: simulate, recalculate, apply`, async () => {
      assert.ok(built, 'the build ran');
      weeks.push(await run.week(n));
    });
  }

  test('build-back: loads rise from the discounted start', () => {
    const ups = weeks.flatMap((w) => (w.after.header.version !== w.before.header.version ? w.after.changelog : []))
      .filter((c) => ['LOAD_UP', 'REBASED'].includes(c.kind));
    assert.ok(ups.length >= 3, `load increases: ${ups.length}`);
  });

  test('RETURN_TO_LEVEL after four weeks of training, taken: the returning band ends', () => {
    const offered = weeks.flatMap((w) => w.proposals.filter((p) => p.kind === 'RETURN_TO_LEVEL').map(() => w.n));
    assert.ok(offered.length > 0, `RETURN_TO_LEVEL offered in weeks ${offered}; proposals ${JSON.stringify(weeks.map((w) => w.proposals.map((p) => p.kind)))}`);
    assert.ok(offered[0] >= 4, `not before 28 days of use ([PRO 2.13]): week ${offered[0]}`);
    const proposal = weeks.flatMap((w) => w.proposals).find((p) => p.kind === 'RETURN_TO_LEVEL');
    assert.ok(proposal.options.some((o) => o.validatorOk !== false),
      `RETURN_TO_LEVEL offers no option the validator passes, so the returning band can never end ([PRO 2.13] "recommended first", 8.12): ${JSON.stringify(proposal.options)}`);
    assert.equal(run.plan.profile.experience.returning, false, 'accepted: experience.returning cleared');
    assert.ok(!run.plan.profile.conservative.reasons.includes('returning'), 'the returning reason ends');
  });

  test('the two weeks missed in a row are one break: no fewer-days restructure', () => {
    assert.equal(weeks[5].workouts.length, 0);
    assert.equal(weeks[6].workouts.length, 0);
    const offered = weeks.flatMap((w) => w.proposals.filter((p) => p.kind === 'RESTRUCTURE_FEWER_DAYS').map(() => w.n));
    assert.deepEqual(offered, [], `weeks 6 and 7 missed in a row, then back, are one break: week 8's 4 of 8 sessions in 28 days are all kept outside it ([PRO 2.13]); offered in ${offered}`);
    assert.equal(run.plan.profile.schedule.days, 2, 'still two days');
  });

  test('the toggle switched off: no automatic update reaches the routines afterwards', () => {
    const problems = [];
    for (const w of weeks.filter((x) => x.n >= 5)) {
      const auto = PersonaRun.reportItems(w.report).filter((i) => i.class === 'auto');
      if (auto.length > 0) problems.push(`week ${w.n}: ${auto.length} automatic items with "Update Routine Values" off`);
    }
    assertNoProblems('P5 toggle off', problems);
  });

  test('the stalled deadlift: its counters show the stall, and a STALL proposal comes once the rule is met', () => {
    const outcome = run.stallOutcome(weeks, run.stalledTemplate);
    run.writeRecord('stall.json', outcome);
    assert.ok(outcome.maxNoProgress >= 1, `the stalled lift never counted an exposure without progress: ${JSON.stringify(outcome)}`);
    if (outcome.reached !== null) {
      assert.ok(outcome.offered.some((n) => n <= outcome.reached), `the rule was met in week ${outcome.reached} but no STALL was shown by then ([PRO 2.11]): ${JSON.stringify(outcome)}`);
    }
  });
});
