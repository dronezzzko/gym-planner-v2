// An interrupted build resumed a day and more later (DESIGN 13.3 `build-resume-stale`, 4.17, 7.5 steps 2 and 4,
// [SYN 2.1, 2.6]): the connection drops on the second routine POST before Hevy saves it, so the apply stops with its
// journal open (exit 6); doctor and a new plan-preview report the pending save; 30 hours later the same apply command
// finishes it without RUN_STALE and without sending anything twice.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { loadSeed } from '../fake-hevy/server.mjs';
import {
  HOUR_MS,
  accountObjects,
  applyArgs,
  expectOk,
  expectedBuildRequests,
  makeProfile,
  openBuild,
  requestsSince,
  stageBuild,
  writesOf,
} from './build-harness.test.mjs';

describe('build-plan resume after 30 hours: the second routine POST never reached Hevy', { concurrency: false }, () => {
  let h;
  let build;
  let command;
  let folderId;
  let idA;

  before(async () => {
    h = await openBuild({ label: 'e2e-build-resume-stale' });
    build = await stageBuild(h, makeProfile('beginnerFullBodyKg'), { catalog: loadSeed('empty').templates });
    command = `node engine/cli.mjs apply --plan ${build.planId} --run ${build.runId} --token ${build.token} --confirm`;
  });
  after(async () => {
    await h?.close();
  });

  test('apply --confirm stops with PARTIAL_APPLY (exit 6) after the folder and routine A, the journal open', async () => {
    const mark = h.fake.requests.length;
    h.fake.control.inject({ method: 'POST', path: '/v1/routines', after: 1, outcome: 'reset' });
    const run = await h.cli(applyArgs(build.planId, build.runId, build.token, '--confirm'));
    assert.equal(run.code, 6, run.stdout.slice(0, 1500));
    assert.equal(run.json.ok, false);
    assert.equal(run.json.error.code, 'PARTIAL_APPLY');
    assert.equal(run.json.error.details.runId, build.runId);
    assert.equal(run.json.error.details.written, 2);
    assert.equal(run.json.error.details.remaining, 2);
    assert.equal(run.json.error.details.command, command);
    const account = accountObjects(h.fake);
    assert.equal(account.folders.length, 1);
    assert.deepEqual(account.routines.map((r) => r.title), ['A - Full Body']);
    folderId = account.folders[0].id;
    idA = account.routines[0].id;
    const expected = expectedBuildRequests(build.staged, build.ctx, { folderId, draftLoads: build.runFolder.draftLoads });
    assert.deepEqual(writesOf(requestsSince(h.fake, mark)), expected.slice(0, 3), 'the folder, A, then the B attempt that never arrived');
    assert.ok(!h.state.exists(`plans/${build.planId}/plan.json`), 'nothing is committed while the journal is open');
  });

  test('journal.json holds the staged plan and every request, with the folder and routine A ids recorded as Hevy returned them', () => {
    const journal = h.state.readJson(`plans/${build.planId}/journal.json`);
    assert.equal(journal.runId, build.runId);
    assert.deepEqual(journal.staged.prescription, build.staged.prescription);
    const expected = expectedBuildRequests(build.staged, build.ctx, { folderId, draftLoads: build.runFolder.draftLoads });
    assert.deepEqual(journal.entries.map((e) => [e.method, e.path, e.title]), expected.map((r) => [r.method, r.path, r.body.routine?.title ?? r.body.routine_folder.title]));
    assert.equal(journal.entries[0].newId, folderId);
    assert.equal(journal.entries[1].newId, idA);
    assert.deepEqual(journal.entries.slice(0, 2).map((e) => e.status), ['verified', 'verified']);
    assert.ok(journal.entries.slice(2).every((e) => !['verified', 'written', 'unknown'].includes(e.status)), JSON.stringify(journal.entries.map((e) => e.status)));
    assert.deepEqual(journal.entries[1].body, expected[1].body);
  });

  test('doctor and a new plan-preview report the pending save instead of staging another run', async () => {
    const mark = h.fake.requests.length;
    const doctor = expectOk(await h.cli(['doctor']));
    assert.deepEqual(doctor.pendingApply, [{ planId: build.planId, runId: build.runId, written: 2, remaining: 2, command }]);
    const p = expectOk(await h.cli(['plan-preview', '--plan', build.planId]));
    assert.deepEqual(p.pendingApply, { runId: build.runId, written: 2, remaining: 2, command });
    assert.equal(p.token, undefined, 'no token while a journal is open (5.3)');
    assert.deepEqual(h.state.listFiles(`plans/${build.planId}/runs`).filter((f) => f.endsWith('preview.json')), [`plans/${build.planId}/runs/${build.runId}/preview.json`]);
    assert.deepEqual(writesOf(requestsSince(h.fake, mark)), []);
  });

  test('30 hours later the same apply command finishes the save: no RUN_STALE, B and C posted once, nothing repeated', async () => {
    h.fake.control.clock.advance(30 * HOUR_MS);
    const mark = h.fake.requests.length;
    const data = expectOk(await h.cli(applyArgs(build.planId, build.runId, build.token, '--confirm')));
    assert.equal(data.applied, true);
    assert.equal(data.verification, 'verified');
    const expected = expectedBuildRequests(build.staged, build.ctx, { folderId, draftLoads: build.runFolder.draftLoads });
    const sent = requestsSince(h.fake, mark);
    assert.deepEqual(writesOf(sent), expected.slice(2), 'only the routines Hevy never received');
    const firstWrite = sent.findIndex((r) => r.method !== 'GET');
    assert.ok(sent.slice(0, firstWrite).some((r) => r.path === '/v1/routines'), 'the unsettled POST is first searched for in Hevy ([SYN 2.1])');
    const account = accountObjects(h.fake);
    assert.equal(account.folders.length, 1);
    assert.deepEqual(account.routines.map((r) => r.title).sort(), ['A - Full Body', 'B - Full Body', 'C - Full Body']);
    const plan = h.state.readJson(`plans/${build.planId}/plan.json`);
    assert.equal(plan.hevy.folderId, folderId);
    assert.equal(plan.hevy.bindings.A.routineId, idA);
    for (const s of build.staged.prescription.sessions) {
      assert.equal(plan.hevy.bindings[s.key].routineId, account.routines.find((r) => r.title === s.title).id);
      assert.equal(plan.runtime.pushed[s.key].verification.status, 'verified');
    }
    assert.equal(plan.header.verification, 'verified');
    assert.ok(!h.state.exists(`plans/${build.planId}/journal.json`));
    assert.deepEqual(expectOk(await h.cli(['doctor'])).pendingApply, []);
  });
});
