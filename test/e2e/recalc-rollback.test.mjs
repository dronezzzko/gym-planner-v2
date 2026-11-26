// End-to-end rollback after recalculation (DESIGN.md 11.4 step 10, 13.3; [PRO] 2.19, E17): two recalculations on
// the fake, then `versions`, `rollback-preview` and `apply` back to version 2 and then to version 1. A rollback's
// payloads equal version K's rendered payloads in every field except the routine note's version label, which names
// the new version ([PRO] 2.19 step 7, R-09-095); an exercise note's line the user added in the app stays (10.5); the
// unchanged routines get label-only PUTs (13.3); workouts logged since version K stay consumed, so the next sync
// finds nothing new.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import {
  buildPlan,
  confirmApply,
  decideAll,
  dryApply,
  logSession,
  openWorld,
  plannedRequests,
  recalcPreview,
  recalcSync,
  RecalcModel,
} from './recalc-harness.test.mjs';

const USER_LINE = 'Chalk helps here.';

let world;
let built;
let model;
let planId;
let progress;

before(async () => {
  world = await openWorld('e2e-recalc-rollback');
  built = await buildPlan(world);
  planId = built.planId;
  model = new RecalcModel(built);
  progress = model.slotsOf('A').find((k) => {
    const track = model.trackOf(k);
    return track.templateType === 'weight_reps' && track.slots.length === 1;
  });
  assert.ok(progress, 'session A has a weight exercise of its own');
});

after(async () => {
  await world?.close();
});

async function recalcRun(version) {
  const report = await recalcSync(world, planId);
  assert.equal(report.nothingNew, false);
  assert.deepEqual(report.questions, []);
  const preview = await recalcPreview(world, planId, report.runId);
  assert.equal(preview.kind, 'prescription');
  assert.match(preview.token, /^[0-9a-f]{16}$/);
  const expected = model.commit(version);
  world.clearRequests();
  const applied = await confirmApply(world, planId, report.runId, preview.token);
  assert.equal(applied.version, version);
  assert.deepEqual(
    world.writes(),
    model.sessionKeys.map((k) => ({ method: 'PUT', path: `/v1/routines/${built.routineIds[k]}`, body: expected[k] })),
  );
}

test('two recalculations commit versions 2 and 3', async () => {
  world.at('2026-11-27T12:00:00.000Z');
  world.fake.control.appEdit(built.routineIds.A, [{ op: 'appendNote', exercise: model.slots.get(progress).index, text: USER_LINE }]);
  model.appendUserLine(progress, USER_LINE);
  const inRange = (track) => track.lo + 1;
  const a1 = logSession(world, model, { sessionKey: 'A', routineId: built.routineIds.A, start: '2026-11-27T17:00:00.000Z', reps: inRange });
  const b1 = logSession(world, model, { sessionKey: 'B', routineId: built.routineIds.B, start: '2026-11-29T10:00:00.000Z', reps: inRange });
  world.at('2026-11-30T08:00:00.000Z');
  decideAll(model, a1.logged, b1.logged);
  await recalcRun(2);

  const progressTrack = model.trackOf(progress).trackId;
  const a2 = logSession(world, model, {
    sessionKey: 'A',
    routineId: built.routineIds.A,
    start: '2026-12-02T17:00:00.000Z',
    reps: (track) => (track.trackId === progressTrack ? track.top : track.lo + 1),
  });
  world.at('2026-12-03T08:00:00.000Z');
  const decisions = decideAll(model, a2.logged);
  assert.equal(decisions.get(progressTrack), 'LOAD_UP');
  await recalcRun(3);

  const listed = await world.ok(['versions', '--plan', planId]);
  assert.deepEqual(
    listed.versions.map((v) => [v.version, v.kind, v.source]),
    [[1, 'prescription', 'build'], [2, 'prescription', 'recalc'], [3, 'prescription', 'recalc']],
  );
});

test('rollback to version 2: version 2 payloads with the v4 label, the user line kept, label-only PUTs elsewhere', async () => {
  world.at('2026-12-03T09:00:00.000Z');
  const sync = await recalcSync(world, planId);
  assert.equal(sync.nothingNew, true);
  world.clearRequests();
  const preview = await world.ok(['rollback-preview', '--plan', planId, '--to', '2']);
  assert.deepEqual(world.writes(), [], 'rollback-preview reads only (5.2)');
  assert.equal(preview.kind, 'prescription');
  assert.deepEqual(preview.questions, []);
  assert.equal(preview.validation.passed, true);
  assert.match(preview.token, /^[0-9a-f]{16}$/);
  assert.deepEqual(
    preview.writes.map((w) => [w.op, w.title]),
    model.sessionKeys.map((k) => ['PUT', built.posts[k].routine.title]),
    'every active routine is written: a rollback is a new prescription version (10.3)',
  );
  assert.ok(preview.changes.some((c) => c.slot === progress), 'the restored load is listed for its exercise ([PRO] 2.19 step 6)');

  const before = world.planFile(planId);
  const dry = await dryApply(world, planId, preview.runId, preview.token);
  assert.equal(dry.dryRun, true);
  assert.equal(world.planFile(planId), before);
  assert.deepEqual(world.writes(), []);

  const expected = model.rollback(2, 4);
  const applied = await confirmApply(world, planId, preview.runId, preview.token);
  assert.equal(applied.version, 4);
  const sent = world.writes();
  assert.deepEqual(
    sent,
    model.sessionKeys.map((k) => ({ method: 'PUT', path: `/v1/routines/${built.routineIds[k]}`, body: expected[k] })),
  );
  assert.deepEqual(plannedRequests(world, planId, preview.runId), sent);
  const head = world.plan(planId).header;
  assert.deepEqual(
    { version: head.version, kind: head.kind, source: head.source, rollbackOf: head.rollbackOf, noteVersion: head.noteVersion },
    { version: 4, kind: 'prescription', source: 'rollback', rollbackOf: 2, noteVersion: 4 },
  );
});

test('rollback to version 1: the build payloads again, empty loads and find-your-weight lines, with the v5 label', async () => {
  world.at('2026-12-03T10:00:00.000Z');
  world.clearRequests();
  const preview = await world.ok(['rollback-preview', '--plan', planId, '--to', '1']);
  assert.deepEqual(world.writes(), []);
  assert.match(preview.token, /^[0-9a-f]{16}$/);
  const expected = model.rollback(1, 5);
  await dryApply(world, planId, preview.runId, preview.token);
  const applied = await confirmApply(world, planId, preview.runId, preview.token);
  assert.equal(applied.version, 5);
  assert.deepEqual(
    world.writes(),
    model.sessionKeys.map((k) => ({ method: 'PUT', path: `/v1/routines/${built.routineIds[k]}`, body: expected[k] })),
  );
  const head = world.plan(planId).header;
  assert.equal(head.rollbackOf, 1);
  assert.equal(head.source, 'rollback');
});

test('workouts logged since the target stay consumed: the next sync finds nothing new', async () => {
  world.at('2026-12-03T11:00:00.000Z');
  const planText = world.planFile(planId);
  world.clearRequests();
  const report = await recalcSync(world, planId);
  assert.equal(report.nothingNew, true, '[PRO] 2.19 step 6: they are not re-applied');
  assert.ok(world.fake.requests.every((r) => r.method === 'GET'));
  assert.equal(world.planFile(planId), planText);
});
