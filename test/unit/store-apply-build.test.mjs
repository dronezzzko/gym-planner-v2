// Tests for a confirmed build apply against the local fake (package S4-15; DESIGN.md 4.14 applyRun, 5.2 "apply", 6c
// plan file, 7.4, 7.5 steps 1 to 7, 13.3 build-dry-run and verification; [SYN] 2.6, 2.7, 4.4, E19; REQUIREMENTS
// R-07-155, R-09-090, R-09-091). The world (fake, client, toy plan) and its readings are in store-fake-harness.test.mjs.
//
// Readings of points the design leaves open (listed in the package's test report):
// - The journal is read through SYN 4.4's top-level fields (`runId`, `fromVersion`, `toVersion`, `staged`, `entries`);
//   an entry holds its payload as one of its own values (SYN 4.4 calls it `payload`), and an id is "recorded" when it
//   appears anywhere in the journal file.
// - A folder has no read-back (7.5 step 6 verifies routines), so its write status is `written` or `verified`.
// - `runtime.pushed[<session>].payloadHash` (6c) is contentHash (4.1) of the body sent.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { contentHash } from '../../engine/util/canonical.mjs';
import { validateJson } from '../../engine/util/json-schema.mjs';
import { REPO } from './store-harness.test.mjs';
import { PLAN_ID, PLAN_NAME, buildVersion, journalHolds, world } from './store-fake-harness.test.mjs';

const PLAN_SCHEMA = JSON.parse(fs.readFileSync(path.join(REPO, 'schemas', 'plan.schema.json'), 'utf8'));
const PLAN = buildVersion();
const SESSIONS = PLAN.prescription.sessions;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** A clean build, applied after its dry run, with the ids the fake gave. */
async function appliedBuild(t, label, opts) {
  const w = await world(t, label, opts);
  const staged = w.stageBuild('run-0001');
  const dry = await w.apply({ token: staged.token, confirm: false });
  const clientsAfterDryRun = w.writeEnabledClients();
  const result = await w.apply({ token: staged.token });
  const snap = w.fake.control.snapshot();
  const folderId = snap.folders.length === 1 ? snap.folders[0].id : null;
  const idOf = (title) => snap.routines.find((r) => r.title === title)?.id ?? null;
  return { w, staged, dry, result, snap, folderId, idOf, clientsAfterDryRun, head: w.head() };
}

/** A body with the routine's folder id blanked, to compare a payload pinned before the folder existed. */
function unfilled(body) {
  return body?.routine ? { routine: { ...body.routine, folder_id: null } } : body;
}

/** Whether some own value of `entry` deep-equals `value`. */
function holdsValue(entry, value) {
  return Object.values(entry ?? {}).some((v) => {
    try {
      assert.deepEqual(unfilled(v), unfilled(value));
      return true;
    } catch {
      return false;
    }
  });
}

describe('a confirmed build against the fake (DESIGN.md 7.5; [SYN] 2.6, 2.7)', () => {
  test('writes the journal before the first request: one entry per write holding its payload, and the staged version', async (t) => {
    const { w } = await appliedBuild(t, 'build-journal-first');
    const first = w.writeSnapshots[0];
    assert.equal(`${first.method} ${first.path}`, 'POST /v1/routine_folders');
    const j = first.journal;
    assert.ok(j !== null, 'journal.json is on disk when the first write leaves (7.5 step 2)');
    assert.equal(j.runId, 'run-0001');
    assert.equal(j.fromVersion ?? null, null, 'a build starts from no version');
    assert.equal(j.toVersion, 1);
    assert.equal(j.staged?.header?.contentHash, PLAN.header.contentHash, 'the staged next plan.json');
    assert.deepEqual(j.staged?.prescription, PLAN.prescription);
    const sent = w.writes();
    assert.equal(j.entries.length, sent.length, 'one entry per write');
    for (const [i, r] of sent.entries()) assert.ok(holdsValue(j.entries[i], r.body), `entry ${i} pins the payload of ${r.method} ${r.path}`);
  });

  test('records each id Hevy returns before the next write: the folder id before the first routine POST, each routine id before the next', async (t) => {
    const { w, folderId, idOf } = await appliedBuild(t, 'build-ids');
    const snaps = w.writeSnapshots;
    assert.deepEqual(snaps.map((s) => `${s.method} ${s.path}`), ['POST /v1/routine_folders', ...SESSIONS.map(() => 'POST /v1/routines')]);
    assert.ok(journalHolds(snaps[1].journal, folderId), 'the folder id is in the journal before the first routine POST (7.5 step 4)');
    for (let i = 1; i < SESSIONS.length; i += 1) {
      const previous = idOf(SESSIONS[i - 1].title);
      assert.ok(journalHolds(snaps[i + 1].journal, previous), `routine ${SESSIONS[i - 1].key}'s id is in the journal before routine ${SESSIONS[i].key} is sent`);
    }
  });

  test('sends the folder POST, then one routine POST per session in session order, each read back before the next write', async (t) => {
    const { w, folderId, idOf } = await appliedBuild(t, 'build-order');
    const writes = w.writes();
    assert.deepEqual(writes.map((r) => r.body.routine_folder?.title ?? r.body.routine?.title), [PLAN_NAME, ...SESSIONS.map((s) => s.title)]);
    for (const r of writes.slice(1)) assert.equal(r.body.routine.folder_id, folderId, 'into the plan folder');
    const requests = w.fake.requests;
    for (const s of SESSIONS) {
      const id = idOf(s.title);
      const at = requests.findIndex((r) => r.method === 'POST' && r.body?.routine?.title === s.title);
      const next = requests.findIndex((r, k) => k > at && r.method !== 'GET');
      const until = next === -1 ? requests.length : next;
      assert.ok(
        requests.slice(at + 1, until).some((r) => r.method === 'GET' && r.path === `/v1/routines/${id}`),
        `routine ${s.key} is read back before the next write (7.5 step 6)`,
      );
    }
    assert.equal(writes.length, 1 + SESSIONS.length, 'nothing else is written');
  });

  test('commits version 1 with the Hevy ids, one active binding per session and the read-back as baseline; the journal deleted, plan.md written', async (t) => {
    const { w, head, folderId, idOf } = await appliedBuild(t, 'build-commit');
    assert.equal(head.header.version, 1);
    assert.match(head.header.appliedAt ?? '', ISO_INSTANT, 'appliedAt set');
    assert.equal(head.header.verification, 'verified');
    assert.equal(head.header.contentHash, PLAN.header.contentHash, 'the staged prescription, unchanged');
    assert.deepEqual(head.prescription, PLAN.prescription);
    assert.equal(head.hevy.mode, 'hevy');
    assert.equal(head.hevy.folderId, folderId, 'the folder id Hevy returned');
    assert.equal(head.hevy.folderTitle, PLAN_NAME);
    const sent = w.writes();
    for (const s of SESSIONS) {
      const id = idOf(s.title);
      assert.ok(typeof id === 'string' && id !== '', `routine ${s.key} exists in the fake`);
      assert.deepEqual(head.hevy.bindings[s.key], { routineId: id, routineIdHistory: [], status: 'active' }, `binding of ${s.key}`);
      const pushed = head.runtime.pushed[s.key];
      const body = sent.find((r) => r.body?.routine?.title === s.title).body;
      assert.equal(pushed.payloadHash, contentHash(body), `${s.key}: the payload sent`);
      assert.equal(pushed.baseline.title, s.title, `${s.key}: the read-back is the baseline`);
      assert.equal(pushed.baseline.folderId, folderId);
      assert.deepEqual(pushed.baseline.exercises.map((e) => e.templateId), s.slots.map((slot) => slot.templateId));
      assert.deepEqual(pushed.baseline.exercises.map((e) => e.sets.length), body.routine.exercises.map((e) => e.sets.length));
      assert.equal(pushed.verification.status, 'verified', `${s.key} verified`);
      assert.equal(pushed.verification.routineNote, 'not_readable', 'the routine note cannot be read back (H-RT-9, R-07-155)');
    }
    assert.equal(w.journal(), null, 'the journal is deleted at the commit');
    const md = fs.readFileSync(path.join(w.ts.planDir(PLAN_ID), 'plan.md'), 'utf8');
    assert.ok(md.includes(PLAN_NAME), 'plan.md, the readable twin, names the plan');
  });

  test('returns the summary of 5.2: version 1, verified, every write with its id, routineNote not_readable, nothing retired, not partial', async (t) => {
    const { result, folderId, idOf } = await appliedBuild(t, 'build-result');
    assert.equal(result.applied, true);
    assert.equal(result.version, 1);
    assert.equal(result.verification, 'verified');
    assert.deepEqual(result.retired, []);
    assert.equal(result.partial, false);
    assert.equal(result.writes.length, 1 + SESSIONS.length);
    const [folder, ...routines] = result.writes;
    assert.equal(folder.op, 'POST');
    assert.equal(folder.title, PLAN_NAME);
    assert.ok(['written', 'verified'].includes(folder.status), `the folder was written: ${folder.status}`);
    assert.equal(String(folder.id), String(folderId));
    assert.deepEqual(
      routines.map((x) => ({ op: x.op, title: x.title, status: x.status, id: x.id, routineNote: x.routineNote })),
      SESSIONS.map((s) => ({ op: 'POST', title: s.title, status: 'verified', id: idOf(s.title), routineNote: 'not_readable' })),
    );
  });

  test('the committed plan is a valid plan file (schemas/plan.schema.json)', async (t) => {
    const { head } = await appliedBuild(t, 'build-schema');
    assert.deepEqual(validateJson(PLAN_SCHEMA, head), []);
  });

  test('the fake holds exactly the planned folder and routines, with the planned exercises and the routine note', async (t) => {
    const { snap, folderId, w } = await appliedBuild(t, 'build-fake');
    assert.deepEqual(snap.folders.map((f) => f.title), [PLAN_NAME]);
    assert.deepEqual(snap.routines.map((r) => r.title).sort(), SESSIONS.map((s) => s.title).sort(), 'one routine per session, no duplicate');
    for (const s of SESSIONS) {
      const r = snap.routines.find((x) => x.title === s.title);
      assert.equal(r.folder_id, folderId);
      assert.deepEqual(r.exercises.map((e) => e.exercise_template_id), s.slots.map((slot) => slot.templateId));
      const sent = w.writes().find((x) => x.body?.routine?.title === s.title).body.routine;
      assert.equal(r.notes, sent.notes, 'the routine note sent is stored');
      assert.ok(r.notes.startsWith(`${PLAN_NAME} v1.`), 'its first line names the plan and the version (10.3)');
    }
  });

  test('a write-enabled client is made only by the confirmed apply, never by its dry run (7.5 step 1)', async (t) => {
    const { w, clientsAfterDryRun } = await appliedBuild(t, 'build-client');
    assert.equal(clientsAfterDryRun, 0, 'the dry run made no write-enabled client');
    assert.ok(w.writeEnabledClients() >= 1, 'the confirmed apply made one');
  });

  test('server-filled reps on ranged sets still verify, and the read-back with them becomes the baseline ([SYN] E19; variant fillRangedReps)', async (t) => {
    const { result, head } = await appliedBuild(t, 'build-filled-reps', { variants: { fillRangedReps: 'start' } });
    assert.equal(result.verification, 'verified');
    assert.ok(result.writes.slice(1).every((x) => x.status === 'verified'), JSON.stringify(result.writes));
    const ranged = head.runtime.pushed.A.baseline.exercises.flatMap((e) => e.sets).filter((s) => s.repRange);
    assert.ok(ranged.length > 0, 'test setup: routine A has ranged sets');
    for (const s of ranged) assert.equal(s.reps, s.repRange.start, 'the baseline holds what Hevy holds');
  });

  test('a read-back that lost a set is mismatch with the fields named; it is still the baseline; the version is unverified (7.5 step 6; variant dropOneSet)', async (t) => {
    const { result, head, w } = await appliedBuild(t, 'build-drop-set', { variants: { dropOneSet: true } });
    assert.equal(result.applied, true, 'the write happened, so the version is committed');
    assert.equal(result.verification, 'unverified');
    assert.equal(head.header.verification, 'unverified', 'reported until a later write verifies (R-09-091)');
    assert.equal(result.partial, false, 'nothing was skipped, refused or left unwritten');
    for (const [i, s] of SESSIONS.entries()) {
      const write = result.writes[i + 1];
      assert.equal(write.status, 'mismatch', `${s.key}: ${JSON.stringify(write)}`);
      assert.ok(Array.isArray(write.fields) && write.fields.length > 0, `${s.key}: the differing fields are named`);
      const pushed = head.runtime.pushed[s.key];
      assert.equal(pushed.verification.status, 'mismatch');
      const sent = w.writes().find((x) => x.body?.routine?.title === s.title).body.routine;
      const sentSets = sent.exercises.reduce((n, e) => n + e.sets.length, 0);
      const keptSets = pushed.baseline.exercises.reduce((n, e) => n + e.sets.length, 0);
      assert.equal(keptSets, sentSets - 1, `${s.key}: the baseline is the read-back, one set short`);
    }
  });
});
