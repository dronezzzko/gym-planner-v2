// build-plan for a kilogram lifter with a rich, irregular history (the `user-kg` seed: RPE on some sets, a 66-day
// break, edited and deleted workouts, own routines in My Routines and an older planner folder; fixture README):
// starting weights come from the history, the week-one calibration lines of 10.1 appear where STR K3 asks for them
// (loaded, reps-only and hold exercises alike), the account's own folders raise no name clash, and the requests sent
// are the design's.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { loadSeed } from '../fake-hevy/server.mjs';
import {
  accountObjects,
  applyArgs,
  cToKg,
  expectOk,
  expectedBuildRequests,
  makeProfile,
  openBuild,
  prescriptionProblems,
  readRepoJson,
  requestsSince,
  stageBuild,
  summaryMismatches,
  writesOf,
} from './build-harness.test.mjs';

describe('build-plan for a kg lifter with history: intermediate, upper/lower 4x', { concurrency: false }, () => {
  let h;
  let build;
  let seedFolders;

  before(async () => {
    h = await openBuild({ seed: 'user-kg', label: 'e2e-build-history-kg' });
    seedFolders = loadSeed('user-kg').folders.map((f) => f.title);
    build = await stageBuild(h, makeProfile('intermediateUpperLowerKg'), { catalog: loadSeed('user-kg').templates });
  });
  after(async () => {
    await h?.close();
  });

  test('the history is read first and its folders do not clash with the new plan name', () => {
    assert.equal(build.steps['history-sync'].complete, true);
    assert.ok(build.steps['history-sync'].workouts > 0);
    assert.ok(build.steps.summary.workouts.total > 0);
    assert.deepEqual(build.previewData.questions, []);
    assert.ok(!seedFolders.includes(build.staged.name));
    assert.deepEqual(build.previewData.writes[0], { op: 'POST', kind: 'folder', title: 'Upper Lower 4x', permanent: true });
  });

  test('starting weights come from the history, on their grids, with week-one calibration where confidence is below high', () => {
    assert.deepEqual(prescriptionProblems(build.staged, build.ctx), []);
    const tracks = Object.values(build.staged.prescription.tracks);
    const loaded = tracks.filter((t) => t.rx.load !== null);
    assert.ok(loaded.length >= 3, `${loaded.length} loads from history`);
    const fromHistory = build.steps.generate.loads.filter((l) => l.value !== null);
    // Every load in the user's unit, as 5.3 shows it: "62.5 kg", "20 kg per dumbbell", "35 kg assistance", "10 kg added".
    assert.ok(fromHistory.every((l) => l.basis !== 'no_history' && / kg( per dumbbell| assistance| added)?$/.test(l.value)), JSON.stringify(fromHistory.map((l) => l.value)));
    for (const t of loaded) {
      if (t.confidence !== 'high') {
        const load = build.runFolder.draftLoads.find((l) => l.trackId === t.trackId);
        assert.equal(load.instruction?.kind, 'calibrate', `${t.trackId}: confidence ${t.confidence} gives a calibration instruction (STR K3)`);
      }
    }
  });

  test('each starting weight from the history names the set it rests on and the sessions behind it (R-07-128)', () => {
    const sourced = build.steps.generate.loads.filter((l) => ['own_history', 'variant', 'related', 'reported'].includes(l.basis));
    assert.ok(sourced.length >= 3, `${sourced.length} loads rest on sets`);
    for (const l of sourced) {
      const on = l.basedOn;
      assert.ok(on && typeof on === 'object', `${l.slot}: basedOn ${JSON.stringify(l)}`);
      assert.match(on.set?.date ?? '', /^\d{4}-\d{2}-\d{2}$/, `${l.slot}: the set's day`);
      assert.ok(typeof on.set.load === 'string' || Number.isInteger(on.set.reps) || Number.isFinite(on.set.seconds), `${l.slot}: what the set was ${JSON.stringify(on.set)}`);
      if (typeof on.set.load === 'string') assert.match(on.set.load, / kg( added| assistance)?$/, `${l.slot}: the set's load in the account's unit`);
      if (l.basis === 'variant' || l.basis === 'related') assert.ok(typeof on.lift === 'string' && on.lift !== '', `${l.slot}: the lift it came from`);
      else assert.equal(on.lift, undefined, `${l.slot}: its own sets name no other lift`);
    }
    for (const l of build.steps.generate.loads.filter((x) => x.basis === 'no_history')) assert.equal(l.basedOn, undefined, `${l.slot}: nothing behind it`);
  });

  test('the plan summary shows each exercise as it is saved', () => {
    assert.deepEqual(summaryMismatches(build.steps.generate, build.staged), []);
  });

  test('apply without --confirm plans, and apply --confirm sends, exactly the design\'s requests', async () => {
    const dry = expectOk(await h.cli(applyArgs(build.planId, build.runId, build.token)));
    const planned = h.state.readJson(dry.writePlan).requests;
    assert.deepEqual(planned, expectedBuildRequests(build.staged, build.ctx, { draftLoads: build.runFolder.draftLoads }));
    const calibrating = planned.slice(1).flatMap((r) => r.body.routine.exercises).filter((e) => e.notes.includes('PROGRESS: week 1'));
    assert.ok(calibrating.length > 0, 'week-one calibration lines (10.1)');
    const mark = h.fake.requests.length;
    const data = expectOk(await h.cli(applyArgs(build.planId, build.runId, build.token, '--confirm')));
    assert.equal(data.verification, 'verified');
    const folder = accountObjects(h.fake).folders.find((f) => f.title === 'Upper Lower 4x');
    const expected = expectedBuildRequests(build.staged, build.ctx, { folderId: folder.id, draftLoads: build.runFolder.draftLoads });
    assert.deepEqual(writesOf(requestsSince(h.fake, mark)), expected);
    const bench = Object.values(build.staged.prescription.tracks).find((t) => t.entryId === 'barbell_bench_press' && t.rx.load !== null);
    if (bench) {
      const sets = expected.slice(1).flatMap((r) => r.body.routine.exercises).find((e) => e.exercise_template_id === bench.templateId).sets;
      assert.equal(sets.find((s) => s.type === 'normal').weight_kg, cToKg(bench.rx.load, 'kg'));
    }
    const show = expectOk(await h.cli(['plan-show', '--plan', build.planId, '--handover']));
    const threshold = readRepoJson('data/rules.json').parameters['history.prefill'].value.rpeLoggedShare;
    assert.ok(show.rpe.share > 0 && show.rpe.share < 1, `some sets carry RPE (share ${show.rpe.share})`);
    assert.equal(show.rpe.suggestTracking, show.rpe.share < threshold, 'R-07-180: suggest RPE tracking only below the logged share');
    const account = accountObjects(h.fake);
    assert.deepEqual(account.folders.map((f) => f.title).filter((t) => t !== 'Upper Lower 4x').sort(), [...seedFolders].sort(), 'the account\'s own folders are untouched');
  });
});
