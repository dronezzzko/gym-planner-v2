// Plan-name clashes at build time (§7 saving, DESIGN 8.15, 5.2 plan-new and plan-preview, 13.3 `name-clash-folder`,
// persona P8): a local plan with the name gives replace, version or rename; replace updates the existing routines in
// place with PUTs (no new folder), version makes "<name> (2)" in a new folder, rename a new plan id. A Hevy folder with
// the name that is no local plan's raises the `name-clash` question before any token, and each answer has its command.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { loadSeed } from '../fake-hevy/server.mjs';
import {
  accountObjects,
  applyArgs,
  expectError,
  expectOk,
  expectedBuildRequests,
  expectedRoutineBody,
  makeProfile,
  oracleContext,
  openBuild,
  preview,
  readAndGenerate,
  requestsSince,
  stageBuild,
  writesOf,
} from './build-harness.test.mjs';

const NAME = 'Full Body 3x';
const CATALOG = loadSeed('empty').templates;

async function generateAndPreview(h, planId, flags = []) {
  expectOk(await h.cli(['plan-generate', '--plan', planId]));
  return preview(h, planId, flags);
}

async function dryRunRequests(h, planId, p) {
  const data = expectOk(await h.cli(applyArgs(planId, p.data.runId, p.data.token)));
  return h.state.readJson(data.writePlan).requests;
}

describe('a local plan already has the name', { concurrency: false }, () => {
  let h;
  let first;
  let v1;

  before(async () => {
    h = await openBuild({ label: 'e2e-build-clash-local' });
    first = await stageBuild(h, makeProfile('beginnerFullBodyKg'), { catalog: CATALOG });
    expectOk(await h.cli(applyArgs(first.planId, first.runId, first.token, '--confirm')));
    v1 = h.state.readJson(`plans/${first.planId}/plan.json`);
    h.state.writeInbox('profile.json', makeProfile('beginnerFullBodyKg'));
  });
  after(async () => {
    await h?.close();
  });

  test('plan-new stages nothing and offers replace, version and rename', async () => {
    const before = h.state.listFiles('plans');
    const data = expectOk(await h.cli(['plan-new', '--profile', 'plans/_inbox/profile.json']));
    assert.equal(data.created, false);
    assert.deepEqual(data.clash, { planId: 'full-body-3x', name: NAME });
    assert.deepEqual(data.choices, ['replace', 'version', 'rename']);
    assert.deepEqual(h.state.listFiles('plans').filter((f) => !f.startsWith('plans/_inbox/')), before.filter((f) => !f.startsWith('plans/_inbox/')));
  });

  test('replace: a rebuild version whose preview updates the three routines in place, with no folder POST', async () => {
    const data = expectOk(await h.cli(['plan-new', '--profile', 'plans/_inbox/profile.json', '--on-clash', 'replace']));
    assert.equal(data.planId, 'full-body-3x');
    const mark = h.fake.requests.length;
    const p = await generateAndPreview(h, 'full-body-3x');
    assert.equal(p.data.kind, 'replace');
    assert.ok(p.data.token);
    assert.deepEqual(p.data.writes.map((w) => [w.op, w.title, w.permanent]), [
      ['PUT', 'A - Full Body', false], ['PUT', 'B - Full Body', false], ['PUT', 'C - Full Body', false],
    ]);
    const read = requestsSince(h.fake, mark);
    assert.ok(read.every((r) => r.method === 'GET'));
    for (const key of ['A', 'B', 'C']) {
      assert.ok(read.some((r) => r.path === `/v1/routines/${v1.hevy.bindings[key].routineId}`), `${key}: the preview reads the routine it will replace (8.15)`);
    }
    assert.deepEqual({ version: p.staged.header.version, parent: p.staged.header.parentVersion, source: p.staged.header.source, noteVersion: p.staged.header.noteVersion },
      { version: 2, parent: 1, source: 'rebuild', noteVersion: 2 });
    const ctx = oracleContext({ profile: p.staged.profile, catalog: CATALOG });
    const expected = p.staged.prescription.sessions.map((s) => ({
      method: 'PUT',
      path: `/v1/routines/${v1.hevy.bindings[s.key].routineId}`,
      body: expectedRoutineBody(p.staged, s.key, ctx, { folderId: v1.hevy.folderId, draftLoads: p.folder.draftLoads }),
    }));
    assert.deepEqual(await dryRunRequests(h, 'full-body-3x', p), expected, '7.4 PUT: the complete routine with the routine note re-sent and the plan folder kept');
    assert.ok(expected.every((r) => r.body.routine.notes.startsWith(`${NAME} v2.\n`)));

    const confirmMark = h.fake.requests.length;
    const applied = expectOk(await h.cli(applyArgs('full-body-3x', p.data.runId, p.data.token, '--confirm')));
    assert.equal(applied.version, 2);
    assert.equal(applied.verification, 'verified');
    const sent = requestsSince(h.fake, confirmMark);
    assert.deepEqual(writesOf(sent), expected);
    for (const put of expected) {
      const at = sent.findIndex((r) => r.method === 'PUT' && r.path === put.path);
      assert.equal(`${sent[at - 1].method} ${sent[at - 1].path}`, `GET ${put.path}`, 'a fresh GET of the routine right before its PUT (7.5 step 3)');
      assert.equal(`${sent[at + 1].method} ${sent[at + 1].path}`, `GET ${put.path}`, 'the read-back right after it (7.5 step 6)');
    }
    const account = accountObjects(h.fake);
    assert.equal(account.folders.filter((f) => f.title === NAME).length, 1, 'no new folder');
    assert.equal(account.routines.length, 3, 'no new routine');
    const v2 = h.state.readJson('plans/full-body-3x/plan.json');
    assert.equal(v2.header.version, 2);
    assert.deepEqual(v2.hevy.bindings, v1.hevy.bindings, 'the same routines, updated in place');
    assert.deepEqual(h.state.readJson('plans/full-body-3x/history/v0001.json'), v1, 'the earlier version is kept for rollback (4.14)');
  });

  test('version: "Full Body 3x (2)", a new plan id, and a new folder with that title', async () => {
    const data = expectOk(await h.cli(['plan-new', '--profile', 'plans/_inbox/profile.json', '--on-clash', 'version']));
    assert.deepEqual(data, { created: true, planId: 'full-body-3x-2', name: 'Full Body 3x (2)' });
    const p = await generateAndPreview(h, 'full-body-3x-2');
    assert.equal(p.data.kind, 'create');
    assert.deepEqual(p.data.writes[0], { op: 'POST', kind: 'folder', title: 'Full Body 3x (2)', permanent: true });
    const ctx = oracleContext({ profile: p.staged.profile, catalog: CATALOG });
    const requests = await dryRunRequests(h, 'full-body-3x-2', p);
    assert.deepEqual(requests, expectedBuildRequests(p.staged, ctx, { draftLoads: p.folder.draftLoads }));
    assert.ok(requests.slice(1).every((r) => r.body.routine.notes.startsWith('Full Body 3x (2) v1.\n')));
  });

  test('rename: the new name gets its own plan id and folder title', async () => {
    h.state.writeInbox('profile.json', makeProfile('beginnerFullBodyKg', { planName: 'Full Body Three' }));
    const data = expectOk(await h.cli(['plan-new', '--profile', 'plans/_inbox/profile.json']));
    assert.deepEqual(data, { created: true, planId: 'full-body-three', name: 'Full Body Three' });
    const p = await generateAndPreview(h, 'full-body-three');
    assert.deepEqual(p.data.writes[0], { op: 'POST', kind: 'folder', title: 'Full Body Three', permanent: true });
    assert.deepEqual(p.data.questions, []);
  });
});

describe('a Hevy folder has the name but no local plan does', { concurrency: false }, () => {
  let h;
  let p;

  before(async () => {
    h = await openBuild({ label: 'e2e-build-clash-folder' });
    const res = await fetch(`${h.fake.url}/v1/routine_folders`, {
      method: 'POST',
      headers: { 'api-key': h.fake.key, 'content-type': 'application/json' },
      body: JSON.stringify({ routine_folder: { title: NAME } }),
    });
    assert.equal(res.status, 201, 'another tool made the folder');
  });
  after(async () => {
    await h?.close();
  });

  test('plan-preview asks the name-clash question and issues no token', async () => {
    const steps = await readAndGenerate(h, makeProfile('beginnerFullBodyKg'));
    assert.deepEqual(steps.planNew, { created: true, planId: 'full-body-3x', name: NAME }, 'a folder is not a local plan: plan-new stages the plan');
    p = await preview(h, 'full-body-3x');
    assert.equal(p.data.token, undefined);
    assert.equal(p.data.command, undefined);
    const question = p.data.questions.find((q) => q.kind === 'name-clash');
    assert.ok(question, JSON.stringify(p.data.questions));
    assert.deepEqual(question.options.map((o) => o.id), ['rename', 'version', 'same-name']);
    assert.equal(question.recommended, 'rename');
    assert.equal(question.options.find((o) => o.id === 'version').name, 'Full Body 3x (2)');
    assert.ok(question.header.length <= 12);
    assert.ok(question.options.every((o) => !o.label.includes(',') && o.label.split(' ').length <= 5));
  });

  test('"Use same name": --folder-clash same-name gives a token, and the apply would create a second folder with that title', async () => {
    const same = await preview(h, 'full-body-3x', ['--folder-clash', 'same-name']);
    assert.ok(same.data.token);
    assert.deepEqual(same.data.questions, []);
    const ctx = oracleContext({ profile: same.staged.profile, catalog: CATALOG });
    assert.deepEqual(await dryRunRequests(h, 'full-body-3x', same), expectedBuildRequests(same.staged, ctx, { draftLoads: same.folder.draftLoads }));
  });

  test('"Version it": plan-new --plan re-stages the plan under the suggested name, which previews without a question', async () => {
    h.state.writeInbox('profile.json', makeProfile('beginnerFullBodyKg', { planName: 'Full Body 3x (2)' }));
    const data = expectOk(await h.cli(['plan-new', '--profile', 'plans/_inbox/profile.json', '--plan', 'full-body-3x']));
    assert.deepEqual(data, { created: true, planId: 'full-body-3x-2', name: 'Full Body 3x (2)', renamedFrom: 'full-body-3x' });
    assert.ok(!h.state.exists('plans/full-body-3x/draft/profile.json'), 'the plan folder moved to the new id');
    const v = await preview(h, 'full-body-3x-2');
    assert.ok(v.data.token);
    assert.deepEqual(v.data.questions, []);
    assert.deepEqual(v.data.writes[0], { op: 'POST', kind: 'folder', title: 'Full Body 3x (2)', permanent: true });
  });

  test('"Rename plan" then a save: the plan cannot be re-staged once it has a folder in Hevy (PLAN_IN_HEVY)', async () => {
    h.state.writeInbox('profile.json', makeProfile('beginnerFullBodyKg', { planName: 'Full Body Three' }));
    const data = expectOk(await h.cli(['plan-new', '--profile', 'plans/_inbox/profile.json', '--plan', 'full-body-3x-2']));
    assert.deepEqual(data, { created: true, planId: 'full-body-three', name: 'Full Body Three', renamedFrom: 'full-body-3x-2' });
    const r = await preview(h, 'full-body-three');
    assert.ok(r.data.token);
    const mark = h.fake.requests.length;
    expectOk(await h.cli(applyArgs('full-body-three', r.data.runId, r.data.token, '--confirm')));
    assert.equal(writesOf(requestsSince(h.fake, mark))[0].body.routine_folder.title, 'Full Body Three');
    h.state.writeInbox('profile.json', makeProfile('beginnerFullBodyKg', { planName: 'Full Body Four' }));
    expectError(await h.cli(['plan-new', '--profile', 'plans/_inbox/profile.json', '--plan', 'full-body-three']), 2, 'PLAN_IN_HEVY');
    assert.deepEqual(accountObjects(h.fake).folders.map((f) => f.title).sort(), ['Full Body 3x', 'Full Body Three']);
  });
});
