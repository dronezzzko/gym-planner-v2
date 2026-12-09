// End-to-end: an in-app edit to heavy low reps under a medical reason is never kept (Stage 6 finding
// p6-health-flag S1; D-052, DESIGN.md 8.12 `medicalPrescription`; the reconciliation design 2.3.10 validator row,
// DESIGN.md 4.13 `validatorQuestions`). Under each medical conservative reason (a heart condition, pregnancy or recent
// surgery on the health screen, a lifter under 18, an older beginner) the plan is built as build-plan builds it, and the
// user edits every set of a main lift in the app to a 3-5 rep range. The sync adopts the edit and asks nothing; the
// preview's validator then fails C18 on the lift's track (`REP_SCHEME`, scope `{trackId}`, a `medical_*` problem), and
// its question is of the safety class: "Put plan's back" then "Drop it", never "Keep mine unmanaged" or "Keep my
// change", naming the exercise and its session and giving the reason in plain words. "Drop it" on that track-scoped
// question applies (the answer drops the lift), the preview passes, and no set below the plan's rep floor is written. A
// control without a medical reason makes the same edit: C18 has nothing against it, so nothing is asked and the plan
// adopts the user's range (the class of a C18 finding without the medical rule is pinned by the unit tests,
// test/unit/reconcile-questions.test.mjs).
//
// The world is the harness's (test/e2e/recalc-harness.test.mjs): the local fake of Hevy's API, a temporary state folder
// and the real CLI; nothing can reach Hevy (BUILD-RULES 1). The profiles are the harness's synthetic recalculation
// profile with only the medical answers changed, their derived fields as DESIGN.md 8.12 derives them (plan-new checks
// them, CONSERVATIVE_MISMATCH).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';

import { REPO_ROOT } from '../helpers/temp-state.mjs';
import { dryApply, loadEntries, openWorld, optionId, plannedRequests, PROFILE_FIXTURE, recalcPreview, recalcSync } from './recalc-harness.test.mjs';

const PUT_BACK = "Put plan's back";
const DROP = 'Drop it';
const UNMANAGED = 'Keep mine unmanaged';
const KEEP = 'Keep my change';
const HEAVY = { start: 3, end: 5 };
const EDITED_AT = '2026-11-27T12:00:00.000Z';
const SYNC_AT = '2026-11-28T08:00:00.000Z';

const entries = loadEntries();
const COMPOUND = new Set(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data', 'taxonomy.json'), 'utf8')).patterns.filter((p) => p.kind === 'compound').map((p) => p.id));

// Each medical reason: the answers that give it, the reasons and flag DESIGN.md 8.12 derives from them, and the words
// the question gives for it (the answers or the age group, never a condition).
const HEALTH_WORDS = 'your health answers keep every exercise at moderate weights';
const MEDICAL = {
  health_flag: { answer: (p) => { p.health.screen.heartCondition = true; }, reasons: ['health_flag'], flag: true, words: HEALTH_WORDS },
  pregnancy: { answer: (p) => { p.health.screen.pregnancy = true; }, reasons: ['health_flag', 'pregnancy'], flag: true, words: HEALTH_WORDS },
  recent_surgery: { answer: (p) => { p.health.screen.recentSurgery = true; }, reasons: ['health_flag', 'recent_surgery'], flag: true, words: HEALTH_WORDS },
  minor: { answer: (p) => { p.population = { ageRange: 'under_18', ageYears: 16 }; }, reasons: ['minor'], flag: false, words: 'for a lifter under 18 the plan keeps every exercise at moderate weights' },
  older_beginner: {
    answer: (p) => {
      p.population = { ageRange: '65_plus', ageYears: 70 };
      p.experience = { ...p.experience, returning: true };
    },
    reasons: ['returning', 'older_beginner'],
    flag: false,
    words: 'for a lifter 65 or over who is new or coming back to training, the plan keeps every exercise at moderate weights',
  },
};

/** The harness's profile with a medical reason's answers (or none), its derived fields as 8.12 derives them. */
function profileWith(reason) {
  const profile = JSON.parse(fs.readFileSync(PROFILE_FIXTURE, 'utf8'));
  if (reason === null) return profile;
  const m = MEDICAL[reason];
  m.answer(profile);
  profile.health.flag = m.flag;
  profile.health.clearance = 'recommended';
  profile.conservative = { value: true, reasons: [...m.reasons] };
  return profile;
}

async function untilDone(world, args) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const data = await world.ok(args);
    if (data.continue !== true) return data;
  }
  assert.fail(`${args[0]} kept answering continue: true`);
}

/**
 * Builds and applies the plan as build-plan does (DESIGN.md 11.3), as the harness's `buildPlan` with this profile: a
 * decision is settled with the engine's recommended option, or, when it offers none (the conservative band's ceiling
 * under a medical reason), accepted as it is, as the skill's "Accept this" records it (build-plan building.md: `{code,
 * scope, choice: "accept", at}`).
 */
async function build(world, profile) {
  await world.ok(['doctor']);
  assert.equal((await world.ok(['connect'])).mode, 'online');
  await untilDone(world, ['catalog-sync']);
  await untilDone(world, ['history-sync']);
  await world.ok(['history-summary']);
  const inbox = world.state.writeInbox('profile.json', profile);
  const { planId } = await world.ok(['plan-new', '--profile', inbox]);
  let generated = await world.ok(['plan-generate', '--plan', planId]);
  for (let round = 0; generated.status === 'needsDecision' && round < 3; round += 1) {
    const option = generated.options.find((o) => o.recommended);
    if (option) Object.assign(profile, structuredClone(option.change));
    else {
      const open = generated.findings.filter((f) => f.severity === 'decision' && f.accepted !== true);
      assert.ok(open.length > 0 && open.every((f) => f.code !== 'CAP_TOO_SHORT'), `plan-generate needs a decision it does not let be accepted: ${JSON.stringify(generated.findings)}`);
      profile.acceptedDecisions = [...profile.acceptedDecisions, ...open.map((f) => ({ code: f.code, scope: structuredClone(f.scope), choice: 'accept', at: profile.confirmedAt }))];
    }
    world.state.writeInbox('profile.json', profile);
    generated = await world.ok(['plan-generate', '--plan', planId, '--profile', inbox]);
  }
  assert.equal(generated.status, 'ok', 'the build reaches a plan without open decisions');
  const preview = await world.ok(['plan-preview', '--plan', planId]);
  const applied = await world.ok(['apply', '--plan', planId, '--run', preview.runId, '--token', preview.token, '--confirm']);
  assert.equal(applied.verification, 'verified');
  world.clearRequests();
  return { planId, plan: world.plan(planId) };
}

/**
 * The main lift the user edits: a slot on a `double` track with weighted reps, the first database main lift (`role`
 * main) in session order, else the first compound (a movement pattern of kind `compound` in data/taxonomy.json), since
 * the health answers and the age group can rule the barbell main lifts out of the pool (8.12); its session, its index
 * in the routine (one exercise per slot, in slot order), its set count, its range and its title in Hevy.
 */
function mainLift(plan) {
  const slots = plan.prescription.sessions.filter((s) => s.status === 'active').flatMap((session) => session.slots.map((slot, index) => {
    const track = plan.prescription.tracks[slot.trackId];
    return { session, slot, index, track, entry: entries.get(track?.entryId) };
  })).filter((x) => x.track?.method === 'double' && x.track.templateType === 'weight_reps' && x.entry !== undefined);
  const chosen = slots.find((x) => x.entry.role === 'main') ?? slots.find((x) => COMPOUND.has(x.entry.movementPattern));
  assert.ok(chosen, 'the plan holds a compound on a double track');
  const { session, slot, index, track, entry } = chosen;
  const sets = plan.runtime.pushed[session.key].baseline.exercises[index].sets.length;
  return { session: session.key, slot: slot.key, index, sets, trackId: slot.trackId, range: track.rx.repRange, title: entry.hevy.title, routineId: plan.hevy.bindings[session.key].routineId };
}

/**
 * One world per case: build, edit every set of the main lift to 3-5 in the app, sync (nothing is asked) and preview.
 * @param {string | null} reason
 */
async function editedToHeavy(reason) {
  const world = await openWorld(`e2e-recalc-medical-${reason ?? 'none'}`);
  try {
    const built = await build(world, profileWith(reason));
    const lift = mainLift(built.plan);
    world.at(EDITED_AT);
    world.fake.control.appEdit(lift.routineId, Array.from({ length: lift.sets }, (_, set) => ({ op: 'editSet', exercise: lift.index, set, rep_range: HEAVY })));
    world.at(SYNC_AT);
    const report = await recalcSync(world, built.planId);
    const full = world.state.readJson(`plans/${built.planId}/runs/${report.runId}/reconcile.json`);
    const routine = full.routines.find((r) => r.session === lift.session);
    const ranged = (routine?.items ?? []).filter((x) => x.kind === 'repRange');
    const preview = await recalcPreview(world, built.planId, report.runId);
    return { world, built, lift, report, ranged, preview };
  } catch (error) {
    await world.close();
    throw error;
  }
}

const touching = (preview, lift) => preview.questions.filter((q) => q.session === lift.session && (q.slots ?? []).includes(lift.slot));
const labels = (q) => q.options.map((o) => o.label);

describe('an in-app edit to 3-5 reps of a main lift under each medical reason is asked in the safety form (S1)', { concurrency: true }, () => {
  for (const reason of Object.keys(MEDICAL)) {
    test(`${reason}: "Put plan's back" then "Drop it", never "Keep mine unmanaged" or "Keep my change"; the question names the exercise, its session and the reason`, async () => {
      const { world, built, lift, report, ranged, preview } = await editedToHeavy(reason);
      try {
        assert.ok(lift.range[0] >= 8, `the premise: under ${reason} the plan's range starts at 8 or more (D-052), got ${JSON.stringify(lift.range)}`);
        assert.deepEqual(report.questions, [], 'the sync adopts a range edit and asks nothing');
        assert.equal(ranged.length, lift.sets, `one repRange item per set of ${lift.slot}`);
        assert.ok(ranged.every((x) => x.class === 'edit'), 'every range change is an edit of the user\'s');
        assert.equal(preview.token, undefined, 'no token while a question is open');
        for (const q of preview.questions) {
          assert.ok(!labels(q).includes(UNMANAGED) || !(q.slots ?? []).includes(lift.slot), `${q.kind} ${q.id} offers to keep ${lift.slot} unmanaged: ${JSON.stringify(q)}`);
          assert.ok(!labels(q).includes(KEEP) || !(q.slots ?? []).includes(lift.slot), `${q.kind} ${q.id} offers to keep the change to ${lift.slot}: ${JSON.stringify(q)}`);
        }
        const asked = touching(preview, lift);
        assert.equal(asked.length, 1, `one question about ${lift.slot}: ${JSON.stringify(preview.questions)}`);
        const [q] = asked;
        assert.equal(q.kind, 'validator');
        assert.ok(q.codes.includes('REP_SCHEME'), `C18 on the lift: ${JSON.stringify(q.codes)}`);
        assert.ok(q.findings.some((f) => f.code === 'REP_SCHEME' && f.scope.trackId !== undefined), 'the finding is the track\'s ({trackId})');
        assert.deepEqual(q.slots, [lift.slot], 'the track-scoped finding is asked about the edited slot');
        const managed = built.plan.prescription.sessions.find((s) => s.key === lift.session).slots.filter((s) => s.managed !== false);
        assert.ok(managed.length > 1, `the premise: session ${lift.session} has other managed exercises, so the lift may leave it`);
        assert.deepEqual(labels(q), [PUT_BACK, DROP], 'the safety options only (2.3.10 class 1)');
        assert.equal(q.recommended, optionId(q, PUT_BACK));
        assert.ok(q.text.startsWith(`In session ${lift.session}, your change to ${lift.title} in the app does not pass the plan's checks: `), q.text);
        assert.ok(q.text.includes(`${MEDICAL[reason].words} (`), `the reason in plain words: ${q.text}`);
        assert.match(q.text, /so heavy low-rep sets cannot stay\./);
        assert.doesNotMatch(q.text, /the plan cannot keep it as it is/);
        assert.doesNotMatch(q.text, /heart|pregnan|surgery|medical|clinic/i, 'the answers or the age group, never a condition');

        if (reason === 'health_flag') {
          const after = await recalcPreview(world, built.planId, report.runId, { reconcile: { [q.id]: optionId(q, DROP) } });
          assert.deepEqual(after.questions, [], `"Drop it" on the track's question applies: ${JSON.stringify(after.questions)}`);
          assert.match(after.token, /^[0-9a-f]{16}$/);
          world.clearRequests();
          await dryApply(world, built.planId, report.runId, after.token);
          assert.deepEqual(world.writes(), [], 'the dry run sends nothing');
          const requests = plannedRequests(world, built.planId, report.runId);
          const put = requests.find((r) => r.method === 'PUT' && r.path === `/v1/routines/${lift.routineId}`);
          assert.ok(put, `the session of the dropped lift is written: ${JSON.stringify(requests.map((r) => [r.method, r.path]))}`);
          assert.ok(after.changes.some((c) => c.slot === lift.slot && c.kind === 'RETIRED' && c.reason === 'VALIDATOR_ANSWER'), `the lift is dropped by the answer: ${JSON.stringify(after.changes.filter((c) => c.slot === lift.slot))}`);
          for (const r of requests) {
            for (const e of r.body?.routine?.exercises ?? []) {
              for (const s of e.sets) assert.ok(s.rep_range == null || s.rep_range.start >= 8, `no set below the rep floor is written: ${JSON.stringify(e)}`);
            }
          }
        }
      } finally {
        await world.close();
      }
    });
  }

  test('control: without a medical reason the same edit raises no medical finding, so it is never asked in the safety form: the plan adopts it as the user\'s', async () => {
    const { world, lift, report, ranged, preview } = await editedToHeavy(null);
    try {
      assert.deepEqual(report.questions, [], 'the sync adopts a range edit and asks nothing');
      assert.equal(ranged.length, lift.sets, `one repRange item per set of ${lift.slot}`);
      assert.deepEqual(touching(preview, lift), [], `no question about ${lift.slot}: ${JSON.stringify(preview.questions)}`);
      assert.ok(!preview.questions.some((q) => /moderate weights|heavy low-rep/.test(q.text)), 'no medical reason is given without one');
      assert.deepEqual(preview.validation, { passed: true, blocking: [] }, 'C18 has nothing against 3-5 without a medical reason');
      assert.match(preview.token, /^[0-9a-f]{16}$/);
      const adopted = preview.changes.find((c) => c.slot === lift.slot && c.kind === 'ADOPTED_EDIT');
      assert.deepEqual(adopted?.to?.repRange, [HEAVY.start, HEAVY.end], 'the user\'s 3-5 range becomes the plan\'s');
    } finally {
      await world.close();
    }
  });
});
