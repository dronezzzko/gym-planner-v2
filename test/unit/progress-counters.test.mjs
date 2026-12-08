// Counters, stalls, placeholders, skips, calibration and ceilings through decide() ([PRO 2.3] T3, T4, T6, T7, T10,
// T12, [PRO 2.11], [PRO 2.12] ids, [PRO 2.14] build-back, [PRO 2.15] ceilings, E2, E6, E11; edge cases 18, 26).
//
// Improvement walk, over usable exposures that are neither partial nor placeholders: an exposure improves when it is
// not BELOW and its anchor is harder than blockBest.load by more than tol, or within tol with more total reps, or
// there is no blockBest; improved -> blockBest := (A, total), noProgress := 0, noProgressSince := none; otherwise
// noProgress + 1 and noProgressSince := this workout if none. Stall: noProgress >= 3 (4 with a lean goal), at least
// 14 days from noProgressSince to the last exposure -> STALL (NO_PROGRESS); also STALL (REPEATED_REDUCTIONS) when two
// load drops happen within the track's last 6 exposures. Ids: "pr-" + 12 hex of sha256(canonical({kind, scope,
// trigger})), the trigger of a stall being {since: noProgressSince}.
//
// E6: Lat Pulldown (Cable) 6A6C31A5, STACK, 3 x 8-12, RIR 1-2; in force 55 kg, target 10 (top(55) = 12); blockBest
// (55 kg, 27); p1 (2026-11-02), p2 (11-09), p3 (11-16): 55 x 10, 9, 8 each.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, R, api, assertDecision, at, carried, clone, decideContext, makeExposure, makeRules, makeTrack, proposalOf, questionOf,
  runChain, runDecide, sameInstant, timed,
} from './progress-harness.test.mjs';

const LAT_ID = 'tr-6A6C31A5-1';
const pulldown = (spec = {}) => makeTrack({
  templateId: '6A6C31A5', entryId: 'lat_pulldown_cable', grid: GRID.STACK, range: [8, 12], effort: [1, 2], load: 5500,
  target: 10, blockBest: { load: 5500, sum: 27 }, ...spec,
});
const lat = (id, date, reps, extra = {}) => makeExposure({ id, trackId: LAT_ID, at: `${date}T17:00:00Z`, sets: at(55, ...reps), ...extra });
const P1 = () => lat('p1', '2026-11-02', [10, 9, 8]);
const P2 = () => lat('p2', '2026-11-09', [10, 9, 8]);
const P3 = () => lat('p3', '2026-11-16', [10, 9, 8]);

describe('E6: a stall opens one proposal with a content-derived id', () => {
  test('p1, p2, p3 in one run: HOLD (REPEAT), noProgress 3 since p1, STALL (NO_PROGRESS) pr-cf7d4ebce70d', () => {
    const result = runDecide(pulldown(), [P1(), P2(), P3()]);
    assertDecision(result, {
      kind: 'HOLD', reason: 'REPEAT', load: 5500, target: 10, state: 'STALLED',
      counters: { noProgress: 3, noProgressSince: 'p1' }, blockBest: { load: 5500, sum: 27 },
    });
    const p = proposalOf(result, 'STALL');
    assert.equal(p.proposalId, 'pr-cf7d4ebce70d');
    assert.deepEqual(p.scope, { trackId: LAT_ID });
    assert.deepEqual(p.trigger, { since: 'p1' });
    assert.equal(p.reason.code, 'NO_PROGRESS');
    assert.equal(p.status, 'open');
    assert.equal(result.stateAfter.pending, 'pr-cf7d4ebce70d');
  });

  test('one run per workout: noProgress 1, 2, 3, and the third run opens the same id', () => {
    const [r1, r2, r3] = runChain(pulldown(), [[P1()], [P2()], [P3()]]);
    assertDecision(r1, { kind: 'HOLD', counters: { noProgress: 1, noProgressSince: 'p1' }, state: 'PROGRESSING', proposals: [] });
    assertDecision(r2, { kind: 'HOLD', counters: { noProgress: 2, noProgressSince: 'p1' }, state: 'PROGRESSING', proposals: [] });
    assertDecision(r3, { kind: 'HOLD', counters: { noProgress: 3 }, state: 'STALLED' });
    assert.equal(proposalOf(r3, 'STALL').proposalId, 'pr-cf7d4ebce70d');
  });

  test('a lean goal needs a fourth exposure ([PRO 2.11]: 4 when the goals include lean)', () => {
    const lean = () => decideContext({ goals: ['lean'] });
    const three = runDecide(pulldown(), [P1(), P2(), P3()], lean());
    assertDecision(three, { kind: 'HOLD', counters: { noProgress: 3 }, state: 'PROGRESSING', proposals: [] });
    const four = runDecide(pulldown(), [P1(), P2(), P3(), lat('p4', '2026-11-23', [10, 9, 8])], lean());
    assertDecision(four, { counters: { noProgress: 4, noProgressSince: 'p1' }, state: 'STALLED' });
    const p = proposalOf(four, 'STALL');
    assert.deepEqual(p.trigger, { since: 'p1' });
    assert.equal(p.proposalId, 'pr-cf7d4ebce70d');
  });

  test('three non-improving exposures within 13 days are not yet a stall; the fourth at 14 days is', () => {
    const short = [lat('p1', '2026-11-02', [10, 9, 8]), lat('p2', '2026-11-06', [10, 9, 8]), lat('p3', '2026-11-15', [10, 9, 8])];
    const notYet = runDecide(pulldown(), short);
    assertDecision(notYet, { counters: { noProgress: 3 }, state: 'PROGRESSING', proposals: [] });
    const now = runDecide(pulldown(), [...short, lat('p4', '2026-11-16', [10, 9, 8])]);
    assertDecision(now, { counters: { noProgress: 4 }, state: 'STALLED' });
    assert.equal(proposalOf(now, 'STALL').proposalId, 'pr-cf7d4ebce70d');
  });

  // Stage 6 P1F-01: the 14 days are whole UTC calendar days between the workouts' dates, never a floor of elapsed time.
  const latAt = (id, instantText) => makeExposure({ id, trackId: LAT_ID, at: instantText, sets: at(55, 10, 9, 8) });

  test('P1F-01: a last exposure a few seconds earlier in the day than the streak start, 14 calendar days later, is a stall', () => {
    const result = runDecide(pulldown(), [
      latAt('p1', '2026-11-02T17:23:16Z'), latAt('p2', '2026-11-09T17:30:02Z'), latAt('p3', '2026-11-16T17:23:13Z'),
    ]);
    assertDecision(result, { kind: 'HOLD', counters: { noProgress: 3, noProgressSince: 'p1' }, state: 'STALLED' });
    const p = proposalOf(result, 'STALL');
    assert.equal(p.proposalId, 'pr-cf7d4ebce70d');
    assert.equal(p.reason.code, 'NO_PROGRESS');
    assert.equal(p.reason.params.spanDays, 14);
  });

  test('P1F-01: a 3-day plan run one workout per run, same weekday 14 days apart at varying clock times, opens the stall', () => {
    const groups = [
      [latAt('p1', '2026-11-02T18:10:00Z')], [latAt('p2', '2026-11-09T19:45:00Z')], [latAt('p3', '2026-11-16T17:05:00Z')],
    ];
    const runAts = ['2026-11-03T09:00:00Z', '2026-11-10T09:00:00Z', '2026-11-17T09:00:00Z'];
    const [r1, r2, r3] = runChain(pulldown(), groups, (i) => decideContext({ runAt: runAts[i] }));
    assertDecision(r1, { counters: { noProgress: 1, noProgressSince: 'p1' }, state: 'PROGRESSING', proposals: [] });
    assertDecision(r2, { counters: { noProgress: 2, noProgressSince: 'p1' }, state: 'PROGRESSING', proposals: [] });
    assertDecision(r3, { counters: { noProgress: 3, noProgressSince: 'p1' }, state: 'STALLED' });
    const p = proposalOf(r3, 'STALL');
    assert.equal(p.proposalId, 'pr-cf7d4ebce70d');
    assert.equal(p.reason.params.spanDays, 14);
  });

  test('P1F-01: 13 calendar days are not yet a stall, even when they cover nearly 14 x 24 h', () => {
    const result = runDecide(pulldown(), [
      latAt('p1', '2026-11-02T00:05:00Z'), latAt('p2', '2026-11-09T12:00:00Z'), latAt('p3', '2026-11-15T23:55:00Z'),
    ]);
    assertDecision(result, { counters: { noProgress: 3, noProgressSince: 'p1' }, state: 'PROGRESSING', proposals: [] });
  });

  test('the stall threshold reads the rules file: progression.stall.exposures 4 needs a fourth exposure', () => {
    const rules = makeRules({
      'progression.stall': {
        exposures: 4, exposuresLean: 5, minSpanDays: 14, repeatedReductions: [2, 6], variationAfterWeeks: 12, snoozeExposures: 3,
      },
    });
    const result = runDecide(pulldown(), [P1(), P2(), P3()], decideContext(), rules);
    assertDecision(result, { counters: { noProgress: 3 }, state: 'PROGRESSING', proposals: [] }, rules);
  });

  test('T10: an improved exposure on a STALLED track withdraws the stall and resets the streak', () => {
    const stalled = pulldown({
      state: 'STALLED', pending: 'pr-cf7d4ebce70d', counters: { noProgress: 3, noProgressSince: 'p1' },
    });
    const result = runDecide(stalled, [lat('p4', '2026-11-23', [11, 10, 10])]);
    assertDecision(result, {
      kind: 'REPS_UP', target: 11, state: 'PROGRESSING', counters: { noProgress: 0, noProgressSince: null },
      blockBest: { load: 5500, sum: 31 },
    });
    assert.equal(result.stateAfter.pending, null);
  });
});

describe('the improvement walk ([PRO 2.11], E2)', () => {
  test('no blockBest: the first full exposure improves and becomes the block best', () => {
    const result = runDecide(pulldown({ blockBest: null, counters: { noProgress: 2, noProgressSince: 'p0' } }), [P1()]);
    assertDecision(result, { blockBest: { load: 5500, sum: 27 }, counters: { noProgress: 0, noProgressSince: null } });
  });

  test('the same load with more total reps improves; the same total does not', () => {
    const more = runDecide(pulldown(), [lat('p1', '2026-11-02', [10, 10, 8])]);
    assertDecision(more, { blockBest: { load: 5500, sum: 28 }, counters: { noProgress: 0 } });
    const same = runDecide(pulldown(), [lat('p1', '2026-11-02', [11, 9, 7])]);
    assertDecision(same, { blockBest: { load: 5500, sum: 27 }, counters: { noProgress: 1, noProgressSince: 'p1' } });
  });

  test('a lighter anchor never improves, even with more reps', () => {
    const result = runDecide(pulldown(), [makeExposure({ id: 'p1', trackId: LAT_ID, at: '2026-11-02T17:00:00Z', sets: at(50, 12, 12, 11) })]);
    assertDecision(result, { kind: 'HOLD', reason: 'LIGHTER_ONCE', counters: { noProgress: 1, lighterStreak: 1 } });
  });

  test('a BELOW exposure never improves', () => {
    const result = runDecide(pulldown({ blockBest: null }), [lat('p1', '2026-11-02', [7, 7, 6])]);
    assertDecision(result, { reason: 'BELOW_ONCE', blockBest: null, counters: { noProgress: 1, belowStreak: 1 } });
  });

  test('a LOAD_DOWN clears blockBest and noProgress; a LOAD_UP keeps blockBest', () => {
    const down = runDecide(pulldown({ counters: { noProgress: 2, noProgressSince: 'p0' } }), [
      lat('p1', '2026-11-02', [7, 7, 6]), lat('p2', '2026-11-05', [7, 6, 6]),
    ]);
    // min(floor(55 x 0.9 = 49.5) = 45, below(55) = 50) = 45 on the 5 kg stack.
    assertDecision(down, { kind: 'LOAD_DOWN', load: 4500, blockBest: null, counters: { noProgress: 0, noProgressSince: null } });
    const up = runDecide(pulldown({ target: 11 }), [lat('p1', '2026-11-02', [12, 12, 12])]);
    assertDecision(up, { kind: 'LOAD_UP', load: 6000, target: 8, blockBest: { load: 5500, sum: 36 }, counters: { noProgress: 0 } });
  });
});

describe('repeated reductions ([PRO 2.11] "two LOAD_DOWN within the last 6 exposures")', () => {
  test('E3 then two more exposures below the range: the second LOAD_DOWN opens STALL (REPEATED_REDUCTIONS)', () => {
    const squat = makeTrack({
      templateId: 'D04AC939', trackId: 'tr-D04AC939-1', grid: GRID.BAR, range: [6, 10], effort: [1, 3], load: 10250, target: 6,
    });
    const sq = (id, d, kg, reps) => makeExposure({ id, trackId: 'tr-D04AC939-1', at: `2026-11-${d}T17:00:00Z`, sets: at(kg, ...reps) });
    const [r1, r2, r3] = runChain(squat, [
      [sq('w-301', '03', 102.5, [5, 5, 4])],
      [sq('w-302', '06', 102.5, [5, 4, 4])],
      [sq('w-303', '10', 90, [5, 5, 4]), sq('w-304', '13', 90, [5, 4, 4])],
    ]);
    assertDecision(r1, { kind: 'HOLD', reason: 'BELOW_ONCE' });
    assertDecision(r2, { kind: 'LOAD_DOWN', load: 9000, proposals: [] });
    // min(floor(90 x 0.9 = 81) = 80, below(90) = 87.5) = 80.
    assertDecision(r3, { kind: 'LOAD_DOWN', load: 8000, state: 'STALLED' });
    const p = proposalOf(r3, 'STALL');
    assert.equal(p.reason.code, 'REPEATED_REDUCTIONS');
    // Fatigue signs rank first: one set fewer (3 -> 2 sets still leaves 2).
    assert.equal(p.recommended, 'SET_COUNT');
  });
});

describe('placeholders: sets ticked without typing (E6 ticked variant, edge case 18)', () => {
  const ticked = () => pulldown({ target: 8 });
  const tick = (id, date) => lat(id, date, [8, 8, 8], { placeholder: true });

  test('three ticked exposures in one run: no stall, no target raise, placeholderStreak 3, one TICKED_DEFAULTS question', () => {
    const result = runDecide(ticked(), [tick('p1', '2026-11-02'), tick('p2', '2026-11-09'), tick('p3', '2026-11-16')]);
    assertDecision(result, {
      kind: 'HOLD', target: 8, load: 5500, state: 'PROGRESSING', proposals: [], questions: ['TICKED_DEFAULTS'],
      counters: { noProgress: 0, placeholderStreak: 3 },
    });
    const q = questionOf(result, 'TICKED_DEFAULTS');
    assert.equal(q.scope.trackId, LAT_ID);
    assert.deepEqual([...q.options].sort(), ['REAL_REPS', 'TICKED']);
    assert.equal(q.default, 'REAL_REPS');
  });

  test('one run per ticked workout: the question comes at the second exposure and is asked once per streak', () => {
    const [r1, r2, r3] = runChain(ticked(), [[tick('p1', '2026-11-02')], [tick('p2', '2026-11-09')], [tick('p3', '2026-11-16')]]);
    assertDecision(r1, { kind: 'HOLD', counters: { placeholderStreak: 1, noProgress: 0 }, questions: [] });
    assertDecision(r2, { kind: 'HOLD', counters: { placeholderStreak: 2, noProgress: 0 }, questions: ['TICKED_DEFAULTS'] });
    assertDecision(r3, { kind: 'HOLD', counters: { placeholderStreak: 3, noProgress: 0 }, questions: [], proposals: [] });
  });

  test('a typed exposure ends the streak', () => {
    const [, r2] = runChain(ticked(), [[tick('p1', '2026-11-02')], [lat('p2', '2026-11-09', [9, 8, 8])]]);
    assert.equal(r2.stateAfter.counters.placeholderStreak, 0);
  });
});

describe('skips ([PRO 2.11], T12)', () => {
  test('any exposure of the track resets skipStreak', () => {
    const result = runDecide(pulldown({ counters: { skipStreak: 1 } }), [P1()]);
    assert.equal(result.stateAfter.counters.skipStreak, 0);
  });

  test('even an evidence-only (incomplete) exposure resets skipStreak', () => {
    const result = runDecide(pulldown({ counters: { skipStreak: 1 } }), [lat('p1', '2026-11-02', [10])]);
    assert.equal(result.stateAfter.counters.skipStreak, 0);
  });

  test('T12: an exposure on a SKIP_REVIEW track withdraws the review and returns to its previous state', () => {
    const review = pulldown({ state: 'SKIP_REVIEW', pending: 'pr-0123456789ab', counters: { skipStreak: 2 } });
    const result = runDecide(review, [P1()]);
    assertDecision(result, { state: 'PROGRESSING', counters: { skipStreak: 0 } });
    assert.equal(result.stateAfter.pending, null);
  });
});

describe('calibration ([PRO 2.3] T3, T4)', () => {
  const calibrating = (spec = {}) => makeTrack({
    templateId: '79D0BB3A', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: null, state: 'CALIBRATING', ...spec,
  });
  const b = (id, d, sets) => makeExposure({ id, trackId: 'tr-79D0BB3A-1', at: `2026-11-${d}T17:00:00Z`, sets });

  test('T4: no usable load counts a calibration run; the second asks FIND_WORKING_WEIGHT', () => {
    const [r1, r2] = runChain(calibrating(), [[b('w-1', '02', at(null, 10, 10, 10))], [b('w-2', '05', at(null, 10, 10, 10))]]);
    assertDecision(r1, { kind: 'HOLD', load: null, state: 'CALIBRATING', counters: { calibrationRuns: 1 }, questions: [] });
    assertDecision(r2, { kind: 'HOLD', load: null, state: 'CALIBRATING', counters: { calibrationRuns: 2 } });
    assert.equal(questionOf(r2, 'FIND_WORKING_WEIGHT').scope.trackId, 'tr-79D0BB3A-1');
  });

  test('T3: a usable exposure anchors the load (REBASED, CALIBRATED), even after calibration runs', () => {
    const result = runDecide(calibrating({ counters: { calibrationRuns: 1 } }), [b('w-3', '08', at(50, 9, 9, 8))]);
    // top(50) = 12; 9, 9, 8 is in the range, weakest 8 -> target 9.
    assertDecision(result, { kind: 'REBASED', reason: 'CALIBRATED', load: 5000, target: 9, state: 'PROGRESSING' });
  });

  test('a calibrating track whose first exposure is at the top of the range loads up from it', () => {
    const result = runDecide(calibrating(), [b('w-4', '08', at(40, 12, 12, 12))]);
    assertDecision(result, { kind: 'LOAD_UP', load: 4250, target: 8, state: 'PROGRESSING' });
  });
});

describe('ceilings: build-back after a pain hold or a gap (E11, [PRO 2.14], [PRO 2.15])', () => {
  const OHP_ID = 'tr-7B8D84E8-1';
  const press = (load, spec = {}) => makeTrack({
    templateId: '7B8D84E8', entryId: 'overhead_press_barbell', grid: GRID.BAR, range: [6, 10], effort: [1, 2], load, target: 6,
    ceiling: 5000, ...spec,
  });
  const top10 = (id, d, kg) => makeExposure({ id, trackId: OHP_ID, at: `2026-11-${d}T17:00:00Z`, sets: at(kg, 10, 10, 10) });

  test('a re-entry ceiling (no pain build-back mark): from 40 kg under 50 kg, each top-of-range exposure adds one step: 42.5, 45, 47.5, then 50 and the ceiling clears', () => {
    const results = runChain(press(4000), [
      [top10('w-1', '02', 40)], [top10('w-2', '05', 42.5)], [top10('w-3', '09', 45)], [top10('w-4', '12', 47.5)],
    ]);
    assert.deepEqual(results.map((r) => r.stateAfter.rx.load), [4250, 4500, 4750, 5000]);
    assert.deepEqual(results.map((r) => r.stateAfter.ceiling), [5000, 5000, 5000, null]);
    for (const r of results) assertDecision(r, { kind: 'LOAD_UP', target: 6 });
  });

  test('the build-back step is the rules file\'s buildBackSteps, capped at the ceiling: 2 steps 42.5 -> 47.5 -> 50 (not 52.5)', () => {
    const rules = makeRules({ 'progression.buildBackSteps': 2 });
    const results = runChain(press(4250), [[top10('w-1', '02', 42.5)], [top10('w-2', '05', 47.5)]], () => decideContext(), rules);
    assert.deepEqual(results.map((r) => r.stateAfter.rx.load), [4750, 5000]);
    assert.equal(results[1].stateAfter.ceiling, null);
  });

  test('a re-entry ceiling older than 28 days (from reentryAt) is cleared at the next decision', () => {
    const rules = makeRules({ 'progression.buildBackSteps': 2 });
    const bench = (spec) => makeTrack({
      templateId: '79D0BB3A', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: 7250, target: 8, ceiling: 8000,
      reentryAt: '2026-10-16T09:00:00Z', ...spec,
    });
    const ex = (date) => makeExposure({ id: 'w-1', trackId: 'tr-79D0BB3A-1', at: date, sets: at(72.5, 12, 12, 12) });
    // 35 days after reentryAt: the ceiling is stale, so the LOAD_UP is the ordinary one step (75 kg) and the ceiling is gone.
    const stale = runDecide(bench(), [ex('2026-11-19T17:00:00Z')], decideContext({ runAt: '2026-11-20T09:00:00Z' }), rules);
    assertDecision(stale, { kind: 'LOAD_UP', load: 7500 }, rules);
    assert.equal(stale.stateAfter.ceiling, null);
    // 20 days after reentryAt: the build-back moves two steps (77.5 kg) and keeps the ceiling.
    const fresh = runDecide(bench(), [ex('2026-11-04T17:00:00Z')], decideContext({ runAt: '2026-11-05T09:00:00Z' }), rules);
    assertDecision(fresh, { kind: 'LOAD_UP', load: 7750 }, rules);
    assert.equal(fresh.stateAfter.ceiling, 8000);
  });

  test('PAIN_HOLD: exposures under the pain reduction are evidence only; the base load never rises', () => {
    const held = press(5000, { state: 'PAIN_HOLD', ceiling: null, target: 8 });
    const result = runDecide(held, [top10('w-5', '16', 40), top10('w-6', '19', 40)]);
    assertDecision(result, { kind: 'HOLD', load: 5000, target: 8, state: 'PAIN_HOLD', proposals: [] });
    sameInstant(result.stateAfter.lastExposureAt, '2026-11-19T17:00:00Z');
  });
});

// D-096 (2), the owner's answer to D-065 ([PRO 2.14], E11): after a pain hold each pain-free step up closes half the
// remaining gap to the pre-hold load, rounded to the grid in the easier direction, at least one grid step, never above
// the pre-hold load. A pain build-back's ceiling carries the mark {kind: 'PAIN_BUILD_BACK', at, load} that the end of the
// hold sets (recalculate's T15) for the ceiling it set; a ceiling without it (a re-entry's) keeps one step per LOAD_UP.
// Before D-096 every build-back took one grid step, so each of these loads after the first step was one step lower.
describe('the pain build-back closes half the remaining gap per step up (D-096 (2), [PRO 2.14], E11)', () => {
  const OHP_ID = 'tr-7B8D84E8-1';
  const painMark = (load) => ({ kind: 'PAIN_BUILD_BACK', at: '2026-11-01T09:00:00Z', load });
  const press = (load, ceiling = 5000, spec = {}) => makeTrack({
    templateId: '7B8D84E8', entryId: 'overhead_press_barbell', grid: GRID.BAR, range: [6, 10], effort: [1, 2], load, target: 6,
    ceiling, counters: { loadDowns: [painMark(ceiling)] }, ...spec,
  });
  const top10 = (id, d, kg) => makeExposure({ id, trackId: OHP_ID, at: `2026-11-${d}T17:00:00Z`, sets: at(kg, 10, 10, 10) });
  const loadsOf = (results) => results.map((r) => r.stateAfter.rx.load);
  const marksOf = (track) => track.counters.loadDowns.filter((e) => e.kind === 'PAIN_BUILD_BACK');

  test('E11: from 40 kg under a 50 kg pain ceiling: 45 (half of 10), 47.5 (half of 5), then 48.75 rounds back to 47.5, so the one-step minimum gives 50 and the ceiling clears with its mark', () => {
    const results = runChain(press(4000), [[top10('w-1', '02', 40)], [top10('w-2', '05', 45)], [top10('w-3', '09', 47.5)]]);
    assert.deepEqual(loadsOf(results), [4500, 4750, 5000]);
    assert.deepEqual(results.map((r) => r.stateAfter.ceiling), [5000, 5000, null]);
    for (const r of results) assertDecision(r, { kind: 'LOAD_UP', target: 6 });
    assert.deepEqual(marksOf(results[2].stateAfter), [], 'clearing the ceiling drops the pain build-back mark');
    assert.ok(results[2].events.some((e) => e.kind === 'CEILING_CLEARED' && e.reason === 'REACHED'));
  });

  test('bench from 62.5 kg under an 80 kg pain ceiling on a 2.5 kg grid: 70 (71.25 rounded down), 75, 77.5, 80, four steps where one grid step each took seven', () => {
    const bench = makeTrack({
      templateId: '79D0BB3A', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: 6250, target: 8, ceiling: 8000,
      counters: { loadDowns: [painMark(8000)] },
    });
    const ex = (id, d, kg) => makeExposure({ id, trackId: 'tr-79D0BB3A-1', at: `2026-11-${d}T17:00:00Z`, sets: at(kg, 12, 12, 12) });
    const results = runChain(bench, [[ex('w-1', '02', 62.5)], [ex('w-2', '05', 70)], [ex('w-3', '09', 75)], [ex('w-4', '12', 77.5)]]);
    assert.deepEqual(loadsOf(results), [7000, 7500, 7750, 8000]);
    assert.equal(results[3].stateAfter.ceiling, null);
  });

  test('a dumbbell list grid (2 kg steps): from 20 kg under 30 kg: 24 (25 rounded down), 26 (27), 28, then 30', () => {
    const row = makeTrack({
      templateId: 'F1E57334', grid: GRID.DB, range: [8, 12], effort: [1, 2], load: 2000, target: 8, ceiling: 3000,
      counters: { loadDowns: [painMark(3000)] },
    });
    const ex = (id, d, kg) => makeExposure({ id, trackId: 'tr-F1E57334-1', at: `2026-11-${d}T17:00:00Z`, sets: at(kg, 12, 12, 12) });
    const results = runChain(row, [[ex('w-1', '02', 20)], [ex('w-2', '05', 24)], [ex('w-3', '09', 26)], [ex('w-4', '12', 28)]]);
    assert.deepEqual(loadsOf(results), [2400, 2600, 2800, 3000]);
  });

  test('assistance: from 40 kg under a 10 kg pain ceiling (less is harder): 25, 20 (17.5 rounded up, the easier way), 15, then 10', () => {
    const pullUp = makeTrack({
      templateId: '2C37EC5E', templateType: 'bodyweight_assisted', grid: GRID.ASSIST, range: [6, 10], effort: [1, 2], repsCap: 15,
      load: 4000, target: 6, bodyweight: 8000, ceiling: 1000, counters: { loadDowns: [painMark(1000)] },
    });
    const ex = (id, d, kg) => makeExposure({ id, trackId: 'tr-2C37EC5E-1', at: `2026-11-${d}T17:00:00Z`, sets: at(kg, 15, 15, 15) });
    const ctx = () => decideContext({ bodyweightC: 8000 });
    const results = runChain(pullUp, [[ex('w-1', '02', 40)], [ex('w-2', '05', 25)], [ex('w-3', '09', 20)], [ex('w-4', '12', 15)]], ctx);
    assert.deepEqual(loadsOf(results), [2500, 2000, 1500, 1000]);
    assert.equal(results[3].stateAfter.ceiling, null);
  });

  test('a linear track: a successful session steps up half the gap, 60 -> 70 under an 80 kg pain ceiling', () => {
    const squat = makeTrack({
      templateId: 'D04AC939', method: 'linear', range: [5, 5], effort: [2, 3], load: 6000, target: 5, ceiling: 8000,
      counters: { loadDowns: [painMark(8000)] },
    });
    const result = runDecide(squat, [makeExposure({ id: 'w-1', trackId: 'tr-D04AC939-1', at: '2026-11-02T17:00:00Z', sets: at(60, 5, 5, 5) })]);
    assertDecision(result, { kind: 'LOAD_UP_LINEAR', load: 7000 });
    assert.equal(result.stateAfter.ceiling, 8000);
  });

  test('a mark set for another ceiling (a ceiling something moved or carried since) is no pain build-back: one step, 42.5', () => {
    const result = runDecide(press(4000, 5000, { counters: { loadDowns: [painMark(5500)] } }), [top10('w-1', '02', 40)]);
    assertDecision(result, { kind: 'LOAD_UP', load: 4250 });
  });

  test('a pain ceiling off the grid (only a changed grid leaves one) with no grid load between: the one step is taken, then the ceiling is reached', () => {
    const result = runDecide(press(4000, 4200), [top10('w-1', '02', 40)]);
    assertDecision(result, { kind: 'LOAD_UP', load: 4250 });
    assert.equal(result.stateAfter.ceiling, null);
  });

  test('nextStep, the note\'s and the preview\'s next load, reads the same rule: 45 kg from 40 under 50, 42.5 without the mark', () => {
    const nextStep = api('nextStep');
    assert.equal(nextStep(press(4000), R).load, 4500);
    assert.equal(nextStep(press(4000, 5000, { counters: { loadDowns: [] } }), R).load, 4250);
  });

  // R-06-001: the share is the rules file's progression.painBuildBackShareBp (the owner's 5000 bp), not a number in the
  // engine's code. Bench at 62.5 kg under an 80 kg pain ceiling, a 17.5 kg gap: 2,500 bp aims at 66.875 and rounds down
  // to 65; 7,500 bp aims at 75.625 and rounds down to 75; 10,000 bp goes straight back to 80 (D-065 option (c)) and
  // clears the ceiling; 1 bp aims below the next grid load, so the one-step minimum gives 65. With the shipped 5,000 bp
  // every one of these is 70 kg.
  test('the share comes from the rules file (progression.painBuildBackShareBp): bench 62.5 under 80 kg -> 65 at 2,500 bp, 75 at 7,500, 80 at 10,000 (ceiling cleared), 65 at 1 bp', () => {
    const bench = makeTrack({
      templateId: '79D0BB3A', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: 6250, target: 8, ceiling: 8000,
      counters: { loadDowns: [painMark(8000)] },
    });
    const ex = makeExposure({ id: 'w-1', trackId: 'tr-79D0BB3A-1', at: '2026-11-02T17:00:00Z', sets: at(62.5, 12, 12, 12) });
    const cases = [[2500, 6500, 8000], [7500, 7500, 8000], [10000, 8000, null], [1, 6500, 8000], [5000, 7000, 8000]];
    for (const [share, load, ceiling] of cases) {
      const rules = makeRules({ 'progression.painBuildBackShareBp': share });
      const result = runDecide(bench, [ex], decideContext(), rules);
      assertDecision(result, { kind: 'LOAD_UP', load }, rules);
      assert.equal(result.stateAfter.ceiling, ceiling, `ceiling at ${share} bp`);
      assert.equal(api('nextStep')(bench, rules).load, load, `nextStep at ${share} bp`);
    }
  });

  test('a re-entry ceiling ignores the pain share: one grid step at any progression.painBuildBackShareBp', () => {
    const rules = makeRules({ 'progression.painBuildBackShareBp': 10000 });
    const result = runDecide(press(4000, 5000, { counters: { loadDowns: [] } }), [top10('w-1', '02', 40)], decideContext(), rules);
    assertDecision(result, { kind: 'LOAD_UP', load: 4250 }, rules);
  });
});

// setCeiling and clearCeiling ([PRO 2.14], [PRO 2.15]; D-096 (2)): which ceilings are a pain build-back's.
describe('setCeiling: a pain hold\'s end marks its ceiling as a pain build-back\'s; a re-entry never does (D-096 (2))', () => {
  const AT = '2026-11-20T09:00:00Z';
  const marks = (track) => track.counters.loadDowns.filter((e) => e.kind === 'PAIN_BUILD_BACK');
  const bench = (ceiling, loadDowns = []) => makeTrack({ load: 6250, ceiling, counters: { loadDowns } });
  const set = (track, load, opts) => api('setCeiling')(clone(track), load, AT, opts);

  test('no ceiling before: the pain end sets 80 kg and marks it for 80 kg', () => {
    const t = set(bench(null), 8000, { pain: true });
    assert.equal(t.ceiling, 8000);
    assert.deepEqual(marks(t), [{ kind: 'PAIN_BUILD_BACK', at: AT, load: 8000 }]);
    assert.equal(api('painBuildBack')(t), true);
  });

  test('a lower re-entry ceiling before: the pre-hold load is the ceiling, marked', () => {
    const t = set(bench(7500), 8000, { pain: true });
    assert.equal(t.ceiling, 8000);
    assert.equal(api('painBuildBack')(t), true);
  });

  test('a higher re-entry ceiling before: it stays the ceiling, with the re-entry rule (no mark)', () => {
    const t = set(bench(9000), 8000, { pain: true });
    assert.equal(t.ceiling, 9000);
    assert.deepEqual(marks(t), []);
    assert.equal(api('painBuildBack')(t), false);
  });

  test('a higher earlier pain ceiling before: it stays, and stays a pain build-back\'s', () => {
    const t = set(bench(9000, [{ kind: 'PAIN_BUILD_BACK', at: '2026-11-01T09:00:00Z', load: 9000 }]), 8000, { pain: true });
    assert.equal(t.ceiling, 9000);
    assert.deepEqual(marks(t), [{ kind: 'PAIN_BUILD_BACK', at: AT, load: 9000 }]);
  });

  test('a re-entry over a pain build-back drops the mark: the build-back after a gap takes one step at a time', () => {
    const t = set(bench(8000, [{ kind: 'PAIN_BUILD_BACK', at: '2026-11-01T09:00:00Z', load: 8000 }]), 7000);
    assert.equal(t.ceiling, 8000);
    assert.deepEqual(marks(t), []);
  });

  test('clearCeiling drops the mark with the ceiling', () => {
    const t = api('clearCeiling')(set(bench(null), 8000, { pain: true }));
    assert.equal(t.ceiling, null);
    assert.deepEqual(marks(t), []);
    assert.equal(api('painBuildBack')(t), false);
  });
});

// Stage 6 finding P3-04 (§6 Injuries "lower the loads"): on a track a slot of which works around a reported injury
// (DecideContext `reserved`: a reported region's caution or the injury reserve), a stall's CHANGE_REP_RANGE only moves to
// a database range at or above the current one whose re-anchored load is no heavier. E6's pulldown (55 kg, 8-12, 55 x
// 10, 9, 8 three times) with the alternatives [[6, 10], [10, 15]]: unreserved, the first other range is 6-10,
// re-anchored to floor(5500 x (30 + 9 + 1) / (30 + 6 + 1 + 1)) = 5789 -> 55 kg (heavier relative to its range); reserved,
// 10-15 at floor(5500 x 40 / 42) = 5238 -> 50 kg, lighter. With only [[6, 10]] a reserved track is offered no range change.
describe('a stall on a track that works around an injury offers no lower, heavier range (Stage 6 P3-04)', () => {
  const entry = (alternatives) => ({ id: 'lat_pulldown_cable', coaching: { rangeAlternatives: alternatives }, repsCap: 15 });
  const stallWith = (alternatives, reserved) => proposalOf(runDecide(pulldown(), [P1(), P2(), P3()], decideContext({ entry: entry(alternatives), reserved })), 'STALL');
  const rangeOf = (p) => p.options.find((o) => o.id === 'CHANGE_REP_RANGE')?.effect ?? null;

  // Stage 6 findings N7 and P1R-04: the effect carries the range shown at its load (here the base itself: top(55 kg) in
  // 6-10 needs ceil((6000 x 37 - 5500 x 31) / 5500) = 10, top(50 kg) in 10-15 ceil((5500 x 41 - 5000 x 31) / 5000) = 15)
  // and the base range it sets as baseRange.
  test('unreserved: the first other database range, 6-10 at 55 kg', () => {
    assert.deepEqual(rangeOf(stallWith([[6, 10], [10, 15]], false)), { repRange: [6, 10], baseRange: [6, 10], load: 5500, target: 6 });
  });

  test('reserved: 10-15 at 50 kg, target 10; the lower 6-10 is skipped', () => {
    assert.deepEqual(rangeOf(stallWith([[6, 10], [10, 15]], true)), { repRange: [10, 15], baseRange: [10, 15], load: 5000, target: 10 });
  });

  test('reserved with only a lower range: no CHANGE_REP_RANGE, and the recommendation is another option', () => {
    const p = stallWith([[6, 10]], true);
    assert.equal(rangeOf(p), null);
    assert.notEqual(p.recommended, 'CHANGE_REP_RANGE');
  });
});

// Stage 6 finding P2F-01 ([PRO 2.11]): the stall span runs to the last exposure the streak counted, and a run that
// counted none (its exposures evidence only, as an easy week's are) opens no stall. E6's pulldown: three non-improving
// exposures over 10 days (11-02, 11-06, 11-12) are no stall yet; the next run brings only two easy-week workouts
// (11-16, 11-19), evidence only. Measured to them the span was 17 days and the stall opened on the easy week alone.
describe('the stall span counts only the streak\'s own exposures (Stage 6 finding P2F-01)', () => {
  const first = () => [lat('p1', '2026-11-02', [10, 9, 8]), lat('p2', '2026-11-06', [10, 9, 8]), lat('p3', '2026-11-12', [10, 9, 8])];
  const easy = () => [lat('e1', '2026-11-16', [10, 9, 8]), lat('e2', '2026-11-19', [10, 9, 8])];
  const evidence = decideContext({ evidenceOnly: ['e1', 'e2'] });

  test('three non-improving exposures over 10 days, then a run of evidence-only workouts: no STALL, the streak unchanged', () => {
    const [r1, r2] = runChain(pulldown(), [first(), easy()], (i) => (i === 1 ? evidence : decideContext()));
    assertDecision(r1, { kind: 'HOLD', counters: { noProgress: 3, noProgressSince: 'p1' }, state: 'PROGRESSING', proposals: [] });
    assertDecision(r2, { kind: 'HOLD', reason: 'NO_USABLE_EXPOSURE', counters: { noProgress: 3, noProgressSince: 'p1' }, state: 'PROGRESSING', proposals: [] });
    sameInstant(r2.stateAfter.lastExposureAt, '2026-11-19T17:00:00Z', 'the evidence-only workouts still date the track\'s last exposure');
  });

  test('the next counted exposure (11-23) opens the stall, its span measured to that exposure: 21 days, 4 exposures', () => {
    const [, , r3] = runChain(pulldown(), [first(), easy(), [lat('p4', '2026-11-23', [10, 9, 8])]], (i) => (i === 1 ? evidence : decideContext()));
    assertDecision(r3, { kind: 'HOLD', counters: { noProgress: 4, noProgressSince: 'p1' }, state: 'STALLED' });
    const p = proposalOf(r3, 'STALL');
    assert.equal(p.reason.code, 'NO_PROGRESS');
    assert.deepEqual([p.reason.params.exposures, p.reason.params.spanDays], [4, 21]);
  });

  test('a partial exposure is not counted either: a run whose only workout is partial opens no stall', () => {
    const partial = makeExposure({ id: 'q1', trackId: LAT_ID, at: '2026-11-19T17:00:00Z', sets: at(55, 10, 9) });
    const [, r2] = runChain(pulldown(), [first(), [partial]]);
    assertDecision(r2, { counters: { noProgress: 3, noProgressSince: 'p1' }, state: 'PROGRESSING', proposals: [] });
  });
});

// Stage 6 finding P5F-01 ([PRO 2.11]): a longer hold (DURATION_UP) or carry (DISTANCE_UP) is progress, as a heavier
// load is: the no-progress streak ends and the block best stays. A plank held for exactly its 35 s three times over 14
// days never beats the block best's 105 s, yet the latest exposure raises the time to 40 s; the stall opened in that
// same run before.
describe('a longer hold or carry ends the no-progress streak (Stage 6 finding P5F-01)', () => {
  const PLANK = 'tr-C6C9B8A0-1';
  const plank = (spec = {}) => makeTrack({
    templateId: 'C6C9B8A0', entryId: 'plank', templateType: 'duration', method: 'duration', grid: null, range: null,
    effort: [1, 2], load: null, target: null, durationSec: 35, state: 'PROGRESSING', confidence: null, role: 'accessory',
    blockBest: { load: null, sum: 105 }, ...spec,
  });
  const ctx = decideContext({ durationCapSec: 90, entry: { id: 'plank', durationCapSec: 90, distanceCapM: null } });
  const held = (id, date) => makeExposure({ id, trackId: PLANK, at: `${date}T17:00:00Z`, sets: [timed(35), timed(35), timed(35)] });
  const three = () => [held('h1', '2026-11-02'), held('h2', '2026-11-09'), held('h3', '2026-11-16')];

  test('three holds at the prescribed 35 s over 14 days: DURATION_UP to 40 s, noProgress 0, no STALL, the block best kept', () => {
    const result = runDecide(plank(), three(), ctx);
    assertDecision(result, {
      kind: 'DURATION_UP', state: 'PROGRESSING', proposals: [], counters: { noProgress: 0, noProgressSince: null }, blockBest: { load: null, sum: 105 },
    });
    assert.equal(result.stateAfter.rx.durationSec, 40);
  });

  test('a stalled plank whose sets reach the time withdraws its STALL ([PRO 2.3] T10: progress answers it)', () => {
    const stalled = plank({ state: 'STALLED', pending: 'pr-0123456789ab', counters: { noProgress: 3, noProgressSince: 'h1' } });
    const result = runDecide(stalled, [held('h4', '2026-11-23')], ctx);
    assertDecision(result, { kind: 'DURATION_UP', state: 'PROGRESSING', counters: { noProgress: 0, noProgressSince: null } });
    assert.equal(result.stateAfter.pending, null);
    assert.deepEqual(result.withdrawn, ['pr-0123456789ab']);
  });

  test('a hold short of its time is no progress: three such exposures over 14 days stall', () => {
    const short = (id, date) => makeExposure({ id, trackId: PLANK, at: `${date}T17:00:00Z`, sets: [timed(35), timed(30), timed(35)] });
    const result = runDecide(plank(), [short('s1', '2026-11-02'), short('s2', '2026-11-09'), short('s3', '2026-11-16')], ctx);
    assertDecision(result, { kind: 'HOLD', reason: 'REPEAT', state: 'STALLED', counters: { noProgress: 3, noProgressSince: 's1' } });
    assert.equal(proposalOf(result, 'STALL').reason.code, 'NO_PROGRESS');
  });

  test('a carry\'s DISTANCE_UP likewise: 40 m done three times over 14 days goes to 45 m with no STALL', () => {
    const WALK = 'tr-AAAA0002-1';
    const walk = makeTrack({
      templateId: 'AAAA0002', trackId: WALK, entryId: 'farmers_walk_dumbbell', templateType: 'short_distance_weight', method: 'carry',
      grid: GRID.DB25, range: null, effort: [1, 2], load: 2500, target: null, distanceM: 40, role: 'accessory', blockBest: { load: 2500, sum: 120 },
    });
    const carry = (id, date) => makeExposure({ id, trackId: WALK, at: `${date}T17:00:00Z`, sets: [carried(25, 40), carried(25, 40), carried(25, 40)] });
    const result = runDecide(walk, [carry('c1', '2026-11-02'), carry('c2', '2026-11-09'), carry('c3', '2026-11-16')],
      decideContext({ distanceCapM: 60, entry: { id: 'farmers_walk_dumbbell', durationCapSec: null, distanceCapM: 60 } }));
    assertDecision(result, { kind: 'DISTANCE_UP', state: 'PROGRESSING', proposals: [], counters: { noProgress: 0, noProgressSince: null } });
    assert.equal(result.stateAfter.rx.distanceM, 45);
  });
});

// Stage 6 finding p3-advanced/final/N7 (D-071, [PRO 2.12] "A range option's own range"): a stall's range alternative
// that keeps the load and moves the shown range by less than the coarse step widened it changes nothing the lifter does.
// Lateral Raise (Dumbbell) at 7.5 kg on the 2.5 kg list, base 12-20 at RIR 0-2: top(7.5) = ceil((10 x 42 - 7.5 x 30) /
// 7.5) = 26, so the shown range 12-26 is 6 reps wider than the base. Three exposures of 13, 13, 12 (the block best 39).
// The alternative 10-15 re-anchors to floor(750 x 43 / 41) = 786 -> 7.5 kg, shown 10-24: the same weight, a shift of 2
// reps (less than 6), a target below what the lifter does. 15-25 re-anchors to floor(750 x 43 / 46) = 701 -> 5 kg, shown
// 15-30 (top(5) passes the cap 30): a real change.
describe('a stall\'s range change that changes nothing is not offered (Stage 6 finding p3-advanced/final/N7)', () => {
  const RAISE = 'tr-422B08F1-1';
  const raise = () => makeTrack({
    templateId: '422B08F1', entryId: 'lateral_raise_dumbbell', grid: GRID.DB25, range: [12, 20], effort: [0, 2], load: 750, target: 13,
    repsCap: 30, shownTop: 26, blockBest: { load: 750, sum: 39 }, role: 'accessory',
  });
  const ex = (id, d) => makeExposure({ id, trackId: RAISE, at: `2026-11-${d}T17:00:00Z`, sets: at(7.5, 13, 13, 12) });
  const stallWith = (alternatives) => proposalOf(runDecide(raise(), [ex('r1', '02'), ex('r2', '09'), ex('r3', '16')], decideContext({
    repClass: 'smallIsolation', entry: { id: 'lateral_raise_dumbbell', repsCap: 30, coaching: { rangeAlternatives: alternatives } },
  })), 'STALL');
  const rangeOption = (p) => p.options.find((o) => o.id === 'CHANGE_REP_RANGE') ?? null;

  test('only 10-15 (7.5 kg, 10-24): no CHANGE_REP_RANGE, and the recommendation is another option', () => {
    const p = stallWith([[10, 15]]);
    assert.ok(p, 'a STALL');
    assert.equal(rangeOption(p), null);
    assert.notEqual(p.recommended, 'CHANGE_REP_RANGE');
  });

  test('10-15 then 15-25: the range option is 15-25 at 5 kg, shown 15-30, the next alternative that changes something', () => {
    assert.deepEqual(rangeOption(stallWith([[10, 15], [15, 25]])).effect, { repRange: [15, 30], baseRange: [15, 25], load: 500, target: 15 });
  });
});

// Stage 6 finding P2F-02 ([PRO 2.12] "Re-anchoring on a range change"): the re-anchored load comes from what the lifter
// did, never from the new range's floor assumed at the current load. P2's Smith-machine squat: a top set of 3-5 at
// 67.5 kg (target 5 after a 4-rep top set), effort 1-2, back-off 3 x 5-6, the database's alternative 8-12. Assuming 8
// reps at 67.5 kg re-anchored to floor(6750 x (30 + 8 + 1) / (30 + 8 + 1 + 1)) = 6581 -> 65 kg, where the lifter's 4-rep
// top set predicts about 6 reps to failure; from that top set (4 reps, no RPE: rir = rirMin 1) it is floor(6750 x (30 +
// 4 + 1) / 40) = 5906 -> 57.5 kg on the bar.
describe('a range change re-anchors from what the lifter did, never from an assumed floor (Stage 6 finding P2F-02)', () => {
  const SQUAT = 'tr-D04AC939-1';
  const entry = { id: 'squat_smith_machine', coaching: { rangeAlternatives: [[8, 12]] }, repsCap: 15 };
  const squat = (spec = {}) => makeTrack({
    templateId: 'D04AC939', entryId: 'squat_smith_machine', method: 'top_backoff', grid: GRID.BAR, range: [3, 5], effort: [1, 2],
    sets: 4, load: 6750, target: 5, topSet: { repRange: [3, 5], target: 5 }, backoff: { sets: 3, repRange: [5, 6], load: 6250 },
    blockBest: { load: 6750, sum: 5 }, counters: { noProgress: 2, noProgressSince: 'q1', loadDowns: [{ kind: 'NO_PROGRESS_SINCE', workoutId: 'q1', at: '2026-07-14T17:00:00Z' }] },
    ...spec,
  });
  const done = (id, date, top) => makeExposure({ id, trackId: SQUAT, at: `${date}T17:00:00Z`, sets: [...at(67.5, top), ...at(62.5, 6, 6, 5)] });
  const ctx = (extra = {}) => decideContext({ goals: ['strength'], entry, ...extra });
  const rangeOption = (result) => proposalOf(result, 'STALL')?.options.find((o) => o.id === 'CHANGE_REP_RANGE') ?? null;

  test('a run whose only exposures are evidence only (an easy week\'s): no stall, so no range option at 65 kg', () => {
    const easy = [makeExposure({ id: 'e1', trackId: SQUAT, at: '2026-08-04T17:00:00Z', sets: [...at(60, 5), ...at(55, 6)] })];
    const result = runDecide(squat(), easy, ctx({ evidenceOnly: ['e1'] }));
    assertDecision(result, { load: 6750, state: 'PROGRESSING', proposals: [] });
  });

  test('the stall opened by a 4-rep top set re-anchors 8-12 from that top set alone: 57.5 kg, not 65 kg', () => {
    const result = runDecide(squat(), [done('q3', '2026-07-28', 4)], ctx());
    assert.deepEqual(rangeOption(result)?.effect, { repRange: [8, 12], baseRange: [8, 12], load: 5750, target: 8 });
  });

  // A double track whose run ends with a ticked (placeholder) session: the placeholder's reps are the range's floor by
  // construction, so the re-anchoring reads the latest counted exposure. Bench 60 kg, 8-12, target 11, effort 1-2, block
  // best 33; three sessions of 11, 10, 10 (none improves) then one ticked at 8, 8, 8. To 12-15: from 11, 10, 10 (median 10)
  // floor(6000 x (30 + 10 + 1) / (30 + 12 + 1 + 1)) = 5590 -> 55 kg; from the ticked 8s it was floor(6000 x 39 / 44) =
  // 5318 -> 52.5 kg.
  test('a ticked session after the counted ones: the range change re-anchors from the counted exposure (55 kg), not the ticked floor (52.5 kg)', () => {
    const BENCH = 'tr-79D0BB3A-1';
    const bench = makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: 6000, target: 11, blockBest: { load: 6000, sum: 33 } });
    const b = (id, date, reps, placeholder = false) => makeExposure({ id, trackId: BENCH, at: `${date}T17:00:00Z`, sets: at(60, ...reps), placeholder });
    const result = runDecide(bench, [b('b1', '2026-11-02', [11, 10, 10]), b('b2', '2026-11-09', [11, 10, 10]), b('b3', '2026-11-16', [11, 10, 10]), b('b4', '2026-11-18', [8, 8, 8], true)],
      decideContext({ entry: { id: 'bench_press_barbell', coaching: { rangeAlternatives: [[12, 15]] }, repsCap: 15 } }));
    assert.equal(proposalOf(result, 'STALL')?.reason.code, 'NO_PROGRESS');
    assert.deepEqual(rangeOption(result)?.effect, { repRange: [12, 15], baseRange: [12, 15], load: 5500, target: 12 });
  });

  test('AT_MINIMUM_LOAD\'s lower range stays at the lightest load, where the lifter fell below the range', () => {
    const LAT = 'tr-422B08F1-1';
    const raise = makeTrack({ templateId: '422B08F1', entryId: 'lateral_raise_dumbbell', grid: GRID.DB, range: [12, 20], effort: [1, 2], load: 200, target: 12, repsCap: 30, shownTop: 30 });
    const r = (id, date, reps) => makeExposure({ id, trackId: LAT, at: `${date}T17:00:00Z`, sets: at(2, ...reps) });
    const result = runDecide(raise, [r('m1', '2026-11-03', [9, 9, 8]), r('m2', '2026-11-06', [9, 8, 8])],
      decideContext({ repClass: 'smallIsolation', entry: { id: 'lateral_raise_dumbbell', coaching: { rangeAlternatives: [[8, 12]] }, repsCap: 30 } }));
    const p = proposalOf(result, 'AT_MINIMUM_LOAD');
    const lower = p.options.find((o) => o.id === 'CHANGE_REP_RANGE');
    assert.equal(lower?.effect.load, 200);
    assert.equal(lower?.effect.target, 8);
    assert.deepEqual(lower?.effect.baseRange, [8, 12]);
  });
});
