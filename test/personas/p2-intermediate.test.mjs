// Persona P2 (DESIGN.md 13.3; BRIEF §11 persona 2): an intermediate with a rich history, mass plus strength, a bench
// press focus, a cranky shoulder, 4 days. Build: no aggravating tags, the shoulder caution on kept shoulder work, a heavy
// and a volume bench exposure, loads from history with their basis. Eight weeks: progress, a stall, missed sessions,
// and in-app edits (a note edit, a swap, an added set, an Update Routine result).

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { activeSessions, designData } from './driver/design.mjs';
import { PersonaRun, assertNoProblems, loadScript } from './driver/harness.mjs';

const script = loadScript('p2-intermediate');

describe('persona P2: intermediate, rich history, mass + strength, bench focus, cranky shoulder, 4 days', () => {
  let run;
  let built;
  const weeks = [];

  before(async () => {
    run = await PersonaRun.start(script);
  });
  after(async () => {
    if (run) await run.close();
  });

  test('build: shoulder-safe pool with cautions, heavy and volume bench, loads from history', async () => {
    built = await run.build();
    const { plan, summary } = built;
    assert.ok(run.historySummary.workouts.total >= 100, `a rich history: ${run.historySummary.workouts.total} workouts`);
    assert.equal(activeSessions(plan).length, 4, 'four sessions for four days');
    const { entries } = designData();
    const problems = [];
    let shoulderWork = 0;
    for (const session of activeSessions(plan)) {
      for (const slot of session.slots) {
        const entry = entries.get(slot.entryId);
        if (entry.tags.includes('overhead_press')) problems.push(`${slot.key}: ${entry.id} carries the aggravating tag overhead_press`);
        const caution = entry.cautions.find((c) => c.region === 'shoulder');
        if (entry.joints.shoulder >= 1 && caution) {
          shoulderWork += 1;
          if (!slot.cautionIds.includes(caution.id)) problems.push(`${slot.key}: ${entry.id} loads the shoulder without its caution`);
        }
      }
    }
    assert.ok(shoulderWork > 0, 'some kept work loads the shoulder, so the caution check bites');
    const bench = Object.values(plan.prescription.tracks).filter((t) => t.entryId === 'barbell_bench_press');
    if (!bench.some((t) => t.method === 'top_backoff')) problems.push('no heavy bench exposure (top set plus back-off, 8.7)');
    if (!bench.some((t) => t.method === 'double')) problems.push('no volume bench exposure (double progression, 8.7)');
    const benchSlots = bench.flatMap((t) => t.slots);
    for (const load of summary.loads.filter((l) => benchSlots.includes(l.slot))) {
      if (load.value === null) problems.push(`${load.slot}: no bench load despite the history`);
      if (load.basis === 'no_history') problems.push(`${load.slot}: basis no_history despite the history`);
    }
    const withHistory = summary.loads.filter((l) => l.value !== null);
    assert.ok(withHistory.length >= 10, `starting loads from history: ${withHistory.length}`);
    for (const load of withHistory) {
      if (!load.basis || load.basis === 'no_history') problems.push(`${load.slot}: a load without its basis`);
      if (!load.confidence) problems.push(`${load.slot}: a load without its confidence (BRIEF §7)`);
    }
    const warmed = activeSessions(plan).flatMap((s) => s.slots).filter((s) => s.warmups.length > 0);
    if (warmed.length === 0) problems.push('warm-up sets were asked for but no slot has a ramp (8.5)');
    assertNoProblems('P2 build', problems);
  });

  for (let n = 1; n <= script.weeks.count; n += 1) {
    test(`week ${n}: simulate, recalculate, apply`, async () => {
      assert.ok(built, 'the build ran');
      weeks.push(await run.week(n));
    });
  }

  test('progress over the weeks', () => {
    const ups = weeks.flatMap((w) => (w.after.header.version !== w.before.header.version ? w.after.changelog : []))
      .filter((c) => ['LOAD_UP', 'REPS_UP', 'TOP_SET_AUTOREG', 'REBASED'].includes(c.kind));
    assert.ok(ups.length >= 5, `progress items: ${ups.length}`);
  });

  test('the stalled back squat: its counters show the stall, and a STALL proposal comes once the rule is met', () => {
    const outcome = run.stallOutcome(weeks, run.stalledTemplate);
    run.writeRecord('stall.json', outcome);
    assert.ok(outcome.maxNoProgress >= 1, `the stalled lift never counted an exposure without progress: ${JSON.stringify(outcome)}`);
    if (outcome.reached !== null) {
      assert.ok(outcome.offered.some((n) => n <= outcome.reached), `the rule was met in week ${outcome.reached} but no STALL was shown by then ([PRO 2.11]): ${JSON.stringify(outcome)}`);
    }
  });

  // The week-6 edit exists to take C past its time budget (the fixture's `about`): it is named by position, not by
  // exercise, so the generator's choice of C's exercises cannot move it off C (Stage 6 P8-F01 took the curl out of C).
  test('the set added in C in week 6 takes C past its time budget: the run asks C\'s validator question and applies', () => {
    const w = weeks.find((x) => x.n === 6);
    assert.ok(w, 'week 6 ran');
    const asked = w.questions.filter((q) => q.kind === 'validator' && q.session === 'C');
    assert.ok(asked.some((q) => (q.codes ?? []).includes('CAP_TOO_SHORT')),
      `week 6: no CAP_TOO_SHORT validator question for C (13.3): ${JSON.stringify(w.questions.map((q) => [q.kind, q.session, q.codes]))}`);
    assert.ok(w.applied, 'week 6: the answered run gives a token and a write');
  });

  test('missed sessions are reported and never processed twice', () => {
    const missed = run.events.filter((e) => e.type === 'missed');
    assert.ok(missed.length >= 1, 'the adherence draw misses sessions');
    const ids = weeks.flatMap((w) => (w.report.workouts ?? []).filter((x) => x.transition === 'NEW').map((x) => x.id));
    assert.equal(new Set(ids).size, ids.length, 'each workout is NEW exactly once');
  });

  test('the note the user added to the bench press survives every later write', () => {
    const problems = [];
    for (const w of weeks.filter((x) => x.n >= 2)) {
      const put = w.writes.find((x) => x.method === 'PUT' && x.path.endsWith(w.after.hevy.bindings.A.routineId));
      if (!put) continue;
      const benchNote = put.body.routine.exercises.find((e) => e.exercise_template_id === '79D0BB3A')?.notes ?? '';
      if (!benchNote.includes('Grip one finger wider.')) problems.push(`week ${w.n}: the user's line is gone from the bench note`);
    }
    assertNoProblems('P2 note edit (R-11-092)', problems);
  });
});
