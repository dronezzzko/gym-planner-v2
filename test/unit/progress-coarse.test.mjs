// COARSE_STEP after an earlier step to the same load that did not hold the range ([PRO 2.12] COARSE_STEP row, [PRO
// 2.7] the down rule, [PRO 2.11] the improvement walk; brief §6 "Progression", §9 "Below the range in consecutive
// sessions: reduce the load"; persona review P1-03). The plan must not send a lifter back to a load that fell below the
// range twice, with nothing since showing that changed: TAKE_THE_JUMP is then blocked (JUMP_FAILED) and never
// recommended, a lower database range at that load is offered when the reps reached there meet it, and the proposal's
// reason names the failure (jumpFailed) so the skill can state it.
//
// The lateral raise is a beginner's: 4 sets on the 2.5 kg dumbbell list (GRID.DB25), base range 12-20, effort 2 RIR,
// repsCap 25, small isolation. Loads are C (hundredths of a kilogram). Hand calculations with top(L) of [PRO 2.2], r =
// rirMin = 2: top(5 kg): need = ceil((750 x (30 + 12 + 2) - 500 x (30 + 2)) / 500) = ceil(34) = 34 > 25, so 12-25 and
// JUMP_TOO_LARGE (COARSE_STEP at the top); top(7.5 kg): need = ceil((1000 x 44 - 750 x 32) / 750) = ceil(26.7) = 27 >
// 25, so 12-25. The down rule from 7.5 kg: scale(750, 0.90, easier) = 675 -> 500 on the list, easier(750) = 500, so
// LOAD_DOWN 7.5 -> 5 kg, target 12. Without a finer swap (swaps.finer null) and at the beginner's 4-set maximum
// (sets.max 4), SWAP_VARIATION and SET_COUNT +1 are blocked, as they were in P1.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, assertDecision, at, commit, decideContext, makeDatabase, makeExposure, makePlan, makeSession, makeSlot, makeTrack,
  pathCovered, proposalOf, rpeAt, runChain, runDecide, runRecalc, toyEntry, uncoveredPaths,
} from './progress-harness.test.mjs';

const RAISE = 'tr-422B08F1-1';
const BEST_AT_5 = Object.freeze({ load: 500, sum: 100 });
const raise = (spec) => makeTrack({
  templateId: '422B08F1', entryId: 'lateral_raise_dumbbell', grid: GRID.DB25, range: [12, 20], effort: [2, 2], sets: 4, repsCap: 25,
  role: 'accessory', shownTop: 25, ...spec,
});
const ex = (id, when, sets) => makeExposure({ id, slot: 'A2', trackId: RAISE, at: when, sets });
// The toy entry's range alternatives are [15, 25] and [10, 15].
const ctx = (extra = {}) => decideContext({
  level: 'beginner', repClass: 'smallIsolation', entry: toyEntry('lateral_raise_dumbbell'), swaps: { finer: null }, ...extra,
});
const markOf = (track) => track.counters.loadDowns.filter((e) => e?.kind === 'RANGE_NOT_HELD');
const optionOf = (p, id) => p.options.find((o) => o.id === id);

// The jump taken: 7.5 kg at target 12, the block's best still 4 x 25 at 5 kg (TAKE_THE_JUMP keeps blockBest).
const jumped = () => raise({ load: 750, target: 12, blockBest: { ...BEST_AT_5 } });
// Two sessions at 7.5 kg below 12 on every set (no RPE logged).
const failedAt75 = () => [ex('w-2', '2026-11-30T17:00:00Z', at(7.5, 9, 8, 8, 7)), ex('w-3', '2026-12-02T17:00:00Z', at(7.5, 9, 8, 7, 7))];
// The track after that drop, as decide leaves it.
const afterDrop = (exposures = failedAt75()) => runDecide(jumped(), exposures, ctx()).stateAfter;
const topAt5 = (reps = [25, 25, 25, 25], id = 'w-4') => [ex(id, '2026-12-14T17:00:00Z', at(5, ...reps))];

describe('a step that did not hold the range is recorded ([PRO 2.7] down rule, [PRO 2.12])', () => {
  // Stage 6 finding P9-02: the load goes back to the block's best load (5 kg, 4 x 25), so the target there is the best's
  // reps per set, 100 / 4 = 25, within [12, top(5 kg) = 25], not 12, about thirteen reps short of failure.
  test('7.5 kg below 12 twice after a best of 4 x 25 at 5 kg: LOAD_DOWN to 5 kg, target 25 (the best\'s reps there), and a RANGE_NOT_HELD mark (load, floor, reps reached, the best before)', () => {
    const result = runDecide(jumped(), failedAt75(), ctx());
    assertDecision(result, { kind: 'LOAD_DOWN', reason: 'BELOW_RANGE_TWICE', load: 500, target: 25, repRange: [12, 25] });
    // reps: the last exposure's weakest set at the target's 2 RIR (no RPE: rir = rirMin, so +0): min(9, 8, 7, 7) = 7.
    // The block's best before newBlock cleared it: 4 x 25 at 5 kg.
    assert.deepEqual(markOf(result.stateAfter), [{
      kind: 'RANGE_NOT_HELD', load: 750, lo: 12, reps: 7, at: '2026-12-02T17:00:00Z', workoutId: 'w-3', best: { load: 500, sum: 100 },
    }]);
    assert.equal(result.stateAfter.blockBest, null, 'a load drop starts a new block');
    assert.ok(result.stateAfter.counters.loadDowns.some((e) => e.kind === 'LOAD_DOWN'), 'the reduction itself is still recorded for the stall rule');
  });

  test('the mark does not depend on how the sessions were split into runs: 10 x 4 then 9, 8, 7, 7 in one run or two gives reps 7 (the last session)', () => {
    const sessions = [ex('w-2', '2026-11-30T17:00:00Z', at(7.5, 10, 10, 10, 10)), ex('w-3', '2026-12-02T17:00:00Z', at(7.5, 9, 8, 7, 7))];
    const one = runDecide(jumped(), sessions, ctx()).stateAfter;
    const [first, second] = runChain(jumped(), [[sessions[0]], [sessions[1]]], () => ctx());
    assert.equal(first.outcome.kind, 'HOLD', 'one session below the range holds (BELOW_ONCE)');
    assert.equal(second.outcome.kind, 'LOAD_DOWN');
    assert.deepEqual(markOf(second.stateAfter), markOf(one));
    assert.equal(markOf(one)[0].reps, 7);
  });

  test('logged effort brings the reps to the target: 11 reps at RPE 10 (0 RIR) is 9 at 2 RIR', () => {
    const state = afterDrop([
      ex('w-2', '2026-11-30T17:00:00Z', rpeAt(7.5, [11, 10], [11, 10], [11, 10], [11, 10])),
      ex('w-3', '2026-12-02T17:00:00Z', rpeAt(7.5, [11, 10], [11, 10], [11, 10], [11, 10])),
    ]);
    assert.equal(markOf(state)[0]?.reps, 9);
  });

  test('a dip is not a failed step: the block held 7.5 kg (12 x 4) before two sessions below it, so nothing is recorded', () => {
    const result = runDecide(jumped(), [
      ex('w-1', '2026-11-28T17:00:00Z', at(7.5, 12, 12, 12, 12)),
      ex('w-2', '2026-11-30T17:00:00Z', at(7.5, 10, 10, 9, 9)),
      ex('w-3', '2026-12-02T17:00:00Z', at(7.5, 10, 9, 9, 9)),
    ], ctx());
    assertDecision(result, { kind: 'LOAD_DOWN', reason: 'BELOW_RANGE_TWICE', load: 500 });
    assert.deepEqual(markOf(result.stateAfter), []);
  });

  test('holding the range at the marked load or a harder one ends the mark (7.5 kg x 12 on every set)', () => {
    const result = runDecide(afterDrop(), [ex('w-5', '2026-12-09T17:00:00Z', at(7.5, 12, 12, 12, 12))], ctx());
    assert.deepEqual(markOf(result.stateAfter), []);
  });

  test('another session below the range at the lighter load keeps the mark', () => {
    const result = runDecide(afterDrop(), [ex('w-5', '2026-12-09T17:00:00Z', at(5, 20, 20, 19, 18))], ctx());
    assert.equal(markOf(result.stateAfter).length, 1);
  });
});

describe('COARSE_STEP back at the top of the lighter load ([PRO 2.12])', () => {
  // Stage 6 finding P9-02: 4 x 25 at 5 kg at 2 RIR is an e1RM of 500 x (30 + 25 + 2) / 30 = 950, so at 7.5 kg the
  // relation expects floor(30 x (950 / 750 - 1) - 2) = 6 reps, below the floor 12: the jump carries a range the lifter
  // reaches there. The toy alternatives' floors (15, 10) are above 6, so it runs from 6 to the current floor, 6-12.
  // Stage 6 findings P1R-04 and N7 (DESIGN.md 5.3: an option carries its own prescription from the next session on): the
  // option's repRange is the range shown at 7.5 kg under the base 6-12, top(7.5 kg): need = ceil((1000 x (30 + 6 + 2) -
  // 750 x 32) / 750) = ceil(18.7) = 19 <= 25, so 6-19; baseRange is the base 6-12 the option sets.
  test('first time at the top of 5 kg (no failure yet): the jump passes and is recommended, re-based to 6-12 at 7.5 kg (shown 6-19, expected 6 reps), no jumpFailed', () => {
    const result = runDecide(raise({ load: 500, target: 25, blockBest: { ...BEST_AT_5 } }), topAt5([25, 25, 25, 25], 'w-1'), ctx());
    const p = proposalOf(result, 'COARSE_STEP');
    assert.deepEqual(p.options.map((o) => o.id), ['SWAP_VARIATION', 'SET_COUNT', 'TAKE_THE_JUMP']);
    assert.equal(optionOf(p, 'TAKE_THE_JUMP').validatorOk, true);
    assert.deepEqual(optionOf(p, 'TAKE_THE_JUMP').effect, { load: 750, target: 6, repRange: [6, 19], baseRange: [6, 12], expectedReps: 6 });
    assert.equal(p.recommended, 'TAKE_THE_JUMP');
    assert.equal(Object.hasOwn(p.reason.params, 'jumpFailed'), false);
  });

  test('4 x 25 at 5 kg again after 7.5 kg fell below the range: TAKE_THE_JUMP is blocked JUMP_FAILED and not recommended; the reason names the failure', () => {
    const result = runDecide(afterDrop(), topAt5(), ctx());
    assertDecision(result, { kind: 'HOLD', reason: 'JUMP_TOO_LARGE', load: 500, repRange: [12, 25], state: 'STALLED' });
    const p = proposalOf(result, 'COARSE_STEP');
    const jump = optionOf(p, 'TAKE_THE_JUMP');
    assert.equal(jump.validatorOk, false);
    assert.equal(jump.blockedBy, 'JUMP_FAILED');
    assert.deepEqual(jump.effect, { load: 750, target: 12 }, 'the jump stays listed with its effect');
    assert.notEqual(p.recommended, 'TAKE_THE_JUMP');
    assert.equal(p.options.some((o) => o.validatorOk), false, 'no lever passes here: the skill explains and defers');
    // 7 reps reached at 7.5 kg meet no lower floor of the entry (10-15 needs 10), so no range option.
    assert.equal(optionOf(p, 'CHANGE_REP_RANGE'), undefined);
    assert.deepEqual(p.reason.params.jumpFailed, { load: 750, lo: 12, reps: 7, at: '2026-12-02T17:00:00Z', improved: false });
    assert.equal(p.reason.params.top, 25);
  });

  test('one extra rep is not enough to try again: 26, 25, 25, 25 (weakest 25 x 4 = 100, not above the old 100)', () => {
    const p = proposalOf(runDecide(afterDrop(), topAt5([26, 25, 25, 25]), ctx()), 'COARSE_STEP');
    assert.equal(optionOf(p, 'TAKE_THE_JUMP').blockedBy, 'JUMP_FAILED');
    assert.equal(p.reason.params.jumpFailed.improved, false);
  });

  test('every set above the old best per set (27, 27, 26, 26: weakest 26 x 4 = 104 > 100): the jump passes again and is recommended, improved true', () => {
    const p = proposalOf(runDecide(afterDrop(), topAt5([27, 27, 26, 26]), ctx()), 'COARSE_STEP');
    assert.equal(optionOf(p, 'TAKE_THE_JUMP').validatorOk, true);
    assert.equal(p.recommended, 'TAKE_THE_JUMP');
    assert.equal(p.reason.params.jumpFailed.improved, true);
  });

  test('the reps reached at 7.5 kg meet a lower database range (11, 10, 10, 10 twice: 10): CHANGE_REP_RANGE to 10-15 at 7.5 kg, target 10, recommended', () => {
    const state = afterDrop([ex('w-2', '2026-11-30T17:00:00Z', at(7.5, 11, 10, 10, 10)), ex('w-3', '2026-12-02T17:00:00Z', at(7.5, 11, 10, 10, 10))]);
    assert.equal(markOf(state)[0].reps, 10);
    const p = proposalOf(runDecide(state, topAt5(), ctx()), 'COARSE_STEP');
    assert.deepEqual(p.options.map((o) => o.id), ['SWAP_VARIATION', 'SET_COUNT', 'CHANGE_REP_RANGE', 'TAKE_THE_JUMP']);
    // Of the entry's alternatives [15, 25] and [10, 15], only [10, 15] has a floor below 12 that 10 reps meet. The option
    // carries the range shown at 7.5 kg under it (P1R-04, N7): need = ceil((1000 x 42 - 750 x 32) / 750) = 24 <= 25, 10-24.
    assert.deepEqual(optionOf(p, 'CHANGE_REP_RANGE').effect, { repRange: [10, 24], baseRange: [10, 15], load: 750, target: 10 });
    assert.equal(optionOf(p, 'CHANGE_REP_RANGE').validatorOk, true);
    assert.equal(optionOf(p, 'TAKE_THE_JUMP').blockedBy, 'JUMP_FAILED');
    assert.equal(p.recommended, 'CHANGE_REP_RANGE');
  });

  test('on a track that works around a reported injury (ctx.reserved) no lower range at the heavier load is offered (§6 "lower the loads")', () => {
    const state = afterDrop([ex('w-2', '2026-11-30T17:00:00Z', at(7.5, 11, 10, 10, 10)), ex('w-3', '2026-12-02T17:00:00Z', at(7.5, 11, 10, 10, 10))]);
    const p = proposalOf(runDecide(state, topAt5(), ctx({ reserved: true })), 'COARSE_STEP');
    assert.equal(optionOf(p, 'CHANGE_REP_RANGE'), undefined);
    assert.equal(optionOf(p, 'TAKE_THE_JUMP').blockedBy, 'JUMP_FAILED');
  });

  test('a finer-step variation still comes first when one exists', () => {
    const p = proposalOf(runDecide(afterDrop(), topAt5(), ctx({ swaps: { finer: { entryId: 'lateral_raise_band', templateId: 'DF200976' } } })), 'COARSE_STEP');
    assert.equal(p.recommended, 'SWAP_VARIATION');
    assert.equal(optionOf(p, 'TAKE_THE_JUMP').blockedBy, 'JUMP_FAILED');
  });

  test('a lower range floor than the failure\'s: falling below 12 says nothing about 10-15, so the jump passes with no jumpFailed', () => {
    // 10-15 at 5 kg: need = ceil((750 x 42 - 500 x 32) / 500) = ceil(31) = 31 > 25, so 10-25 and COARSE_STEP at 25.
    const state = { ...afterDrop(), base: { sets: 4, repRange: [10, 15], effort: { rirMin: 2, rirMax: 2 } } };
    state.rx = { ...state.rx, repRange: [10, 25], target: 25 };
    const p = proposalOf(runDecide(state, topAt5(), ctx()), 'COARSE_STEP');
    assert.equal(optionOf(p, 'TAKE_THE_JUMP').validatorOk, true);
    assert.equal(Object.hasOwn(p.reason.params, 'jumpFailed'), false);
  });

  test('the proposal has the first COARSE_STEP\'s id at 5 kg: its trigger is the load it opened at ([PRO 2.12] "Ids")', () => {
    const first = proposalOf(runDecide(raise({ load: 500, target: 25, blockBest: { ...BEST_AT_5 } }), topAt5([25, 25, 25, 25], 'w-1'), ctx()), 'COARSE_STEP');
    const again = proposalOf(runDecide(afterDrop(), topAt5(), ctx()), 'COARSE_STEP');
    assert.equal(again.proposalId, first.proposalId);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Through recalculate(), as P1 ran it: offered, the jump taken as written (target 12 at 7.5 kg, as a head from before
// Stage 6 finding P9-02 holds it; the offer now re-bases the jump to a range the lifter reaches there), two sessions
// below the range, back at the top.
// Sessions A, B and C hold Chest Press (Machine) and Seated Cable Row - V Grip (Cable), 50 kg on the 5 kg stack in
// 8-12 (top(50 kg) = max(12, ceil((5500 x 40 - 5000 x 32) / 5000)) = 12); A also the lateral raise. The beginner's
// profile caps sets at 4; the toy database's raise entry is given repsCap 25 like the track, and its only swap (the
// band raise, no load step) is not finer, so neither SWAP_VARIATION nor SET_COUNT +1 passes.

describe('the jump loop through recalculate ([PRO 2.12], [PRO 2.16] step 9)', () => {
  const SEEN = '2026-11-20T17:00:00Z';
  const db = makeDatabase({ lateral_raise_dumbbell: { repsCap: 25 } });
  function plan() {
    const keys = ['A', 'B', 'C'];
    const tracks = [
      makeTrack({ templateId: '7EB3F7C3', entryId: 'chest_press_machine', grid: GRID.STACK, range: [8, 12], effort: [2, 2], load: 5000, target: 10, slots: keys.map((k) => `${k}0`), lastExposureAt: SEEN }),
      makeTrack({ templateId: '0393F233', entryId: 'cable_row_v', grid: GRID.STACK, range: [8, 12], effort: [2, 2], load: 5000, target: 10, slots: keys.map((k) => `${k}1`), role: 'accessory', lastExposureAt: SEEN }),
      raise({ load: 500, target: 25, slots: ['A2'], lastExposureAt: SEEN, blockBest: { ...BEST_AT_5 } }),
    ];
    const sessions = keys.map((k) => makeSession(k, [
      makeSlot({ key: `${k}0`, entryId: 'chest_press_machine', templateId: '7EB3F7C3' }),
      makeSlot({ key: `${k}1`, entryId: 'cable_row_v', templateId: '0393F233' }),
      ...(k === 'A' ? [makeSlot({ key: 'A2', entryId: 'lateral_raise_dumbbell', templateId: '422B08F1', restSeconds: 60 })] : []),
    ]));
    return makePlan({
      db, tracks, sessions, profile: { experience: { stated: 'beginner', confirmed: 'beginner', returning: false } },
      planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: '2026-11-14T10:00:00Z' }, header: { createdAt: '2026-11-21T09:00:00Z' },
    });
  }
  const coarseOf = (candidate) => candidate.proposals.find((p) => p.kind === 'COARSE_STEP' && p.scope?.trackId === RAISE);
  // Offered, then the jump as written: the committed head at 7.5 kg, target 12 in 12-25, the block's best still 4 x 25 at
  // 5 kg (the jump keeps the block); then the given two sessions at 7.5 kg: the committed head after the drop.
  function dropped(below) {
    const head = plan();
    const top = [ex('w-1', '2026-11-23T17:00:00Z', at(5, 25, 25, 25, 25))];
    const offer = coarseOf(runRecalc({ db, plan: head, exposures: top, runAt: '2026-11-24T09:00:00Z' }));
    assert.equal(offer?.recommended, 'TAKE_THE_JUMP', 'the first COARSE_STEP recommends the jump');
    assert.deepEqual(optionOf(offer, 'TAKE_THE_JUMP').effect, { load: 750, target: 6, repRange: [6, 19], baseRange: [6, 12], expectedReps: 6 }, 'now re-based to a range reached at 7.5 kg (P9-02), shown at its load (P1R-04)');
    const jumpedHead = plan();
    Object.assign(jumpedHead.prescription.tracks[RAISE], { ...raise({ load: 750, target: 12, slots: ['A2'], lastExposureAt: '2026-11-23T17:00:00Z', blockBest: { ...BEST_AT_5 } }) });
    const settled = makePlan({
      db, tracks: Object.values(jumpedHead.prescription.tracks), sessions: jumpedHead.prescription.sessions, profile: jumpedHead.profile,
      planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: '2026-11-14T10:00:00Z' }, header: { createdAt: '2026-11-24T09:00:00Z' },
    });
    const down = runRecalc({ db, plan: settled, exposures: below, runAt: '2026-12-08T09:00:00Z' });
    assert.equal(down.plan.prescription.tracks[RAISE].rx.load, 500, 'below the range twice: back to 5 kg');
    return { offer, head: commit(down, { db }) };
  }
  const topAgain = () => [ex('w-4', '2026-12-14T17:00:00Z', at(5, 25, 25, 25, 25))];

  // Stage 6 finding P9-02: the re-based jump accepted takes the range it carries as the track's base range.
  test('the jump accepted: 7.5 kg, base 6-12, target 6, a new block, in an accepted LOAD_UP; the candidate passes', () => {
    const head = plan();
    const top = [ex('w-1', '2026-11-23T17:00:00Z', at(5, 25, 25, 25, 25))];
    const offer = coarseOf(runRecalc({ db, plan: head, exposures: top, runAt: '2026-11-24T09:00:00Z' }));
    const candidate = runRecalc({ db, plan: head, exposures: top, runAt: '2026-11-24T09:00:00Z', decisions: { [offer.proposalId]: { action: 'accept', option: 'TAKE_THE_JUMP' } } });
    const track = candidate.plan.prescription.tracks[RAISE];
    assert.deepEqual([track.rx.load, track.base.repRange, track.rx.target, track.blockBest], [750, [6, 12], 6, null]);
    // Stage 6 finding P1R-04: the option quoted the range the lifter is given from the next session on.
    assert.deepEqual(track.rx.repRange, optionOf(offer, 'TAKE_THE_JUMP').effect.repRange, 'the shown range is the option\'s own');
    assert.deepEqual(track.counters.loadDowns.filter((e) => e.kind === 'LAYOUT_RANGE'), [{ kind: 'LAYOUT_RANGE', repRange: [12, 20] }], 'the layout\'s range is kept for a later restructure');
    assert.ok(pathCovered(candidate, `/tracks/${RAISE}/rx`, (c) => c.kind === 'LOAD_UP' && c.auto === false));
    assert.deepEqual(uncoveredPaths(head.prescription, candidate.plan.prescription, candidate.changelog), []);
    assert.equal(commit(candidate, { db }).validation.passed, true);
  });

  test('back at 4 x 25: the same COARSE_STEP id, the jump blocked JUMP_FAILED and not recommended, jumpFailed in the reason; the candidate passes', () => {
    const { offer, head } = dropped([ex('w-2', '2026-11-30T17:00:00Z', at(7.5, 9, 8, 8, 7)), ex('w-3', '2026-12-07T17:00:00Z', at(7.5, 9, 8, 7, 7))]);
    const candidate = runRecalc({ db, plan: head, exposures: topAgain(), runAt: '2026-12-15T09:00:00Z' });
    const p = coarseOf(candidate);
    assert.ok(p, `a COARSE_STEP on the raise (proposals: ${candidate.proposals.map((x) => x.kind).join(', ') || 'none'})`);
    assert.equal(p.proposalId, offer.proposalId);
    assert.equal(optionOf(p, 'TAKE_THE_JUMP').validatorOk, false);
    assert.equal(optionOf(p, 'TAKE_THE_JUMP').blockedBy, 'JUMP_FAILED');
    assert.notEqual(p.recommended, 'TAKE_THE_JUMP');
    assert.deepEqual(p.reason.params.jumpFailed, { load: 750, lo: 12, reps: 7, at: '2026-12-07T17:00:00Z', improved: false });
    assert.equal(candidate.plan.prescription.tracks[RAISE].rx.load, 500);
    assert.equal(commit(candidate, { db }).validation.passed, true);
  });

  test('accepting the blocked jump anyway changes nothing: OPTION_BLOCKED, 5 kg kept, the proposal still open', () => {
    const { head } = dropped([ex('w-2', '2026-11-30T17:00:00Z', at(7.5, 9, 8, 8, 7)), ex('w-3', '2026-12-07T17:00:00Z', at(7.5, 9, 8, 7, 7))]);
    const p = coarseOf(runRecalc({ db, plan: head, exposures: topAgain(), runAt: '2026-12-15T09:00:00Z' }));
    const candidate = runRecalc({
      db, plan: head, exposures: topAgain(), runAt: '2026-12-15T09:00:00Z', decisions: { [p.proposalId]: { action: 'accept', option: 'TAKE_THE_JUMP' } },
    });
    assert.equal(candidate.plan.prescription.tracks[RAISE].rx.load, 500);
    assert.ok(candidate.suggestions.some((x) => x.code === 'OPTION_BLOCKED' && x.params.option === 'TAKE_THE_JUMP' && x.params.blockedBy === 'JUMP_FAILED'));
    assert.equal(coarseOf(candidate)?.status, 'open');
  });

  test('the lower range at 7.5 kg accepted: base 10-15, 7.5 kg, target 10, shown 10-24, in an accepted RANGE_CHANGE; the candidate passes', () => {
    // top(7.5 kg) in 10-15: need = ceil((1000 x 42 - 750 x 32) / 750) = ceil(24) = 24 <= 25, so 10-24.
    const { head } = dropped([ex('w-2', '2026-11-30T17:00:00Z', at(7.5, 11, 10, 10, 10)), ex('w-3', '2026-12-07T17:00:00Z', at(7.5, 11, 10, 10, 10))]);
    const p = coarseOf(runRecalc({ db, plan: head, exposures: topAgain(), runAt: '2026-12-15T09:00:00Z' }));
    assert.equal(p.recommended, 'CHANGE_REP_RANGE');
    const candidate = runRecalc({
      db, plan: head, exposures: topAgain(), runAt: '2026-12-15T09:00:00Z', decisions: { [p.proposalId]: { action: 'accept', option: 'CHANGE_REP_RANGE' } },
    });
    const track = candidate.plan.prescription.tracks[RAISE];
    assert.equal(track.rx.load, 750);
    assert.deepEqual(track.base.repRange, [10, 15]);
    assert.equal(track.rx.target, 10);
    assert.deepEqual(track.rx.repRange, [10, 24]);
    // Stage 6 finding N7: the option quoted the staged track's range, never the base 10-15.
    assert.deepEqual(optionOf(p, 'CHANGE_REP_RANGE').effect.repRange, track.rx.repRange, 'the option\'s range is the staged one');
    assert.equal(optionOf(p, 'CHANGE_REP_RANGE').effect.load, track.rx.load);
    assert.ok(pathCovered(candidate, `/tracks/${RAISE}/rx`, (c) => c.kind === 'RANGE_CHANGE' && c.auto === false), 'an accepted RANGE_CHANGE covers it');
    assert.deepEqual(uncoveredPaths(head.prescription, candidate.plan.prescription, candidate.changelog), []);
    assert.equal(commit(candidate, { db }).validation.passed, true);
  });
});
