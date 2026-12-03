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
  GRID, assertDecision, at, decideContext, makeExposure, makeRules, makeTrack, proposalOf, questionOf, runChain,
  runDecide, sameInstant,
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

  test('E11: from 40 kg under a 50 kg ceiling, each top-of-range exposure adds one step: 42.5, 45, 47.5, then 50 and the ceiling clears', () => {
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
