// Skips through recalculate() ([PRO 2.11] "Skips", [PRO 2.3] T11 to T13, [PRO 2.12] the SKIP row, "Ids", "Declines";
// edge case 46; R-09-065, R-11-055).
//   For a workout matched to a plan routine, every skipped slot whose track was not performed elsewhere in that workout
//   and is not in PAIN_HOLD adds 1 to the track's skipStreak; any exposure resets it. At 2, SKIP opens (T11, the track
//   goes to SKIP_REVIEW), its trigger being the first skipped workout. Options: SWAP (database swaps), MOVE (the
//   generator finds room in another session), DROP (only if volume and balance still pass; otherwise
//   DROP_AND_REDISTRIBUTE). An accepted MOVE or DROP sets the affected sessions' agreedCount to their new counts in the
//   same changelog item. A decline snoozes SKIP for 21 days; a declined proposal returns after its snooze (edge 46).
// The skipped slots reach recalculate as the rebased plan's `skipped` ({workoutId, startTime, slots}); the sync design's
// matchWorkout reports them per workout ([SYN 2.3.3]).
//
// The plan: sessions A, B, C, each bench 4 x 8-12 (X0), squat 3 x 6-10 (X1) and Incline Bench Press (Dumbbell)
// 2 x 8-12 (X2, one track). Chest gets 4 x 3 + 2 x 3 = 18 direct weekly sets in the intermediate band [10, 20]; without
// the incline press 12, still inside it. Weekly volume needs the taxonomy (DESIGN.md 4.9), passed as `taxonomy`.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, TAXONOMY, api, at, commit, makeExposure, makePlan, makeSession, makeSlot, makeTrack, recordingGenerator, runRecalc,
  uncoveredPaths,
} from './progress-harness.test.mjs';

const BENCH = 'tr-79D0BB3A-1';
const SQUAT = 'tr-D04AC939-1';
const INCLINE = 'tr-07B38369-1';
const LAST = '2026-11-14T17:00:00Z';

function head({ inclineSpec = {}, overlays = {} } = {}) {
  const tracks = [
    makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: 8000, target: 10, sets: 4, slots: ['A0', 'B0', 'C0'], lastExposureAt: LAST }),
    makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], effort: [1, 2], load: 10000, target: 7, slots: ['A1', 'B1', 'C1'], lastExposureAt: LAST }),
    makeTrack({ templateId: '07B38369', entryId: 'incline_press_dumbbell', grid: GRID.DB, range: [8, 12], effort: [1, 2], load: 2400, target: 10, sets: 2, slots: ['A2', 'B2', 'C2'], role: 'accessory', lastExposureAt: LAST, ...inclineSpec }),
  ];
  const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
    makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
    makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939' }),
    makeSlot({ key: `${k}2`, entryId: 'incline_press_dumbbell', templateId: '07B38369' }),
  ]));
  return makePlan({
    tracks, sessions, overlays, planState: { lastEasyWeekEnd: '2026-11-10T09:00:00Z' },
    runtime: { activeFrom: '2026-09-01T10:00:00Z' }, header: { createdAt: '2026-11-15T09:00:00Z' },
  });
}

/** One plan workout of session `k` on `date` that performed bench and squat and left the incline press out. */
function workout(id, k, date) {
  const startTime = `${date}T17:00:00Z`;
  return {
    exposures: [
      makeExposure({ id, slot: `${k}0`, trackId: BENCH, at: startTime, sets: at(80, 10, 10, 10, 10) }),
      makeExposure({ id, slot: `${k}1`, trackId: SQUAT, at: startTime, sets: at(100, 7, 7, 7) }),
    ],
    skipped: { workoutId: id, startTime, slots: [`${k}2`] },
  };
}
// SKIP's MOVE and DROP_AND_REDISTRIBUTE options are laid out by the generator when the proposal is offered (DESIGN.md
// 4.15 GeneratorApi.restructure, kind SKIP with the option and the track): this double answers with the current layout.
const skipGenerator = () => recordingGenerator({
  restructure: (args) => ({
    options: [{ id: args.option ?? 'MOVE', prescription: structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks }), validatorOk: true }],
    recommended: args.option ?? 'MOVE',
  }),
});
function run(plan, workouts, runAt, extra = {}) {
  return runRecalc({
    plan, exposures: workouts.flatMap((w) => w.exposures), rebased: { skipped: workouts.map((w) => w.skipped) }, runAt, taxonomy: TAXONOMY,
    generator: skipGenerator(), ...extra,
  });
}
const skipsOf = (candidate) => candidate.proposals.filter((p) => p.kind === 'SKIP' && p.scope?.trackId === INCLINE);
const incline = (candidate) => candidate.plan.prescription.tracks[INCLINE];

describe('SKIP opens after two skipped plan workouts (T11, [PRO 2.11])', () => {
  test('one skip: skipStreak 1, no SKIP', () => {
    const candidate = run(head(), [workout('w-1', 'A', '2026-11-17')], '2026-11-18T09:00:00Z');
    assert.equal(incline(candidate).counters.skipStreak, 1);
    assert.equal(skipsOf(candidate).length, 0);
    assert.notEqual(incline(candidate).state, 'SKIP_REVIEW');
  });

  test('two: SKIP_REVIEW and a SKIP proposal whose trigger is the first skipped workout', () => {
    const candidate = run(head(), [workout('w-1', 'A', '2026-11-17'), workout('w-2', 'B', '2026-11-19')], '2026-11-20T09:00:00Z');
    assert.equal(incline(candidate).counters.skipStreak, 2);
    assert.equal(incline(candidate).state, 'SKIP_REVIEW');
    const [skip] = skipsOf(candidate);
    assert.ok(skip, 'a SKIP proposal is shown');
    assert.deepEqual(skip.trigger, { since: 'w-1' });
    assert.equal(skip.proposalId, api('proposalId')('SKIP', { trackId: INCLINE }, { since: 'w-1' }));
    assert.equal(incline(candidate).pending, skip.proposalId);
  });

  test('the SKIP options: SWAP to a database swap, MOVE, and DROP or DROP_AND_REDISTRIBUTE', () => {
    const candidate = run(head(), [workout('w-1', 'A', '2026-11-17'), workout('w-2', 'B', '2026-11-19')], '2026-11-20T09:00:00Z');
    const [skip] = skipsOf(candidate);
    const ids = skip.options.map((o) => o.id);
    assert.ok(ids.includes('SWAP'), 'SWAP');
    assert.ok(ids.includes('MOVE'), 'MOVE');
    assert.equal(ids.filter((id) => id === 'DROP' || id === 'DROP_AND_REDISTRIBUTE').length, 1, 'DROP or DROP_AND_REDISTRIBUTE');
    const swap = skip.options.find((o) => o.id === 'SWAP');
    assert.ok(['chest_press_machine', 'push_up'].includes(swap.effect.entryId), `a database swap of the incline press (${swap.effect.entryId})`);
  });

  test('skips do not count under PAIN_HOLD', () => {
    const overlays = {
      'ov-0004': {
        id: 'ov-0004', kind: 'PAIN_REDUCTION', scope: { tracks: [INCLINE] }, effects: { setsBp: 10000, loadBp: 8000, rirAdd: 2 },
        expires: null, progress: { sessions: 0 }, appliedIn: 7, appliedAt: '2026-11-10T09:02:00Z',
        reason: { code: 'PAIN_REPORTED', params: { checkinVersion: 7 } },
      },
    };
    const candidate = run(head({ inclineSpec: { state: 'PAIN_HOLD' }, overlays }), [workout('w-1', 'A', '2026-11-17'), workout('w-2', 'B', '2026-11-19')], '2026-11-20T09:00:00Z');
    assert.equal(incline(candidate).counters.skipStreak, 0);
    assert.equal(incline(candidate).state, 'PAIN_HOLD');
    assert.equal(skipsOf(candidate).length, 0);
  });
});

describe('answers to SKIP ([PRO 2.12] SKIP and "Declines", T13, edge case 46)', () => {
  function opened() {
    const h = head();
    const candidate = run(h, [workout('w-1', 'A', '2026-11-17'), workout('w-2', 'B', '2026-11-19')], '2026-11-20T09:00:00Z');
    return { h, candidate, id: skipsOf(candidate)[0].proposalId };
  }

  test("an accepted DROP removes the exercise and sets each session's agreedCount to its new count (3 -> 2), explained by the changelog", () => {
    const { candidate: first, id } = opened();
    assert.ok(first.proposals.find((p) => p.proposalId === id).options.some((o) => o.id === 'DROP' && o.validatorOk), 'DROP is offered: chest keeps 12 sets');
    const dropped = runRecalc({
      plan: commit(first), exposures: [], runAt: '2026-11-21T09:00:00Z', taxonomy: TAXONOMY, generator: skipGenerator(), decisions: { [id]: { action: 'accept', option: 'DROP' } },
    });
    for (const s of dropped.plan.prescription.sessions) {
      assert.ok(!s.slots.some((x) => x.entryId === 'incline_press_dumbbell'), `session ${s.key} no longer holds the incline press`);
      assert.equal(s.agreedCount, 2, `session ${s.key} agreedCount`);
      assert.equal(s.agreedCount, s.slots.filter((x) => x.managed).length);
    }
    assert.equal(incline(dropped).state, 'RETIRED');
    assert.deepEqual(uncoveredPaths(first.plan.prescription, dropped.plan.prescription, dropped.changelog), []);
    const sessions = dropped.plan.prescription.sessions;
    sessions.forEach((s, i) => {
      assert.ok(dropped.changelog.some((c) => c.paths.some((p) => `/sessions/${i}/agreedCount`.startsWith(p))), `an item covers /sessions/${i}/agreedCount`);
    });
  });

  test("an accepted MOVE asks the generator for room in another session and the candidate's agreedCounts are the new counts", () => {
    const { candidate: first, id } = opened();
    const generator = recordingGenerator({
      restructure: (args) => {
        const prescription = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
        const [a, , c] = prescription.sessions;
        a.slots = a.slots.filter((s) => s.trackId !== INCLINE);
        a.agreedCount = a.slots.length;
        c.slots.push({ ...structuredClone(c.slots.find((s) => s.trackId === INCLINE)), key: 'C3' });
        c.agreedCount = c.slots.length;
        prescription.tracks[INCLINE].slots = ['B2', 'C2', 'C3'];
        return { options: [{ id: 'MOVE_TO_C', prescription, validatorOk: true }], recommended: 'MOVE_TO_C' };
      },
    });
    const moved = runRecalc({
      plan: commit(first), exposures: [], runAt: '2026-11-21T09:00:00Z', generator, taxonomy: TAXONOMY, decisions: { [id]: { action: 'accept', option: 'MOVE' } },
    });
    const call = generator.calls.find((c) => c.member === 'restructure' && c.args.kind === 'SKIP');
    assert.ok(call, 'the generator is asked for the SKIP option');
    assert.equal(call.args.option, 'MOVE');
    assert.equal(call.args.trackId, INCLINE);
    assert.ok(!Object.hasOwn(call.args, 'profileEffects'), 'SKIP\'s layouts decide nothing for the user (DESIGN.md 4.15 GeneratorApi)');
    const counts = Object.fromEntries(moved.plan.prescription.sessions.map((s) => [s.key, s.agreedCount]));
    assert.deepEqual(counts, { A: 2, B: 3, C: 4 });
    assert.deepEqual(uncoveredPaths(first.plan.prescription, moved.plan.prescription, moved.changelog), []);
  });

  test('a decline snoozes SKIP for 21 days: two more skips inside it open nothing; skips after it bring SKIP back with a new id', () => {
    const { candidate: first, id } = opened();
    const declined = runRecalc({ plan: commit(first), exposures: [], runAt: '2026-11-21T09:00:00Z', taxonomy: TAXONOMY, generator: skipGenerator(), decisions: { [id]: { action: 'decline' } } });
    assert.notEqual(incline(declined).state, 'SKIP_REVIEW');
    const inside = run(commit(declined), [workout('w-3', 'A', '2026-11-24'), workout('w-4', 'B', '2026-11-26')], '2026-11-27T09:00:00Z');
    assert.equal(skipsOf(inside).filter((p) => p.status === 'open').length, 0, 'snoozed until 2026-12-12');
    const after = run(commit(inside), [workout('w-5', 'A', '2026-12-14'), workout('w-6', 'B', '2026-12-16')], '2026-12-17T09:00:00Z');
    const back = skipsOf(after).filter((p) => p.status === 'open');
    assert.equal(back.length, 1, 'the snooze is over and the lifter still skips: SKIP is back');
    assert.notEqual(back[0].proposalId, id, 'the declined id stays declined; this is a new episode');
    assert.equal(incline(after).state, 'SKIP_REVIEW');
  });
});
