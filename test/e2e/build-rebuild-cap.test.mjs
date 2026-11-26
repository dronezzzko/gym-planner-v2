// Rebuilds (`plan-new --on-clash replace`) over routines whose notes the user filled to Hevy's limit (DESIGN 4.14
// apply cases, 8.15, 10.1 STOP placement, 10.2 hard cap, D-027): plan-preview measures every managed note from the
// routines it reads and records the measure (`written`) for apply. A note past `notes.hardCapChars` whose DO line is
// unchanged is sent as Hevy holds it and the STOP line goes to the next note that can take it; one whose DO line
// changes holds its routine back with NOTE_AT_CAP while the other routines are written.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { loadSeed } from '../fake-hevy/server.mjs';
import {
  applyArgs,
  expectOk,
  expectedRoutineBody,
  makeProfile,
  openBuild,
  oracleContext,
  preview,
  requestsSince,
  stageBuild,
  writesOf,
} from './build-harness.test.mjs';

const CATALOG = loadSeed('empty').templates;
const HARD_CAP = 10_000;
const USER_TEXT = 'My own cue notes for this machine, seat at 4, handles at 2.';

function userNote(minLength) {
  const parts = [];
  while (parts.join(' ').length < minLength) parts.push(USER_TEXT);
  return parts.join(' ');
}

/** A built and saved "Full Body 3x" (v1), then the user's edit to one note of routine A in the app. */
async function savedPlanWithUserNote(h, edit) {
  const b = await stageBuild(h, makeProfile('beginnerFullBodyKg'), { catalog: CATALOG });
  expectOk(await h.cli(applyArgs(b.planId, b.runId, b.token, '--confirm')));
  const v1 = h.state.readJson(`plans/${b.planId}/plan.json`);
  const routineId = v1.hevy.bindings.A.routineId;
  h.fake.control.appEdit(routineId, [edit]);
  const routine = h.fake.control.snapshot().routines.find((r) => r.id === routineId);
  return { v1, routineId, routine };
}

async function rebuild(h, patch) {
  h.state.writeInbox('profile.json', makeProfile('beginnerFullBodyKg', patch));
  expectOk(await h.cli(['plan-new', '--profile', 'plans/_inbox/profile.json', '--on-clash', 'replace']));
  expectOk(await h.cli(['plan-generate', '--plan', 'full-body-3x']));
  return preview(h, 'full-body-3x');
}

describe('build-plan rebuild over a note at Hevy\'s limit', () => {
  test('the first note replaced by 10,000 characters of the user\'s text: sent as Hevy holds it, the STOP line on the next note', async () => {
    const h = await openBuild({ label: 'e2e-build-rebuild-cap-first' });
    try {
      const { v1, routineId, routine } = await savedPlanWithUserNote(h, { op: 'editNote', exercise: 0, text: userNote(HARD_CAP + 10) });
      const held = routine.exercises[0].notes;
      assert.ok(held.length > HARD_CAP);
      const p = await rebuild(h, {});
      assert.ok(p.data.token, JSON.stringify(p.data.questions));
      assert.equal(p.data.kind, 'replace');
      assert.equal(p.folder.written.A.A0.capped, true, 'the preview measured the note from the routine it read');
      assert.equal(p.folder.written.A.A0.hasStop, false);
      const ctx = oracleContext({ profile: p.staged.profile, catalog: CATALOG });
      const asHeld = { A: { A0: { text: held, hasStop: false } } };
      const expected = p.staged.prescription.sessions.map((s) => ({
        method: 'PUT',
        path: `/v1/routines/${v1.hevy.bindings[s.key].routineId}`,
        body: expectedRoutineBody(p.staged, s.key, ctx, { folderId: v1.hevy.folderId, draftLoads: p.folder.draftLoads, asHeld: asHeld[s.key] }),
      }));
      const a = expected[0].body.routine;
      assert.equal(a.exercises[0].notes, held);
      assert.ok(a.exercises[1].notes.endsWith('\nSTOP: sharp, rising or lingering pain -> stop and swap.'), 'the pain rule moved to A1');
      const dry = expectOk(await h.cli(applyArgs('full-body-3x', p.data.runId, p.data.token)));
      assert.deepEqual(h.state.readJson(dry.writePlan).requests, expected);
      const mark = h.fake.requests.length;
      const done = expectOk(await h.cli(applyArgs('full-body-3x', p.data.runId, p.data.token, '--confirm')));
      assert.equal(done.verification, 'verified');
      assert.deepEqual(writesOf(requestsSince(h.fake, mark)), expected, 'apply re-validates with the recorded measure and sends what the preview checked');
      const after = h.fake.control.snapshot().routines.find((r) => r.id === routineId);
      assert.equal(after.exercises[0].notes, held, 'the user\'s text is untouched');
    } finally {
      await h.close();
    }
  });

  test('a capped note whose DO line changes holds its routine back with NOTE_AT_CAP; the other routines are written', async () => {
    const h = await openBuild({ label: 'e2e-build-rebuild-cap-held' });
    try {
      const { v1, routineId, routine } = await savedPlanWithUserNote(h, { op: 'appendNote', exercise: 2, text: userNote(HARD_CAP) });
      const p = await rebuild(h, { sessionCapMin: 65 });
      const slot = p.staged.prescription.sessions[0].slots[2];
      const oldSlot = v1.prescription.sessions[0].slots[2];
      assert.equal(slot.entryId, oldSlot.entryId, 'the same exercise in A2');
      assert.notEqual(slot.restSeconds, oldSlot.restSeconds, 'its DO line changes with its rest');
      const warnings = [...(p.data.warnings ?? []), ...(h.runs.at(-1).json.warnings ?? [])];
      const atCap = warnings.find((w) => w.code === 'NOTE_AT_CAP');
      assert.ok(atCap, JSON.stringify(warnings));
      assert.equal(atCap.session, 'A');
      assert.equal(atCap.slot, 'A2');
      assert.ok(atCap.labels.includes('DO'));
      assert.deepEqual(p.folder.held, ['A']);
      assert.ok(p.data.token);
      assert.ok(!p.data.writes.some((w) => w.title === 'A - Full Body'), 'the held routine is not written this run');
      const ctx = oracleContext({ profile: p.staged.profile, catalog: CATALOG });
      const expected = ['B', 'C'].map((key) => ({
        method: 'PUT',
        path: `/v1/routines/${v1.hevy.bindings[key].routineId}`,
        body: expectedRoutineBody(p.staged, key, ctx, { folderId: v1.hevy.folderId, draftLoads: p.folder.draftLoads }),
      }));
      const mark = h.fake.requests.length;
      expectOk(await h.cli(applyArgs('full-body-3x', p.data.runId, p.data.token, '--confirm')));
      assert.deepEqual(writesOf(requestsSince(h.fake, mark)), expected);
      const after = h.fake.control.snapshot().routines.find((r) => r.id === routineId);
      assert.deepEqual(after, routine, 'routine A is left as Hevy holds it');
      const head = h.state.readJson('plans/full-body-3x/plan.json');
      assert.equal(head.header.version, 2);
      assert.deepEqual(head.runtime.sync.pendingWrites, ['A']);
      assert.deepEqual(head.runtime.pushed.A, v1.runtime.pushed.A, 'its pushed record is unchanged');
    } finally {
      await h.close();
    }
  });
});
