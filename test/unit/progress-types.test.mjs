// decide() by read-side type ([PRO 2.2] scaling, [PRO 2.10], [PRO 2.23], E15, E16, edge cases 27, 29 to 31; D-015).
// Effective load E(L): L for weight_reps; body weight + L for bodyweight_weighted (a null weight is 0 added); body
// weight - L for bodyweight_assisted. "Harder" is one step more load, or one step less assistance. A load drop scales
// the effective load by 0.9 and rounds in the easier direction (assistance up), taking the easier of that and one
// step easier; with the body weight unknown it moves one grid step easier. reps_only shows [lo, cap]: the top opens
// PROGRESS_BEYOND, two exposures below the range AT_MINIMUM_LOAD. Duration: +5 s when every set reaches the
// prescribed time, up to the database cap, then PROGRESS_BEYOND; never reduced. Carries: distance (or time) first,
// then load at the database cap; two consecutive fails drop the load as [PRO 2.7] with the distance unchanged.
//
// The database caps (durationCapSec, distanceCapM) are entry fields the track does not hold; DecideContext is open,
// so the context below carries the entry's caps (the reading recorded with the other design gaps of this package).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, assertDecision, at, carried, decideContext, makeExposure, makeTrack, proposalOf, runDecide, timed,
} from './progress-harness.test.mjs';

const day = (d) => `2026-11-${String(d).padStart(2, '0')}T17:00:00Z`;

describe('E15: Pull Up (Assisted), ASSIST grid, 3 x 6-10, RIR 1-2, body weight 80 kg', () => {
  const ID = 'tr-2C37EC5E-1';
  const assisted = (load, target = 8, bodyweight = 8000) => makeTrack({
    templateId: '2C37EC5E', entryId: 'pull_up_assisted', templateType: 'bodyweight_assisted', grid: GRID.ASSIST,
    range: [6, 10], effort: [1, 2], load, target, bodyweight,
  });
  const ctx = decideContext({ bodyweightC: 8000 });
  const ex = (id, d, sets) => makeExposure({ id, trackId: ID, at: day(d), sets });

  test('25 kg assistance, 10, 10, 10: LOAD_UP to 20 kg assistance (one step less), target 6', () => {
    const result = runDecide(assisted(2500), [ex('w-901', 10, at(25, 10, 10, 10))], ctx);
    assertDecision(result, { kind: 'LOAD_UP', load: 2000, target: 6, repRange: [6, 10] });
  });

  test('two exposures below the range at 25 kg: effective 49.5 kg needs at least 30.5 kg, rounded up: LOAD_DOWN to 35 kg', () => {
    const result = runDecide(assisted(2500), [ex('w-902', 3, at(25, 5, 4, 4)), ex('w-903', 6, at(25, 5, 5, 4))], ctx);
    // One step alone would give 30 kg; the easier of the two (more assistance) wins.
    assertDecision(result, { kind: 'LOAD_DOWN', load: 3500, target: 6 });
  });

  test('at 5 kg assistance, 10, 10, 10: LOAD_UP to 0 kg and PROGRESS_BEYOND recommending the unassisted template', () => {
    const result = runDecide(assisted(500), [ex('w-904', 10, at(5, 10, 10, 10))], ctx);
    assertDecision(result, { kind: 'LOAD_UP', load: 0, target: 6 });
    const p = proposalOf(result, 'PROGRESS_BEYOND');
    assert.equal(p.scope.trackId, ID);
    assert.equal(p.recommended, 'SWAP_VARIATION');
  });

  test('more assistance than prescribed is easier, so followed only the second time (lighter once)', () => {
    const result = runDecide(assisted(2500), [ex('w-905', 10, at(30, 9, 9, 9))], ctx);
    assertDecision(result, { kind: 'HOLD', reason: 'LIGHTER_ONCE', load: 2500, counters: { lighterStreak: 1 } });
  });

  test('less assistance than prescribed is heavier, adopted inside the typo band (REBASED, USER_WENT_HEAVIER)', () => {
    const result = runDecide(assisted(2500), [ex('w-906', 10, at(20, 8, 8, 8))], ctx);
    assertDecision(result, { kind: 'REBASED', reason: 'USER_WENT_HEAVIER', load: 2000, target: 9 });
  });
});

describe('E15: Pull Up (Weighted), BELT grid 0 to 40 kg in 2.5 kg, 3 x 6-10, RIR 1-2', () => {
  const ID = 'tr-729237D1-1';
  const weighted = (load, target = 8, bodyweight = 8000) => makeTrack({
    templateId: '729237D1', entryId: 'pull_up_weighted', templateType: 'bodyweight_weighted', grid: GRID.BELT,
    range: [6, 10], effort: [1, 2], load, target, bodyweight,
  });
  const ex = (id, d, sets) => makeExposure({ id, trackId: ID, at: day(d), sets });

  test('0 kg added, logged weight null (0 added), 10, 10, 10: LOAD_UP to 2.5 kg added, target 6', () => {
    const result = runDecide(weighted(0), [ex('w-911', 10, at(null, 10, 10, 10))], decideContext({ bodyweightC: 8000 }));
    assertDecision(result, { kind: 'LOAD_UP', load: 250, target: 6, repRange: [6, 10] });
  });

  test('with the body weight unknown the top stays 10 and the output is the same (edge case 27)', () => {
    const result = runDecide(weighted(0, 8, null), [ex('w-912', 10, at(null, 10, 10, 10))], decideContext({ bodyweightC: null }));
    assertDecision(result, { kind: 'LOAD_UP', load: 250, target: 6, repRange: [6, 10] });
  });

  test('10 kg added, two exposures below the range: effective 81 kg -> 1 kg added, floored: bodyweight only (0 kg added)', () => {
    const result = runDecide(weighted(1000), [ex('w-913', 3, at(10, 5, 5, 4)), ex('w-914', 6, at(10, 5, 4, 4))], decideContext({ bodyweightC: 8000 }));
    // One step alone would give 7.5 kg; the easier of the two wins.
    assertDecision(result, { kind: 'LOAD_DOWN', load: 0, target: 6 });
  });

  test('10 kg added with the body weight unknown: the scaled drop moves one grid step easier, 7.5 kg (edge case 27)', () => {
    const result = runDecide(weighted(1000, 8, null), [ex('w-915', 3, at(10, 5, 5, 4)), ex('w-916', 6, at(10, 5, 4, 4))], decideContext({ bodyweightC: null }));
    assertDecision(result, { kind: 'LOAD_DOWN', load: 750, target: 6 });
  });
});

describe('reps_only: Push Up, compound, range [8, cap 15]', () => {
  const ID = 'tr-392887AA-1';
  const pushUp = (target) => makeTrack({
    templateId: '392887AA', entryId: 'push_up', templateType: 'reps_only', grid: null, range: [8, 12], effort: [1, 2],
    load: null, target, shownTop: 15, state: 'PROGRESSING', confidence: null,
  });
  const ex = (id, d, reps) => makeExposure({ id, trackId: ID, at: day(d), sets: at(null, ...reps) });

  test('in the range: 12, 11, 10 at target 8 raises the target to 11', () => {
    const result = runDecide(pushUp(8), [ex('w-921', 10, [12, 11, 10])]);
    assertDecision(result, { kind: 'REPS_UP', load: null, target: 11, repRange: [8, 15] });
  });

  // Stage 6 finding P4F-04 changes this test: the target moves to the cap every set reached (14 -> 15; it was HOLD).
  test('15, 15, 15 reaches the cap: PROGRESS_BEYOND (harder variation, weighted variant or one more set), no load, target 15', () => {
    const result = runDecide(pushUp(14), [ex('w-922', 10, [15, 15, 15])]);
    assertDecision(result, { kind: 'REPS_UP', reason: 'ALL_SETS_AT_TOP', load: null, target: 15, repRange: [8, 15], state: 'STALLED' });
    assert.equal(proposalOf(result, 'PROGRESS_BEYOND').scope.trackId, ID);
  });

  test('two exposures below the range: AT_MINIMUM_LOAD (an easier variation)', () => {
    const result = runDecide(pushUp(8), [ex('w-923', 3, [7, 6, 6]), ex('w-924', 6, [7, 7, 6])]);
    assertDecision(result, { kind: 'HOLD', load: null, state: 'STALLED' });
    assert.equal(proposalOf(result, 'AT_MINIMUM_LOAD').scope.trackId, ID);
  });
});

describe('E16: duration, Plank C6C9B8A0, 3 x 45 s, database cap 90 s', () => {
  const ID = 'tr-C6C9B8A0-1';
  const plank = (seconds) => makeTrack({
    templateId: 'C6C9B8A0', entryId: 'plank', templateType: 'duration', method: 'duration', grid: null, range: null,
    effort: [1, 2], load: null, target: null, durationSec: seconds, state: 'PROGRESSING', confidence: null, role: 'accessory',
  });
  const ctx = decideContext({ durationCapSec: 90, entry: { id: 'plank', durationCapSec: 90, distanceCapM: null } });
  const ex = (id, d, seconds) => makeExposure({ id, trackId: ID, at: day(d), sets: seconds.map((sec) => timed(sec)) });

  test('45, 45, 50 s: every set reaches 45 -> 50 s', () => {
    const result = runDecide(plank(45), [ex('w-931', 10, [45, 45, 50])], ctx);
    assert.equal(result.stateAfter.rx.durationSec, 50);
    assert.equal(result.stateAfter.rx.load, null);
  });

  test('45, 40, 45 s: HOLD, never reduced automatically', () => {
    const result = runDecide(plank(45), [ex('w-932', 10, [45, 40, 45])], ctx);
    assertDecision(result, { kind: 'HOLD' });
    assert.equal(result.stateAfter.rx.durationSec, 45);
  });

  test('85 s in force, 85, 85, 85: 90 s, the cap', () => {
    const result = runDecide(plank(85), [ex('w-933', 10, [85, 85, 85])], ctx);
    assert.equal(result.stateAfter.rx.durationSec, 90);
  });

  test('at 90 s with every set at least 90: PROGRESS_BEYOND (a harder variation), the time stays 90', () => {
    const result = runDecide(plank(90), [ex('w-934', 10, [90, 95, 90])], ctx);
    assert.equal(result.stateAfter.rx.durationSec, 90);
    assert.equal(proposalOf(result, 'PROGRESS_BEYOND').scope.trackId, ID);
  });

  test('two short exposures still never reduce the time', () => {
    const result = runDecide(plank(60), [ex('w-935', 3, [40, 35, 30]), ex('w-936', 6, [45, 40, 30])], ctx);
    assert.equal(result.stateAfter.rx.durationSec, 60);
    assert.notEqual(result.outcome.kind, 'LOAD_DOWN');
  });
});

describe('carries ([PRO 2.23]): distance first, then load at the database cap', () => {
  const ID = 'tr-AAAA0002-1';
  const walk = (load, metres) => makeTrack({
    templateId: 'AAAA0002', entryId: 'farmers_walk_dumbbell', templateType: 'short_distance_weight', method: 'carry',
    grid: GRID.DB25, range: null, effort: [1, 2], load, target: null, distanceM: metres, role: 'accessory',
  });
  const ctx = decideContext({ distanceCapM: 60, entry: { id: 'farmers_walk_dumbbell', durationCapSec: null, distanceCapM: 60 } });
  const ex = (id, d, kg, metres) => makeExposure({ id, trackId: ID, at: day(d), sets: metres.map((m) => carried(kg, m)) });

  test('every set at 25 kg reaches 40 m: add 5 m (45 m), load unchanged', () => {
    const result = runDecide(walk(2500, 40), [ex('w-941', 10, 25, [40, 40, 40])], ctx);
    assert.equal(result.stateAfter.rx.distanceM, 45);
    assert.equal(result.stateAfter.rx.load, 2500);
  });

  test('at the 60 m cap with every set done: one grid step of load (LOAD_UP to 27.5 kg) and the distance back down', () => {
    const result = runDecide(walk(2500, 60), [ex('w-942', 10, 25, [60, 60, 60])], ctx);
    assertDecision(result, { kind: 'LOAD_UP', load: 2750 });
    assert.ok(result.stateAfter.rx.distanceM < 60, 'the distance resets to the base prescription');
  });

  test('at the cap with the heaviest load: PROGRESS_BEYOND', () => {
    const result = runDecide(walk(5000, 60), [ex('w-943', 10, 50, [60, 60, 60])], ctx);
    assert.equal(result.stateAfter.rx.load, 5000);
    assert.equal(proposalOf(result, 'PROGRESS_BEYOND').scope.trackId, ID);
  });

  test('one short set: HOLD; two consecutive fails: LOAD_DOWN as [PRO 2.7] (22.5 kg), distance unchanged', () => {
    const once = runDecide(walk(2500, 40), [ex('w-944', 3, 25, [40, 40, 30])], ctx);
    assertDecision(once, { kind: 'HOLD', load: 2500 });
    assert.equal(once.stateAfter.rx.distanceM, 40);
    const twice = runDecide(walk(2500, 40), [ex('w-945', 3, 25, [40, 40, 30]), ex('w-946', 6, 25, [40, 35, 30])], ctx);
    // min(floor(25 x 0.9 = 22.5) = 22.5, below(25) = 22.5) = 22.5.
    assertDecision(twice, { kind: 'LOAD_DOWN', load: 2250 });
    assert.equal(twice.stateAfter.rx.distanceM, 40);
  });

  test('a weight_duration hold adds 5 s when every set at the load reaches the time', () => {
    const hold = makeTrack({
      templateId: 'AAAA0003', trackId: 'tr-AAAA0003-1', entryId: 'suitcase_hold_kettlebell', templateType: 'weight_duration',
      method: 'carry', grid: GRID.DB25, range: null, effort: [1, 2], load: 2500, target: null, durationSec: 30, role: 'accessory',
    });
    const holdCtx = decideContext({ durationCapSec: 90, entry: { id: 'suitcase_hold_kettlebell', durationCapSec: 90, distanceCapM: null } });
    const result = runDecide(hold, [makeExposure({
      id: 'w-947', trackId: 'tr-AAAA0003-1', at: day(10), sets: [timed(30, 25), timed(32, 25), timed(30, 25)],
    })], holdCtx);
    assert.equal(result.stateAfter.rx.durationSec, 35);
    assert.equal(result.stateAfter.rx.load, 2500);
  });
});
