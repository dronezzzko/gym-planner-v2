// A build against the create-response shapes other than the ones Hevy answered live (fake variants,
// test/fake-hevy/README.md): a folder POST answering the documented bare folder (live it is `{routine_folder: folder}`,
// the fake's default, H-RT-2), a routine POST answering `{routine: [routine]}` or an empty body (H-RT-3). DESIGN 4.3
// `createFolder` and `createRoutine` read every form; a POST answered without an id is never re-sent but found by
// folder, exact title and created_at (7.5 step 5), so every id is still recorded and nothing is created twice.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { loadSeed } from '../fake-hevy/server.mjs';
import {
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

const CASES = [
  { name: 'a bare folder (the documented 201) and a one-element routine array', variants: { folderEnvelope: 'bare', routineEnvelope: 'array' } },
  { name: 'routine POSTs answered with an empty body', variants: { routineEnvelope: 'empty' } },
];

describe('build-plan apply with other create-response envelopes', () => {
  for (const c of CASES) {
    test(c.name, async () => {
      const h = await openBuild({ label: 'e2e-build-envelopes', variants: c.variants });
      try {
        const build = await stageBuild(h, makeProfile('beginnerFullBodyKg'), { catalog: loadSeed('empty').templates });
        const mark = h.fake.requests.length;
        const data = expectOk(await h.cli(applyArgs(build.planId, build.runId, build.token, '--confirm')));
        const account = accountObjects(h.fake);
        assert.equal(account.folders.length, 1);
        assert.equal(account.routines.length, 3, 'one routine per session, none twice');
        const expected = expectedBuildRequests(build.staged, build.ctx, { folderId: account.folders[0].id, draftLoads: build.runFolder.draftLoads });
        assert.deepEqual(writesOf(requestsSince(h.fake, mark)), expected);
        assert.equal(data.verification, 'verified');
        const plan = h.state.readJson(`plans/${build.planId}/plan.json`);
        assert.equal(plan.hevy.folderId, account.folders[0].id);
        for (const s of build.staged.prescription.sessions) {
          assert.equal(plan.hevy.bindings[s.key].routineId, account.routines.find((r) => r.title === s.title).id, `${s.key}: the id Hevy holds`);
        }
      } finally {
        await h.close();
      }
    });
  }
});
