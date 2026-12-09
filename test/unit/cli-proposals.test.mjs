// Tests for the previews' proposal options and the decisions the user is offered (package S4-16; DESIGN.md 5.3
// `proposals` and "plan summary"; Stage 6 findings P9R-03, P5-05, P5-06 and p2 N6), on the store harness's toy plan
// (synthetic, D-010). An option carries what taking it changes, in the exercise's unit, so the skill quotes the
// option's own numbers: a jump's load, the range it re-bases to and the reps it restarts at, a set option's count, for
// a generated restructure the weekly volume per muscle before and after, each session's minutes, the exercises it
// moves and the decisions it records with the amount each accepts, and for a swap the exercise it swaps to, by its
// Hevy title, in the preview and in plan-show. The plan summary's open decisions carry the record "Accept this" adds,
// with the amount accepted, so a deeper shortfall later is a new decision.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { planSummary } from '../../engine/commands/plan-generate.mjs';
import { run as planShow } from '../../engine/commands/plan-show.mjs';
import { proposalsOf } from '../../engine/commands/recalc-preview.mjs';
import { decisionCovers, decisionFor } from '../../engine/plan/validate.mjs';
import { contentHashOf, prescriptionOf } from '../../engine/store/versions.mjs';
import {
  GRID, R as PROGRESS_RULES, at, makeDatabase, makeExposure, makePlan, makeSession, makeSlot, makeTrack, runRecalc, toyEntry,
} from './progress-harness.test.mjs';
import { DB, PLAN_ID, RESOLUTION, RULES, buildVersion } from './store-fake-harness.test.mjs';
import { tempState } from './store-harness.test.mjs';

const I = { R: RULES, db: DB };

function plan() {
  const head = buildVersion();
  const track = Object.values(head.prescription.tracks).find((t) => t.templateType === 'weight_reps' && t.grid?.kind === 'list' && t.slots.length === 1);
  assert.ok(track, 'the toy plan has a dumbbell exercise of one slot');
  track.rx.load = 600;
  return { head, track };
}

describe('proposal options carry their own numbers (P9R-03, P5-05)', () => {
  test('a coarse step\'s jump gives its load in the exercise\'s unit, the re-based range and the restart; a set option its count', () => {
    const { head, track } = plan();
    const [view] = proposalsOf([{
      proposalId: 'pr-000000000001', kind: 'COARSE_STEP', scope: { trackId: track.trackId },
      reason: { code: 'JUMP_TOO_LARGE', params: { load: 600, top: 23 } },
      options: [
        { id: 'SWAP_VARIATION', effect: { direction: 'finer' }, validatorOk: false, blockedBy: 'NO_ELIGIBLE_SWAP' },
        { id: 'SET_COUNT', effect: { sets: 5, direction: 1 }, validatorOk: true },
        { id: 'CHANGE_REP_RANGE', effect: { repRange: [8, 12], load: 750, target: 8 }, validatorOk: true },
        { id: 'TAKE_THE_JUMP', effect: { load: 750, target: 9, repRange: [9, 23], expectedReps: 7 }, validatorOk: true },
      ],
      recommended: 'TAKE_THE_JUMP',
    }], head, I, []);
    assert.deepEqual(view.reason.params, { load: '6 kg', top: 23 });
    const byId = Object.fromEntries(view.options.map((o) => [o.id, o]));
    assert.deepEqual(byId.TAKE_THE_JUMP, { id: 'TAKE_THE_JUMP', label: 'Take the jump', validatorOk: true, load: '7.5 kg', repRange: [9, 23], target: 9, expectedReps: 7 });
    assert.deepEqual(byId.CHANGE_REP_RANGE, { id: 'CHANGE_REP_RANGE', label: 'Change rep range', validatorOk: true, load: '7.5 kg', repRange: [8, 12], target: 8 });
    assert.deepEqual(byId.SET_COUNT, { id: 'SET_COUNT', label: 'Set count', validatorOk: true, sets: 5 });
    assert.deepEqual(byId.SWAP_VARIATION, { id: 'SWAP_VARIATION', label: 'Swap variation', validatorOk: false, blockedBy: 'NO_ELIGIBLE_SWAP' }, 'a swap carries no prescription of its own');
  });

  test('a generated restructure gives the weekly sets per muscle before and after, each session\'s minutes and the moves', () => {
    const { head } = plan();
    const volume = { setsBefore: 40, setsAfter: 46, raised: ['chest', 'lats'], lowered: [], weekly: { chest: [4, 7], lats: [5, 8] } };
    const [view] = proposalsOf([{
      proposalId: 'pr-000000000002', kind: 'RETURN_TO_LEVEL', scope: {}, reason: { code: 'RETURNING_DONE', params: {} },
      options: [
        {
          id: 'GENERATED', validatorOk: true,
          effect: { generated: true, sessions: 3, exercises: [6, 6, 6], minutes: { A: 52, B: 55, C: 50 }, volume, reordered: [{ session: 'A', from: 'A3', to: 'A0' }] },
        },
        { id: 'CAP_70', validatorOk: true, effect: { generated: true, label: 'a 70-minute cap', profile: { sessionCapMin: 70 }, minutes: { A: 64 }, decisions: [{ code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'biceps' }, extra: 1 }] } },
      ],
      recommended: 'GENERATED',
    }], head, I, []);
    const [generated, longer] = view.options;
    assert.deepEqual(generated, {
      id: 'GENERATED', label: 'Generated', validatorOk: true, volume, minutes: { A: 52, B: 55, C: 50 }, reordered: [{ session: 'A', from: 'A3', to: 'A0' }],
    });
    assert.deepEqual(longer, {
      id: 'CAP_70', label: 'A 70-minute cap', validatorOk: true, profile: { sessionCapMin: 70 },
      decisions: [{ code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'biceps' } }], minutes: { A: 64 },
    });
  });

  // Stage 6 findings p3-advanced/last/N8 and N16 (§1 the cap is a hard constraint; §9 the user sees what an option
  // changes): a layout offered because sessions run long says how long its sessions take at the lifter's logged pace
  // and whether that fits the cap (`paced`), and names the exercises it takes out of a session (`removed`), so the skill
  // can say that no option fits and name what goes before the user chooses.
  test('a layout for sessions that run long gives its sessions at the logged pace and the exercises it removes', () => {
    const { head } = plan();
    const paced = { pace: 1.4, minutes: { A: 74.2, B: 98.7 }, fits: false };
    const removed = [{ session: 'A', entryId: 'face_pull', name: 'Face Pull' }, { session: 'B', entryId: 'rope_pushdown', name: 'Triceps Rope Pushdown' }];
    const [view] = proposalsOf([{
      proposalId: 'pr-000000000003', kind: 'RESTRUCTURE_SHORTER', scope: {}, reason: { code: 'OVER_TIME_CAP', params: { share: 1, pace: 1.4 } },
      options: [
        { id: 'SUPERSETS', validatorOk: true, effect: { generated: true, minutes: { A: 53, B: 70.5 }, paced, removed } },
        { id: 'FEWER_EXERCISES', validatorOk: true, effect: { generated: true, minutes: { A: 50, B: 52 }, paced: { pace: 1.4, minutes: { A: 70, B: 72.8 }, fits: true }, removed: [] } },
      ],
      recommended: 'FEWER_EXERCISES',
    }], head, I, []);
    const [supersets, fewer] = view.options;
    assert.deepEqual(supersets, { id: 'SUPERSETS', label: 'Supersets', validatorOk: true, minutes: { A: 53, B: 70.5 }, paced, removed });
    assert.deepEqual(fewer.paced, { pace: 1.4, minutes: { A: 70, B: 72.8 }, fits: true });
    assert.deepEqual(fewer.removed, [], 'a layout that keeps every exercise says so');
  });
});

// Stage 6 finding p3-advanced/verify/N20 (D-086: the skill cites a preference for supersets only beside the pairs a
// layout makes, naming each by exercise and routine): a generated layout's superset pairs (`effect.pairs`, `{session,
// entryIds}`) are printed with `names`, each exercise's Hevy title in the order of `entryIds` (the title Hevy shows
// when the catalog's drifted), so the skill never resolves an entry id itself; a layout that pairs nothing new prints
// none.
describe('a superset layout names the pairs it makes (N20)', () => {
  /** A RESTRUCTURE_SHORTER whose superset layout pairs two exercises in each of the toy plan's first two sessions. */
  function pairsProposal(head) {
    const [first, second] = head.prescription.sessions.filter((s) => s.status === 'active');
    const ids = (s) => s.slots.map((slot) => slot.entryId).filter((id) => typeof id === 'string');
    assert.ok(ids(first).length >= 2 && ids(second).length >= 3, 'the toy plan has the exercises to pair');
    const pairs = [{ session: first.key, entryIds: ids(first).slice(0, 2) }, { session: second.key, entryIds: ids(second).slice(1, 3).reverse() }];
    return {
      pairs,
      stored: {
        proposalId: 'pr-000000000006', kind: 'RESTRUCTURE_SHORTER', scope: {}, reason: { code: 'OVER_TIME_CAP', params: { share: 1 } },
        options: [
          { id: 'SUPERSETS', validatorOk: true, effect: { generated: true, minutes: { [first.key]: 40, [second.key]: 41 }, removed: [], pairs } },
          { id: 'FEWER_SETS', validatorOk: true, effect: { generated: true, minutes: { [first.key]: 42, [second.key]: 43 }, removed: [] } },
        ],
        recommended: 'SUPERSETS',
      },
    };
  }

  test('each pair keeps its session and entry ids, with its exercises\' Hevy titles in the same order', () => {
    const { head } = plan();
    const { pairs, stored } = pairsProposal(head);
    const [view] = proposalsOf([stored], head, I, []);
    const [supersets, fewer] = view.options;
    assert.deepEqual(supersets.pairs, pairs.map((p) => ({ session: p.session, entryIds: p.entryIds, names: p.entryIds.map((id) => hevyTitle(id)) })));
    assert.equal(Object.hasOwn(fewer, 'pairs'), false, 'a layout that pairs nothing new prints no pairs');
    assert.deepEqual(stored.options[0].effect.pairs, pairs, 'the stored option is left as it was');
  });

  test('a pair names an exercise by the title Hevy shows when the catalog\'s title drifted', () => {
    const { head } = plan();
    const { pairs, stored } = pairsProposal(head);
    const [a, b] = pairs[0].entryIds;
    const drifted = { ...RESOLUTION, entries: { ...RESOLUTION.entries, [a]: { ...RESOLUTION.entries[a], titleDrift: { live: 'My Renamed Exercise' } } } };
    const [view] = proposalsOf([stored], head, { ...I, resolution: drifted }, []);
    assert.deepEqual(view.options[0].pairs[0].names, ['My Renamed Exercise', hevyTitle(b)]);
  });
});

// D-084 (Stage 6 finding p3-advanced/closeout/N16; BRIEF §1 the time cap is a hard constraint and the user's call):
// when no layout that passes fits the cap at the lifter's pace, the preview gives the recommendation recalculation made
// (the closest layout) with its costs, and carries the cap question to ask beside it: raise the limit to what the
// recommended layout needs at that pace (in the interview's 5-minute steps, at most 180), or keep it. Neither answer is
// recommended. A layout that fits needs no such question.
describe('a time restructure that no layout fits carries the cap question (D-084, N16)', () => {
  const sessions = { A: { loggedMin: 81, estimatedMin: 54.9 }, B: { loggedMin: 83, estimatedMin: 56.3 } };
  const layout = (id, minutes, fits, extra = {}) => ({
    id, validatorOk: true, ...extra,
    effect: { generated: true, minutes: Object.fromEntries(Object.entries(minutes).map(([k, m]) => [k, Math.round(m / 1.48)])), paced: { pace: 1.48, minutes, fits }, removed: [], ...(extra.effect ?? {}) },
  });
  const shorter = (options, recommended, profile = {}) => {
    const { head } = plan();
    Object.assign(head.profile, { sessionCapMin: 60 }, profile);
    const [view] = proposalsOf([{
      proposalId: 'pr-000000000004', kind: 'RESTRUCTURE_SHORTER', scope: {},
      reason: { code: 'OVER_TIME_CAP', params: { share: 1, pace: 1.48, sessions } }, options, recommended,
    }], head, I, []);
    return view;
  };
  const decisions = [{ code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'calves' }, value: 5 }];
  const removed = [{ session: 'B', entryId: 'face_pull', name: 'Face Pull' }];

  test('none fits: the closest recommended layout keeps its costs, and the question raises the limit to what it needs', () => {
    const view = shorter([
      layout('SUPERSETS', { A: 54.8, B: 66.2 }, false, { effect: { decisions, removed } }),
      layout('FEWER_SETS', { A: 57.5, B: 62.2 }, false),
      { ...layout('FEWER_EXERCISES', { A: 50, B: 52 }, true), validatorOk: false, blockedBy: 'CAP_TOO_SHORT' },
    ], 'FEWER_SETS');
    assert.equal(view.recommended, 'FEWER_SETS', 'the preview gives recalculation\'s recommendation');
    const supersets = view.options.find((o) => o.id === 'SUPERSETS');
    assert.deepEqual(supersets.decisions, [{ code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'calves' }, value: 5 }], 'an option states every muscle it takes below its minimum');
    assert.deepEqual(supersets.removed, removed, 'and every exercise it removes');
    const q = view.capQuestion;
    assert.ok(q, 'a blocked layout that would fit does not answer the overrun, so the question is asked');
    assert.equal(q.kind, 'SESSION_CAP');
    assert.equal(q.capMin, 60);
    assert.equal(q.pace, 1.48);
    assert.equal(q.layoutMin, 62.2, 'the recommended layout\'s longest session at the pace');
    assert.equal(q.planMin, 83.3, 'the plan as it is: its longest estimate times the pace, to a tenth');
    assert.deepEqual(q.options.map((o) => o.id), ['RAISE_CAP', 'KEEP_CAP']);
    assert.deepEqual(q.options[0].profileChanges, { sessionCapMin: 65 }, 'up to the 5-minute step at which the recommended layout fits');
    assert.match(q.options[0].label, /65/);
    assert.equal(q.options[1].profileChanges, undefined, 'keeping the limit changes nothing');
    assert.match(q.options[1].label, /60/);
    assert.equal(q.recommended, null, 'a longer session is the user\'s call');
    for (const key of ['header', 'text']) assert.equal(typeof q[key], 'string');
  });

  test('a passing layout that fits at the pace needs no cap question', () => {
    const view = shorter([layout('SUPERSETS', { A: 62, B: 66 }, false), layout('FEWER_SETS', { A: 55.3, B: 58.9 }, true)], 'FEWER_SETS');
    assert.equal(Object.hasOwn(view, 'capQuestion'), false);
  });

  test('without the lifter\'s pace (too few timed workouts) there is no cap question', () => {
    const view = shorter([{ id: 'SUPERSETS', validatorOk: true, effect: { generated: true, minutes: { A: 52, B: 55 }, removed: [] } }], 'SUPERSETS');
    assert.equal(Object.hasOwn(view, 'capQuestion'), false);
  });

  test('the cap measured is an accepted CAP_OVERRIDE\'s; with no layout passing, the raise is what the plan as it is needs', () => {
    const override = { acceptedDecisions: [{ code: 'CAP_OVERRIDE', scope: {}, value: 70 }] };
    const view = shorter([{ ...layout('SUPERSETS', { A: 71, B: 74.4 }, false), validatorOk: false, blockedBy: 'VALIDATION' }], 'SUPERSETS', override);
    const q = view.capQuestion;
    assert.equal(q.capMin, 70);
    assert.equal(q.layoutMin, null, 'no passing layout is recommended');
    assert.deepEqual(q.options[0].profileChanges, { sessionCapMin: 85 }, 'the plan as it is needs 83.3 minutes at the pace');
  });

  test('the raise stops at the longest cap a profile holds, and a cap already there has nothing to raise', () => {
    const long = { A: 150, B: 183.4 };
    assert.deepEqual(shorter([layout('FEWER_SETS', long, false)], 'FEWER_SETS', { sessionCapMin: 170 }).capQuestion.options[0].profileChanges, { sessionCapMin: 180 });
    assert.equal(Object.hasOwn(shorter([layout('FEWER_SETS', long, false)], 'FEWER_SETS', { sessionCapMin: 180 }), 'capQuestion'), false);
  });

  test('only a time restructure carries it', () => {
    const { head } = plan();
    const [view] = proposalsOf([{
      proposalId: 'pr-000000000005', kind: 'RETURN_TO_LEVEL', scope: {}, reason: { code: 'RETURNING_BLOCK_DONE', params: {} },
      options: [layout('GENERATED', { A: 99 }, false)], recommended: 'GENERATED',
    }], head, I, []);
    assert.equal(Object.hasOwn(view, 'capQuestion'), false);
  });
});

// The exact Hevy title of a database entry the toy catalog resolves (DESIGN.md 10.1: the title the user sees in Hevy).
function hevyTitle(entryId) {
  const entry = DB.entries.get(entryId);
  assert.equal(entry?.hevy?.status, 'resolved', `${entryId} is resolved in the toy database`);
  return entry.hevy.title;
}

// Other database entries of an entry's movement pattern, in id order: the variations a swap can name.
function variationsOf(entryId) {
  const pattern = DB.entries.get(entryId).movementPattern;
  return [...DB.entries.values()].filter((e) => e.id !== entryId && e.movementPattern === pattern).map((e) => e.id).sort();
}

const otherMethod = (method) => (method === 'double' ? 'linear' : 'double');

/** A toy plan with a track of one slot that has a variation in the database, and a safety swap's slot in session A. */
function swapPlan() {
  const head = buildVersion();
  const tracks = Object.values(head.prescription.tracks);
  const track = tracks.find((t) => t.slots.length === 1 && variationsOf(t.entryId).length > 0);
  assert.ok(track, 'the toy plan has an exercise of one slot with a variation in the database');
  const session = head.prescription.sessions.find((s) => s.status === 'active' && s.slots.some((x) => x.trackId !== track.trackId && variationsOf(x.entryId).length >= 2));
  assert.ok(session, 'the toy plan has a session with another exercise that has two variations');
  const slot = session.slots.find((x) => x.trackId !== track.trackId && variationsOf(x.entryId).length >= 2);
  return { head, track, session, slot, slotTrack: head.prescription.tracks[slot.trackId] };
}

/** A STALL proposal whose swap names its target, and a safety swap with two candidates, as the plan stores them. */
function swapProposals(x) {
  const [variation] = variationsOf(x.track.entryId);
  const [first, second] = variationsOf(x.slot.entryId);
  const effectOf = (id, method) => ({ entryId: id, templateId: DB.entries.get(id).hevy.templateId, ...(method ? { method } : {}) });
  return {
    variation,
    first,
    second,
    stored: [
      {
        proposalId: 'pr-00000000000a', kind: 'STALL', scope: { trackId: x.track.trackId }, status: 'open',
        reason: { code: 'NO_PROGRESS', params: {} },
        options: [
          { id: 'SWAP_VARIATION', effect: { direction: 'similar', ...effectOf(variation, otherMethod(x.track.method)) }, validatorOk: true },
          { id: 'SET_COUNT', effect: { sets: 4, direction: 1 }, validatorOk: true },
        ],
        recommended: 'SWAP_VARIATION',
      },
      {
        proposalId: 'pr-00000000000b', kind: 'SAFETY_SWAP', scope: { session: x.session.key, slot: x.slot.key }, status: 'open',
        reason: { code: 'INPUT_CHANGE', params: { cause: 'equipment' } },
        options: [
          { id: 'SWAP', effect: effectOf(first, otherMethod(x.slotTrack.method)), validatorOk: true },
          { id: 'SWAP_2', effect: effectOf(second, x.slotTrack.method), validatorOk: true },
          { id: 'DROP', effect: {}, validatorOk: true },
        ],
        recommended: 'SWAP',
      },
      {
        proposalId: 'pr-00000000000c', kind: 'PAIN', scope: { trackId: x.track.trackId }, status: 'open',
        reason: { code: 'PAIN_REPORTED', params: {} },
        options: [{ id: 'SWAP', effect: { cause: 'harsher' }, validatorOk: false, blockedBy: 'NO_ELIGIBLE_SWAP' }],
        recommended: 'SWAP',
      },
    ],
  };
}

describe('a swap option names the exercise it swaps to before the user chooses (p2 N6)', () => {
  test('the preview gives a swap\'s target by its Hevy title, with the method when the swap changes it', () => {
    const x = swapPlan();
    const p = swapProposals(x);
    const [stall, safety, pain] = proposalsOf(p.stored, x.head, I, []);
    const swap = stall.options.find((o) => o.id === 'SWAP_VARIATION');
    assert.deepEqual(swap.swapTo, {
      entryId: p.variation, name: hevyTitle(p.variation), method: { from: x.track.method, to: otherMethod(x.track.method) },
    });
    assert.equal(stall.options.find((o) => o.id === 'SET_COUNT').swapTo, undefined, 'a set option swaps nothing in');
    const byId = Object.fromEntries(safety.options.map((o) => [o.id, o]));
    assert.deepEqual(byId.SWAP.swapTo, {
      entryId: p.first, name: hevyTitle(p.first), method: { from: x.slotTrack.method, to: otherMethod(x.slotTrack.method) },
    }, 'a safety swap compares the method with the slot\'s own track');
    assert.deepEqual(byId.SWAP_2.swapTo, { entryId: p.second, name: hevyTitle(p.second) }, 'the same method is not named');
    assert.equal(byId.DROP.swapTo, undefined);
    assert.deepEqual(pain.options, [{ id: 'SWAP', label: 'Swap', validatorOk: false, blockedBy: 'NO_ELIGIBLE_SWAP' }], 'a swap with no eligible exercise names none');
  });

  test('a swap\'s target follows the title Hevy shows when the catalog\'s title drifted', () => {
    const x = swapPlan();
    const p = swapProposals(x);
    const drifted = { ...RESOLUTION, entries: { ...RESOLUTION.entries, [p.variation]: { ...RESOLUTION.entries[p.variation], titleDrift: { live: 'My Renamed Variation' } } } };
    const [stall] = proposalsOf(p.stored, x.head, { ...I, resolution: drifted }, []);
    assert.equal(stall.options.find((o) => o.id === 'SWAP_VARIATION').swapTo.name, 'My Renamed Variation');
  });

  test('plan-show\'s open proposals carry the same swap targets', async (t) => {
    const x = swapPlan();
    const p = swapProposals(x);
    x.head.runtime.proposals = Object.fromEntries(p.stored.map((s) => [s.proposalId, s]));
    const ts = tempState(t, 'cli-proposals-plan-show');
    ts.writeHead(x.head);
    const { data } = await planShow({ plan: PLAN_ID }, { paths: ts.paths, database: () => DB, rules: () => RULES });
    const preview = proposalsOf(p.stored, x.head, I, []);
    assert.deepEqual(data.proposals.map((q) => q.id), preview.map((q) => q.id));
    for (const [i, shown] of data.proposals.entries()) {
      const want = preview[i].options.map((o) => ({ id: o.id, validatorOk: o.validatorOk, ...(o.blockedBy ? { blockedBy: o.blockedBy } : {}), ...(o.swapTo ? { swapTo: o.swapTo } : {}) }));
      assert.deepEqual(shown.options, want, `${shown.id}: the options as the preview lists them, without their prescription`);
    }
    assert.equal(data.proposals[0].options[0].swapTo.name, hevyTitle(p.variation));
  });
});

// Stage 6 finding p1-beginner P1F-03: the method of a swap on proposals recalculation computes, not on hand-built effects
// that already carry one. A beginner's Chest Press (Machine) is a double track (3 x 8-12) that stalls on its 5 kg stack
// plate (COARSE_STEP); its finer same-stimulus swap, the dumbbell incline press with 1 kg steps per dumbbell, is here a
// main lift, which a beginner progresses linearly (BRIEF §6, decide.mjs `methodFor`). The option names that change
// before the user chooses, and it is the method the accepted swap gives. Under shoulder pain the beginner's linear bench
// press swaps to the accessory incline press, a rep range again. On the progression harness's toy database (D-010).
describe('a computed swap names the progression method the exercise swapped in gets (P1F-03)', () => {
  const T = (id) => toyEntry(id).hevy.templateId;
  const BENCH = `tr-${T('bench_press_barbell')}-1`;
  const PRESS = `tr-${T('chest_press_machine')}-1`;
  const SEEN = '2026-10-29T17:00:00Z';
  const RUN_AT = '2026-11-17T09:00:00Z';
  const BEGINNER = { experience: { stated: 'beginner', confirmed: 'beginner', returning: false } };
  const incline = toyEntry('incline_press_dumbbell');
  // The incline press as a main lift with 1 kg steps per dumbbell (a pair steps 2 kg, finer than the 5 kg plate).
  const MAIN_INCLINE_DB = makeDatabase({ incline_press_dumbbell: { role: 'main', smallestStep: { ...incline.smallestStep, kg: 1 } } });
  const slot = (key, entryId, spec = {}) => makeSlot({ key, entryId, templateId: T(entryId), ...spec });
  const press = { templateId: T('chest_press_machine'), entryId: 'chest_press_machine', grid: GRID.STACK, range: [8, 12], shownTop: 15, load: 1500, target: 15, role: 'accessory' };

  // A beginner's sessions A and B: Bench Press (Barbell) linear 3 x 8 in A0 and B0, Chest Press (Machine) 3 x 8-12 in
  // A1 and B1, Cable Row 3 x 8-12 in A2 and B2.
  function beginnerPlan(db) {
    const tracks = [
      makeTrack({ templateId: T('bench_press_barbell'), entryId: 'bench_press_barbell', method: 'linear', grid: GRID.BAR, range: [8, 8], load: 4000, target: 8, slots: ['A0', 'B0'], lastExposureAt: SEEN }),
      makeTrack({ ...press, slots: ['A1', 'B1'], lastExposureAt: SEEN }),
      makeTrack({ templateId: T('cable_row_v'), entryId: 'cable_row_v', grid: GRID.STACK, range: [8, 12], load: 5000, target: 10, slots: ['A2', 'B2'], role: 'accessory', lastExposureAt: SEEN }),
    ];
    const sessions = ['A', 'B'].map((k) => makeSession(k, [slot(`${k}0`, 'bench_press_barbell', { scheme: 'linear' }), slot(`${k}1`, 'chest_press_machine'), slot(`${k}2`, 'cable_row_v')]));
    return makePlan({
      tracks, sessions, db, profile: BEGINNER, planState: { lastEasyWeekEnd: '2026-10-20T09:00:00Z' },
      runtime: { activeFrom: '2026-10-01T10:00:00Z' }, header: { createdAt: '2026-11-01T09:00:00Z' },
    });
  }
  // The chest press at 15 kg, every set at 15 reps twice: the next plate needs more reps than the cap (COARSE_STEP).
  const topped = () => ['2026-11-09', '2026-11-16'].map((d, i) => makeExposure({ id: `w-cp${i}`, slot: 'A1', trackId: PRESS, at: `${d}T17:00:00Z`, sets: at(15, 15, 15, 15) }));
  const coarse = (db) => {
    const candidate = runRecalc({ plan: beginnerPlan(db), db, exposures: topped(), runAt: RUN_AT });
    const p = candidate.proposals.find((q) => q.kind === 'COARSE_STEP' && q.scope?.trackId === PRESS);
    assert.ok(p, `a COARSE_STEP on the chest press (proposals: ${candidate.proposals.map((q) => q.kind).join(', ') || 'none'})`);
    return { candidate, p };
  };
  const viewOf = (candidate, p, db) => proposalsOf([p], candidate.plan, { R: PROGRESS_RULES, db }, [])[0];
  const swapOf = (view, id) => view.options.find((o) => o.id === id);
  const titleOf = (db, entryId) => db.entries.get(entryId).hevy.title;

  test('a double track whose finer swap is a beginner\'s main lift: swapTo names the change to linear before the choice', () => {
    const { candidate, p } = coarse(MAIN_INCLINE_DB);
    const swap = swapOf(viewOf(candidate, p, MAIN_INCLINE_DB), 'SWAP_VARIATION');
    assert.equal(swap.validatorOk, true, 'the finer swap passes');
    assert.deepEqual(swap.swapTo, {
      entryId: 'incline_press_dumbbell', name: titleOf(MAIN_INCLINE_DB, 'incline_press_dumbbell'), method: { from: 'double', to: 'linear' },
    });
  });

  test('the method named is the one the accepted swap gives the exercise', () => {
    const { candidate: offered, p } = coarse(MAIN_INCLINE_DB);
    const accepted = runRecalc({
      plan: beginnerPlan(MAIN_INCLINE_DB), db: MAIN_INCLINE_DB, exposures: topped(), runAt: RUN_AT,
      decisions: { [p.proposalId]: { action: 'accept', option: 'SWAP_VARIATION' } },
    });
    const slots = accepted.plan.prescription.sessions.filter((s) => s.status === 'active').flatMap((s) => s.slots.filter((x) => x.entryId === 'incline_press_dumbbell'));
    assert.equal(slots.length, 2, 'the incline press takes the chest press\'s place in A and B');
    const method = accepted.plan.prescription.tracks[slots[0].trackId].method;
    assert.equal(method, 'linear', 'a beginner\'s main lift progresses linearly');
    assert.deepEqual(swapOf(viewOf(offered, p, MAIN_INCLINE_DB), 'SWAP_VARIATION').swapTo.method, { from: 'double', to: method });
  });

  test('a finer swap that keeps the method names none: the accessory incline press stays a rep range', () => {
    const db = makeDatabase({ incline_press_dumbbell: { smallestStep: { ...incline.smallestStep, kg: 1 } } });
    const { candidate, p } = coarse(db);
    assert.deepEqual(swapOf(viewOf(candidate, p, db), 'SWAP_VARIATION').swapTo, { entryId: 'incline_press_dumbbell', name: titleOf(db, 'incline_press_dumbbell') });
  });

  test('a PAIN swap from the beginner\'s linear bench press to the accessory incline press names the change to a rep range', () => {
    const db = makeDatabase();
    const candidate = runRecalc({
      plan: beginnerPlan(db), db, exposures: [], runAt: RUN_AT,
      checkin: { pain: [{ region: 'shoulder', status: 'new', quality: 'sharp', exercises: [] }] },
    });
    const p = candidate.proposals.find((q) => q.kind === 'PAIN' && q.scope?.trackId === BENCH);
    assert.ok(p, `a PAIN on the bench press (proposals: ${candidate.proposals.map((q) => q.kind).join(', ') || 'none'})`);
    assert.deepEqual(swapOf(viewOf(candidate, p, db), 'SWAP').swapTo, {
      entryId: 'incline_press_dumbbell', name: titleOf(db, 'incline_press_dumbbell'), method: { from: 'linear', to: 'double' },
    });
  });

  // A safety swap is applied in the candidate it is listed with: the candidate holds the swap already, under a new slot
  // key, so the exercise it replaces, and the method compared, is the head's at the proposal's slot. The bench press's
  // shoulder stress is raised to 3, above a moderate shoulder injury's limit, so it fails the pool; its SAFETY_SWAP in A0
  // and B0 swaps in the accessory incline press (shoulder 1), a rep range.
  const SAFETY_DB = makeDatabase({ bench_press_barbell: { joints: { ...toyEntry('bench_press_barbell').joints, shoulder: 3 } } });
  const SHOULDER = { region: 'shoulder', severity: 'moderate', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false, description: 'synthetic test injury', professionalAdvice: null };
  const safetySwaps = () => {
    const head = beginnerPlan(SAFETY_DB);
    const candidate = runRecalc({ plan: head, db: SAFETY_DB, exposures: [], runAt: RUN_AT, profileChanges: { injuries: [SHOULDER] } });
    const swaps = candidate.proposals.filter((q) => q.kind === 'SAFETY_SWAP').sort((a, b) => a.scope.session.localeCompare(b.scope.session));
    assert.deepEqual(swaps.map((q) => q.scope), [{ session: 'A', slot: 'A0' }, { session: 'B', slot: 'B0' }]);
    for (const p of swaps) assert.equal(p.options.find((o) => o.id === p.recommended).effect.entryId, 'incline_press_dumbbell', 'the candidate holds the incline press');
    return { head, candidate, swaps };
  };
  const safetyView = (x, p, head) => proposalsOf([p], x.candidate.plan, { R: PROGRESS_RULES, db: SAFETY_DB }, [], head)[0];
  const INCLINE_TO = (method) => ({ entryId: 'incline_press_dumbbell', name: titleOf(SAFETY_DB, 'incline_press_dumbbell'), ...(method ? { method } : {}) });
  // The swapped-in track's method as the candidate holds it, on the option's effect as recalculation carries it.
  const carried = (x, p) => {
    const slot = x.candidate.plan.prescription.sessions.find((s) => s.key === p.scope.session).slots.find((s) => s.entryId === 'incline_press_dumbbell');
    const method = x.candidate.plan.prescription.tracks[slot.trackId].method;
    assert.equal(method, 'double', 'the accessory incline press is a rep range');
    return { ...p, options: p.options.map((o) => (o.id === p.recommended ? { ...o, effect: { ...o.effect, method } } : o)) };
  };

  test('a SAFETY_SWAP compares the swapped-in method with the replaced exercise, the head\'s at its slot, not the swap the candidate holds', () => {
    const x = safetySwaps();
    for (const p of x.swaps) {
      assert.equal(x.candidate.plan.prescription.sessions.find((s) => s.key === p.scope.session).slots.some((s) => s.key === p.scope.slot), false, `the candidate no longer holds ${p.scope.slot}`);
      assert.deepEqual(swapOf(safetyView(x, carried(x, p), x.head), p.recommended).swapTo, INCLINE_TO({ from: 'linear', to: 'double' }), `${p.scope.slot}: the linear bench press becomes a rep range`);
    }
  });

  test('a SAFETY_SWAP whose slot in the head holds another exercise than the one it replaces names no method change', () => {
    const x = safetySwaps();
    const [p] = x.swaps;
    const moved = { ...carried(x, p), trigger: { ...p.trigger, entryId: 'squat_barbell' } };
    assert.deepEqual(swapOf(safetyView(x, moved, x.head), p.recommended).swapTo, INCLINE_TO(null), 'the head\'s A0 holds the bench press, not the squat');
  });

  test('a SAFETY_SWAP as recalculation lists it names the change from the replaced bench press\'s linear progression', () => {
    const x = safetySwaps();
    for (const p of x.swaps) {
      assert.deepEqual(swapOf(safetyView(x, p, x.head), p.recommended).swapTo, INCLINE_TO({ from: 'linear', to: 'double' }), `${p.scope.slot}: the linear bench press becomes a rep range`);
    }
  });

  test('plan-show\'s open proposal names the same method change', async (t) => {
    const { candidate, p } = coarse(MAIN_INCLINE_DB);
    const head = structuredClone(candidate.plan);
    head.runtime.proposals = { [p.proposalId]: { ...structuredClone(p), status: 'open' } };
    head.header.contentHash = contentHashOf(prescriptionOf(head));
    const ts = tempState(t, 'cli-proposals-computed-swap');
    ts.writeHead(head);
    const { data } = await planShow({ plan: head.planId }, { paths: ts.paths, database: () => MAIN_INCLINE_DB, rules: () => PROGRESS_RULES });
    const shown = data.proposals.find((q) => q.id === p.proposalId);
    assert.deepEqual(swapOf(shown, 'SWAP_VARIATION').swapTo, swapOf(viewOf(candidate, p, MAIN_INCLINE_DB), 'SWAP_VARIATION').swapTo);
    assert.deepEqual(swapOf(shown, 'SWAP_VARIATION').swapTo.method, { from: 'double', to: 'linear' });
  });
});

describe('a decision records the amount the user accepts, so a deeper one is asked again (P5-06)', () => {
  const AS_OF = '2026-12-03';
  const finding = (code, severity, scope, params, accepted = false) => ({ code, severity, scope, params, accepted });
  const findings = [
    finding('VOLUME_BELOW_FLOOR', 'decision', { muscle: 'biceps' }, { sets: 3.5, floor: 6 }),
    finding('VOLUME_ABOVE_CEILING', 'decision', { muscle: 'glutes' }, { sets: 13, ceiling: 10 }),
    finding('COUNT_TOO_SMALL', 'decision', { session: 'A' }, { count: 3, minimum: 4 }),
    finding('CAP_TOO_SHORT', 'decision', { session: 'B' }, { estimatedSec: 3480, capMin: 60, budgetSec: 3240 }),
    finding('VOLUME_BELOW_FLOOR', 'decision', { muscle: 'triceps' }, { sets: 4.5, floor: 6 }, true),
    finding('FREQUENCY_ONCE', 'tradeoff', { muscle: 'calves' }, {}),
  ];

  function summary() {
    const draft = {
      prescription: { sessions: [], tracks: {} },
      draft: { findings: structuredClone(findings), loads: [], validation: { passed: false, blocking: ['VOLUME_BELOW_FLOOR'] } },
    };
    const baseline = { status: 'needsDecision', split: { planType: 'full_body', kinds: [] }, budget: {}, sessions: [], weekly: { muscles: {} }, options: [] };
    return planSummary({ baseline, draft, loads: [], profile: { language: 'en' }, db: DB, R: RULES, resolution: RESOLUTION, phrasebook: null, requests: [], asOf: AS_OF, truncated: {} });
  }

  test('the plan summary gives each open decision the record "Accept this" appends, its amount as the value', () => {
    const byKey = Object.fromEntries(summary().findings.map((f) => [`${f.code}:${JSON.stringify(f.scope)}`, f]));
    const biceps = byKey['VOLUME_BELOW_FLOOR:{"muscle":"biceps"}'];
    assert.deepEqual(biceps.decision, { code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'biceps' }, choice: 'accept', value: 2.5, at: AS_OF }, 'biceps 3.5 sets a week under a floor of 6');
    assert.deepEqual(biceps.decision, decisionFor(findings[0], { choice: 'accept', at: AS_OF }), 'the validator\'s own record');
    assert.deepEqual(byKey['VOLUME_ABOVE_CEILING:{"muscle":"glutes"}'].decision, { code: 'VOLUME_ABOVE_CEILING', scope: { muscle: 'glutes' }, choice: 'accept', value: 3, at: AS_OF });
    assert.deepEqual(byKey['COUNT_TOO_SMALL:{"session":"A"}'].decision, { code: 'COUNT_TOO_SMALL', scope: { session: 'A' }, choice: 'accept', at: AS_OF }, 'a finding without an amount is accepted by code and scope');
    assert.equal(byKey['CAP_TOO_SHORT:{"session":"B"}'].decision, null, 'the cap is never accepted at a build: only a cap option or a shorter session settles it');
    assert.equal('decision' in byKey['VOLUME_BELOW_FLOOR:{"muscle":"triceps"}'], false, 'an accepted decision is not offered again');
    assert.equal('decision' in byKey['FREQUENCY_ONCE:{"muscle":"calves"}'], false, 'a trade-off is only explained');
  });

  test('the recorded amount covers the shortfall accepted and not a deeper one, as at RETURN_TO_LEVEL\'s higher floor', () => {
    const { decision } = summary().findings.find((f) => f.code === 'VOLUME_BELOW_FLOOR' && f.scope.muscle === 'biceps');
    const at = (sets, floor) => ({ code: 'VOLUME_BELOW_FLOOR', severity: 'decision', scope: { muscle: 'biceps' }, params: { sets, floor } });
    assert.equal(decisionCovers(decision, at(3.5, 6)), true, 'the shortfall accepted');
    assert.equal(decisionCovers(decision, at(4, 6)), true, 'a smaller one');
    assert.equal(decisionCovers(decision, at(3.5, 10)), false, 'the same sets under the intermediate floor');
    assert.equal(decisionCovers(decision, at(3, 6)), false, 'a set less');
  });

  test('a restructure option lists the decisions it records with the amount each accepts', () => {
    const { head } = plan();
    const decisions = [
      { code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'biceps' }, value: 6.5 },
      { code: 'COUNT_TOO_SMALL', scope: { session: 'A' } },
    ];
    const [view] = proposalsOf([{
      proposalId: 'pr-000000000003', kind: 'RETURN_TO_LEVEL', scope: {}, reason: { code: 'RETURNING_BLOCK_DONE', params: {} },
      options: [{ id: 'GENERATED', validatorOk: true, effect: { generated: true, sessions: 2, exercises: [6, 6], minutes: { A: 58, B: 57 }, decisions } }],
      recommended: 'GENERATED',
    }], head, I, []);
    assert.deepEqual(view.options[0].decisions, decisions);
  });
});

// Final coach finding P11L-01 (D-071: an option names what it puts in before the user chooses; R-09-065): a SKIP's MOVE
// and DROP_AND_REDISTRIBUTE print every exercise their layout puts in a session that does not hold it now (`added`,
// `{session, entryId, name}`, named by its Hevy title as `removed` is), and the plain DROP a SKIP offers when nothing
// else passes prints the decisions taking it records (`decisions`), so the skill states each before the user chooses.
describe('a SKIP\'s options name what they add and the decisions they record (P11L-01)', () => {
  test('MOVE and DROP_AND_REDISTRIBUTE print `added` by Hevy title beside `removed`; the fallback DROP its decisions', () => {
    const { head, track } = plan();
    const [session] = head.prescription.sessions.filter((s) => s.status === 'active');
    const other = [...DB.entries.values()].find((e) => e.hevy?.status === 'resolved' && !session.slots.some((slot) => slot.entryId === e.id));
    assert.ok(other, 'the toy database has an exercise the first session does not hold');
    const removed = [{ session: session.key, entryId: track.entryId, name: hevyTitle(track.entryId) }];
    const decisions = [{ code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'rear_delts' }, value: 3.5 }];
    const [view] = proposalsOf([{
      proposalId: 'pr-000000000007', kind: 'SKIP', scope: { trackId: track.trackId }, reason: { code: 'SKIPPED', params: { times: 2 } },
      options: [
        { id: 'SWAP', effect: {}, validatorOk: false, blockedBy: 'C5' },
        { id: 'MOVE', effect: { generated: true, generatorOption: 'MOVE_B', minutes: { A: 40 }, removed, added: [{ session: 'B', entryId: track.entryId }] }, validatorOk: true },
        { id: 'DROP_AND_REDISTRIBUTE', effect: { generated: true, generatorOption: 'DROP_AND_REDISTRIBUTE', removed, added: [{ session: session.key, entryId: other.id }] }, validatorOk: true },
        { id: 'DROP', effect: { decisions }, validatorOk: true },
      ],
      recommended: 'MOVE',
    }], head, I, []);
    const byId = Object.fromEntries(view.options.map((o) => [o.id, o]));
    assert.deepEqual(byId.MOVE.added, [{ session: 'B', entryId: track.entryId, name: hevyTitle(track.entryId) }]);
    assert.deepEqual(byId.MOVE.removed, removed);
    assert.deepEqual(byId.DROP_AND_REDISTRIBUTE.added, [{ session: session.key, entryId: other.id, name: hevyTitle(other.id) }]);
    assert.deepEqual(byId.DROP, { id: 'DROP', label: 'Drop', validatorOk: true, decisions });
    assert.equal(Object.hasOwn(byId.SWAP, 'added'), false, 'an option that lays nothing out prints no `added`');
  });
});
