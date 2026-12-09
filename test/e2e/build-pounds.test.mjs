// build-plan for a pounds user with history (DESIGN 8.4, STR J2 to J6, 13.3 persona P4's load rules, 11.3 step 6):
// starting weights come from the user's pound history, every load is a whole-pound grid value stored as
// lb / 2.20462 unrounded so Hevy shows the exact pound value, the notes speak pounds, and warm-up ramp sets are written
// into the routines (8.5). When the first generation needs a decision, the skill's loop takes the recommended priced
// option into the profile and runs plan-generate again.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { loadSeed } from '../fake-hevy/server.mjs';
import {
  EXPECTED,
  accountObjects,
  applyArgs,
  cToKg,
  expectOk,
  expectedBuildRequests,
  makeProfile,
  oracleContext,
  openBuild,
  prescriptionProblems,
  preview,
  readAndGenerate,
  requestsSince,
  summaryMismatches,
  writesOf,
} from './build-harness.test.mjs';

const LB = EXPECTED.lbPerKg.value;

describe('build-plan for a pounds user: intermediate, upper/lower 4x, history in pounds, warm-up sets', { concurrency: false }, () => {
  let h;
  let steps;
  let profile;
  let planId;
  let summary;
  let p;
  let ctx;
  let writePlan;

  before(async () => {
    h = await openBuild({ seed: 'user-lbs', label: 'e2e-build-pounds' });
    profile = makeProfile('intermediateUpperLowerLb', { warmupSets: true });
  });
  after(async () => {
    await h?.close();
  });

  test('connect reads the pound account and history-sync the ten synthetic workouts', async () => {
    steps = await readAndGenerate(h, profile);
    assert.deepEqual(steps.connect.account, { weightUnit: 'lbs', distanceUnit: 'miles', isPro: true });
    assert.equal(steps['history-sync'].workouts, 10);
    assert.equal(steps.summary.workouts.total, 10);
    assert.equal(steps.summary.units.account, 'lb');
    planId = steps.planNew.planId;
    assert.equal(planId, 'upper-lower-4x');
  });

  test('a needsDecision result is settled the way the skill does: the recommended option written into the profile, then plan-generate again', async () => {
    summary = steps.generate;
    if (summary.status === 'needsDecision') {
      const option = summary.options.find((o) => o.recommended);
      assert.ok(option, 'a decision comes with a recommended priced option (GEN 2.12)');
      assert.equal(option.status, 'ok');
      Object.assign(profile, option.change);
      h.state.writeInbox('profile.json', profile);
      summary = expectOk(await h.cli(['plan-generate', '--plan', planId, '--profile', 'plans/_inbox/profile.json']));
    }
    assert.equal(summary.status, 'ok');
    assert.deepEqual(summary.validation, { passed: true, blocking: [] });
    assert.deepEqual(summary.sessions.map((s) => s.title), ['A - Upper', 'B - Lower', 'C - Upper', 'D - Lower']);
    const fromHistory = summary.loads.filter((l) => l.value !== null);
    assert.ok(fromHistory.length > 0, 'starting weights from the pound history');
    for (const l of fromHistory) {
      assert.notEqual(l.basis, 'no_history', `${l.slot}: a load has a basis`);
      assert.match(l.value, / lb( per dumbbell)?$/, `${l.slot}: shown in pounds (${l.value})`);
    }
  });

  test('the staged plan keeps every load a whole-pound value on its grid', async () => {
    p = await preview(h, planId);
    assert.ok(p.data.token);
    assert.equal(p.data.kind, 'create');
    ctx = oracleContext({ profile: p.staged.profile, catalog: loadSeed('user-lbs').templates });
    assert.deepEqual(prescriptionProblems(p.staged, ctx), []);
    const loaded = Object.values(p.staged.prescription.tracks).filter((t) => t.rx.load !== null);
    assert.ok(loaded.length > 0);
    for (const t of loaded) {
      if (t.unit !== 'lb') {
        assert.equal(t.entryId, 'kettlebell_swing', `${t.trackId}: only the swing is logged in kilograms (fixture README)`);
        continue;
      }
      assert.equal(t.rx.load % 100, 0, `${t.trackId}: ${t.rx.load / 100} lb is a whole pound`);
    }
    assert.ok(p.staged.prescription.sessions.some((s) => s.slots.some((slot) => slot.warmups.length > 0)), 'ramp sets are written into the routines');
  });

  test('the plan summary the skill explains shows the widened ranges the routines get (5.3, 8.16 step 2)', () => {
    assert.deepEqual(summaryMismatches(summary, p.staged), []);
  });

  test('apply without --confirm plans exactly the design\'s bodies: pounds stored unrounded, warm-ups typed warmup with {n, n}', async () => {
    const data = expectOk(await h.cli(applyArgs(planId, p.data.runId, p.data.token)));
    writePlan = h.state.readJson(data.writePlan);
    assert.deepEqual(writePlan.requests, expectedBuildRequests(p.staged, ctx, { draftLoads: p.folder.draftLoads }));
    for (const request of writePlan.requests.slice(1)) {
      assert.ok(request.body.routine.notes.includes('ramp sets are in the routine'), 'the routine note says the ramp sets are written in (10.3)');
      for (const e of request.body.routine.exercises) {
        for (const set of e.sets) {
          if (set.weight_kg === null) continue;
          const pounds = Math.round(set.weight_kg * LB * 100) / 100;
          const track = Object.values(p.staged.prescription.tracks).find((t) => t.templateId === e.exercise_template_id);
          if (track.unit === 'lb') assert.equal(pounds, Math.round(pounds), `${e.exercise_template_id}: Hevy shows ${pounds} lb`);
        }
        assert.ok(!/\d kg\b/.test(e.notes) || e.exercise_template_id === ctx.entries.get('kettlebell_swing')?.hevy.templateId, `${e.exercise_template_id}: steps in pounds: ${e.notes}`);
        const warmups = e.sets.filter((s) => s.type === 'warmup');
        const first = e.sets.findIndex((s) => s.type === 'normal');
        assert.ok(warmups.every((s, i) => e.sets[i] === s && s.rep_range.start === s.rep_range.end), 'ramp sets come first, each {n, n}');
        assert.ok(warmups.every((s) => s.weight_kg === null || s.weight_kg < e.sets[first].weight_kg), 'a ramp set is lighter than the working set');
      }
    }
  });

  test('apply --confirm sends those requests with the folder id filled, and plan-show speaks pounds', async () => {
    const mark = h.fake.requests.length;
    const data = expectOk(await h.cli(applyArgs(planId, p.data.runId, p.data.token, '--confirm')));
    assert.equal(data.verification, 'verified');
    const folder = accountObjects(h.fake).folders.find((f) => f.title === 'Upper Lower 4x');
    assert.deepEqual(writesOf(requestsSince(h.fake, mark)), expectedBuildRequests(p.staged, ctx, { folderId: folder.id, draftLoads: p.folder.draftLoads }));
    const show = expectOk(await h.cli(['plan-show', '--plan', planId]));
    const shown = show.sessions.flatMap((s) => s.exercises).filter((e) => e.load !== null);
    assert.ok(shown.length > 0);
    for (const e of shown) {
      const track = p.staged.prescription.tracks[e.trackId];
      const value = `${track.rx.load / 100} ${track.unit}`;
      assert.ok(e.load === value || e.load === `${value} per dumbbell`, `${e.slot}: plan-show gives ${e.load}, the track holds ${value}`);
    }
    const bench = Object.values(p.staged.prescription.tracks).find((t) => t.entryId === 'barbell_bench_press');
    if (bench?.rx.load) {
      const sent = writesOf(requestsSince(h.fake, mark)).flatMap((r) => r.body.routine?.exercises ?? []).find((e) => e.exercise_template_id === bench.templateId);
      assert.equal(sent.sets.find((s) => s.type === 'normal').weight_kg, cToKg(bench.rx.load, 'lb'));
    }
  });
});
