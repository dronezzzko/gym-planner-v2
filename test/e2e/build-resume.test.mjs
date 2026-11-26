// A build whose second routine POST is written by Hevy but never answered (DESIGN 13.3 `build-resume`, 7.5 step 5,
// [SYN 2.6]): the write is never sent again; the planner finds the routine by folder, exact title and created_at, and
// the same apply command run again creates nothing. The timeout costs one 30-second TIMEOUT_MS (4.19).
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { loadSeed } from '../fake-hevy/server.mjs';
import {
  accountObjects,
  applyArgs,
  expectError,
  expectOk,
  expectedBuildRequests,
  makeProfile,
  openBuild,
  requestsSince,
  stageBuild,
  writesOf,
} from './build-harness.test.mjs';

describe('build-plan resume: the second routine POST times out after Hevy saved it', { concurrency: false }, () => {
  let h;
  let build;
  let mark;
  let first;

  before(async () => {
    h = await openBuild({ label: 'e2e-build-resume' });
    build = await stageBuild(h, makeProfile('beginnerFullBodyKg'), { catalog: loadSeed('empty').templates });
  });
  after(async () => {
    await h?.close();
  });

  test('apply --confirm never re-sends the unanswered POST and still finishes with every routine read back', async () => {
    mark = h.fake.requests.length;
    h.fake.control.inject({ method: 'POST', path: '/v1/routines', after: 1, outcome: 'applyThenTimeout' });
    first = await h.cli(applyArgs(build.planId, build.runId, build.token, '--confirm'));
    const data = expectOk(first);
    const account = accountObjects(h.fake);
    assert.deepEqual(account.folders.map((f) => f.title), ['Full Body 3x']);
    const expected = expectedBuildRequests(build.staged, build.ctx, { folderId: account.folders[0].id, draftLoads: build.runFolder.draftLoads });
    const sent = requestsSince(h.fake, mark);
    assert.deepEqual(writesOf(sent), expected, 'each POST exactly once, the timed-out one included');
    const posts = sent.map((r, i) => (r.method === 'POST' && r.path === '/v1/routines' ? i : -1)).filter((i) => i >= 0);
    const between = sent.slice(posts[1] + 1, posts[2]);
    assert.ok(between.some((r) => r.method === 'GET' && r.path === '/v1/routines'), 'the unanswered POST is looked up in the routine list (7.5 step 5)');
    assert.ok(between.every((r) => r.method === 'GET'));
    assert.deepEqual(account.routines.map((r) => r.title).sort(), ['A - Full Body', 'B - Full Body', 'C - Full Body']);
    assert.equal(data.applied, true);
    assert.equal(data.verification, 'verified');
    const plan = h.state.readJson(`plans/${build.planId}/plan.json`);
    for (const s of build.staged.prescription.sessions) {
      assert.equal(plan.hevy.bindings[s.key].routineId, account.routines.find((r) => r.title === s.title).id, `${s.key}: the id Hevy holds is recorded`);
    }
    assert.equal(plan.hevy.folderId, account.folders[0].id);
    assert.ok(!h.state.exists(`plans/${build.planId}/journal.json`));
  });

  test('the same apply command run again is refused and creates no duplicate', async () => {
    const again = h.fake.requests.length;
    expectError(await h.cli(applyArgs(build.planId, build.runId, build.token, '--confirm')), 5, 'RUN_SUPERSEDED');
    assert.deepEqual(writesOf(requestsSince(h.fake, again)), []);
    const account = accountObjects(h.fake);
    assert.equal(account.folders.length, 1);
    assert.equal(account.routines.length, 3);
  });
});
