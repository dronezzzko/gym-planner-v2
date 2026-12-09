// End-to-end: a routine edited in the app between recalc-preview and apply is never overwritten (DESIGN.md 7.5 step
// 3; [SYN] 2.6 step 2.1, 2.7, 2.8, 7 item 19). The apply's fresh GET sees the moved `updated_at`, skips that routine
// (`changed-during-run`) and writes the others; the commit keeps the skipped routine's tracks undecided with their
// exposures open and lists the session in `runtime.sync.pendingWrites`; the next run is therefore not "nothing new",
// decides those exposures exactly once and writes the routine with the user's edit merged into it.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import {
  buildPlan,
  confirmApply,
  decideAll,
  dryApply,
  logSession,
  openWorld,
  recalcPreview,
  recalcSync,
  RecalcModel,
} from './recalc-harness.test.mjs';

const USER_LINE = 'Seat on hole 4.';

let world;
let built;
let model;
let planId;
const logged = {};

before(async () => {
  world = await openWorld('e2e-recalc-changed');
  built = await buildPlan(world);
  planId = built.planId;
  model = new RecalcModel(built);
  const inRange = (track) => track.lo + 1;
  logged.A = logSession(world, model, { sessionKey: 'A', routineId: built.routineIds.A, start: '2026-11-27T17:00:00.000Z', reps: inRange }).logged;
  logged.B = logSession(world, model, { sessionKey: 'B', routineId: built.routineIds.B, start: '2026-11-29T10:00:00.000Z', reps: inRange }).logged;
  const shared = [...logged.B.keys()].filter((id) => model.tracks.get(id).slots.some((s) => model.slots.get(s).session !== 'B'));
  assert.deepEqual(shared, [], 'every track logged in B is carried by B alone, so its decision waits with B ([SYN] 2.7)');
});

after(async () => {
  await world?.close();
});

test('apply skips the routine the user edited after the preview and writes the others', async () => {
  world.at('2026-11-30T08:00:00.000Z');
  const report = await recalcSync(world, planId);
  assert.equal(report.nothingNew, false);
  assert.deepEqual(report.questions, []);
  const preview = await recalcPreview(world, planId, report.runId);
  assert.match(preview.token, /^[0-9a-f]{16}$/);
  await dryApply(world, planId, report.runId, preview.token);

  world.at('2026-11-30T08:10:00.000Z');
  const edited = model.slotsOf('B')[0];
  world.fake.control.appEdit(built.routineIds.B, [{ op: 'appendNote', exercise: model.slots.get(edited).index, text: USER_LINE }]);
  model.appendUserLine(edited, USER_LINE);

  decideAll(model, logged.A);
  const expected = model.commit(2);
  world.at('2026-11-30T08:15:00.000Z');
  world.clearRequests();
  const run = await world.cli(['apply', '--plan', planId, '--run', report.runId, '--token', preview.token, '--confirm']);
  assert.equal(run.code, 0, run.stdout);
  const applied = run.json.data;
  assert.equal(applied.version, 2);
  assert.deepEqual(
    world.writes(),
    ['A', 'C'].map((k) => ({ method: 'PUT', path: `/v1/routines/${built.routineIds[k]}`, body: expected[k] })),
    'B is not written over the user edit; A and C are written as the preview showed them',
  );
  const skipped = applied.writes.find((w) => w.title === built.posts.B.routine.title);
  assert.equal(skipped?.status, 'changed-during-run');
  const plan = world.plan(planId);
  assert.deepEqual(plan.runtime.sync.pendingWrites, ['B'], 'the session waits for a write (6c, [SYN] 2.7)');
  for (const trackId of logged.B.keys()) {
    assert.equal(plan.prescription.tracks[trackId].rx.load, null, `${trackId}: B's decision waits with B`);
  }
});

test('the next run is not "nothing new": it decides B once and writes it with the user line merged', async () => {
  world.at('2026-11-30T09:00:00.000Z');
  const report = await recalcSync(world, planId);
  assert.equal(report.nothingNew, false, 'a session pending a write keeps the run from being nothing new ([SYN] 2.8)');
  assert.deepEqual(report.questions, []);
  const preview = await recalcPreview(world, planId, report.runId);
  assert.equal(preview.kind, 'prescription');
  assert.deepEqual(
    preview.writes.map((w) => [w.op, w.title]),
    model.sessionKeys.map((k) => ['PUT', built.posts[k].routine.title]),
  );
  decideAll(model, logged.B);
  const expected = model.commit(3);
  world.clearRequests();
  const applied = await confirmApply(world, planId, report.runId, preview.token);
  assert.equal(applied.version, 3);
  assert.deepEqual(
    world.writes(),
    model.sessionKeys.map((k) => ({ method: 'PUT', path: `/v1/routines/${built.routineIds[k]}`, body: expected[k] })),
  );
  const plan = world.plan(planId);
  assert.deepEqual(plan.runtime.sync.pendingWrites ?? [], []);

  world.at('2026-11-30T09:30:00.000Z');
  const after3 = await recalcSync(world, planId);
  assert.equal(after3.nothingNew, true, 'the exposures were decided exactly once');
});
