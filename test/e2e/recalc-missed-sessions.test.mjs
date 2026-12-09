// End-to-end: missed sessions that recur week after week, outside any one break, bring recalculation's proposal to
// restructure to fewer days, laid out by the real generator (BRIEF §9 "Missed sessions ... propose restructuring to fit
// real life (fewer days, shorter sessions) without scolding", §11 persona simulations; R-11-091; DESIGN.md 11.4, 13.3;
// [PRO] 2.13 RESTRUCTURE_FEWER_DAYS and 2.22 step 5; GeneratorApi in engine/commands/recalc-preview.mjs). Through the real
// CLI against the local fake of Hevy (seed "empty"; nothing reaches Hevy, BUILD-RULES 1). Synthetic (D-010).
//
// The plan is three full-body days (the harness profile, built 26 November 2026). The lifter trains two of the three
// planned sessions every week, going on with the rotation (A and B, then C and A), and runs recalculate-plan at each
// week's end:
// 1. Week 1 (one session missed): the window is under 14 days, so no window signal and no restructure (2.13).
// 2. Week 2 (another missed): 4 of 6 planned sessions in 16 days, adherence 0.67 below 0.75, 2 missed, and no stretch
//    without a session held a week's sessions (no break), so the shortfall recurs outside any break:
//    RESTRUCTURE_FEWER_DAYS, reason MISSED_SESSIONS {missed: 2, days: round(3 x 4/6) = 2}, its options the generator's
//    two-day layouts. The engine hands over reason codes and numbers only; the skill words them without scolding
//    (DESIGN.md 11.4; reference/preview-apply.md).
// 3. Taking the recommended layout: the preview passes the validator with a token, `apply --confirm` writes two active
//    routines and renames the third as retired (§9: the API cannot delete it), and the plan and its profile hold two
//    days.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildPlan, calibrationLoad, openWorld, recalcPreview, recalcSync } from './recalc-harness.test.mjs';

let world;
let built;
let planId;
const state = {};

before(async () => {
  world = await openWorld('e2e-recalc-missed-sessions');
  built = await buildPlan(world);
  planId = built.planId;
  assert.equal(built.plan.profile.schedule.days, 3, 'the scenario plan has three days');
  assert.deepEqual(built.plan.prescription.sessions.filter((s) => s.status === 'active').map((s) => s.key), ['A', 'B', 'C']);
});

after(async () => {
  await world?.close();
});

/** One session from its routine at the plan's current loads (a calibration load while a track has none), lo + 1 reps. */
function train(sessionKey, start) {
  const plan = world.plan(planId);
  const session = plan.prescription.sessions.find((s) => s.key === sessionKey);
  const exercises = session.slots.map((slot) => {
    const track = plan.prescription.tracks[slot.trackId];
    const load = track.templateType === 'reps_only' ? null : (track.rx.load ?? calibrationLoad(track.grid));
    return {
      exercise_template_id: slot.templateId,
      sets: Array.from({ length: track.rx.sets }, () => ({ weight_kg: load === null ? null : load / 100, reps: track.rx.repRange[0] + 1 })),
    };
  });
  const end = new Date(Date.parse(start) + 60 * 60_000).toISOString();
  world.at(new Date(Date.parse(end) + 5 * 60_000).toISOString());
  return world.fake.control.logWorkout({ routineId: plan.hevy.bindings[sessionKey].routineId, startTime: start, endTime: end, exercises });
}

/** Sync and preview at `at`, answering the proposals in `decisions`; returns the report and the preview. */
async function runAt(at, decisions = {}) {
  world.at(at);
  const report = await recalcSync(world, planId);
  assert.equal(report.nothingNew, false);
  assert.deepEqual(report.questions, []);
  const preview = await recalcPreview(world, planId, report.runId, { decisions });
  return { report, preview };
}

async function apply(report, preview, version) {
  assert.equal(preview.validation?.passed, true, JSON.stringify(preview.validation));
  assert.match(preview.token, /^[0-9a-f]{16}$/);
  world.clearRequests();
  const applied = await world.ok(['apply', '--plan', planId, '--run', report.runId, '--token', preview.token, '--confirm']);
  assert.equal(applied.version, version);
  assert.equal(applied.verification, 'verified');
  return applied;
}

const restructures = (preview) => (preview.proposals ?? []).filter((p) => p.kind === 'RESTRUCTURE_FEWER_DAYS');

test('week 1, one session missed: under 14 days of window, no restructure is offered', async () => {
  train('A', '2026-11-30T17:00:00.000Z');
  train('B', '2026-12-03T17:00:00.000Z');
  const { report, preview } = await runAt('2026-12-05T09:00:00.000Z');
  assert.deepEqual(restructures(preview), [], '[PRO] 2.13: window signals need at least 14 days');
  await apply(report, preview, 2);
});

test('week 2, a session missed again: RESTRUCTURE_FEWER_DAYS to two days, laid out by the generator, worded by codes only', async () => {
  train('C', '2026-12-07T17:00:00.000Z');
  train('A', '2026-12-10T17:00:00.000Z');
  const { report, preview } = await runAt('2026-12-12T09:00:00.000Z');
  const offered = restructures(preview);
  assert.equal(offered.length, 1, `the restructure is offered: ${JSON.stringify((preview.proposals ?? []).map((p) => p.kind))}`);
  const [p] = offered;
  assert.deepEqual(p.reason, { code: 'MISSED_SESSIONS', params: { missed: 2, days: 2 } });
  assert.ok(p.options.length >= 1, 'the generator laid out at least one two-day plan');
  const recommended = p.options.find((o) => o.id === p.recommended);
  assert.ok(recommended, `a recommended layout: ${JSON.stringify(p.options.map((o) => o.id))}`);
  assert.equal(recommended.validatorOk, true, 'the recommended layout passes the validator');
  // The generator's two-day layout (GeneratorApi.restructure): two sessions, each priced within the 76-minute cap, with
  // its weekly volume and the exercises it takes out, which the skill states (DESIGN.md 5.3).
  const cap = built.plan.profile.sessionCapMin;
  assert.equal(Object.keys(recommended.minutes ?? {}).length, 2, `two sessions: ${JSON.stringify(recommended.minutes)}`);
  for (const [key, min] of Object.entries(recommended.minutes)) assert.ok(min <= cap, `${key}: ${min} min within the ${cap}-minute cap`);
  assert.ok(recommended.volume?.weekly && recommended.volume.setsAfter > 0, 'the layout states its weekly volume');
  assert.ok(Array.isArray(recommended.removed), 'the layout lists the exercises it takes out');
  // No scolding: the engine hands the skill a reason code with numbers, never a sentence about the lifter, and its only
  // prose, the option labels, names the change (§9; DESIGN.md 11.4; the skill's wording is reference/preview-apply.md).
  assert.ok(Object.values(p.reason.params).every((v) => Number.isInteger(v)), 'the reason is a code with numbers');
  for (const o of p.options) {
    assert.doesNotMatch(o.label, /\b(fail\w*|should|lazy|must|disappoint\w*|missed|skipp\w*)\b/i, `option label "${o.label}" names the change, not the lifter`);
  }
  Object.assign(state, { report, proposal: p });
});

test('the recommended two-day layout taken: two active routines written, the third renamed retired, the profile at two days', async () => {
  const { report, proposal } = state;
  const preview = await recalcPreview(world, planId, report.runId, { decisions: { [proposal.id]: { action: 'accept', option: proposal.recommended } } });
  assert.equal(preview.kind, 'prescription');
  assert.deepEqual(preview.questions, []);
  assert.ok((preview.retire ?? []).length >= 1, `a routine the two-day plan leaves is retired: ${JSON.stringify(preview.retire)}`);
  await apply(report, preview, 3);
  const head = world.plan(planId);
  const active = head.prescription.sessions.filter((s) => s.status === 'active');
  assert.equal(active.length, 2, 'two days a week');
  assert.equal(head.profile.schedule.days, 2, 'the schedule the lifter keeps is the profile\'s');
  assert.ok(head.changelog.some((c) => c.kind === 'RESTRUCTURE'), 'a RESTRUCTURE item explains the new layout');
  const writes = world.writes();
  const retired = Object.keys(head.hevy.retired ?? {});
  assert.ok(retired.length >= 1, 'the plan records the retired routine');
  for (const id of retired) {
    const put = writes.find((w) => w.method === 'PUT' && w.path === `/v1/routines/${id}`);
    assert.ok(put, `the retired routine ${id} is renamed through the API (it cannot be deleted)`);
  }
  for (const s of active) assert.ok(writes.some((w) => w.method === 'PUT' && w.path === `/v1/routines/${head.hevy.bindings[s.key].routineId}`), `${s.key} is written`);
});

test('the next week at two days: the shortfall is gone, nothing more is proposed about days', async () => {
  const head = world.plan(planId);
  const keys = head.prescription.sessions.filter((s) => s.status === 'active').map((s) => s.key);
  train(keys[0], '2026-12-14T17:00:00.000Z');
  train(keys[1], '2026-12-17T17:00:00.000Z');
  const { preview } = await runAt('2026-12-19T09:00:00.000Z');
  assert.deepEqual(restructures(preview), [], 'two of two days trained: no fewer-days proposal');
});
