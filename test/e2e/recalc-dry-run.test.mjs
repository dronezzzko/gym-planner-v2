// End-to-end dry run of the recalculate-plan flow (DESIGN.md 11.4, 13.3 `recalc-dry-run`, 13.4 `demo:recalc`;
// [SYN] 7 items 18 and 19, [PRO] 7), against the local fake with synthetic data. It runs the skill's commands in
// order (recalc-sync, recalc-preview, apply without and with --confirm) after a plan built and applied the way
// build-plan does, and asserts the exact request bodies the fake receives.
//
// The routine-states series a to d of test/fixtures/hevy/README.md, rebuilt through the fake's control operations on
// the plan's own routines: a = the routines as applied; b = a workout logged from the routine with Hevy's automatic
// value update (H-APP-1; ranged sets exempt, H-APP-2, and in week 2 the failure case that drops the ranges, H-APP-9);
// c = edits in the app (a line appended to an exercise note, a rest timer changed); d = a routine deleted in the app.
// Week 1 also misses session C, and week 2 misses session B. In week 3 Hevy drops the ranges again: the stored
// "Restore ranges" answer applies without a question ([SYN] E4b), and since nothing the plan renders changed (the
// exercise loaded up in week 2 falls one rep short of its range once, which holds it, and the others stay under their
// targets, [PRO] 2.7), the routine is restored under a `state` version that keeps the routine notes' label ([PRO] 2.17,
// [SYN] 2.5 step 5).
//
// The rest the user lengthens in the app in week 2 stays inside its rest class, but the generator fills a session up
// to the time the plan allows (the cap less `time.margin`, 8.3), so the longer rest takes B past that time while it
// stays within the user's own cap (the fixture's 76 minutes): C5 asks about it with "Keep my change" first and
// recommended (Stage 6 finding P2-04), the user keeps it, and the rest is adopted.
//
// Every expected body comes from recalc-harness.test.mjs's model of the design (no engine output is copied).

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import {
  answersFile,
  buildPlan,
  confirmApply,
  decideAll,
  dryApply,
  expectedChanges,
  logSession,
  openWorld,
  optionId,
  plannedRequests,
  recalcPreview,
  recalcSync,
  RecalcModel,
} from './recalc-harness.test.mjs';

const USER_LINE = 'Straps on the last set, grip gives out first.';

let world;
let built;
let model;
let planId;
const ids = {};

before(async () => {
  world = await openWorld('e2e-recalc-dry-run');
  built = await buildPlan(world);
  planId = built.planId;
  model = new RecalcModel(built);
  Object.assign(ids, built.routineIds);
});

after(async () => {
  await world?.close();
});

/** The scenario's slots, chosen by what they are so a regenerated plan keeps the scenario's meaning. */
function pickSlots() {
  const singleWeight = (key) => {
    const track = model.trackOf(key);
    return track.templateType === 'weight_reps' && track.slots.length === 1;
  };
  const progress = model.slotsOf('A').find((k) => singleWeight(k) && model.trackOf(k).grid.kind === 'linear' && model.trackOf(k).grid.base >= 2000)
    ?? model.slotsOf('A').find(singleWeight);
  assert.ok(progress, 'session A has a weight exercise of its own to progress');
  const posts = built.posts.B.routine.exercises;
  const rest = model.slotsOf('B').find((k, i) => singleWeight(k) && posts[i].superset_id === null && posts[i].rest_seconds >= 120 && posts[i].rest_seconds <= 150);
  assert.ok(rest, 'session B has a straight-set compound whose timer can move up 30 s inside [120, 180]');
  return { progress, rest };
}

const inRange = (track) => track.lo + 1;
const bySlot = (x, y) => (x.slot < y.slot ? -1 : x.slot > y.slot ? 1 : 0);
const thisRun = {};
let slots;

test('week 1: the sync reads the logged sessions, the missed one and the app note; nothing is asked', async () => {
  slots = pickSlots();
  world.at('2026-11-27T12:00:00.000Z');
  world.fake.control.appEdit(ids.A, [{ op: 'appendNote', exercise: model.slots.get(slots.progress).index, text: USER_LINE }]);
  model.appendUserLine(slots.progress, USER_LINE);
  const a = logSession(world, model, { sessionKey: 'A', routineId: ids.A, start: '2026-11-27T17:00:00.000Z', reps: inRange });
  const b = logSession(world, model, { sessionKey: 'B', routineId: ids.B, start: '2026-11-29T10:00:00.000Z', reps: inRange });
  world.at('2026-11-30T08:00:00.000Z');
  world.clearRequests();

  const report = await recalcSync(world, planId);
  assert.deepEqual(world.writes(), [], 'recalc-sync sends GET requests only ([SYN] 2.2)');
  assert.equal(report.nothingNew, false);
  assert.match(report.runId, /^run-\d{4,}$/);
  assert.deepEqual(report.questions, [], 'an automatic update the workout explains and an added note line ask nothing ([SYN] E1, E2)');
  const workouts = Object.fromEntries(report.workouts.map((w) => [w.id, w]));
  for (const [logged, session] of [[a, 'A'], [b, 'B']]) {
    const entry = workouts[logged.workout.id];
    assert.ok(entry, `workout of session ${session} is in the report`);
    assert.equal(entry.transition, 'NEW');
    assert.equal(entry.session, session);
    assert.deepEqual([...entry.exposures].sort(), [...model.slotsOf(session)].sort(), `every slot of ${session} has its exposure`);
    assert.deepEqual(entry.skipped, []);
  }
  const routines = Object.fromEntries(report.routines.map((r) => [r.session, r]));
  for (const session of ['A', 'B']) {
    assert.deepEqual(
      routines[session].observations,
      { rangedUpdated: 0, rangedKept: model.slotsOf(session).length, fixedUpdated: 0, fixedKept: 0 },
      `session ${session}: every exercise is ranged and Hevy left it alone (H-APP-2, [SYN] E1 observations)`,
    );
  }
  assert.equal(routines.C.state, 'unchanged', 'the missed session C was not touched');
  assert.ok(routines.A.items.some((item) => item.class === 'note'), 'the line added in the app is a note item ([SYN] E2)');
  assert.ok(world.state.exists(`plans/${planId}/runs/${report.runId}/reconcile.json`), 'the run folder holds the report (5.2)');
  thisRun.report = report;
  thisRun.logged = [a.logged, b.logged];
});

test('week 1: recalc-preview calibrates every logged load and issues a token; dry runs write nothing', async () => {
  const { report } = thisRun;
  world.clearRequests();
  const preview = await recalcPreview(world, planId, report.runId);
  assert.deepEqual(world.writes(), [], 'a preview never writes to Hevy (5.2)');
  assert.equal(preview.kind, 'prescription');
  assert.deepEqual(preview.questions, []);
  assert.equal(preview.validation.passed, true);
  assert.match(preview.token, /^[0-9a-f]{16}$/);
  assert.equal(preview.command, `node engine/cli.mjs apply --plan ${planId} --run ${report.runId} --token ${preview.token} --confirm`);
  assert.deepEqual(
    preview.writes.map((w) => [w.op, w.title, w.permanent]),
    model.sessionKeys.map((k) => ['PUT', built.posts[k].routine.title, false]),
    'a prescription version renames the label of every active routine, so all are written (10.3)',
  );

  const decisions = decideAll(model, ...thisRun.logged);
  const changes = preview.changes
    .filter((c) => c.reason === 'CALIBRATED' || c.reason === 'ALL_SETS_AT_TOP')
    .map((c) => ({ slot: c.slot, reason: c.reason, repRange: c.to.repRange }))
    .sort(bySlot);
  assert.deepEqual(changes, expectedChanges(model, decisions), 'one CALIBRATED change per slot of each logged loaded track ([PRO] T3, 2.2 top)');
  thisRun.preview = preview;
  thisRun.expected = model.commit(2);

  const before = world.planFile(planId);
  const dry = await dryApply(world, planId, report.runId, preview.token);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.writePlan, `plans/${planId}/runs/${report.runId}/writeplan.json`);
  assert.deepEqual(
    dry.wouldWrite.map((w) => [w.method, w.path, w.title]),
    model.sessionKeys.map((k) => ['PUT', `/v1/routines/${ids[k]}`, built.posts[k].routine.title]),
  );
  assert.equal(world.planFile(planId), before, 'a dry run changes nothing locally (5.2)');
  assert.deepEqual(world.writes(), [], 'a dry run sends nothing to Hevy');

  const wrong = await world.cli(['apply', '--plan', planId, '--run', report.runId, '--token', '0123456789abcdef', '--confirm']);
  assert.equal(wrong.code, 5, 'a typed token is refused with exit 5 (4.17)');
  assert.equal(wrong.json?.error?.code, 'TOKEN_MISMATCH');
  assert.deepEqual(world.writes(), [], 'a refused apply writes nothing');
  assert.equal(world.planFile(planId), before);
});

test('week 1: apply --confirm sends exactly the full routines with refreshed DO and PROGRESS lines and the user line kept', async () => {
  const { report, preview, expected } = thisRun;
  world.clearRequests();
  const applied = await confirmApply(world, planId, report.runId, preview.token);
  assert.equal(applied.applied, true);
  assert.equal(applied.version, 2);
  assert.equal(applied.verification, 'verified');
  const sent = world.writes();
  assert.deepEqual(
    sent,
    model.sessionKeys.map((k) => ({ method: 'PUT', path: `/v1/routines/${ids[k]}`, body: expected[k] })),
    'every PUT is the complete routine (7.4), the plan folder kept, the routine note re-sent with v2',
  );
  assert.deepEqual(plannedRequests(world, planId, report.runId), sent, 'writeplan.json is what --confirm sent, request for request (5.3)');
  const head = world.plan(planId).header;
  assert.deepEqual(
    { version: head.version, kind: head.kind, source: head.source, noteVersion: head.noteVersion, verification: head.verification },
    { version: 2, kind: 'prescription', source: 'recalc', noteVersion: 2, verification: 'verified' },
  );
  for (const w of applied.writes) assert.equal(w.routineNote, 'not_readable', 'the routine note cannot be read back (H-RT-9)');
});

test('week 2: progress, an adopted rest kept past the plan\'s time, ranges dropped by the automatic update and a deleted routine', async () => {
  const restSlot = model.slots.get(slots.rest);
  const newRest = restSlot.rest + 30;
  world.at('2026-12-01T12:00:00.000Z');
  world.fake.control.appEdit(ids.B, [{ op: 'setRest', exercise: restSlot.index, seconds: newRest }]);
  model.adoptRest(slots.rest, newRest);
  const progressTrack = model.trackOf(slots.progress).trackId;
  const a = logSession(world, model, {
    sessionKey: 'A',
    routineId: ids.A,
    start: '2026-12-02T17:00:00.000Z',
    reps: (track) => (track.trackId === progressTrack ? track.top : track.lo + 1),
    rangedExempt: false,
  });
  world.at('2026-12-03T09:00:00.000Z');
  world.fake.control.deleteRoutine(ids.C);
  world.at('2026-12-04T08:00:00.000Z');
  world.clearRequests();

  const report = await recalcSync(world, planId);
  assert.deepEqual(world.writes(), []);
  assert.equal(report.nothingNew, false);
  assert.deepEqual(report.questions.map((q) => q.kind), ['deleted', 'range-cleared'], 'questions in QUESTION_ORDER (5.3)');
  const [deleted, cleared] = report.questions;
  assert.equal(deleted.session, 'C');
  assert.ok(cleared.sessions.includes('A'), `range-cleared is asked once per plan and touches routine A: ${JSON.stringify(cleared)}`);
  assert.equal(deleted.recommended, optionId(deleted, 'Recreate it'), '[SYN] E3: "Recreate it" recommended');
  assert.equal(cleared.recommended, optionId(cleared, 'Restore ranges'), '[SYN] E4b: "Restore ranges" recommended');
  for (const q of report.questions) {
    assert.ok(q.header.length <= 12, 'AskUserQuestion header of at most 12 characters (5.3)');
    assert.ok(q.options.length >= 2 && q.options.length <= 4);
    for (const o of q.options) assert.doesNotMatch(o.label, /,/);
  }
  const routines = Object.fromEntries(report.routines.map((r) => [r.session, r]));
  assert.equal(routines.C.state, 'deleted');
  assert.equal(routines.A.observations.rangedUpdated, model.slotsOf('A').length, 'Hevy overwrote every ranged exercise (H-APP-9, [SYN] E4)');

  const reconcile = { [deleted.id]: optionId(deleted, 'Recreate it'), [cleared.id]: optionId(cleared, 'Restore ranges') };
  const asked = await recalcPreview(world, planId, report.runId, { reconcile });
  assert.equal(asked.token, undefined, 'no token while a question is open (5.3)');
  assert.equal(asked.questions.length, 1, `one question, about the longer rest: ${JSON.stringify(asked.questions)}`);
  const [cap] = asked.questions;
  assert.deepEqual([cap.kind, cap.session, cap.codes], ['validator', 'B', ['CAP_TOO_SHORT']], 'C5 on the routine the rest was changed in');
  assert.deepEqual(cap.slots, [slots.rest], 'the question names the exercise whose rest the user changed');
  assert.ok(cap.text.includes(`within your ${built.profile.sessionCapMin}-minute limit`), `the session stays within the user's own cap (P2-04): ${cap.text}`);
  assert.equal(cap.options[0].label, 'Keep my change', 'within the cap, the user\'s change can be kept, and is offered first');
  assert.equal(cap.recommended, optionId(cap, 'Keep my change'));
  reconcile[cap.id] = optionId(cap, 'Keep my change');
  const preview = await recalcPreview(world, planId, report.runId, { reconcile });
  assert.deepEqual(world.writes(), []);
  assert.equal(preview.kind, 'prescription');
  assert.deepEqual(preview.questions, []);
  assert.match(preview.token, /^[0-9a-f]{16}$/);
  assert.deepEqual(
    preview.writes.map((w) => [w.op, w.title, w.permanent]),
    [
      ['PUT', built.posts.A.routine.title, false],
      ['PUT', built.posts.B.routine.title, false],
      ['POST', built.posts.C.routine.title, true],
    ],
    'content PUTs first, then the recreation, a permanent object (7.5 step 7, [PRO] 2.18)',
  );
  const decisions = decideAll(model, a.logged);
  assert.equal(decisions.get(progressTrack), 'LOAD_UP');
  const changes = preview.changes
    .filter((c) => c.reason === 'CALIBRATED' || c.reason === 'ALL_SETS_AT_TOP')
    .map((c) => ({ slot: c.slot, reason: c.reason, repRange: c.to.repRange }))
    .sort(bySlot);
  assert.deepEqual(changes, expectedChanges(model, decisions), 'the top of the range loads up one grid step ([PRO] E1)');
  assert.ok(preview.changes.some((c) => c.slot === slots.rest), 'the adopted rest is listed as a change of its exercise');

  const expected = model.commit(3);
  const dry = await dryApply(world, planId, report.runId, preview.token);
  assert.deepEqual(
    dry.wouldWrite.map((w) => [w.method, w.path]),
    [['PUT', `/v1/routines/${ids.A}`], ['PUT', `/v1/routines/${ids.B}`], ['POST', '/v1/routines']],
  );
  assert.deepEqual(world.writes(), [], 'the dry run creates nothing, not even the recreation');
  world.clearRequests();
  const applied = await confirmApply(world, planId, report.runId, preview.token);
  assert.equal(applied.version, 3);
  assert.equal(applied.verification, 'verified');
  const sent = world.writes();
  assert.deepEqual(sent, [
    { method: 'PUT', path: `/v1/routines/${ids.A}`, body: expected.A },
    { method: 'PUT', path: `/v1/routines/${ids.B}`, body: expected.B },
    { method: 'POST', path: '/v1/routines', body: expected.C },
  ], 'ranges and plan loads restored over the copied values, the user rest kept, C recreated in the plan folder');
  assert.deepEqual(plannedRequests(world, planId, report.runId), sent);
  const recreated = applied.writes.find((w) => w.op === 'POST');
  assert.ok(recreated?.id && recreated.id !== ids.C, 'the recreation has a new routine id');
  const binding = world.plan(planId).hevy.bindings.C;
  assert.equal(binding.routineId, recreated.id);
  assert.ok(binding.routineIdHistory.includes(ids.C), 'the old id is kept in routineIdHistory ([SYN] 2.3.10 deleted)');
  ids.C = recreated.id;
});

test('week 3: the stored range policy restores silently; a state version writes only the drifted routine', async () => {
  const progressTrack = model.trackOf(slots.progress).trackId;
  assert.equal(model.trackOf(slots.progress).target, model.trackOf(slots.progress).lo, 'the load-up restarted the progress exercise at lo');
  const a = logSession(world, model, {
    sessionKey: 'A',
    routineId: ids.A,
    start: '2026-12-06T17:00:00.000Z',
    reps: (track) => (track.trackId === progressTrack ? track.lo - 1 : Math.min(track.lo + 1, track.target - 1)),
    rangedExempt: false,
  });
  world.at('2026-12-07T08:00:00.000Z');
  const report = await recalcSync(world, planId);
  assert.equal(report.nothingNew, false);
  assert.deepEqual(report.questions, [], 'range-cleared is asked once per plan; the policy now restores ([SYN] E4b)');
  const routineA = report.routines.find((r) => r.session === 'A');
  assert.equal(routineA.observations.rangedUpdated, model.slotsOf('A').length);
  for (const decision of decideAll(model, a.logged).values()) assert.equal(decision, 'NO_RENDERED_CHANGE');

  const preview = await recalcPreview(world, planId, report.runId);
  assert.equal(preview.kind, 'state', 'no rendered payload changed apart from what Hevy overwrote ([PRO] 2.17)');
  assert.deepEqual(preview.writes.map((w) => [w.op, w.title]), [['PUT', built.posts.A.routine.title]], 'only the drifted routine needs a write');
  await dryApply(world, planId, report.runId, preview.token);
  model.commitState(4);
  world.clearRequests();
  const applied = await confirmApply(world, planId, report.runId, preview.token);
  assert.equal(applied.version, 4);
  assert.deepEqual(
    world.writes(),
    [{ method: 'PUT', path: `/v1/routines/${ids.A}`, body: model.bodies[4].A }],
    'version 3 payload of A as sent before, label v3 kept',
  );
  const head = world.plan(planId).header;
  assert.deepEqual([head.version, head.kind, head.noteVersion], [4, 'state', 3]);
});

test('a re-run with nothing new sends only GETs and changes no file', async () => {
  world.at('2026-12-07T09:00:00.000Z');
  const planText = world.planFile(planId);
  const history = world.state.fileHashes(`plans/${planId}/history`);
  const cache = world.state.readText('.cache/hevy/workouts.json');
  world.clearRequests();
  const report = await recalcSync(world, planId);
  assert.equal(report.nothingNew, true, '[SYN] E10');
  assert.deepEqual(report.questions, []);
  assert.ok(world.fake.requests.length > 0 && world.fake.requests.every((r) => r.method === 'GET'));
  assert.equal(world.planFile(planId), planText, 'plan.json byte-identical');
  assert.deepEqual(world.state.fileHashes(`plans/${planId}/history`), history);
  assert.equal(world.state.readText('.cache/hevy/workouts.json'), cache, 'the sync cache byte-identical ([SYN] E10)');

  const file = answersFile(world, planId, report.runId);
  const preview = await world.ok(['recalc-preview', '--plan', planId, '--run', report.runId, '--answers', file]);
  assert.equal(preview.kind, 'none', 'nothing new and no check-in: nothing to change (5.2)');
  assert.equal(preview.token, undefined);
  assert.equal(preview.command, undefined);
  assert.deepEqual(world.writes(), []);
  assert.equal(world.planFile(planId), planText);
});
