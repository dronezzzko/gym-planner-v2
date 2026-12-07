// Persona P1 (DESIGN.md 13.3; BRIEF §11 persona 1): a beginner with no history, 3 days, 45 minutes, full body.
// Build: the full-body rule, empty loads with find-your-working-weight notes, the validator passing after the recorded
// decisions. Eight simulated weeks with a recalculation after each: calibration, steady progress, a stall on one
// lift, one missed week (one break: no fewer-days proposal at the next run), a reorder in the app and Hevy's automatic value update.
// A variant of the same lifter misses one session in each of three weeks instead (misses that recur outside any break),
// and the second week's run offers the fewer-days restructure laid out by the real generator (R-11-091).

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { activeSessions, designData } from './driver/design.mjs';
import { PersonaRun, assertNoProblems, loadScript } from './driver/harness.mjs';

const script = loadScript('p1-beginner');
const LOADED = new Set(['weight_reps', 'bodyweight_weighted', 'bodyweight_assisted', 'short_distance_weight', 'weight_duration']);
const FIND_WEIGHT = /( Start light: find a weight for about \d+ reps with \d+ left\.| Find a weight for \d+ reps, \d+ left\.)/;

describe('persona P1: beginner, no history, 3 days, 45 min, full body', () => {
  let run;
  let built;
  const weeks = [];

  before(async () => {
    run = await PersonaRun.start(script);
  });
  after(async () => {
    if (run) await run.close();
  });

  test('build: full-body plan, empty loads with find-your-working-weight notes, validator passes', async () => {
    built = await run.build();
    const { plan, result, summary } = built;
    assert.equal(run.historySummary.workouts.total, 0, 'no history');
    assert.equal(plan.profile.planType, 'full_body');
    assert.ok(activeSessions(plan).every((s) => s.kind === 'FB'), 'every session is full body (8.8)');
    assert.equal(activeSessions(plan).length, 3, 'three sessions for three days');
    for (const s of summary.sessions) assert.ok(s.estMin <= plan.profile.sessionCapMin, `${s.key}: ${s.estMin} min within the 45 min cap`);
    assert.equal(plan.profile.sessionCapMin, 45, 'the cap the user gave is kept');
    const problems = [];
    for (const track of Object.values(plan.prescription.tracks)) {
      if (track.rx.load !== null) problems.push(`${track.trackId}: load ${track.rx.load} without any history or known lift`);
      if (LOADED.has(track.templateType) && track.state !== 'CALIBRATING') problems.push(`${track.trackId}: an empty load is CALIBRATING ([PRO 2.3] T2)`);
    }
    for (const write of result.writes.slice(1)) {
      for (const exercise of write.body.routine.exercises) {
        const entry = designData().byTemplate.get(exercise.exercise_template_id);
        const type = entry?.hevy.type;
        if (exercise.sets.some((s) => s.weight_kg !== null)) problems.push(`${exercise.exercise_template_id}: a weight without history`);
        const doLine = exercise.notes.split('\n')[0];
        if (LOADED.has(type) && !FIND_WEIGHT.test(doLine)) problems.push(`${entry.id}: DO line lacks the find-your-working-weight phrase: ${doLine}`);
        if (!LOADED.has(type) && FIND_WEIGHT.test(doLine)) problems.push(`${entry?.id}: a ${type} exercise gets no find-weight phrase (10.1)`);
      }
    }
    assertNoProblems('P1 build: empty loads (BRIEF §7 "No relevant history at all")', problems);
    for (const load of summary.loads) {
      assert.equal(load.value, null, `${load.slot}: no starting weight`);
      assert.equal(load.basis, 'no_history', `${load.slot}: basis no_history`);
    }
    const decided = plan.profile.acceptedDecisions;
    assert.ok(decided.every((d) => d.choice === 'accept'), 'the decisions were recorded as accepted');
    assert.equal(plan.validation.passed, true);
  });

  // R-06-057, D-091 (BRIEF §6 Experience: "beginners get ... linear progression"): the saved plan's main lifts, every
  // loaded compound lift in a session's knee, hip, push or pull anchor (and any database-main lift), are linear tracks,
  // whatever the entry's database role; every accessory keeps double progression (or its hold or carry method).
  test('build: the main lifts use linear loading and the accessories double progression (R-06-057, D-091)', () => {
    assert.ok(built, 'the build ran');
    const { entries, patterns } = designData();
    const mains = [];
    const accessories = [];
    for (const session of activeSessions(built.plan)) {
      for (const slot of session.slots) {
        const entry = entries.get(slot.entryId);
        const track = built.plan.prescription.tracks[slot.trackId];
        const loaded = ['weight_reps', 'bodyweight_weighted'].includes(entry.hevy.type);
        const anchor = slot.origin.slotType === 'anchor' && patterns.get(entry.movementPattern)?.kind === 'compound';
        const row = { at: `${session.key} ${entry.id} (${slot.origin.slotType}${slot.origin.anchor ? `:${slot.origin.anchor}` : ''}, ${entry.role})`, slot, track };
        if (loaded && (anchor || entry.role === 'main')) mains.push(row);
        else accessories.push(row);
      }
    }
    for (const session of activeSessions(built.plan)) assert.ok(mains.some((m) => m.at.startsWith(`${session.key} `)), `${session.key} holds a main lift`);
    const problems = [];
    for (const m of mains) if (m.track.method !== 'linear' || m.slot.scheme !== 'linear') problems.push(`${m.at}: ${m.track.method}, not linear`);
    for (const a of accessories) if (!['double', 'duration', 'carry'].includes(a.track.method)) problems.push(`${a.at}: ${a.track.method}, not double progression`);
    assert.ok(accessories.some((a) => a.track.method === 'double'), 'the accessories progress by double progression');
    assertNoProblems('P1 build: linear main lifts, double-progression accessories (R-06-057)', problems);
  });

  for (let n = 1; n <= script.weeks.count; n += 1) {
    test(`week ${n}: simulate, recalculate, apply`, async () => {
      assert.ok(built, 'the build ran');
      weeks.push(await run.week(n));
    });
  }

  test('week 1 calibrates every exercise that was performed', () => {
    const w = weeks[0];
    assert.ok(w.workouts.length >= 3, 'three sessions in week 1');
    const kinds = w.after.changelog.map((c) => c.kind);
    assert.ok(kinds.includes('CALIBRATED') || kinds.includes('LOAD_UP'), `week 1 changelog ${kinds}`);
    const performed = new Set(w.report.workouts.flatMap((x) => x.exposures));
    const problems = [];
    for (const session of activeSessions(w.after)) {
      for (const slot of session.slots) {
        const track = w.after.prescription.tracks[slot.trackId];
        if (performed.has(slot.key) && LOADED.has(track.templateType) && track.rx.load === null) {
          problems.push(`${slot.key} ${slot.entryId}: performed in week 1, still no load ([PRO 2.3] T3)`);
        }
      }
    }
    assertNoProblems('P1 calibration', problems);
  });

  test('steady progress: loads or rep targets rise over the weeks', () => {
    const ups = weeks.slice(1).flatMap((w) => (w.after.header.version !== w.before.header.version ? w.after.changelog : []))
      .filter((c) => ['LOAD_UP', 'REPS_UP', 'LOAD_UP_LINEAR'].includes(c.kind));
    assert.ok(ups.length >= 5, `progress items after week 1: ${ups.length}`);
  });

  test('the stalled Romanian deadlift gets a STALL proposal', () => {
    const track = Object.values(run.plan.prescription.tracks).find((t) => t.templateId === run.stalledTemplate);
    assert.ok(track, 'the stalled track');
    const offered = weeks.flatMap((w) => w.proposals.map((p) => ({ ...p, week: w.n })))
      .filter((p) => p.kind === 'STALL' && (p.scope?.trackId === track.trackId || (p.slots ?? []).some((s) => track.slots.includes(s))));
    assert.ok(offered.length > 0, `no STALL proposal for ${track.trackId}; proposals: ${JSON.stringify(weeks.map((w) => w.proposals.map((p) => `${w.n}:${p.kind}:${p.scope?.trackId}`)))}`);
  });

  test('the missed week: nothing new stops the run, and the weeks after it bring no fewer-days restructure', () => {
    const missed = weeks[1];
    assert.equal(missed.workouts.length, 0, 'week 2 has no workout');
    assert.ok(missed.events.some((e) => e.type === 'missed' && e.reason === 'missWeek'));
    assert.equal(missed.report.nothingNew, true, 'a week without workouts is "nothing new"');
    assert.equal(missed.stopped, 'nothingNew', '"All good": stop and change nothing (11.4 step 3)');
    const offered = weeks.flatMap((w) => w.proposals.filter((p) => p.kind === 'RESTRUCTURE_FEWER_DAYS').map(() => w.n));
    assert.deepEqual(offered, [], `one whole week missed, then back, is one break, not a schedule that does not fit: week 3's 6 of 9 sessions in 21 days are 6 of 6 outside it ([PRO 2.13]); offered in weeks ${offered}`);
    assert.equal(run.plan.profile.schedule.days, 3, 'still three days');
  });

  test('the reorder in the app is a deliberate edit, kept in the next write', () => {
    const w = weeks[3];
    const items = PersonaRun.reportItems(w.report).filter((i) => i.session === 'A');
    const moved = items.filter((i) => i.kind === 'moved');
    assert.ok(moved.length > 0, `week 4 report for A: ${JSON.stringify(items)}`);
    assert.ok(moved.every((i) => ['edit', 'mirror'].includes(i.class)),
      `a reorder the next workout followed is adopted (S2 mirror, or S3 edit), got ${JSON.stringify(moved)}`);
    const put = w.writes.find((x) => x.method === 'PUT' && x.path.endsWith(w.after.hevy.bindings.A.routineId));
    const order = (put?.body.routine.exercises ?? []).map((e) => e.exercise_template_id);
    const before = activeSessions(w.before).find((s) => s.key === 'A').slots.map((s) => s.templateId);
    const expected = [before[1], before[0], ...before.slice(2)];
    if (put) assert.deepEqual(order.slice(0, 2), expected.slice(0, 2), 'the user\'s order is kept (R-11-092)');
    const slots = activeSessions(w.after).find((s) => s.key === 'A').slots.map((s) => s.templateId);
    assert.deepEqual(slots.slice(0, 2), expected.slice(0, 2), 'the plan adopts the order');
  });

  test('automatic value updates are discarded, never adopted', () => {
    const problems = [];
    for (const w of weeks) {
      for (const item of PersonaRun.reportItems(w.report).filter((i) => i.class === 'auto')) {
        const adopted = Object.values(w.after.runtime.decisions ?? {})
          .filter((d) => d.runId === w.report.runId && d.source === 'user-edit');
        if (adopted.some((d) => (w.after.prescription.tracks[d.trackId]?.slots ?? []).some((s) => item.key?.startsWith(s)))) {
          problems.push(`week ${w.n}: an automatic update on ${item.key} was adopted`);
        }
      }
    }
    assertNoProblems('P1 automatic updates', problems);
  });
});

// R-11-091 (BRIEF §9 "Missed sessions ... propose restructuring to fit real life (fewer days, shorter sessions) without
// scolding", §11 "simulate several weeks ... missed sessions"): the same lifter and build, but missing sessions here and
// there instead of one whole week. The simulator's attendance at adherence 0.67 with the script's seed (1) skips one
// planned session in each of weeks 1 to 3 (Monday's, Friday's, then Wednesday's), a pattern no break explains. The
// week-2 run (4 of 6 planned sessions in 14 days, 2 missed, no stretch without a session holding a week's sessions)
// offers RESTRUCTURE_FEWER_DAYS for two days, laid out by the real generator (engine/commands/recalc-preview.mjs
// GeneratorApi). The lifter answers as P1's sheet does, declining it ("Not now"), so the plan stays at three days and
// the declined proposal waits out its snooze in week 3 ([PRO 2.13]); taking it is test/e2e/recalc-missed-sessions.
// The engine hands over a reason code and numbers only; the skill words them (reference/preview-apply.md).
describe('persona P1 variant: sessions missed in weeks running, outside any break, bring the fewer-days restructure', () => {
  const variant = structuredClone(script);
  variant.persona = 'p1-beginner-missed-sessions';
  variant.weeks = { ...variant.weeks, count: 3, behaviour: { ...variant.weeks.behaviour, adherence: 0.67 }, missWeeks: [], edits: [] };
  delete variant.weeks.stall;
  let run;
  const weeks = [];

  before(async () => {
    run = await PersonaRun.start(variant);
    await run.build();
  });
  after(async () => {
    if (run) await run.close();
  });

  for (let n = 1; n <= variant.weeks.count; n += 1) {
    test(`week ${n}: simulate, recalculate, apply`, async () => {
      weeks.push(await run.week(n));
    });
  }

  test('the simulated misses recur outside any break: one planned session in each week, never a whole week', () => {
    assert.deepEqual(weeks.map((w) => w.n), [1, 2, 3]);
    for (const w of weeks) {
      const missed = w.events.filter((e) => e.type === 'missed');
      assert.equal(missed.length, 1, `week ${w.n}: one session missed (${JSON.stringify(missed)})`);
      assert.equal(missed[0].reason, 'adherence', 'the simulator\'s own attendance, not a scripted missed week');
      assert.equal(w.workouts.length, 2, `week ${w.n}: two of three sessions trained`);
    }
  });

  test('week 2 offers RESTRUCTURE_FEWER_DAYS for two days from the real generator, worded by a code and numbers', () => {
    assert.deepEqual(weeks[0].proposals.filter((p) => p.kind === 'RESTRUCTURE_FEWER_DAYS'), [], 'week 1: under 14 days of window, no window signal ([PRO 2.13])');
    const offered = weeks[1].proposals.filter((p) => p.kind === 'RESTRUCTURE_FEWER_DAYS');
    assert.equal(offered.length, 1, `week 2 proposals: ${JSON.stringify(weeks[1].proposals.map((p) => p.kind))}`);
    const [p] = offered;
    assert.deepEqual(p.reason, { code: 'MISSED_SESSIONS', params: { missed: 2, days: 2 } });
    const chosen = p.options.find((o) => o.id === p.recommended);
    assert.equal(chosen?.validatorOk, true, 'the recommended layout passes the validator');
    assert.equal(Object.keys(chosen.minutes ?? {}).length, 2, `the generator laid out two sessions: ${JSON.stringify(chosen.minutes)}`);
    for (const [key, min] of Object.entries(chosen.minutes)) assert.ok(min <= run.plan.profile.sessionCapMin, `${key}: ${min} min within the cap`);
    for (const o of p.options) assert.doesNotMatch(o.label, /\b(fail\w*|should|lazy|must|disappoint\w*|missed|skipp\w*)\b/i, `option label "${o.label}" names the change, not the lifter`);
  });

  // [PRO 2.13]: a declined plan proposal waits out its 14-day snooze unless its signal worsens (new pain, or the share of
  // regressing tracks up by progression.proposals.worsenShare). The simulated sets follow the plan, so since D-091 made
  // this lifter's anchors linear tracks the lifter's draws differ, and in week 3 a linear reset (the Romanian deadlift)
  // raises the regressing share from 0 to 0.5: the proposal comes back inside its snooze. The snooze recorded at each
  // decline carries the share it was declined at.
  test('declined as the sheet says: three days kept, and week 3 asks again inside the snooze only when the signal has worsened', () => {
    const p = weeks[1].proposals.find((x) => x.kind === 'RESTRUCTURE_FEWER_DAYS');
    assert.equal(run.decided.get(p.id)?.action, 'decline');
    assert.equal(activeSessions(weeks[1].after).length, 3);
    assert.equal(weeks[1].after.profile.schedule.days, 3);
    const snoozed = weeks[1].after.runtime.snoozes.RESTRUCTURE_FEWER_DAYS;
    assert.equal(snoozed?.proposalId, p.id, 'the decline snoozes the proposal');
    assert.ok(Date.parse(snoozed.until) > Date.parse(weeks[2].after.header.createdAt), 'week 3 runs inside the 14-day snooze');
    const again = weeks[2].proposals.filter((x) => x.kind === 'RESTRUCTURE_FEWER_DAYS');
    if (again.length === 0) return;
    assert.deepEqual(again.map((x) => x.id), [p.id], 'the same proposal, for the same window');
    assert.equal(run.decided.get(p.id)?.action, 'decline', 'declined again, as the sheet says');
    assert.equal(weeks[2].after.profile.schedule.days, 3);
    const now = weeks[2].after.runtime.snoozes.RESTRUCTURE_FEWER_DAYS;
    const worsen = designData().value('progression.proposals').worsenShare;
    assert.ok(now.regressingShare - snoozed.regressingShare >= worsen, `asked again only with a worse signal: regressing share ${snoozed.regressingShare} -> ${now.regressingShare}`);
  });
});
