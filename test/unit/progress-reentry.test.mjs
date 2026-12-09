// Re-entry after a gap through recalculate() (DESIGN.md 4.15, 8.14; [PRO 2.15], [PRO 2.13] REENTRY ids, E12, edge
// cases 52, 53, 68, 69; [STR 2.7] the shared gap discount: 0 up to 21 days, then piecewise linear through 10 % at 56
// days, 20 % at 182 and 30 % at 365; halved when the same movement pattern was trained within 21 days; x 1.5 for an
// older adult; at most 40 %).
//   A track's gap runs from the later of its last exposure and its reentryAt to its first exposure in this run, or to
//   runAt. In a run with new workouts each track with d > 0 gets load := floor(L x (1 - d)) on the grid, ceiling := L
//   (or the higher existing ceiling), target lo, reentryAt := the end of the gap, a REENTRY changelog item; the period
//   decision then runs on the post-gap exposures against the discounted load. In a run with no new exposure the
//   discount is only proposed (REENTRY), and nothing changes unless it is accepted.
//
// E12: Bench Press (Barbell), BAR, 8-12, RIR 1-2, in every session of a 3-day full-body plan; last bench exposure
// 2026-09-01 at 80 kg; no pressing within 21 days; no age factor. Gap discounts (calculator): 45 days 0.0686
// (80 -> 74.51 -> 72.5), 44 days 0.0657 (74.74 -> 72.5), 45 days halved 0.0343 (77.26 -> 75), 60 days from 72.5 kg
// 0.1032 (65.02 -> 65).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, R, api, at, clone, commit, deepFreeze, makeDatabase, makeExposure, makePlan, makeResolution, makeSession, makeSlot, makeTrack,
  offeringGenerator, planProblems, recordingGenerator, runRecalc as runHarness, sameInstant, uncoveredPaths,
} from './progress-harness.test.mjs';

// The E12 lifter took a break. Whether RESTRUCTURE_FEWER_DAYS is due ([PRO 2.13] row 3: the shortfall outside the
// window's longest break) depends on each test's workouts and no test here is about it, so the generator lays out a
// restructure's options whenever one is offered.
const runRecalc = (spec) => runHarness({ generator: offeringGenerator(), ...spec });

const BENCH = 'tr-79D0BB3A-1';
const SQUAT = 'tr-D04AC939-1';
const INCLINE = 'tr-07B38369-1';

function e12Plan({ benchSpec = {}, squatLast = '2026-10-01T17:00:00Z', withIncline = false, inclineLast = '2026-10-01T17:00:00Z' } = {}) {
  const tracks = [
    makeTrack({
      templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: 8000,
      target: 10, slots: ['A0', 'B0', 'C0'], lastAnchor: 8000, lastExposureAt: '2026-09-01T17:00:00Z', ...benchSpec,
    }),
    makeTrack({
      templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], effort: [1, 2], load: 10000, target: 6,
      slots: ['A1', 'B1', 'C1'], lastAnchor: 10000, lastExposureAt: squatLast,
    }),
  ];
  if (withIncline) {
    tracks.push(makeTrack({
      templateId: '07B38369', entryId: 'incline_press_dumbbell', grid: GRID.DB25, range: [8, 12], effort: [1, 2], load: 2500,
      target: 8, slots: ['A2', 'B2', 'C2'], lastAnchor: 2500, lastExposureAt: inclineLast, role: 'accessory',
    }));
  }
  const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
    makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
    makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939' }),
    ...(withIncline ? [makeSlot({ key: `${k}2`, entryId: 'incline_press_dumbbell', templateId: '07B38369' })] : []),
  ]));
  // The head version was created after the last processed workout and before every run below: [PRO 2.16] time guards
  // use max(runAt, the head's createdAt).
  return makePlan({
    tracks, sessions, profile: { population: { ageRange: '18_39', ageYears: null } },
    runtime: { activeFrom: '2026-06-01T10:00:00Z' },
    header: { createdAt: '2026-09-02T09:00:00Z', appliedAt: '2026-09-02T09:02:00Z' },
  });
}

const squatWorkout = (when = '2026-10-15T17:00:00Z', id = 'w-1015') =>
  makeExposure({ id, slot: 'A1', trackId: SQUAT, at: when, sets: at(100, 8, 8, 8) });
const benchWorkout = (sets, when = '2026-10-15T17:00:00Z', id = 'w-1015') =>
  makeExposure({ id, slot: 'A0', trackId: BENCH, at: when, sets });

const track = (candidate, id) => candidate.plan.prescription.tracks[id];
const itemsOf = (candidate, kind, trackId) => candidate.changelog.filter((c) => c.kind === kind && (trackId === undefined || c.scope?.trackId === trackId));
const reentryProposals = (candidate) => candidate.proposals.filter((p) => p.kind === 'REENTRY');

describe('E12: a returning lifter who trained before running the skill (a run with new workouts)', () => {
  test('a lower-body workout on 10-15, run on 10-16: bench (gap 45 days) restarts at 72.5 kg, ceiling 80, target 8, reentryAt = runAt', () => {
    const head = e12Plan();
    const candidate = runRecalc({ plan: head, exposures: [squatWorkout()], runAt: '2026-10-16T09:00:00Z' });
    const bench = track(candidate, BENCH);
    assert.equal(bench.rx.load, 7250);
    assert.equal(bench.ceiling, 8000);
    assert.equal(bench.rx.target, 8);
    sameInstant(bench.reentryAt, '2026-10-16T09:00:00Z');
    assert.equal(itemsOf(candidate, 'REENTRY', BENCH).length, 1, 'one REENTRY changelog item for bench');
    assert.equal(candidate.kind, 'prescription');
    assert.deepEqual(uncoveredPaths(head.prescription, candidate.plan.prescription, candidate.changelog), []);
  });

  test('the squat, trained 14 days before its new exposure, is not discounted', () => {
    const candidate = runRecalc({ plan: e12Plan(), exposures: [squatWorkout()], runAt: '2026-10-16T09:00:00Z' });
    assert.equal(itemsOf(candidate, 'REENTRY', SQUAT).length, 0);
    assert.equal(track(candidate, SQUAT).ceiling, null);
  });

  test('variant: benched first, 80 x 6, 5, 5 on 10-15 (gap 44 days): 72.5 kg, then the exposure is BELOW: HOLD at 72.5', () => {
    const candidate = runRecalc({ plan: e12Plan(), exposures: [benchWorkout(at(80, 6, 5, 5))], runAt: '2026-10-16T09:00:00Z' });
    const bench = track(candidate, BENCH);
    assert.equal(bench.rx.load, 7250);
    assert.equal(bench.ceiling, 8000);
    // The gap ended at the track's first exposure in this run.
    sameInstant(bench.reentryAt, '2026-10-15T17:00:00Z');
    assert.equal(bench.counters.belowStreak, 1);
  });

  test('a 250-day gap: the typo band is around the load in force at the workout (80 kg), not the discounted one (S4-14-R09)', () => {
    // gapDiscount(250) = 0.20 + 0.10 x (250 - 182) / (365 - 182) = 0.2372: 80 x 0.7628 = 61.03 -> 60 kg. Around 60 kg
    // the band's top is max(up(60, 2), 60 x 1.30) = 78 kg, which 80 kg would pass; around the in-force 80 kg it is
    // max(85, 104) ([PRO 2.4] step 2), so 80 x 9, 8, 8 is real evidence and rebases to 80 kg, as in the 44-day variant.
    const head = e12Plan({ benchSpec: { lastExposureAt: '2026-02-07T17:00:00Z' } });
    const candidate = runRecalc({ plan: head, exposures: [benchWorkout(at(80, 9, 8, 8))], runAt: '2026-10-16T09:00:00Z' });
    assert.ok(!candidate.questions.some((q) => q.kind === 'PROBABLE_TYPO'), 'no PROBABLE_TYPO question');
    const bench = track(candidate, BENCH);
    assert.equal(bench.rx.load, 8000);
    assert.equal(bench.ceiling, null);
  });

  test('variant: benched first, 80 x 9, 8, 8: evidence beats the assumption, REBASED to 80 kg, target 9, ceiling cleared', () => {
    const candidate = runRecalc({ plan: e12Plan(), exposures: [benchWorkout(at(80, 9, 8, 8))], runAt: '2026-10-16T09:00:00Z' });
    const bench = track(candidate, BENCH);
    assert.equal(bench.rx.load, 8000);
    assert.equal(bench.rx.target, 9);
    assert.equal(bench.ceiling, null);
  });

  test('pattern variant: an incline dumbbell press trained within 21 days halves the discount: 75 kg', () => {
    const head = e12Plan({ withIncline: true });
    const incline = makeExposure({ id: 'w-1015', slot: 'A2', trackId: INCLINE, at: '2026-10-15T17:00:00Z', sets: at(25, 10, 10, 10) });
    const candidate = runRecalc({ plan: head, exposures: [squatWorkout(), incline], runAt: '2026-10-16T09:00:00Z' });
    assert.equal(track(candidate, BENCH).rx.load, 7500);
    assert.equal(track(candidate, BENCH).ceiling, 8000);
  });

  test('a gap of 21 days or less gives no discount', () => {
    const head = e12Plan({ benchSpec: { lastExposureAt: '2026-09-25T17:00:00Z' } });
    const candidate = runRecalc({ plan: head, exposures: [squatWorkout()], runAt: '2026-10-16T09:00:00Z' });
    assert.equal(track(candidate, BENCH).rx.load, 8000);
    assert.equal(itemsOf(candidate, 'REENTRY', BENCH).length, 0);
  });

  test('an older adult (age range 65_plus) gets 1.5 x the discount: 45 days -> 0.1029 -> 71.77 -> 70 kg', () => {
    const head = e12Plan();
    head.profile.population = { ageRange: '65_plus', ageYears: null };
    const candidate = runRecalc({ plan: head, exposures: [squatWorkout()], runAt: '2026-10-16T09:00:00Z' });
    assert.equal(track(candidate, BENCH).rx.load, 7000);
  });
});

describe('E12: the skill run before training again (nothing new): REENTRY is proposed, not applied', () => {
  test('10-16 with no workout: kind none, a REENTRY proposal, and bench unchanged', () => {
    const head = e12Plan({ squatLast: '2026-09-01T17:00:00Z' });
    const candidate = runRecalc({ plan: head, exposures: [], runAt: '2026-10-16T09:00:00Z' });
    assert.equal(candidate.kind, 'none');
    assert.equal(reentryProposals(candidate).length, 1);
    assert.equal(track(candidate, BENCH).rx.load, 8000);
    assert.equal(track(candidate, BENCH).ceiling, null);
    assert.deepEqual(candidate.plan.prescription, head.prescription);
  });

  test('accepted: 72.5 kg, ceiling 80, reentryAt 2026-10-16T09:00Z; then 7 days later nothing is offered again', () => {
    const head = e12Plan({ squatLast: '2026-09-01T17:00:00Z' });
    const offer = runRecalc({ plan: head, exposures: [], runAt: '2026-10-16T09:00:00Z' });
    const [p] = reentryProposals(offer);
    const accepted = runRecalc({
      plan: head, exposures: [], runAt: '2026-10-16T09:00:00Z', decisions: { [p.proposalId]: { action: 'accept' } },
    });
    const bench = track(accepted, BENCH);
    assert.equal(bench.rx.load, 7250);
    assert.equal(bench.ceiling, 8000);
    assert.equal(bench.rx.target, 8);
    sameInstant(bench.reentryAt, '2026-10-16T09:00:00Z');
    assert.equal(itemsOf(accepted, 'REENTRY', BENCH).length, 1);
    assert.notEqual(accepted.kind, 'none');
    // A nothing-new run on 10-23: 7 days from reentryAt, d = 0: no second offer and no stacked discount.
    const week = runRecalc({ plan: commit(accepted), exposures: [], runAt: '2026-10-23T09:00:00Z' });
    assert.equal(reentryProposals(week).length, 0);
    assert.equal(track(week, BENCH).rx.load, 7250);
    assert.equal(week.kind, 'none');
  });

  test('after the accepted re-entry, 72.5 x 12, 12, 12 on 10-24 (run 10-25): no second discount, LOAD_UP to 75 kg, ceiling 80 kept', () => {
    const head = e12Plan({ squatLast: '2026-09-01T17:00:00Z' });
    const offer = runRecalc({ plan: head, exposures: [], runAt: '2026-10-16T09:00:00Z' });
    const accepted = runRecalc({
      plan: head, exposures: [], runAt: '2026-10-16T09:00:00Z',
      decisions: { [reentryProposals(offer)[0].proposalId]: { action: 'accept' } },
    });
    const next = runRecalc({
      plan: commit(accepted), exposures: [benchWorkout(at(72.5, 12, 12, 12), '2026-10-24T17:00:00Z', 'w-1024')], runAt: '2026-10-25T09:00:00Z',
    });
    const bench = track(next, BENCH);
    assert.equal(bench.rx.load, 7500);
    assert.equal(bench.ceiling, 8000);
    assert.equal(itemsOf(next, 'REENTRY', BENCH).length, 0);
  });

  test('a new break after the accepted re-entry (nothing new on 12-15, 60 days from reentryAt) is a new REENTRY with a new id; accepted -> 65 kg, ceiling 80 kept', () => {
    const head = e12Plan({ squatLast: '2026-09-01T17:00:00Z' });
    const offer = runRecalc({ plan: head, exposures: [], runAt: '2026-10-16T09:00:00Z' });
    const firstId = reentryProposals(offer)[0].proposalId;
    const accepted = runRecalc({ plan: head, exposures: [], runAt: '2026-10-16T09:00:00Z', decisions: { [firstId]: { action: 'accept' } } });
    const later = runRecalc({ plan: commit(accepted), exposures: [], runAt: '2026-12-15T09:00:00Z' });
    const [second] = reentryProposals(later);
    assert.ok(second, 'a REENTRY proposal for the new break');
    assert.notEqual(second.proposalId, firstId);
    const again = runRecalc({
      plan: commit(accepted), exposures: [], runAt: '2026-12-15T09:00:00Z', decisions: { [second.proposalId]: { action: 'accept' } },
    });
    assert.equal(track(again, BENCH).rx.load, 6500);
    assert.equal(track(again, BENCH).ceiling, 8000);
    sameInstant(track(again, BENCH).reentryAt, '2026-12-15T09:00:00Z');
  });

  test('the REENTRY id is stable for one break: two nothing-new runs a day apart offer the same id', () => {
    const head = e12Plan({ squatLast: '2026-09-01T17:00:00Z' });
    const a = reentryProposals(runRecalc({ plan: head, exposures: [], runAt: '2026-10-16T09:00:00Z' }))[0];
    const b = reentryProposals(runRecalc({ plan: head, exposures: [], runAt: '2026-10-17T09:00:00Z' }))[0];
    assert.equal(a.proposalId, b.proposalId);
  });

  test('declined: nothing changes and the REENTRY stays declined for the rest of that break', () => {
    const head = e12Plan({ squatLast: '2026-09-01T17:00:00Z' });
    const offer = runRecalc({ plan: head, exposures: [], runAt: '2026-10-16T09:00:00Z' });
    const id = reentryProposals(offer)[0].proposalId;
    const declined = runRecalc({ plan: head, exposures: [], runAt: '2026-10-16T09:00:00Z', decisions: { [id]: { action: 'decline' } } });
    assert.equal(track(declined, BENCH).rx.load, 8000);
    const nextDay = runRecalc({ plan: commit(declined), exposures: [], runAt: '2026-10-17T09:00:00Z' });
    assert.equal(reentryProposals(nextDay).filter((p) => p.status === 'open').length, 0);
  });
});

describe('re-entry ceilings', () => {
  test('a second break keeps the higher pre-gap ceiling (the existing ceiling 80 stays when the new one would be 72.5)', () => {
    const head = e12Plan({
      squatLast: '2026-12-10T17:00:00Z',
      benchSpec: { load: 7250, ceiling: 8000, reentryAt: '2026-10-16T09:00:00Z', lastExposureAt: '2026-09-01T17:00:00Z' },
    });
    // A lower-body workout on 12-14 and a run on 12-15: bench's gap runs from reentryAt (60 days): 72.5 -> 65.
    const candidate = runRecalc({ plan: head, exposures: [squatWorkout('2026-12-14T17:00:00Z', 'w-1214')], runAt: '2026-12-15T09:00:00Z' });
    assert.equal(track(candidate, BENCH).rx.load, 6500);
    assert.equal(track(candidate, BENCH).ceiling, 8000);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// reentryDue: the sync report's field (DESIGN.md 5.3 "reentryDue: {tracks, gapDays, discountPct} or null: set when the
// run has no new exposure, some active track's gap discount at runAt is above 0, with the gap measured from the later
// of the track's last exposure and its reentryAt, and this break's REENTRY proposal was not already declined (the
// number of such tracks, the longest gap and the largest discount) ... after an accepted re-entry it stays null until
// a new gap since reentryAt gives a discount above 0"; [PRO 2.15], [PRO 7] "reentryDue in the sync report after a
// 60-day gap", "a declined one gives no reentryDue for the rest of its break"; E12, edge cases 52, 68).
// DESIGN.md 4.15's table does not list the export that computes it; the package's reentryDue(plan, {runAt, db, rules,
// resolution}) is read here. Discounts by [STR 2.7]'s knots: 45 days 0.1 x 24 / 35 = 6.857 %; 60 days 0.1 + 0.1 x 4 /
// 126 = 10.317 %. The design does not fix how discountPct is rounded, so it is compared to within half a point.

function due(plan, runAt) {
  assert.deepEqual(planProblems(plan), [], 'the plan matches plan.schema.json');
  const db = makeDatabase();
  return api('reentryDue')(deepFreeze(structuredClone(plan)), { runAt, db, rules: R, resolution: makeResolution(db) });
}

function assertDue(actual, expected) {
  assert.notEqual(actual, null, 'a re-entry is due');
  assert.equal(actual.tracks, expected.tracks, 'tracks');
  assert.equal(actual.gapDays, expected.gapDays, 'gapDays');
  assert.ok(Math.abs(actual.discountPct - expected.discountPct) <= 0.5, `discountPct ${actual.discountPct}, expected about ${expected.discountPct}`);
}

describe('reentryDue in the sync report (DESIGN.md 5.3, [PRO 2.15])', () => {
  const untrained = () => e12Plan({ squatLast: '2026-09-01T17:00:00Z' });

  test('a plan last trained 60 days before runAt: both tracks, gap 60 days, about 10.3 % (E12 "60 days ... d = 0.1032")', () => {
    assertDue(due(untrained(), '2026-10-31T09:00:00Z'), { tracks: 2, gapDays: 60, discountPct: 10.317 });
  });

  test('E12 nothing-new variant: the run on 10-16 reports the 45-day gap, about 6.9 %', () => {
    assertDue(due(untrained(), '2026-10-16T09:00:00Z'), { tracks: 2, gapDays: 45, discountPct: 6.857 });
  });

  test('only the tracks with a discount count: squat trained 14 days ago is not one of them', () => {
    assertDue(due(e12Plan({ squatLast: '2026-10-02T17:00:00Z' }), '2026-10-16T09:00:00Z'), { tracks: 1, gapDays: 45, discountPct: 6.857 });
  });

  test('no gap above 21 days: null', () => {
    const plan = e12Plan({ squatLast: '2026-10-10T17:00:00Z', benchSpec: { lastExposureAt: '2026-10-08T17:00:00Z' } });
    assert.equal(due(plan, '2026-10-16T09:00:00Z'), null);
  });

  test('a declined REENTRY gives null for the rest of its break', () => {
    const offer = runRecalc({ plan: untrained(), exposures: [], runAt: '2026-10-16T09:00:00Z' });
    const id = reentryProposals(offer)[0].proposalId;
    const declined = runRecalc({ plan: untrained(), exposures: [], runAt: '2026-10-16T09:00:00Z', decisions: { [id]: { action: 'decline' } } });
    assert.equal(due(declined.plan, '2026-10-17T09:00:00Z'), null, 'the next day');
    assert.equal(due(declined.plan, '2026-11-20T09:00:00Z'), null, 'weeks later, still the same break');
  });

  test('an accepted REENTRY: null a week later (edge case 68); a new 60-day gap from reentryAt is due again', () => {
    const offer = runRecalc({ plan: untrained(), exposures: [], runAt: '2026-10-16T09:00:00Z' });
    const id = reentryProposals(offer)[0].proposalId;
    const accepted = runRecalc({ plan: untrained(), exposures: [], runAt: '2026-10-16T09:00:00Z', decisions: { [id]: { action: 'accept' } } });
    assert.equal(due(accepted.plan, '2026-10-23T09:00:00Z'), null, '7 days from reentryAt: d = 0');
    assertDue(due(accepted.plan, '2026-12-15T09:00:00Z'), { tracks: 2, gapDays: 60, discountPct: 10.317 });
  });
});

describe('REENTRY in a run with check-in input but no new exposure ([PRO 2.13], [PRO 2.15], [PRO 7], edge case 61)', () => {
  test('nothing new followed by a pain report: a normal run that still lists the same REENTRY and applies no discount', () => {
    const head = e12Plan({ squatLast: '2026-09-01T17:00:00Z' });
    const nothing = runRecalc({ plan: head, exposures: [], runAt: '2026-10-16T09:00:00Z' });
    const [offer] = reentryProposals(nothing);
    const pain = { pain: [{ region: 'shoulder', status: 'new', quality: 'mild', exercises: [] }] };
    const candidate = runRecalc({ plan: head, exposures: [], runAt: '2026-10-16T09:00:00Z', checkin: pain });
    assert.notEqual(candidate.kind, 'none', 'the pain report makes it a normal run');
    const listed = reentryProposals(candidate);
    assert.deepEqual(listed.map((p) => p.proposalId), [offer.proposalId], 'the REENTRY of this break, with its id');
    assert.equal(listed[0].status, 'open');
    const bench = track(candidate, BENCH);
    assert.equal(bench.rx.load, 8000, 'no discount without a yes');
    assert.equal(bench.ceiling, null);
    assert.equal(bench.reentryAt, null);
    assert.equal(itemsOf(candidate, 'REENTRY').length, 0);
    assert.equal(bench.state, 'PAIN_HOLD', 'the pain report is handled in the same run');
    assert.deepEqual(uncoveredPaths(head.prescription, candidate.plan.prescription, candidate.changelog), []);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// A track that was never performed ([PRO 2.15] "The gap start is the later of the track's last exposure (any,
// including evidence-only ones; if it was never performed, when its current load was set) and its reentryAt";
// S4-14-R08). Bench and squat in sessions A, B and C, last trained 2026-11-20, the plan first applied 2026-06-01. A
// chest focus reported at the check-in of 2026-11-24 is a case (a) restructure ([PRO 2.22] step 5): the generator's
// option, which the candidate holds, adds Chest Press (Machine) 3 x 8-12 at 50 kg to session C. The next run, on
// 2026-12-04, brings a workout of bench and squat on 12-01 and none of the chest press. Its gap, by [STR 2.7]:
//   from when its load was set, 2026-11-24: 10 days, no discount (none up to 21 days);
//   for the same press in the plan since its first apply: 186 days, 0.20 + 0.10 x (186 - 182) / 183 = 0.2022, halved
//   because bench, of the same push_horizontal pattern, was trained on 12-01: 0.1011, so 50 x 0.8989 = 44.9 -> 40 kg on
//   the 5 kg stack, ceiling 50 kg.

describe('a track never performed measures its gap from when its load was set ([PRO 2.15], S4-14-R08)', () => {
  const PRESS = 'tr-7EB3F7C3-1';
  const pressTrack = () => makeTrack({
    templateId: '7EB3F7C3', entryId: 'chest_press_machine', grid: GRID.STACK, range: [8, 12], effort: [1, 2], load: 5000, target: 8,
    slots: ['C2'], role: 'accessory', lastExposureAt: null,
  });
  const pressSlot = () => makeSlot({ key: 'C2', entryId: 'chest_press_machine', templateId: '7EB3F7C3' });
  const focus = { kind: 'muscle', muscles: ['chest'], preferEmphasis: [] };
  function trainedPlan({ withPress = false } = {}) {
    const tracks = [
      makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: 8000, target: 10, slots: ['A0', 'B0', 'C0'], lastExposureAt: '2026-11-20T17:00:00Z' }),
      makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], effort: [1, 2], load: 10000, target: 7, slots: ['A1', 'B1', 'C1'], lastExposureAt: '2026-11-20T17:00:00Z' }),
      ...(withPress ? [pressTrack()] : []),
    ];
    const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
      makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
      makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939' }),
      ...(withPress && k === 'C' ? [pressSlot()] : []),
    ]));
    return makePlan({
      tracks, sessions, profile: withPress ? { focus } : {}, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' },
      runtime: { activeFrom: '2026-06-01T10:00:00Z' }, header: { createdAt: '2026-11-21T09:00:00Z' },
    });
  }
  // The chest focus's restructure adds the press to session C; every other restructure (the fewer-days one that an empty
  // 28-day window makes due, [PRO 2.13]) is offered with the current layout.
  const generator = () => recordingGenerator({
    restructure: (args) => {
      const p = clone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
      if (args.kind === 'PROFILE_RESTRUCTURE') {
        p.sessions[2].slots.push(pressSlot());
        p.sessions[2].agreedCount = 3;
        p.tracks[PRESS] = pressTrack();
      }
      return { options: [{ id: 'GENERATED', prescription: p, validatorOk: true }], recommended: 'GENERATED' };
    },
  });
  const later = [
    makeExposure({ id: 'w-1201', slot: 'A0', trackId: BENCH, at: '2026-12-01T17:00:00Z', sets: at(80, 10, 10, 10) }),
    makeExposure({ id: 'w-1201', slot: 'A1', trackId: SQUAT, at: '2026-12-01T17:00:00Z', sets: at(100, 8, 8, 8) }),
  ];

  test('brought in by the restructure of 2026-11-24 and not trained since: on 2026-12-04 its 10-day gap gives no discount', () => {
    const restructured = runRecalc({ plan: trainedPlan(), exposures: [], runAt: '2026-11-24T09:00:00Z', generator: generator(), profileChanges: { focus } });
    assert.equal(restructured.plan.prescription.tracks[PRESS]?.rx.load, 5000, 'the candidate holds the option with the chest press');
    const candidate = runRecalc({ plan: commit(restructured), exposures: later, runAt: '2026-12-04T09:00:00Z', generator: generator() });
    const press = track(candidate, PRESS);
    assert.equal(press.rx.load, 5000);
    assert.equal(press.ceiling, null);
    assert.equal(press.reentryAt, null);
    assert.equal(itemsOf(candidate, 'REENTRY', PRESS).length, 0, 'no REENTRY item for the chest press');
  });

  test('the same press in the plan since its first apply (2026-06-01), never trained: 186 days, discounted to 40 kg under a 50 kg ceiling', () => {
    const candidate = runRecalc({ plan: trainedPlan({ withPress: true }), exposures: later, runAt: '2026-12-04T09:00:00Z', generator: generator() });
    const press = track(candidate, PRESS);
    assert.equal(press.rx.load, 4000);
    assert.equal(press.ceiling, 5000);
    sameInstant(press.reentryAt, '2026-12-04T09:00:00Z');
    assert.equal(itemsOf(candidate, 'REENTRY', PRESS).length, 1);
    assert.equal(itemsOf(candidate, 'REENTRY', BENCH).length, 0, 'bench, trained 11 days before 12-01, is not discounted');
  });
});
