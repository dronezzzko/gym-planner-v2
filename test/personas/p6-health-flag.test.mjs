// Persona P6 (DESIGN.md 13.3): a flagged health screen. Build and two weekly runs: clearance recommended in the
// plan's profile, no high-skill or high-fatigue lifts, at least 2 reps in reserve everywhere, no failure targets or
// sets, the beginner band with floors x 0.75 and one main set fewer, and moderate straight sets only: no top set and
// no range starting below the beginner compound row (8.12 medicalPrescription, Stage 6 P6-01; 11.7, C3, C19, C27),
// and the rule against breath-holding in the exercise notes as well as the routine note (10.1, 10.3; Stage 6 P6F-01).

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { activeSessions, designData } from './driver/design.mjs';
import { PersonaRun, assertNoProblems, loadScript } from './driver/harness.mjs';

const script = loadScript('p6-health-flag');

/** C3 and C19 on what reaches Hevy: no failure set, no failure wording, RIR at least 2 in every track. */
function healthProblems(label, plan, bodies) {
  const { entries, value } = designData();
  const minRir = value('effort.healthMinRir');
  const floor = value('rx.doubleCompound').beginner[0];
  const problems = [];
  for (const body of bodies) {
    for (const exercise of body.routine.exercises) {
      if (exercise.sets.some((s) => s.type === 'failure')) problems.push(`${label}: a failure set on ${exercise.exercise_template_id} (C19)`);
      if (/to failure|0 reps before failure|stop 0/.test(exercise.notes)) problems.push(`${label}: failure wording on ${exercise.exercise_template_id}`);
    }
  }
  for (const session of activeSessions(plan)) {
    for (const slot of session.slots) {
      const entry = entries.get(slot.entryId);
      const track = plan.prescription.tracks[slot.trackId];
      if (entry.skill === 'high' || entry.fatigue === 'high') problems.push(`${label}: ${entry.id} is high skill or high fatigue`);
      const efforts = [track.rx.effort, track.rx.backoff?.effort].filter(Boolean);
      if (efforts.some((e) => e.rirMin < minRir)) problems.push(`${label}: ${entry.id} RIR ${JSON.stringify(efforts)} below ${minRir}`);
      if (track.method === 'top_backoff') problems.push(`${label}: ${entry.id} has a top set with a medical reason (8.12)`);
      const cap = Math.min(entry.repsCap ?? Infinity, value('loadReps.maxReps'));
      const lowest = track.method === 'linear' ? Math.min(floor, cap) : Math.min(floor, cap - 1);
      for (const range of [track.base?.repRange, track.rx.repRange].filter(Array.isArray)) {
        if (range[0] < lowest) problems.push(`${label}: ${entry.id} range ${range.join('-')} starts below ${lowest} with a medical reason (8.12)`);
      }
    }
  }
  return problems;
}

/**
 * Stage 6 P6F-01 (DESIGN.md 10.1, 10.3; D-016; H-APP-5): the rule against breath-holding is never only in the routine
 * note. In every routine written, the routine note says it, the exercise note with the STOP line says never to hold
 * the breath, and every note whose HOW line coaches bracing says on DO to breathe out as you lift.
 */
function breathingProblems(label, bodies) {
  const problems = [];
  for (const body of bodies) {
    const { title, notes: routineNote, exercises } = body.routine;
    if (!String(routineNote ?? '').split('\n').includes('Breathe out as you lift; never hold your breath.')) {
      problems.push(`${label}: routine ${title} has no breathing line in its routine note`);
    }
    const lines = exercises.map((exercise) => String(exercise.notes ?? '').split('\n'));
    if (!lines.some((note) => note.some((line) => /^STOP: .*Never hold your breath\.$/.test(line)))) {
      problems.push(`${label}: no exercise note of routine ${title} carries the breathing rule on its STOP line`);
    }
    lines.forEach((note, i) => {
      const how = note.find((line) => line.startsWith('HOW: ')) ?? '';
      const doLine = note.find((line) => line.startsWith('DO: ')) ?? '';
      if (/\bbrac(?:e|ed|es|ing)\b/i.test(how) && !/Breathe out as you lift/.test(doLine)) {
        problems.push(`${label}: ${exercises[i].exercise_template_id} in ${title} cues bracing without the breathing phrase on DO`);
      }
    });
  }
  return problems;
}

describe('persona P6: flagged health screen', () => {
  let run;
  let built;
  const weeks = [];

  before(async () => {
    run = await PersonaRun.start(script);
  });
  after(async () => {
    if (run) await run.close();
  });

  test('build: clearance recommended, conservative plan', async () => {
    built = await run.build();
    const { plan, result, summary } = built;
    assert.equal(plan.profile.health.flag, true, 'a yes on the screen sets the flag (8.12)');
    assert.equal(plan.profile.health.clearance, 'recommended', 'clearance recommended in the plan file (11.7, C27)');
    assert.ok(plan.profile.conservative.reasons.includes('health_flag'));
    const bodies = result.writes.slice(1).map((w) => w.body);
    const problems = [...healthProblems('build', plan, bodies), ...breathingProblems('build', bodies)];
    assert.equal(built.handover.breathing, true, 'plan-show --handover reports the breathing rule for the hand-over (P6F-01)');
    const { value } = designData();
    const floor = value('volume.bands').beginner[0] * value('volume.conservative').medicalFloorFactor;
    for (const [muscle, w] of Object.entries(summary.weekly)) {
      if (w.class === 'normal' && w.floor !== floor) problems.push(`${muscle}: floor ${w.floor}, the medical floor is ${floor} (8.12)`);
    }
    const mainSets = value('sets.main').other + value('volume.conservative').mainSetsDelta;
    for (const track of Object.values(plan.prescription.tracks)) {
      const entry = designData().entries.get(track.entryId);
      if (entry.role !== 'main') continue;
      const sets = track.rx.backoff ? 1 + track.rx.backoff.sets : track.rx.sets;
      if (sets > mainSets) problems.push(`${track.entryId}: ${sets} main sets, at most ${mainSets} when conservative (8.12)`);
    }
    assertNoProblems('P6 build', problems);
  });

  for (let n = 1; n <= script.weeks.count; n += 1) {
    test(`week ${n}: simulate, recalculate, apply; the health constraints hold`, async () => {
      assert.ok(built, 'the build ran');
      const w = await run.week(n);
      weeks.push(w);
      const bodies = w.writes.filter((x) => x.method === 'PUT').map((x) => x.body);
      assertNoProblems(`week ${n}`, [...healthProblems(`week ${n}`, w.after, bodies), ...breathingProblems(`week ${n}`, bodies)]);
      assert.equal(w.after.profile.health.clearance, 'recommended');
    });
  }
});
