// Tests for a confirmed recalculation apply, its retire write, and the local-only commit (package S4-15; DESIGN.md
// 4.14, 5.2 "apply" and local-only mode, 6c, 7.4, 7.5 steps 3 to 7, 10.3; [SYN] 2.6, 2.7; [PRO] 2.17, 2.18, 4.6;
// REQUIREMENTS R-04-015, R-09-090, R-09-091, R-11-044). The world and its readings are in store-fake-harness.test.mjs:
// version 1 is built and applied against the fake, then a next version is staged on it as recalc-preview would
// stage it (the PUT targets read from the fake first).
//
// Readings of points the design leaves open (listed in the package's test report):
// - A next version is set-up input: `calibrated` gives one track its first working load (a CALIBRATED item); being a
//   `prescription` version, it changes every routine note's version label, so every routine gets a PUT ([PRO 2.17]).
//   `decidedVersion` does the same for chosen tracks with the run's decisions and the exposures they consume.
// - "Hevy's text is shown" (7.5 step 5) is read as: the text appears in what apply returns for that write.
// - A local-only version records `header.verification` `not_written` (6c lists it; nothing was written).
// - "This run's generated lines" of a resolved routine that gets no write are the note step's lines that stageRun
//   receives for that session (`sessions`), as for a written routine.
// - With the profile and the inputs unchanged, the re-fit of a decision's `stateBefore` changes nothing (4.14
//   `withholdDecisions`: "nothing changes while that stamp matches the inputs"), so a withheld track is the head's.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { contentHash } from '../../engine/util/canonical.mjs';
import { validateJson } from '../../engine/util/json-schema.mjs';
import { REPO, clone } from './store-harness.test.mjs';
import {
  DB,
  PLAN_ID,
  PLAN_NAME,
  assertRefused,
  buildSessions,
  buildVersion,
  calibrated,
  committedBuild,
  decidedVersion,
  idsOf,
  item,
  loadedTrack,
  nextVersion,
  pendingOf,
  sessionsUsing,
  stageNext,
  world,
} from './store-fake-harness.test.mjs';

const PLAN_SCHEMA = JSON.parse(fs.readFileSync(path.join(REPO, 'schemas', 'plan.schema.json'), 'utf8'));
const RETIRE_NOTE = 'Retired by recalculate-plan. Delete this routine in the Hevy app.';
const OHP = 'tr-7B8D84E8-1';
const RDL = 'tr-2B4B7310-1';
/** The exposures of one workout (w-0001) on a track's slots, keyed as the plan keys them: the layout orders a session's
 * slots (engine/plan/layout.mjs; persona findings P7-03, P5-03 and P8-02), so no test fixes a slot key. */
const exposuresOf = (plan, trackId) => plan.prescription.tracks[trackId].slots.map((slot) => `w-0001@${slot}`);

/** Version 1 applied, then version 2 (a calibration) staged as run-0002 and, unless `apply` is false, applied. */
async function recalc(t, label, { worldOpts, before, apply = true, stage = {}, version = calibrated } = {}) {
  const w = await world(t, label, worldOpts);
  const { head } = await committedBuild(w);
  const headBytes = fs.readFileSync(w.ts.planFile(PLAN_ID));
  const next = version(head);
  const staged = await stageNext(w, head, next, 'run-0002', stage);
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
    assert.deepEqual(pendingOf(after), [], 'every routine written: nothing pending ([SYN] 2.7)');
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
    assert.deepEqual(pendingOf(after), ['B'], 'B is pending a write, so the next run writes it ([SYN] 2.7, 2.8)');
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
      assert.ok((write.fields ?? []).includes('updated_at'), `updated_at is named (4.4, 7.5 step 6): ${JSON.stringify(write.fields)}`);
    }
    for (const key of ['A', 'B', 'C']) assert.ok(after.runtime.pushed[key].verification.fields.includes('updated_at'), `${key}: stored with the verification`);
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
    assert.deepEqual(pendingOf(after), ['B'], 'the refused routine is pending a write ([SYN] 2.6 step 3, 2.7)');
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

describe('routines a run does not write: held, refused, and the decisions they carry (DESIGN.md 4.14 applyRun and withholdDecisions; [SYN] 2.5 step 2, 2.6 step 3, 2.7, 7 item 19)', () => {
  test("a routine C14's NOTE_AT_CAP held back at the preview gets no journal entry and no write; its pushed record stays and it is pending a write", async (t) => {
    const { w, head, ids, result, after } = await recalc(t, 'recalc-held', { stage: { held: ['B'] } });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.deepEqual(putsTo(w, ids.B), [], 'nothing is sent to the held routine');
    for (const key of ['A', 'C']) assert.equal(putsTo(w, ids[key]).length, 1, `${key} written`);
    const journals = w.writeSnapshots.filter((snap) => snap.journal?.runId === 'run-0002');
    assert.ok(journals.length > 0, 'test setup: the journal of run-0002 was on disk at each write');
    for (const snap of journals) {
      assert.deepEqual((snap.journal.entries ?? []).filter((e) => e.session === 'B' || e.routineId === ids.B), [], 'the journal holds no entry for B');
    }
    assert.deepEqual(after.runtime.pushed.B, head.runtime.pushed.B, "the held routine's baseline and pushed record stay");
    assert.equal(after.hevy.bindings.B.routineId, ids.B);
    assert.deepEqual(pendingOf(after), ['B'], 'a held routine is pending a write ([SYN] 2.7)');
    assert.equal(after.header.version, 2);
    assert.deepEqual(validateJson(PLAN_SCHEMA, after), []);
  });

  test("apply re-validates with the written and held the preview recorded: B's notes all at the cap, none with the STOP line, fail C26 unless B is held (4.12; [SYN] 7 item 19)", async (t) => {
    const w = await world(t, 'recalc-held-written');
    const { head } = await committedBuild(w);
    const ids = idsOf(head);
    const next = calibrated(head);
    const written = {};
    for (const s of next.prescription.sessions) {
      written[s.key] = Object.fromEntries(
        s.slots.map((slot, i) => [slot.key, s.key === 'B' ? { capped: true, hasStop: false, withStop: 10_050 } : { capped: false, hasStop: i === 0, withStop: 300 }]),
      );
    }
    const bare = await stageNext(w, head, next, 'run-0002', { written });
    await assertRefused(w, () => w.apply({ runId: 'run-0002', token: bare.token }), 'VALIDATION_FAILED', 5);
    const held = await stageNext(w, head, next, 'run-0003', { written, held: ['B'] });
    w.fake.requests.length = 0;
    const result = await w.apply({ runId: 'run-0003', token: held.token });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.deepEqual(putsTo(w, ids.B), [], 'the held routine is not written');
    for (const key of ['A', 'C']) assert.equal(putsTo(w, ids[key]).length, 1, `${key} written`);
    assert.deepEqual(pendingOf(w.head()), ['B']);
  });

  test('a rebuild (--on-clash replace) is re-validated in build mode with the written it recorded: routine A, its notes all at the cap, fails C26 unless held (4.12, 8.15; [PRO] 2.21)', async (t) => {
    const w = await world(t, 'rebuild-written');
    const { head } = await committedBuild(w);
    const ids = idsOf(head);
    const next = calibrated(head);
    next.header.source = 'rebuild';
    const written = {};
    for (const s of next.prescription.sessions) {
      written[s.key] = Object.fromEntries(
        s.slots.map((slot, i) => [slot.key, s.key === 'A' ? { capped: true, hasStop: false, withStop: 10_020 } : { capped: false, hasStop: i === 0, withStop: 300 }]),
      );
    }
    const reads = await w.read(Object.values(ids));
    const stage = (runId, over = {}) => w.stage({ runId, source: 'rebuild', kind: 'replace', head, staged: next, reads, written, ...over });
    const bare = stage('run-0002');
    assert.equal(bare.preview.validationMode, 'build', 'a rebuild is validated in build mode');
    await assertRefused(w, () => w.apply({ runId: 'run-0002', token: bare.token }), 'VALIDATION_FAILED', 5);
    const held = stage('run-0003', { held: ['A'] });
    w.fake.requests.length = 0;
    const result = await w.apply({ runId: 'run-0003', token: held.token });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.deepEqual(putsTo(w, ids.A), [], 'the held routine is left as Hevy holds it');
    for (const key of ['B', 'C']) assert.equal(putsTo(w, ids[key]).length, 1, `${key} is updated in place by key ([PRO] 2.21)`);
    assert.deepEqual(w.fake.requests.filter((r) => r.method === 'POST'), [], 'a rebuild creates nothing');
    const after = w.head();
    assert.equal(after.header.source, 'rebuild');
    assert.deepEqual(after.runtime.pushed.A, head.runtime.pushed.A, "its pushed record unchanged");
    assert.deepEqual(pendingOf(after), ['A'], 'the session is left pending a write ([PRO] 2.21, [SYN] 2.7)');
  });

  test("a held routine's plan staged with its own decision withheld is committed as checked: the decision of the shared track kept, the held track's exposure still open (8.1 change 115)", async (t) => {
    const withheld = (head) => {
      const plan = decidedVersion(head, [RDL]);
      const [slot] = head.prescription.tracks[OHP].slots;
      plan.runtime.exposures[`w-0001@${slot}`] = {
        workoutId: 'w-0001',
        slotKey: slot,
        trackId: OHP,
        matchedBy: 'routine',
        startTime: '2026-11-23T18:00:00.000Z',
        sets: [{ type: 'normal', weightKg: 30, reps: 8, rpe: null }],
        extras: [],
        droppedSets: 0,
        possiblePlaceholder: false,
        decisionId: null,
      };
      return plan;
    };
    const { w, head, next, ids, result, after } = await recalc(t, 'recalc-held-withheld', { version: withheld, stage: { held: ['B'] } });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.deepEqual(putsTo(w, ids.B), []);
    assert.deepEqual(after.prescription, next.prescription, 'the prescription the preview validated and stamped');
    assert.equal(after.validation.planSha256, next.validation.planSha256);
    assert.deepEqual(after.prescription.tracks[OHP], head.prescription.tracks[OHP]);
    for (const id of exposuresOf(head, OHP)) assert.equal(after.runtime.exposures[id].decisionId, null, 'decided exactly once, by the run that writes B');
    assert.deepEqual(after.runtime.decisions[`run-0002/${RDL}`], next.runtime.decisions[`run-0002/${RDL}`], 'the RDL decision commits with A and C');
    assert.deepEqual(pendingOf(after), ['B']);
  });

  test('the next commit that writes the held routine takes it off the pending list (every commit replaces the list)', async (t) => {
    const { w, after: v2 } = await recalc(t, 'recalc-held-then-written', { stage: { held: ['B'] } });
    const v3 = nextVersion(v2, () => {}, []);
    const staged = await stageNext(w, v2, v3, 'run-0003');
    const ids = idsOf(v2);
    w.fake.requests.length = 0;
    const result = await w.apply({ runId: 'run-0003', token: staged.token });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(putsTo(w, ids.B).length, 1, 'B is written now');
    assert.deepEqual(pendingOf(w.head()), []);
  });

  test("a PUT Hevy refuses: the commit withholds the decision of a track only that routine carries (the head's track again, exposures open, its item gone), keeps a shared track's decision, and stamps what it commits", async (t) => {
    const version = (head) => decidedVersion(head, [OHP, RDL]);
    const { w, head, next, ids, result, after } = await recalc(t, 'recalc-withhold', {
      version,
      before: (w2, { ids: routineIds }) => {
        w2.fake.control.inject({ method: 'PUT', path: `/v1/routines/${routineIds.B}`, outcome: { status: 400, body: { error: 'Refused' } } });
      },
    });
    assert.deepEqual(sessionsUsing(head, OHP), ['B'], 'test setup: the overhead press is only in B');
    assert.deepEqual(sessionsUsing(head, RDL), ['A', 'B', 'C'], 'test setup: the RDL is in every session');
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(result.partial, true);
    assert.equal(writeOf(result, head.prescription.sessions.find((s) => s.key === 'B').title).status, 'failed');
    assert.deepEqual(putsTo(w, ids.B).length, 1, 'the refused PUT is not resent');

    assert.deepEqual(after.prescription.tracks[OHP], head.prescription.tracks[OHP], "B's own track is the re-fit of its decision's stateBefore: the head's track");
    assert.ok(!(`run-0002/${OHP}` in after.runtime.decisions), 'its decision is not recorded');
    for (const id of exposuresOf(head, OHP)) assert.equal(after.runtime.exposures[id].decisionId, null, 'its exposure is open again, for the next run to decide once');
    assert.deepEqual(after.changelog.filter((c) => c.scope?.trackId === OHP), [], "its decision's item is dropped");

    assert.deepEqual(after.prescription.tracks[RDL], next.prescription.tracks[RDL], 'the RDL, which A and C carry too, keeps its decision');
    assert.deepEqual(after.runtime.decisions[`run-0002/${RDL}`], next.runtime.decisions[`run-0002/${RDL}`]);
    for (const id of exposuresOf(head, RDL)) assert.equal(after.runtime.exposures[id].decisionId, `run-0002/${RDL}`, `${id} stays consumed`);
    assert.equal(after.changelog.filter((c) => c.scope?.trackId === RDL).length, 1);

    assert.deepEqual(after.runtime.pushed.B, head.runtime.pushed.B, "the refused routine's pushed record stays");
    assert.deepEqual(pendingOf(after), ['B']);
    assert.equal(after.header.contentHash, contentHash(after.prescription), 'the hash covers the committed prescription');
    assert.equal(after.validation?.passed, true, 'the plan it commits is validated');
    assert.equal(after.validation.planSha256, contentHash(after.prescription), 'and stamped (the refused session in the held set)');
    assert.deepEqual(validateJson(PLAN_SCHEMA, after), []);
  });

  test("a routine changed in the app after the preview withholds its own track's decision the same way", async (t) => {
    const { head, result, after } = await recalc(t, 'recalc-withhold-changed', {
      version: (h) => decidedVersion(h, [OHP]),
      before: (w2, { ids: routineIds }) => {
        w2.fake.control.appEdit(routineIds.B, [{ op: 'setRest', exercise: 0, seconds: 90 }]);
      },
    });
    assert.equal(result.partial, true);
    assert.deepEqual(after.prescription.tracks[OHP], head.prescription.tracks[OHP]);
    assert.ok(!(`run-0002/${OHP}` in after.runtime.decisions));
    for (const id of exposuresOf(head, OHP)) assert.equal(after.runtime.exposures[id].decisionId, null);
    assert.deepEqual(pendingOf(after), ['B']);
    assert.equal(after.validation.planSha256, contentHash(after.prescription));
  });

  test("a resolved routine that gets no write keeps Hevy's routine as acknowledged as its baseline, with this run's generated lines (4.14 commit; [SYN] 2.7, 10.5)", async (t) => {
    const w = await world(t, 'recalc-acknowledge');
    const { head } = await committedBuild(w);
    const ids = idsOf(head);
    const { trackId } = loadedTrack(head);
    const next = nextVersion(head, (n) => {
      n.prescription.tracks[trackId].counters.noProgress = 1;
    }, [], { kind: 'state' });
    const acknowledge = clone(head.runtime.pushed.A.baseline);
    acknowledge.exercises[1].note = `${acknowledge.exercises[1].note}\nMy own cue.`;
    const lines = clone(head.runtime.pushed.A.generatedLines);
    lines.A1 = { ...lines.A1, PROGRESS: 'PROGRESS: all sets at 12 -> add 5 kg, restart at 8.' };
    const sessions = { A: { generatedLines: lines, generatedInputs: clone(head.runtime.pushed.A.generatedInputs) } };
    const routines = [
      { session: 'A', routineId: ids.A, status: 'resolved', layout: 'current', acknowledge },
      { session: 'B', routineId: ids.B, status: 'resolved', layout: 'plan' },
      { session: 'C', routineId: ids.C, status: 'resolved', layout: 'plan' },
    ];
    const staged = await stageNext(w, head, next, 'run-0002', { kind: 'state', routines, sessions });
    w.fake.requests.length = 0;
    const result = await w.apply({ runId: 'run-0002', token: staged.token });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.deepEqual(w.writes(), [], 'a state version writes nothing');
    const after = w.head();
    assert.deepEqual(after.runtime.pushed.A.baseline, acknowledge, "Hevy's C keyed to the rebased slots is the new baseline");
    assert.deepEqual(after.runtime.pushed.A.generatedLines, lines, "this run's generated lines are stored (10.5)");
    assert.deepEqual(after.runtime.pushed.B, head.runtime.pushed.B, 'a resolved routine without an acknowledged C keeps its record');
    assert.deepEqual(validateJson(PLAN_SCHEMA, after), []);
  });

  for (const [folder, expected] of [
    ['plan', (head) => head.hevy.folderId],
    ['my-routines', () => null],
  ]) {
    test(`a routine deleted in the app and recreated (folder ${folder}): one POST into the folder the answer chose, the new id bound`, async (t) => {
      const w = await world(t, `recalc-recreate-${folder}`);
      const { head } = await committedBuild(w);
      const ids = idsOf(head);
      w.fake.control.deleteRoutine(ids.B);
      const next = calibrated(head);
      const reads = await w.read([ids.A, ids.C]);
      const routines = [
        { session: 'A', routineId: ids.A, status: 'resolved', layout: 'plan' },
        { session: 'B', routineId: ids.B, status: 'recreate', folder },
        { session: 'C', routineId: ids.C, status: 'resolved', layout: 'plan' },
      ];
      const staged = w.stage({ runId: 'run-0002', source: 'recalc', kind: next.header.kind, head, staged: next, reads, deleted: [ids.B], routines });
      w.fake.requests.length = 0;
      const result = await w.apply({ runId: 'run-0002', token: staged.token });
      assert.equal(result.applied, true, JSON.stringify(result));
      const titleB = head.prescription.sessions.find((s) => s.key === 'B').title;
      const posts = w.fake.requests.filter((r) => r.method === 'POST' && r.path === '/v1/routines');
      assert.deepEqual(posts.map((r) => r.body.routine.title), [titleB], 'one POST, for B');
      assert.equal(posts[0].body.routine.folder_id, expected(head), `folder ${folder} (7.4)`);
      assert.deepEqual(putsTo(w, ids.B), [], 'the deleted routine is never written to');
      const created = w.fake.control.snapshot().routines.find((r) => r.title === titleB && r.id !== ids.B);
      assert.equal(w.head().hevy.bindings.B.routineId, created.id, 'the new routine is bound');
      assert.equal(w.head().hevy.bindings.B.status, 'active');
    });
  }

  test('a routine recreated in a new folder: the folder POST first, then the routine POST into the folder it made', async (t) => {
    const w = await world(t, 'recalc-recreate-new-folder');
    const { head } = await committedBuild(w);
    const ids = idsOf(head);
    w.fake.control.deleteRoutine(ids.B);
    const next = calibrated(head);
    const reads = await w.read([ids.A, ids.C]);
    const routines = [
      { session: 'A', routineId: ids.A, status: 'resolved', layout: 'plan' },
      { session: 'B', routineId: ids.B, status: 'recreate', folder: 'new-folder' },
      { session: 'C', routineId: ids.C, status: 'resolved', layout: 'plan' },
    ];
    const staged = w.stage({ runId: 'run-0002', source: 'recalc', kind: next.header.kind, head, staged: next, reads, deleted: [ids.B], routines });
    w.fake.requests.length = 0;
    const result = await w.apply({ runId: 'run-0002', token: staged.token });
    assert.equal(result.applied, true, JSON.stringify(result));
    const lines = w.lines();
    const folderAt = lines.indexOf('POST /v1/routine_folders');
    const postAt = lines.indexOf('POST /v1/routines');
    assert.ok(folderAt >= 0 && postAt > folderAt, `a folder POST before the routine POST: ${JSON.stringify(lines)}`);
    const made = w.fake.control.snapshot().folders.find((f) => f.id !== head.hevy.folderId);
    assert.ok(made, 'a second folder exists');
    const post = w.fake.requests.find((r) => r.method === 'POST' && r.path === '/v1/routines');
    assert.equal(post.body.routine.folder_id, made.id, 'the routine goes into the new folder');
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

  test("records each session's pushed record from the staged routine, so hevy-entry.md has the notes to type and later runs carry the stored lines (4.14)", async (t) => {
    const w = await world(t, 'local-only-pushed');
    const staged = w.stageBuild('run-0001', { mode: 'local-only' });
    await w.apply({ token: staged.token, client: null });
    const head = w.head();
    const plan = buildVersion('local-only');
    const sessions = buildSessions('local-only');
    assert.deepEqual(Object.keys(head.runtime.pushed).sort(), plan.prescription.sessions.map((s) => s.key).sort(), 'one record per session');
    for (const s of plan.prescription.sessions) {
      const pushed = head.runtime.pushed[s.key];
      assert.equal(pushed.runId, 'run-0001');
      assert.deepEqual(
        { status: pushed.verification.status, fields: pushed.verification.fields, routineNote: pushed.verification.routineNote },
        { status: 'unknown', fields: [], routineNote: 'not_readable' },
        `${s.key}: nothing was read back`,
      );
      assert.equal(typeof pushed.verification.at, 'string');
      assert.deepEqual(pushed.baseline.exercises.map((e) => e.templateId), s.slots.map((slot) => slot.templateId), `${s.key}: the routine as hevy-entry.md gives it`);
      assert.equal(pushed.baseline.title, s.title);
      assert.ok(pushed.routineNote.startsWith(`${PLAN_NAME} v1.`), `${s.key}: the routine note to type (10.3)`);
      assert.ok(Array.isArray(pushed.routineNoteLines) && pushed.routineNoteLines.length > 0);
      assert.deepEqual(pushed.generatedLines, sessions[s.key].generatedLines, `${s.key}: the note step's lines (10.5)`);
      const guide = fs.readFileSync(path.join(w.ts.planDir(PLAN_ID), 'hevy-entry.md'), 'utf8');
      for (const slot of s.slots) {
        for (const line of Object.values(sessions[s.key].generatedLines[slot.key] ?? {})) assert.ok(guide.includes(line), `${slot.key}: hevy-entry.md has "${line}"`);
      }
    }
    assert.equal(head.header.verification, 'not_written');
  });
});
