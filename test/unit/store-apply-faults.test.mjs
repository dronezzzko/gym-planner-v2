// Tests for the apply's fault paths, resume, discard and phase-0 recovery against the local fake (package S4-15;
// DESIGN.md 4.14 applyRun and recoverJournal, 4.17 (the open-journal exemption), 5.1 exits 5 and 6, 7.3 write budget,
// 7.5 steps 4 and 5, 12.1 faults, 13.3 build-resume and build-resume-stale; [SYN] 2.1, 2.6, 2.7, E17; REQUIREMENTS
// R-07-152, R-11-044). The world and its readings are in store-fake-harness.test.mjs.
//
// Readings of points the design leaves open (listed in the package's test report):
// - [SYN] 2.6: after a timeout or 5xx the outcome is read with a GET; `written` lets the apply go on, `not-written` and
//   `unknown` stop it (PARTIAL_APPLY, exit 6, the journal open) and the same command resumes it (7.5 step 4). A write
//   whose outcome is known to be `not-written` may be sent again; one whose outcome is unknown never is.
// - A PUT whose timeout GET showed the desired routine with a later `updated_at` passed 7.5 step 6's read-back: it is
//   `verified`.
// - "Finish update" re-runs phase 5 for the remaining entries, each after a fresh pre-write check ([SYN] 2.1 step 3):
//   an `unknown` PUT whose routine the user changed meanwhile fails that check, so it is skipped as
//   `changed-during-run`, never sent again.
// - A crash between the commit's replace of plan.json and the journal's deletion ([SYN] 2.7's order) is simulated by
//   making the journal's deletion fail once. The same command then only finishes the commit: no new version (2.1 step 2:
//   "nothing is recomputed, so progression cannot be applied twice") and no write.
// - `--discard` takes the run's token like `--confirm` (5.2 gives both the same command).
// - The phase-0 report is read as in store-apply.test.mjs (`outcomeOf`).
// - A write Hevy answered with a 2xx is written; when its read-back cannot be made (every GET of it fails), the apply
//   cannot record the baseline ([SYN] 2.6 step 3: "the read-back becomes the baseline"), so it stops with the journal
//   open (exit 6) and the resume reads the routine back instead of deciding its outcome again.
// - "A head changed outside the planner" (4.14) is a plan.json whose content is not the head the open journal's
//   staged version follows: hand-edited (its hash no longer matches) or another valid head put in its place.
// - "The journal pins their payloads" (4.17) holds only if the journal itself is pinned (CSR-01): a resume, dry run or
//   discard uses an open journal only where it holds what the apply derived from the token-verified preview, and
//   started within the run's 24 hours; any other edit is TOKEN_MISMATCH (exit 5, `details.reason: "journal"`) before
//   any request or write-enabled client. Key order and spacing are not edits.
// - CSR-01's marker of a begun apply is `runs/<run-id>/apply-started.json` (`APPLY_MARKER_FILE`). A run that has it and
//   no journal is applied as a resume is: each folder and routine POST is looked up from the preview's instant on
//   before it is sent, rather than the apply being refused. A discard looks up the POSTs its journal records as unsent
//   too, and records a hit only on the first open entry, so the journal it keeps still holds up on the resume.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { contentHash } from '../../engine/util/canonical.mjs';
import { engineError, errorText, outcomeOf, store } from './store-harness.test.mjs';
import {
  HOUR_MS,
  PLAN_ID,
  buildVersion,
  calibrated,
  committedBuild,
  journalHolds,
  postsTitled,
  stageNext,
  world,
} from './store-fake-harness.test.mjs';

const SESSIONS = buildVersion().prescription.sessions;
const TITLE = Object.fromEntries(SESSIONS.map((s) => [s.key, s.title]));

/** The request a fault holds open: a routine POST by its title, or a PUT to a routine id. */
const postOf = (title) => (r) => r.method === 'POST' && r.path === '/v1/routines' && r.body?.routine?.title === title;
const putOf = (id) => (r) => r.method === 'PUT' && r.path === `/v1/routines/${id}`;

const command = (runId, token) => `node engine/cli.mjs apply --plan ${PLAN_ID} --run ${runId} --token ${token} --confirm`;
const folderPosts = (w) => w.fake.requests.filter((r) => r.method === 'POST' && r.path === '/v1/routine_folders');
const putsTo = (w, id) => w.fake.requests.filter((r) => r.method === 'PUT' && r.path === `/v1/routines/${id}`);
const titles = (w) => w.fake.control.snapshot().routines.map((r) => r.title).sort();

/** The PARTIAL_APPLY of 5.1 (exit 6): the counts of written and remaining entries and the same command. */
function partial(written, remaining, runId, token) {
  return (error) => {
    engineError('PARTIAL_APPLY', 6)(error);
    assert.equal(error.details?.written, written, `written: ${JSON.stringify(error.details)}`);
    assert.equal(error.details?.remaining, remaining, `remaining: ${JSON.stringify(error.details)}`);
    assert.ok(errorText(error).includes(command(runId, token)), 'it prints the command that resumes it (7.5 step 4)');
    return true;
  };
}

/** Version 1 applied and version 2 (a calibration) staged as run-0002; every routine gets a PUT. */
async function staged2(t, label) {
  const w = await world(t, label);
  const { head } = await committedBuild(w);
  const next = calibrated(head);
  const staged = await stageNext(w, head, next, 'run-0002');
  const ids = Object.fromEntries(SESSIONS.map((s) => [s.key, head.hevy.bindings[s.key].routineId]));
  w.fake.requests.length = 0;
  return { w, head, next, token: staged.token, ids, apply: (over = {}) => w.apply({ runId: 'run-0002', token: staged.token, ...over }) };
}

describe('POSTs whose answer is lost are never sent again (DESIGN.md 7.5 step 5; [SYN] 2.6; H-RT-2, H-RT-3)', () => {
  test('a folder POST answered without an id: the folder is found by its exact title and its id used; one folder', async (t) => {
    const w = await world(t, 'fault-folder-empty');
    const { token } = w.stageBuild('run-0001');
    w.fake.control.inject({ method: 'POST', path: '/v1/routine_folders', outcome: 'applyThenEmpty' });
    const result = await w.apply({ token });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(folderPosts(w).length, 1, 'the folder POST is never sent again');
    const folders = w.fake.control.snapshot().folders;
    assert.equal(folders.length, 1);
    assert.equal(w.head().hevy.folderId, folders[0].id, 'the id found is recorded');
    for (const s of SESSIONS) assert.equal(postsTitled(w, s.title)[0]?.body.routine.folder_id, folders[0].id, `${s.key} goes into it`);
    assert.deepEqual(titles(w), SESSIONS.map((s) => s.title).sort());
  });

  test('a routine POST answered without an id: found by folder, exact title and created_at; never sent again', async (t) => {
    const w = await world(t, 'fault-routine-empty');
    const { token } = w.stageBuild('run-0001');
    w.fake.control.inject({ method: 'POST', path: '/v1/routines', after: 1, outcome: 'applyThenEmpty' });
    const result = await w.apply({ token });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(postsTitled(w, TITLE.B).length, 1, 'B is sent once');
    assert.deepEqual(titles(w), SESSIONS.map((s) => s.title).sort(), 'no duplicate');
    const b = w.fake.control.snapshot().routines.find((r) => r.title === TITLE.B);
    assert.equal(w.head().hevy.bindings.B.routineId, b.id, 'the routine found is bound');
  });

  test('a routine POST whose answer was lost after Hevy applied it: GET first finds it written, the apply goes on, no duplicate', async (t) => {
    const w = await world(t, 'fault-routine-lost');
    const { token } = w.stageBuild('run-0001');
    w.hold = postOf(TITLE.B);
    w.fake.control.inject({ method: 'POST', path: '/v1/routines', after: 1, outcome: 'applyThenTimeout' });
    const result = await w.apply({ token });
    assert.equal(result.applied, true, 'written: the apply continues ([SYN] 2.6)');
    assert.equal(postsTitled(w, TITLE.B).length, 1, 'never re-sent');
    assert.deepEqual(titles(w), SESSIONS.map((s) => s.title).sort());
    const b = w.fake.control.snapshot().routines.find((r) => r.title === TITLE.B);
    assert.equal(w.head().hevy.bindings.B.routineId, b.id);
  });

  test('a routine POST that timed out with nothing written stops the apply (PARTIAL_APPLY, exit 6); the same command finishes it, no duplicate', async (t) => {
    const w = await world(t, 'fault-routine-timeout');
    const { token } = w.stageBuild('run-0001');
    w.hold = postOf(TITLE.B);
    w.fake.control.inject({ method: 'POST', path: '/v1/routines', after: 1, outcome: 'timeout' });
    await assert.rejects(() => w.apply({ token }), partial(2, 2, 'run-0001', token));
    assert.ok(w.journal() !== null, 'the journal stays open');
    assert.equal(w.head(), null, 'nothing is committed');
    assert.deepEqual(postsTitled(w, TITLE.C), [], 'nothing after the stop is sent');
    w.fake.control.clearFaults();
    const result = await w.apply({ token });
    assert.equal(result.applied, true);
    assert.equal(folderPosts(w).length, 1, 'the folder is not sent again');
    assert.equal(postsTitled(w, TITLE.A).length, 1, 'nor routine A (7.5 step 4)');
    assert.deepEqual(titles(w), SESSIONS.map((s) => s.title).sort(), 'one routine per session');
    assert.equal(w.journal(), null);
    assert.equal(w.head().header.version, 1);
  });
});

describe('PUTs whose outcome is open are decided by a GET (DESIGN.md 7.5 step 5; [SYN] 2.1, 2.6)', () => {
  test('a PUT whose answer was lost after Hevy applied it is written and verified, and never sent twice', async (t) => {
    const { w, ids, apply } = await staged2(t, 'fault-put-lost');
    w.hold = putOf(ids.B);
    w.fake.control.inject({ method: 'PUT', path: `/v1/routines/${ids.B}`, outcome: 'applyThenTimeout' });
    const result = await apply();
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(putsTo(w, ids.B).length, 1);
    assert.equal(result.writes.find((x) => x.title === TITLE.B).status, 'verified');
    assert.equal(w.head().runtime.pushed.B.runId, 'run-0002');
  });

  test('a PUT refused with a 5xx and not written stops the apply (exit 6); the same command resumes after a fresh GET, nothing written twice', async (t) => {
    const { w, ids, token, apply } = await staged2(t, 'fault-put-5xx');
    w.fake.control.inject({ method: 'PUT', path: `/v1/routines/${ids.B}`, outcome: { status: 500, body: { error: 'Internal Server Error' } } });
    await assert.rejects(() => apply(), partial(1, 2, 'run-0002', token));
    assert.deepEqual(putsTo(w, ids.C), [], 'C is not sent after the stop');
    assert.equal(w.head().header.version, 1, 'not committed');
    const mark = w.fake.requests.length;
    const result = await apply();
    assert.equal(result.applied, true);
    const resumed = w.fake.requests.slice(mark).filter((r) => r.path === `/v1/routines/${ids.B}`);
    assert.equal(resumed[0]?.method, 'GET', 'a fresh pre-write check comes first ([SYN] 2.1 step 3)');
    assert.equal(putsTo(w, ids.A).length, 1, 'A is not written again');
    assert.equal(putsTo(w, ids.B).length, 2, 'B, not written the first time, is sent again');
    assert.equal(putsTo(w, ids.C).length, 1);
    assert.equal(w.head().header.version, 2);
    assert.equal(result.verification, 'verified');
  });

  test('a PUT Hevy confirmed whose read-back failed is read back on the resume: never re-classified, never sent again, its read-back the baseline (S415-R01)', async (t) => {
    const { w, ids, apply } = await staged2(t, 'fault-readback');
    w.fake.control.inject({ method: 'GET', path: `/v1/routines/${ids.B}`, after: 1, times: Infinity, outcome: { status: 500, body: { error: 'Internal Server Error' } } });
    await assert.rejects(() => apply(), engineError('PARTIAL_APPLY', 6));
    assert.equal(putsTo(w, ids.B).length, 1, 'test setup: the PUT reached Hevy once');
    assert.ok(w.journal() !== null, 'the journal stays open');
    w.fake.control.clearFaults();
    w.fake.control.appEdit(ids.B, [{ op: 'rename', title: `${TITLE.B} (mine)` }]);
    const result = await apply();
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(putsTo(w, ids.B).length, 1, 'a confirmed write is never sent again');
    const b = result.writes.find((x) => x.title === TITLE.B);
    assert.equal(b.status, 'mismatch', `read back, the routine differs from what was sent: ${JSON.stringify(b)}`);
    assert.ok((b.fields ?? []).includes('title'), 'the differing field is named (writeDiffs path)');
    assert.equal(w.head().runtime.pushed.B.baseline.title, `${TITLE.B} (mine)`, 'the read-back is the baseline');
    assert.equal(putsTo(w, ids.C).length, 1, 'the remaining entry is finished');
    assert.equal(w.journal(), null);
  });

  test('a dry run of an open apply lists only its unsettled entries, with resumes true, and sends nothing (5.3)', async (t) => {
    const { w, ids, token, apply } = await staged2(t, 'fault-dry-resume');
    w.fake.control.inject({ method: 'PUT', path: `/v1/routines/${ids.B}`, outcome: { status: 500, body: { error: 'Internal Server Error' } } });
    await assert.rejects(() => apply(), partial(1, 2, 'run-0002', token));
    w.fake.control.clearFaults();
    const lines = w.lines().length;
    const result = await apply({ confirm: false });
    assert.equal(result.dryRun, true);
    const doc = JSON.parse(fs.readFileSync(path.join(w.ts.planDir(PLAN_ID), 'runs', 'run-0002', 'writeplan.json'), 'utf8'));
    assert.equal(doc.schema, 'writeplan/1');
    assert.equal(doc.resumes, true);
    assert.deepEqual(doc.requests.map((r) => `${r.method} ${r.path}`), [`PUT /v1/routines/${ids.B}`, `PUT /v1/routines/${ids.C}`], 'A is written; B and C remain');
    assert.equal(w.lines().length, lines, 'a dry run sends no request');
    assert.ok(w.journal() !== null, 'the journal stays open');
  });

  test('a PUT whose outcome is unknown (the user changed the routine meanwhile) stops the apply; the resume never resends it', async (t) => {
    const { w, ids, token, head, apply } = await staged2(t, 'fault-put-unknown');
    w.hold = putOf(ids.B);
    w.fake.control.inject({ method: 'PUT', path: `/v1/routines/${ids.B}`, outcome: 'applyThenTimeout' });
    w.onWriteError = ({ method, path: where }) => {
      if (method === 'PUT' && where === `/v1/routines/${ids.B}`) w.fake.control.appEdit(ids.B, [{ op: 'rename', title: `${TITLE.B} (mine)` }]);
    };
    await assert.rejects(() => apply(), partial(1, 2, 'run-0002', token));
    w.onWriteError = null;
    w.fake.control.clearFaults();
    const result = await apply();
    assert.equal(putsTo(w, ids.B).length, 1, 'an unknown outcome is never resolved by sending again');
    assert.equal(result.applied, true);
    assert.equal(result.partial, true);
    assert.equal(result.writes.find((x) => x.title === TITLE.B).status, 'changed-during-run');
    assert.equal(putsTo(w, ids.C).length, 1, 'the remaining entry is finished');
    assert.deepEqual(w.head().runtime.pushed.B, head.runtime.pushed.B, 'B is reconciled at the next run, its record unchanged');
  });
});

describe('the write budget (DESIGN.md 7.3, 5.1 exit 6)', () => {
  test('more routine POSTs than the window allows: WRITE_BUDGET_WAIT (exit 6) with the journal open and the command; later it finishes, nothing resent', async (t) => {
    const w = await world(t, 'fault-budget');
    const { token } = w.stageBuild('run-0001');
    for (let i = 0; i < 40; i += 1) {
      assert.equal(w.budget.admit('post_routine').ok, true, 'test setup: 40 routine POSTs in the last minutes');
      w.advance(250);
    }
    await assert.rejects(() => w.apply({ token }), (error) => {
      engineError('WRITE_BUDGET_WAIT', 6)(error);
      assert.ok(errorText(error).includes(command('run-0001', token)), 'the same apply command, to run later');
      return true;
    });
    assert.deepEqual(w.fake.requests.filter((r) => r.method === 'POST' && r.path === '/v1/routines'), [], 'no routine POST is sent over the limit');
    const folderId = w.fake.control.snapshot().folders[0]?.id;
    assert.ok(journalHolds(w.journal(), folderId), 'the journal is open and holds the folder id');
    w.advance(5 * 60_000);
    const result = await w.apply({ token });
    assert.equal(result.applied, true);
    assert.equal(folderPosts(w).length, 1, 'the folder is not sent again');
    assert.deepEqual(titles(w), SESSIONS.map((s) => s.title).sort());
    assert.equal(w.head().hevy.folderId, folderId);
  });
});

describe('resume after the 24-hour limit (DESIGN.md 4.17; R-07-152; 13.3 build-resume-stale)', () => {
  test('an interrupted build resumed 30 hours after its preview is not RUN_STALE and finishes without a duplicate', async (t) => {
    const w = await world(t, 'fault-resume-stale');
    const { token } = w.stageBuild('run-0001');
    w.hold = postOf(TITLE.B);
    w.fake.control.inject({ method: 'POST', path: '/v1/routines', after: 1, outcome: 'timeout' });
    await assert.rejects(() => w.apply({ token }), engineError('PARTIAL_APPLY', 6));
    w.fake.control.clearFaults();
    w.advance(30 * HOUR_MS);
    const result = await w.apply({ token });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(folderPosts(w).length, 1);
    assert.equal(postsTitled(w, TITLE.A).length, 1);
    assert.deepEqual(titles(w), SESSIONS.map((s) => s.title).sort());
  });

  test('without an open journal the same 30 hours make the run stale (RUN_STALE, exit 5)', async (t) => {
    const w = await world(t, 'fault-fresh-stale');
    const { token } = w.stageBuild('run-0001');
    w.advance(30 * HOUR_MS);
    await assert.rejects(() => w.apply({ token }), engineError('RUN_STALE', 5));
    assert.deepEqual(w.writes(), []);
  });
});

describe('--discard (DESIGN.md 4.14: only when no entry is written or unknown)', () => {
  test('an open journal with nothing written is deleted: {discarded: true}, the plan unchanged, nothing sent, a new preview possible', async (t) => {
    const { w, head, ids, token, apply } = await staged2(t, 'discard-ok');
    const headBytes = fs.readFileSync(w.ts.planFile(PLAN_ID));
    w.fake.control.inject({ method: 'PUT', path: `/v1/routines/${ids.A}`, outcome: { status: 500, body: { error: 'Internal Server Error' } } });
    await assert.rejects(() => apply(), partial(0, 3, 'run-0002', token));
    const writes = w.writes().length;
    const result = await apply({ confirm: false, discard: true });
    assert.equal(result.discarded, true);
    assert.equal(w.journal(), null, 'the journal is deleted');
    assert.equal(w.writes().length, writes, 'a discard sends nothing');
    assert.deepEqual(fs.readFileSync(w.ts.planFile(PLAN_ID)), headBytes, 'plan.json as it was');
    const again = await stageNext(w, head, calibrated(head), 'run-0003');
    assert.match(again.token ?? '', /^[0-9a-f]{16}$/, 'a new preview is staged with a token');
  });

  test('a journal with a written entry is not discarded: JOURNAL_NOT_DISCARDABLE (exit 5), the journal kept', async (t) => {
    const w = await world(t, 'discard-written');
    const { token } = w.stageBuild('run-0001');
    for (let i = 0; i < 40; i += 1) {
      w.budget.admit('post_routine');
      w.advance(250);
    }
    await assert.rejects(() => w.apply({ token }), engineError('WRITE_BUDGET_WAIT', 6));
    const writes = w.writes().length;
    await assert.rejects(() => w.apply({ token, confirm: false, discard: true }), engineError('JOURNAL_NOT_DISCARDABLE', 5));
    assert.ok(w.journal() !== null, 'the journal is kept: the folder is in Hevy');
    assert.equal(w.writes().length, writes, 'nothing sent');
  });

  test('a journal with an unknown entry is not discarded: JOURNAL_NOT_DISCARDABLE (exit 5)', async (t) => {
    const { w, ids, token, apply } = await staged2(t, 'discard-unknown');
    w.hold = putOf(ids.A);
    w.fake.control.inject({ method: 'PUT', path: `/v1/routines/${ids.A}`, outcome: 'applyThenTimeout' });
    w.onWriteError = ({ method, path: where }) => {
      if (method === 'PUT' && where === `/v1/routines/${ids.A}`) w.fake.control.appEdit(ids.A, [{ op: 'rename', title: `${TITLE.A} (mine)` }]);
    };
    await assert.rejects(() => apply(), engineError('PARTIAL_APPLY', 6));
    w.onWriteError = null;
    w.fake.control.clearFaults();
    await assert.rejects(() => apply({ confirm: false, discard: true }), engineError('JOURNAL_NOT_DISCARDABLE', 5));
    assert.ok(w.journal() !== null);
    assert.equal(putsTo(w, ids.A).length, 1);
  });
});

describe('a head changed outside the planner while a journal is open (DESIGN.md 4.14 applyRun, 5.1 exit 3)', () => {
  async function interruptedOnA(t, label) {
    const s = await staged2(t, label);
    s.w.fake.control.inject({ method: 'PUT', path: `/v1/routines/${s.ids.A}`, outcome: { status: 500, body: { error: 'Internal Server Error' } } });
    await assert.rejects(() => s.apply(), partial(0, 3, 'run-0002', s.token));
    s.w.fake.control.clearFaults();
    return s;
  }

  test('a hand-edited plan.json is PLAN_HASH_MISMATCH (exit 3) naming the file, before any write; the journal stays open', async (t) => {
    const { w, apply } = await interruptedOnA(t, 'fault-head-edited');
    const file = w.ts.planFile(PLAN_ID);
    const edited = JSON.parse(fs.readFileSync(file, 'utf8'));
    edited.prescription.sessions[0].title = 'A - Edited by hand';
    fs.writeFileSync(file, `${JSON.stringify(edited, null, 2)}\n`, 'utf8');
    const writes = w.writes().length;
    await assert.rejects(() => apply(), (error) => engineError('PLAN_HASH_MISMATCH', 3)(error) && /plan\.json/.test(errorText(error)));
    assert.equal(w.writes().length, writes, 'nothing sent');
    assert.ok(w.journal() !== null);
  });

  test('another valid head put in its place (content changed, hash fixed) is PLAN_HASH_MISMATCH (exit 3) too, before any write', async (t) => {
    const { w, apply } = await interruptedOnA(t, 'fault-head-replaced');
    const file = w.ts.planFile(PLAN_ID);
    const other = JSON.parse(fs.readFileSync(file, 'utf8'));
    other.prescription.sessions[0].title = 'A - Edited by hand';
    other.header.contentHash = contentHash(other.prescription);
    fs.writeFileSync(file, `${JSON.stringify(other, null, 2)}\n`, 'utf8');
    const writes = w.writes().length;
    await assert.rejects(() => apply(), engineError('PLAN_HASH_MISMATCH', 3));
    assert.equal(w.writes().length, writes, 'nothing sent');
    assert.ok(w.journal() !== null);
  });
});

describe('an open journal edited outside the planner sends nothing (DESIGN.md 4.17 "the journal pins their payloads"; CSR-01)', () => {
  const B_FAILS = { method: 'POST', path: '/v1/routines', after: 1, outcome: { status: 500, body: { error: 'Internal Server Error' } } };

  /** A build whose POST of routine B failed: the folder and A are in Hevy, B and C still to send, the journal open. */
  async function interruptedBuild(t, label) {
    const w = await world(t, label);
    const { token } = w.stageBuild('run-0001');
    w.fake.control.inject(B_FAILS);
    await assert.rejects(() => w.apply({ token }), engineError('PARTIAL_APPLY', 6));
    w.fake.control.clearFaults();
    return { w, token };
  }

  function rewriteJournal(w, edit) {
    const j = w.journal();
    edit(j);
    fs.writeFileSync(w.journalFile, `${JSON.stringify(j, null, 2)}\n`, 'utf8');
    return fs.readFileSync(w.journalFile);
  }

  const routineEntry = (j, title) => j.entries.find((e) => e.title === title);
  const journalEdited = (error) => {
    engineError('TOKEN_MISMATCH', 5)(error);
    assert.equal(error.details?.reason, 'journal', JSON.stringify(error.details));
    assert.match(errorText(error), /journal\.json/, 'the message names the journal');
    return true;
  };

  async function assertNothingSent(w, run, bytes, field = /./) {
    const writes = w.writes().length;
    const clients = w.writeEnabledClients();
    await assert.rejects(run, (error) => {
      journalEdited(error);
      assert.match(String(error.details?.field), field, 'the details name the field that differs');
      return true;
    });
    assert.equal(w.writes().length, writes, 'no write request reached Hevy');
    assert.equal(w.writeEnabledClients(), clients, 'no write-enabled client was made (7.5 step 1)');
    assert.deepEqual(fs.readFileSync(w.journalFile), bytes, 'the journal is left as it was');
  }

  const EDITS = [
    ['the body of a routine still to send (personal text in its title and notes)', /^entries\/\d+\/body$/, (j) => {
      const e = routineEntry(j, TITLE.B);
      e.body.routine.title = 'TAMPERED Knee rehab';
      e.body.routine.notes = 'TAMPERED: the user has a knee injury';
    }],
    ['an appended entry', /^entries$/, (j) => {
      const extra = structuredClone(routineEntry(j, TITLE.C));
      extra.index = j.entries.length;
      extra.title = 'EXTRA routine';
      extra.body.routine.title = 'EXTRA routine';
      j.entries.push(extra);
    }],
    ['a removed entry', /^entries$/, (j) => {
      j.entries.pop();
    }],
    ['the endpoint of an entry', /^entries\/\d+\/path$/, (j) => {
      routineEntry(j, TITLE.C).path = '/v1/routine_folders';
    }],
    ['the folder id filled into a body already sent', /^entries\/\d+\/body$/, (j) => {
      routineEntry(j, TITLE.A).body.routine.folder_id = 999_999;
    }],
    ['the staged plan', /^staged$/, (j) => {
      j.staged.prescription.sessions[0].title = 'A - Edited in the journal';
    }],
    ['the version it commits', /^toVersion$/, (j) => {
      j.toVersion = 7;
    }],
    ['its start, 30 hours after the preview (a journal planted for a stale run)', /^startedAt$/, (j) => {
      j.startedAt = new Date(Date.parse(j.startedAt) + 30 * HOUR_MS).toISOString();
    }],
    ['its start, before the preview', /^startedAt$/, (j) => {
      j.startedAt = '2020-01-01T00:00:00.000Z';
    }],
    ['routine A reset to unsent while the write after it was begun (A would be posted twice)', /^entries\/2$/, (j) => {
      Object.assign(routineEntry(j, TITLE.A), { status: 'pending', sentAt: null, answered: false, newId: null, readBack: null, fields: [], error: null, at: null });
    }],
    ['the send time of the unsettled write, before the preview (the POST lookup would reach older routines)', /^entries\/\d+\/sentAt$/, (j) => {
      routineEntry(j, TITLE.B).sentAt = '2020-01-01T00:00:00.000Z';
    }],
    ['a status the apply never records', /^entries\/\d+\/status$/, (j) => {
      routineEntry(j, TITLE.B).status = 'done';
    }],
    ['a folder id that is not a number', /^entries\/0\/newId$/, (j) => {
      j.entries[0].newId = 'my-folder';
    }],
  ];

  for (const [what, field, edit] of EDITS) {
    test(`a resume with ${what} is TOKEN_MISMATCH (exit 5), also 30 hours later: nothing sent, the journal kept`, async (t) => {
      const { w, token } = await interruptedBuild(t, 'journal-edited');
      const bytes = rewriteJournal(w, edit);
      w.advance(30 * HOUR_MS);
      await assertNothingSent(w, () => w.apply({ token }), bytes, field);
      assert.equal(w.head(), null, 'nothing committed');
    });
  }

  test('a recalculation PUT pointed at another routine is TOKEN_MISMATCH (exit 5): nothing sent, the journal kept', async (t) => {
    const { w, ids, apply } = await staged2(t, 'journal-edited-put');
    w.fake.control.inject({ method: 'PUT', path: `/v1/routines/${ids.A}`, outcome: { status: 500, body: { error: 'Internal Server Error' } } });
    await assert.rejects(() => apply(), engineError('PARTIAL_APPLY', 6));
    w.fake.control.clearFaults();
    const bytes = rewriteJournal(w, (j) => {
      routineEntry(j, TITLE.B).routineId = ids.C;
    });
    await assertNothingSent(w, () => apply(), bytes, /^entries\/\d+\/routineId$/);
    assert.equal(w.head().header.version, 1, 'nothing committed');
  });

  test('a dry run of an edited journal is TOKEN_MISMATCH (exit 5) and writes no writeplan.json', async (t) => {
    const { w, token } = await interruptedBuild(t, 'journal-edited-dry');
    const writePlan = path.join(w.ts.planDir(PLAN_ID), 'runs', 'run-0001', 'writeplan.json');
    const bytes = rewriteJournal(w, (j) => {
      routineEntry(j, TITLE.B).body.routine.title = 'TAMPERED';
    });
    await assertNothingSent(w, () => w.apply({ token, confirm: false }), bytes, /^entries\/\d+\/body$/);
    assert.ok(!fs.existsSync(writePlan), 'no writeplan.json');
  });

  test('a discard of an edited journal is TOKEN_MISMATCH (exit 5): the journal is not deleted', async (t) => {
    const { w, ids, apply } = await staged2(t, 'journal-edited-discard');
    w.fake.control.inject({ method: 'PUT', path: `/v1/routines/${ids.A}`, outcome: { status: 500, body: { error: 'Internal Server Error' } } });
    await assert.rejects(() => apply(), engineError('PARTIAL_APPLY', 6));
    w.fake.control.clearFaults();
    const bytes = rewriteJournal(w, (j) => {
      j.entries.push({ ...structuredClone(j.entries.at(-1)), index: j.entries.length });
    });
    await assertNothingSent(w, () => apply({ confirm: false, discard: true }), bytes, /^entries$/);
  });

  test('the same journal rewritten with its keys in another order and other spacing still resumes: each write once', async (t) => {
    const { w, token } = await interruptedBuild(t, 'journal-reordered');
    const reorder = (value) => {
      if (Array.isArray(value)) return value.map(reorder);
      if (value === null || typeof value !== 'object') return value;
      return Object.fromEntries(Object.keys(value).reverse().map((key) => [key, reorder(value[key])]));
    };
    fs.writeFileSync(w.journalFile, JSON.stringify(reorder(w.journal()), null, 4), 'utf8');
    w.advance(30 * HOUR_MS);
    const result = await w.apply({ token });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(folderPosts(w).length, 1, 'the folder is not sent again');
    assert.equal(postsTitled(w, TITLE.A).length, 1, 'routine A is not sent again');
    assert.deepEqual(titles(w), SESSIONS.map((s) => s.title).sort());
  });
});

describe('the ids an open journal learned are read back from Hevy before a resume uses them (DESIGN.md 4.17, 7.5; CSR-01)', () => {
  const failsAt = (n) => ({ method: 'POST', path: '/v1/routines', after: n, outcome: { status: 500, body: { error: 'Internal Server Error' } } });

  /** A build whose routine POST number `n + 1` failed with a 5xx: the folder and the routines before it are in Hevy. */
  async function interrupted(t, label, n) {
    const w = await world(t, label);
    const { token } = w.stageBuild('run-0001');
    w.fake.control.inject(failsAt(n));
    await assert.rejects(() => w.apply({ token }), engineError('PARTIAL_APPLY', 6));
    w.fake.control.clearFaults();
    return { w, token };
  }

  function rewriteJournal(w, edit) {
    const j = w.journal();
    edit(j);
    fs.writeFileSync(w.journalFile, `${JSON.stringify(j, null, 2)}\n`, 'utf8');
    return fs.readFileSync(w.journalFile);
  }

  async function assertRefusedResume(w, run, bytes, field) {
    const writes = w.writes().length;
    const clients = w.writeEnabledClients();
    await assert.rejects(run, (error) => {
      engineError('TOKEN_MISMATCH', 5)(error);
      assert.equal(error.details?.reason, 'journal', JSON.stringify(error.details));
      assert.match(String(error.details?.field), field, 'the details name the entry');
      assert.match(errorText(error), /journal\.json/, 'the message names the journal');
      return true;
    });
    assert.equal(w.writes().length, writes, 'no write request reached Hevy');
    assert.equal(w.writeEnabledClients(), clients, 'no write-enabled client was made (7.5 step 1)');
    assert.deepEqual(fs.readFileSync(w.journalFile), bytes, 'the journal is left as it was');
    assert.equal(w.head(), null, 'nothing committed');
  }

  test('a folder id pointed at another folder of the account (bodies sent with it to match) is TOKEN_MISMATCH: B and C never go into it', async (t) => {
    const { w, token } = await interrupted(t, 'learned-folder', 1);
    const other = await w.client({ allowWrites: true }).createFolder({ routine_folder: { title: 'My own folder' } });
    assert.ok(Number.isSafeInteger(other.id), 'test setup: a folder the user made after the preview');
    const bytes = rewriteJournal(w, (j) => {
      j.entries[0].newId = other.id;
      for (const e of j.entries) if (e.sentAt !== null && e.body?.routine) e.body.routine.folder_id = other.id;
    });
    await assertRefusedResume(w, () => w.apply({ token }), bytes, /^entries\/0\/newId$/);
  });

  test('the ids of two created routines swapped is TOKEN_MISMATCH before anything is sent or bound', async (t) => {
    const { w, token } = await interrupted(t, 'learned-swap', 2);
    const j = w.journal();
    const a = j.entries.findIndex((e) => e.title === TITLE.A);
    const b = j.entries.findIndex((e) => e.title === TITLE.B);
    assert.ok(j.entries[a].newId !== null && j.entries[b].newId !== null, 'test setup: A and B are in Hevy');
    const bytes = rewriteJournal(w, (x) => {
      [x.entries[a].newId, x.entries[b].newId] = [x.entries[b].newId, x.entries[a].newId];
    });
    await assertRefusedResume(w, () => w.apply({ token }), bytes, new RegExp(`^entries/${a}/newId$`));
  });

  test('a recalculation PUT recorded as written that Hevy still holds as the preview read it is TOKEN_MISMATCH', async (t) => {
    const { w, ids, apply } = await staged2(t, 'learned-put');
    w.fake.control.inject({ method: 'PUT', path: `/v1/routines/${ids.A}`, outcome: { status: 500, body: { error: 'Internal Server Error' } } });
    await assert.rejects(() => apply(), engineError('PARTIAL_APPLY', 6));
    w.fake.control.clearFaults();
    const bytes = rewriteJournal(w, (j) => {
      Object.assign(j.entries.find((e) => e.title === TITLE.A), { status: 'verified', sentAt: new Date(w.clock).toISOString(), at: new Date(w.clock).toISOString() });
    });
    const writes = w.writes().length;
    await assert.rejects(() => apply(), (error) => {
      engineError('TOKEN_MISMATCH', 5)(error);
      assert.equal(error.details?.reason, 'journal');
      assert.match(String(error.details?.field), /^entries\/0\/status$/);
      return true;
    });
    assert.equal(w.writes().length, writes, 'nothing sent');
    assert.deepEqual(fs.readFileSync(w.journalFile), bytes);
    assert.equal(w.head().header.version, 1, 'nothing committed');
  });

  test('a folder deleted in the app while the apply was open: its routines still to send are not sent (DEPENDENCY_FAILED), the commit is partial', async (t) => {
    const { w, token } = await interrupted(t, 'learned-folder-gone', 1);
    const folderId = w.journal().entries[0].newId;
    w.fake.control.deleteFolder(folderId);
    const mark = w.fake.requests.length;
    const result = await w.apply({ token });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(result.partial, true);
    const posts = w.fake.requests.slice(mark).filter((r) => r.method === 'POST');
    assert.deepEqual(posts, [], 'no routine is posted with the id of a folder Hevy no longer has');
    for (const title of [TITLE.B, TITLE.C]) {
      const write = result.writes.find((x) => x.title === title);
      assert.equal(write.status, 'failed', title);
      assert.equal(write.error?.code, 'DEPENDENCY_FAILED', title);
    }
    assert.equal(w.journal(), null);
  });

  test('the same journal untouched resumes after the reads and finishes, each write once', async (t) => {
    const { w, token } = await interrupted(t, 'learned-ok', 2);
    const mark = w.fake.requests.length;
    const result = await w.apply({ token });
    assert.equal(result.applied, true, JSON.stringify(result));
    const firstWrite = w.fake.requests.slice(mark).findIndex((r) => r.method !== 'GET');
    const reads = w.fake.requests.slice(mark, mark + firstWrite).map((r) => `${r.method} ${r.path}`);
    const j = w.head();
    assert.ok(reads.includes(`GET /v1/routine_folders/${j.hevy.folderId}`), `the folder is read back first: ${reads.join(', ')}`);
    for (const key of ['A', 'B']) assert.ok(reads.includes(`GET /v1/routines/${j.hevy.bindings[key].routineId}`), `routine ${key} is read back first`);
    assert.equal(folderPosts(w).length, 1);
    assert.deepEqual(titles(w), SESSIONS.map((s) => s.title).sort());
  });
});

describe('an open journal of which Hevy holds nothing gets the checks of a first apply (DESIGN.md 4.17; CSR-01)', () => {
  /** A build whose apply stopped on the folder's write budget before anything was sent: the journal open, all unsent. */
  async function stoppedBeforeAnyWrite(t, label) {
    const w = await world(t, label);
    const { token } = w.stageBuild('run-0001');
    for (let i = 0; i < 20; i += 1) {
      assert.equal(w.budget.admit('post_folder').ok, true, 'test setup: 20 folder POSTs in the last minutes');
      w.advance(250);
    }
    await assert.rejects(() => w.apply({ token }), engineError('WRITE_BUDGET_WAIT', 6));
    assert.deepEqual(w.writes(), [], 'test setup: nothing was sent');
    assert.ok(w.journal()?.entries.every((e) => e.status === 'pending' && e.sentAt === null), 'test setup: the journal holds nothing sent');
    return { w, token };
  }

  const discardCommand = (token) => `node engine/cli.mjs apply --plan ${PLAN_ID} --run run-0001 --token ${token} --discard`;
  const staleNamingDiscard = (token) => (error) => {
    engineError('RUN_STALE', 5)(error);
    assert.ok(errorText(error).includes(discardCommand(token)), `the refusal names the discard: ${errorText(error)}`);
    assert.equal(error.details?.discard, discardCommand(token));
    return true;
  };

  test('30 hours after the preview the same command is RUN_STALE (exit 5) and names the discard; nothing sent; the discard then deletes it', async (t) => {
    const { w, token } = await stoppedBeforeAnyWrite(t, 'unsent-stale');
    w.advance(30 * HOUR_MS);
    await assert.rejects(() => w.apply({ token }), staleNamingDiscard(token));
    await assert.rejects(() => w.apply({ token, confirm: false }), staleNamingDiscard(token), 'a dry run fails where --confirm would');
    assert.deepEqual(w.writes(), [], 'nothing sent');
    assert.ok(w.journal() !== null, 'the journal is kept for the discard');
    const discarded = await w.apply({ token, confirm: false, discard: true });
    assert.equal(discarded.discarded, true);
    assert.equal(w.journal(), null);
  });

  test('within the 24 hours the same journal resumes and finishes', async (t) => {
    const { w, token } = await stoppedBeforeAnyWrite(t, 'unsent-fresh');
    w.advance(6 * 60_000);
    const result = await w.apply({ token });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(folderPosts(w).length, 1);
    assert.deepEqual(titles(w), SESSIONS.map((s) => s.title).sort());
  });

  test('a journal that claims its folder POST was sent, which Hevy does not hold, is RUN_STALE 30 hours on, after a read-only lookup', async (t) => {
    const { w, token } = await stoppedBeforeAnyWrite(t, 'unsent-claimed');
    const j = w.journal();
    j.entries[0].sentAt = new Date(w.clock).toISOString();
    fs.writeFileSync(w.journalFile, `${JSON.stringify(j, null, 2)}\n`, 'utf8');
    w.advance(30 * HOUR_MS);
    const mark = w.fake.requests.length;
    const clients = w.writeEnabledClients();
    await assert.rejects(() => w.apply({ token }), staleNamingDiscard(token));
    assert.ok(w.lines().slice(mark).includes('GET /v1/routine_folders'), 'Hevy is asked whether the folder was made');
    assert.deepEqual(w.writes(), [], 'nothing sent');
    assert.equal(w.writeEnabledClients(), clients, 'no write-enabled client was made');
  });
});

describe('a resume looks up every folder and routine POST still open, whatever the journal records of it (DESIGN.md 4.17, 7.5 steps 4 and 5; CSR-01)', () => {
  const B_FAILS = { method: 'POST', path: '/v1/routines', after: 1, outcome: { status: 500, body: { error: 'Internal Server Error' } } };
  const UNSENT = { status: 'pending', sentAt: null, answered: false, newId: null, readBack: null, fields: [], error: null, at: null };
  const marker = (w, runId = 'run-0001') => path.join(w.ts.planDir(PLAN_ID), 'runs', runId, store('APPLY_MARKER_FILE'));

  /** A build whose POST of routine B failed with a 5xx: the folder and A are in Hevy, B and C still to send. */
  async function interruptedBuild(t, label) {
    const w = await world(t, label);
    const { token } = w.stageBuild('run-0001');
    w.fake.control.inject(B_FAILS);
    await assert.rejects(() => w.apply({ token }), engineError('PARTIAL_APPLY', 6));
    w.fake.control.clearFaults();
    assert.deepEqual(titles(w), [TITLE.A], 'test setup: Hevy holds routine A only');
    return { w, token };
  }

  function rewriteJournal(w, edit) {
    const j = w.journal();
    edit(j);
    fs.writeFileSync(w.journalFile, `${JSON.stringify(j, null, 2)}\n`, 'utf8');
  }

  function oneOfEach(w) {
    assert.equal(w.fake.control.snapshot().folders.length, 1, 'one folder');
    assert.deepEqual(titles(w), SESSIONS.map((s) => s.title).sort(), 'one routine per session');
  }

  const idOf = (w, title) => w.fake.control.snapshot().routines.find((r) => r.title === title)?.id;

  /** Every entry as the journal began it: unsent, and each routine body without the folder id its fill took. */
  function resetAll(j) {
    for (const e of j.entries) {
      Object.assign(e, UNSENT);
      if (e.fill?.folder === true) e.body.routine.folder_id = null;
    }
  }

  test('routine A, which Hevy holds, and every entry after it reset to unsent: A is found and bound, never posted again', async (t) => {
    const { w, token } = await interruptedBuild(t, 'lookup-reset-after');
    const a = idOf(w, TITLE.A);
    rewriteJournal(w, (j) => {
      for (const e of j.entries.slice(1)) Object.assign(e, UNSENT);
    });
    const result = await w.apply({ token });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(postsTitled(w, TITLE.A).length, 1, 'no second POST of A');
    assert.equal(folderPosts(w).length, 1);
    oneOfEach(w);
    assert.equal(w.head().hevy.bindings.A.routineId, a, 'the routine Hevy holds is bound');
    assert.equal(result.writes.find((x) => x.title === TITLE.A).status, 'verified', 'its read-back is what the preview sends');
  });

  test('every entry reset to unsent, the folder too: the folder and A are found, nothing is posted twice', async (t) => {
    const { w, token } = await interruptedBuild(t, 'lookup-reset-all');
    const folderId = w.fake.control.snapshot().folders[0].id;
    rewriteJournal(w, resetAll);
    const result = await w.apply({ token });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(folderPosts(w).length, 1, 'no second folder POST');
    assert.equal(postsTitled(w, TITLE.A).length, 1, 'no second POST of A');
    oneOfEach(w);
    assert.equal(w.head().hevy.folderId, folderId);
  });

  test("B applied with its answer lost and its outcome unknown, its sentAt moved an hour later: the lookup searches from the preview's instant, finds B, never posts it again", async (t) => {
    const w = await world(t, 'lookup-moved-sent');
    const { token } = w.stageBuild('run-0001');
    w.hold = postOf(TITLE.B);
    w.fake.control.inject({ method: 'POST', path: '/v1/routines', after: 1, outcome: 'applyThenTimeout' });
    w.fake.control.inject({ method: 'GET', path: '/v1/routines', times: Infinity, outcome: { status: 500, body: { error: 'Internal Server Error' } } });
    await assert.rejects(() => w.apply({ token }), engineError('PARTIAL_APPLY', 6));
    w.fake.control.clearFaults();
    w.hold = null;
    const recorded = w.journal().entries.find((e) => e.title === TITLE.B);
    assert.equal(recorded.status, 'unknown', `test setup: B's outcome is open: ${JSON.stringify(recorded)}`);
    assert.deepEqual(titles(w), [TITLE.A, TITLE.B].sort(), 'test setup: Hevy holds B');
    rewriteJournal(w, (j) => {
      const b = j.entries.find((e) => e.title === TITLE.B);
      b.sentAt = new Date(Date.parse(b.sentAt) + HOUR_MS).toISOString();
    });
    const result = await w.apply({ token });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(postsTitled(w, TITLE.B).length, 1, 'no second POST of B');
    oneOfEach(w);
    assert.equal(w.head().hevy.bindings.B.routineId, idOf(w, TITLE.B));
  });

  test('journal.json deleted after the interrupted build, the same token within 24 hours: the run folder marks the apply begun, so it looks up before posting; one folder, one routine each', async (t) => {
    const { w, token } = await interruptedBuild(t, 'lookup-journal-deleted');
    assert.ok(fs.existsSync(marker(w)), 'the first confirmed apply left its marker in the run folder');
    const folderId = w.fake.control.snapshot().folders[0].id;
    const a = idOf(w, TITLE.A);
    fs.rmSync(w.journalFile);
    w.advance(HOUR_MS);
    const result = await w.apply({ token });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(folderPosts(w).length, 1, 'no second folder POST');
    assert.equal(postsTitled(w, TITLE.A).length, 1, 'no second POST of A');
    oneOfEach(w);
    assert.equal(w.head().hevy.folderId, folderId);
    assert.equal(w.head().hevy.bindings.A.routineId, a);
  });

  test('the marker is on disk before the first request of a confirmed apply; a dry run writes none', async (t) => {
    const w = await world(t, 'lookup-marker');
    const { token } = w.stageBuild('run-0001');
    await w.apply({ token, confirm: false });
    assert.ok(!fs.existsSync(marker(w)), 'a dry run leaves no marker');
    let atFirstRequest = null;
    w.hold = () => {
      atFirstRequest ??= fs.existsSync(marker(w));
      return false;
    };
    const result = await w.apply({ token });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(atFirstRequest, true, 'the marker exists when the first request leaves');
  });

  test('a lookup that finds two routines A in the folder since the preview is unknown and stops: A is not posted, nothing after it is sent', async (t) => {
    const { w, token } = await interruptedBuild(t, 'lookup-ambiguous');
    const body = w.journal().entries.find((e) => e.title === TITLE.A).body;
    await w.client({ allowWrites: true }).createRoutine(body);
    assert.equal(titles(w).filter((x) => x === TITLE.A).length, 2, 'test setup: two routines A in the folder');
    rewriteJournal(w, (j) => {
      for (const e of j.entries.slice(1)) Object.assign(e, UNSENT);
    });
    const mark = w.fake.requests.length;
    await assert.rejects(() => w.apply({ token }), engineError('PARTIAL_APPLY', 6));
    assert.deepEqual(w.fake.requests.slice(mark).filter((r) => r.method !== 'GET'), [], 'nothing is sent');
    const a = w.journal().entries.find((e) => e.title === TITLE.A);
    assert.equal(a.status, 'unknown', JSON.stringify(a));
    assert.deepEqual(a.fields, ['ambiguous']);
    assert.equal(w.head(), null, 'nothing committed');
  });

  test('a discard of a journal reset to unsent, part of which Hevy holds, is JOURNAL_NOT_DISCARDABLE; the resume 30 hours on finishes it without a duplicate', async (t) => {
    const { w, token } = await interruptedBuild(t, 'lookup-discard');
    rewriteJournal(w, resetAll);
    const writes = w.writes().length;
    await assert.rejects(() => w.apply({ token, confirm: false, discard: true }), engineError('JOURNAL_NOT_DISCARDABLE', 5));
    assert.equal(w.writes().length, writes, 'a discard sends nothing');
    assert.ok(w.journal() !== null, 'the journal is kept');
    w.advance(30 * HOUR_MS);
    const result = await w.apply({ token });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(folderPosts(w).length, 1);
    assert.equal(postsTitled(w, TITLE.A).length, 1);
    oneOfEach(w);
  });
});

describe('a crash after the commit replaced plan.json ([SYN] 2.7 order, 2.1 step 2)', () => {
  test('the same command finishes the commit: no second version, no write, the journal deleted', async (t) => {
    const { w, apply } = await staged2(t, 'fault-crash-commit');
    const realUnlink = fs.unlinkSync;
    const realRm = fs.rmSync;
    let crashed = false;
    const crashOnce = (file) => {
      if (!crashed && path.basename(String(file)) === 'journal.json') {
        crashed = true;
        throw new Error('simulated crash: the process died before deleting the journal');
      }
    };
    fs.unlinkSync = function patchedUnlink(file, ...rest) {
      crashOnce(file);
      return realUnlink.call(this, file, ...rest);
    };
    fs.rmSync = function patchedRm(file, ...rest) {
      crashOnce(file);
      return realRm.call(this, file, ...rest);
    };
    try {
      await assert.rejects(() => apply(), /simulated crash/);
    } finally {
      fs.unlinkSync = realUnlink;
      fs.rmSync = realRm;
    }
    assert.equal(w.head().header.version, 2, 'test setup: plan.json was replaced');
    assert.ok(w.journal() !== null, 'test setup: the journal is still there');
    const writes = w.writes().length;
    const result = await apply();
    assert.equal(result.applied, true);
    assert.equal(result.version, 2);
    assert.equal(w.head().header.version, 2, 'no second version');
    assert.ok(!fs.existsSync(path.join(w.ts.planDir(PLAN_ID), 'history', 'v0002.json')), 'nothing more in history/');
    assert.equal(w.writes().length, writes, 'nothing sent');
    assert.equal(w.journal(), null, 'the journal is deleted');
  });
});

describe('recoverJournal on interrupted journals: [SYN] E17 with the routines Hevy holds', () => {
  /** Interrupts run-0002 on A's PUT with `outcome`, the GETs that would decide it failing, so A's outcome stays open. */
  async function interrupted(t, label, outcome) {
    const s = await staged2(t, label);
    s.w.hold = putOf(s.ids.A);
    s.w.fake.control.inject({ method: 'PUT', path: `/v1/routines/${s.ids.A}`, outcome });
    s.w.fake.control.inject({ method: 'GET', path: `/v1/routines/${s.ids.A}`, after: 1, times: Infinity, outcome: { status: 500, body: { error: 'Internal Server Error' } } });
    await assert.rejects(() => s.apply(), engineError('PARTIAL_APPLY', 6));
    s.w.fake.control.clearFaults();
    const journal = s.w.journal();
    assert.ok(journal !== null, 'test setup: the journal is open');
    return { ...s, journal };
  }

  async function recovered(s) {
    const writes = s.w.writes().length;
    const report = await store('recoverJournal')(s.w.reader(), s.journal);
    assert.equal(s.w.writes().length, writes, 'recovery only reads');
    return report;
  }

  test('E17 written: Hevy holds the new content with a later updated_at; the untouched routines are not-written', async (t) => {
    const s = await interrupted(t, 'recover-written', 'applyThenTimeout');
    const report = await recovered(s);
    assert.equal(outcomeOf(report, 'A', s.ids.A), 'written', JSON.stringify(report));
    assert.equal(outcomeOf(report, 'B', s.ids.B), 'not-written');
    assert.equal(outcomeOf(report, 'C', s.ids.C), 'not-written');
  });

  test('E17 not-written: the pre-write content with the same updated_at (the preview\'s preHash)', async (t) => {
    const s = await interrupted(t, 'recover-not-written', 'timeout');
    const report = await recovered(s);
    assert.equal(outcomeOf(report, 'A', s.ids.A), 'not-written', JSON.stringify(report));
  });

  test('E17 unknown: a changed title, never resolved silently', async (t) => {
    const s = await interrupted(t, 'recover-unknown', 'applyThenTimeout');
    s.w.fake.control.appEdit(s.ids.A, [{ op: 'rename', title: `${TITLE.A} (mine)` }]);
    const report = await recovered(s);
    assert.equal(outcomeOf(report, 'A', s.ids.A), 'unknown', JSON.stringify(report));
  });

  test('E17 deleted: the routine was deleted in the app (a JSON 404)', async (t) => {
    const s = await interrupted(t, 'recover-deleted', 'applyThenTimeout');
    s.w.fake.control.deleteRoutine(s.ids.A);
    const report = await recovered(s);
    assert.equal(outcomeOf(report, 'A', s.ids.A), 'deleted', JSON.stringify(report));
  });
});
