// End-to-end idempotence of recalculation (DESIGN.md 13.2 "Idempotent re-runs", 13.3 `recalc-twice`; [SYN] E10, 7
// items 16 and 21; [PRO] 7 property 1, 2.17 "a run with nothing new commits nothing"):
// - a preview the user does not confirm changes nothing, and the next sync, on the same run id (run ids come from
//   `runCounter`, which only a commit moves, [SYN] 2.7), proposes the same requests;
// - once that run is applied, the same apply command, and the token of the overwritten first preview, are refused
//   with exit 5 and send nothing (4.17 `RUN_SUPERSEDED`, `TOKEN_MISMATCH`);
// - after the commit, two runs in a row with nothing new send only GETs, leave plan.json, its history and the sync
//   cache byte-identical, still write their run folder, and preview kind `none` with no token.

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

let world;
let built;
let model;
let planId;
const runs = {};

before(async () => {
  world = await openWorld('e2e-recalc-twice');
  built = await buildPlan(world);
  planId = built.planId;
  model = new RecalcModel(built);
  const inRange = (track) => track.lo + 1;
  const a = logSession(world, model, { sessionKey: 'A', routineId: built.routineIds.A, start: '2026-11-27T17:00:00.000Z', reps: inRange });
  const b = logSession(world, model, { sessionKey: 'B', routineId: built.routineIds.B, start: '2026-11-29T10:00:00.000Z', reps: inRange });
  decideAll(model, a.logged, b.logged);
  runs.workouts = [a.workout.id, b.workout.id].sort();
});

after(async () => {
  await world?.close();
});

const bodiesByPath = (requests) => requests.map(({ method, path, body }) => ({ method, path, body }));

test('a preview left unconfirmed changes nothing, and the next run proposes the same requests', async () => {
  world.at('2026-11-30T08:00:00.000Z');
  const planText = world.planFile(planId);
  const first = await recalcSync(world, planId);
  assert.equal(first.nothingNew, false);
  const firstPreview = await recalcPreview(world, planId, first.runId);
  await dryApply(world, planId, first.runId, firstPreview.token);
  const firstRequests = bodiesByPath(plannedRequests(world, planId, first.runId));
  assert.equal(world.planFile(planId), planText, 'sync, preview and dry run leave plan.json as it was (5.2)');
  assert.deepEqual(world.writes(), []);

  world.at('2026-11-30T09:00:00.000Z');
  const second = await recalcSync(world, planId);
  assert.equal(second.runId, first.runId, 'no commit happened, so the run counter did not move ([SYN] 2.7)');
  assert.equal(second.nothingNew, false, 'the workouts were not consumed: no version was committed');
  assert.deepEqual(second.workouts.map((w) => w.id).sort(), runs.workouts);
  for (const w of second.workouts) assert.equal(w.transition, 'NEW');
  const secondPreview = await recalcPreview(world, planId, second.runId);
  await dryApply(world, planId, second.runId, secondPreview.token);
  assert.deepEqual(
    bodiesByPath(plannedRequests(world, planId, second.runId)),
    firstRequests,
    '[SYN] 7 item 21: a declined preview proposes the same changes next run',
  );
  Object.assign(runs, { first, firstPreview, second, secondPreview });
});

test('the run applies the expected routines; the same apply again and the overwritten token are refused', async () => {
  const { firstPreview, second, secondPreview } = runs;
  const expected = model.commit(2);
  world.clearRequests();
  const applied = await confirmApply(world, planId, second.runId, secondPreview.token);
  assert.equal(applied.version, 2);
  assert.deepEqual(
    world.writes(),
    model.sessionKeys.map((k) => ({ method: 'PUT', path: `/v1/routines/${built.routineIds[k]}`, body: expected[k] })),
  );
  const planText = world.planFile(planId);
  world.clearRequests();
  const again = await world.cli(['apply', '--plan', planId, '--run', second.runId, '--token', secondPreview.token, '--confirm']);
  assert.equal(again.code, 5, 'an applied run is not applied twice: the head moved since its preview (4.17)');
  assert.equal(again.json?.error?.code, 'RUN_SUPERSEDED');
  if (firstPreview.token !== secondPreview.token) {
    const old = await world.cli(['apply', '--plan', planId, '--run', second.runId, '--token', firstPreview.token, '--confirm']);
    assert.equal(old.code, 5, 'the token of the overwritten preview is refused (4.17)');
    assert.ok(['TOKEN_MISMATCH', 'RUN_SUPERSEDED'].includes(old.json?.error?.code), old.stdout);
  }
  assert.deepEqual(world.writes(), []);
  assert.equal(world.planFile(planId), planText);
});

test('two runs with nothing new in a row: GETs only, every file byte-identical, preview kind none', async () => {
  const planText = world.planFile(planId);
  const history = world.state.fileHashes(`plans/${planId}/history`);
  const cache = world.state.readText('.cache/hevy/workouts.json');
  for (const at of ['2026-11-30T10:00:00.000Z', '2026-11-30T10:05:00.000Z']) {
    world.at(at);
    world.clearRequests();
    const report = await recalcSync(world, planId);
    assert.equal(report.nothingNew, true, `${at}: [SYN] E10`);
    assert.deepEqual(report.questions, []);
    assert.equal(report.pendingApply, null);
    assert.ok(world.state.exists(`plans/${planId}/runs/${report.runId}/reconcile.json`), 'the run folder exists even when nothing is new (5.2)');
    const preview = await recalcPreview(world, planId, report.runId);
    assert.equal(preview.kind, 'none');
    assert.equal(preview.token, undefined);
    assert.ok(world.fake.requests.length > 0);
    assert.deepEqual(world.fake.requests.filter((r) => r.method !== 'GET'), [], 'only GETs ([PRO] 7 property 1)');
    assert.equal(world.planFile(planId), planText, 'plan.json byte-identical');
    assert.deepEqual(world.state.fileHashes(`plans/${planId}/history`), history, 'no version committed');
    assert.equal(world.state.readText('.cache/hevy/workouts.json'), cache, 'the sync cache byte-identical');
  }
});
