// A rebuild keeps a continuing track's week one ([PRO 2.21]; DESIGN.md 4.12 and 4.17 `draftLoads`, 8.16, 10.1;
// [STR K3]; routed follow-up of the Stage 7 suite fix), end to end through the real CLI (synthetic profile, D-010;
// nothing reaches the real Hevy, BUILD-RULES 1: Hevy mode runs against the local fake).
//
// A rebuild (`plan-new --on-clash replace`, then plan-preview) keeps every track that continues unchanged with its
// progression state, its load and its week one (`weekOne`, which decide removes at the track's first exposure). The
// draft it was generated from knows nothing of that state: with the known lifts cleared its goblet squat has no
// starting load, so the draft's week-one instruction for it is "find your working weight". The preview renders,
// validates and records the notes from the staged plan's own tracks, so a continuing load keeps its own week one (a
// calibration while it is still untested, none once it is) and never gets the find-a-weight instruction ("Start light:
// find a weight for about N reps"), which would tell the lifter to start over at a weight the plan already holds.
//
// The scenario: a home gym with dumbbells in 2.5 kg steps and a known goblet squat, so the goblet squat starts with a
// weight and its week-one calibration ([STR K3] `calibrate`); the rebuild clears the known lifts. Locally only, the
// rebuild keeps the calibration; after a knee ache at a check-in re-fits the goblet squat lighter, which ends its
// calibration, the rebuild keeps that load with no week one (the routed observation). In Hevy mode the rebuild's PUT
// bodies carry the continuing goblet squat's note unchanged. The same rule covers the first Hevy save of a plan kept
// locally only, whose draft no longer describes it after a check-in: an untested bench press keeps its calibration.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createFakeClock, startFakeHevy } from '../fake-hevy/server.mjs';
import { runCli } from '../helpers/run-cli.mjs';
import { REPO_ROOT, makeTempState } from '../helpers/temp-state.mjs';
import { databaseTemplates } from '../personas/driver/run.mjs';
import { BUILD_START, HOUR_MS, applyArgs, expectOk, makeProfile, openBuild, preview, readAndGenerate, requestsSince, writesOf } from './build-harness.test.mjs';

const DAY_MS = 24 * HOUR_MS;
const MAX_ROUNDS = 6;
const PROGRESSION_QUESTIONS = new Set(['TICKED_DEFAULTS', 'PROBABLE_TYPO', 'FIND_WORKING_WEIGHT']);
const KNEE = { region: 'knee', severity: 'mild', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false, description: 'Aches after deep bends', professionalAdvice: null };
const GOBLET = 'goblet_squat';
const BENCH = 'dumbbell_bench_press';
const HOME_GYM = {
  experience: { stated: 'intermediate', confirmed: 'intermediate', returning: false },
  supersets: 'no',
  equipment: {
    location: 'home_gym', items: ['dumbbells', 'adjustable_bench', 'pull_up_bar'], confirmed: [], exclude: [],
    grids: { dumbbell: { unit: 'kg', min: 2.5, step: 2.5, max: 30 } }, dumbbellConvention: 'per_dumbbell', gymChanged: false,
  },
  sessionCapMin: 45,
  exercisesPerSession: 'auto',
  bodyweight: { kg: 72, source: 'interview', date: '2026-11-23' },
  knownLifts: [{ entryId: GOBLET, weightKg: 16, reps: 10, rpe: 7, date: '2026-11-16' }],
  preferences: { loved: [], disliked: [], mustInclude: [GOBLET], mustExclude: [], notes: '' },
};
/** The find-your-working-weight extra of a DO line, long and short (`extra.findWeight*`, 10.1). */
const FIND_WEIGHT = /find a weight/i;

const activeSessions = (plan) => plan.prescription.sessions.filter((s) => s.status === 'active');

/**
 * `openBuild` on a fake whose catalog lists every built-in template the database maps (the persona driver's
 * `databaseTemplates`): a plan built locally only draws on the whole database, and its first Hevy save resolves each
 * exercise against the account's catalog.
 */
async function openWithDatabaseCatalog(label) {
  const fake = await startFakeHevy({ seed: 'empty', clock: createFakeClock(BUILD_START), extraTemplates: databaseTemplates(REPO_ROOT) });
  const state = makeTempState({ label });
  const cli = (args) => runCli(args, { state, fake, key: fake.key, env: { GYM_PLANNER_NOW: fake.control.clock.now() } });
  return {
    fake,
    state,
    cli,
    async close() {
      state.cleanup();
      await fake.close();
    },
  };
}

/** Accepts each open decision as build-plan records it (5.3 `decision`), then plan-generate again until it is ok. */
async function generated(h, planId, profile) {
  let data = expectOk(await h.cli(['plan-generate', '--plan', planId]));
  for (let round = 0; data.status === 'needsDecision' && round < MAX_ROUNDS; round += 1) {
    const open = data.findings.filter((f) => f.severity === 'decision' && !f.accepted);
    assert.ok(open.length > 0 && open.every((f) => f.decision), `plan-generate needs a decision no finding records: ${JSON.stringify(data.findings)}`);
    profile.acceptedDecisions = [...profile.acceptedDecisions, ...open.map((f) => f.decision)];
    h.state.writeInbox('profile.json', profile);
    data = expectOk(await h.cli(['plan-generate', '--plan', planId, '--profile', 'plans/_inbox/profile.json']));
  }
  assert.equal(data.status, 'ok', JSON.stringify(data.validation));
  return data;
}

/** The committed plan's profile with the known lifts cleared, staged as a rebuild in place and generated. */
async function rebuildWithoutKnownLifts(h, planId) {
  const profile = expectOk(await h.cli(['plan-show', '--plan', planId, '--profile'])).profile;
  profile.knownLifts = [];
  h.state.writeInbox('profile.json', profile);
  expectOk(await h.cli(['plan-new', '--profile', 'plans/_inbox/profile.json', '--on-clash', 'replace']));
  await generated(h, planId, profile);
}

/** An exercise's slot (with its session key) and track in a plan. */
function exerciseOf(plan, entryId) {
  const slot = activeSessions(plan).flatMap((s) => s.slots.map((x) => ({ ...x, session: s.key }))).find((x) => x.entryId === entryId);
  assert.ok(slot, `the plan holds the must-include ${entryId}`);
  return { slot, track: plan.prescription.tracks[slot.trackId] };
}

/** The goblet squat's slot (with its session key) and track in a plan. */
const gobletOf = (plan) => exerciseOf(plan, GOBLET);

/** The goblet squat's draft track and its week-one instruction in the draft plan-generate wrote. */
function draftGoblet(h, planId) {
  const draft = h.state.readJson(`plans/${planId}/draft/draft.json`);
  const { slot, track } = gobletOf(draft);
  return { track, instruction: draft.draft.loads.find((l) => l.slot === slot.key)?.instruction ?? null };
}

/** Every generated line of a local-only run folder's staged sessions (`manual[<session>].pushed.generatedLines`). */
function stagedLines(folder) {
  return Object.entries(folder.manual ?? {}).flatMap(([session, m]) => Object.entries(m.pushed?.generatedLines ?? {})
    .flatMap(([slot, lines]) => Object.entries(lines).map(([label, line]) => ({ session, slot, label, line }))));
}

/** The goblet squat's generated lines of a local-only run folder, by label. */
function gobletLines(folder) {
  const { slot } = gobletOf(folder.staged);
  return Object.fromEntries(stagedLines(folder).filter((l) => l.slot === slot.key).map((l) => [l.label, l.line]));
}

/**
 * A local-only check-in that reports a mild knee ache (recalc-sync, then recalc-preview with each recommended answer
 * and proposal accepted), applied; returns the committed plan.
 */
async function kneeRecalc(h, planId) {
  let sync;
  do sync = expectOk(await h.cli(['recalc-sync', '--plan', planId]));
  while (sync.continue === true);
  const answers = {
    schema: 'answers/1', planId, runId: sync.runId, reconcile: {}, checkin: { recovery: 'good', sessionsFelt: 'about_right' },
    profileChanges: { injuries: { upsert: [KNEE] } }, answers: {}, decisions: {}, freeText: {},
  };
  let recalc;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    for (const p of recalc?.proposals ?? []) if (!Object.hasOwn(answers.decisions, p.id) && p.recommended) answers.decisions[p.id] = { action: 'accept', option: p.recommended };
    h.state.writeInbox('answers.json', answers);
    recalc = expectOk(await h.cli(['recalc-preview', '--plan', planId, '--run', sync.runId, '--answers', 'plans/_inbox/answers.json']));
    const open = recalc.questions.filter((q) => !Object.hasOwn(answers.answers, q.id) && !Object.hasOwn(answers.reconcile, q.id));
    const undecided = recalc.proposals.filter((p) => !Object.hasOwn(answers.decisions, p.id) && p.recommended);
    if (open.length === 0 && undecided.length === 0) break;
    for (const q of open) (PROGRESSION_QUESTIONS.has(q.kind) ? answers.answers : answers.reconcile)[q.id] = q.recommended ?? q.options[0].id;
  }
  assert.equal(recalc.mode, 'local-only');
  assert.ok(recalc.token, `recalc-preview gave no token: ${JSON.stringify(recalc.questions).slice(0, 800)}`);
  expectOk(await h.cli(applyArgs(planId, sync.runId, recalc.token, '--confirm')));
  return h.state.readJson(`plans/${planId}/plan.json`);
}

/**
 * What a rebuild of a continuing goblet squat records and renders: its track and load continue, the run's week-one
 * instruction for its slot is the continuing track's own (`weekOne`, or none), never the draft's find-your-weight one,
 * and every slot's instruction is its staged track's.
 */
function assertKeepsWeekOne(folder, before, where) {
  const was = gobletOf(before);
  const now = gobletOf(folder.staged);
  assert.equal(now.track.trackId, was.track.trackId, `${where}: the goblet squat continues its track`);
  assert.equal(now.track.rx.load, was.track.rx.load, `${where}: the goblet squat keeps its load`);
  assert.deepEqual(now.track.weekOne ?? null, was.track.weekOne ?? null, `${where}: the goblet squat keeps its own week one`);
  const recorded = folder.draftLoads.find((l) => l.slot === now.slot.key);
  assert.ok(recorded, `${where}: the run records the goblet squat's slot in draftLoads`);
  assert.equal(recorded.trackId, now.track.trackId, `${where}: the recorded slot names the continuing track`);
  assert.equal(recorded.load, now.track.rx.load, `${where}: the recorded load is the continuing load`);
  assert.deepEqual(recorded.instruction, was.track.weekOne ?? null, `${where}: the run's week-one instruction is the continuing track's own`);
  assert.notEqual(recorded.instruction?.kind, 'find_working_weight', `${where}: a continuing load never gets the find-your-weight instruction`);
  for (const l of folder.draftLoads) {
    const slot = activeSessions(folder.staged).flatMap((s) => s.slots).find((x) => x.key === l.slot);
    assert.ok(slot, `${where}: ${l.slot} is a slot of the staged plan`);
    assert.equal(l.trackId, slot.trackId, `${where}: ${l.slot}'s recorded track is its staged track`);
    assert.deepEqual(l.instruction, folder.staged.prescription.tracks[slot.trackId].weekOne ?? null, `${where}: ${l.slot}'s instruction is its staged track's week one`);
  }
}

/** A plan built and saved locally only (by default from the home-gym profile with the known goblet squat); returns the head. */
async function localPlan(h, profile = makeProfile('beginnerFullBodyKg', HOME_GYM)) {
  expectOk(await h.cli(['doctor']));
  expectOk(await h.cli(['history-summary']));
  h.state.writeInbox('profile.json', profile);
  const planId = expectOk(await h.cli(['plan-new', '--profile', 'plans/_inbox/profile.json'])).planId;
  await generated(h, planId, profile);
  const build = await preview(h, planId, ['--local-only']);
  assert.ok(build.data.token, JSON.stringify(build.data).slice(0, 800));
  expectOk(await h.cli(applyArgs(planId, build.data.runId, build.data.token, '--confirm')));
  h.fake.control.clock.advance(DAY_MS);
  return h.state.readJson(`plans/${planId}/plan.json`);
}

describe('a local-only rebuild keeps a continuing load\'s week one and never asks to find its weight', () => {
  test('an untested load keeps its calibration: the rebuild renders the head\'s lines, not "find a weight"', async () => {
    const h = await openBuild({ label: 'e2e-build-rebuild-week-one-calibrating', withKey: false });
    try {
      const v1 = await localPlan(h);
      const planId = v1.planId;
      const { slot, track } = gobletOf(v1);
      assert.notEqual(track.rx.load, null, 'the known lift gives the goblet squat a starting weight');
      assert.equal(track.weekOne?.kind, 'calibrate', 'a starting weight from a known lift is calibrated in week one');
      const headLines = v1.runtime.pushed[slot.session].generatedLines[slot.key];
      assert.doesNotMatch(headLines.DO, FIND_WEIGHT);

      await rebuildWithoutKnownLifts(h, planId);
      const draft = draftGoblet(h, planId);
      assert.equal(draft.track.rx.load, null, 'without the known lift the draft has no starting weight for the goblet squat');
      assert.equal(draft.instruction?.kind, 'find_working_weight', 'so the draft tells the lifter to find the weight');

      const rebuild = await preview(h, planId, ['--local-only']);
      assert.equal(rebuild.data.kind, 'replace');
      assert.ok(rebuild.data.token, JSON.stringify(rebuild.data).slice(0, 800));
      const lines = gobletLines(rebuild.folder);
      assert.doesNotMatch(lines.DO, FIND_WEIGHT, `the continuing load is not found again: ${lines.DO}`);
      assert.equal(lines.DO, headLines.DO, 'the DO line is the head\'s: same load, sets and reps');
      assert.equal(lines.PROGRESS, headLines.PROGRESS, 'the PROGRESS line keeps the week-one calibration');
      assertKeepsWeekOne(rebuild.folder, v1, 'plan-preview --local-only');

      expectOk(await h.cli(applyArgs(planId, rebuild.data.runId, rebuild.data.token, '--confirm')));
      const v2 = h.state.readJson(`plans/${planId}/plan.json`);
      assert.equal(v2.header.version, 2);
      assert.equal(v2.header.source, 'rebuild');
      assert.notEqual(v2.validation, null, 'apply re-validated the rebuild with the recorded week-one instructions');
      const now = gobletOf(v2);
      assert.deepEqual(v2.runtime.pushed[now.slot.session].generatedLines[now.slot.key], headLines, 'plan.json stores the goblet squat\'s lines unchanged');
      assert.deepEqual(now.track.weekOne, track.weekOne, 'the committed rebuild keeps the calibration for the next run');
      assert.equal(h.fake.requests.length, 0, 'zero requests in local-only mode');
    } finally {
      await h.close();
    }
  });

  test('a load whose calibration ended has no week one: the rebuild keeps it without "find a weight"', async () => {
    const h = await openBuild({ label: 'e2e-build-rebuild-week-one-refit', withKey: false });
    try {
      const v1 = await localPlan(h);
      const planId = v1.planId;
      const v2 = await kneeRecalc(h, planId);
      const refit = gobletOf(v2);
      assert.ok(refit.track.rx.load < gobletOf(v1).track.rx.load, 'the knee re-fit lowers the goblet squat');
      assert.equal(refit.track.weekOne ?? null, null, 'a re-fit load ends the week-one calibration');
      const headLines = v2.runtime.pushed[refit.slot.session].generatedLines[refit.slot.key];
      assert.doesNotMatch(headLines.DO, FIND_WEIGHT);

      h.fake.control.clock.advance(DAY_MS);
      await rebuildWithoutKnownLifts(h, planId);
      assert.equal(draftGoblet(h, planId).instruction?.kind, 'find_working_weight', 'the draft knows no weight for the goblet squat');
      const rebuild = await preview(h, planId, ['--local-only']);
      assert.equal(rebuild.data.kind, 'replace');
      assert.ok(rebuild.data.token, JSON.stringify(rebuild.data).slice(0, 800));
      const lines = gobletLines(rebuild.folder);
      assert.doesNotMatch(lines.DO, FIND_WEIGHT, `the continuing load is not found again: ${lines.DO}`);
      assert.equal(lines.DO, headLines.DO, 'the DO line is the head\'s: same load, sets and reps');
      assert.equal(lines.PROGRESS, headLines.PROGRESS, 'the PROGRESS line names the next weight, as the head\'s does');
      assertKeepsWeekOne(rebuild.folder, v2, 'plan-preview --local-only');

      expectOk(await h.cli(applyArgs(planId, rebuild.data.runId, rebuild.data.token, '--confirm')));
      const v3 = h.state.readJson(`plans/${planId}/plan.json`);
      assert.equal(v3.header.version, 3);
      const now = gobletOf(v3);
      assert.deepEqual(v3.runtime.pushed[now.slot.session].generatedLines[now.slot.key], headLines, 'plan.json stores the goblet squat\'s lines unchanged');
      assert.equal(h.fake.requests.length, 0, 'zero requests in local-only mode');
    } finally {
      await h.close();
    }
  });
});

describe('a rebuild saved in Hevy keeps a continuing load\'s note and never asks to find its weight', () => {
  test('the goblet squat\'s routine note is sent as the head wrote it, and apply sends what the preview checked', async () => {
    const h = await openBuild({ label: 'e2e-build-rebuild-week-one-hevy' });
    try {
      const profile = makeProfile('beginnerFullBodyKg', HOME_GYM);
      const b = { planId: (await readAndGenerate(h, profile)).planNew.planId };
      await generated(h, b.planId, profile);
      const build = await preview(h, b.planId);
      assert.ok(build.data.token, JSON.stringify(build.data).slice(0, 800));
      expectOk(await h.cli(applyArgs(b.planId, build.data.runId, build.data.token, '--confirm')));
      const v1 = h.state.readJson(`plans/${b.planId}/plan.json`);
      const { slot, track } = gobletOf(v1);
      assert.notEqual(track.rx.load, null, 'the known lift gives the goblet squat a starting weight');
      assert.equal(track.weekOne?.kind, 'calibrate');
      const routineId = v1.hevy.bindings[slot.session].routineId;
      const index = v1.prescription.sessions.find((s) => s.key === slot.session).slots.filter((s) => s.managed).findIndex((s) => s.key === slot.key);
      const sent = h.fake.control.snapshot().routines.find((r) => r.id === routineId).exercises[index].notes;
      assert.doesNotMatch(sent, FIND_WEIGHT);

      h.fake.control.clock.advance(DAY_MS);
      await rebuildWithoutKnownLifts(h, b.planId);
      assert.equal(draftGoblet(h, b.planId).instruction?.kind, 'find_working_weight');
      const p = await preview(h, b.planId);
      assert.equal(p.data.kind, 'replace');
      assert.ok(p.data.token, JSON.stringify(p.data).slice(0, 800));
      const put = p.folder.requests.find((r) => r.method === 'PUT' && r.routineId === routineId);
      assert.ok(put, 'the rebuild updates the goblet squat\'s routine in place');
      const note = put.body.routine.exercises[index].notes;
      assert.doesNotMatch(note, FIND_WEIGHT, `the continuing load is not found again: ${note}`);
      assert.equal(note, sent, 'the note is the one the head sent');
      const changed = p.data.notes.filter((n) => n.slot === slot.key);
      assert.deepEqual(changed, [], `the preview lists no note change for the continuing goblet squat: ${JSON.stringify(changed)}`);
      assertKeepsWeekOne(p.folder, v1, 'plan-preview');

      const mark = h.fake.requests.length;
      expectOk(await h.cli(applyArgs(b.planId, p.data.runId, p.data.token, '--confirm')));
      const puts = writesOf(requestsSince(h.fake, mark));
      const staged = p.folder.requests.map((r) => ({ method: r.method, path: r.path.replace('{id}', r.routineId), body: r.body }));
      assert.deepEqual(puts, staged, 'apply re-validates with the recorded week-one instructions and sends what the preview checked');
      const after = h.fake.control.snapshot().routines.find((r) => r.id === routineId);
      assert.equal(after.exercises[index].notes, sent, 'the routine keeps the goblet squat\'s note');
      const v2 = h.state.readJson(`plans/${b.planId}/plan.json`);
      assert.equal(v2.header.version, 2);
      assert.deepEqual(gobletOf(v2).track.weekOne, track.weekOne, 'the committed rebuild keeps the calibration for the next run');
    } finally {
      await h.close();
    }
  });
});

describe('the first Hevy save of a local-only plan renders each exercise\'s week one from the plan, not an older draft', () => {
  test('a calibration the local plan still holds is sent with the routine, as the local plan shows it', async () => {
    const h = await openWithDatabaseCatalog('e2e-build-rebuild-week-one-first-save');
    try {
      const { planId } = await localPlan(h, makeProfile('beginnerFullBodyKg', {
        ...HOME_GYM,
        knownLifts: [...HOME_GYM.knownLifts, { entryId: BENCH, weightKg: 20, reps: 10, rpe: 7, date: '2026-11-16' }],
        preferences: { ...HOME_GYM.preferences, mustInclude: [GOBLET, BENCH] },
      }));

      // The check-in changes the plan (the goblet squat's re-fit), so the draft no longer describes it; the bench
      // press, untested, keeps its week-one calibration.
      const local = await kneeRecalc(h, planId);
      const draft = h.state.readJson(`plans/${planId}/draft/draft.json`);
      assert.notDeepEqual(local.prescription, draft.prescription, 'the committed plan has moved on from its draft');
      const bench = exerciseOf(local, BENCH);
      assert.notEqual(bench.track.rx.load, null, 'the known lift gives the bench press a starting weight');
      assert.equal(bench.track.weekOne?.kind, 'calibrate', 'the bench press is still in its week-one calibration');
      const localLines = local.runtime.pushed[bench.slot.session].generatedLines[bench.slot.key];
      assert.match(localLines.PROGRESS, /^PROGRESS: week 1/, 'the local plan\'s note carries the calibration');

      expectOk(await h.cli(['connect']));
      let sync;
      do sync = expectOk(await h.cli(['catalog-sync']));
      while (sync.continue === true);
      const p = await preview(h, planId);
      assert.equal(p.data.kind, 'create');
      assert.equal(p.data.mode, 'hevy');
      assert.ok(p.data.token, JSON.stringify(p.data).slice(0, 800));
      for (const l of p.folder.draftLoads) {
        const slot = activeSessions(p.staged).flatMap((s) => s.slots).find((x) => x.key === l.slot);
        assert.deepEqual(l.instruction, p.staged.prescription.tracks[slot.trackId].weekOne ?? null, `${l.slot}'s instruction is its track's week one`);
      }
      assert.deepEqual(p.folder.draftLoads.find((l) => l.slot === bench.slot.key)?.instruction, bench.track.weekOne, 'the run records the bench press\'s calibration');
      const post = p.folder.requests.find((r) => r.method === 'POST' && r.trackKeys.includes(bench.slot.key));
      assert.ok(post, 'the save creates the bench press\'s routine');
      const note = post.body.routine.exercises[post.trackKeys.indexOf(bench.slot.key)].notes;
      const progress = note.split('\n').find((line) => line.startsWith('PROGRESS: '));
      assert.equal(progress, localLines.PROGRESS, `the routine note keeps the calibration the local plan shows: ${note}`);
      const goblet = gobletOf(p.staged);
      const gobletPost = p.folder.requests.find((r) => r.method === 'POST' && r.trackKeys.includes(goblet.slot.key));
      assert.doesNotMatch(gobletPost.body.routine.exercises[gobletPost.trackKeys.indexOf(goblet.slot.key)].notes, FIND_WEIGHT, 'the re-fit goblet squat is not found again');

      const mark = h.fake.requests.length;
      expectOk(await h.cli(applyArgs(planId, p.data.runId, p.data.token, '--confirm')));
      assert.ok(writesOf(requestsSince(h.fake, mark)).length > 0, 'apply re-validates with the recorded week-one instructions and saves the plan to Hevy');
      const saved = h.state.readJson(`plans/${planId}/plan.json`);
      assert.equal(saved.hevy.mode, 'hevy');
      const routine = h.fake.control.snapshot().routines.find((r) => r.id === saved.hevy.bindings[bench.slot.session].routineId);
      assert.ok(routine.exercises.some((e) => e.notes === note), 'Hevy holds the bench press\'s note with its calibration');
    } finally {
      await h.close();
    }
  });
});
