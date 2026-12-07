// End-to-end: a workout that was already processed is deleted, or edited to an easier outcome, in Hevy, and the next
// recalculation repairs the decision it fed exactly once (BRIEF §9 "Track which workouts have already been processed
// so progression is never applied twice"; R-09-001, R-09-010, R-09-015; DESIGN.md 11.4, 13.3; [SYN] 2.3.9 and 2.4,
// [PRO] 2.17 and 2.20, E18). Through the real CLI against the local fake of Hevy (seed "empty"; nothing reaches Hevy,
// BUILD-RULES 1). Synthetic (D-010).
//
// The sync's rebase writes a correction into the plan it hands the recalculation (the repaired track), and the
// recalculation explains it with a CORRECTION item. The run must end in an applied update whose payloads are what the
// history now says, never in SILENT_CHANGE (exit 70), and the next run must find nothing new:
// 1. v2 calibrates every exercise trained; v3 loads up the progress lift after a session at the top of its range.
// 2. That session is deleted in Hevy: its sets no longer count, so the load-up is corrected and the lift is back at its
//    v2 prescription. v4's payloads are v2's with the v4 label (the model's rollback oracle).
// 3. The lift is loaded up again (v5) from a new session at the top; that session is then edited in Hevy to fewer reps
//    on every set of the lift. The decision is taken again from its state before, on the edited sets, once: v6 holds
//    the targets a history logged that way from the start gives (the model decides the edited reps from v4's state).
// 4. A later session is decided once, from the corrected state (v7), and a run with nothing new commits nothing.
// 5. The first session (v2's) is deleted after later runs decided every track it fed again: its decisions are reported
//    as superseded and the run ends in the explicit no-change result (kind none), nothing written.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import {
  buildPlan,
  confirmApply,
  decideAll,
  logSession,
  openWorld,
  recalcPreview,
  recalcSync,
  RecalcModel,
} from './recalc-harness.test.mjs';

let world;
let built;
let model;
let planId;
let progress;
let progressTrack;
const sessions = {};
const runIds = {};

before(async () => {
  world = await openWorld('e2e-recalc-amended');
  built = await buildPlan(world);
  planId = built.planId;
  model = new RecalcModel(built);
  progress = model.slotsOf('A').find((k) => {
    const track = model.trackOf(k);
    return track.templateType === 'weight_reps' && track.slots.length === 1;
  });
  assert.ok(progress, 'session A has a weight exercise of its own');
  progressTrack = model.trackOf(progress).trackId;
});

after(async () => {
  await world?.close();
});

const routinePuts = (expected) => model.sessionKeys.map((k) => ({ method: 'PUT', path: `/v1/routines/${built.routineIds[k]}`, body: expected[k] }));
const historyTrack = (version, trackId) => world.state.readJson(`plans/${planId}/history/v${String(version).padStart(4, '0')}.json`).prescription.tracks[trackId];

/** One recalculation that must end in an applied `prescription` version whose PUTs are `expected()`'s bodies. */
async function recalcRun(version, expected) {
  const report = await recalcSync(world, planId);
  assert.equal(report.nothingNew, false);
  assert.deepEqual(report.questions, []);
  const run = await world.cli(['recalc-preview', '--plan', planId, '--run', report.runId, '--answers', world.state.writeInbox('answers.json', { schema: 'answers/1', planId, runId: report.runId })]);
  assert.equal(run.code, 0, `recalc-preview ends in an update or a no-change message, never an engine error: exit ${run.code} ${run.stdout.slice(0, 2000)}`);
  const preview = run.json.data;
  assert.equal(preview.kind, 'prescription');
  assert.equal(preview.validation?.passed, true);
  assert.match(preview.token, /^[0-9a-f]{16}$/);
  const bodies = expected();
  world.clearRequests();
  const applied = await confirmApply(world, planId, report.runId, preview.token);
  assert.equal(applied.version, version);
  assert.deepEqual(world.writes(), routinePuts(bodies));
  runIds[version] = report.runId;
  return { report, preview };
}

async function nothingNewNow(at) {
  world.at(at);
  const planText = world.planFile(planId);
  world.clearRequests();
  const report = await recalcSync(world, planId);
  assert.equal(report.nothingNew, true, 'the changed workout was processed once: the next run finds nothing new');
  const preview = await recalcPreview(world, planId, report.runId);
  assert.equal(preview.kind, 'none');
  assert.deepEqual(world.fake.requests.filter((r) => r.method !== 'GET'), []);
  assert.equal(world.planFile(planId), planText, 'nothing committed');
}

test('v2 calibrates every exercise trained; v3 loads up the progress lift from a session at the top of its range', async () => {
  const inRange = (track) => track.lo + 1;
  const a1 = logSession(world, model, { sessionKey: 'A', routineId: built.routineIds.A, start: '2026-11-27T17:00:00.000Z', reps: inRange });
  const b1 = logSession(world, model, { sessionKey: 'B', routineId: built.routineIds.B, start: '2026-11-29T10:00:00.000Z', reps: inRange });
  world.at('2026-11-30T08:00:00.000Z');
  decideAll(model, a1.logged, b1.logged);
  await recalcRun(2, () => model.commit(2));

  const a2 = logSession(world, model, {
    sessionKey: 'A', routineId: built.routineIds.A, start: '2026-12-02T17:00:00.000Z',
    reps: (track) => (track.trackId === progressTrack ? track.top : track.lo + 1),
  });
  world.at('2026-12-03T08:00:00.000Z');
  assert.equal(decideAll(model, a2.logged).get(progressTrack), 'LOAD_UP');
  await recalcRun(3, () => model.commit(3));
  assert.ok(world.plan(planId).prescription.tracks[progressTrack].rx.load > historyTrack(2, progressTrack).rx.load, 'v3 loaded the lift up');
  sessions.a2 = a2.workout.id;
});

test('the load-up session deleted in Hevy: its sets no longer count, the lift goes back to its v2 prescription, once', async () => {
  world.at('2026-12-03T12:00:00.000Z');
  world.fake.control.deleteWorkout(sessions.a2);
  world.at('2026-12-03T13:00:00.000Z');
  const { report, preview } = await recalcRun(4, () => model.rollback(2, 4));
  assert.ok(report.workouts.some((w) => w.id === sessions.a2), `the deletion is reported: ${JSON.stringify(report.workouts)}`);
  assert.ok(preview.changes.some((c) => c.slot === progress), `the corrected lift is listed: ${JSON.stringify(preview.changes)}`);

  const head = world.plan(planId);
  assert.deepEqual(head.prescription.tracks[progressTrack].rx, historyTrack(2, progressTrack).rx, 'the v2 prescription of the lift, as if the session had never been logged');
  const corrections = head.changelog.filter((c) => c.kind === 'CORRECTION');
  assert.deepEqual(corrections.map((c) => c.scope?.trackId), [progressTrack], 'one CORRECTION item, on the lift ([PRO] 2.20)');
  const decision = head.runtime.decisions[`${runIds[3]}/${progressTrack}`];
  assert.deepEqual((decision?.repairs ?? []).map((r) => r.result), ['corrected'], 'v3\'s decision records its repair ([SYN] 2.3.9)');
  assert.notEqual(decision.outcome.kind, 'LOAD_UP', 'the stored decision holds the re-decided outcome, no load-up');
  assert.equal(head.runtime.ledger[sessions.a2].status, 'deleted');
  assert.deepEqual(Object.values(head.runtime.exposures).filter((e) => e.workoutId === sessions.a2), [], 'no exposure of the deleted workout is left to decide');

  await nothingNewNow('2026-12-03T14:00:00.000Z');
});

test('a session edited in Hevy to fewer reps: decided again once from its state before, the targets of that history logged once', async () => {
  const a3 = logSession(world, model, {
    sessionKey: 'A', routineId: built.routineIds.A, start: '2026-12-04T17:00:00.000Z',
    reps: (track) => (track.trackId === progressTrack ? track.top : track.lo + 1),
  });
  world.at('2026-12-05T08:00:00.000Z');
  assert.equal(decideAll(model, a3.logged).get(progressTrack), 'LOAD_UP');
  await recalcRun(5, () => model.commit(5));

  // The lifter corrects the session in Hevy: the lift's sets were lo + 2 reps each, below the top of the range.
  const edited = model.trackOf(progress).lo + 2;
  const templateId = built.plan.prescription.sessions.find((s) => s.key === 'A').slots.find((s) => s.key === progress).templateId;
  world.at('2026-12-05T10:00:00.000Z');
  world.fake.control.editWorkout(a3.workout.id, (w) => {
    for (const exercise of w.exercises) {
      if (exercise.exercise_template_id === templateId) for (const set of exercise.sets) set.reps = edited;
    }
  });
  world.at('2026-12-05T11:00:00.000Z');
  model.restoreState(4);
  const logged = new Map([...a3.logged].map(([trackId, reps]) => [trackId, trackId === progressTrack ? edited : reps]));
  assert.equal(decideAll(model, logged).get(progressTrack), 'REPS_UP', 'the edited session raises the rep target at the v4 load');
  const { report } = await recalcRun(6, () => model.commit(6));
  assert.ok(report.workouts.some((w) => w.id === a3.workout.id), 'the edit is reported');

  const head = world.plan(planId);
  const track = head.prescription.tracks[progressTrack];
  assert.equal(track.rx.load, historyTrack(4, progressTrack).rx.load, 'the load-up is undone: the edited sets did not reach the top');
  assert.equal(track.rx.target, model.trackOf(progress).target, 'the rep target the edited sets earn, applied once');
  assert.deepEqual(head.changelog.filter((c) => c.kind === 'CORRECTION').map((c) => c.scope?.trackId), [progressTrack]);
  const decision = head.runtime.decisions[`${runIds[5]}/${progressTrack}`];
  assert.deepEqual((decision?.repairs ?? []).map((r) => r.result), ['corrected'], 'v5\'s decision records its repair');
  assert.equal(decision.outcome.kind, 'REPS_UP', 'the stored decision now holds the re-decided outcome');

  await nothingNewNow('2026-12-05T12:00:00.000Z');
});

test('the next session is decided once, from the corrected state', async () => {
  const a4 = logSession(world, model, {
    sessionKey: 'A', routineId: built.routineIds.A, start: '2026-12-07T17:00:00.000Z',
    reps: (track) => (track.trackId === progressTrack ? track.top : track.lo + 1),
  });
  world.at('2026-12-08T08:00:00.000Z');
  assert.equal(decideAll(model, a4.logged).get(progressTrack), 'LOAD_UP');
  await recalcRun(7, () => model.commit(7));
  const decisions = world.plan(planId).runtime.decisions;
  const decided = Object.keys(decisions).filter((id) => id.endsWith(`/${progressTrack}`)).sort();
  assert.deepEqual(decided, [2, 3, 5, 7].map((v) => `${runIds[v]}/${progressTrack}`).sort(), 'one decision per run whose workouts trained the lift, none for the repair runs');
  assert.deepEqual(decisions[`${runIds[7]}/${progressTrack}`].stateBefore.rx, historyTrack(6, progressTrack).rx, 'decided from the corrected state');
  await nothingNewNow('2026-12-08T09:00:00.000Z');
});

test('a deleted session whose decisions later runs superseded: reported, nothing to change, and the run says so (kind none)', async () => {
  // A1 (v2's session) fed the first decision of every track of A, and A2 to A4 decided each of them again since, so
  // [SYN] 2.3.9 reports its decisions as superseded and repairs none: the plan stays as it is, an explicit no-change
  // result (R-09-001), never an engine error.
  const a1 = Object.entries(world.plan(planId).runtime.ledger).filter(([, L]) => L.status === 'matched' && L.startTime.startsWith('2026-11-27')).map(([id]) => id);
  assert.equal(a1.length, 1, 'the 27 November session');
  world.at('2026-12-08T10:00:00.000Z');
  world.fake.control.deleteWorkout(a1[0]);
  world.at('2026-12-08T11:00:00.000Z');
  const planText = world.planFile(planId);
  world.clearRequests();
  const report = await recalcSync(world, planId);
  assert.ok(report.workouts.some((w) => w.id === a1[0]), 'the deletion is reported');
  const run = await world.cli(['recalc-preview', '--plan', planId, '--run', report.runId, '--answers', world.state.writeInbox('answers.json', { schema: 'answers/1', planId, runId: report.runId })]);
  assert.equal(run.code, 0, `exit ${run.code} ${run.stdout.slice(0, 2000)}`);
  assert.equal(run.json.data.kind, 'none', 'nothing needed to change');
  assert.equal(run.json.data.token, undefined);
  assert.deepEqual(world.fake.requests.filter((r) => r.method !== 'GET'), []);
  assert.equal(world.planFile(planId), planText);
});
