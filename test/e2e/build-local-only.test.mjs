// build-plan in local-only mode with no API key (DESIGN 5.2 "Local-only mode", 11.8, 13.3 `local-only`, 6c manual
// entry guide): every Hevy read reports HEVY_NO_KEY with localOnlyAvailable, the plan is built from the database's
// resolved entries without history, and `apply --confirm` writes plan.json, plan.md and hevy-entry.md with zero
// requests to Hevy. The notes the user is told to paste are the ones the design renders.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  applyArgs,
  expectError,
  expectOk,
  expectedRoutineBody,
  formatRest,
  makeProfile,
  missingAnchors,
  openBuild,
  prescriptionProblems,
  resolvedTemplate,
  stageBuild,
} from './build-harness.test.mjs';

const NOTE_LABEL = /^(DO|HOW|PROGRESS|SWAP|STOP): /;

function lineEndingWith(text, from, title) {
  let at = from;
  for (;;) {
    const i = text.indexOf(title, at);
    if (i === -1) return -1;
    const lineStart = text.lastIndexOf('\n', i) + 1;
    const lineEnd = text.indexOf('\n', i);
    const line = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
    if (line.endsWith(title) && !NOTE_LABEL.test(line)) return i;
    at = i + title.length;
  }
}

describe('build-plan in local-only mode: no key, no requests, files for entry by hand', { concurrency: false }, () => {
  let h;
  let build;
  let plan;

  before(async () => {
    h = await openBuild({ label: 'e2e-build-local-only', withKey: false });
  });
  after(async () => {
    await h?.close();
  });

  test('every subcommand that needs Hevy reports HEVY_NO_KEY (exit 4) with localOnlyAvailable; nothing is sent', async () => {
    const doctor = expectOk(await h.cli(['doctor']));
    assert.equal(doctor.key.source, 'none');
    assert.equal(doctor.key.masked, null);
    for (const sub of ['connect', 'catalog-sync', 'history-sync']) {
      const error = expectError(await h.cli([sub]), 4, 'HEVY_NO_KEY');
      assert.equal(error.details.localOnlyAvailable, true, sub);
    }
    const summary = expectOk(await h.cli(['history-summary']));
    assert.equal(summary.workouts.total, 0, 'history-summary is empty without Hevy (5.2)');
    assert.equal(h.fake.requests.length, 0);
  });

  test('plan-new, plan-generate and plan-preview --local-only stage a run with no Hevy writes', async () => {
    build = await stageBuild(h, makeProfile('beginnerFullBodyKg'), { catalog: null, previewFlags: ['--local-only'], localOnly: true });
    assert.equal(build.previewData.mode, 'local-only');
    assert.equal(build.previewData.kind, 'create');
    assert.deepEqual(build.previewData.writes, []);
    assert.deepEqual(build.previewData.validation, { passed: true, blocking: [] });
    assert.equal(build.previewData.command, `node engine/cli.mjs apply --plan ${build.planId} --run ${build.runId} --token ${build.token} --confirm`);
    assert.deepEqual(prescriptionProblems(build.staged, build.ctx), []);
    assert.deepEqual(missingAnchors(build.staged), []);
    assert.ok(Object.values(build.staged.prescription.tracks).every((t) => t.rx.load === null), 'no history: every weight empty');
    assert.equal(h.fake.requests.length, 0);
  });

  test('apply without --confirm plans no request', async () => {
    const data = expectOk(await h.cli(applyArgs(build.planId, build.runId, build.token)));
    assert.equal(data.dryRun, true);
    assert.deepEqual(data.wouldWrite, []);
    assert.deepEqual(h.state.readJson(data.writePlan).requests, []);
    assert.ok(!h.state.exists(`plans/${build.planId}/plan.json`));
  });

  test('apply --confirm commits version 1 in local-only mode and writes plan.json, plan.md and hevy-entry.md', async () => {
    const data = expectOk(await h.cli(applyArgs(build.planId, build.runId, build.token, '--confirm')));
    assert.equal(data.applied, true);
    assert.equal(data.version, 1);
    assert.equal(data.verification, 'not_written');
    assert.deepEqual(data.writes, []);
    assert.deepEqual([...data.files].sort(), [`plans/${build.planId}/hevy-entry.md`, `plans/${build.planId}/plan.json`, `plans/${build.planId}/plan.md`]);
    plan = h.state.readJson(`plans/${build.planId}/plan.json`);
    assert.equal(plan.hevy.mode, 'local-only');
    assert.equal(plan.hevy.folderId, null);
    assert.deepEqual(plan.hevy.bindings, {});
    assert.equal(plan.header.verification, 'not_written');
    assert.deepEqual(plan.prescription, build.staged.prescription);
    assert.equal(h.fake.requests.length, 0, 'zero requests in local-only mode');
  });

  test('the stored generated notes are the design\'s, so a later recalculation can tell the user\'s edits apart (10.5)', () => {
    for (const session of plan.prescription.sessions) {
      const body = expectedRoutineBody(plan, session.key, build.ctx, { folderId: null, draftLoads: build.runFolder.draftLoads }).routine;
      const pushed = plan.runtime.pushed[session.key];
      assert.deepEqual(pushed.verification, { status: 'unknown', fields: [], routineNote: 'not_readable', at: pushed.verification.at });
      assert.equal(pushed.routineNote, body.notes);
      session.slots.forEach((slot, i) => {
        assert.equal(Object.values(pushed.generatedLines[slot.key]).join('\n'), body.exercises[i].notes, slot.key);
      });
    }
  });

  test('hevy-entry.md gives the folder, each routine and exercise by exact title in order, set rows, rests, pairs and every note to paste', () => {
    const text = h.state.readText(`plans/${build.planId}/hevy-entry.md`);
    assert.ok(text.includes(plan.name));
    let at = 0;
    for (const session of plan.prescription.sessions) {
      const body = expectedRoutineBody(plan, session.key, build.ctx, { folderId: null, draftLoads: build.runFolder.draftLoads }).routine;
      at = lineEndingWith(text, at, session.title);
      assert.ok(at !== -1, `${session.title} is listed, after the routine before it`);
      const next = plan.prescription.sessions[plan.prescription.sessions.indexOf(session) + 1];
      const end = next ? lineEndingWith(text, at, next.title) : text.length;
      const section = text.slice(at, end);
      assert.ok(section.includes(body.notes), `${session.title}: the routine note to paste`);
      let pos = 0;
      session.slots.forEach((slot, i) => {
        const title = resolvedTemplate(build.ctx.entries.get(slot.entryId), build.ctx).title;
        const exercise = body.exercises[i];
        const noteAt = section.indexOf(exercise.notes, pos);
        assert.ok(noteAt !== -1, `${slot.key}: its note exactly as it would be written to Hevy, in session order`);
        const start = section.lastIndexOf(title, noteAt);
        assert.ok(start >= pos, `${slot.key}: ${title} heads its entry, after the exercise before it`);
        const chunk = section.slice(start, noteAt);
        if (exercise.rest_seconds > 0) assert.ok(chunk.includes(formatRest(exercise.rest_seconds)), `${slot.key}: rest timer`);
        const range = exercise.sets[0].rep_range;
        if (range) assert.ok(chunk.includes(range.start === range.end ? `${range.start}` : `${range.start}-${range.end}`), `${slot.key}: rep range`);
        if (exercise.sets[0].weight_kg === null && build.ctx.entries.get(slot.entryId).hevy.type === 'weight_reps') assert.ok(chunk.includes('empty'), `${slot.key}: an empty weight`);
        if (slot.supersetGroup !== null) {
          const partner = session.slots.find((s) => s !== slot && s.supersetGroup === slot.supersetGroup);
          assert.ok(chunk.includes(resolvedTemplate(build.ctx.entries.get(partner.entryId), build.ctx).title), `${slot.key}: superset partner`);
        }
        pos = noteAt + exercise.notes.length;
      });
    }
  });

  test('plan-show and plans-list report the plan as local only, not written to Hevy', async () => {
    const show = expectOk(await h.cli(['plan-show', '--plan', build.planId, '--handover']));
    assert.equal(show.mode, 'local-only');
    assert.equal(show.verification.status, 'not_written');
    const list = expectOk(await h.cli(['plans-list']));
    assert.deepEqual(list.plans.map((p) => [p.planId, p.mode, p.verification]), [[build.planId, 'local-only', 'not_written']]);
    assert.equal(h.fake.requests.length, 0);
  });
});
