// DESIGN.md 8.12 `medicalPrescription` at recalculation (Stage 6 finding p6-health-flag/coach/P6-01; BRIEF §6 Safety:
// a flagged health screen means "recommend clearance ... and keep the plan conservative"). Until a professional clears
// the lifter, a medical conservative reason (health_flag, pregnancy, recent_surgery, minor, older_beginner) keeps every
// slot moderate whatever the goals and level: no top set and no strength-range linear reps, the beginner compound row
// (8-12) at every level, every rep range starting at that row's low end (8) or higher, and effort.healthMinRir (2) in
// reserve on every set with no failure-low-risk row. The generator applies it at build (structure.mjs prescribeSlot);
// recalculation applies the same rule, through the generator's own method choice (structure.mjs slotMethod) and
// medicalRange, on every path that sets a method, a rep range or an effort:
//   - every swap-in (prescribeSwapIn): a requested swap, a PAIN's SWAP, a STALL's SWAP_VARIATION and an exercise the
//     user swapped in in the app (needsTargets), with the effort of every medical reason;
//   - decide's range options (ctx.medical, which recalculate passes for every medical reason): a stall's
//     CHANGE_REP_RANGE, AT_MINIMUM_LOAD's lower range, COARSE_STEP's lower range and the range a jump carries, and
//     SWITCH_TO_DOUBLE's range;
//   - the re-fit ([PRO 2.22] step 4; refitPlan in recalc and rollback mode): a top set becomes double progression at the
//     entry's medical range, a range below the floor moves up with the load of a range change ([PRO 2.12]), never
//     heavier, and the effort keeps 2 in reserve; so a restructure that continues a track under its layout range,
//     RETURN_TO_LEVEL's layout and a rollback to a version built before the reason all end inside the rule.
//
// The lifter is an intermediate with strength and mass goals, so without a medical reason a database-main weight_reps
// lift is a top set plus back-off ([PRO 2.3]) and a beginner's is linear at 5 reps. The toy database is patched: Chest
// Press (Machine) is a main lift whose hypertrophy default is 5-8, so under the rule an exercise swapped in to it is
// double progression on medicalRange([5, 8]) = 8-11 (the beginner row 8-12 meets 5-8 in one count, so the default is
// the base range, 8.1 change 134; it then moves up keeping its width), and without a medical reason a top set; Bench
// Press (Barbell) lists it first among its swaps (same stimulus, joint-friendlier), and its range alternatives are
// 5-8, 10-15 and 8-12. Loads are C (hundredths of a kilogram).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { deriveProfileFlags } from '../../engine/plan/select.mjs';
import { slotMethod } from '../../engine/plan/structure.mjs';
import {
  GRID, R, TAXONOMY, api, at, clone, commit, decideContext, deepFreeze, ledgerEntry, makeDatabase, makeExposure, makePlan, makeProfile,
  makeResolution, makeSession, makeSlot, makeTrack, proposalOf, recordingGenerator, runDecide, runRecalc, toyEntry, uncoveredPaths,
} from './progress-harness.test.mjs';

const RUN_AT = '2026-11-24T09:00:00Z';
const SEEN = '2026-11-20T17:00:00Z';
const KEYS = ['A', 'B', 'C'];
const BENCH = 'tr-79D0BB3A-1';
const ROW = 'tr-0393F233-1';
const CHEST = 'tr-7EB3F7C3-1';
const FLOOR = R.get('rx.doubleCompound').beginner[0];
const MIN_RIR = R.get('effort.healthMinRir');

const SCREEN = Object.freeze({ heartCondition: false, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false });
// The profile fields that give each medical reason (DESIGN.md 8.12, deriveProfileFlags): a yes on the screen (the flag,
// and pregnancy or recent surgery with it), an age under 18, or 65 and over and returning (or a beginner).
const REASON_FIELDS = deepFreeze({
  health_flag: { health: { screen: { ...SCREEN, heartCondition: true } } },
  pregnancy: { health: { screen: { ...SCREEN, pregnancy: true } } },
  recent_surgery: { health: { screen: { ...SCREEN, recentSurgery: true } } },
  minor: { population: { ageRange: 'under_18', ageYears: null } },
  older_beginner: { population: { ageRange: '65_plus', ageYears: null }, experience: { stated: 'returning', confirmed: 'intermediate', returning: true } },
});
const REASONS = Object.keys(REASON_FIELDS);
const INTERMEDIATE = deepFreeze({ stated: 'intermediate', confirmed: 'intermediate', returning: false });
const BEGINNER = deepFreeze({ stated: 'beginner', confirmed: 'beginner', returning: false });

// A profile of the strength-and-mass lifter with the fields given and its derived flags stored, as C27 requires.
function profileWith(fields = {}) {
  const profile = makeProfile({ goals: ['strength', 'mass'], ...clone(fields) });
  const flags = deriveProfileFlags(profile);
  return { ...profile, conservative: flags.conservative, health: { ...profile.health, flag: flags.health.flag, clearance: flags.health.clearance } };
}
const medicalProfile = (reason, extra = {}) => profileWith({ ...REASON_FIELDS[reason], ...extra });
// A beginner with the reason (older_beginner: a beginner of 65 and over).
const AS_BEGINNER = deepFreeze({ experience: BEGINNER });
// Resistance bands confirmed at the gym, so Lateral Raise (Band) passes the pool.
const BANDS = deepFreeze({ equipment: { ...makeProfile().equipment, confirmed: ['resistance_bands'] } });

const chest = toyEntry('chest_press_machine');
const bench = toyEntry('bench_press_barbell');
const DB = makeDatabase({
  chest_press_machine: { role: 'main', coaching: { ...chest.coaching, defaults: { ...chest.coaching.defaults, hypertrophy: { ...chest.coaching.defaults.hypertrophy, repRange: [5, 8] } } } },
  bench_press_barbell: {
    swaps: [{ entryId: 'chest_press_machine', reasons: ['same_stimulus_other_equipment', 'joint_friendlier'] }, ...bench.swaps.filter((x) => x.entryId !== 'chest_press_machine')],
    coaching: { ...bench.coaching, rangeAlternatives: [[5, 8], [10, 15], [8, 12]] },
  },
});

// Bench Press (Barbell) 3 x 8-10 at 60 kg, target 8 (the build's medical range for it: the beginner row 8-12 narrowed
// by its hypertrophy default 6-10; top(60 kg) at r = 2: need = ceil((6250 x 40 - 6000 x 32) / 6000) = 10), Seated
// Cable Row 3 x 8-12 at 50 kg, target 10 (top(50 kg) = ceil((5500 x 40 - 5000 x 32) / 5000) = 12), and Lateral Raise
// (Dumbbell) 3 x 12-15 still calibrating (no load), effort 2-3, in A, B and C; one stalled track of three stays under
// signals.stalledShareForEasyWeek (0.4), so no plan easy week holds a STALL back. `bench`, `row` and `benchSlot`
// override the tracks and the bench slots.
function medicalPlan({ profile, bench: benchSpec = {}, row = {}, benchSlot = {}, runtime = {} }) {
  const tracks = [
    makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 10], effort: [2, 3], load: 6000, target: 8, slots: KEYS.map((k) => `${k}0`), lastExposureAt: SEEN, ...benchSpec }),
    makeTrack({ templateId: '0393F233', entryId: 'cable_row_v', grid: GRID.STACK, range: [8, 12], effort: [2, 3], load: 5000, target: 10, slots: KEYS.map((k) => `${k}1`), role: 'accessory', lastExposureAt: SEEN, ...row }),
    makeTrack({ templateId: '422B08F1', entryId: 'lateral_raise_dumbbell', grid: GRID.DB, range: [12, 15], effort: [2, 3], repsCap: 30, load: null, target: 12, slots: KEYS.map((k) => `${k}2`), role: 'accessory' }),
  ];
  const sessions = KEYS.map((k) => makeSession(k, [
    makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A', ...benchSlot }),
    makeSlot({ key: `${k}1`, entryId: 'cable_row_v', templateId: '0393F233' }),
    makeSlot({ key: `${k}2`, entryId: 'lateral_raise_dumbbell', templateId: '422B08F1', restSeconds: 90 }),
  ]));
  return makePlan({
    tracks, sessions, db: DB, profile, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' },
    runtime: { activeFrom: '2026-11-14T10:00:00Z', ...runtime }, header: { createdAt: '2026-11-21T09:00:00Z' },
  });
}

// The plan built before the reason, for the intermediate strength lifter: bench a top set 3-5 at 80 kg (target 4) and
// three back-off sets 5-6 at 72.5 kg (floor(8000 x 71 / 76) = 7473 -> 72.5 kg, [PRO 2.9]), 4 working sets at 180 s,
// effort 1-2; the row 6-10 at 50 kg, target 7, effort 1-2 (top(50 kg) at r = 1: ceil((5500 x 37 - 5000 x 31) / 5000)
// = 10).
const TOP_SET = deepFreeze({
  method: 'top_backoff', range: [3, 5], effort: [1, 2], sets: 4, load: 8000, target: 4,
  topSet: { repRange: [3, 5], target: 4 }, backoff: { sets: 3, repRange: [5, 6], load: 7250 },
});
const preMedicalPlan = (profile = profileWith({ experience: INTERMEDIATE })) => medicalPlan({
  profile, bench: clone(TOP_SET), row: { range: [6, 10], effort: [1, 2], target: 7 }, benchSlot: { scheme: 'top_backoff', restSeconds: 180 },
});

const activeSlots = (candidate) => candidate.plan.prescription.sessions.filter((s) => s.status === 'active').flatMap((s) => s.slots);
const trackOfEntry = (candidate, entryId) => {
  const ids = [...new Set(activeSlots(candidate).filter((s) => s.entryId === entryId).map((s) => s.trackId))];
  assert.equal(ids.length, 1, `one track for ${entryId}`);
  return candidate.plan.prescription.tracks[ids[0]];
};
const covered = (head, candidate) =>
  assert.deepEqual(uncoveredPaths(head.prescription, candidate.plan.prescription, candidate.changelog), [], 'every change against the head is explained');
const optionOf = (p, id) => p.options.find((o) => o.id === id);

// The medical rule on one track: no top set and no strength-range linear reps, every range from the floor, at least
// effort.healthMinRir in reserve, and every slot's scheme the track's method.
function assertMedical(candidate, track, label) {
  assert.notEqual(track.method, 'top_backoff', `${label}: no top set`);
  assert.equal(track.rx.topSet, null, `${label}: no top set`);
  assert.equal(track.rx.backoff, null, `${label}: no back-off sets`);
  for (const range of [track.base.repRange, track.rx.repRange]) assert.ok(range[0] >= FLOOR, `${label}: range ${range.join('-')} starts at ${FLOOR} or higher`);
  for (const effort of [track.base.effort, track.rx.effort]) assert.ok(effort.rirMin >= MIN_RIR, `${label}: RIR ${effort.rirMin}-${effort.rirMax} keeps ${MIN_RIR} in reserve`);
  for (const slot of activeSlots(candidate).filter((s) => s.trackId === track.trackId)) assert.equal(slot.scheme, track.method, `${label}: ${slot.key}'s scheme`);
}

test('each test profile derives exactly its medical reason (and returning for the older lifter)', () => {
  const want = { health_flag: ['health_flag'], pregnancy: ['health_flag', 'pregnancy'], recent_surgery: ['health_flag', 'recent_surgery'], minor: ['minor'], older_beginner: ['returning', 'older_beginner'] };
  for (const reason of REASONS) assert.deepEqual(medicalProfile(reason).conservative.reasons, want[reason], reason);
  assert.deepEqual(profileWith().conservative.reasons, [], 'the control profile has no conservative reason');
});

describe('structure.mjs slotMethod, the generator\'s method choice recalculation shares (8.12)', () => {
  const choice = (level, medical, entryId = 'bench_press_barbell') => slotMethod({ level, goals: ['strength', 'mass'], medical, entry: toyEntry(entryId) }, R);

  test('an intermediate\'s main lift: a top set without a medical reason, double on the beginner row from the floor with one', () => {
    assert.deepEqual(choice('intermediate', false), { scheme: 'top_backoff', linearReps: 5, compound: [6, 10], floor: null });
    assert.deepEqual(choice('intermediate', true), { scheme: 'double', linearReps: 8, compound: [8, 12], floor: FLOOR });
  });

  test('a beginner\'s main lift is linear either way, at 5 reps without a medical reason and at 8 with one', () => {
    assert.deepEqual(choice('beginner', false), { scheme: 'linear', linearReps: 5, compound: [8, 12], floor: null });
    assert.deepEqual(choice('beginner', true), { scheme: 'linear', linearReps: 8, compound: [8, 12], floor: FLOOR });
  });

  test('an accessory is double either way', () => {
    assert.equal(choice('advanced', false, 'chest_press_machine').scheme, 'double');
    assert.equal(choice('advanced', true, 'chest_press_machine').scheme, 'double');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Swap-ins: prescribeSwapIn through structure.mjs slotMethod and medicalRange.

describe('a requested swap under a medical reason is double progression from the floor ([PRO 2.22] step 6; 8.12)', () => {
  const swapTo = (profile, slot = 'A0', entryId = 'chest_press_machine') => {
    const head = medicalPlan({ profile });
    return { head, candidate: runRecalc({ plan: head, db: DB, exposures: [], runAt: RUN_AT, requests: [{ kind: 'SWAP', slot, reason: 'dislike', entryId }] }) };
  };

  test('without a medical reason the main lift swapped in is a top set (the control)', () => {
    const { candidate } = swapTo(profileWith());
    assert.equal(trackOfEntry(candidate, 'chest_press_machine').method, 'top_backoff');
  });

  for (const reason of REASONS) {
    test(`${reason}: Chest Press (Machine), a main lift, swapped in for A0 is double 8-11 with 2 reps in reserve, never a top set`, () => {
      const { head, candidate } = swapTo(medicalProfile(reason));
      const track = trackOfEntry(candidate, 'chest_press_machine');
      assert.equal(track.method, 'double');
      assert.deepEqual(track.base.repRange, [8, 11]);
      assert.equal(track.rx.target, 8);
      assert.equal(track.rx.sets, 3, 'the replaced track\'s working sets');
      assertMedical(candidate, track, reason);
      covered(head, candidate);
    });

    test(`${reason}: an isolation swapped in keeps 2 reps in reserve, never the failure-low-risk row`, () => {
      // Lateral Raise (Band) is failure-low-risk: an intermediate without a medical reason gets 0-2 ([GEN 2.7]).
      const { candidate } = swapTo(medicalProfile(reason, BANDS), 'A2', 'lateral_raise_band');
      const track = trackOfEntry(candidate, 'lateral_raise_band');
      assert.ok(track.rx.effort.rirMin >= MIN_RIR, `RIR ${track.rx.effort.rirMin}-${track.rx.effort.rirMax}`);
      assert.ok(track.base.repRange[0] >= FLOOR);
    });
  }

  test('the control\'s isolation swap-in takes the failure-low-risk row (0 in reserve), so the test above discriminates', () => {
    const { candidate } = swapTo(profileWith(BANDS), 'A2', 'lateral_raise_band');
    assert.equal(trackOfEntry(candidate, 'lateral_raise_band').rx.effort.rirMin, 0);
  });

  for (const reason of REASONS) {
    test(`${reason}: a beginner's main lift swapped in is linear at rx.linear.repsOther (8), never 5`, () => {
      const head = medicalPlan({ profile: medicalProfile(reason, AS_BEGINNER) });
      const candidate = runRecalc({ plan: head, db: DB, exposures: [], runAt: RUN_AT, requests: [{ kind: 'SWAP', slot: 'A0', reason: 'dislike', entryId: 'chest_press_machine' }] });
      const track = trackOfEntry(candidate, 'chest_press_machine');
      assert.equal(track.method, 'linear');
      assert.deepEqual(track.base.repRange, [R.get('rx.linear').repsOther, R.get('rx.linear').repsOther]);
      assertMedical(candidate, track, reason);
    });
  }
});

describe('a safety swap under a medical reason ([PRO 2.22] step 3; 8.12)', () => {
  // Bench rated shoulder 3 fails the pool under a new moderate shoulder injury (stress above 2); its first passing
  // swap, joint-friendlier first for an injury, is Chest Press (Machine) (shoulder 1).
  const SAFETY_DB = makeDatabase({
    chest_press_machine: DB.entries.get('chest_press_machine'),
    bench_press_barbell: { ...DB.entries.get('bench_press_barbell'), joints: { ...bench.joints, shoulder: 3 } },
  });
  const shoulder = { region: 'shoulder', severity: 'moderate', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false, description: 'synthetic test injury', professionalAdvice: null };
  const run = (profile) => {
    const head = medicalPlan({ profile });
    return { head, candidate: runRecalc({ plan: head, db: SAFETY_DB, exposures: [], runAt: RUN_AT, profileChanges: { injuries: [shoulder] } }) };
  };

  test('without a medical reason bench\'s safety swap is a top set (the control)', () => {
    assert.equal(trackOfEntry(run(profileWith()).candidate, 'chest_press_machine').method, 'top_backoff');
  });

  for (const reason of REASONS) {
    test(`${reason}: bench is swapped for Chest Press (Machine) in A, B and C on one double 8-11 track with 2 reps in reserve`, () => {
      const { head, candidate } = run(medicalProfile(reason));
      assert.ok(candidate.changelog.some((c) => c.kind === 'SWAP' && c.reason.code === 'PROFILE_CHANGE'), 'a safety swap');
      const track = trackOfEntry(candidate, 'chest_press_machine');
      assert.equal(track.method, 'double');
      assert.deepEqual(track.base.repRange, [8, 11]);
      assertMedical(candidate, track, reason);
      covered(head, candidate);
    });
  }
});

describe('a PAIN proposal\'s SWAP under a medical reason ([PRO 2.12] PAIN; 8.12)', () => {
  const checkin = { pain: [{ region: 'shoulder', status: 'new', quality: 'sharp', exercises: ['79D0BB3A'] }] };
  for (const reason of REASONS) {
    test(`${reason}: sharp shoulder pain on bench, SWAP accepted: Chest Press (Machine) in A, B and C on one double track from the floor`, () => {
      const head = medicalPlan({ profile: medicalProfile(reason) });
      const offer = runRecalc({ plan: head, db: DB, exposures: [], runAt: RUN_AT, checkin });
      const p = offer.proposals.find((x) => x.kind === 'PAIN' && x.scope?.trackId === BENCH);
      assert.ok(p, `a PAIN proposal on bench (proposals: ${offer.proposals.map((x) => x.kind).join(', ') || 'none'})`);
      assert.equal(optionOf(p, 'SWAP').effect.entryId, 'chest_press_machine');
      const candidate = runRecalc({ plan: head, db: DB, exposures: [], runAt: RUN_AT, checkin, decisions: { [p.proposalId]: { action: 'accept', option: 'SWAP' } } });
      const track = trackOfEntry(candidate, 'chest_press_machine');
      assert.equal(activeSlots(candidate).filter((s) => s.entryId === 'chest_press_machine').length, 3);
      assert.equal(track.method, 'double');
      assert.deepEqual(track.base.repRange, [8, 11]);
      assertMedical(candidate, track, reason);
      covered(head, candidate);
    });
  }
});

describe('a STALL under a medical reason: its range change starts at the floor and its SWAP_VARIATION is double ([PRO 2.12] STALL; 8.12)', () => {
  // Bench at 60 kg, target 9, block best 9 + 8 + 8 = 25: three sessions of 9, 8, 8 make no progress (NO_PROGRESS). Of
  // the range alternatives 5-8, 10-15 and 8-12, a range change from 8-10 takes the first that differs: 5-8 without a
  // medical reason, 10-15 with one (5-8 starts below 8).
  const stalled = (profile) => medicalPlan({ profile, bench: { target: 9, blockBest: { load: 6000, sum: 25 }, lastExposureAt: '2026-10-29T17:00:00Z' } });
  const streak = () => ['2026-11-02', '2026-11-09', '2026-11-16'].map((d, i) => makeExposure({ id: `w-b${i}`, slot: 'A0', trackId: BENCH, at: `${d}T17:00:00Z`, sets: at(60, 9, 8, 8) }));
  const stallOf = (candidate) => candidate.proposals.find((p) => p.kind === 'STALL' && p.scope?.trackId === BENCH);
  const offer = (profile) => {
    const p = stallOf(runRecalc({ plan: stalled(profile), db: DB, exposures: streak(), runAt: '2026-11-17T09:00:00Z' }));
    assert.ok(p, 'a STALL on bench');
    return p;
  };

  test('without a medical reason the range change is 5-8 (the control)', () => {
    assert.deepEqual(optionOf(offer(profileWith()), 'CHANGE_REP_RANGE').effect.repRange, [5, 8]);
  });

  for (const reason of REASONS) {
    test(`${reason}: CHANGE_REP_RANGE offers 10-15, never 5-8; SWAP_VARIATION accepted gives Chest Press (Machine) double 8-11`, () => {
      const profile = medicalProfile(reason);
      const p = offer(profile);
      assert.deepEqual(optionOf(p, 'CHANGE_REP_RANGE').effect.repRange, [10, 15]);
      assert.equal(optionOf(p, 'SWAP_VARIATION').effect.entryId, 'chest_press_machine');
      const head = stalled(profile);
      const candidate = runRecalc({
        plan: head, db: DB, exposures: streak(), runAt: '2026-11-17T09:00:00Z', decisions: { [p.proposalId]: { action: 'accept', option: 'SWAP_VARIATION' } },
      });
      const track = trackOfEntry(candidate, 'chest_press_machine');
      assert.equal(track.method, 'double');
      assert.deepEqual(track.base.repRange, [8, 11]);
      assertMedical(candidate, track, reason);
      covered(head, candidate);
    });
  }
});

describe('a range option offered before the reason, on a proposal still open, is never applied under it (8.12)', () => {
  // The STALL above opened without a medical reason offers CHANGE_REP_RANGE 5-8; the reason is reported later while
  // the STALL is still open. Priced or accepted under the rule, the option is blocked by C18 (the rep-range check).
  const head = (profile, offer) => medicalPlan({
    profile, bench: { target: 9, state: 'STALLED', pending: offer.proposalId }, runtime: { proposals: { [offer.proposalId]: offer } },
  });
  const staleOffer = () => {
    const plan = medicalPlan({ profile: profileWith(), bench: { target: 9, blockBest: { load: 6000, sum: 25 }, lastExposureAt: '2026-10-29T17:00:00Z' } });
    const streak = ['2026-11-02', '2026-11-09', '2026-11-16'].map((d, i) => makeExposure({ id: `w-b${i}`, slot: 'A0', trackId: BENCH, at: `${d}T17:00:00Z`, sets: at(60, 9, 8, 8) }));
    const p = runRecalc({ plan, db: DB, exposures: streak, runAt: '2026-11-17T09:00:00Z' }).proposals.find((x) => x.kind === 'STALL' && x.scope?.trackId === BENCH);
    assert.deepEqual(optionOf(p, 'CHANGE_REP_RANGE').effect.repRange, [5, 8]);
    return p;
  };

  for (const reason of REASONS) {
    test(`${reason}: accepting the stored CHANGE_REP_RANGE 5-8 changes nothing and reports it blocked by C18`, () => {
      const offer = staleOffer();
      const plan = head(medicalProfile(reason), offer);
      const candidate = runRecalc({ plan, db: DB, exposures: [], runAt: '2026-11-18T09:00:00Z', decisions: { [offer.proposalId]: { action: 'accept', option: 'CHANGE_REP_RANGE' } } });
      assert.deepEqual(candidate.plan.prescription.tracks[BENCH].base.repRange, [8, 10], 'the range stays');
      const blocked = candidate.suggestions.find((x) => x.code === 'OPTION_BLOCKED' && x.params.proposalId === offer.proposalId);
      assert.equal(blocked?.params.blockedBy, 'C18');
      const listed = candidate.plan.runtime.proposals[offer.proposalId] ?? candidate.proposals.find((x) => x.proposalId === offer.proposalId);
      assert.equal(optionOf(listed, 'CHANGE_REP_RANGE').validatorOk, false, 'listed blocked');
    });
  }

  test('without a medical reason the stored option is applied (the control)', () => {
    const offer = staleOffer();
    const candidate = runRecalc({ plan: head(profileWith(), offer), db: DB, exposures: [], runAt: '2026-11-18T09:00:00Z', decisions: { [offer.proposalId]: { action: 'accept', option: 'CHANGE_REP_RANGE' } } });
    assert.deepEqual(candidate.plan.prescription.tracks[BENCH].base.repRange, [5, 8]);
  });
});

describe('an exercise the user swapped in in the app gets the medical targets (needsTargets, [SYN 2.4] step 2; 8.12)', () => {
  // In the app the user swapped B's row for Chest Press (Machine); the rebase adopts it as B2 (replacing B1) on a
  // CALIBRATING stand-in track with Hevy's 3 sets and the user's rest.
  function swappedIn(head) {
    const rebasedPlan = clone(head);
    rebasedPlan.prescription.sessions[1].slots[1] = makeSlot({ key: 'B2', entryId: 'chest_press_machine', templateId: '7EB3F7C3', trackId: CHEST, restSeconds: 150, restSource: 'user', slotType: 'adopted' });
    rebasedPlan.prescription.tracks[ROW].slots = ['A1', 'C1'];
    rebasedPlan.prescription.tracks[CHEST] = makeTrack({
      templateId: '7EB3F7C3', entryId: 'chest_press_machine', grid: GRID.STACK, range: [8, 12], load: null, target: 8, sets: 3, slots: ['B2'], state: 'CALIBRATING',
    });
    const adopted = [{
      kind: 'swap', scope: { session: 'B', slot: 'B2', trackId: CHEST }, paths: ['/sessions', `/tracks/${CHEST}`, `/tracks/${ROW}`],
      from: { slot: 'B1', templateId: '0393F233', entryId: 'cable_row_v' },
      to: { slot: 'B2', templateId: '7EB3F7C3', entryId: 'chest_press_machine', title: 'Chest Press (Machine)', templateType: 'weight_reps' },
      reason: { code: 'USER_EDIT', params: {} }, needsTargets: true, swapped: true, replaces: 'B1', prefill: [],
    }];
    return { plan: rebasedPlan, adopted, adoptedSlots: ['B2'] };
  }
  const run = (profile) => {
    const head = medicalPlan({ profile });
    return runRecalc({ plan: head, db: DB, rebased: swappedIn(head), exposures: [], runAt: RUN_AT });
  };

  test('without a medical reason the main lift swapped in is a top set (the control)', () => {
    assert.equal(run(profileWith()).plan.prescription.tracks[CHEST].method, 'top_backoff');
  });

  for (const reason of REASONS) {
    test(`${reason}: B2's track is double 8-11 with 2 reps in reserve and B2's scheme double`, () => {
      const candidate = run(medicalProfile(reason));
      const track = candidate.plan.prescription.tracks[CHEST];
      assert.equal(track.method, 'double');
      assert.deepEqual(track.base.repRange, [8, 11]);
      assertMedical(candidate, track, reason);
      assert.ok(candidate.changelog.some((c) => c.kind === 'CALIBRATED' && c.scope?.trackId === CHEST), 'a CALIBRATED item explains the targets');
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// decide's range options under ctx.medical.

describe('recalculate gives decide the medical floor and double range for every medical reason (ctx.medical)', () => {
  const contextOf = (profile) => {
    const head = medicalPlan({ profile });
    const candidate = runRecalc({ plan: head, db: DB, exposures: [makeExposure({ id: 'w-1', slot: 'A0', trackId: BENCH, at: '2026-11-23T17:00:00Z', sets: at(60, 9, 9, 8) })], runAt: RUN_AT });
    const decision = Object.values(candidate.plan.runtime.decisions).find((d) => d.trackId === BENCH);
    assert.ok(decision, 'bench was decided');
    return decision.context;
  };

  for (const reason of REASONS) {
    test(`${reason}: the bench decision's context holds medical {floor 8, double 8-10}`, () => {
      assert.deepEqual(contextOf(medicalProfile(reason)).medical, { floor: FLOOR, double: [8, 10] });
    });
  }

  test('without a medical reason the context has no medical field', () => {
    assert.equal(Object.hasOwn(contextOf(profileWith()), 'medical'), false);
  });
});

describe('decide: no range option starts below ctx.medical.floor, and SWITCH_TO_DOUBLE takes ctx.medical.double', () => {
  const MEDICAL = deepFreeze({ floor: FLOOR, double: [8, 10] });

  test('AT_MINIMUM_LOAD: the lower range alternative is 8-12 under the rule, 6-10 without it', () => {
    // A lateral raise 10-15 at the lightest dumbbell (2 kg) below the range twice; alternatives 6-10 and 8-12.
    const entry = toyEntry('lateral_raise_dumbbell');
    const patched = { ...entry, coaching: { ...entry.coaching, rangeAlternatives: [[6, 10], [8, 12]] } };
    const track = makeTrack({ templateId: '422B08F1', entryId: 'lateral_raise_dumbbell', grid: GRID.DB, range: [10, 15], effort: [2, 3], repsCap: 30, role: 'accessory', load: 200, target: 10, shownTop: 30 });
    const ex = (id, day, reps) => makeExposure({ id, trackId: 'tr-422B08F1-1', at: `2026-11-${day}T17:00:00Z`, sets: at(2, ...reps) });
    const exposures = [ex('w-1', '03', [8, 8, 8]), ex('w-2', '06', [8, 7, 7])];
    // The base range the option sets is its baseRange; its repRange is the range shown at 2 kg (Stage 6 findings N7 and
    // P1R-04): the step to 4 kg needs ceil((400 x (30 + lo + 2) - 200 x 32) / 200) = 44 (lo 6) or 48 (lo 8) reps, past
    // the cap 30, so the top is 30.
    const lower = (medical) => {
      const p = proposalOf(runDecide(track, exposures, decideContext({ repClass: 'smallIsolation', entry: patched, ...(medical ? { medical } : {}) })), 'AT_MINIMUM_LOAD');
      const effect = optionOf(p, 'CHANGE_REP_RANGE')?.effect;
      return effect ? [effect.baseRange, effect.repRange] : null;
    };
    assert.deepEqual(lower(null), [[6, 10], [6, 30]]);
    assert.deepEqual(lower(MEDICAL), [[8, 12], [8, 30]]);
  });

  // The coarse-step lateral raise of progress-coarse.test.mjs: 12-20 on the 2.5 kg list, effort 2, repsCap 25, a
  // beginner's; 4 x 25 at 5 kg, then 7.5 kg below 12 twice (7 reps reached there).
  const RAISE = 'tr-422B08F1-1';
  const raise = (spec) => makeTrack({
    templateId: '422B08F1', entryId: 'lateral_raise_dumbbell', grid: GRID.DB25, range: [12, 20], effort: [2, 2], sets: 4, repsCap: 25, role: 'accessory', shownTop: 25, ...spec,
  });
  const ex = (id, when, sets) => makeExposure({ id, slot: 'A2', trackId: RAISE, at: when, sets });
  const coarseCtx = (entry, medical) => decideContext({ level: 'beginner', repClass: 'smallIsolation', entry, swaps: { finer: null }, ...(medical ? { medical } : {}) });

  test('COARSE_STEP\'s jump: without the rule it carries 6-12 (6 reps expected at 7.5 kg); under it no range below 8, so the jump stays at target 12', () => {
    const jump = (medical) => {
      const result = runDecide(raise({ load: 500, target: 25, blockBest: { load: 500, sum: 100 } }), [ex('w-1', '2026-12-14T17:00:00Z', at(5, 25, 25, 25, 25))], coarseCtx(toyEntry('lateral_raise_dumbbell'), medical));
      return optionOf(proposalOf(result, 'COARSE_STEP'), 'TAKE_THE_JUMP').effect;
    };
    // Shown at 7.5 kg under 6-12 (N7, P1R-04): need = ceil((1000 x 38 - 750 x 32) / 750) = 19 <= 25, so 6-19.
    assert.deepEqual(jump(null), { load: 750, target: 6, repRange: [6, 19], baseRange: [6, 12], expectedReps: 6 });
    assert.deepEqual(jump(MEDICAL), { load: 750, target: 12, expectedReps: 6 });
  });

  test('COARSE_STEP\'s lower range at the failed jump\'s load: 6-10 without the rule (7 reps reached meet it), none under it', () => {
    const entry = toyEntry('lateral_raise_dumbbell');
    const patched = { ...entry, coaching: { ...entry.coaching, rangeAlternatives: [[15, 25], [6, 10]] } };
    const jumped = raise({ load: 750, target: 12, blockBest: { load: 500, sum: 100 } });
    const failed = [ex('w-2', '2026-11-30T17:00:00Z', at(7.5, 9, 8, 8, 7)), ex('w-3', '2026-12-02T17:00:00Z', at(7.5, 9, 8, 7, 7))];
    const lower = (medical) => {
      const state = runDecide(jumped, failed, coarseCtx(patched, medical)).stateAfter;
      const p = proposalOf(runDecide(state, [ex('w-4', '2026-12-14T17:00:00Z', at(5, 25, 25, 25, 25))], coarseCtx(patched, medical)), 'COARSE_STEP');
      return optionOf(p, 'CHANGE_REP_RANGE')?.effect ?? null;
    };
    // Shown at 7.5 kg under 6-10 (N7, P1R-04): top(7.5 kg) = max(10, 19) = 19, so 6-19.
    assert.deepEqual(lower(null), { repRange: [6, 19], baseRange: [6, 10], load: 750, target: 6 });
    assert.equal(lower(MEDICAL), null);
  });

  test('nextStep\'s restart after a coarse jump: 6 without the rule, the floor of the range (12) under it', () => {
    const track = raise({ load: 500, target: 25, repRange: [12, 25] });
    const step = (medical) => api('nextStep')(deepFreeze(clone(track)), R, { entry: toyEntry('lateral_raise_dumbbell'), ...(medical ? { medical } : {}) });
    assert.equal(step(null).restartAt, 6);
    assert.equal(step(MEDICAL).restartAt, 12);
    const rendered = (medical) => api('renderTrack')(deepFreeze(clone(track)), [], R, { entry: toyEntry('lateral_raise_dumbbell'), ...(medical ? { medical } : {}) });
    assert.equal(rendered(null).next.restartAt, 6, 'renderTrack\'s next, as the notes read it');
    assert.equal(rendered(MEDICAL).next.restartAt, 12, 'renderTrack passes ctx.medical to nextStep');
  });

  test('SWITCH_TO_DOUBLE for a beginner with a strength goal: the strength default 3-5 without the rule, ctx.medical.double under it', () => {
    // E7's squat, linear 3 x 5 at 75 kg, resets 1 and failStreak 1; 5, 4, 3 resets again and opens LINEAR_EXHAUSTED.
    const squat = makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', method: 'linear', grid: GRID.BAR, range: [5, 5], effort: [2, 3], load: 7500, target: 5, counters: { resets: 1, failStreak: 1 } });
    const exposures = [makeExposure({ id: 'w-705', trackId: 'tr-D04AC939-1', at: '2026-11-16T17:00:00Z', sets: at(75, 5, 4, 3) })];
    const switched = (medical) => {
      const p = proposalOf(runDecide(squat, exposures, decideContext({ level: 'beginner', goals: ['strength'], entry: toyEntry('squat_barbell'), ...(medical ? { medical } : {}) })), 'STALL');
      return optionOf(p, 'SWITCH_TO_DOUBLE').effect.repRange;
    };
    assert.deepEqual(switched(null), [3, 5]);
    assert.deepEqual(switched(MEDICAL), [8, 10]);
    assert.deepEqual(switched({ floor: FLOOR, double: null }), R.get('rx.doubleCompound').beginner, 'without an entry\'s range, the beginner row');
  });
});

describe('SWITCH_TO_DOUBLE through recalculate under a medical reason: the entry\'s medical double range (8.12)', () => {
  // A beginner with a strength goal and the reason: bench linear 3 x 8 at 60 kg (the medical linear reps), resets 1 and
  // failStreak 1; 60 x 8, 7, 6 resets again and opens LINEAR_EXHAUSTED, whose SWITCH_TO_DOUBLE takes 8-10.
  for (const reason of REASONS) {
    test(`${reason}: SWITCH_TO_DOUBLE offers bench 8-10 and, accepted, makes it double 8-10`, () => {
      const profile = medicalProfile(reason, AS_BEGINNER);
      const head = medicalPlan({
        profile, bench: { method: 'linear', range: [8, 8], load: 6000, target: 8, counters: { resets: 1, failStreak: 1 } }, benchSlot: { scheme: 'linear', restSeconds: 150 },
      });
      const exposures = [makeExposure({ id: 'w-1', slot: 'A0', trackId: BENCH, at: '2026-11-23T17:00:00Z', sets: at(60, 8, 7, 6) })];
      const offer = runRecalc({ plan: head, db: DB, exposures, runAt: RUN_AT });
      const p = offer.proposals.find((x) => x.kind === 'STALL' && x.scope?.trackId === BENCH);
      assert.ok(p, `a STALL on bench (proposals: ${offer.proposals.map((x) => x.kind).join(', ') || 'none'})`);
      assert.deepEqual(optionOf(p, 'SWITCH_TO_DOUBLE').effect.repRange, [8, 10]);
      const candidate = runRecalc({ plan: head, db: DB, exposures, runAt: RUN_AT, decisions: { [p.proposalId]: { action: 'accept', option: 'SWITCH_TO_DOUBLE' } } });
      const track = candidate.plan.prescription.tracks[BENCH];
      assert.equal(track.method, 'double');
      assert.deepEqual(track.base.repRange, [8, 10]);
      assertMedical(candidate, track, reason);
      covered(head, candidate);
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// The re-fit ([PRO 2.22] step 4), with refitPlan's rollback mode.

describe('the re-fit brings a plan built before the reason inside the rule (refitPlan in recalc and rollback mode; 8.12)', () => {
  const refitPlan = (plan, profile, mode) => api('refitPlan')(deepFreeze(clone(plan)), {
    profile: deepFreeze(clone(profile)), db: DB, rules: R, resolution: makeResolution(DB), taxonomy: TAXONOMY, stamp: deepFreeze(clone(plan.validation)), mode, runAt: RUN_AT,
  });

  // Bench: the top set's load moves to the floor of 8-10 as a range change re-anchors, floor(8000 x (30 + 4 + 1) /
  // (30 + 8 + 1 + 1)) = 7000 -> 70 kg at target 8, then the reserve rises 1 -> 2 (+1 conservative, the health floor),
  // floor(7000 x 39 / 40) = 6825 -> 67.5 kg; top(67.5 kg) at r = 2: ceil((7000 x 40 - 6750 x 32) / 6750) = 10 -> 8-10.
  // Row: 6-10 -> 8-12 at floor(5000 x 38 / 40) = 4750 -> 45 kg, then floor(4500 x 39 / 40) = 4387 -> 40 kg on the 5 kg
  // stack; top(40 kg) at r = 2: ceil((4500 x 40 - 4000 x 32) / 4000) = 13 -> 8-13.
  for (const mode of ['recalc', 'rollback']) {
    for (const reason of REASONS) {
      test(`${mode}, ${reason}: bench's top set becomes double 8-10 at 67.5 kg over its 4 working sets, the row 6-10 becomes 8-12 at 40 kg; every change explained; idempotent`, () => {
        const head = preMedicalPlan();
        const out = refitPlan(head, medicalProfile(reason), mode);
        const candidate = { plan: out.plan, changelog: out.changelog };
        const b = out.plan.prescription.tracks[BENCH];
        assert.equal(b.method, 'double');
        assert.deepEqual(b.base.repRange, [8, 10]);
        assert.deepEqual(b.rx.repRange, [8, 10]);
        assert.equal(b.rx.load, 6750);
        assert.equal(b.rx.target, 8);
        assert.equal(b.rx.sets, 4, 'every working set stays');
        assertMedical(candidate, b, reason);
        const row = out.plan.prescription.tracks[ROW];
        assert.deepEqual(row.base.repRange, [8, 12]);
        assert.deepEqual(row.rx.repRange, [8, 13]);
        assert.equal(row.rx.load, 4000);
        assertMedical(candidate, row, reason);
        for (const k of KEYS) assert.equal(out.plan.prescription.sessions.find((s) => s.key === k).slots[0].restSeconds, 180, 'inside the compound rest range');
        covered(head, candidate);
        assert.ok(out.changelog.some((c) => c.kind === 'REFIT' && c.paths.includes('/sessions/0/slots/0/scheme')), 'a REFIT item covers the scheme');
        const twice = refitPlan({ ...out.plan, validation: head.validation }, medicalProfile(reason), mode);
        assert.deepEqual(twice.plan.prescription, out.plan.prescription, 'a re-fitted plan re-fits to itself');
      });
    }
  }

  for (const reason of REASONS) {
    test(`recalc, ${reason}: a beginner's linear bench at 5 reps becomes linear at 8 reps with a lighter load`, () => {
      const head = medicalPlan({
        profile: profileWith({ experience: BEGINNER }), bench: { method: 'linear', range: [5, 5], load: 6000, target: 5 }, benchSlot: { scheme: 'linear', restSeconds: 180 },
      });
      const out = refitPlan(head, medicalProfile(reason, AS_BEGINNER), 'recalc');
      const b = out.plan.prescription.tracks[BENCH];
      assert.equal(b.method, 'linear');
      assert.deepEqual(b.base.repRange, [8, 8]);
      assert.equal(b.rx.target, 8);
      assert.ok(b.rx.load < 6000, `the load drops (${b.rx.load})`);
      assertMedical({ plan: out.plan }, b, reason);
      covered(head, { plan: out.plan, changelog: out.changelog });
    });
  }

  for (const reason of REASONS) {
    test(`recalc, ${reason}: a re-entry ceiling moves with the range, and a week-one instruction is restated for it`, () => {
      // Bench's ceiling 85 kg at the top set's 4 reps: floor(8500 x 35 / 40) = 7437 -> 72.5 kg at 8. The row, still
      // calibrating at 6-10 with "find a working weight for 8 reps" ([STR K3]: the middle count), moves to 8-12: 10.
      const head = medicalPlan({
        profile: profileWith({ experience: INTERMEDIATE }), bench: { ...clone(TOP_SET), ceiling: 8500, reentryAt: '2026-11-10T09:00:00Z' },
        benchSlot: { scheme: 'top_backoff', restSeconds: 180 }, row: { range: [6, 10], effort: [1, 2], load: null, target: 6, state: 'CALIBRATING' },
      });
      head.prescription.tracks[ROW].weekOne = { kind: 'find_working_weight', reps: 8, rir: 2 };
      const out = refitPlan(head, medicalProfile(reason), 'recalc');
      assert.equal(out.plan.prescription.tracks[BENCH].ceiling, 7250);
      const row = out.plan.prescription.tracks[ROW];
      assert.deepEqual(row.base.repRange, [8, 12]);
      assert.equal(row.rx.load, null, 'an empty load stays empty');
      assert.equal(row.weekOne.kind, 'find_working_weight');
      assert.equal(row.weekOne.reps, 10);
    });
  }

  test('without a medical reason the re-fit keeps the top set and the row\'s 6-10 (the control: a change of the conservative reasons alone)', () => {
    const head = preMedicalPlan();
    const out = refitPlan(head, profileWith({ experience: INTERMEDIATE, lifestyle: { sleepStress: null, physicalJob: true, cardio: null } }), 'recalc');
    assert.equal(out.plan.prescription.tracks[BENCH].method, 'top_backoff');
    assert.deepEqual(out.plan.prescription.tracks[ROW].base.repRange, [6, 10]);
  });

  test('a track an app edit pins this run keeps its method and range (the validator\'s question)', () => {
    const head = preMedicalPlan();
    const out = api('refitPlan')(deepFreeze(clone(head)), {
      profile: medicalProfile('health_flag'), db: DB, rules: R, resolution: makeResolution(DB), taxonomy: TAXONOMY, stamp: head.validation, mode: 'recalc', pinned: [BENCH],
    });
    assert.equal(out.plan.prescription.tracks[BENCH].method, 'top_backoff');
    assert.deepEqual(out.plan.prescription.tracks[ROW].base.repRange, [8, 12], 'the row is not pinned');
  });
});

describe('a restructure that continues a track under its layout range ends inside the rule ([PRO 2.22] step 5; 8.12)', () => {
  // The head, built before the reason: bench's top set and the row at 6-10 after an accepted range change from the
  // layout's 8-12 (its LAYOUT_RANGE mark). The reason is reported at check-in; the generator lays out bench at the
  // medical 8-10 (a new track: its method differs) and the row at 8-12, so the row continues under its layout range
  // with its own 6-10 (adoptPrescription), and the re-fit moves it up.
  const layout = recordingGenerator({
    restructure: (args) => {
      const p = clone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
      const b = p.tracks[BENCH];
      Object.assign(b, { method: 'double' });
      b.base.repRange = [8, 10];
      b.rx = { ...b.rx, repRange: [8, 10], target: 8, topSet: null, backoff: null, effort: { rirMin: 2, rirMax: 3 } };
      b.base.effort = { rirMin: 2, rirMax: 3 };
      for (const s of p.sessions) for (const slot of s.slots) if (slot.trackId === BENCH) slot.scheme = 'double';
      p.tracks[ROW].base.repRange = [8, 12];
      p.tracks[ROW].rx.repRange = [8, 12];
      return { options: [{ id: 'MEDICAL', prescription: p, validatorOk: true }], recommended: 'MEDICAL' };
    },
  });
  const head = () => medicalPlan({
    profile: profileWith({ experience: INTERMEDIATE }), bench: clone(TOP_SET), benchSlot: { scheme: 'top_backoff', restSeconds: 180 },
    row: { range: [6, 10], effort: [1, 2], target: 7, counters: { loadDowns: [{ kind: 'LAYOUT_RANGE', repRange: [8, 12] }] } },
  });

  for (const reason of REASONS) {
    test(`${reason}: the candidate holds the restructure, the row continues (its id) at 8-12, and no track breaks the rule`, () => {
      const plan = head();
      const candidate = runRecalc({ plan, db: DB, exposures: [], runAt: RUN_AT, generator: layout, profileChanges: clone(REASON_FIELDS[reason]) });
      assert.ok(candidate.proposals.some((p) => p.kind === 'PROFILE_RESTRUCTURE'), 'a PROFILE_RESTRUCTURE');
      assert.deepEqual(candidate.plan.profile.conservative.reasons, medicalProfile(reason).conservative.reasons);
      const row = trackOfEntry(candidate, 'cable_row_v');
      assert.equal(row.trackId, ROW, 'the row continues');
      assert.deepEqual(row.base.repRange, [8, 12]);
      for (const slot of activeSlots(candidate)) assertMedical(candidate, candidate.plan.prescription.tracks[slot.trackId], `${reason} ${slot.key}`);
      covered(plan, candidate);
    });
  }
});

describe('RETURN_TO_LEVEL under a medical reason that stays: the layout taken ends inside the rule ([PRO 2.13]; 8.12)', () => {
  // A returning lifter with the reason, 28 days after the first apply with adherence 10 / 12 (as progress-returning):
  // RETURN_TO_LEVEL ends `returning`, but the medical reason stays (the older lifter here a beginner of 65 and over), so
  // the generator's layout under the profile without `returning`, which here holds the row at 6-10, is re-fitted to the
  // rule when it is taken.
  const NINE = ['10-28', '10-30', '11-01', '11-04', '11-06', '11-08', '11-11', '11-13', '11-20'];
  const returning = (reason) => {
    const experience = reason === 'older_beginner' ? { stated: 'returning', confirmed: 'beginner', returning: true } : { stated: 'returning', confirmed: 'intermediate', returning: true };
    return medicalProfile(reason, { experience });
  };
  function returningPlan(reason) {
    const plan = clone(medicalPlan({ profile: returning(reason) }));
    plan.runtime.activeFrom = '2026-10-27T09:00:00Z';
    plan.runtime.ledger = Object.fromEntries(NINE.map((d, i) => [`w-${d}`, ledgerEntry(`2026-${d}T17:00:00Z`, KEYS[i % 3])]));
    return commit({ plan }, { db: DB });
  }
  const generator = () => recordingGenerator({
    restructure: (args) => {
      const p = clone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
      p.tracks[ROW].base.repRange = [6, 10];
      p.tracks[ROW].rx.repRange = [6, 10];
      p.tracks[ROW].rx.target = 6;
      return { options: [{ id: 'LEVEL', prescription: p, validatorOk: true }], recommended: 'LEVEL' };
    },
  });
  const workout = () => [makeExposure({ id: 'w-11-23', slot: 'A1', trackId: ROW, at: '2026-11-23T17:00:00Z', sets: at(50, 10, 10, 10) })];

  for (const reason of REASONS) {
    test(`${reason}: accepted, returning ends, the reason stays, and the row is at 8-12 with 2 reps in reserve`, () => {
      const head = returningPlan(reason);
      const offer = runRecalc({ plan: head, db: DB, exposures: workout(), runAt: RUN_AT, generator: generator() });
      const p = offer.proposals.find((x) => x.kind === 'RETURN_TO_LEVEL');
      assert.ok(p, `RETURN_TO_LEVEL is offered (proposals: ${offer.proposals.map((x) => x.kind).join(', ') || 'none'})`);
      const candidate = runRecalc({ plan: head, db: DB, exposures: workout(), runAt: RUN_AT, generator: generator(), decisions: { [p.proposalId]: { action: 'accept', option: 'LEVEL' } } });
      assert.equal(candidate.plan.profile.experience.returning, false);
      assert.ok(candidate.plan.profile.conservative.reasons.includes(reason), `${reason} stays`);
      const row = candidate.plan.prescription.tracks[ROW];
      assert.deepEqual(row.base.repRange, [8, 12]);
      for (const slot of activeSlots(candidate)) assertMedical(candidate, candidate.plan.prescription.tracks[slot.trackId], `${reason} ${slot.key}`);
      covered(head, candidate);
    });
  }
});
