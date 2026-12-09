// A local-only plan's big step is one the lifter takes alone (Stage 6 finding p7-local-only/final/FR-02; BRIEF §8 the
// PROGRESS line, §10 local-only mode; DESIGN.md 5.2 "Local-only mode", 10.1; progression design [PRO 2.2] `JUMP_TOO_LARGE`,
// 2.7 the down rule), end to end through the real CLI with no API key (synthetic profile, D-010; nothing reaches Hevy,
// BUILD-RULES 1).
//
// recalculate-plan reads no logged sets in a local-only plan, so it never asks about a big step: a PROGRESS line that
// promises "recalculate-plan asks first" ("big step, ask first") is a question that never comes, and its restart could
// sit below the rows the lifter types into Hevy. The line instead restarts at the shown range's floor, the bottom of
// the set rows, with the down rule as the protection: "all sets at 15 -> add 2.5 kg, restart at 8; a big step: under 8
// twice -> step back.".
//
// The scenario is the p7 record's: a home gym with dumbbells in 2.5 kg steps and a known goblet squat, so the goblet
// squat starts with a weight and its week-one calibration; a mild knee ache at the check-in re-fits it to a lighter
// dumbbell, which ends the calibration, so its PROGRESS line now names the next weight, a big step at that load. Then a
// rebuild previewed with --local-only (plan-preview) keeps the goblet squat's progress and renders the same line.
// Since D-091 the lifter is an intermediate: a beginner's goblet squat, which fills the knee anchor, is a main lift on a
// linear track, and a linear step is never a big step (progression design A16), while an intermediate's stays on
// double progression. The lifter declines supersets, so the goblet squat is laid out in straight sets as the
// beginner's was (a beginner pairs compounds only as a push and a pull) and its note has the room for the full line at
// both renders.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { HOUR_MS, applyArgs, expectOk, makeProfile, openBuild } from './build-harness.test.mjs';

const DAY_MS = 24 * HOUR_MS;
const MAX_ROUNDS = 6;
const PROGRESSION_QUESTIONS = new Set(['TICKED_DEFAULTS', 'PROBABLE_TYPO', 'FIND_WORKING_WEIGHT']);
const KNEE = { region: 'knee', severity: 'mild', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false, description: 'Aches after deep bends', professionalAdvice: null };
const GOBLET = 'goblet_squat';
const HOME_GYM = {
  // D-091: an intermediate's goblet squat keeps double progression, where a big step can arise (see above).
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
/** The local big-step line (`progress.coarseLocal` and its short form) and the asking form a local plan must never show. */
const LOCAL_BIG_STEP = /^PROGRESS: all sets at (\d+) -> (.+), restart at (\d+); (?:a big step: under (\d+) twice -> step back|under (\d+) twice -> back)\.$/;
const ASKS_FIRST = /asks? first/;

const activeSessions = (plan) => plan.prescription.sessions.filter((s) => s.status === 'active');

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

/** The goblet squat's slot (with its session key) and track in a plan. */
function gobletOf(plan) {
  const slot = activeSessions(plan).flatMap((s) => s.slots.map((x) => ({ ...x, session: s.key }))).find((x) => x.entryId === GOBLET);
  assert.ok(slot, 'the plan holds the must-include goblet squat');
  return { slot, track: plan.prescription.tracks[slot.trackId] };
}

/** Every generated line of a run folder's staged sessions (`manual[<session>].pushed.generatedLines`), as `{session, slot, label, line}`. */
function stagedLines(folder) {
  return Object.entries(folder.manual ?? {}).flatMap(([session, m]) => Object.entries(m.pushed?.generatedLines ?? {})
    .flatMap(([slot, lines]) => Object.entries(lines).map(([label, line]) => ({ session, slot, label, line }))));
}

/**
 * The goblet squat's PROGRESS line is the local big step: it restarts at the shown range's floor, the bottom of the set
 * rows, says to step back under it twice, and asks nothing; no line of the plan promises a question. Returns the line.
 */
function assertLocalBigStep(lines, plan, where) {
  for (const { slot, label, line } of lines) assert.doesNotMatch(line, ASKS_FIRST, `${where}: ${slot} ${label} promises a question a local-only plan never asks: ${line}`);
  const { slot, track } = gobletOf(plan);
  const progress = lines.find((l) => l.slot === slot.key && l.label === 'PROGRESS')?.line;
  const m = LOCAL_BIG_STEP.exec(progress ?? '');
  assert.ok(m, `${where}: the goblet squat at ${track.rx.load / 100} kg (range ${track.rx.repRange.join('-')}) takes its big step alone: ${progress}`);
  const [lo, hi] = track.rx.repRange;
  assert.equal(Number(m[1]), hi, `${where}: the step comes once every set reaches the top of the rows' range`);
  assert.equal(Number(m[3]), lo, `${where}: the restart is the shown range's floor, the bottom of the set rows`);
  assert.equal(Number(m[4] ?? m[5]), lo, `${where}: the down rule names the same floor`);
  return progress;
}

describe('a local-only plan\'s big step restarts at the rows\' floor and asks nothing (p7 FR-02)', { concurrency: false }, () => {
  let h;
  let planId;
  let head;
  let next;
  let line;

  before(async () => {
    h = await openBuild({ label: 'e2e-recalc-local-only-big-step', withKey: false });
    expectOk(await h.cli(['doctor']));
    expectOk(await h.cli(['history-summary']));
    const profile = makeProfile('beginnerFullBodyKg', HOME_GYM);
    h.state.writeInbox('profile.json', profile);
    planId = expectOk(await h.cli(['plan-new', '--profile', 'plans/_inbox/profile.json'])).planId;
    await generated(h, planId, profile);
    const build = expectOk(await h.cli(['plan-preview', '--plan', planId, '--local-only']));
    assert.ok(build.token, JSON.stringify(build).slice(0, 800));
    expectOk(await h.cli(applyArgs(planId, build.runId, build.token, '--confirm')));
    head = h.state.readJson(`plans/${planId}/plan.json`);
    h.fake.control.clock.advance(DAY_MS);
  });
  after(async () => {
    await h?.close();
  });

  test('a knee ache re-fits the goblet squat lighter: recalc-preview renders its big step as one the lifter takes alone', async () => {
    assert.equal(head.hevy.mode, 'local-only');
    assert.notEqual(gobletOf(head).track.rx.load, null, 'the known lift gives the goblet squat a starting weight');
    let sync;
    do sync = expectOk(await h.cli(['recalc-sync', '--plan', planId]));
    while (sync.continue === true);
    const answers = {
      schema: 'answers/1', planId, runId: sync.runId, reconcile: {}, checkin: { recovery: 'good', sessionsFelt: 'about_right' },
      profileChanges: { injuries: { upsert: [KNEE] } }, answers: {}, decisions: {}, freeText: {},
    };
    let preview;
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      for (const p of preview?.proposals ?? []) if (!Object.hasOwn(answers.decisions, p.id) && p.recommended) answers.decisions[p.id] = { action: 'accept', option: p.recommended };
      h.state.writeInbox('answers.json', answers);
      preview = expectOk(await h.cli(['recalc-preview', '--plan', planId, '--run', sync.runId, '--answers', 'plans/_inbox/answers.json']));
      const open = preview.questions.filter((q) => !Object.hasOwn(answers.answers, q.id) && !Object.hasOwn(answers.reconcile, q.id));
      const undecided = preview.proposals.filter((p) => !Object.hasOwn(answers.decisions, p.id) && p.recommended);
      if (open.length === 0 && undecided.length === 0) break;
      for (const q of open) (PROGRESSION_QUESTIONS.has(q.kind) ? answers.answers : answers.reconcile)[q.id] = q.recommended ?? q.options[0].id;
    }
    assert.equal(preview.mode, 'local-only');
    assert.deepEqual(preview.writes, [], 'a local-only plan writes nothing to Hevy');
    assert.ok(preview.token, `recalc-preview gave no token: ${JSON.stringify(preview.questions).slice(0, 800)}`);
    const folder = h.state.readJson(`plans/${planId}/runs/${sync.runId}/preview.json`);
    const staged = folder.staged;
    const before = gobletOf(head).track;
    const after = gobletOf(staged).track;
    assert.ok(after.rx.load < before.rx.load, `the knee re-fit lowers the goblet squat (${before.rx.load / 100} -> ${after.rx.load / 100} kg)`);
    assert.equal(after.weekOne ?? null, null, 'a re-fit load ends the week-one calibration, so PROGRESS names the next weight');
    line = assertLocalBigStep(stagedLines(folder), staged, 'recalc-preview');
    const listed = preview.notes.find((r) => r.slot === gobletOf(staged).slot.key && r.label === 'PROGRESS');
    assert.equal(listed?.after, line, 'the note change list gives the user the line to type into Hevy');

    expectOk(await h.cli(applyArgs(planId, sync.runId, preview.token, '--confirm')));
    next = h.state.readJson(`plans/${planId}/plan.json`);
    assert.equal(next.header.version, 2);
    assert.notEqual(next.validation, null, 'the validator passed the committed version (apply re-validates it)');
    const { slot } = gobletOf(next);
    assert.equal(next.runtime.pushed[slot.session].generatedLines[slot.key].PROGRESS, line, 'plan.json stores the line');
    for (const file of ['hevy-entry.md', 'plan.md']) {
      const text = h.state.readText(`plans/${planId}/${file}`);
      assert.ok(text.includes(line), `${file} shows the line`);
      assert.doesNotMatch(text, ASKS_FIRST, `${file} promises no question`);
    }
    assert.equal(h.fake.requests.length, 0, 'zero requests in local-only mode');
  });

  test('a rebuild previewed with --local-only keeps the goblet squat\'s progress and renders the same big step', async () => {
    assert.ok(next, 'the recalculation committed version 2');
    const profile = expectOk(await h.cli(['plan-show', '--plan', planId, '--profile'])).profile;
    profile.knownLifts = [];
    h.state.writeInbox('profile.json', profile);
    expectOk(await h.cli(['plan-new', '--profile', 'plans/_inbox/profile.json', '--on-clash', 'replace']));
    await generated(h, planId, profile);
    const rebuild = expectOk(await h.cli(['plan-preview', '--plan', planId, '--local-only']));
    assert.equal(rebuild.kind, 'replace');
    assert.equal(rebuild.mode, 'local-only');
    assert.ok(rebuild.token, JSON.stringify(rebuild).slice(0, 800));
    const folder = h.state.readJson(`plans/${planId}/runs/${rebuild.runId}/preview.json`);
    assert.equal(gobletOf(folder.staged).track.trackId, gobletOf(next).track.trackId, 'the goblet squat continues its track');
    assert.equal(assertLocalBigStep(stagedLines(folder), folder.staged, 'plan-preview --local-only'), line);
    expectOk(await h.cli(applyArgs(planId, rebuild.runId, rebuild.token, '--confirm')));
    assert.ok(h.state.readText(`plans/${planId}/hevy-entry.md`).includes(line), 'hevy-entry.md shows the line after the rebuild');
    assert.equal(h.fake.requests.length, 0, 'zero requests in local-only mode');
  });
});
