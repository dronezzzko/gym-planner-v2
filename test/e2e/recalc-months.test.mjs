// End-to-end: recalculate-plan run once after months of new workouts (BRIEF §1 "can be run at any time", §9;
// R-01-011; DESIGN.md 11.4, 13.3; [SYN] 2.2 to 2.7, [PRO] 2.7 the period decision, 2.16). Through the real CLI against
// the local fake of Hevy (seed "empty"; nothing reaches Hevy, BUILD-RULES 1). Synthetic (D-010).
//
// The plan is built on 26 November 2026 and the lifter trains it three days a week (Monday A, Wednesday B, Friday C)
// for 13 weeks, 39 workouts, from the routines as Hevy holds them, without running recalculate-plan once. They progress
// on their own: on every weight exercise one load for four weeks, one rep more each week from the bottom of the range
// (never the top), then one grid step heavier from the bottom again; a reps-only exercise one rep more each week, the
// same four-week wave. Hevy's automatic value update copies each workout into its routine.
//
// One run then syncs every workout (GETs only, each reported NEW once), previews an update that passes the validator,
// applies it (every routine written and read back) and leaves the next run with nothing new. The single run consumes
// every exposure of every track with one decision per track ([SYN] 2.3.9: "each run makes at most one decision per
// track, and it consumes every open exposure"), and that decision follows [PRO] 2.7 over the whole period: the lifter
// went heavier than the plan's empty load, so each weight track takes the hardest load logged in the range (refA), its
// target one rep above the weakest set of the last session there, and each reps-only track's target rises. The
// proposals the period opens are left open, as the lifter's "Not now" leaves them.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { buildPlan, calibrationLoad, harder, openWorld, recalcPreview, recalcSync } from './recalc-harness.test.mjs';

const WEEKS = 13;
const FIRST_MONDAY = Date.parse('2026-11-30T00:00:00.000Z');
const DAY_MS = 86_400_000;
const DAYS = [['A', 0], ['B', 2], ['C', 4]];
const RECALC_AT = '2027-02-27T09:00:00.000Z';

let world;
let built;
let planId;
const logged = [];
const lastLogged = new Map();
const hardest = new Map();
let run;

/** The load and reps a weight or reps-only track is logged at in week `w` (1-based), from the four-week wave. */
function prescriptionFor(track, w) {
  const [lo, hi] = track.rx.repRange;
  const reps = Math.min(lo + ((w - 1) % 4), hi - 1);
  if (track.templateType === 'reps_only') return { load: null, reps };
  let load = calibrationLoad(track.grid);
  for (let block = 0; block < Math.floor((w - 1) / 4); block += 1) load = harder(track.grid, load) ?? load;
  return { load, reps };
}

before(async () => {
  world = await openWorld('e2e-recalc-months');
  built = await buildPlan(world);
  planId = built.planId;
  const plan = built.plan;
  const tracks = plan.prescription.tracks;
  for (const [, track] of Object.entries(tracks)) {
    if (track.state === 'RETIRED') continue;
    assert.ok(['weight_reps', 'reps_only'].includes(track.templateType), `${track.trackId}: the scenario logs weight_reps and reps_only only`);
  }
  for (let w = 1; w <= WEEKS; w += 1) {
    for (const [sessionKey, offset] of DAYS) {
      const session = plan.prescription.sessions.find((s) => s.key === sessionKey);
      const start = new Date(FIRST_MONDAY + ((w - 1) * 7 + offset) * DAY_MS + 17 * 3_600_000).toISOString();
      const end = new Date(Date.parse(start) + 60 * 60_000).toISOString();
      world.at(new Date(Date.parse(end) + 5 * 60_000).toISOString());
      const exercises = session.slots.map((slot) => {
        const track = tracks[slot.trackId];
        const { load, reps } = prescriptionFor(track, w);
        lastLogged.set(track.trackId, { w, load, reps, start });
        if (load !== null && (hardest.get(track.trackId) ?? -1) < load) hardest.set(track.trackId, load);
        return {
          exercise_template_id: slot.templateId,
          sets: Array.from({ length: track.rx.sets }, () => ({ weight_kg: load === null ? null : load / 100, reps })),
        };
      });
      const workout = world.fake.control.logWorkout({ routineId: built.routineIds[sessionKey], startTime: start, endTime: end, exercises });
      logged.push(workout.id);
    }
  }
});

after(async () => {
  await world?.close();
});

test('one sync reads the 13 weeks: every workout reported NEW once, GETs only, no question', async () => {
  world.at(RECALC_AT);
  world.clearRequests();
  const report = await recalcSync(world, planId);
  assert.deepEqual(world.fake.requests.filter((r) => r.method !== 'GET'), [], 'the sync only reads ([SYN] 2.2)');
  assert.equal(report.nothingNew, false);
  assert.equal(logged.length, WEEKS * DAYS.length);
  const fresh = report.workouts.filter((w) => w.transition === 'NEW').map((w) => w.id).sort();
  assert.deepEqual(fresh, [...logged].sort(), 'every workout of the three months, each once');
  assert.deepEqual(report.questions, [], 'Hevy\'s automatic value updates are not the user\'s edits: nothing to ask');
  run = { report };
});

test('the preview is an update that passes the validator; apply writes and verifies every routine', async () => {
  const { report } = run;
  // The proposals the period opens (a stall, an easy week due) are the lifter's to answer; left open, as "Not now"
  // leaves them, they do not hold the update back.
  const preview = await recalcPreview(world, planId, report.runId);
  assert.equal(preview.kind, 'prescription');
  assert.deepEqual(preview.questions, []);
  assert.equal(preview.validation?.passed, true, JSON.stringify(preview.validation));
  assert.match(preview.token, /^[0-9a-f]{16}$/);
  world.clearRequests();
  const applied = await world.ok(['apply', '--plan', planId, '--run', report.runId, '--token', preview.token, '--confirm']);
  assert.equal(applied.applied, true);
  assert.equal(applied.version, 2);
  assert.equal(applied.verification, 'verified');
  const puts = world.writes().filter((w) => w.method === 'PUT').map((w) => w.path).sort();
  const head = world.plan(planId);
  const active = head.prescription.sessions.filter((s) => s.status === 'active').map((s) => `/v1/routines/${head.hevy.bindings[s.key].routineId}`).sort();
  for (const p of active) assert.ok(puts.includes(p), `${p}: every active routine is written in a prescription version (10.3)`);
  run.preview = preview;
});

test('one decision per track consumed every exposure of the period, and it follows the lifter\'s own progress ([PRO] 2.7)', () => {
  const head = world.plan(planId);
  const runId = run.report.runId;
  const v1 = built.plan.prescription.tracks;
  for (const id of logged) assert.equal(head.runtime.ledger[id]?.status, 'matched', `${id} is processed`);
  const open = Object.values(head.runtime.exposures).filter((e) => e.decisionId === null);
  assert.deepEqual(open.map((e) => `${e.workoutId}@${e.slotKey}`), [], 'no exposure is left open');
  const problems = [];
  for (const [trackId, last] of lastLogged) {
    const ids = Object.keys(head.runtime.decisions).filter((id) => id.endsWith(`/${trackId}`));
    if (ids.length !== 1 || ids[0] !== `${runId}/${trackId}`) problems.push(`${trackId}: decisions ${ids}`);
    const consumed = Object.values(head.runtime.exposures).filter((e) => e.trackId === trackId);
    if (consumed.some((e) => e.decisionId !== `${runId}/${trackId}`)) problems.push(`${trackId}: an exposure not consumed by this run's decision`);
    const track = head.prescription.tracks[trackId];
    const [lo] = v1[trackId].rx.repRange;
    if (track.rx.repRange[0] !== lo) problems.push(`${trackId}: the range floor moved from ${lo} to ${track.rx.repRange[0]}`);
    if (track.templateType === 'weight_reps') {
      const top = hardest.get(trackId);
      if (track.rx.load !== top) problems.push(`${trackId}: load ${track.rx.load}, the hardest load logged in the range is ${top} (refA, USER_WENT_HEAVIER)`);
      if (track.rx.target !== Math.min(track.rx.repRange[1], last.reps + 1)) problems.push(`${trackId}: target ${track.rx.target}, not one above ${last.reps}, the last session at that load`);
    } else if (!(track.rx.target > v1[trackId].rx.target)) {
      problems.push(`${trackId}: reps-only target ${track.rx.target} did not rise from ${v1[trackId].rx.target}`);
    }
  }
  assert.deepEqual(problems, []);
});

test('the next run finds nothing new and changes nothing', async () => {
  world.at('2027-02-27T10:00:00.000Z');
  const planText = world.planFile(planId);
  world.clearRequests();
  const report = await recalcSync(world, planId);
  assert.equal(report.nothingNew, true);
  const preview = await recalcPreview(world, planId, report.runId);
  assert.equal(preview.kind, 'none');
  assert.deepEqual(world.fake.requests.filter((r) => r.method !== 'GET'), []);
  assert.equal(world.planFile(planId), planText);
});
