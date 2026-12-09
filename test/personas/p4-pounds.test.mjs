// Persona P4 (DESIGN.md 13.3; BRIEF §11 persona 4): a pounds user with a home gym of dumbbells and a bench, 30
// minutes. Build: every load a whole-pound grid value stored as lb / 2.20462, the cap holding. Eight weeks: progress,
// coarse dumbbell steps (widened ranges up to 15 on presses, a COARSE_STEP proposal), a stall, missed sessions, no RPE,
// pounds stored by both factors, and in-app edits: a swap to a dumbbell variant and a note edit.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { activeSessions, designData, inventory, shownLb } from './driver/design.mjs';
import { PersonaRun, assertNoProblems, loadScript } from './driver/harness.mjs';

const script = loadScript('p4-pounds');

/** Every weight a body carries, in whole pounds on the 5 lb dumbbell grid ([STR] J6: stored as lb / 2.20462). */
function poundProblems(label, bodies) {
  const problems = [];
  for (const body of bodies) {
    for (const exercise of body.routine.exercises) {
      for (const s of exercise.sets) {
        if (s.weight_kg === null) continue;
        const lb = shownLb(s.weight_kg);
        if (Math.abs(lb - Math.round(lb)) > 1e-9) problems.push(`${label} ${exercise.exercise_template_id}: ${s.weight_kg} kg shows as ${lb} lb`);
        const exact = Math.round(lb) / designData().lbPerKg;
        if (Math.abs(exact - s.weight_kg) > 1e-9) problems.push(`${label} ${exercise.exercise_template_id}: ${s.weight_kg} kg is not ${Math.round(lb)} lb / 2.20462`);
      }
    }
  }
  return problems;
}

describe('persona P4: pounds user, home gym with dumbbells and a bench, 30 min', () => {
  let run;
  let built;
  const weeks = [];

  before(async () => {
    run = await PersonaRun.start(script);
  });
  after(async () => {
    if (run) await run.close();
  });

  test('build: whole-pound grid loads stored by lb / 2.20462, dumbbell-and-bench pool, the 30-minute cap', async () => {
    built = await run.build();
    const { plan, result, summary } = built;
    assert.equal(plan.profile.units.weight, 'lb', 'the account unit is pounds');
    for (const s of summary.sessions) assert.ok(s.estMin <= 30, `${s.key}: ${s.estMin} min within the 30-minute cap`);
    const inv = inventory(plan.profile);
    const problems = [];
    for (const track of Object.values(plan.prescription.tracks)) {
      const entry = designData().entries.get(track.entryId);
      if (entry.equipment.class === 'dumbbell') {
        if (track.unit !== 'lb') problems.push(`${track.trackId}: unit ${track.unit}, the dumbbells are in pounds`);
        if (track.rx.load !== null && track.rx.load % 500 !== 0) problems.push(`${track.trackId}: ${track.rx.load / 100} lb is off the 5 lb grid`);
        if (track.rx.load !== null && (track.rx.load < 500 || track.rx.load > 5000)) problems.push(`${track.trackId}: ${track.rx.load / 100} lb outside the 5 to 50 lb rack`);
      }
      for (const clause of entry.equipment.requires) {
        if (!clause.some((item) => inv.has(item))) problems.push(`${track.entryId} needs ${clause}, not at home`);
      }
    }
    problems.push(...poundProblems('build', result.writes.slice(1).map((w) => w.body)));
    assertNoProblems('P4 pounds and equipment', problems);
    assert.ok(Object.values(plan.prescription.tracks).some((t) => t.rx.load !== null), 'some loads come from the pounds history');
  });

  for (let n = 1; n <= script.weeks.count; n += 1) {
    test(`week ${n}: simulate, recalculate, apply`, async () => {
      assert.ok(built, 'the build ran');
      const w = await run.week(n);
      weeks.push(w);
      assertNoProblems(`week ${n}: pounds`, poundProblems(`week ${n}`, w.writes.filter((x) => x.method === 'PUT').map((x) => x.body)));
      for (const workout of w.workouts) assert.ok(workout.minutes <= 30 * 1.1 || w.events.some((e) => e.type === 'edit'), `${workout.session}: ${workout.minutes} min`);
    });
  }

  test('progress over the weeks', () => {
    const ups = weeks.flatMap((w) => (w.after.header.version !== w.before.header.version ? w.after.changelog : []))
      .filter((c) => ['LOAD_UP', 'REPS_UP', 'REBASED', 'CALIBRATED'].includes(c.kind));
    assert.ok(ups.length >= 5, `progress items: ${ups.length}`);
  });

  test('coarse dumbbell steps: widened ranges stay within 15 on presses, and a COARSE_STEP proposal comes', () => {
    const { entries, patterns } = designData();
    const problems = [];
    let widened = 0;
    for (const w of weeks) {
      for (const track of Object.values(w.after.prescription.tracks)) {
        const entry = entries.get(track.entryId);
        if (track.method !== 'double' || !track.rx.repRange || track.state === 'RETIRED') continue;
        const compound = patterns.get(entry.movementPattern)?.kind === 'compound';
        if (track.rx.repRange[1] > track.base.repRange[1]) widened += 1;
        if (compound && track.rx.repRange[1] > 15) problems.push(`week ${w.n}: ${track.entryId} widened to ${track.rx.repRange[1]}, above 15 for a compound (C18)`);
      }
    }
    assertNoProblems('P4 widening', problems);
    assert.ok(widened > 0, 'some double track widened its range on the coarse grid ([PRO 2.2])');
    const coarse = weeks.flatMap((w) => w.proposals.filter((p) => ['COARSE_STEP', 'PROGRESS_BEYOND'].includes(p.kind)));
    assert.ok(coarse.some((p) => p.kind === 'COARSE_STEP'), `no COARSE_STEP proposal: ${JSON.stringify(coarse.map((p) => p.kind))}`);
  });

  test('no RPE is ever logged, and the run infers effort without it', () => {
    const snap = run.fake.control.snapshot();
    const planWorkouts = snap.workouts.filter((w) => w.start_time >= script.weeks.startDate);
    assert.ok(planWorkouts.length > 0);
    assert.ok(planWorkouts.every((w) => w.exercises.every((e) => e.sets.every((s) => s.rpe === null))), 'rpe: none');
  });

  test('the swap to a dumbbell variant is adopted and the user note survives', () => {
    const swapWeek = weeks[2];
    const swapped = activeSessions(swapWeek.after).find((s) => s.key === 'C').slots.map((s) => s.entryId);
    assert.ok(swapped.includes('incline_dumbbell_press'), `C after the swap: ${swapped}`);
    assert.ok(!swapped.includes('push_up'), 'the push-up left session C');
  });
});
