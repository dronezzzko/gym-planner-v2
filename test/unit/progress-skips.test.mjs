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

import { renderPlanMarkdown } from '../../engine/store/markdown.mjs';
import {
  GRID, R, TAXONOMY, api, at, commit, makeDatabase, makeExposure, makePlan, makeSession, makeSlot, makeTrack, recordingGenerator, runRecalc, toyEntry,
  uncoveredPaths,
} from './progress-harness.test.mjs';

const BENCH = 'tr-79D0BB3A-1';
const SQUAT = 'tr-D04AC939-1';
const INCLINE = 'tr-07B38369-1';
const LAST = '2026-11-14T17:00:00Z';

// `extraA` adds a slot (and its track) to session A.
function head({ inclineSpec = {}, overlays = {}, db, profile, benchSets = 4, extraA = null } = {}) {
  const tracks = [
    makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: 8000, target: 10, sets: benchSets, slots: ['A0', 'B0', 'C0'], lastExposureAt: LAST }),
    makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], effort: [1, 2], load: 10000, target: 7, slots: ['A1', 'B1', 'C1'], lastExposureAt: LAST }),
    makeTrack({ templateId: '07B38369', entryId: 'incline_press_dumbbell', grid: GRID.DB, range: [8, 12], effort: [1, 2], load: 2400, target: 10, sets: 2, slots: ['A2', 'B2', 'C2'], role: 'accessory', lastExposureAt: LAST, ...inclineSpec }),
    ...(extraA ? [extraA.track] : []),
  ];
  const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
    makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
    makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939' }),
    makeSlot({ key: `${k}2`, entryId: 'incline_press_dumbbell', templateId: '07B38369' }),
    ...(extraA && k === 'A' ? [extraA.slot] : []),
  ]));
  return makePlan({
    tracks, sessions, overlays, db, profile, planState: { lastEasyWeekEnd: '2026-11-10T09:00:00Z' },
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

// Final coach finding P11F-01 ([PRO 2.12] SKIP, 2.22 step 6): a SKIP's SWAP is priced as a swap request is, so it names
// the first of the track's candidates (the incline press's database swaps in order: the chest press machine, then the
// push-up) whose swap the validator accepts on the candidate. Before the fix it named the first candidate only, so a
// first candidate over the time cap showed SWAP as blocked while the push-up passed, and the lifter was told no swap was
// possible. The chest press here is made slow (unilateral, a high setup class); at a 40-minute cap it runs session A
// over the cap's budget (C5) and the push-up does not.
describe('a SKIP\'s SWAP names the first candidate the validator accepts (P11F-01; [PRO 2.12], 2.22 step 6)', () => {
  const db = makeDatabase({ chest_press_machine: { unilateral: true, setup: 'high' } });
  const offered = (cap) => {
    const h = head({ db, profile: { sessionCapMin: cap } });
    const candidate = run(h, [workout('w-1', 'A', '2026-11-17'), workout('w-2', 'B', '2026-11-19')], '2026-11-20T09:00:00Z', { db });
    const [skip] = skipsOf(candidate);
    assert.ok(skip, 'a SKIP proposal is shown');
    return { h, candidate, skip, swap: skip.options.find((o) => o.id === 'SWAP') };
  };

  test('40 minutes: the chest press is over the cap, the push-up passes, so SWAP names the push-up and passes', () => {
    const { swap } = offered(40);
    assert.equal(swap.validatorOk, true, JSON.stringify(swap));
    assert.equal(swap.effect.entryId, 'push_up');
    assert.equal(swap.effect.templateId, toyEntry('push_up').hevy.templateId);
    assert.equal(Object.hasOwn(swap, 'blockedBy'), false);
    assert.equal(Object.hasOwn(swap.effect, 'overBudget'), false);
  });

  test('40 minutes, SWAP accepted: the push-up the option named takes the incline press\'s place in A, B and C', () => {
    const { candidate: first, skip } = offered(40);
    const swapped = runRecalc({
      plan: commit(first), db, exposures: [], runAt: '2026-11-21T09:00:00Z', taxonomy: TAXONOMY, generator: skipGenerator(), decisions: { [skip.proposalId]: { action: 'accept', option: 'SWAP' } },
    });
    for (const s of swapped.plan.prescription.sessions) {
      assert.ok(s.slots.some((x) => x.entryId === 'push_up'), `session ${s.key} holds the push-up`);
      assert.ok(!s.slots.some((x) => x.entryId === 'incline_press_dumbbell' || x.entryId === 'chest_press_machine'), `session ${s.key}`);
    }
    assert.equal(incline(swapped).state, 'RETIRED');
  });

  test('45 minutes: both pass, so SWAP names the first, the chest press; 38 minutes: neither passes, so it names the first, blocked by C5', () => {
    const roomy = offered(45).swap;
    assert.deepEqual([roomy.validatorOk, roomy.effect.entryId], [true, 'chest_press_machine']);
    const tight = offered(38).swap;
    assert.deepEqual([tight.validatorOk, tight.blockedBy, tight.effect.entryId], [false, 'C5', 'chest_press_machine']);
    assert.equal(tight.effect.overBudget.session, 'A', 'the first candidate\'s time estimate blocks it');
  });
});

// Final coach finding P11F-02 (D-071: options name what they put in before the user chooses; [PRO 2.12] SKIP): a SKIP's
// DROP_AND_REDISTRIBUTE gives the dropped sets to the exercises the plan already has, and MOVE puts only the skipped
// exercise in another session. Before the fix the generator's layout could fill the dropped slot with a new exercise
// (Face Pull in persona 11's plan) that the option never named. Now the generator is asked for layouts with every
// exercise the plan does not hold banned, and a layout that still puts in a session an exercise that session does not
// hold is not offered (the track's SWAP names such an exercise). Bench has 2 sets here, so chest keeps 6 weekly sets
// without the incline press, below its floor: DROP does not pass and the SKIP offers DROP_AND_REDISTRIBUTE. The
// generator double lays the options out as each test says.
describe('a SKIP\'s DROP_AND_REDISTRIBUTE and MOVE put in no exercise the option does not name (P11F-02, D-071)', () => {
  const CHEST_PRESS = 'tr-7EB3F7C3-1';
  const without = (args) => {
    const p = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
    for (const s of p.sessions) {
      s.slots = s.slots.filter((x) => x.trackId !== INCLINE);
      s.agreedCount = s.slots.length;
    }
    delete p.tracks[INCLINE];
    return p;
  };
  // The incline press's sets given to bench (4 -> 5): a redistribution with the exercises the plan has.
  const redistributed = (args) => {
    const p = without(args);
    p.tracks[BENCH].rx.sets = 5;
    p.tracks[BENCH].base.sets = 5;
    return p;
  };
  // The dropped slots filled with Chest Press (Machine), which no session holds.
  const filled = (args) => {
    const p = without(args);
    for (const s of p.sessions) {
      s.slots.push(makeSlot({ key: `${s.key}2`, entryId: 'chest_press_machine', templateId: '7EB3F7C3', trackId: CHEST_PRESS }));
      s.agreedCount = s.slots.length;
    }
    p.tracks[CHEST_PRESS] = makeTrack({ templateId: '7EB3F7C3', entryId: 'chest_press_machine', range: [8, 12], load: null, target: 8, sets: 2, slots: ['A2', 'B2', 'C2'], role: 'accessory' });
    return p;
  };
  // Squat added to B as a second exercise of its own track: an exercise the plan holds, but not in that slot's session
  // alone (it is in every session already), so this layout adds the incline press's sets to squat in place.
  const layouts = (spec) => recordingGenerator({
    restructure: (args) => {
      const list = (spec[args.option] ?? []).map(([id, make]) => ({ id, prescription: make(args), validatorOk: true }));
      return { options: list, recommended: list[0]?.id ?? null };
    },
  });
  const offer = (generator) => {
    const workouts = [workout('w-1', 'A', '2026-11-17'), workout('w-2', 'B', '2026-11-19')];
    const candidate = runRecalc({
      plan: head({ benchSets: 2 }), exposures: workouts.flatMap((w) => w.exposures), rebased: { skipped: workouts.map((w) => w.skipped) }, runAt: '2026-11-20T09:00:00Z', taxonomy: TAXONOMY, generator,
    });
    const [skip] = skipsOf(candidate);
    assert.ok(skip, 'a SKIP proposal is shown');
    return { candidate, skip, option: (id) => skip.options.find((o) => o.id === id) };
  };

  test('a layout that fills the dropped slot with a new exercise is not offered: DROP_AND_REDISTRIBUTE is blocked (NO_FITTING_RESTRUCTURE)', () => {
    const generator = layouts({ DROP_AND_REDISTRIBUTE: [['FILLED', filled]], MOVE: [] });
    const { option } = offer(generator);
    const drop = option('DROP_AND_REDISTRIBUTE');
    assert.deepEqual([drop.validatorOk, drop.blockedBy], [false, 'NO_FITTING_RESTRUCTURE']);
  });

  test('of the layouts, the one that gives the sets to the exercises the plan has is offered, and accepting it puts no new exercise in', () => {
    const spec = { DROP_AND_REDISTRIBUTE: [['FILLED', filled], ['REDISTRIBUTED', redistributed]], MOVE: [] };
    const { candidate: first, skip, option } = offer(layouts(spec));
    const drop = option('DROP_AND_REDISTRIBUTE');
    assert.deepEqual([drop.validatorOk, drop.effect.generatorOption], [true, 'REDISTRIBUTED'], 'the recommended layout fills the slot, so the next one is offered');
    const applied = runRecalc({
      plan: commit(first), exposures: [], runAt: '2026-11-21T09:00:00Z', generator: layouts(spec), decisions: { [skip.proposalId]: { action: 'accept', option: 'DROP_AND_REDISTRIBUTE' } },
    });
    for (const s of applied.plan.prescription.sessions) {
      assert.deepEqual(s.slots.map((x) => x.entryId), ['bench_press_barbell', 'squat_barbell'], `session ${s.key}`);
    }
    assert.equal(applied.plan.prescription.tracks[BENCH].rx.sets, 5, 'the dropped sets went to the bench press');
    assert.equal(incline(applied).state, 'RETIRED');
  });

  test('a layout that puts an exercise the plan holds into a session that does not hold it is not offered either; MOVE may put in the skipped exercise', () => {
    // The head with Lat Pulldown (Cable) in A only (A3): a layout that gives the incline press's place in B to the
    // pulldown puts in B an exercise B does not hold.
    const PULLDOWN = 'tr-6A6C31A5-1';
    const withPulldown = head({
      benchSets: 2,
      extraA: {
        slot: makeSlot({ key: 'A3', entryId: 'lat_pulldown_cable', templateId: '6A6C31A5', trackId: PULLDOWN }),
        track: makeTrack({ templateId: '6A6C31A5', entryId: 'lat_pulldown_cable', range: [8, 12], load: 4000, target: 8, slots: ['A3'], role: 'accessory', lastExposureAt: LAST }),
      },
    });
    const pulldownInB = (args) => {
      const p = without(args);
      const b = p.sessions.find((x) => x.key === 'B');
      b.slots.push(makeSlot({ key: 'B2', entryId: 'lat_pulldown_cable', templateId: '6A6C31A5', trackId: PULLDOWN }));
      p.tracks[PULLDOWN].slots = ['A3', 'B2'];
      return p;
    };
    // MOVE: the incline press out of B and C, kept in A, where it is already; nothing else changes.
    const moveToA = (args) => {
      const p = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
      for (const x of p.sessions) if (x.key !== 'A') x.slots = x.slots.filter((y) => y.trackId !== INCLINE);
      p.tracks[INCLINE].slots = ['A2'];
      return p;
    };
    const generator = layouts({ DROP_AND_REDISTRIBUTE: [['PULLDOWN_IN_B', pulldownInB]], MOVE: [['FILLED', filled], ['MOVE_TO_A', moveToA]] });
    const workouts = [workout('w-1', 'A', '2026-11-17'), workout('w-2', 'B', '2026-11-19')];
    const candidate = runRecalc({
      plan: withPulldown, exposures: workouts.flatMap((w) => w.exposures), rebased: { skipped: workouts.map((w) => w.skipped) }, runAt: '2026-11-20T09:00:00Z', taxonomy: TAXONOMY, generator,
    });
    const [skip] = skipsOf(candidate);
    const drop = skip.options.find((o) => o.id === 'DROP_AND_REDISTRIBUTE');
    assert.deepEqual([drop.validatorOk, drop.blockedBy], [false, 'NO_FITTING_RESTRUCTURE'], 'the pulldown is the plan\'s, but new to B');
    const move = skip.options.find((o) => o.id === 'MOVE');
    assert.deepEqual([move.validatorOk, move.effect.generatorOption], [true, 'MOVE_TO_A'], 'MOVE takes the layout that puts in no other exercise');
  });

  test('the generator is asked with every exercise the plan does not hold banned for MOVE and DROP_AND_REDISTRIBUTE, the plan\'s own exercises kept', () => {
    const generator = layouts({ DROP_AND_REDISTRIBUTE: [['REDISTRIBUTED', redistributed]], MOVE: [] });
    offer(generator);
    const calls = generator.calls.filter((c) => c.member === 'restructure' && c.args.kind === 'SKIP');
    assert.deepEqual(calls.map((c) => c.args.option).sort(), ['DROP_AND_REDISTRIBUTE', 'MOVE']);
    for (const call of calls) {
      const ban = call.args.profile.overrides.ban;
      for (const id of ['bench_press_barbell', 'squat_barbell', 'incline_press_dumbbell']) assert.ok(!ban.includes(id), `${call.args.option}: ${id} is the plan's`);
      for (const id of ['chest_press_machine', 'push_up', 'goblet_squat', 'lat_pulldown_cable']) assert.ok(ban.includes(id), `${call.args.option}: ${id} is not in the plan`);
    }
    assert.deepEqual(head().profile.overrides.ban, [], 'the bans are the call\'s input only, never the plan\'s profile');
  });
});

// Final coach finding P11F-02, the changelog: plan.md's reasons for the changes an accepted SKIP option made. The
// incline press's own line says it was left out and the user chose to drop it; a change the new layout made to another
// exercise (here squat's rest, 120 -> 150 s, and bench's sets) is part of the new layout for the choice on the incline
// press, and never reads as if that exercise had been left out (before the fix: "Squat (Barbell): rest timer 2 min ->
// 2 min 30 s. Why: it was left out of its routine several times; you chose to drop it and give its sets to other
// exercises").
describe('plan.md\'s changelog after DROP_AND_REDISTRIBUTE names the exercise the choice was on (P11F-02)', () => {
  test('the dropped exercise\'s line keeps the skip; squat\'s rest and bench\'s sets are part of the new layout for the choice on the incline press', () => {
    const SPEC_LAYOUT = (args) => {
      const p = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
      for (const s of p.sessions) {
        s.slots = s.slots.filter((x) => x.trackId !== INCLINE);
        for (const x of s.slots) if (x.trackId === SQUAT) x.restSeconds = 150;
        s.agreedCount = s.slots.length;
      }
      delete p.tracks[INCLINE];
      p.tracks[BENCH].rx.sets = 5;
      p.tracks[BENCH].base.sets = 5;
      return p;
    };
    const generator = () => recordingGenerator({
      restructure: (args) => (args.option === 'DROP_AND_REDISTRIBUTE' ? { options: [{ id: 'REDISTRIBUTED', prescription: SPEC_LAYOUT(args), validatorOk: true }], recommended: 'REDISTRIBUTED' } : { options: [], recommended: null }),
    });
    const workouts = [workout('w-1', 'A', '2026-11-17'), workout('w-2', 'B', '2026-11-19')];
    const first = runRecalc({
      plan: head({ benchSets: 2 }), exposures: workouts.flatMap((w) => w.exposures), rebased: { skipped: workouts.map((w) => w.skipped) }, runAt: '2026-11-20T09:00:00Z', taxonomy: TAXONOMY, generator: generator(),
    });
    const [skip] = skipsOf(first);
    assert.equal(skip.options.find((o) => o.id === 'DROP_AND_REDISTRIBUTE')?.validatorOk, true);
    const applied = runRecalc({
      plan: commit(first), exposures: [], runAt: '2026-11-21T09:00:00Z', taxonomy: TAXONOMY, generator: generator(), decisions: { [skip.proposalId]: { action: 'accept', option: 'DROP_AND_REDISTRIBUTE' } },
    });
    assert.ok(applied.changelog.some((c) => c.kind === 'RESTRUCTURE' && c.reason.code === 'SKIP_DROP_AND_REDISTRIBUTE'), 'the layout is applied');
    // The stored plan keeps the answered proposal in runtime.proposals, as apply records it.
    const proposals = { ...applied.plan.runtime.proposals, [skip.proposalId]: { ...skip, status: 'accepted' } };
    const plan = { ...applied.plan, changelog: applied.changelog, runtime: { ...applied.plan.runtime, proposals } };
    const text = renderPlanMarkdown(plan, { db: makeDatabase(), taxonomy: TAXONOMY, R, rules: R, catalog: null, resolution: null, links: { links: {} }, phrasebook: null });
    const lines = text.split('\n');
    const changes = lines.slice(lines.indexOf('## Changes in this version'));
    const own = 'Why: it was left out of its routine several times; you chose to drop it and give its sets to other exercises.';
    const layout = 'Why: part of the new layout for your choice on Incline Bench Press (Dumbbell): drop it and give its sets to other exercises.';
    const squat = changes.filter((l) => l.startsWith('- Squat (Barbell):') && l.includes('rest timer'));
    assert.ok(squat.length > 0, changes.join('\n'));
    for (const l of squat) assert.ok(l.endsWith(layout), l);
    const bench = changes.filter((l) => l.startsWith('- Bench Press (Barbell):') && l.includes('sets'));
    assert.ok(bench.length > 0, changes.join('\n'));
    for (const l of bench) assert.ok(l.endsWith(layout), l);
    const dropped = changes.filter((l) => l.includes('Incline Bench Press (Dumbbell) dropped'));
    assert.ok(dropped.length > 0, changes.join('\n'));
    for (const l of dropped) assert.ok(l.endsWith(own), l);
    for (const l of changes.filter((x) => x.startsWith('- Squat (Barbell):') || x.startsWith('- Bench Press (Barbell):'))) {
      assert.doesNotMatch(l, /Why: it was left out/, 'never said of squat or bench');
    }
  });
});
