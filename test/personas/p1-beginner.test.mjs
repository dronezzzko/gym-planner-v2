// Persona P1 (DESIGN.md 13.3; BRIEF §11 persona 1): a beginner with no history, 3 days, 45 minutes, full body.
// Build: the full-body rule, empty loads with find-your-working-weight notes, the validator passing after the recorded
// decisions. Eight simulated weeks with a recalculation after each: calibration, steady progress, a stall on one
// lift, one missed week (one break: no fewer-days proposal at the next run), a reorder in the app and Hevy's automatic value update.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { activeSessions, designData } from './driver/design.mjs';
import { PersonaRun, assertNoProblems, loadScript } from './driver/harness.mjs';

const script = loadScript('p1-beginner');
const LOADED = new Set(['weight_reps', 'bodyweight_weighted', 'bodyweight_assisted', 'short_distance_weight', 'weight_duration']);
const FIND_WEIGHT = /( Start light: find a weight for about \d+ reps with \d+ left\.| Find a weight for \d+ reps, \d+ left\.)/;

describe('persona P1: beginner, no history, 3 days, 45 min, full body', () => {
  let run;
  let built;
  const weeks = [];

  before(async () => {
    run = await PersonaRun.start(script);
  });
  after(async () => {
    if (run) await run.close();
  });

  test('build: full-body plan, empty loads with find-your-working-weight notes, validator passes', async () => {
    built = await run.build();
    const { plan, result, summary } = built;
    assert.equal(run.historySummary.workouts.total, 0, 'no history');
    assert.equal(plan.profile.planType, 'full_body');
    assert.ok(activeSessions(plan).every((s) => s.kind === 'FB'), 'every session is full body (8.8)');
    assert.equal(activeSessions(plan).length, 3, 'three sessions for three days');
    for (const s of summary.sessions) assert.ok(s.estMin <= plan.profile.sessionCapMin, `${s.key}: ${s.estMin} min within the 45 min cap`);
    assert.equal(plan.profile.sessionCapMin, 45, 'the cap the user gave is kept');
    const problems = [];
    for (const track of Object.values(plan.prescription.tracks)) {
      if (track.rx.load !== null) problems.push(`${track.trackId}: load ${track.rx.load} without any history or known lift`);
      if (LOADED.has(track.templateType) && track.state !== 'CALIBRATING') problems.push(`${track.trackId}: an empty load is CALIBRATING ([PRO 2.3] T2)`);
    }
    for (const write of result.writes.slice(1)) {
      for (const exercise of write.body.routine.exercises) {
        const entry = designData().byTemplate.get(exercise.exercise_template_id);
        const type = entry?.hevy.type;
        if (exercise.sets.some((s) => s.weight_kg !== null)) problems.push(`${exercise.exercise_template_id}: a weight without history`);
        const doLine = exercise.notes.split('\n')[0];
        if (LOADED.has(type) && !FIND_WEIGHT.test(doLine)) problems.push(`${entry.id}: DO line lacks the find-your-working-weight phrase: ${doLine}`);
        if (!LOADED.has(type) && FIND_WEIGHT.test(doLine)) problems.push(`${entry?.id}: a ${type} exercise gets no find-weight phrase (10.1)`);
      }
    }
    assertNoProblems('P1 build: empty loads (BRIEF §7 "No relevant history at all")', problems);
    for (const load of summary.loads) {
      assert.equal(load.value, null, `${load.slot}: no starting weight`);
      assert.equal(load.basis, 'no_history', `${load.slot}: basis no_history`);
    }
    const decided = plan.profile.acceptedDecisions;
    assert.ok(decided.every((d) => d.choice === 'accept'), 'the decisions were recorded as accepted');
    assert.equal(plan.validation.passed, true);
  });

  for (let n = 1; n <= script.weeks.count; n += 1) {
    test(`week ${n}: simulate, recalculate, apply`, async () => {
      assert.ok(built, 'the build ran');
      weeks.push(await run.week(n));
    });
  }

  test('week 1 calibrates every exercise that was performed', () => {
    const w = weeks[0];
    assert.ok(w.workouts.length >= 3, 'three sessions in week 1');
    const kinds = w.after.changelog.map((c) => c.kind);
    assert.ok(kinds.includes('CALIBRATED') || kinds.includes('LOAD_UP'), `week 1 changelog ${kinds}`);
    const performed = new Set(w.report.workouts.flatMap((x) => x.exposures));
    const problems = [];
    for (const session of activeSessions(w.after)) {
      for (const slot of session.slots) {
        const track = w.after.prescription.tracks[slot.trackId];
        if (performed.has(slot.key) && LOADED.has(track.templateType) && track.rx.load === null) {
          problems.push(`${slot.key} ${slot.entryId}: performed in week 1, still no load ([PRO 2.3] T3)`);
        }
      }
    }
    assertNoProblems('P1 calibration', problems);
  });

  test('steady progress: loads or rep targets rise over the weeks', () => {
    const ups = weeks.slice(1).flatMap((w) => (w.after.header.version !== w.before.header.version ? w.after.changelog : []))
      .filter((c) => ['LOAD_UP', 'REPS_UP', 'LOAD_UP_LINEAR'].includes(c.kind));
    assert.ok(ups.length >= 5, `progress items after week 1: ${ups.length}`);
  });

  test('the stalled Romanian deadlift gets a STALL proposal', () => {
    const track = Object.values(run.plan.prescription.tracks).find((t) => t.templateId === run.stalledTemplate);
    assert.ok(track, 'the stalled track');
    const offered = weeks.flatMap((w) => w.proposals.map((p) => ({ ...p, week: w.n })))
      .filter((p) => p.kind === 'STALL' && (p.scope?.trackId === track.trackId || (p.slots ?? []).some((s) => track.slots.includes(s))));
    assert.ok(offered.length > 0, `no STALL proposal for ${track.trackId}; proposals: ${JSON.stringify(weeks.map((w) => w.proposals.map((p) => `${w.n}:${p.kind}:${p.scope?.trackId}`)))}`);
  });

  test('the missed week: nothing new stops the run, and the weeks after it bring no fewer-days restructure', () => {
    const missed = weeks[1];
    assert.equal(missed.workouts.length, 0, 'week 2 has no workout');
    assert.ok(missed.events.some((e) => e.type === 'missed' && e.reason === 'missWeek'));
    assert.equal(missed.report.nothingNew, true, 'a week without workouts is "nothing new"');
    assert.equal(missed.stopped, 'nothingNew', '"All good": stop and change nothing (11.4 step 3)');
    const offered = weeks.flatMap((w) => w.proposals.filter((p) => p.kind === 'RESTRUCTURE_FEWER_DAYS').map(() => w.n));
    assert.deepEqual(offered, [], `one whole week missed, then back, is one break, not a schedule that does not fit: week 3's 6 of 9 sessions in 21 days are 6 of 6 outside it ([PRO 2.13]); offered in weeks ${offered}`);
    assert.equal(run.plan.profile.schedule.days, 3, 'still three days');
  });

  test('the reorder in the app is a deliberate edit, kept in the next write', () => {
    const w = weeks[3];
    const items = PersonaRun.reportItems(w.report).filter((i) => i.session === 'A');
    const moved = items.filter((i) => i.kind === 'moved');
    assert.ok(moved.length > 0, `week 4 report for A: ${JSON.stringify(items)}`);
    assert.ok(moved.every((i) => ['edit', 'mirror'].includes(i.class)),
      `a reorder the next workout followed is adopted (S2 mirror, or S3 edit), got ${JSON.stringify(moved)}`);
    const put = w.writes.find((x) => x.method === 'PUT' && x.path.endsWith(w.after.hevy.bindings.A.routineId));
    const order = (put?.body.routine.exercises ?? []).map((e) => e.exercise_template_id);
    const before = activeSessions(w.before).find((s) => s.key === 'A').slots.map((s) => s.templateId);
    const expected = [before[1], before[0], ...before.slice(2)];
    if (put) assert.deepEqual(order.slice(0, 2), expected.slice(0, 2), 'the user\'s order is kept (R-11-092)');
    const slots = activeSessions(w.after).find((s) => s.key === 'A').slots.map((s) => s.templateId);
    assert.deepEqual(slots.slice(0, 2), expected.slice(0, 2), 'the plan adopts the order');
  });

  test('automatic value updates are discarded, never adopted', () => {
    const problems = [];
    for (const w of weeks) {
      for (const item of PersonaRun.reportItems(w.report).filter((i) => i.class === 'auto')) {
        const adopted = Object.values(w.after.runtime.decisions ?? {})
          .filter((d) => d.runId === w.report.runId && d.source === 'user-edit');
        if (adopted.some((d) => (w.after.prescription.tracks[d.trackId]?.slots ?? []).some((s) => item.key?.startsWith(s)))) {
          problems.push(`week ${w.n}: an automatic update on ${item.key} was adopted`);
        }
      }
    }
    assertNoProblems('P1 automatic updates', problems);
  });
});
