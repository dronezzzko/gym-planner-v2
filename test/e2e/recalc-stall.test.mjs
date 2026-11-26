// End-to-end stall over five weekly recalculations on the fake (DESIGN.md 11.4 steps 6 and 8; [PRO] 2.11, 2.12, 2.17,
// E6). One exercise is logged once a week in a workout started without a routine (matched by exercise, [SYN] E12, so
// no skip is counted for the other slots, [PRO] 2.11), always at the same load and reps:
// - week 1 calibrates it: a `prescription` version, every routine written ([PRO] T3, DESIGN.md 10.3);
// - weeks 2 and 3 move nothing a payload carries: `state` versions, which keep the routine notes' label and send no
//   write at all ([PRO] 2.17, edge case 50);
// - week 4 has three exposures without improvement over 14 days since the first of them: a `STALL` proposal with
//   reason `NO_PROGRESS`, still a `state` version with no write ([PRO] 2.11, 2.12);
// - declined, it is snoozed for three more exposures, so week 5 opens no new one ([PRO] 2.12 "Declines").

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import {
  buildPlan,
  confirmApply,
  decideAll,
  logSession,
  openWorld,
  recalcPreview,
  recalcSync,
  RecalcModel,
} from './recalc-harness.test.mjs';

let world;
let built;
let model;
let planId;
let slot;
let track;

before(async () => {
  world = await openWorld('e2e-recalc-stall');
  built = await buildPlan(world);
  planId = built.planId;
  model = new RecalcModel(built);
  const templates = new Map();
  for (const key of model.sessionKeys) {
    for (const s of model.slotsOf(key)) {
      const template = built.posts[key].routine.exercises[model.slots.get(s).index].exercise_template_id;
      templates.set(template, [...(templates.get(template) ?? []), s]);
    }
  }
  slot = model.slotsOf('A').find((k) => {
    const t = model.trackOf(k);
    const template = built.posts.A.routine.exercises[model.slots.get(k).index].exercise_template_id;
    return t.templateType === 'weight_reps' && templates.get(template).length === 1;
  });
  assert.ok(slot, 'session A has a weight exercise whose template no other slot uses');
  track = model.trackOf(slot);
});

after(async () => {
  await world?.close();
});

const WEEKS = ['2026-11-27', '2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25'];
const stallsOf = (preview) => preview.proposals.filter((p) => p.kind === 'STALL');
const reasonCode = (p) => (typeof p.reason === 'string' ? p.reason : p.reason?.code);

/** Logs week `n`'s workout and runs recalc-sync; returns the report. */
async function logWeek(n) {
  const day = WEEKS[n - 1];
  const reps = track.lo + 1;
  const logged = logSession(world, model, { sessionKey: 'A', routineId: null, start: `${day}T17:00:00.000Z`, only: [slot], reps: () => reps });
  world.at(`${day}T20:00:00.000Z`);
  const report = await recalcSync(world, planId);
  assert.equal(report.nothingNew, false);
  assert.deepEqual(report.questions, []);
  const entry = report.workouts.find((w) => w.id === logged.workout.id);
  assert.deepEqual(entry?.exposures, [slot], `week ${n}: the free workout is matched by exercise to ${slot}`);
  assert.deepEqual(entry.skipped, [], 'a workout without a plan routine counts no skips');
  return { report, logged: logged.logged };
}

async function commitState(n, report, parts = {}) {
  const preview = await recalcPreview(world, planId, report.runId, parts);
  assert.equal(preview.kind, 'state', `week ${n}: nothing a payload carries changed ([PRO] 2.17)`);
  assert.deepEqual(preview.writes, [], `week ${n}: a state version writes nothing`);
  assert.match(preview.token, /^[0-9a-f]{16}$/, 'the state version is committed with its own token');
  world.clearRequests();
  const applied = await confirmApply(world, planId, report.runId, preview.token);
  assert.equal(applied.applied, true);
  assert.deepEqual(world.writes(), [], `week ${n}: apply --confirm sends no PUT or POST`);
  const head = world.plan(planId).header;
  assert.deepEqual([head.version, head.kind, head.noteVersion], [n + 1, 'state', 2], 'the routine notes keep the label v2 (10.3)');
  model.commitState(n + 1);
  return preview;
}

test('week 1 calibrates the exercise: a prescription version that writes every routine', async () => {
  const { report, logged } = await logWeek(1);
  const preview = await recalcPreview(world, planId, report.runId);
  assert.equal(preview.kind, 'prescription');
  assert.deepEqual(stallsOf(preview), []);
  const decisions = decideAll(model, logged);
  assert.equal(decisions.get(track.trackId), 'CALIBRATED');
  const expected = model.commit(2);
  world.clearRequests();
  await confirmApply(world, planId, report.runId, preview.token);
  assert.deepEqual(
    world.writes(),
    model.sessionKeys.map((k) => ({ method: 'PUT', path: `/v1/routines/${built.routineIds[k]}`, body: expected[k] })),
  );
});

test('weeks 2 and 3 repeat the same sets: state versions, no write, no stall yet', async () => {
  for (const n of [2, 3]) {
    const { report, logged } = await logWeek(n);
    assert.equal(decideAll(model, logged).get(track.trackId), 'NO_RENDERED_CHANGE');
    const preview = await commitState(n, report);
    assert.deepEqual(stallsOf(preview), [], `week ${n}: ${n - 1} exposure(s) without progress is not a stall`);
  }
});

test('week 4: three exposures without progress over 14 days open a STALL proposal; declined, nothing is written', async () => {
  const { report, logged } = await logWeek(4);
  assert.equal(decideAll(model, logged).get(track.trackId), 'NO_RENDERED_CHANGE');
  const first = await recalcPreview(world, planId, report.runId);
  const stalls = stallsOf(first);
  assert.equal(stalls.length, 1, `one STALL proposal: ${JSON.stringify(first.proposals)}`);
  const [stall] = stalls;
  assert.match(stall.id, /^pr-[0-9a-f]{12}$/);
  assert.equal(reasonCode(stall), 'NO_PROGRESS');
  assert.equal(stall.scope.trackId, track.trackId);
  assert.ok(stall.options.length >= 2, 'the proposal offers its options ([PRO] 2.12)');
  assert.ok(stall.options.some((o) => o.id === stall.recommended), 'its recommended option is one it lists');
  assert.equal(first.kind, 'state', 'opening a proposal changes no payload ([PRO] 2.17)');

  await commitState(4, report, { decisions: { [stall.id]: { action: 'decline' } } });
  const listed = await world.ok(['versions', '--plan', planId]);
  assert.deepEqual(listed.versions.map((v) => v.version), [1, 2], 'the default list shows prescription versions ([PRO] 2.17)');
  const all = await world.ok(['versions', '--plan', planId, '--all']);
  assert.deepEqual(all.versions.map((v) => [v.version, v.kind]), [[1, 'prescription'], [2, 'prescription'], [3, 'state'], [4, 'state'], [5, 'state']]);
});

test('week 5: the declined stall is snoozed, so the same sets open no new proposal', async () => {
  const { report } = await logWeek(5);
  const preview = await commitState(5, report);
  assert.deepEqual(stallsOf(preview), [], 'a declined STALL waits three more exposures ([PRO] 2.12)');
});
