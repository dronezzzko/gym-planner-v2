// Tests for applyRun's refusals and dry run, and for recoverJournal (package S4-15; DESIGN.md 4.14, 4.17, 5.1, 5.2
// "apply", 5.3 "apply dry run", 7.5 step 1; [SYN] 2.1, 2.6, 4.4, E17, section 7 item 20; REQUIREMENTS R-04-017,
// R-07-138, R-07-152, R-09-083, R-09-084). The confirmed apply against the local fake is in store-apply-build,
// store-apply-recalc and store-apply-faults.test.mjs; their shared world is store-fake-harness.test.mjs, whose readings
// apply here too (a run folder staged with stageRun, the toy inputs given as ctx.inputs, the client as a factory).
//
// Every refusal is checked for its exact code and exit (DESIGN.md 5.1) and for "nothing written": no write request
// reached the fake, no write-enabled client was made, no journal exists and every file of the plan folder is as it was.
//
// Readings of points the design leaves open (listed in the package's test report):
// - A preview with open questions, or one of kind "none", prints no token (5.3). The token that a run folder itself
//   gives (previewToken over the run folder's inputs, as engine/guard/token.mjs's tokenInputOf reads them) still may not
//   apply it: QUESTIONS_OPEN for open questions, TOKEN_MISMATCH for a preview that issued no token.
// - 5.2 says the dry run "prints what it would do and changes nothing" and that `apply` sends "the run's writes only,
//   after --confirm": a dry run sends no request at all. It makes every check `--confirm` makes before the journal
//   (4.14), so an edited run folder fails it exactly as it fails `--confirm`.
// - writeplan.json is 5.3's `{schema: "writeplan/1", planId, runId, createdAt, resumes, requests: [{method, path, body,
//   fills?}]}`. A digest line's payloadSha256 is contentHash (DESIGN.md 4.1) of the request body, the design's hash of
//   content everywhere else (`header.contentHash`, `runtime.pushed.payloadHash`).
// - A routine POST of a build takes its `folder_id` from the folder POST (7.5 step 4), which a dry run cannot know: it
//   holds `folder_id: null` and a `fills` line naming `routine.folder_id` and the folder POST (5.3), and the requests
//   the confirmed apply sends equal writeplan.json's with that one value filled in.
// - The journal entry fields beyond SYN 4.4's `entries`, `runId`, `fromVersion`, `toVersion` and `staged` are the
//   implementation's; JOURNAL_OPEN's details are read as `runId`, `written`, `remaining` and `command` (4.14 names them;
//   5.2 `pendingApply` spells them so).
// - RecoveryReport is not defined; the outcome of an entry is found as a `status`, `outcome`, `result`, `state` or
//   `classification` value on an object of the report naming the entry's routine or session, or as membership of the
//   entry in a list named after the outcome. E17 against real journals (the preHash of the fake's routine) is in
//   store-apply-faults.test.mjs.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { contentHash, sha256Hex } from '../../engine/util/canonical.mjs';
import { stampFor } from '../../engine/plan/validate.mjs';
import { clone, engineError, fixture, makeRules, outcomeOf, recordingClient, store, tempState, token, writeJsonFile } from './store-harness.test.mjs';
import {
  DB,
  PLAN_ID,
  PREVIEW_AT,
  PREVIEW_MS,
  HOUR_MS,
  RESOLUTION,
  assertRefused,
  buildSessions,
  buildVersion,
  calibrated,
  committedBuild,
  inputs,
  item,
  loadedTrack,
  nextVersion,
  readJsonOrNull,
  stageNext,
  validationContext,
  world,
} from './store-fake-harness.test.mjs';

const E17 = fixture('e17');
const R = makeRules();
const NOW_MS = Date.parse('2026-11-24T10:30:00.000Z');
const NO_TOKEN = '0000000000000000';

function applyCtx(ts, over = {}) {
  return {
    paths: ts.paths,
    planId: 'full-body-3x',
    runId: 'run-0008',
    token: NO_TOKEN,
    confirm: true,
    client: recordingClient(),
    nowMs: NOW_MS,
    rules: R,
    ...over,
  };
}

function assertNothingWritten(ts, ctx, before) {
  assert.deepEqual(ctx.client.writes(), [], 'no write request');
  assert.ok(!ts.exists(path.join(ts.planDir('full-body-3x'), 'journal.json')), 'no journal');
  assert.deepEqual(ts.planHashes('full-body-3x'), before, 'plan.json, history/ and runs/ unchanged');
}

/** A run folder edited by hand after the preview: no token it could print matches it. */
function writeEditedRun(ts, runId = 'run-0008') {
  const dir = path.join(ts.planDir('full-body-3x'), 'runs', runId);
  writeJsonFile(path.join(dir, 'preview.json'), {
    schema: 'preview/1',
    planId: 'full-body-3x',
    runId,
    token: 'ffffffffffffffff',
    edited: 'by hand after the preview',
  });
  writeJsonFile(path.join(dir, 'writeplan.json'), { requests: [{ method: 'PUT', path: '/v1/routines/r-a', body: { routine: {} } }] });
}

const previewFile = (w, runId) => path.join(w.ts.planDir(PLAN_ID), 'runs', runId, 'preview.json');

/** The token a run folder itself gives (see the readings): previewToken over its inputs. */
function folderToken(w, runId) {
  const preview = JSON.parse(fs.readFileSync(previewFile(w, runId), 'utf8'));
  return token('previewToken')(token('tokenInputOf')(preview));
}

/** The requests of a writeplan.json (5.3: `{schema: "writeplan/1", ..., requests}`). */
function requestsOf(writeplan) {
  assert.equal(writeplan?.schema, 'writeplan/1', `writeplan.json is writeplan/1: ${JSON.stringify(writeplan)?.slice(0, 200)}`);
  assert.ok(Array.isArray(writeplan.requests), 'writeplan.json lists its requests');
  return writeplan.requests;
}

/** Whether a request's `fills` names the folder id it takes from the folder POST (5.3). */
const fillsFolder = (r) => Array.isArray(r.fills) && r.fills.some((f) => typeof f === 'string' && f.includes('routine.folder_id') && f.includes('POST /v1/routine_folders'));

const routineBody = (r) => r.body?.routine;
const setCount = (body) => (body?.routine?.exercises ?? []).reduce((n, e) => n + (e.sets?.length ?? 0), 0);

// ---------------------------------------------------------------------------------------------------------------
// Refusals.

describe('applyRun refuses what it cannot verify: nothing reaches Hevy, nothing is committed (DESIGN.md 4.14, 4.17, 5.1, 5.2)', () => {
  test('a plan that does not exist is PLAN_NOT_FOUND (exit 2), no request', async (t) => {
    const ts = tempState(t, 'apply-no-plan');
    const ctx = applyCtx(ts, { planId: 'no-such-plan' });
    await assert.rejects(() => store('applyRun')(ctx), engineError('PLAN_NOT_FOUND', 2));
    assert.deepEqual(ctx.client.calls, []);
    assert.ok(!ts.exists(ts.planDir('no-such-plan')), 'no plan folder is created');
  });

  test('a run that does not exist is RUN_NOT_FOUND (exit 2), no request, no file changed', async (t) => {
    const ts = tempState(t, 'apply-no-run');
    ts.writeHead(E17.v7);
    const before = ts.planHashes('full-body-3x');
    const ctx = applyCtx(ts, { runId: 'run-0099' });
    await assert.rejects(() => store('applyRun')(ctx), engineError('RUN_NOT_FOUND', 2));
    assert.deepEqual(ctx.client.calls, []);
    assert.deepEqual(ts.planHashes('full-body-3x'), before);
  });

  test('a run folder edited by hand, which no printed token matches, is TOKEN_MISMATCH (exit 5)', async (t) => {
    const ts = tempState(t, 'apply-bad-token');
    ts.writeHead(E17.v7);
    writeEditedRun(ts);
    const before = ts.planHashes('full-body-3x');
    const ctx = applyCtx(ts);
    await assert.rejects(() => store('applyRun')(ctx), engineError('TOKEN_MISMATCH', 5));
    assertNothingWritten(ts, ctx, before);
  });

  test('a mistyped token is TOKEN_MISMATCH (exit 5)', async (t) => {
    const w = await world(t, 'apply-typo');
    const { token: printed } = w.stageBuild('run-0001');
    const typo = `${printed.slice(0, 15)}${printed[15] === '0' ? '1' : '0'}`;
    await assertRefused(w, () => w.apply({ token: typo }), 'TOKEN_MISMATCH', 5);
    await assertRefused(w, () => w.apply({ token: printed.toUpperCase() === printed ? 'not-a-token' : printed.toUpperCase() }), 'TOKEN_MISMATCH', 5);
    assert.deepEqual(w.lines(), [], 'the fake received no request');
  });

  test("another run's token is TOKEN_MISMATCH (exit 5)", async (t) => {
    const w = await world(t, 'apply-other-token');
    w.stageBuild('run-0001');
    const other = w.stageBuild('run-0002');
    await assertRefused(w, () => w.apply({ runId: 'run-0001', token: other.token }), 'TOKEN_MISMATCH', 5);
  });

  test('a run folder edited after the preview is TOKEN_MISMATCH with the printed token: a routine title, the session order', async (t) => {
    const w = await world(t, 'apply-edited');
    const { token: printed } = w.stageBuild('run-0001');
    const file = previewFile(w, 'run-0001');
    const original = fs.readFileSync(file, 'utf8');
    assert.ok(original.includes('"B - Full Body"'), 'test setup: the run folder names routine B');
    fs.writeFileSync(file, original.replaceAll('"B - Full Body"', '"B - Full Body (edited)"'), 'utf8');
    await assertRefused(w, () => w.apply({ token: printed }), 'TOKEN_MISMATCH', 5);
    const preview = JSON.parse(original);
    const sessions = preview.staged.prescription.sessions;
    preview.staged.prescription.sessions = [...sessions].reverse();
    fs.writeFileSync(file, `${JSON.stringify(preview, null, 2)}\n`, 'utf8');
    await assertRefused(w, () => w.apply({ token: printed }), 'TOKEN_MISMATCH', 5);
  });

  test('a run older than 24 hours is RUN_STALE (exit 5)', async (t) => {
    const w = await world(t, 'apply-stale');
    const { token: printed } = w.stageBuild('run-0001');
    await assertRefused(w, () => w.apply({ token: printed, nowMs: PREVIEW_MS + 24 * HOUR_MS + 1 }), 'RUN_STALE', 5);
  });

  test('a head that moved since the preview is RUN_SUPERSEDED (exit 5); so is the same command once it has committed', async (t) => {
    const w = await world(t, 'apply-superseded');
    const first = w.stageBuild('run-0001');
    const second = w.stageBuild('run-0002');
    const done = await w.apply({ runId: 'run-0001', token: first.token });
    assert.equal(done.applied, true);
    await assertRefused(w, () => w.apply({ runId: 'run-0002', token: second.token }), 'RUN_SUPERSEDED', 5);
    await assertRefused(w, () => w.apply({ runId: 'run-0001', token: first.token }), 'RUN_SUPERSEDED', 5);
    assert.equal(w.head().header.version, 1, 'still version 1');
  });

  test('a preview with open questions prints no token and cannot be applied: QUESTIONS_OPEN (exit 5)', async (t) => {
    const w = await world(t, 'apply-questions');
    const question = { id: 'q-name-clash', kind: 'name-clash', header: 'Name clash', text: 'A folder has this name.', options: [{ id: 'rename', label: 'Rename plan' }, { id: 'same-name', label: 'Use same name' }], recommended: 'rename' };
    const staged = w.stageBuild('run-0001', { questions: [question] });
    assert.equal(staged.token ?? null, null, 'no token while a question is open (5.3)');
    await assertRefused(w, () => w.apply({ token: folderToken(w, 'run-0001') }), 'QUESTIONS_OPEN', 5);
    await assert.rejects(() => w.apply({ token: NO_TOKEN }), (error) => {
      assert.ok(['TOKEN_MISMATCH', 'QUESTIONS_OPEN'].includes(error?.code), `${error?.code}: ${error?.message}`);
      assert.equal(error.exit, 5);
      return true;
    });
    assert.deepEqual(w.writes(), []);
  });

  test('a preview with nothing to change (kind none) prints no token and cannot be applied: TOKEN_MISMATCH (exit 5)', async (t) => {
    const w = await world(t, 'apply-none');
    const { head } = await committedBuild(w);
    const same = nextVersion(head, () => {}, [], { kind: 'state' });
    const staged = await stageNext(w, head, same, 'run-0002', { kind: 'none', entries: [] });
    assert.equal(staged.token ?? null, null, 'no token for kind none (5.3)');
    await assertRefused(w, () => w.apply({ runId: 'run-0002', token: folderToken(w, 'run-0002') }), 'TOKEN_MISMATCH', 5);
    assert.equal(w.head().header.version, 1);
  });

  test('a stamp that no longer matches the current inputs is VALIDATION_STAMP_MISSING (exit 5): the database, the rules, a template', async (t) => {
    const w = await world(t, 'apply-stamp');
    const { token: printed } = w.stageBuild('run-0001');
    const release = { ...DB, hash: contentHash('another database release'), manifest: { ...DB.manifest, contentHash: contentHash('another database release') } };
    await assertRefused(w, () => w.apply({ token: printed, inputs: inputs({ db: release }) }), 'VALIDATION_STAMP_MISSING', 5);
    const tuned = makeRules({
      'superset.excludedMainClasses': { value: ['barbell'], unit: 'equipment classes', kind: 'evidence' },
      'time.carrySecPerMetre': { value: 1.5, unit: 's/m', kind: 'engineering' },
    });
    await assertRefused(w, () => w.apply({ token: printed, rules: tuned }), 'VALIDATION_STAMP_MISSING', 5);
    const plan = buildVersion();
    const entryId = plan.prescription.sessions[0].slots[0].entryId;
    const gone = structuredClone(RESOLUTION);
    gone.entries[entryId] = { status: 'unavailable', via: null, templateId: null, reason: 'not_found', titleDrift: null, candidates: [], keptBy: null };
    await assertRefused(w, () => w.apply({ token: printed, inputs: inputs({ resolution: gone }) }), 'VALIDATION_STAMP_MISSING', 5);
  });

  test('a staged version without a stamp is VALIDATION_STAMP_MISSING (exit 5)', async (t) => {
    const w = await world(t, 'apply-no-stamp');
    const plan = buildVersion();
    plan.validation = null;
    const staged = w.stage({ runId: 'run-0001', source: 'build', kind: 'create', head: null, staged: plan, sessions: buildSessions() });
    await assertRefused(w, () => w.apply({ token: staged.token }), 'VALIDATION_STAMP_MISSING', 5);
  });

  test('a stamp the validator does not confirm is VALIDATION_FAILED (exit 5): the validator has the final say', async (t) => {
    const w = await world(t, 'apply-validation');
    const plan = buildVersion();
    assert.ok(plan.profile.acceptedDecisions.length > 0, 'test setup: the toy plan passes only with accepted decisions');
    plan.profile.acceptedDecisions = [];
    plan.validation = { ...stampFor(plan.prescription, validationContext(plan, null, 'build')), passed: true, at: PREVIEW_AT };
    const staged = w.stage({ runId: 'run-0001', source: 'build', kind: 'create', head: null, staged: plan, sessions: buildSessions() });
    await assertRefused(w, () => w.apply({ token: staged.token }), 'VALIDATION_FAILED', 5);
  });

  test('an unexplained prescription change is SILENT_CHANGE (exit 70), refused before the journal', async (t) => {
    const w = await world(t, 'apply-silent');
    const { head } = await committedBuild(w);
    const { trackId, track } = loadedTrack(head);
    const silent = nextVersion(head, (n) => {
      n.prescription.tracks[trackId].rx.load = track.grid.base + 4 * track.grid.step;
    }, []);
    const staged = await stageNext(w, head, silent, 'run-0002');
    await assertRefused(w, () => w.apply({ runId: 'run-0002', token: staged.token }), 'SILENT_CHANGE', 70);
    assert.equal(w.head().header.version, 1);
  });

  test('a confirmed apply that writes to Hevy without a client is WRITE_GUARD (exit 5), before the journal', async (t) => {
    const w = await world(t, 'apply-no-client');
    const { token: printed } = w.stageBuild('run-0001');
    await assertRefused(w, () => w.apply({ token: printed, client: null }), 'WRITE_GUARD', 5);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The dry run.

describe('a dry run (no --confirm) writes writeplan.json and changes nothing else (DESIGN.md 4.14, 5.2, 5.3; R-04-017, R-07-138)', () => {
  test('a build: every request in order with its full body, the digest of each, nothing sent, nothing committed', async (t) => {
    const w = await world(t, 'dry-build');
    const { token: printed, preview } = w.stageBuild('run-0001');
    const plan = buildVersion();
    const before = w.ts.planHashes(PLAN_ID);
    const result = await w.apply({ token: printed, confirm: false });

    assert.equal(result.dryRun, true);
    assert.equal(result.writePlan, `plans/${PLAN_ID}/runs/run-0001/writeplan.json`);
    const writeplan = readJsonOrNull(path.join(w.ts.planDir(PLAN_ID), 'runs', 'run-0001', 'writeplan.json'));
    const requests = requestsOf(writeplan);
    assert.deepEqual(
      { planId: writeplan.planId, runId: writeplan.runId, createdAt: writeplan.createdAt, resumes: writeplan.resumes },
      { planId: PLAN_ID, runId: 'run-0001', createdAt: PREVIEW_AT, resumes: false },
      "the run's ids and instant; not a resume (5.3)",
    );
    for (const r of requests) {
      assert.deepEqual(Object.keys(r).filter((k) => !['method', 'path', 'body', 'fills'].includes(k)), [], 'each request is {method, path, body, fills?}');
    }
    const sessions = plan.prescription.sessions;
    assert.deepEqual(
      requests.map((r) => `${r.method} ${r.path}`),
      ['POST /v1/routine_folders', ...sessions.map(() => 'POST /v1/routines')],
      'build order: the folder, then one routine per session (7.5 step 7)',
    );
    assert.deepEqual(requests[0].body, { routine_folder: { title: 'Full Body 3x' } }, 'the folder is titled with the plan name (6c, 7.4)');
    assert.ok(!fillsFolder(requests[0]), 'the folder POST takes no id from another request');
    assert.deepEqual(requests.slice(1).map((r) => routineBody(r)?.title), sessions.map((s) => s.title), 'routines in session order');
    for (const [i, r] of requests.slice(1).entries()) {
      const body = routineBody(r);
      assert.equal(body.folder_id, null, `${sessions[i].key}: folder_id null until the folder POST returns its id (5.3)`);
      assert.ok(fillsFolder(r), `${sessions[i].key}: the fill names routine.folder_id and the folder POST: ${JSON.stringify(r.fills)}`);
      assert.deepEqual(Object.keys(body).sort(), ['exercises', 'folder_id', 'notes', 'title'], 'the routine allow-list of 7.4');
      assert.equal(typeof body.notes, 'string', 'a POST sends the routine note as a string, never null (7.4)');
      assert.deepEqual(body.exercises.map((e) => e.exercise_template_id), sessions[i].slots.map((s) => s.templateId), 'every exercise, in slot order');
      for (const e of body.exercises) {
        assert.deepEqual(Object.keys(e).sort(), ['exercise_template_id', 'notes', 'rest_seconds', 'sets', 'superset_id']);
        for (const s of e.sets) {
          const keys = Object.keys(s).filter((k) => k !== 'rep_range').sort();
          assert.deepEqual(keys, ['custom_metric', 'distance_meters', 'duration_seconds', 'reps', 'type', 'weight_kg']);
          if ('rep_range' in s) assert.equal(s.reps, null, 'a ranged set sends reps null (7.4)');
        }
      }
    }
    assert.deepEqual(
      result.wouldWrite.map((d) => ({ method: d.method, path: d.path, title: d.title, exercises: d.exercises, sets: d.sets, payloadSha256: d.payloadSha256 })),
      requests.map((r) => ({
        method: r.method,
        path: r.path,
        title: r.body.routine_folder?.title ?? r.body.routine?.title,
        exercises: r.body.routine?.exercises?.length ?? 0,
        sets: setCount(r.body),
        payloadSha256: contentHash(r.body),
      })),
      'one digest line per request: method, path, title, exercise and set counts, the body hash (5.3)',
    );
    assert.ok(result.localCommit !== null && typeof result.localCommit === 'object', 'the local commit it would make');

    assert.deepEqual(w.lines(), [], 'a dry run sends no request');
    assert.equal(w.writeEnabledClients(), 0, 'and makes no write-enabled client');
    assert.equal(w.journal(), null, 'no journal');
    assert.equal(w.head(), null, 'no plan.json');
    const after = w.ts.planHashes(PLAN_ID);
    const added = Object.keys(after).filter((file) => !(file in before));
    assert.deepEqual(added.map((file) => path.basename(file)), ['writeplan.json'], 'only writeplan.json is written');
    for (const [file, hash] of Object.entries(before)) assert.equal(after[file], hash, `${file} unchanged`);
    assert.equal(preview.token, printed);
  });

  test('the confirmed apply then sends exactly the requests of writeplan.json, the folder id filled in (13.3 dry-run-requests)', async (t) => {
    const w = await world(t, 'dry-then-confirm');
    const { token: printed } = w.stageBuild('run-0001');
    await w.apply({ token: printed, confirm: false });
    const planned = requestsOf(readJsonOrNull(path.join(w.ts.planDir(PLAN_ID), 'runs', 'run-0001', 'writeplan.json')));
    const done = await w.apply({ token: printed });
    assert.equal(done.applied, true);
    const sent = w.writes();
    const folderId = w.fake.control.snapshot().folders[0].id;
    assert.equal(sent.length, planned.length, 'as many writes as planned');
    const fill = (body) => (body?.routine ? { routine: { ...body.routine, folder_id: folderId } } : body);
    assert.deepEqual(
      sent.map((r) => ({ method: r.method, path: r.path, body: r.body })),
      planned.map((r) => ({ method: r.method, path: r.path, body: fill(r.body) })),
      'request for request',
    );
    for (const r of sent.slice(1)) assert.equal(r.body.routine.folder_id, folderId, 'each routine POST names the folder the folder POST made');
  });

  test('a recalculation: the PUTs of the changed routines with complete bodies, and the head unchanged byte for byte', async (t) => {
    const w = await world(t, 'dry-recalc');
    const { head } = await committedBuild(w);
    const next = calibrated(head);
    const staged = await stageNext(w, head, next, 'run-0002');
    const headBytes = fs.readFileSync(w.ts.planFile(PLAN_ID));
    w.fake.requests.length = 0;
    const result = await w.apply({ runId: 'run-0002', token: staged.token, confirm: false });
    assert.equal(result.dryRun, true);
    const requests = requestsOf(readJsonOrNull(path.join(w.ts.planDir(PLAN_ID), 'runs', 'run-0002', 'writeplan.json')));
    const ids = head.prescription.sessions.map((s) => head.hevy.bindings[s.key].routineId);
    assert.deepEqual(requests.map((r) => `${r.method} ${r.path}`), ids.map((id) => `PUT /v1/routines/${id}`), 'a new prescription version writes every routine, in session order');
    for (const [i, r] of requests.entries()) {
      const body = routineBody(r);
      assert.equal(body.title, head.prescription.sessions[i].title);
      assert.equal(body.folder_id, head.hevy.folderId, "every PUT names the plan's folder (7.4)");
      assert.equal(typeof body.notes, 'string', 'and re-sends the routine note (H-RT-9, D-016)');
      assert.equal(body.exercises.length, head.prescription.sessions[i].slots.length, 'the complete routine (R-04-015)');
    }
    assert.deepEqual(w.lines(), [], 'no request');
    assert.equal(w.journal(), null);
    assert.deepEqual(fs.readFileSync(w.ts.planFile(PLAN_ID)), headBytes, 'plan.json unchanged');
    assert.ok(!fs.existsSync(path.join(w.ts.planDir(PLAN_ID), 'history', 'v0001.json')), 'no new version');
  });

  test('an edited run folder fails the dry run exactly where --confirm fails: TOKEN_MISMATCH (exit 5), nothing written, no file changed', async (t) => {
    const ts = tempState(t, 'apply-dry');
    ts.writeHead(E17.v7);
    writeEditedRun(ts);
    const before = ts.planHashes('full-body-3x');
    const ctx = applyCtx(ts, { confirm: false });
    await assert.rejects(() => store('applyRun')(ctx), engineError('TOKEN_MISMATCH', 5));
    assertNothingWritten(ts, ctx, before);
  });

  test('a mistyped token fails the dry run as it fails --confirm, and no writeplan.json is written', async (t) => {
    const w = await world(t, 'dry-typo');
    const { token: printed } = w.stageBuild('run-0001');
    const typo = `${printed.slice(0, 15)}${printed[15] === '0' ? '1' : '0'}`;
    await assertRefused(w, () => w.apply({ token: typo, confirm: false }), 'TOKEN_MISMATCH', 5);
    assert.ok(!fs.existsSync(path.join(w.ts.planDir(PLAN_ID), 'runs', 'run-0001', 'writeplan.json')));
  });

  test('a stamp that no longer matches fails the dry run as it fails --confirm (VALIDATION_STAMP_MISSING, exit 5)', async (t) => {
    const w = await world(t, 'dry-stamp');
    const { token: printed } = w.stageBuild('run-0001');
    const release = { ...DB, hash: contentHash('another database release'), manifest: { ...DB.manifest, contentHash: contentHash('another database release') } };
    await assertRefused(w, () => w.apply({ token: printed, confirm: false, inputs: inputs({ db: release }) }), 'VALIDATION_STAMP_MISSING', 5);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// PLAN_NAME_CLASH at apply (DESIGN.md 4.14 findNameClash and applyRun, 5.1 exit 2).

describe('a first version whose name another committed local plan holds is refused at apply (DESIGN.md 4.14, 5.1)', () => {
  test('PLAN_NAME_CLASH (exit 2), before any write: no request, no write-enabled client, no journal, no file of the plan changed', async (t) => {
    const w = await world(t, 'apply-name-clash');
    const other = clone(E17.v7);
    other.planId = 'full-body-3x-old';
    assert.equal(other.name, buildVersion().name, 'test setup: the committed plan has the same name');
    writeJsonFile(path.join(w.ts.planDir('full-body-3x-old'), 'plan.json'), other);
    const { token: printed } = w.stageBuild('run-0001');
    const before = w.ts.planHashes(PLAN_ID);
    await assert.rejects(() => w.apply({ token: printed }), engineError('PLAN_NAME_CLASH', 2));
    assert.deepEqual(w.writes(), [], 'no write request reached Hevy');
    assert.equal(w.writeEnabledClients(), 0);
    assert.equal(w.journal(), null);
    assert.equal(w.head(), null, 'nothing committed');
    assert.deepEqual(w.ts.planHashes(PLAN_ID), before);
  });

  test('a staged build of another plan (a folder without plan.json) is not a plan and does not clash', async (t) => {
    const w = await world(t, 'apply-staged-other');
    const other = buildVersion();
    other.planId = 'full-body-3x-2';
    writeJsonFile(path.join(w.ts.planDir('full-body-3x-2'), 'runs', 'run-0001', 'preview.json'), { schema: 'preview/1', planId: 'full-body-3x-2', runId: 'run-0001', staged: other });
    const { token: printed } = w.stageBuild('run-0001');
    const result = await w.apply({ token: printed });
    assert.equal(result.applied, true, JSON.stringify(result));
  });
});

// ---------------------------------------------------------------------------------------------------------------
// recoverJournal: phase 0 ([SYN] 2.1, E17).

const NOTE = 'DO: 3 x 6-10, stop 1-2 reps before failure. Rest 3 min.';

function nSet(weightKg) {
  return { type: 'normal', weightKg, reps: null, repRange: { start: 6, end: 10 }, durationSeconds: null, distanceMeters: null };
}

/** The routine as the PUT wants it, canonical ([SYN] 4.1 NRoutine): Bench 3 x 82.5 kg, 6-10. */
const DESIRED = {
  title: 'A - Upper',
  folderId: 9001,
  note: { readable: false },
  updatedAt: null,
  exercises: [{ templateId: '79D0BB3A', trackKey: 'A0', supersetId: null, restSeconds: 180, note: NOTE, sets: [nSet(82.5), nSet(82.5), nSet(82.5)] }],
};

function hevyRoutine({ title = 'A - Upper', weightKg, updatedAt }) {
  return {
    id: 'routine-A',
    title,
    folder_id: 9001,
    updated_at: updatedAt,
    created_at: '2026-11-21T10:00:00.000Z',
    exercises: [
      {
        index: 0,
        title: 'Bench Press (Barbell)',
        notes: NOTE,
        exercise_template_id: '79D0BB3A',
        superset_id: null,
        rest_seconds: 180,
        sets: [0, 1, 2].map((index) => ({
          index,
          type: 'normal',
          weight_kg: weightKg,
          reps: null,
          distance_meters: null,
          duration_seconds: null,
          custom_metric: null,
          rep_range: { start: 6, end: 10 },
        })),
      },
    ],
  };
}

function payloadFor(weightKg) {
  return {
    routine: {
      title: 'A - Upper',
      folder_id: 9001,
      notes: 'Upper Lower v8.',
      exercises: [
        {
          exercise_template_id: '79D0BB3A',
          superset_id: null,
          rest_seconds: 180,
          notes: NOTE,
          sets: [0, 1, 2].map(() => ({
            type: 'normal',
            weight_kg: weightKg,
            reps: null,
            distance_meters: null,
            duration_seconds: null,
            custom_metric: null,
            rep_range: { start: 6, end: 10 },
          })),
        },
      ],
    },
  };
}

function journal(entries) {
  return { schema: 'journal/1', runId: 'run-0008', fromVersion: 7, toVersion: 8, staged: clone(E17.v7), entries };
}

const entryA = () => ({
  session: 'A',
  routineId: 'routine-A',
  action: 'put',
  op: 'PUT',
  kind: 'content',
  preUpdatedAt: '2026-12-05T19:00:00.000Z',
  preHash: `sha256:${sha256Hex('routine-A as read before the write')}`,
  desired: clone(DESIRED),
  payload: payloadFor(82.5),
  status: 'pending',
});

const entryB = () => ({
  session: 'B',
  routineId: 'routine-B',
  action: 'put',
  op: 'PUT',
  kind: 'content',
  preUpdatedAt: '2026-12-05T19:00:00.000Z',
  preHash: `sha256:${sha256Hex('routine-B as read before the write')}`,
  desired: { ...clone(DESIRED), title: 'B - Lower' },
  payload: payloadFor(82.5),
  status: 'verified',
  readBack: { ...clone(DESIRED), title: 'B - Lower', updatedAt: '2026-12-05T20:09:58.000Z' },
});

async function recover(answer, entries = [entryA()]) {
  const client = recordingClient({ getRoutine: async () => clone(answer) });
  const report = await store('recoverJournal')(client, journal(entries));
  return { client, report };
}

describe('recoverJournal, phase 0 ([SYN] 2.1, E17)', () => {
  test('E17: Bench at 82.5 kg with a later updated_at means written', async () => {
    const { client, report } = await recover({
      status: 'present',
      routine: hevyRoutine({ weightKg: 82.5, updatedAt: '2026-12-05T20:10:02.000Z' }),
    });
    assert.equal(outcomeOf(report, 'A', 'routine-A'), 'written', JSON.stringify(report));
    assert.deepEqual(client.writes(), []);
  });

  test('E17: a changed title means unknown, never resolved silently', async () => {
    const { client, report } = await recover({
      status: 'present',
      routine: hevyRoutine({ title: 'A - Upper (mine)', weightKg: 82.5, updatedAt: '2026-12-05T20:30:00.000Z' }),
    });
    assert.equal(outcomeOf(report, 'A', 'routine-A'), 'unknown', JSON.stringify(report));
    assert.deepEqual(client.writes(), []);
  });

  test('E17: a JSON 404 (the routine was deleted in the app) means deleted', async () => {
    const { client, report } = await recover({ status: 'deleted', routine: null });
    assert.equal(outcomeOf(report, 'A', 'routine-A'), 'deleted', JSON.stringify(report));
    assert.deepEqual(client.writes(), []);
  });

  test('reads each routine that is not verified with a fresh GET, and only those', async () => {
    const { client } = await recover(
      { status: 'present', routine: hevyRoutine({ weightKg: 82.5, updatedAt: '2026-12-05T20:10:02.000Z' }) },
      [entryB(), entryA()],
    );
    const reads = client.calls.filter((call) => call.method === 'getRoutine').map((call) => call.args[0]);
    assert.deepEqual(reads, ['routine-A']);
    assert.deepEqual(client.writes(), [], 'recovery never writes (never retry a write blindly, 7.5 step 5)');
  });
});

describe('classifyEntry with a lookup window: the POST lookup of a resume (DESIGN.md 4.17, 7.5 step 5; CSR-01)', () => {
  const PREVIEW = Date.parse('2026-11-21T09:00:00.000Z');
  const FROM = PREVIEW - 120_000;
  const folderEntry = (over = {}) => ({ index: 0, op: 'POST', kind: 'folder', title: 'Upper Lower', body: { routine_folder: { title: 'Upper Lower' } }, newId: null, sentAt: null, answered: false, status: 'pending', ...over });
  const routineEntry = (over = {}) => ({
    index: 1,
    op: 'POST',
    kind: 'create',
    session: 'A',
    routineId: null,
    newId: null,
    title: 'A - Upper',
    body: payloadFor(82.5),
    fill: null,
    desired: clone(DESIRED),
    trackKeys: ['A0'],
    sentAt: null,
    answered: false,
    status: 'pending',
    ...over,
  });
  const routines = (...items) => ({ listAll: async (resource) => (resource === 'routines' ? { items: clone(items), complete: true } : { items: [], complete: true }) });
  const folders = (...items) => ({ listAll: async () => ({ items: clone(items), complete: true }) });
  const classify = (client, entry, j = journal([entry]), opts) => store('classifyEntry')(client, entry, j, opts);

  test('a folder POST recorded as unsent is looked up, and one folder of its title created since the preview is written with its id', async () => {
    const client = recordingClient(folders({ id: 77, title: 'Upper Lower', created_at: '2026-11-21T09:00:05.000Z' }));
    const found = await classify(client, folderEntry(), undefined, { lookupFrom: FROM });
    assert.deepEqual({ status: found.status, id: found.id }, { status: 'written', id: 77 });
    const unread = recordingClient(folders({ id: 77, title: 'Upper Lower', created_at: '2026-11-21T09:00:05.000Z' }));
    assert.equal((await classify(unread, folderEntry())).status, 'not-written', 'without the window the record is believed');
    assert.deepEqual(unread.calls, [], 'and nothing is read');
  });

  test("the window starts at the preview's instant, not at a sentAt recorded later: the routine is found", async () => {
    const routine = { ...hevyRoutine({ weightKg: 82.5, updatedAt: '2026-11-21T09:00:05.000Z' }), created_at: '2026-11-21T09:00:05.000Z' };
    const late = routineEntry({ sentAt: '2026-11-21T10:30:00.000Z', status: 'unknown' });
    assert.equal((await classify(recordingClient(routines(routine)), late)).status, 'not-written', 'test setup: searched from sentAt, it is missed');
    const found = await classify(recordingClient(routines(routine)), late, undefined, { lookupFrom: FROM });
    assert.deepEqual({ status: found.status, id: found.id }, { status: 'written', id: 'routine-A' });
  });

  test('a single hit is written even where its content differs from the request (compared at the read-back); two hits are unknown (ambiguous)', async () => {
    const edited = { ...hevyRoutine({ weightKg: 90, updatedAt: '2026-11-21T09:30:00.000Z' }), created_at: '2026-11-21T09:00:05.000Z' };
    const one = await classify(recordingClient(routines(edited)), routineEntry(), undefined, { lookupFrom: FROM });
    assert.equal(one.status, 'written', JSON.stringify(one));
    assert.ok(one.fields.length > 0, 'the differing fields are named');
    const two = await classify(recordingClient(routines(edited, { ...edited, id: 'routine-A2' })), routineEntry(), undefined, { lookupFrom: FROM });
    assert.deepEqual({ status: two.status, fields: two.fields }, { status: 'unknown', fields: ['ambiguous'] });
  });

  test('a folder or routine Hevy held before the run (`known`) is never a hit, even when created inside the window', async () => {
    const old = { id: 76, title: 'Upper Lower', created_at: '2026-11-21T08:59:00.000Z' };
    const made = { id: 77, title: 'Upper Lower', created_at: '2026-11-21T09:00:05.000Z' };
    const known = { folders: new Set(['76']), routines: new Set(['routine-A']) };
    const both = await classify(recordingClient(folders(old, made)), folderEntry(), undefined, { lookupFrom: FROM });
    assert.deepEqual(both.fields, ['ambiguous'], 'test setup: without `known` both folders are in the window');
    const one = await classify(recordingClient(folders(old, made)), folderEntry(), undefined, { lookupFrom: FROM, known });
    assert.deepEqual({ status: one.status, id: one.id }, { status: 'written', id: 77 });
    const routine = { ...hevyRoutine({ weightKg: 82.5, updatedAt: '2026-11-21T09:00:05.000Z' }), created_at: '2026-11-21T09:00:05.000Z' };
    const none = await classify(recordingClient(routines(routine)), routineEntry(), undefined, { lookupFrom: FROM, known });
    assert.equal(none.status, 'not-written', 'the plan\'s own routine is not taken for the POST');
  });

  test('objects created before the window are not hits', async () => {
    const older = { ...hevyRoutine({ weightKg: 82.5, updatedAt: '2026-11-20T09:00:00.000Z' }), created_at: '2026-11-20T09:00:00.000Z' };
    const found = await classify(recordingClient(routines(older)), routineEntry(), undefined, { lookupFrom: FROM });
    assert.equal(found.status, 'not-written');
  });

  test('a routine POST recorded as unsent whose folder no entry or plan names is not-written without a read (it could not have been sent)', async () => {
    const entry = routineEntry({ fill: { folder: true }, body: { routine: { ...payloadFor(82.5).routine, folder_id: null } } });
    const j = journal([folderEntry(), entry]);
    j.staged.hevy = { ...(j.staged.hevy ?? {}), folderId: null };
    const client = recordingClient({});
    const found = await classify(client, entry, j, { lookupFrom: FROM });
    assert.equal(found.status, 'not-written');
    assert.deepEqual(client.calls, [], 'no list is read, so no routine of another folder can be taken for it');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// JOURNAL_OPEN.

describe('applyRun with an open journal for another run (DESIGN.md 4.14 JOURNAL_OPEN, 5.1)', () => {
  test('a journal of the [SYN] 4.4 form for run-0008: JOURNAL_OPEN (exit 5) naming it, 1 written and 1 remaining; nothing sent, the journal as it was', async (t) => {
    const ts = tempState(t, 'apply-journal-open');
    ts.writeHead(E17.v7);
    const v8 = clone(E17.v7);
    v8.header = { ...v8.header, version: 8, parentVersion: 7, kind: 'state', parentHash: E17.v7.header.contentHash, appliedAt: null };
    const staged = store('stageRun')(ts.paths, { planId: 'full-body-3x', runId: 'run-0009', createdAt: '2026-11-24T10:00:00.000Z', source: 'recalc', kind: 'state', head: E17.v7, staged: v8, rules: R, entries: [] });
    assert.match(staged.token ?? '', /^[0-9a-f]{16}$/, 'test setup: run-0009 has a token');
    const journalFile = writeJsonFile(path.join(ts.planDir('full-body-3x'), 'journal.json'), journal([entryB(), entryA()]));
    const bytes = fs.readFileSync(journalFile);
    const before = ts.planHashes('full-body-3x');
    const ctx = applyCtx(ts, { runId: 'run-0009', token: staged.token });
    await assert.rejects(() => store('applyRun')(ctx), (error) => {
      engineError('JOURNAL_OPEN', 5)(error);
      assert.equal(error.details?.runId, 'run-0008', 'the details name the open apply');
      assert.equal(error.details?.written, 1, 'one entry written (verified)');
      assert.equal(error.details?.remaining, 1, 'one entry still to do');
      return true;
    });
    assert.deepEqual(ctx.client.writes(), []);
    assert.deepEqual(fs.readFileSync(journalFile), bytes, 'the open journal is left as it was');
    assert.deepEqual(ts.planHashes('full-body-3x'), before);
  });

  test("an interrupted apply's journal: JOURNAL_OPEN (exit 5) for another run, with the run id, the counts and the resume command", async (t) => {
    const w = await world(t, 'apply-journal-open-real');
    const first = w.stageBuild('run-0001');
    const second = w.stageBuild('run-0002');
    w.hold = (r) => r.method === 'POST' && r.path === '/v1/routines' && r.body?.routine?.title === 'B - Full Body';
    w.fake.control.inject({ method: 'POST', path: '/v1/routines', after: 1, outcome: 'timeout' });
    await assert.rejects(() => w.apply({ runId: 'run-0001', token: first.token }), engineError('PARTIAL_APPLY', 6));
    w.fake.control.clearFaults();
    const open = fs.readFileSync(w.journalFile);
    const writes = w.writes().length;
    await assert.rejects(() => w.apply({ runId: 'run-0002', token: second.token }), (error) => {
      engineError('JOURNAL_OPEN', 5)(error);
      assert.equal(error.details?.runId, 'run-0001');
      assert.equal(error.details?.written, 2, 'the folder and routine A are written');
      assert.equal(error.details?.remaining, 2, 'routines B and C remain');
      assert.equal(error.details?.command, `node engine/cli.mjs apply --plan ${PLAN_ID} --run run-0001 --token ${first.token} --confirm`, 'the same apply command resumes it (7.5 step 4)');
      return true;
    });
    assert.equal(w.writes().length, writes, 'nothing sent');
    assert.deepEqual(fs.readFileSync(w.journalFile), open, 'the journal as it was');
    assert.equal(w.head(), null, 'nothing committed');
  });

  test('a new preview while a journal is open is JOURNAL_OPEN too, and stages nothing', async (t) => {
    const w = await world(t, 'stage-journal-open');
    const first = w.stageBuild('run-0001');
    w.hold = (r) => r.method === 'POST' && r.path === '/v1/routines';
    w.fake.control.inject({ method: 'POST', path: '/v1/routines', outcome: 'timeout' });
    await assert.rejects(() => w.apply({ runId: 'run-0001', token: first.token }), engineError('PARTIAL_APPLY', 6));
    assert.throws(() => w.stageBuild('run-0002'), (error) => {
      engineError('JOURNAL_OPEN', 5)(error);
      assert.equal(error.details?.runId, 'run-0001');
      return true;
    });
    assert.ok(!fs.existsSync(previewFile(w, 'run-0002')), 'no run folder for the new preview');
  });
});
