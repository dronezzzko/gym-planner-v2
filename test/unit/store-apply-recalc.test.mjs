// Tests for a confirmed recalculation apply, its retire write, and the local-only commit (package S4-15; DESIGN.md
// 4.14, 5.2 "apply" and local-only mode, 6c, 7.4, 7.5 steps 3 to 7, 10.3; [SYN] 2.6, 2.7; [PRO] 2.17, 2.18, 4.6;
// REQUIREMENTS R-04-015, R-09-090, R-09-091, R-11-044). The world and its readings are in store-fake-harness.test.mjs:
// version 1 is built and applied against the fake, then a next version is staged on it as recalc-preview would
// stage it (the PUT targets read from the fake first).
//
// Readings of points the design leaves open (listed in the package's test report):
// - A next version is set-up input: `calibrated` gives one track its first working load (a CALIBRATED item); being a
//   `prescription` version, it changes every routine note's version label, so every routine gets a PUT ([PRO 2.17]).
// - "Hevy's text is shown" (7.5 step 5) is read as: the text appears in what apply returns for that write.
// - A local-only version records `header.verification` `not_written` (6c lists it; nothing was written).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { contentHash } from '../../engine/util/canonical.mjs';
import { validateJson } from '../../engine/util/json-schema.mjs';
import { REPO } from './store-harness.test.mjs';
import {
  DB,
  PLAN_ID,
  PLAN_NAME,
  buildVersion,
  calibrated,
  committedBuild,
  item,
  loadedTrack,
  nextVersion,
  sessionsUsing,
  stageNext,
  world,
} from './store-fake-harness.test.mjs';

const PLAN_SCHEMA = JSON.parse(fs.readFileSync(path.join(REPO, 'schemas', 'plan.schema.json'), 'utf8'));
const RETIRE_NOTE = 'Retired by recalculate-plan. Delete this routine in the Hevy app.';

/** Version 1 applied, then version 2 (a calibration) staged as run-0002 and, unless `apply` is false, applied. */
async function recalc(t, label, { worldOpts, before, apply = true } = {}) {
  const w = await world(t, label, worldOpts);
  const { head } = await committedBuild(w);
  const headBytes = fs.readFileSync(w.ts.planFile(PLAN_ID));
  const next = calibrated(head);
  const staged = await stageNext(w, head, next, 'run-0002');
  const ids = Object.fromEntries(head.prescription.sessions.map((s) => [s.key, head.hevy.bindings[s.key].routineId]));
  w.fake.requests.length = 0;
  if (before) await before(w, { head, ids });
  const result = apply ? await w.apply({ runId: 'run-0002', token: staged.token }) : null;
  return { w, head, headBytes, next, staged, ids, result, after: w.head() };
}

const putsTo = (w, id) => w.fake.requests.filter((r) => r.method === 'PUT' && r.path === `/v1/routines/${id}`);
const writeOf = (result, title) => result.writes.find((x) => x.title === title);

describe('a confirmed recalculation against the fake (DESIGN.md 7.5; [SYN] 2.6, 2.7)', () => {
  test('each PUT follows a fresh GET of its routine, sends the complete routine with its routine note and the plan folder, and is read back', async (t) => {
    const { w, head, ids, result } = await recalc(t, 'recalc-puts');
    assert.equal(result.applied, true, JSON.stringify(result));
    const sessions = head.prescription.sessions;
    const lines = w.lines();
    assert.deepEqual(
      lines.filter((l) => l.startsWith('PUT')),
      sessions.map((s) => `PUT /v1/routines/${ids[s.key]}`),
      'a prescription version writes every routine, in session order (7.5 step 7)',
    );
    for (const s of sessions) {
      const at = lines.indexOf(`PUT /v1/routines/${ids[s.key]}`);
      const previousWrite = lines.slice(0, at).map((l, k) => (l.startsWith('GET') ? -1 : k)).filter((k) => k >= 0).pop() ?? -1;
      assert.ok(lines.slice(previousWrite + 1, at).includes(`GET /v1/routines/${ids[s.key]}`), `${s.key}: a fresh GET right before its PUT (7.5 step 3)`);
      const nextWrite = lines.findIndex((l, k) => k > at && !l.startsWith('GET'));
      assert.ok(lines.slice(at + 1, nextWrite === -1 ? lines.length : nextWrite).includes(`GET /v1/routines/${ids[s.key]}`), `${s.key}: read back (7.5 step 6)`);
      const body = putsTo(w, ids[s.key])[0].body.routine;
      assert.equal(body.title, s.title);
      assert.equal(body.folder_id, head.hevy.folderId, "the plan's folder id (7.4)");
      assert.ok(typeof body.notes === 'string' && body.notes.startsWith(`${PLAN_NAME} v2.`), 'the routine note re-sent, with the new version label (H-RT-9, 10.3)');
      assert.deepEqual(body.exercises.map((e) => e.exercise_template_id), s.slots.map((slot) => slot.templateId), 'the complete routine (R-04-015)');
    }
  });

  test('sends the new load: the calibrated track\'s working sets carry it in kilograms in every session that uses it', async (t) => {
    const { w, head, next, ids } = await recalc(t, 'recalc-load');
    const { trackId } = loadedTrack(head);
    const kg = next.prescription.tracks[trackId].rx.load / 100;
    for (const key of sessionsUsing(head, trackId)) {
      const session = head.prescription.sessions.find((s) => s.key === key);
      const body = putsTo(w, ids[key])[0].body.routine;
      session.slots.forEach((slot, i) => {
        if (slot.trackId !== trackId) return;
        const working = body.exercises[i].sets.filter((s) => s.type !== 'warmup');
        assert.ok(working.length > 0 && working.every((s) => s.weight_kg === kg), `${slot.key}: ${kg} kg on every working set`);
      });
    }
  });

  test('commits version 2: the old head in history/v0001.json byte for byte, the pushed records renewed, verified', async (t) => {
    const { w, head, headBytes, next, ids, result, after } = await recalc(t, 'recalc-commit');
    assert.equal(result.version, 2);
    assert.equal(result.verification, 'verified');
    assert.equal(result.partial, false);
    assert.deepEqual(fs.readFileSync(path.join(w.ts.planDir(PLAN_ID), 'history', 'v0001.json')), headBytes, 'history keeps version 1 exactly');
    assert.equal(after.header.version, 2);
    assert.equal(after.header.parentHash, head.header.contentHash);
    assert.equal(after.header.contentHash, next.header.contentHash);
    assert.equal(after.header.verification, 'verified');
    assert.deepEqual(after.hevy.bindings, head.hevy.bindings, 'the same routines, still bound');
    for (const s of head.prescription.sessions) {
      const pushed = after.runtime.pushed[s.key];
      assert.equal(pushed.runId, 'run-0002', `${s.key}: written by this run`);
      assert.equal(pushed.payloadHash, contentHash(putsTo(w, ids[s.key])[0].body), `${s.key}: the payload sent`);
      assert.ok(Date.parse(pushed.baseline.updatedAt) > Date.parse(head.runtime.pushed[s.key].baseline.updatedAt), `${s.key}: the baseline is the new read-back`);
      assert.equal(pushed.verification.status, 'verified');
    }
    assert.equal(w.journal(), null);
    assert.deepEqual(validateJson(PLAN_SCHEMA, after), [], 'a valid plan file');
  });

  test('a routine changed in the app after the preview is skipped (changed-during-run): no PUT for it, the others written, the commit partial', async (t) => {
    const { w, head, ids, result, after } = await recalc(t, 'recalc-changed', {
      before: (w2, { ids: routineIds }) => {
        w2.fake.control.appEdit(routineIds.B, [{ op: 'setRest', exercise: 0, seconds: 90 }]);
      },
    });
    assert.equal(result.applied, true);
    assert.equal(result.partial, true, 'a skipped routine makes the apply partial ([SYN] 2.6 step 3)');
    const titleB = head.prescription.sessions.find((s) => s.key === 'B').title;
    assert.equal(writeOf(result, titleB).status, 'changed-during-run');
    assert.deepEqual(putsTo(w, ids.B), [], 'nothing is sent to the routine the user changed');
    for (const key of ['A', 'C']) {
      assert.equal(putsTo(w, ids[key]).length, 1, `${key} written once`);
      assert.equal(after.runtime.pushed[key].runId, 'run-0002');
    }
    assert.deepEqual(after.runtime.pushed.B, head.runtime.pushed.B, "the skipped routine's pushed record and baseline stay ([SYN] 2.7)");
    assert.equal(after.header.version, 2, 'the version is committed');
    assert.equal(w.journal(), null);
  });

  test('a PUT whose read-back keeps the old updated_at is mismatch on updated_at, and the version is unverified (R-09-090; variant keepUpdatedAt)', async (t) => {
    const { result, after } = await recalc(t, 'recalc-updated-at', {
      before: (w2) => {
        w2.fake.control.setVariants({ keepUpdatedAt: true });
      },
    });
    assert.equal(result.applied, true);
    assert.equal(result.verification, 'unverified');
    assert.equal(after.header.verification, 'unverified');
    for (const write of result.writes) {
      assert.equal(write.status, 'mismatch', JSON.stringify(write));
      assert.ok((write.fields ?? []).some((f) => /updated_?at/i.test(f)), `updated_at is named: ${JSON.stringify(write.fields)}`);
    }
  });

  test('a 400 on a PUT writes nothing for that routine and nothing is resent, whatever the text says; the others go on and the commit is partial', async (t) => {
    const text = 'Routine was busy, please retry the same request';
    const { w, head, ids, result, after } = await recalc(t, 'recalc-400', {
      before: (w2, { ids: routineIds }) => {
        w2.fake.control.inject({ method: 'PUT', path: `/v1/routines/${routineIds.B}`, outcome: { status: 400, body: { error: text } } });
      },
    });
    assert.equal(result.applied, true);
    assert.equal(result.partial, true);
    assert.equal(putsTo(w, ids.B).length, 1, 'the refused PUT is never resent (R-11-044, R-11-050)');
    const titleB = head.prescription.sessions.find((s) => s.key === 'B').title;
    assert.equal(writeOf(result, titleB).status, 'failed');
    assert.ok(JSON.stringify(writeOf(result, titleB)).includes(text), "Hevy's text is shown");
    for (const key of ['A', 'C']) assert.equal(after.runtime.pushed[key].runId, 'run-0002', `${key} written`);
    assert.deepEqual(after.runtime.pushed.B, head.runtime.pushed.B, 'nothing was written to B, so its record stays');
  });

  test('a dropped session is retired last: RETIRED title, same folder, its last exercises and the retire note; recorded in hevy.retired and listed', async (t) => {
    const w = await world(t, 'recalc-retire');
    const { head } = await committedBuild(w);
    const dropped = head.prescription.sessions.find((s) => s.key === 'C');
    const next = nextVersion(head, (n) => {
      n.prescription.sessions = n.prescription.sessions.filter((s) => s.key !== 'C');
      for (const [id, track] of Object.entries(n.prescription.tracks)) {
        track.slots = track.slots.filter((key) => !dropped.slots.some((slot) => slot.key === key));
        if (track.slots.length === 0) delete n.prescription.tracks[id];
      }
    }, [item('RESTRUCTURE', ['/sessions', '/tracks'], { sessions: ['C'] })]);
    const staged = await stageNext(w, head, next, 'run-0002');
    w.fake.requests.length = 0;
    const result = await w.apply({ runId: 'run-0002', token: staged.token });
    const ids = Object.fromEntries(head.prescription.sessions.map((s) => [s.key, head.hevy.bindings[s.key].routineId]));
    const puts = w.fake.requests.filter((r) => r.method === 'PUT');
    assert.deepEqual(puts.map((r) => r.path), ['A', 'B', 'C'].map((k) => `/v1/routines/${ids[k]}`), 'the retire PUT comes last ([PRO] 2.18)');
    const retired = puts[2].body.routine;
    const title = `RETIRED - ${dropped.title}`;
    assert.equal(retired.title, title);
    assert.equal(retired.folder_id, head.hevy.folderId, 'in the same folder');
    assert.equal(retired.notes, RETIRE_NOTE);
    assert.deepEqual(
      retired.exercises.map((e) => [e.exercise_template_id, e.sets.length]),
      head.runtime.pushed.C.baseline.exercises.map((e) => [e.templateId, e.sets.length]),
      'with the last pushed exercises (no structural change that could fail)',
    );
    assert.equal(result.applied, true);
    assert.deepEqual(result.retired, [title], 'the summary tells the user to delete it (5.2 retired)');
    const after = w.head();
    assert.deepEqual(after.hevy.retired[ids.C], { formerKey: 'C', title, retiredIn: 2 });
    assert.notEqual(after.hevy.bindings.C?.status, 'active', 'C is no longer an active binding');
    const kept = w.fake.control.snapshot().routines.find((r) => r.id === ids.C);
    assert.equal(kept?.title, title, 'the routine stays in Hevy, renamed (no delete endpoint, H-LM-1)');
    assert.equal(kept.notes, RETIRE_NOTE);
    assert.deepEqual(validateJson(PLAN_SCHEMA, after), []);
  });
});

describe('a local-only apply (DESIGN.md 5.2 local-only mode, 6c)', () => {
  test('commits version 1 with hevy.mode local-only and writes plan.md and hevy-entry.md, with no request and no client', async (t) => {
    const w = await world(t, 'local-only');
    const staged = w.stageBuild('run-0001', { mode: 'local-only' });
    const result = await w.apply({ token: staged.token, client: null });
    assert.equal(result.applied, true, `no key and no client are needed: ${JSON.stringify(result)}`);
    assert.equal(result.version, 1);
    const head = w.head();
    assert.equal(head.hevy.mode, 'local-only');
    assert.equal(head.header.verification, 'not_written');
    assert.deepEqual(w.lines(), [], 'zero requests (13.3 local-only)');
    assert.equal(w.journal(), null);
    const dir = w.ts.planDir(PLAN_ID);
    assert.ok(fs.readFileSync(path.join(dir, 'plan.md'), 'utf8').includes(PLAN_NAME));
    const guide = fs.readFileSync(path.join(dir, 'hevy-entry.md'), 'utf8');
    assert.ok(guide.includes(PLAN_NAME), 'the folder title');
    const plan = buildVersion('local-only');
    for (const s of plan.prescription.sessions) {
      assert.ok(guide.includes(s.title), `routine ${s.title}`);
      for (const slot of s.slots) assert.ok(guide.includes(DB.entries.get(slot.entryId).hevy.title), `${slot.key} by its exact Hevy title`);
    }
    assert.deepEqual(validateJson(PLAN_SCHEMA, head), []);
  });
});
