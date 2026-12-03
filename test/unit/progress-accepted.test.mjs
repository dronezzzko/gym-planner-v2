// Proposal options checked on the candidate as [PRO 2.16] step 10 builds it: alone when offered, re-fitted when step 10
// re-fits, and an accepted one again with the run's other accepted options applied before it ([PRO 2.12] options
// header, 2.16 step 9, edge cases 80 and 81; DESIGN.md 8.1 changes 109, 112 and 114; plan.schema.json proposal
// option validatorOk; [PRO 7] "Proposals"). An option that fails is never applied and its proposal stays open under the
// same id, listed again with validatorOk false and blockedBy; an accepted option id the proposal does not list applies
// nothing (S4-14-R21: no judgement change without an accepted proposal, DESIGN.md 4.15 "Never").
//
// The plan: sessions A, B and C, each Chest Press (Machine), Seated Cable Row - V Grip (Cable) and Leg Press, 3 sets of
// 8-12 at 120 s, then Lateral Raise (Dumbbell) 2 x 12-20 and Bicep Curl (Dumbbell) 2 x 10-15 at 60 s (and, for the runs
// with two stalls, Crunch 2 x 10-15 at 60 s, so 2 stalled tracks of 6 stay under signals.stalledShareForEasyWeek 0.4
// and raise no plan easy week). Times by [GEN 2.8] (no warm-up sets; transition 60 s low, 90 s medium setup; work
// 15 + 3 x mid(reps) a set: 45 s at 8-12, 63 s at 12-20, 52.5 s at 10-15), worked by hand and cross-checked with node:
//   five exercises: 300 + 2 x (60 + 135 + 240) + (90 + 135 + 240) + (60 + 126 + 60) + (60 + 105 + 60) = 2,106 s;
//   six exercises: the crunch, a reps_only entry, is timed on the range its DO line shows, 10-30 (its repsCap 30;
//   DESIGN.md 8.3, Stage 6 finding p8-name-clash/final/P8-F01): 15 + 3 x 20 = 75 s a set, + (60 + 150 + 60) = 2,376 s.
//   A tuned compound rest.ranges [150, 210] re-fits the three 120 s rests to 150 s: + 3 x 2 x 30 = 180 s (2,286 s and
//   2,556 s), and one more compound set costs 45 + 120 = 165 s before the re-fit and 45 + 150 = 195 s after it.
//   Budgets: cap x 60 - max(180, 5 % of it): 42 min 2,340 s, 45 min 2,520 s, 46 min 2,580 s, 49 min 2,760 s.
// The routine note describes 2 ramp sets before the first upper-body compound (the chest press) and the first
// lower-body one (the leg press), and every session estimate counts them (D-062, Stage 6 finding P8-03): 4 x
// time.warmupSetSec 90 = 360 s more in every session. Every figure in this file is the session's time without them,
// and `capPlan` gives the profile the named cap plus 6 minutes, which raises each budget by exactly those 360 s (the
// margin stays 180 s up to a 60-minute cap), so every comparison holds as written.
// The press and the row stall in this run (three exposures of 50 x 10, 9, 8 against a block best of 27 reps at 50 kg,
// E6's pattern), so each STALL lists SET_COUNT +1 (4 sets). Between two STALLs the budget order is the track id
// ([PRO 2.12] "Budgets"): the row (tr-0393F233-1) before the press (tr-7EB3F7C3-1).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, R, TAXONOMY, api, at, commit, ledgerEntry, makeExposure, makePlan, makeProfile, makeRules, makeSession, makeSlot, makeTrack, offeringGenerator, pathCovered,
  runRecalc, sameInstant, uncoveredPaths,
} from './progress-harness.test.mjs';

const PRESS = 'tr-7EB3F7C3-1';
const ROW = 'tr-0393F233-1';
const RUN_AT = '2026-11-17T09:00:00Z';
// The stall streak spans 14 days (progression.stall minSpanDays): this run brings 11-02, 11-09 and 11-16. The ledger
// holds nine more plan workouts in the 28-day window, so adherence is 12 of 12 and no plan-level proposal is due (the
// last easy week ended 28 days before the run, under the 6-week planned interval).
const EARLIER = ['10-21', '10-23', '10-25', '10-28', '10-30', '11-04', '11-06', '11-11', '11-13'];
const PLATE = { kind: 'linear', unit: 'kg', base: 0, step: 250, max: null };
const TUNED = makeRules({ 'rest.ranges': { compound: [150, 210], heavyStrength: [180, 300], isolation: [60, 120] } });
// The described ramp sets' 360 s as whole minutes of cap (see the header; D-062).
const DESCRIBED_RAMP_MIN = 6;

function capPlan({ cap, crunch = false, profile = {}, effort = null }) {
  const keys = ['A', 'B', 'C'];
  const spec = [
    { entryId: 'chest_press_machine', templateId: '7EB3F7C3', grid: GRID.STACK, load: 5000, range: [8, 12], sets: 3, rest: 120, top: 12, effort: [1, 2], blockBest: { load: 5000, sum: 27 } },
    { entryId: 'cable_row_v', templateId: '0393F233', grid: GRID.STACK, load: 5000, range: [8, 12], sets: 3, rest: 120, top: 12, effort: [1, 2], blockBest: { load: 5000, sum: 27 } },
    { entryId: 'leg_press', templateId: 'C7973E0E', grid: PLATE, load: 10000, range: [8, 12], sets: 3, rest: 120, top: 12, effort: [1, 2] },
    { entryId: 'lateral_raise_dumbbell', templateId: '422B08F1', grid: GRID.DB, load: 800, range: [12, 20], sets: 2, rest: 60, top: 23, effort: [0, 2], repsCap: 30 },
    { entryId: 'bicep_curl_dumbbell', templateId: '37FCC2BB', grid: GRID.DB, load: 1200, range: [10, 15], sets: 2, rest: 60, top: 17, effort: [0, 2], repsCap: 30 },
    ...(crunch ? [{ entryId: 'crunch', templateId: 'DCF3B31B', grid: null, load: null, range: [10, 15], sets: 2, rest: 60, top: 30, effort: [1, 2], repsCap: 30, templateType: 'reps_only' }] : []),
  ];
  const tracks = spec.map((x, i) => makeTrack({
    templateId: x.templateId, entryId: x.entryId, templateType: x.templateType ?? 'weight_reps', grid: x.grid, load: x.load, range: x.range,
    sets: x.sets, target: x.range[0] + 2, shownTop: x.top, effort: effort ?? x.effort, repsCap: x.repsCap ?? 15, blockBest: x.blockBest ?? null,
    slots: keys.map((k) => `${k}${i}`), role: 'accessory', lastExposureAt: '2026-10-29T17:00:00Z',
  }));
  const sessions = keys.map((k) => makeSession(k, spec.map((x, i) => makeSlot({
    key: `${k}${i}`, entryId: x.entryId, templateId: x.templateId, templateType: x.templateType ?? 'weight_reps', restSeconds: x.rest,
  }))));
  const ledger = Object.fromEntries(EARLIER.map((d, i) => [`w-${d}`, ledgerEntry(`2026-${d}T17:00:00Z`, keys[i % 3])]));
  // The lifter accepted push/pull imbalance at build, so one more press or row set (12 against 9 weekly sets) is
  // checked by C5 alone.
  const acceptedDecisions = [{ code: 'BALANCE_OUT_OF_TOLERANCE', scope: { check: 'pushPull' }, choice: 'accept', at: '2026-09-01' }];
  return makePlan({
    tracks, sessions, profile: { sessionCapMin: cap + DESCRIBED_RAMP_MIN, acceptedDecisions, ...profile }, planState: { lastEasyWeekEnd: '2026-10-20T09:00:00Z' },
    runtime: { activeFrom: '2026-10-01T10:00:00Z', ledger }, header: { createdAt: '2026-11-01T09:00:00Z' },
  });
}

/** Three non-improving exposures (50 x 10, 9, 8) of each named track, in sessions A, B and C. */
function stallExposures(trackIds) {
  const slotIndex = { [PRESS]: 0, [ROW]: 1 };
  const days = [['A', '2026-11-02'], ['B', '2026-11-09'], ['C', '2026-11-16']];
  return trackIds.flatMap((trackId) => days.map(([k, day], i) => makeExposure({
    id: `w-${day.slice(5)}`, slot: `${k}${slotIndex[trackId]}`, trackId, at: `${day}T17:00:00Z`, sets: at(50, 10, 9, 8),
  })));
}

const stallOf = (candidate, trackId) => candidate.proposals.find((p) => p.kind === 'STALL' && p.scope?.trackId === trackId);
const setCount = (p) => {
  const found = p.options.filter((o) => o.id === 'SET_COUNT' && o.effect?.sets === 4);
  assert.equal(found.length, 1, `one SET_COUNT +1 option (options: ${p.options.map((o) => `${o.id}:${JSON.stringify(o.effect)}`).join(', ')})`);
  return found[0];
};
const sets = (candidate, trackId) => [candidate.plan.prescription.tracks[trackId].rx.sets, candidate.plan.prescription.tracks[trackId].base.sets];

function offerAndAccept({ cap, crunch, rules, stalls, answer = () => 'SET_COUNT' }) {
  const head = capPlan({ cap, crunch });
  const exposures = stallExposures(stalls);
  const offer = runRecalc({ plan: head, exposures, runAt: RUN_AT, rules });
  const ids = Object.fromEntries(stalls.map((t) => {
    const p = stallOf(offer, t);
    assert.ok(p, `a STALL on ${t} (proposals: ${offer.proposals.map((x) => x.kind).join(', ') || 'none'})`);
    return [t, p.proposalId];
  }));
  const decisions = Object.fromEntries(stalls.map((t) => [ids[t], { action: 'accept', option: answer(t) }]));
  const accepted = runRecalc({ plan: head, exposures, runAt: RUN_AT, rules, decisions });
  return { head, offer, accepted, ids };
}

// Stage 6 finding P8-03 (D-062): recalculation's own time gate, the one a run without the validator relies on (here no
// catalog resolution), counts the ramp sets the routine note describes. capPlan({cap: 40}) is a 46-minute cap, budget
// 2,760 - 180 = 2,580 s: one more press set gives 2,271 + 360 = 2,631 s, past it, so SET_COUNT +1 is blocked TIME_CAP;
// without the described ramp sets (a routine that writes its ramp sets, warmupSets true, and none written here) it
// gives 2,271 s and passes.
describe('recalculation\'s time gate counts the described ramp sets (Stage 6 P8-03, D-062)', () => {
  const offered = (profile) => {
    const head = capPlan({ cap: 40, profile });
    return setCount(stallOf(runRecalc({ plan: head, exposures: stallExposures([PRESS]), runAt: RUN_AT, resolution: false }), PRESS));
  };

  test('warm-ups described: one more press set (2,631 s) is past the 2,580 s budget, blocked TIME_CAP', () => {
    const o = offered({});
    assert.equal(o.validatorOk, false);
    assert.equal(o.blockedBy, 'TIME_CAP');
  });

  test('warm-ups written (none here): the same set (2,271 s) fits', () => {
    assert.equal(offered({ warmupSets: true }).validatorOk, true);
  });

  // Stage 6 finding P5F-04 (D-066 open: the margin is not traded): the blocked option says what blocks it, the
  // planner's 2,580 s, which the 2,631 s estimate passes while it still fits the user's 46-minute cap (2,760 s), so the
  // skill can say "past the 43 minutes the planner plans for, a margin under your 46", never "past your limit". It
  // stays blocked.
  test('the TIME_CAP block carries its estimate: session A, 2,631 s against the planner\'s 2,580 s, within the 46-minute cap', () => {
    const o = offered({});
    assert.deepEqual(o.effect.overBudget, { session: 'A', estimatedSec: 2631, budgetSec: 2580, capMin: 46, withinCap: true });
    assert.equal(o.validatorOk, false, 'the margin is never spent on an option');
  });

  // P8-F01 on recalculation's own gate: the crunch (reps_only, repsCap 30) is timed at 10-30, not its base 10-15. Under a
  // 51-minute cap (budget 2,880 s) one more press set gives 2,376 + 165 + 360 = 2,901 s, past it; timed at the base range
  // it was 2,856 s and passed.
  test('the time gate times a reps-only crunch on its shown range 10-30 (P8-F01): one more press set is blocked at 2,901 s', () => {
    const head = capPlan({ cap: 45, crunch: true });
    const o = setCount(stallOf(runRecalc({ plan: head, exposures: stallExposures([PRESS]), runAt: RUN_AT, resolution: false }), PRESS));
    assert.deepEqual([o.validatorOk, o.blockedBy, o.effect.overBudget?.estimatedSec, o.effect.overBudget?.budgetSec], [false, 'TIME_CAP', 2901, 2880]);
  });
});

// D-081 (Stage 6 finding P6L-01): under the health flag the routine note prescribes a cool-down ("Cool-down: 5 min
// easy.", time.cooldownSec 300 s), and recalculation's own time gate counts it once per session, as the generator and
// the validator's C5 do. capPlan({cap: 45}) is a 51-minute cap, budget 3,060 - 180 = 2,880 s: one more press set gives
// 2,271 + 360 = 2,631 s without the flag and passes; with it, 2,631 + 300 = 2,931 s, past the budget, so SET_COUNT +1
// is blocked TIME_CAP with the estimate that holds the cool-down. The flagged profile is a medical one (DESIGN.md 8.12):
// every track keeps 2 to 3 reps in reserve (both runs, so the flag is the only difference), and its ranges here already
// start at 8 or higher, so the times are the same.
describe('recalculation\'s time gate counts the cool-down the routine note prescribes under the health flag (Stage 6 P6L-01, D-081)', () => {
  const SCREEN = { heartCondition: true, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false };
  const FLAGGED = { health: { screen: SCREEN, flag: true, clearance: 'recommended' }, conservative: { value: true, reasons: ['health_flag'] } };
  const offered = (profile) => {
    const head = capPlan({ cap: 45, profile, effort: [2, 3] });
    return setCount(stallOf(runRecalc({ plan: head, exposures: stallExposures([PRESS]), runAt: RUN_AT, resolution: false }), PRESS));
  };

  test('without the flag: one more press set (2,631 s) fits the 2,880 s budget', () => {
    assert.equal(offered({}).validatorOk, true);
  });

  test('with the flag: the same set and the cool-down (2,931 s) are past it, blocked TIME_CAP with that estimate', () => {
    const o = offered(FLAGGED);
    assert.deepEqual([o.validatorOk, o.blockedBy], [false, 'TIME_CAP']);
    assert.deepEqual(o.effect.overBudget, { session: 'A', estimatedSec: 2931, budgetSec: 2880, capMin: 51, withinCap: true });
  });

  // The re-fit's trial (2.16 step 10, [PRO 2.22] step 5 (b)) checks the re-fitted plan with recalculation's own C5 when
  // the validator cannot run, and counts the cool-down there too. A rules release that lengthens the cool-down to 15
  // minutes (time.cooldownSec 900) gives each flagged session 2,106 + 360 + 900 = 3,366 s against the 2,880 s budget: a
  // C5 breach the changed rules alone cause, so a PROFILE_RESTRUCTURE offers KEEP_AS_IS, whose CAP_OVERRIDE is the
  // smallest whole-minute cap every session fits, 60 (budget 3,420 s; 59 gives 3,360 s). Without the flag the same
  // release changes no estimate and no restructure is needed.
  const released = (profile) => runRecalc({
    plan: capPlan({ cap: 45, profile, effort: [2, 3] }), exposures: [], runAt: RUN_AT, resolution: false,
    rules: makeRules({ 'time.cooldownSec': 900 }), requests: [{ kind: 'APPLY_RULES' }], generator: offeringGenerator(),
  });

  test('a longer cool-down in a rules release: the re-fitted flagged plan breaches C5 by its own estimate, and KEEP_AS_IS keeps it at a 60-minute cap', () => {
    const p = released(FLAGGED).proposals.find((x) => x.kind === 'PROFILE_RESTRUCTURE');
    assert.ok(p, 'a PROFILE_RESTRUCTURE proposal');
    assert.deepEqual(p.reason.params.failing.map((f) => [f.code, f.scope.session]), [['C5', 'A'], ['C5', 'B'], ['C5', 'C']]);
    const keep = p.options.find((o) => o.id === 'KEEP_AS_IS');
    assert.ok(keep, `KEEP_AS_IS is offered (options: ${p.options.map((o) => o.id).join(', ')})`);
    assert.deepEqual(keep.effect.decisions, [{ code: 'CAP_OVERRIDE', scope: {}, value: 60 }]);
  });

  test('the same release without the flag needs no restructure', () => {
    assert.deepEqual(released({}).proposals.filter((x) => x.kind === 'PROFILE_RESTRUCTURE'), []);
  });
});

describe('an option checked on the re-fitted candidate (edge case 81, DESIGN.md 8.1 change 114)', () => {
  test('under the head\'s rules (no re-fit) SET_COUNT +1 on the press fits: 2,271 s under 2,340 s, offered as passing', () => {
    const head = capPlan({ cap: 42 });
    const offer = runRecalc({ plan: head, exposures: stallExposures([PRESS]), runAt: RUN_AT });
    assert.equal(setCount(stallOf(offer, PRESS)).validatorOk, true);
  });

  test('under compound [150, 210] it is offered blocked by C5 (2,286 + 195 = 2,481 s > 2,340 s) and never applied, even when accepted', () => {
    const { head, offer, accepted, ids } = offerAndAccept({ cap: 42, rules: TUNED, stalls: [PRESS] });
    const offered = setCount(stallOf(offer, PRESS));
    assert.equal(offered.validatorOk, false);
    assert.equal(offered.blockedBy, 'C5');
    // Stage 6 finding P5F-04: the C5 block carries the finding's estimate, with the described ramp sets (2,481 + 360 =
    // 2,841 s against 2,700 s), within the 48-minute cap itself (2,880 s).
    assert.deepEqual(offered.effect.overBudget, { session: 'A', estimatedSec: 2841, budgetSec: 2700, capMin: 48, withinCap: true });
    assert.deepEqual(sets(accepted, PRESS), [3, 3], 'the press keeps 3 sets');
    assert.equal(accepted.plan.runtime.proposals[ids[PRESS]]?.status, 'open', 'the STALL stays open under the same id');
    const again = stallOf(accepted, PRESS);
    assert.ok(again, 'the STALL is listed again');
    assert.equal(again.proposalId, ids[PRESS]);
    assert.equal(setCount(again).validatorOk, false);
    for (const s of accepted.plan.prescription.sessions) {
      for (const x of s.slots.slice(0, 3)) assert.equal(x.restSeconds, 150, `${x.key}: the re-fit snapped the plan's compound rest`);
    }
    assert.ok(!accepted.proposals.some((p) => p.kind === 'PROFILE_RESTRUCTURE'), 'the re-fitted head fits (2,286 s): no restructure');
    assert.equal(commit(accepted, { rules: TUNED }).validation.passed, true, 'the candidate passes the validator');
    assert.deepEqual(uncoveredPaths(head.prescription, accepted.plan.prescription, accepted.changelog), []);
  });

  test('under a 49-minute cap (2,760 s) both SET_COUNT +1 options pass alone (2,751 s); accepted together, the row\'s is applied and the press\'s is listed again blocked by C5 (2,946 s)', () => {
    const { offer, accepted, ids } = offerAndAccept({ cap: 49, crunch: true, rules: TUNED, stalls: [ROW, PRESS] });
    for (const t of [ROW, PRESS]) assert.equal(setCount(stallOf(offer, t)).validatorOk, true, `${t} offered as passing`);
    assert.deepEqual(sets(accepted, ROW), [4, 4], 'the first in the order (the row) is applied');
    assert.deepEqual(sets(accepted, PRESS), [3, 3], 'the press is not applied');
    const again = stallOf(accepted, PRESS);
    assert.ok(again, 'the press STALL is listed again');
    assert.equal(again.proposalId, ids[PRESS]);
    assert.equal(setCount(again).validatorOk, false);
    assert.equal(setCount(again).blockedBy, 'C5');
    assert.equal(accepted.plan.runtime.proposals[ids[PRESS]]?.status, 'open');
    assert.equal(commit(accepted, { rules: TUNED }).validation.passed, true, 'the candidate passes the validator');
  });
});

describe('accepted options that pass alone but not together (edge case 80, DESIGN.md 8.1 change 109)', () => {
  // P8-F01: the crunch timed at 10-30 adds 45 s to every session, so the cap that lets each extra set pass alone and not
  // both is 46 minutes, no longer 45 (2,541 s alone was past 45's 2,520 s).
  test('a 46-minute cap (2,580 s) with no re-fit: each extra set alone 2,541 s; together 2,706 s, so the row\'s is applied and the press\'s blocked by C5', () => {
    const { accepted, ids } = offerAndAccept({ cap: 46, crunch: true, rules: R, stalls: [ROW, PRESS] });
    assert.deepEqual(sets(accepted, ROW), [4, 4]);
    assert.deepEqual(sets(accepted, PRESS), [3, 3]);
    const again = stallOf(accepted, PRESS);
    assert.ok(again, 'the press STALL is listed again under the same id');
    assert.equal(again.proposalId, ids[PRESS]);
    assert.equal(setCount(again).validatorOk, false);
    assert.equal(setCount(again).blockedBy, 'C5');
    assert.ok(accepted.changelog.some((c) => c.kind === 'SETS_CHANGE' || c.kind === 'OPTION_APPLIED'), 'the applied option is explained');
    assert.equal(commit(accepted).validation.passed, true, 'the candidate passes the validator');
  });
});

describe('an accepted option id the proposal does not list (S4-14-R21)', () => {
  test('nothing is applied (not the recommended option either) and the STALL stays open under the same id', () => {
    const head = capPlan({ cap: 45, crunch: true });
    const exposures = stallExposures([ROW, PRESS]);
    const offer = runRecalc({ plan: head, exposures, runAt: RUN_AT });
    const p = stallOf(offer, PRESS);
    assert.ok(p, 'a STALL on the press');
    const accepted = runRecalc({ plan: head, exposures, runAt: RUN_AT, decisions: { [p.proposalId]: { action: 'accept', option: 'NO_SUCH_OPTION' } } });
    const after = accepted.plan.prescription.tracks[PRESS];
    const before = offer.plan.prescription.tracks[PRESS];
    assert.deepEqual(after.rx, before.rx, 'the press prescription is the unanswered run\'s');
    assert.deepEqual(after.base, before.base);
    assert.equal(accepted.plan.runtime.proposals[p.proposalId]?.status, 'open');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The other cases of edge case 80 and [PRO 7] "Proposals" (S4-14-RR-09): accepted options applied one at a time in
// [PRO 2.16] step 9's order, PAIN (always shown) first, then the plan proposal (VOLUME_UP), then the track proposals in
// 2.12's budget order; each checked again on the candidate holding those applied before it; one that no longer passes
// is not applied, and its proposal stays open under the same id with validatorOk false and blockedBy.

const pressExposures = (sets) => [['A', '2026-11-02'], ['B', '2026-11-09'], ['C', '2026-11-16']].map(([k, day], i) => makeExposure({
  id: `w-${day.slice(5)}`, slot: `${k}0`, trackId: PRESS, at: `${day}T17:00:00Z`, sets: sets[i],
}));
const rowStall = () => [['A', '2026-11-02'], ['B', '2026-11-09'], ['C', '2026-11-16']].map(([k, day]) => makeExposure({
  id: `w-${day.slice(5)}`, slot: `${k}1`, trackId: ROW, at: `${day}T17:00:00Z`, sets: at(50, 10, 9, 8),
}));
const optionOf = (p, id) => {
  const found = p.options.filter((o) => o.id === id);
  assert.equal(found.length, 1, `one ${id} option (options: ${p.options.map((o) => o.id).join(', ')})`);
  return found[0];
};

describe('VOLUME_UP and a STALL\'s extra set in sessions at their cap: the plan proposal first (edge case 80)', () => {
  // capPlan with the crunch under a 46-minute cap (2,376 s of 2,580 s; P8-F01 times the crunch at 10-30, which a
  // 45-minute cap no longer holds with one more set), mass goal, chest focus. The row stalls (three
  // exposures of 50 x 10, 9, 8 against its block best of 27 reps at 50 kg); the chest press improves (30, 31 and 32
  // reps at 50 kg against 27). VOLUME_UP's gates ([PRO 2.13]): adherence 12 of 12; progressShare 1 of 2 by the
  // improvement walk ([PRO 2.11]); recovery "good"; no pain; no volume change before; no broad drop (no track has the
  // four exposures eligibility needs). Its set goes to the chest press, the only chest track: weekly chest 9 -> 12,
  // inside 10-20, and each session 2,376 + 165 = 2,541 s, inside 2,580 s. The row's SET_COUNT +1 alone gives 2,541 s
  // too; with VOLUME_UP's set first it gives 2,706 s, over the budget. VOLUME_UP's one option, accepted as its
  // recommendation, is read as VOLUME_DOWN's is shaped (DESIGN.md 16.4 #28): {tracks: [{trackId, sets}]}.
  const focus = { kind: 'muscle', muscles: ['chest'], preferEmphasis: [] };
  const exposures = () => [...pressExposures([at(50, 10, 10, 10), at(50, 11, 10, 10), at(50, 11, 11, 10)]), ...rowStall()];
  const run = (decisions) => runRecalc({
    plan: capPlan({ cap: 46, crunch: true, profile: { focus } }), exposures: exposures(), runAt: RUN_AT, taxonomy: TAXONOMY,
    checkin: { recovery: 'good' }, ...(decisions ? { decisions } : {}),
  });
  const offered = () => {
    const offer = run();
    const volume = offer.proposals.find((p) => p.kind === 'VOLUME_UP');
    const stall = stallOf(offer, ROW);
    assert.ok(volume, `VOLUME_UP is offered (proposals: ${offer.proposals.map((p) => p.kind).join(', ') || 'none'})`);
    assert.ok(stall, 'a STALL on the row');
    return { offer, volume, stall };
  };

  test('offered alone, both pass: VOLUME_UP adds a chest press set (3 -> 4) and the row\'s SET_COUNT +1 passes', () => {
    const { volume, stall } = offered();
    assert.deepEqual(volume.scope.muscles, ['chest']);
    const add = optionOf(volume, volume.recommended);
    assert.equal(add.validatorOk, true);
    assert.deepEqual(add.effect.tracks.map((t) => [t.trackId, t.sets]), [[PRESS, 4]]);
    assert.equal(setCount(stall).validatorOk, true);
  });

  test('accepted together: VOLUME_UP\'s set is applied with lastVolumeChange at the run; the row\'s SET_COUNT +1 is listed again blocked by C5', () => {
    const { volume, stall } = offered();
    const accepted = run({ [volume.proposalId]: { action: 'accept' }, [stall.proposalId]: { action: 'accept', option: 'SET_COUNT' } });
    assert.deepEqual(sets(accepted, PRESS), [4, 4], 'the chest press holds VOLUME_UP\'s set');
    assert.deepEqual(sets(accepted, ROW), [3, 3], 'the row keeps 3 sets');
    sameInstant(accepted.plan.prescription.planState.lastVolumeChange, RUN_AT);
    assert.ok(accepted.changelog.some((c) => (c.kind === 'SETS_CHANGE' || c.kind === 'OPTION_APPLIED') && c.scope?.trackId === PRESS), 'an item explains the chest press set');
    const again = stallOf(accepted, ROW);
    assert.ok(again, 'the row\'s STALL is listed again');
    assert.equal(again.proposalId, stall.proposalId);
    assert.equal(setCount(again).validatorOk, false);
    assert.equal(setCount(again).blockedBy, 'C5');
    assert.equal(accepted.plan.runtime.proposals[stall.proposalId]?.status, 'open');
    assert.equal(commit(accepted).validation.passed, true, 'the candidate passes the validator');
    assert.deepEqual(uncoveredPaths(capPlan({ cap: 46, crunch: true, profile: { focus } }).prescription, accepted.plan.prescription, accepted.changelog), []);
  });
});

describe('two extra sets for one muscle past C8\'s ceiling (edge case 80, "handled the same way")', () => {
  // Sessions A, B and C under a 60-minute cap: Bench Press (Barbell) 4 x 8-12 in each; Incline Bench Press (Dumbbell)
  // 3 sets in A and Chest Press (Machine) 4 sets in B, the two that stall (three full exposures each, no more reps than
  // their block best); Squat (Barbell) in each, Seated Cable Row in A and C and Lat Pulldown in B, so 2 of 6 tracks are
  // stalled (under signals.stalledShareForEasyWeek 0.4: no plan easy week). Weekly chest sets ([TAX T7], primary
  // credit 1): 4 x 3 + 3 + 4 = 19, under the intermediate ceiling 20; the incline's SET_COUNT +1 alone gives 20 and the
  // chest press's alone 20, both pass; together 21. Between two STALLs the order is the track id: the incline
  // (tr-07B38369-1) first.
  const INCLINE = 'tr-07B38369-1';
  const LAST_SEEN = '2026-10-29T17:00:00Z';
  function chestPlan() {
    const keys = ['A', 'B', 'C'];
    const tracks = [
      makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], load: 8000, target: 10, sets: 4, slots: ['A0', 'B0', 'C0'], lastExposureAt: LAST_SEEN }),
      makeTrack({ templateId: '07B38369', entryId: 'incline_press_dumbbell', grid: GRID.DB, range: [8, 12], load: 2000, target: 10, sets: 3, slots: ['A1'], role: 'accessory', blockBest: { load: 2000, sum: 27 }, lastExposureAt: LAST_SEEN }),
      makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], load: 10000, target: 7, slots: ['A2', 'B2', 'C1'], lastExposureAt: LAST_SEEN }),
      makeTrack({ templateId: '0393F233', entryId: 'cable_row_v', grid: GRID.STACK, range: [8, 12], load: 5000, target: 10, slots: ['A3', 'C2'], role: 'accessory', lastExposureAt: LAST_SEEN }),
      makeTrack({ templateId: '6A6C31A5', entryId: 'lat_pulldown_cable', grid: GRID.STACK, range: [8, 12], load: 5500, target: 10, slots: ['B3'], role: 'accessory', lastExposureAt: LAST_SEEN }),
      makeTrack({ templateId: '7EB3F7C3', entryId: 'chest_press_machine', grid: GRID.STACK, range: [8, 12], load: 5000, target: 10, sets: 4, slots: ['B1'], role: 'accessory', blockBest: { load: 5000, sum: 35 }, lastExposureAt: LAST_SEEN }),
    ];
    const slot = (key, entryId, templateId) => makeSlot({ key, entryId, templateId });
    const sessions = [
      makeSession('A', [slot('A0', 'bench_press_barbell', '79D0BB3A'), slot('A1', 'incline_press_dumbbell', '07B38369'), slot('A2', 'squat_barbell', 'D04AC939'), slot('A3', 'cable_row_v', '0393F233')]),
      makeSession('B', [slot('B0', 'bench_press_barbell', '79D0BB3A'), slot('B1', 'chest_press_machine', '7EB3F7C3'), slot('B2', 'squat_barbell', 'D04AC939'), slot('B3', 'lat_pulldown_cable', '6A6C31A5')]),
      makeSession('C', [slot('C0', 'bench_press_barbell', '79D0BB3A'), slot('C1', 'squat_barbell', 'D04AC939'), slot('C2', 'cable_row_v', '0393F233')]),
    ];
    const ledger = Object.fromEntries(EARLIER.map((d, i) => [`w-${d}`, ledgerEntry(`2026-${d}T17:00:00Z`, keys[i % 3])]));
    return makePlan({
      tracks, sessions, planState: { lastEasyWeekEnd: '2026-10-20T09:00:00Z' }, runtime: { activeFrom: '2026-10-01T10:00:00Z', ledger },
      header: { createdAt: '2026-11-01T09:00:00Z' },
    });
  }
  const days = ['2026-11-02', '2026-11-09', '2026-11-16'];
  const exposures = () => [
    ...days.map((d) => makeExposure({ id: `w-${d.slice(5)}a`, slot: 'A1', trackId: INCLINE, at: `${d}T17:00:00Z`, sets: at(20, 10, 9, 8) })),
    ...days.map((d) => makeExposure({ id: `w-${d.slice(5)}b`, slot: 'B1', trackId: PRESS, at: `${d}T18:00:00Z`, sets: at(50, 10, 9, 8, 8) })),
  ];
  const plusOne = (p, n) => {
    const found = p.options.filter((o) => o.id === 'SET_COUNT' && o.effect?.sets === n);
    assert.equal(found.length, 1, `one SET_COUNT option to ${n} sets`);
    return found[0];
  };

  test('each SET_COUNT +1 passes alone; accepted together, the incline\'s is applied and the chest press\'s is listed again blocked by C8', () => {
    const offer = runRecalc({ plan: chestPlan(), exposures: exposures(), runAt: RUN_AT, taxonomy: TAXONOMY });
    const incline = stallOf(offer, INCLINE);
    const press = stallOf(offer, PRESS);
    assert.ok(incline && press, `two STALLs (proposals: ${offer.proposals.map((p) => p.kind).join(', ') || 'none'})`);
    assert.equal(plusOne(incline, 4).validatorOk, true);
    assert.equal(plusOne(press, 5).validatorOk, true);
    const accepted = runRecalc({
      plan: chestPlan(), exposures: exposures(), runAt: RUN_AT, taxonomy: TAXONOMY,
      decisions: { [incline.proposalId]: { action: 'accept', option: 'SET_COUNT' }, [press.proposalId]: { action: 'accept', option: 'SET_COUNT' } },
    });
    assert.deepEqual(sets(accepted, INCLINE), [4, 4], 'the incline holds its fourth set (chest 20)');
    assert.deepEqual(sets(accepted, PRESS), [4, 4], 'the chest press keeps 4 sets');
    const again = stallOf(accepted, PRESS);
    assert.ok(again, 'the chest press STALL is listed again');
    assert.equal(again.proposalId, press.proposalId);
    assert.equal(plusOne(again, 5).validatorOk, false);
    assert.equal(plusOne(again, 5).blockedBy, 'C8');
    assert.equal(accepted.plan.runtime.proposals[press.proposalId]?.status, 'open');
    assert.equal(commit(accepted).validation.passed, true, 'the candidate passes the validator');
  });
});

describe('a PAIN option is applied before a track proposal\'s option ([PRO 2.16] step 9, [PRO 7] "Proposals")', () => {
  // capPlan with the crunch under a 46-minute cap (2,376 s of 2,580 s; P8-F01's crunch at 10-30, as above). The check-in reports new mild elbow pain naming
  // the cable row (elbow stress 1, so only the row is held, T14), and the chest press stalls. PAIN's SWAP is the row's
  // joint-friendlier database swap, Dumbbell Row ([PRO 2.12]), unilateral, as [GEN 2.7] prescribes it for the slot: the
  // compound range 6-10 narrowed by its default 8-12 to 8-10, the compound's default rest 150 s, the row's 3 sets
  // ([PRO 7]: an engine swap gives its slot the plan's rest): 60 + 3 x (15 + 3 x 9 x 2 + 10) + 2 x 150 = 597 s against
  // the cable row's 435 s, so +162 s a session. Alone it gives 2,538 s and the press's SET_COUNT +1 alone 2,541 s, both
  // inside 2,580 s; together 2,703 s. PAIN comes first, so the swap is applied and the extra set is blocked by C5.
  const pain = { pain: [{ region: 'elbow', status: 'new', quality: 'mild', exercises: ['0393F233'] }] };
  const run = (decisions) => runRecalc({
    plan: capPlan({ cap: 46, crunch: true }), exposures: stallExposures([PRESS]), runAt: RUN_AT, taxonomy: TAXONOMY, checkin: pain,
    ...(decisions ? { decisions } : {}),
  });

  test('offered alone, both pass: PAIN\'s SWAP to Dumbbell Row and the press\'s SET_COUNT +1', () => {
    const offer = run();
    const p = offer.proposals.find((x) => x.kind === 'PAIN' && x.scope?.trackId === ROW);
    assert.ok(p, 'a PAIN proposal on the row');
    const swap = optionOf(p, 'SWAP');
    assert.equal(swap.effect.entryId, 'dumbbell_row');
    assert.equal(swap.validatorOk, true);
    assert.equal(setCount(stallOf(offer, PRESS)).validatorOk, true);
  });

  test('accepted together: the row becomes Dumbbell Row in A, B and C, and the press\'s SET_COUNT +1 is listed again blocked by C5', () => {
    const offer = run();
    const p = offer.proposals.find((x) => x.kind === 'PAIN' && x.scope?.trackId === ROW);
    const stall = stallOf(offer, PRESS);
    const accepted = run({ [p.proposalId]: { action: 'accept', option: 'SWAP' }, [stall.proposalId]: { action: 'accept', option: 'SET_COUNT' } });
    const active = accepted.plan.prescription.sessions.flatMap((s) => s.slots);
    assert.equal(active.filter((s) => s.entryId === 'cable_row_v').length, 0, 'no slot keeps the cable row');
    assert.equal(active.filter((s) => s.entryId === 'dumbbell_row').length, 3);
    assert.deepEqual(sets(accepted, PRESS), [3, 3], 'the press keeps 3 sets');
    const again = stallOf(accepted, PRESS);
    assert.ok(again, 'the press STALL is listed again');
    assert.equal(again.proposalId, stall.proposalId);
    assert.equal(setCount(again).validatorOk, false);
    assert.equal(setCount(again).blockedBy, 'C5');
    assert.equal(accepted.plan.runtime.proposals[stall.proposalId]?.status, 'open');
    assert.equal(commit(accepted).validation.passed, true, 'the candidate passes the validator');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Accepted options that the earlier tests leave unpinned, each through recalculate (S4-14-RR2-09): PAIN's KEEP_REDUCED
// and DROP (T16, [PRO 2.14] "Accepting SWAP, DROP or KEEP_REDUCED (base load := reduced load, no ceiling) also ends
// it"), SWITCH_TO_DOUBLE ([PRO 2.8]) and TAKE_THE_JUMP ([PRO 2.12] COARSE_STEP). A proposal is opened by one run and
// accepted by the next (its id is known only once it is offered), on the same inputs or on the committed head.

const acceptedIn = (candidate, id) => candidate.plan.runtime.proposals[id]?.status !== 'open' && !candidate.proposals.some((p) => p.proposalId === id && p.status === 'open');

describe('PAIN accepted: KEEP_REDUCED and DROP end the reduction for that track (T16)', () => {
  // Sessions A, B and C each hold Bench Press (Barbell) 3 x 8-12 at 80 kg (shoulder stress 2) and Squat (Barbell); A
  // also Lateral Raise (Dumbbell) 3 x 10-15 at 8 kg, B and C Lateral Raise (Band) (the lifter has resistance bands).
  // New mild shoulder pain naming the dumbbell raise (T14: the database's stress 2 or more, or an exercise the user
  // names) holds bench and the dumbbell raise under one PAIN_REDUCTION {10000, 8000, 2} with a PAIN proposal each.
  const BENCH_T = 'tr-79D0BB3A-1';
  const RAISE_T = 'tr-422B08F1-1';
  const BAND_T = 'tr-DF200976-1';
  const SEEN = '2026-11-20T17:00:00Z';
  function painPlan() {
    const keys = ['A', 'B', 'C'];
    const tracks = [
      makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], load: 8000, target: 10, slots: keys.map((k) => `${k}0`), lastExposureAt: SEEN }),
      makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], load: 10000, target: 7, slots: keys.map((k) => `${k}1`), lastExposureAt: SEEN }),
      makeTrack({
        templateId: '422B08F1', entryId: 'lateral_raise_dumbbell', grid: GRID.DB, range: [10, 15], effort: [0, 2], repsCap: 30, load: 800, target: 12, shownTop: 20,
        slots: ['A2'], role: 'accessory', lastExposureAt: SEEN,
      }),
      makeTrack({
        templateId: 'DF200976', entryId: 'lateral_raise_band', grid: null, range: [10, 15], effort: [0, 2], repsCap: 30, load: null, target: 12, slots: ['B2', 'C2'],
        role: 'accessory', state: 'CALIBRATING', lastExposureAt: SEEN,
      }),
    ];
    const sessions = keys.map((k) => makeSession(k, [
      makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
      makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939' }),
      k === 'A'
        ? makeSlot({ key: 'A2', entryId: 'lateral_raise_dumbbell', templateId: '422B08F1', restSeconds: 90 })
        : makeSlot({ key: `${k}2`, entryId: 'lateral_raise_band', templateId: 'DF200976', restSeconds: 90 }),
    ]));
    return makePlan({
      tracks, sessions, profile: { equipment: { ...makeProfile().equipment, confirmed: ['resistance_bands'] } }, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' },
      runtime: { activeFrom: '2026-11-14T10:00:00Z' }, header: { createdAt: '2026-11-21T09:00:00Z' },
    });
  }
  const pain = (status) => ({ pain: [{ region: 'shoulder', status, quality: 'mild', exercises: ['422B08F1'] }] });
  function opened() {
    const first = runRecalc({ plan: painPlan(), exposures: [], runAt: '2026-11-22T09:00:00Z', checkin: pain('new') });
    const ids = Object.fromEntries(first.proposals.filter((p) => p.kind === 'PAIN').map((p) => [p.scope.trackId, p]));
    assert.ok(ids[BENCH_T] && ids[RAISE_T], `a PAIN proposal for bench and the dumbbell raise (${first.proposals.map((p) => `${p.kind}:${p.scope.trackId}`).join(', ')})`);
    return { head: commit(first), ids };
  }
  const accept = ({ head }, p, option) => runRecalc({
    plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z', checkin: pain('same'), decisions: { [p.proposalId]: { action: 'accept', option } },
  });
  const reductions = (candidate) => Object.values(candidate.plan.prescription.overlays).filter((o) => o.kind === 'PAIN_REDUCTION');

  test('KEEP_REDUCED on bench: base 80 -> 62.5 kg (80 x 0.8 = 64, floored on the bar), no ceiling, bench out of the overlay and PROGRESSING; the raise stays held', () => {
    const found = opened();
    assert.equal(found.ids[BENCH_T].options.find((o) => o.id === 'KEEP_REDUCED')?.validatorOk, true, 'KEEP_REDUCED is offered as passing');
    const candidate = accept(found, found.ids[BENCH_T], 'KEEP_REDUCED');
    const bench = candidate.plan.prescription.tracks[BENCH_T];
    assert.equal(bench.rx.load, 6250);
    assert.equal(bench.ceiling, null, 'keep reduced sets no build-back ceiling');
    assert.equal(bench.state, 'PROGRESSING');
    assert.deepEqual(bench.base.effort, { rirMin: 1, rirMax: 2 }, 'the base effort was never the overlay\'s');
    const left = reductions(candidate);
    assert.equal(left.length, 1);
    assert.deepEqual(left[0].scope.tracks, [RAISE_T], 'the reduction keeps covering the dumbbell raise alone');
    const rendered = api('renderTrack')(bench, Object.values(candidate.plan.prescription.overlays), R);
    assert.deepEqual([rendered.load, rendered.effort], [6250, { rirMin: 1, rirMax: 2 }], 'bench renders its new base, no longer reduced');
    assert.equal(candidate.plan.prescription.tracks[RAISE_T].state, 'PAIN_HOLD');
    assert.ok(acceptedIn(candidate, found.ids[BENCH_T].proposalId), 'bench\'s PAIN proposal is no longer open');
    assert.ok(candidate.proposals.some((p) => p.proposalId === found.ids[RAISE_T].proposalId), 'the raise\'s PAIN proposal is still shown');
    assert.deepEqual(uncoveredPaths(found.head.prescription, candidate.plan.prescription, candidate.changelog), []);
    assert.equal(commit(candidate).validation.passed, true, 'the candidate passes the validator');
  });

  test('DROP on the dumbbell raise: A2 leaves A (agreedCount 3 -> 2, in the same item), its track is retired, the reduction covers bench alone', () => {
    const found = opened();
    const drop = found.ids[RAISE_T].options.find((o) => o.id === 'DROP');
    assert.equal(drop?.validatorOk, true, 'DROP is offered as passing (the band raise keeps side delts trained)');
    const candidate = accept(found, found.ids[RAISE_T], 'DROP');
    const a = candidate.plan.prescription.sessions.find((s) => s.key === 'A');
    assert.deepEqual(a.slots.map((s) => s.key), ['A0', 'A1']);
    assert.equal(a.agreedCount, 2);
    for (const k of ['B', 'C']) assert.equal(candidate.plan.prescription.sessions.find((s) => s.key === k).agreedCount, 3, `${k} keeps its count`);
    const covers = (item, path) => item.paths.some((q) => path === q || path.startsWith(`${q}/`));
    assert.ok(candidate.changelog.some((c) => covers(c, '/sessions/0/slots/2') && covers(c, '/sessions/0/agreedCount')),
      'the item that removes A2 also covers A\'s agreedCount ([PRO 2.17])');
    const raise = candidate.plan.prescription.tracks[RAISE_T];
    assert.equal(raise.state, 'RETIRED');
    assert.deepEqual(raise.slots, []);
    const left = reductions(candidate);
    assert.equal(left.length, 1);
    assert.deepEqual(left[0].scope.tracks, [BENCH_T]);
    assert.equal(candidate.plan.prescription.tracks[BENCH_T].state, 'PAIN_HOLD', 'bench stays held');
    assert.equal(candidate.plan.prescription.tracks[BAND_T].state, 'CALIBRATING', 'the band raise is untouched');
    assert.ok(acceptedIn(candidate, found.ids[RAISE_T].proposalId), 'the raise\'s PAIN proposal is no longer open');
    assert.deepEqual(uncoveredPaths(found.head.prescription, candidate.plan.prescription, candidate.changelog), []);
    assert.equal(commit(candidate).validation.passed, true, 'the candidate passes the validator (C6, C7)');
  });
});

describe('SWITCH_TO_DOUBLE accepted for a LINEAR_EXHAUSTED stall ([PRO 2.8], E7, T20, T8)', () => {
  // A beginner with a strength goal: Squat (Barbell) linear 3 x 5 at 75 kg (resets 1, failStreak 1), Bench Press
  // (Barbell) linear 3 x 5 and Seated Cable Row 3 x 8-12, in A, B and C (one stalled track of three stays under
  // signals.stalledShareForEasyWeek). E7's later row: 75 x 5, 4, 3 -> LINEAR_RESET to 67.5 kg, resets 2, STALL
  // (LINEAR_EXHAUSTED) recommending SWITCH_TO_DOUBLE. Accepted: double progression on the database's default range for
  // the exercise and goal (the squat's strength default, 3-5), the load kept (67.5 kg), target lo (3), a new block.
  // top(67.5 kg) at r = 2: need = ceil((7000 x 35 - 6750 x 32) / 6750) = ceil(4.30) = 5 -> 3-5.
  const SQ = 'tr-D04AC939-1';
  const SEEN = '2026-11-20T17:00:00Z';
  function beginnerPlan() {
    const keys = ['A', 'B', 'C'];
    const tracks = [
      makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', method: 'linear', grid: GRID.BAR, range: [5, 5], effort: [2, 3], load: 6000, target: 5, slots: keys.map((k) => `${k}0`), lastExposureAt: SEEN }),
      makeTrack({
        templateId: 'D04AC939', entryId: 'squat_barbell', method: 'linear', grid: GRID.BAR, range: [5, 5], effort: [2, 3], load: 7500, target: 5, slots: keys.map((k) => `${k}1`),
        lastExposureAt: SEEN, counters: { resets: 1, failStreak: 1 },
      }),
      makeTrack({ templateId: '0393F233', entryId: 'cable_row_v', grid: GRID.STACK, range: [8, 12], effort: [2, 3], load: 5000, target: 10, slots: keys.map((k) => `${k}2`), role: 'accessory', lastExposureAt: SEEN }),
    ];
    const sessions = keys.map((k) => makeSession(k, [
      makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A', scheme: 'linear', restSeconds: 180 }),
      makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939', scheme: 'linear', restSeconds: 180 }),
      makeSlot({ key: `${k}2`, entryId: 'cable_row_v', templateId: '0393F233' }),
    ]));
    return makePlan({
      tracks, sessions, profile: { experience: { stated: 'beginner', confirmed: 'beginner', returning: false }, goals: ['strength'] },
      planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: '2026-11-14T10:00:00Z' }, header: { createdAt: '2026-11-21T09:00:00Z' },
    });
  }
  const failed = () => [makeExposure({ id: 'w-1123', slot: 'A1', trackId: SQ, at: '2026-11-23T17:00:00Z', sets: at(75, 5, 4, 3) })];

  test('the squat becomes double progression 3-5 at 67.5 kg, target 3, every slot\'s scheme double, in a METHOD_SWITCH item; the candidate passes', () => {
    const head = beginnerPlan();
    const offer = runRecalc({ plan: head, exposures: failed(), runAt: '2026-11-24T09:00:00Z' });
    const stall = offer.proposals.find((p) => p.kind === 'STALL' && p.scope?.trackId === SQ);
    assert.ok(stall, `a STALL on the squat (proposals: ${offer.proposals.map((p) => p.kind).join(', ') || 'none'})`);
    assert.equal(stall.reason.code, 'LINEAR_EXHAUSTED');
    assert.equal(stall.recommended, 'SWITCH_TO_DOUBLE');
    const candidate = runRecalc({
      plan: head, exposures: failed(), runAt: '2026-11-24T09:00:00Z', decisions: { [stall.proposalId]: { action: 'accept', option: 'SWITCH_TO_DOUBLE' } },
    });
    const squat = candidate.plan.prescription.tracks[SQ];
    assert.equal(squat.method, 'double');
    assert.deepEqual(squat.base.repRange, [3, 5]);
    assert.equal(squat.rx.load, 6750, 'the method switch keeps the load');
    assert.equal(squat.rx.target, 3);
    assert.deepEqual(squat.rx.repRange, [3, 5]);
    assert.deepEqual(squat.rx.effort, { rirMin: 2, rirMax: 3 });
    assert.equal(squat.state, 'PROGRESSING');
    assert.equal(squat.pending, null);
    assert.equal(squat.blockBest, null, 'a new block');
    for (const s of candidate.plan.prescription.sessions) assert.equal(s.slots.find((x) => x.trackId === SQ).scheme, 'double', `${s.key}'s squat slot scheme`);
    const isSwitch = (c) => c.kind === 'METHOD_SWITCH' && c.auto === false;
    for (const path of [`/tracks/${SQ}/rx`, `/tracks/${SQ}/base`, '/sessions/0/slots/1/scheme', '/sessions/1/slots/1/scheme', '/sessions/2/slots/1/scheme']) {
      assert.ok(pathCovered(candidate, path, isSwitch), `${path} is in the METHOD_SWITCH item`);
    }
    assert.ok(acceptedIn(candidate, stall.proposalId), 'the STALL is no longer open');
    assert.deepEqual(uncoveredPaths(head.prescription, candidate.plan.prescription, candidate.changelog), []);
    assert.equal(commit(candidate).validation.passed, true, 'the candidate passes the validator (C16, C18, C19, C23)');
  });
});

describe('TAKE_THE_JUMP accepted for a COARSE_STEP ([PRO 2.12], E4, T8)', () => {
  // E4's coarse step: Incline Bench Press (Dumbbell) 3 x 8-12 on the 2 kg dumbbell list at 6 kg, shown 8-15 (need 21 >
  // 15, JUMP_TOO_LARGE), target 12, beside Bench Press (Barbell) and Seated Cable Row in A, B and C. 6 x 15, 15, 15 is
  // TOP at a coarse load: no load change and COARSE_STEP (SWAP_VARIATION, SET_COUNT +1, TAKE_THE_JUMP). Accepted
  // TAKE_THE_JUMP: one load up, 8 kg, target lo 8; top(8 kg): need = ceil((1000 x 39 - 800 x 31) / 800) = ceil(17.75) =
  // 18 > 15 -> 8-15 (still coarse; the below-range rule then protects).
  const INC = 'tr-07B38369-1';
  const SEEN = '2026-11-20T17:00:00Z';
  function coarsePlan() {
    const keys = ['A', 'B', 'C'];
    const tracks = [
      makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], load: 8000, target: 10, slots: keys.map((k) => `${k}0`), lastExposureAt: SEEN }),
      makeTrack({ templateId: '07B38369', entryId: 'incline_press_dumbbell', grid: GRID.DB, range: [8, 12], load: 600, target: 12, shownTop: 15, slots: keys.map((k) => `${k}1`), role: 'accessory', lastExposureAt: SEEN }),
      makeTrack({ templateId: '0393F233', entryId: 'cable_row_v', grid: GRID.STACK, range: [8, 12], load: 5000, target: 10, slots: keys.map((k) => `${k}2`), role: 'accessory', lastExposureAt: SEEN }),
    ];
    const sessions = keys.map((k) => makeSession(k, [
      makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
      makeSlot({ key: `${k}1`, entryId: 'incline_press_dumbbell', templateId: '07B38369' }),
      makeSlot({ key: `${k}2`, entryId: 'cable_row_v', templateId: '0393F233' }),
    ]));
    return makePlan({ tracks, sessions, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: '2026-11-14T10:00:00Z' }, header: { createdAt: '2026-11-21T09:00:00Z' } });
  }
  const top = () => [makeExposure({ id: 'w-1123', slot: 'A1', trackId: INC, at: '2026-11-23T17:00:00Z', sets: at(6, 15, 15, 15) })];

  test('the press goes to 8 kg, target 8, shown 8-15, PROGRESSING with no streak; an accepted change (auto false) covers it; the candidate passes', () => {
    const head = coarsePlan();
    const offer = runRecalc({ plan: head, exposures: top(), runAt: '2026-11-24T09:00:00Z' });
    const coarse = offer.proposals.find((p) => p.kind === 'COARSE_STEP' && p.scope?.trackId === INC);
    assert.ok(coarse, `a COARSE_STEP on the press (proposals: ${offer.proposals.map((p) => p.kind).join(', ') || 'none'})`);
    assert.equal(offer.plan.prescription.tracks[INC].rx.load, 600, 'no automatic jump');
    const jump = coarse.options.find((o) => o.id === 'TAKE_THE_JUMP');
    assert.equal(jump?.validatorOk, true);
    const candidate = runRecalc({
      plan: head, exposures: top(), runAt: '2026-11-24T09:00:00Z', decisions: { [coarse.proposalId]: { action: 'accept', option: 'TAKE_THE_JUMP' } },
    });
    const press = candidate.plan.prescription.tracks[INC];
    assert.equal(press.rx.load, 800);
    assert.equal(press.rx.target, 8);
    assert.deepEqual(press.rx.repRange, [8, 15]);
    assert.deepEqual(press.base.repRange, [8, 12], 'the base range is unchanged');
    assert.equal(press.state, 'PROGRESSING');
    assert.equal(press.pending, null);
    assert.equal(press.counters.noProgress, 0);
    assert.equal(press.counters.noProgressSince, null);
    assert.ok(pathCovered(candidate, `/tracks/${INC}/rx`, (c) => c.auto === false), 'an accepted (not automatic) item covers the jump');
    assert.ok(acceptedIn(candidate, coarse.proposalId), 'the COARSE_STEP is no longer open');
    assert.deepEqual(uncoveredPaths(head.prescription, candidate.plan.prescription, candidate.changelog), []);
    assert.equal(commit(candidate).validation.passed, true, 'the candidate passes the validator (C15, C18, C23)');
  });
});
