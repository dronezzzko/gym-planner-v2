// Swaps and grids at recalculation after the stage 4d design changes (DESIGN.md 8.1 changes 122, 125 and 134).
//   Change 122 ([PRO 2.12] PAIN, 2.22 step 6; DESIGN.md 6a "Swap reasons"): a swap made for pain is never harsher. A
//   candidate is no harsher than the exercise when it shares a primary muscle and no joint region of it is above the
//   exercise's. The PAIN proposal's SWAP and a swap request with reason `pain` take only such candidates
//   (joint_friendlier swaps first, then the other swaps, the slot's alternatives and the generator's pick); a requested
//   entryId that is harsher changes nothing (NO_ELIGIBLE_SWAP, cause `harsher`); a slot outside the database has no pain
//   swap (cause `not_in_database`). PAIN recommends the first passing option in the order SWAP, DROP, KEEP_REDUCED for
//   sharp, increasing or lingering pain or "worse", else KEEP_REDUCED, SWAP, DROP, whenever its options are priced
//   (an option blocked or passing again). A stored PAIN's SWAP is checked again under the database as it is now when the
//   PAIN is listed, priced or accepted ([PRO 2.16] step 9): a target a release made harsher blocks it (NO_ELIGIBLE_SWAP,
//   cause `harsher`), and an accepted SWAP so blocked is not applied, its proposal open under the same id.
//   Change 134 ([GEN 2.7]; [PRO 2.22] steps 3 and 6): on a double track the entry's default narrows the category's
//   range to their overlap, but when the overlap holds fewer than two rep counts the entry's default is the base range,
//   for a swap-in as for the build; a reps_only track shows [lo, cap].
//   Change 125 (DESIGN.md 4.7 gridFor, 4.16 addedLoadKit; [STR J3]): without an added_load answer, an added load is
//   gridded by the entry's kit: plates the default step grid, a held dumbbell the dumbbell grid with 0 first; a new
//   track's grid and the re-fit's grid under profile' follow it.
// Entries are the toy database's (test/fixtures/db/toy-base.json) with per-test patches, plus synthetic extra entries
// built from toy entries. The rules are data/rules.json (rx.doubleIsolation.reps 10-15).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { swapTarget } from '../../engine/commands/_view.mjs';
import { REPOSITORY_ROOT, loadDatabase } from '../../engine/db/load.mjs';
import { contentHash } from '../../engine/util/canonical.mjs';
import {
  GRID, GRID_ANSWERS, R, TAXONOMY, api, at, clone, commit, makeDatabase, makeExposure, makePlan, makeProfile, makeSession, makeSlot, makeTrack,
  recalcInput, recordingGenerator, runRecalc, toyEntry, uncoveredPaths,
} from './progress-harness.test.mjs';

const BENCH = 'tr-79D0BB3A-1';
const RUN_AT = '2026-11-24T09:00:00Z';
const LAST = '2026-11-20T17:00:00Z';
const SCHEDULE = { planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: '2026-09-01T10:00:00Z' }, header: { createdAt: '2026-11-21T09:00:00Z' } };
const T = (id) => toyEntry(id).hevy.templateId;

const activeSlots = (candidate) => candidate.plan.prescription.sessions.filter((s) => s.status === 'active').flatMap((s) => s.slots);
const slotsOfEntry = (candidate, entryId) => activeSlots(candidate).filter((s) => s.entryId === entryId);
const trackOfEntry = (candidate, entryId) => {
  const [slot] = slotsOfEntry(candidate, entryId);
  assert.ok(slot, `${entryId} is in the plan`);
  return candidate.plan.prescription.tracks[slot.trackId];
};
const pain = (spec) => ({ pain: [{ region: 'shoulder', status: 'new', quality: 'mild', exercises: [], ...spec }] });
const painOf = (candidate, trackId) => candidate.proposals.find((p) => p.kind === 'PAIN' && p.scope.trackId === trackId);
const optionOf = (p, id) => p.options.find((o) => o.id === id);
const suggestions = (candidate, code) => candidate.suggestions.filter((x) => x.code === code);
const covered = (head, candidate) =>
  assert.deepEqual(uncoveredPaths(head.prescription, candidate.plan.prescription, candidate.changelog), [], 'every change against the head is explained');

const benchTrack = () => makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], load: 8000, target: 10, slots: ['A0', 'B0', 'C0'], lastExposureAt: LAST });
const squatTrack = () => makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], load: 10000, target: 7, slots: ['A1', 'B1', 'C1'], lastExposureAt: LAST });
const rdlTrack = () => makeTrack({ templateId: T('romanian_deadlift_barbell'), entryId: 'romanian_deadlift_barbell', grid: GRID.BAR, range: [8, 12], load: 10000, target: 8, slots: ['A2', 'B2', 'C2'], role: 'accessory', lastExposureAt: LAST });
const slot = (key, entryId, spec = {}) => makeSlot({ key, entryId, templateId: T(entryId), ...spec });

// Bench Press (Barbell) 3 x 8-12 at 80 kg, Squat (Barbell) 3 x 6-10 at 100 kg and Lateral Raise (Dumbbell) 3 x 10-15
// at 8 kg in sessions A, B and C; `extraB` adds a slot (and its track) to session B.
function benchPlan({ db, profile = {}, extraB = null, catalog } = {}) {
  const tracks = [
    benchTrack(), squatTrack(),
    makeTrack({ templateId: T('lateral_raise_dumbbell'), entryId: 'lateral_raise_dumbbell', grid: GRID.DB, range: [10, 15], effort: [0, 2], repsCap: 30, load: 800, target: 12, shownTop: 20, slots: ['A2', 'B2', 'C2'], role: 'accessory', lastExposureAt: LAST }),
    ...(extraB ? [extraB.track] : []),
  ];
  const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
    slot(`${k}0`, 'bench_press_barbell'), slot(`${k}1`, 'squat_barbell'), slot(`${k}2`, 'lateral_raise_dumbbell', { restSeconds: 90 }),
    ...(extraB && k === 'B' ? [extraB.slot] : []),
  ], { agreedCount: 3 }));
  return makePlan({ tracks, sessions, db, catalog, profile, ...SCHEDULE });
}

// ---------------------------------------------------------------------------------------------------------------
// Change 122

// A third biceps entry built from the toy dumbbell curl: Hammer Curl (Dumbbell), elbow 1 and wrist 1 as the curls.
function hammerCurl(patch = {}) {
  const base = toyEntry('bicep_curl_dumbbell');
  return {
    ...base, id: 'hammer_curl_toy', name: 'Hammer Curl (Dumbbell) (toy)', hevy: { ...base.hevy, templateId: '7E3BC8B6', title: 'Hammer Curl (Dumbbell)' },
    swaps: [{ entryId: 'bicep_curl_cable', reasons: ['same_stimulus_other_equipment'] }], ...patch,
  };
}
const CABLE = `tr-${T('bicep_curl_cable')}-1`;

// Bench, squat and Romanian deadlift, then Bicep Curl (Cable) 3 x 10-15 at 15 kg (`cableSets`) and Bicep Curl
// (Dumbbell) 4 x 10-15 at 10 kg, in sessions A, B and C: the dumbbell curl's sets keep the biceps inside their band
// without the cable curl, so dropping the cable curl passes the validator. `cableAlternatives` are the cable curl's
// slot alternatives (none by default).
function curlPlan({ db, profile = {}, cableSets = 3, cableAlternatives = [] } = {}) {
  const tracks = [
    benchTrack(), squatTrack(), rdlTrack(),
    makeTrack({ templateId: T('bicep_curl_cable'), entryId: 'bicep_curl_cable', grid: GRID.STACK, range: [10, 15], repsCap: 30, load: 1500, target: 10, shownTop: 24, sets: cableSets, slots: ['A3', 'B3', 'C3'], role: 'accessory', lastExposureAt: LAST }),
    makeTrack({ templateId: T('bicep_curl_dumbbell'), entryId: 'bicep_curl_dumbbell', grid: GRID.DB, range: [10, 15], repsCap: 30, load: 1000, target: 10, shownTop: 19, sets: 4, slots: ['A4', 'B4', 'C4'], role: 'accessory', lastExposureAt: LAST }),
  ];
  const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
    slot(`${k}0`, 'bench_press_barbell'), slot(`${k}1`, 'squat_barbell'), slot(`${k}2`, 'romanian_deadlift_barbell'),
    slot(`${k}3`, 'bicep_curl_cable', { restSeconds: 60, alternatives: cableAlternatives }), slot(`${k}4`, 'bicep_curl_dumbbell', { restSeconds: 60 }),
  ]));
  return makePlan({ tracks, sessions, db, profile, ...SCHEDULE });
}
const elbowPain = (quality) => pain({ region: 'elbow', quality, exercises: [T('bicep_curl_cable')] });

// The cable curl as a floor entry: its swaps are the dumbbell curl, which is already in every session, and the hammer
// curl rated elbow 2, above the cable curl's 1; no other biceps exercise is no harsher (as the bodyweight calf raise,
// ankle 1, against every other calf exercise, ankle 2).
const FLOOR_DB = makeDatabase({
  bicep_curl_cable: { swaps: [{ entryId: 'bicep_curl_dumbbell', reasons: ['same_stimulus_other_equipment', 'joint_friendlier'] }, { entryId: 'hammer_curl_toy', reasons: ['same_stimulus_other_equipment'] }] },
}, [hammerCurl({ joints: { ...toyEntry('bicep_curl_dumbbell').joints, elbow: 2 } })]);
// The same with the hammer curl no harsher (elbow 1).
const HAMMER_DB = makeDatabase({
  bicep_curl_cable: { swaps: [{ entryId: 'bicep_curl_dumbbell', reasons: ['same_stimulus_other_equipment', 'joint_friendlier'] }, { entryId: 'hammer_curl_toy', reasons: ['same_stimulus_other_equipment'] }] },
}, [hammerCurl()]);
// Incline Bench Press (Dumbbell) rated wrist 2 is harsher than the bench (wrist 1), though bench lists it first and tags
// it joint_friendlier; Chest Press (Machine) (shoulder 1, elbow 1, wrist 1) stays no harsher.
const HARSHER_INCLINE_DB = makeDatabase({ incline_press_dumbbell: { joints: { ...toyEntry('incline_press_dumbbell').joints, wrist: 2 } } });

describe('PAIN takes only a no-harsher swap (DESIGN.md 8.1 change 122, [PRO 2.12] PAIN row)', () => {
  const cablePain = (quality, extra = {}) => runRecalc({ plan: curlPlan({ db: FLOOR_DB }), db: FLOOR_DB, exposures: [], runAt: RUN_AT, checkin: elbowPain(quality), ...extra });

  test('sharp pain on a floor entry: SWAP is listed blocked with NO_ELIGIBLE_SWAP and DROP is recommended, never the harsher hammer curl', () => {
    const p = painOf(cablePain('sharp'), CABLE);
    assert.ok(p, 'the PAIN proposal for the cable curl');
    assert.equal(optionOf(p, 'SWAP').validatorOk, false);
    assert.equal(optionOf(p, 'SWAP').blockedBy, 'NO_ELIGIBLE_SWAP');
    assert.ok(!p.options.some((o) => o.effect?.entryId === 'hammer_curl_toy'), 'no option names the harsher hammer curl');
    assert.equal(optionOf(p, 'DROP').validatorOk, true);
    assert.equal(p.recommended, 'DROP', 'with no swap that fits, stop: never work through sharp pain');
  });

  test('mild, steady pain on the floor entry: KEEP_REDUCED is recommended and SWAP stays blocked', () => {
    const p = painOf(cablePain('mild'), CABLE);
    assert.equal(p.recommended, 'KEEP_REDUCED');
    assert.equal(optionOf(p, 'SWAP').blockedBy, 'NO_ELIGIBLE_SWAP');
  });

  test('the generator\'s pick for the slot is offered only when no harsher: a harsher pick leaves SWAP blocked', () => {
    const generator = recordingGenerator({ selectForSlot: () => 'hammer_curl_toy' });
    const p = painOf(cablePain('sharp', { generator }), CABLE);
    assert.ok(generator.calls.some((c) => c.member === 'selectForSlot'), 'the generator was asked for the slot');
    assert.equal(optionOf(p, 'SWAP').blockedBy, 'NO_ELIGIBLE_SWAP');
    assert.equal(p.recommended, 'DROP');
  });

  test('the hammer curl no harsher (elbow 1): it is the SWAP, recommended for sharp pain', () => {
    const p = painOf(runRecalc({ plan: curlPlan({ db: HAMMER_DB }), db: HAMMER_DB, exposures: [], runAt: RUN_AT, checkin: elbowPain('sharp') }), CABLE);
    assert.equal(optionOf(p, 'SWAP').effect.entryId, 'hammer_curl_toy');
    assert.equal(p.recommended, 'SWAP');
  });

  test('a joint_friendlier swap that is harsher is skipped: the bench\'s SWAP is Chest Press (Machine), not the first-listed incline press', () => {
    const candidate = runRecalc({ plan: benchPlan({ db: HARSHER_INCLINE_DB }), db: HARSHER_INCLINE_DB, exposures: [], runAt: RUN_AT, checkin: pain({ quality: 'sharp' }) });
    const p = painOf(candidate, BENCH);
    assert.equal(optionOf(p, 'SWAP').effect.entryId, 'chest_press_machine');
    assert.equal(p.recommended, 'SWAP');
  });

  test('with no harsher swap in the way, the first joint_friendlier swap is still the PAIN SWAP (the toy incline press)', () => {
    const candidate = runRecalc({ plan: benchPlan(), exposures: [], runAt: RUN_AT, checkin: pain({ quality: 'sharp' }) });
    assert.equal(optionOf(painOf(candidate, BENCH), 'SWAP').effect.entryId, 'incline_press_dumbbell');
  });
});

// D-071 (Stage 6 P7-04 part 4): an exercise the entry lists only as `harder` is never a PAIN swap candidate, even when
// it is no harsher on the joints: a lifter stopping for pain is not offered the harder exercise. The cable curl's swaps
// are the dumbbell curl (already in every session) and the no-harsher hammer curl (elbow 1) tagged `harder` alone.
describe('a swap listed only as harder is never a PAIN swap candidate (D-071)', () => {
  const harderDb = (reasons) => makeDatabase({
    bicep_curl_cable: { swaps: [{ entryId: 'bicep_curl_dumbbell', reasons: ['same_stimulus_other_equipment', 'joint_friendlier'] }, { entryId: 'hammer_curl_toy', reasons }] },
  }, [hammerCurl()]);
  const painFor = (db, extra = {}) => painOf(runRecalc({ plan: curlPlan({ db }), db, exposures: [], runAt: RUN_AT, checkin: elbowPain('sharp'), ...extra }), CABLE);

  test('the hammer curl tagged only harder: SWAP is blocked NO_ELIGIBLE_SWAP and DROP is recommended', () => {
    const p = painFor(harderDb(['harder']));
    assert.deepEqual([optionOf(p, 'SWAP').validatorOk, optionOf(p, 'SWAP').blockedBy], [false, 'NO_ELIGIBLE_SWAP']);
    assert.ok(!p.options.some((o) => o.effect?.entryId === 'hammer_curl_toy'));
    assert.equal(p.recommended, 'DROP');
  });

  test('the generator\'s pick is held to the same rule: a harder-only pick leaves SWAP blocked', () => {
    const p = painFor(harderDb(['harder']), { generator: recordingGenerator({ selectForSlot: () => 'hammer_curl_toy' }) });
    assert.equal(optionOf(p, 'SWAP').blockedBy, 'NO_ELIGIBLE_SWAP');
  });

  test('harder and same stimulus: not harder alone, so the hammer curl is the SWAP', () => {
    assert.equal(optionOf(painFor(harderDb(['same_stimulus_other_equipment', 'harder'])), 'SWAP').effect.entryId, 'hammer_curl_toy');
  });

  // The test is symmetric (select.mjs `isHarderSwap`; Stage 7 P7-S7-05): the cable curl does not list the hammer curl,
  // but the hammer curl lists the cable curl as `easier` (and joint friendlier) with no tie by equipment, so read from
  // the cable curl's side the hammer curl is only harder, and it is no PAIN candidate from the slot's alternatives or
  // the generator's pick either. Listing the cable curl as easier and the same stimulus on other equipment ties the two,
  // so the hammer curl stays a candidate.
  const unlistedDb = (reasons) => makeDatabase({
    bicep_curl_cable: { swaps: [{ entryId: 'bicep_curl_dumbbell', reasons: ['same_stimulus_other_equipment', 'joint_friendlier'] }] },
  }, [hammerCurl({ swaps: [{ entryId: 'bicep_curl_cable', reasons }] })]);
  const withAlternative = (db) => curlPlan({ db, cableAlternatives: ['hammer_curl_toy'] });
  const unlistedPain = (db, extra = {}) => painOf(runRecalc({ plan: withAlternative(db), db, exposures: [], runAt: RUN_AT, checkin: elbowPain('sharp'), ...extra }), CABLE);

  test('an alternative that lists the exercise as easier is harder by the symmetric test: SWAP is blocked and DROP recommended', () => {
    for (const reasons of [['easier'], ['easier', 'joint_friendlier']]) {
      const p = unlistedPain(unlistedDb(reasons));
      assert.deepEqual([optionOf(p, 'SWAP').validatorOk, optionOf(p, 'SWAP').blockedBy], [false, 'NO_ELIGIBLE_SWAP'], JSON.stringify(reasons));
      assert.ok(!p.options.some((o) => o.effect?.entryId === 'hammer_curl_toy'), JSON.stringify(reasons));
      assert.equal(p.recommended, 'DROP');
    }
  });

  test('the generator\'s pick is held to the symmetric test too', () => {
    const db = unlistedDb(['easier']);
    const p = painOf(runRecalc({ plan: curlPlan({ db }), db, exposures: [], runAt: RUN_AT, checkin: elbowPain('sharp'), generator: recordingGenerator({ selectForSlot: () => 'hammer_curl_toy' }) }), CABLE);
    assert.equal(optionOf(p, 'SWAP').blockedBy, 'NO_ELIGIBLE_SWAP');
  });

  test('easier and the same stimulus on other equipment: a tie by equipment, so the alternative stays the SWAP', () => {
    assert.equal(optionOf(unlistedPain(unlistedDb(['easier', 'same_stimulus_other_equipment'])), 'SWAP').effect.entryId, 'hammer_curl_toy');
  });

  test('a swap requested for pain never falls back to an exercise harder by the symmetric test', () => {
    const db = unlistedDb(['easier']);
    const candidate = runRecalc({ plan: withAlternative(db), db, exposures: [], runAt: RUN_AT, requests: [{ kind: 'SWAP', slot: 'A3', reason: 'pain' }] });
    assert.deepEqual(slotsOfEntry(candidate, 'hammer_curl_toy'), [], 'the hammer curl is never swapped in');
    assert.equal(suggestions(candidate, 'NO_ELIGIBLE_SWAP').length, 1);
  });
});

describe('PAIN\'s order holds once the validator blocks an option ([PRO 2.12]: a blocked option is never recommended while another passes)', () => {
  // The run that opens the hold offers the hammer curl (no harsher) as the SWAP for sharp pain; the next run makes it a
  // must-exclude, so pricing blocks that SWAP (C4) and the stored proposal recommends DROP, the next of sharp pain's order,
  // not KEEP_REDUCED, the next option in the list.
  test('a stored PAIN for sharp pain whose SWAP the validator now blocks recommends DROP', () => {
    const opened = runRecalc({ plan: curlPlan({ db: HAMMER_DB }), db: HAMMER_DB, exposures: [], runAt: RUN_AT, checkin: elbowPain('sharp') });
    const before = painOf(opened, CABLE);
    assert.equal(before.recommended, 'SWAP');
    const preferences = { ...makeProfile().preferences, mustExclude: ['hammer_curl_toy'] };
    const candidate = runRecalc({ plan: commit(opened, { db: HAMMER_DB }), db: HAMMER_DB, exposures: [], runAt: '2026-11-26T09:00:00Z', profileChanges: { preferences } });
    const p = painOf(candidate, CABLE);
    assert.equal(p.proposalId, before.proposalId);
    assert.equal(optionOf(p, 'SWAP').validatorOk, false);
    assert.equal(optionOf(p, 'SWAP').blockedBy, 'C4');
    assert.equal(optionOf(p, 'DROP').validatorOk, true);
    assert.equal(p.recommended, 'DROP');
  });

  // RC-1 / R-trunk-calves-neck-1: a PAIN is ranked again whenever it is priced, not only when its recommendation is
  // blocked. The stored proposal is the floor entry's under sharp pain as it opens when dropping the cable curl fails a
  // volume check (C8, the biceps below their floor): SWAP blocked, DROP blocked, KEEP_REDUCED recommended. Under this
  // plan DROP passes, so the next run that prices it recommends DROP.
  test('a stored PAIN for sharp pain whose DROP passes again recommends DROP, not the KEEP_REDUCED it opened with', () => {
    const opened = runRecalc({ plan: curlPlan({ db: FLOOR_DB }), db: FLOOR_DB, exposures: [], runAt: RUN_AT, checkin: elbowPain('sharp') });
    const head = commit(opened, { db: FLOOR_DB });
    const id = painOf(opened, CABLE).proposalId;
    const stored = head.runtime.proposals[id];
    Object.assign(optionOf(stored, 'DROP'), { validatorOk: false, blockedBy: 'C8' });
    stored.recommended = 'KEEP_REDUCED';
    const squatWorkout = [makeExposure({ id: 'w-squat', slot: 'A1', trackId: 'tr-D04AC939-1', at: '2026-11-25T17:00:00Z', sets: at(100, 8, 8, 8) })];
    const candidate = runRecalc({ plan: head, db: FLOOR_DB, exposures: squatWorkout, runAt: '2026-11-26T09:00:00Z' });
    const p = painOf(candidate, CABLE);
    assert.equal(p.proposalId, id);
    assert.equal(optionOf(p, 'SWAP').blockedBy, 'NO_ELIGIBLE_SWAP');
    assert.equal(optionOf(p, 'DROP').validatorOk, true);
    assert.equal(optionOf(p, 'DROP').blockedBy, undefined);
    assert.equal(p.recommended, 'DROP', 'sharp pain: stop, never work through it while stopping passes');
    assert.equal(candidate.plan.runtime.proposals[id].recommended, 'DROP');
  });

  // Both curls 4 sets: dropping either alone leaves the biceps inside their band, dropping both leaves them at zero. Sharp
  // pain on both opens two PAINs recommending DROP; accepting both applies the first (proposal-id order) and blocks the
  // second at step 9 (C7), whose proposal stays open recommending KEEP_REDUCED, the next passing option of its order.
  test('two accepted DROPs that fail together: the blocked PAIN is listed again recommending KEEP_REDUCED, never its blocked DROP', () => {
    const plan = curlPlan({ db: FLOOR_DB, cableSets: 4 });
    const checkin = pain({ region: 'elbow', quality: 'sharp', exercises: [T('bicep_curl_cable'), T('bicep_curl_dumbbell')] });
    const opened = runRecalc({ plan, db: FLOOR_DB, exposures: [], runAt: RUN_AT, checkin });
    const pains = opened.proposals.filter((p) => p.kind === 'PAIN');
    assert.equal(pains.length, 2);
    for (const p of pains) {
      assert.equal(optionOf(p, 'DROP').validatorOk, true, 'each DROP passes alone');
      assert.equal(p.recommended, 'DROP');
    }
    const decisions = Object.fromEntries(pains.map((p) => [p.proposalId, { action: 'accept', option: 'DROP' }]));
    const candidate = runRecalc({ plan: commit(opened, { db: FLOOR_DB }), db: FLOOR_DB, exposures: [], runAt: '2026-11-26T09:00:00Z', decisions });
    const [first, second] = pains.map((p) => p.proposalId).sort();
    assert.equal(candidate.proposals.find((p) => p.proposalId === first).status, 'accepted');
    assert.equal(candidate.plan.runtime.proposals[first], undefined, 'an accepted proposal leaves the store');
    const again = candidate.proposals.find((p) => p.proposalId === second);
    assert.equal(again.status, 'open');
    assert.equal(optionOf(again, 'DROP').validatorOk, false);
    assert.equal(optionOf(again, 'DROP').blockedBy, 'C7');
    assert.equal(again.recommended, 'KEEP_REDUCED');
  });
});

// Belt Squat (Machine), a custom template outside the database, kept unmanaged in session B as B3 (DESIGN.md 8.11).
const CATALOG = {
  schema: 'catalog/1', fetchedAt: '2026-11-01T00:00:00Z',
  templates: [{ id: 'ABCD1234', title: 'Belt Squat (Machine)', type: 'weight_reps', primary_muscle_group: 'quadriceps', secondary_muscle_groups: [], equipment: 'machine', is_custom: true, thumbnail_url: null }],
};
const outsideDb = () => ({
  slot: { ...makeSlot({ key: 'B3', entryId: null, templateId: 'ABCD1234', trackId: 'tr-ABCD1234-1', restSeconds: 120, restSource: 'user', slotType: 'adopted' }), managed: false, noteMode: 'user' },
  track: makeTrack({ templateId: 'ABCD1234', entryId: null, grid: null, range: [8, 12], load: null, target: 8, slots: ['B3'], role: 'accessory', state: 'CALIBRATING' }),
});

describe('a slot outside the database has no pain swap (change 122: its stress is unknown)', () => {
  test('a PAIN proposal on a named exercise outside the database lists SWAP blocked, cause not_in_database', () => {
    const head = benchPlan({ extraB: outsideDb(), catalog: CATALOG });
    const candidate = runRecalc({ plan: head, catalog: CATALOG, exposures: [], runAt: RUN_AT, checkin: pain({ region: 'knee', quality: 'sharp', exercises: ['ABCD1234'] }) });
    const p = painOf(candidate, 'tr-ABCD1234-1');
    assert.ok(p, 'the PAIN proposal for the belt squat');
    const swap = optionOf(p, 'SWAP');
    assert.equal(swap.validatorOk, false);
    assert.equal(swap.blockedBy, 'NO_ELIGIBLE_SWAP');
    assert.equal(swap.effect.cause, 'not_in_database');
    assert.notEqual(p.recommended, 'SWAP');
  });

  test('a pain swap request on it changes nothing, even with an entryId: NO_ELIGIBLE_SWAP, cause not_in_database', () => {
    const head = benchPlan({ extraB: outsideDb(), catalog: CATALOG });
    const candidate = runRecalc({
      plan: head, catalog: CATALOG, exposures: [], runAt: RUN_AT, requests: [{ kind: 'SWAP', slot: 'B3', reason: 'pain', entryId: 'leg_press' }],
    });
    assert.deepEqual(candidate.plan.prescription, head.prescription);
    assert.deepEqual(suggestions(candidate, 'NO_ELIGIBLE_SWAP').map((x) => x.params), [{ slot: 'B3', cause: 'not_in_database' }]);
  });
});

describe('a swap request for pain is never harsher ([PRO 2.22] step 6, change 122)', () => {
  test('a requested entryId that is harsher changes nothing: NO_ELIGIBLE_SWAP, cause harsher, and no other exercise takes its place', () => {
    const head = benchPlan({ db: HARSHER_INCLINE_DB });
    const candidate = runRecalc({
      plan: head, db: HARSHER_INCLINE_DB, exposures: [], runAt: RUN_AT, requests: [{ kind: 'SWAP', slot: 'A0', reason: 'pain', entryId: 'incline_press_dumbbell' }],
    });
    assert.deepEqual(candidate.plan.prescription, head.prescription);
    assert.deepEqual(suggestions(candidate, 'NO_ELIGIBLE_SWAP').map((x) => x.params), [{ slot: 'A0', cause: 'harsher', entryId: 'incline_press_dumbbell' }]);
  });

  test('the same pick for dislike is used: only pain is held to the no-harsher rule', () => {
    const candidate = runRecalc({
      plan: benchPlan({ db: HARSHER_INCLINE_DB }), db: HARSHER_INCLINE_DB, exposures: [], runAt: RUN_AT,
      requests: [{ kind: 'SWAP', slot: 'A0', reason: 'dislike', entryId: 'incline_press_dumbbell' }],
    });
    assert.equal(slotsOfEntry(candidate, 'incline_press_dumbbell').length, 1);
  });

  test('without an entryId the first no-harsher candidate is taken: Chest Press (Machine) over the harsher joint_friendlier incline press', () => {
    const head = benchPlan({ db: HARSHER_INCLINE_DB });
    const candidate = runRecalc({ plan: head, db: HARSHER_INCLINE_DB, exposures: [], runAt: RUN_AT, requests: [{ kind: 'SWAP', slot: 'A0', reason: 'pain' }] });
    assert.deepEqual(slotsOfEntry(candidate, 'chest_press_machine').map((s) => s.key), ['A3']);
    assert.equal(slotsOfEntry(candidate, 'incline_press_dumbbell').length, 0);
    const item = candidate.changelog.find((c) => c.kind === 'SWAP');
    assert.deepEqual(item.reason, { code: 'USER_REQUEST', params: { reason: 'pain' } });
    covered(head, candidate);
  });

  test('a floor entry with no no-harsher candidate changes nothing: NO_ELIGIBLE_SWAP, and the harsher hammer curl is never swapped in', () => {
    const head = curlPlan({ db: FLOOR_DB });
    const candidate = runRecalc({ plan: head, db: FLOOR_DB, exposures: [], runAt: RUN_AT, requests: [{ kind: 'SWAP', slot: 'A3', reason: 'pain' }] });
    assert.deepEqual(candidate.plan.prescription, head.prescription);
    assert.equal(slotsOfEntry(candidate, 'hammer_curl_toy').length, 0);
    assert.equal(suggestions(candidate, 'NO_ELIGIBLE_SWAP').length, 1);
  });

  test('a target that trains another muscle is not no harsher: a pain request for a lower-stress exercise of another muscle changes nothing', () => {
    // Bicep Curl (Cable) (elbow 1, wrist 1) has no region above the bench's, but trains the biceps, not the chest.
    const head = benchPlan();
    const candidate = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, requests: [{ kind: 'SWAP', slot: 'A0', reason: 'pain', entryId: 'bicep_curl_cable' }] });
    assert.deepEqual(candidate.plan.prescription, head.prescription);
    assert.equal(suggestions(candidate, 'NO_ELIGIBLE_SWAP')[0].params.cause, 'harsher');
  });
});

// Sharp shoulder pain on the bench opens a PAIN whose SWAP is the toy incline press (no harsher); a later release rates
// the incline press wrist 2, above the bench's 1. The bench is the chest's only exercise, so DROP fails C7 (the chest at
// zero) and sharp pain's order SWAP, DROP, KEEP_REDUCED gives KEEP_REDUCED once SWAP is blocked.
describe('a stored PAIN\'s SWAP is checked again under the database as it is now (change 122, [PRO 2.16] step 9)', () => {
  const db = makeDatabase();
  const opened = runRecalc({ plan: benchPlan({ db }), db, exposures: [], runAt: RUN_AT, checkin: pain({ quality: 'sharp' }) });
  const offered = painOf(opened, BENCH);
  const head = commit(opened, { db });
  const LATER = '2026-11-26T09:00:00Z';
  const squatWorkout = [makeExposure({ id: 'w-squat', slot: 'A1', trackId: 'tr-D04AC939-1', at: '2026-11-25T17:00:00Z', sets: at(100, 8, 8, 8) })];
  const accept = { [offered.proposalId]: { action: 'accept', option: 'SWAP' } };
  const assertBlockedHarsher = (p) => {
    assert.equal(p.proposalId, offered.proposalId, 'the same proposal, under the same id');
    assert.equal(p.status, 'open');
    const swap = optionOf(p, 'SWAP');
    assert.equal(swap.validatorOk, false);
    assert.equal(swap.blockedBy, 'NO_ELIGIBLE_SWAP');
    // Stage 6 finding P1F-03 (D-071): a swap option carries the method the exercise gets when swapped in.
    assert.deepEqual(swap.effect, { entryId: 'incline_press_dumbbell', templateId: T('incline_press_dumbbell'), method: 'double', cause: 'harsher' });
    assert.equal(optionOf(p, 'DROP').blockedBy, 'C7');
    assert.equal(p.recommended, 'KEEP_REDUCED', 'the first passing option of SWAP, DROP, KEEP_REDUCED; never the harsher swap');
  };
  const assertHeld = (candidate) => {
    const track = candidate.plan.prescription.tracks[BENCH];
    assert.equal(track.state, 'PAIN_HOLD');
    assert.equal(track.pending, offered.proposalId, 'the track still points to its open PAIN');
    assert.ok(!(track.remediesTried ?? []).includes('SWAP'), 'no remedy was tried');
    assert.deepEqual(Object.values(candidate.plan.prescription.overlays).map((o) => o.kind), ['PAIN_REDUCTION'], 'the pain reduction stays');
    assert.equal(slotsOfEntry(candidate, 'incline_press_dumbbell').length, 0, 'the harsher incline press is not swapped in');
    assert.equal(slotsOfEntry(candidate, 'bench_press_barbell').length, 3, 'bench stays in every session');
  };

  test('the offer: SWAP is the incline press, recommended for sharp pain', () => {
    assert.equal(optionOf(offered, 'SWAP').effect.entryId, 'incline_press_dumbbell');
    assert.equal(optionOf(offered, 'SWAP').validatorOk, true);
    assert.equal(offered.recommended, 'SWAP');
  });

  test('a run with new workouts and no answer lists SWAP blocked (NO_ELIGIBLE_SWAP, cause harsher) and recommends KEEP_REDUCED; the stored proposal says the same', () => {
    const candidate = runRecalc({ plan: head, db: HARSHER_INCLINE_DB, exposures: squatWorkout, runAt: LATER });
    assertBlockedHarsher(painOf(candidate, BENCH));
    assertBlockedHarsher(candidate.plan.runtime.proposals[offered.proposalId]);
    assertHeld(candidate);
  });

  test('accepting SWAP applies nothing: the PAIN stays open under the same id with SWAP blocked, and the track stays held on it', () => {
    const candidate = runRecalc({ plan: head, db: HARSHER_INCLINE_DB, exposures: squatWorkout, runAt: LATER, decisions: accept });
    assertBlockedHarsher(painOf(candidate, BENCH));
    assertHeld(candidate);
    assert.deepEqual(suggestions(candidate, 'OPTION_BLOCKED').map((x) => x.params), [{ proposalId: offered.proposalId, option: 'SWAP', blockedBy: 'NO_ELIGIBLE_SWAP' }]);
    assert.ok(!candidate.changelog.some((c) => c.kind === 'SWAP'), 'no swap is logged');
    covered(head, candidate);
  });

  test('accepting SWAP the next run after it: the proposal is still open, so the answer is refused again, never applied', () => {
    const first = runRecalc({ plan: head, db: HARSHER_INCLINE_DB, exposures: squatWorkout, runAt: LATER, decisions: accept });
    const candidate = runRecalc({ plan: commit(first, { db: HARSHER_INCLINE_DB }), db: HARSHER_INCLINE_DB, exposures: [], runAt: '2026-11-27T09:00:00Z', decisions: accept });
    assertBlockedHarsher(painOf(candidate, BENCH));
    assertHeld(candidate);
  });

  test('without the validator (no catalog resolution) the no-harsher rule still holds: accepting SWAP applies nothing', () => {
    const input = recalcInput({ plan: head, db: HARSHER_INCLINE_DB, exposures: squatWorkout, runAt: LATER, decisions: accept });
    delete input.resolution;
    const candidate = api('recalculate')(input);
    assertBlockedHarsher(painOf(candidate, BENCH));
    assertHeld(candidate);
  });

  test('a run with nothing new lists the stored PAIN with SWAP blocked and KEEP_REDUCED recommended, and writes nothing', () => {
    const candidate = runRecalc({ plan: head, db: HARSHER_INCLINE_DB, exposures: [], runAt: LATER });
    assert.equal(candidate.kind, 'none');
    assertBlockedHarsher(painOf(candidate, BENCH));
    assert.deepEqual(candidate.plan, head, 'the head as it was, its stored proposal included');
  });

  // RC-1 (the missing-target case): a release that removes the SWAP's target leaves nothing to compare or swap in, so
  // the accepted SWAP is refused as a harsher one is ([PRO 2.16] step 9: not applied, open under the same id).
  test('a release that removes the SWAP target: accepting SWAP applies nothing, the PAIN stays open with SWAP blocked', () => {
    const full = makeDatabase();
    const list = [...full.entries.values()].filter((e) => e.id !== 'incline_press_dumbbell');
    const removed = {
      ...full, version: '1.1.0', hash: contentHash(list),
      entries: new Map(list.map((e) => [e.id, e])), byTemplate: new Map(list.map((e) => [e.hevy.templateId, e.id])),
    };
    const candidate = runRecalc({ plan: head, db: removed, exposures: squatWorkout, runAt: LATER, decisions: accept });
    const p = painOf(candidate, BENCH);
    assert.equal(p.proposalId, offered.proposalId);
    assert.equal(p.status, 'open');
    assert.equal(optionOf(p, 'SWAP').validatorOk, false);
    assert.equal(optionOf(p, 'SWAP').blockedBy, 'NO_ELIGIBLE_SWAP');
    assert.equal(p.recommended, 'KEEP_REDUCED', 'DROP fails C7, so sharp pain\'s order gives KEEP_REDUCED');
    assertHeld(candidate);
    assert.ok(!candidate.changelog.some((c) => c.kind === 'SWAP'), 'no swap is logged');
  });

  test('under the database it was offered with, accepting SWAP swaps the incline press in and closes the PAIN', () => {
    const candidate = runRecalc({ plan: head, db, exposures: squatWorkout, runAt: LATER, decisions: accept });
    assert.equal(slotsOfEntry(candidate, 'incline_press_dumbbell').length, 3);
    assert.equal(slotsOfEntry(candidate, 'bench_press_barbell').length, 0);
    assert.equal(painOf(candidate, BENCH).status, 'accepted');
    assert.equal(candidate.plan.runtime.proposals[offered.proposalId], undefined, 'an accepted proposal leaves the store');
    covered(head, candidate);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Change 134

// A Nordic-curl-like entry (reps_only leg curl, hamstrings) built from the toy crunch: its hypertrophy default sits
// below the isolation category's 10-15.
function legCurl({ id = 'nordic_curl_toy', templateId = '108D7A14', repRange = [5, 8], repsCap = 10 } = {}) {
  const base = toyEntry('crunch');
  return {
    ...base,
    id,
    name: 'Nordic Curl (toy)',
    hevy: { ...base.hevy, templateId, title: 'Nordic Hamstrings Curl' },
    muscles: { primary: ['hamstrings'], secondary: [], emphasis: [] },
    movementPattern: 'knee_flexion',
    tags: [],
    repsCap,
    swaps: [{ entryId: 'romanian_deadlift_barbell', reasons: ['easier'] }],
    coaching: { ...base.coaching, defaults: { ...base.coaching.defaults, hypertrophy: { repRange, rir: [1, 2], restSec: 90 } } },
  };
}

// Bench, squat and Romanian deadlift, then Glute Bridge 3 x 10-15, in sessions A, B and C: the bridge keeps each
// session's hip anchor when A's deadlift is swapped for a leg curl ([GEN 2.4]).
function hingePlan({ db }) {
  const tracks = [
    benchTrack(), squatTrack(), rdlTrack(),
    makeTrack({ templateId: T('glute_bridge'), entryId: 'glute_bridge', templateType: 'reps_only', grid: null, range: [10, 15], shownTop: 15, repsCap: 15, load: null, target: 10, slots: ['A3', 'B3', 'C3'], role: 'accessory', lastExposureAt: LAST }),
  ];
  const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
    slot(`${k}0`, 'bench_press_barbell'), slot(`${k}1`, 'squat_barbell'), slot(`${k}2`, 'romanian_deadlift_barbell'),
    slot(`${k}3`, 'glute_bridge', { templateType: 'reps_only', restSeconds: 90 }),
  ]));
  return makePlan({ tracks, sessions, db, ...SCHEDULE });
}

describe('a swap-in\'s range on a double track (DESIGN.md 8.1 change 134, [GEN 2.7], [PRO 2.22] step 6)', () => {
  const swapIn = (entry) => {
    const db = makeDatabase({}, [entry]);
    const head = hingePlan({ db });
    const candidate = runRecalc({ plan: head, db, exposures: [], runAt: RUN_AT, requests: [{ kind: 'SWAP', slot: 'A2', reason: 'dislike', entryId: entry.id }] });
    return { head, candidate, track: trackOfEntry(candidate, entry.id) };
  };

  test('a default below the category (5-8 against 10-15): the base range is the entry\'s 5-8, shown 5-10 up to repsCap 10', () => {
    const { head, candidate, track } = swapIn(legCurl());
    assert.equal(track.method, 'double');
    assert.deepEqual(track.base.repRange, [5, 8]);
    assert.deepEqual(track.rx.repRange, [5, 10], 'a reps_only track shows [lo, cap]');
    assert.equal(track.rx.target, 5);
    covered(head, candidate);
  });

  test('with repsCap 8 the Nordic curl reads 5-8, not a fixed 10 (B4-HIP-M7-01)', () => {
    const { track } = swapIn(legCurl({ repsCap: 8 }));
    assert.deepEqual(track.base.repRange, [5, 8]);
    assert.deepEqual(track.rx.repRange, [5, 8]);
  });

  test('a default that meets the category at one end (6-10 against 10-15, the glute-ham raise): the base range is 6-10, shown 6-12 at repsCap 12', () => {
    const { track } = swapIn(legCurl({ id: 'glute_ham_raise_toy', templateId: '0B1B4D2E', repRange: [6, 10], repsCap: 12 }));
    assert.deepEqual(track.base.repRange, [6, 10]);
    assert.deepEqual(track.rx.repRange, [6, 12]);
  });

  test('a default that overlaps in two or more counts still narrows to the overlap (8-12 against 10-15: 10-12)', () => {
    const { track } = swapIn(legCurl({ repRange: [8, 12], repsCap: 15 }));
    assert.deepEqual(track.base.repRange, [10, 12]);
  });

  test('the harness rules are data/rules.json, whose isolation range the cases above assume', () => {
    assert.deepEqual(R.get('rx.doubleIsolation').reps, [10, 15]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Change 125

// Crunch (Weighted) built from the toy crunch: bodyweight_weighted, requiring the floor and plates or dumbbells (the
// shipped entry's requires).
function weightedCrunch() {
  const base = toyEntry('crunch');
  return {
    ...base,
    id: 'weighted_crunch_toy',
    name: 'Crunch (Weighted) (toy)',
    hevy: { ...base.hevy, templateId: 'D928C232', title: 'Crunch (Weighted)', type: 'bodyweight_weighted' },
    equipment: { class: 'bodyweight', requires: [['floor'], ['weight_plates', 'dumbbells']], loadClass: null },
    bodyweightFraction: 0.33,
    smallestStep: { kg: 1.25, lb: 2.5, basis: 'The smallest plate added on the chest.' },
    swaps: [{ entryId: 'crunch', reasons: ['easier'] }],
  };
}

// A home gym with dumbbells (and plates when `plates`), the dumbbell answer 2-30 kg and no added_load answer unless given.
const homeGym = ({ plates = false, addedLoad = null } = {}) => ({
  equipment: {
    ...makeProfile().equipment, location: 'home_gym', items: ['dumbbells', ...(plates ? ['weight_plates'] : [])],
    grids: { dumbbell: clone(GRID_ANSWERS.dumbbell), ...(addedLoad ? { added_load: addedLoad } : {}) },
  },
});

const STEP_GRID = { kind: 'linear', unit: 'kg', base: 0, step: 125, max: null };
const DUMBBELLS_WITH_ZERO = { kind: 'list', unit: 'kg', loads: [0, ...GRID.DB.loads] };

// Crunch (or a weighted crunch at 3.75 kg on the plate steps) in A0, B0 and C0 and Lateral Raise (Dumbbell) in A1, B1
// and C1, for a home gym.
function homePlan({ db, profile, weighted = false, pounds = false }) {
  const crunch = weighted
    ? makeTrack({ templateId: 'D928C232', entryId: 'weighted_crunch_toy', templateType: 'bodyweight_weighted', grid: STEP_GRID, range: [12, 20], repsCap: 30, load: 375, target: 12, slots: ['A0', 'B0', 'C0'], role: 'accessory', lastExposureAt: LAST, bodyweight: 8000 })
    : makeTrack({ templateId: T('crunch'), entryId: 'crunch', templateType: 'reps_only', grid: null, range: [12, 20], shownTop: 30, repsCap: 30, load: null, target: 12, slots: ['A0', 'B0', 'C0'], role: 'accessory', lastExposureAt: LAST });
  const tracks = [
    crunch,
    makeTrack({
      templateId: T('lateral_raise_dumbbell'), entryId: 'lateral_raise_dumbbell', range: [10, 15], effort: [0, 2], repsCap: 30, target: 12, slots: ['A1', 'B1', 'C1'],
      role: 'accessory', lastExposureAt: LAST, ...(pounds ? { unit: 'lb', grid: GRID.LBDB, load: 1500, shownTop: 24 } : { grid: GRID.DB, load: 800, shownTop: 20 }),
    }),
  ];
  const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
    weighted
      ? makeSlot({ key: `${k}0`, entryId: 'weighted_crunch_toy', templateId: 'D928C232', templateType: 'bodyweight_weighted', restSeconds: 60 })
      : slot(`${k}0`, 'crunch', { templateType: 'reps_only', restSeconds: 60 }),
    slot(`${k}1`, 'lateral_raise_dumbbell', { restSeconds: 90 }),
  ]));
  return makePlan({ tracks, sessions, db, profile, ...SCHEDULE });
}

describe('an added load is gridded by what the lifter can hold (DESIGN.md 8.1 change 125, 4.7 gridFor, [STR J3])', () => {
  const db = makeDatabase({}, [weightedCrunch()]);
  const swapIn = (profile, pounds = false) => {
    const candidate = runRecalc({
      plan: homePlan({ db, profile, pounds }), db, exposures: [], runAt: RUN_AT, requests: [{ kind: 'SWAP', slot: 'A0', reason: 'dislike', entryId: 'weighted_crunch_toy' }],
    });
    return trackOfEntry(candidate, 'weighted_crunch_toy');
  };

  test('dumbbells and no plates: the new track holds a dumbbell, the dumbbell grid with 0 first, never a 1.25 kg step', () => {
    const track = swapIn(homeGym());
    assert.equal(track.unit, 'kg');
    assert.deepEqual(track.grid, DUMBBELLS_WITH_ZERO);
  });

  test('with plates: the default added-load step grid (min 0, step 1.25 kg)', () => {
    assert.deepEqual(swapIn(homeGym({ plates: true })).grid, STEP_GRID);
  });

  test('an added_load answer wins over the kit', () => {
    assert.deepEqual(swapIn(homeGym({ addedLoad: clone(GRID_ANSWERS.added_load) })).grid, GRID.BELT);
  });

  test('a pounds dumbbell answer gives a held dumbbell its unit ([STR J2], DESIGN.md 8.4): the new track is in lb on the pounds list with 0 first', () => {
    const profile = homeGym();
    profile.equipment.grids = { dumbbell: { unit: 'lb', values: GRID.LBDB.loads.map((c) => c / 100) } };
    const track = swapIn(profile, true);
    assert.equal(track.unit, 'lb', 'the account unit is kg; the dumbbell answer\'s unit decides');
    assert.deepEqual(track.grid, { kind: 'list', unit: 'lb', loads: [0, ...GRID.LBDB.loads] });
  });

  test('the re-fit after the plates are lost: the weighted crunch moves onto the dumbbell grid, its 3.75 kg put back easier to 2 kg', () => {
    const head = homePlan({ db, profile: homeGym({ plates: true }), weighted: true });
    const candidate = runRecalc({ plan: head, db, exposures: [], runAt: RUN_AT, profileChanges: homeGym() });
    const track = trackOfEntry(candidate, 'weighted_crunch_toy');
    assert.deepEqual(track.grid, DUMBBELLS_WITH_ZERO);
    assert.equal(track.rx.load, 200);
    assert.ok(candidate.changelog.some((c) => c.kind === 'REFIT'), 'a REFIT item explains it');
    covered(head, candidate);
  });

  test('a re-fit for an equipment change that keeps the plates keeps the step grid and the load', () => {
    const profile = homeGym({ plates: true });
    const head = homePlan({ db, profile, weighted: true });
    const equipment = { ...profile.equipment, items: ['dumbbells', 'weight_plates', 'kettlebells'] };
    const candidate = runRecalc({ plan: head, db, exposures: [], runAt: RUN_AT, profileChanges: { equipment } });
    const track = trackOfEntry(candidate, 'weighted_crunch_toy');
    assert.deepEqual(track.grid, STEP_GRID);
    assert.equal(track.rx.load, 375);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Stage 6 findings p2-intermediate N1, p1-beginner N-4, p3-advanced P3-11 and p4-pounds P4-02 ([PRO 2.12] options).
//   N1: an accepted SWAP_VARIATION replaces the exercise in every session that holds its track, so a candidate is
//   offered only when none of those sessions holds it already, and the target is checked again when it is priced or
//   accepted (NO_ELIGIBLE_SWAP, cause `in_session`). On a strength main lift (top-set or linear) a same-stimulus
//   candidate that keeps the method comes first.
//   N-4: "finer" compares the load step both sides move: a pair of dumbbells steps twice its per-hand step, so a 2.5 kg
//   dumbbell step is no finer than a 5 kg stack plate.
//   P3-11, P4-02: PROGRESS_BEYOND without a harder swap offers a same-stimulus exercise whose load can pass the
//   ceiling (`direction: 'loaded'`): a loaded one for a reps-only track, one of another load class for a loaded track.

const SQUAT = 'tr-D04AC939-1';
const STALL_DATES = ['2026-11-02', '2026-11-09', '2026-11-16'];
const STALL_RUN = '2026-11-17T09:00:00Z';
const STALL_SEEN = '2026-10-29T17:00:00Z';
const stallOf = (candidate, trackId) => candidate.proposals.find((p) => p.kind === 'STALL' && p.scope?.trackId === trackId);
// The squat's two same-stimulus swaps: Goblet Squat first, then Leg Press.
const SQUAT_SWAPS_DB = makeDatabase({
  squat_barbell: {
    swaps: [
      { entryId: 'goblet_squat', reasons: ['same_stimulus_other_equipment', 'joint_friendlier', 'easier'] },
      { entryId: 'leg_press', reasons: ['same_stimulus_other_equipment', 'joint_friendlier'] },
    ],
  },
});

// Sessions A and B share Bench Press (Barbell), Squat (Barbell) 3 x 6-10 at 100 kg (target 8, block best 8, 7, 6) and
// Seated Cable Row; with `gobletInB`, B also holds Goblet Squat 3 x 8-12 at 20 kg on its own track. One stalled track of
// three or four stays under signals.stalledShareForEasyWeek (0.4), so no plan easy week holds the STALL back. `squat`
// overrides the squat track, `squatSlot` its slots, `profile` the profile.
function sharedSquatPlan({ db = SQUAT_SWAPS_DB, gobletInB = true, squat = {}, squatSlot = {}, profile = {}, runtime = {} } = {}) {
  const tracks = [
    makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], load: 8000, target: 10, slots: ['A0', 'B0'], lastExposureAt: STALL_SEEN }),
    makeTrack({
      templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], load: 10000, target: 8, slots: ['A1', 'B1'],
      blockBest: { load: 10000, sum: 21 }, lastExposureAt: STALL_SEEN, ...squat,
    }),
    makeTrack({ templateId: '0393F233', entryId: 'cable_row_v', grid: GRID.STACK, range: [8, 12], load: 5000, target: 10, slots: ['A2', 'B2'], role: 'accessory', lastExposureAt: STALL_SEEN }),
    ...(gobletInB ? [makeTrack({ templateId: T('goblet_squat'), entryId: 'goblet_squat', grid: GRID.DB, range: [8, 12], load: 2000, target: 10, slots: ['B3'], role: 'accessory', lastExposureAt: STALL_SEEN })] : []),
  ];
  const sessions = ['A', 'B'].map((k) => makeSession(k, [
    slot(`${k}0`, 'bench_press_barbell'), slot(`${k}1`, 'squat_barbell', squatSlot), slot(`${k}2`, 'cable_row_v'),
    ...(gobletInB && k === 'B' ? [slot('B3', 'goblet_squat')] : []),
  ]));
  return makePlan({
    tracks, sessions, db, profile, planState: { lastEasyWeekEnd: '2026-10-20T09:00:00Z' },
    runtime: { activeFrom: '2026-10-01T10:00:00Z', ...runtime }, header: { createdAt: '2026-11-01T09:00:00Z' },
  });
}
const entriesIn = (candidate, key) => candidate.plan.prescription.sessions.find((x) => x.key === key).slots.map((x) => x.entryId);
// Three squat sessions in A with no progress on the block best (8, 7, 6 at 100 kg each time): a NO_PROGRESS stall.
const squatStreak = () => STALL_DATES.map((d, i) => makeExposure({ id: `w-sq${i}`, slot: 'A1', trackId: SQUAT, at: `${d}T17:00:00Z`, sets: at(100, 8, 7, 6) }));

describe('a track-wide swap never brings an exercise a session of the track already holds (Stage 6 finding p2-intermediate N1)', () => {
  test('the squat in A and B stalls; B holds Goblet Squat, so STALL\'s SWAP_VARIATION is Leg Press, never the goblet squat', () => {
    const candidate = runRecalc({ plan: sharedSquatPlan(), db: SQUAT_SWAPS_DB, exposures: squatStreak(), runAt: STALL_RUN });
    const p = stallOf(candidate, SQUAT);
    assert.ok(p, `a STALL on the squat (proposals: ${candidate.proposals.map((x) => x.kind).join(', ') || 'none'})`);
    assert.equal(optionOf(p, 'SWAP_VARIATION').effect.entryId, 'leg_press');
  });

  test('accepted: Leg Press takes the squat\'s place in A and B, and B holds Goblet Squat once', () => {
    const offer = stallOf(runRecalc({ plan: sharedSquatPlan(), db: SQUAT_SWAPS_DB, exposures: squatStreak(), runAt: STALL_RUN }), SQUAT);
    const head = sharedSquatPlan();
    const candidate = runRecalc({
      plan: head, db: SQUAT_SWAPS_DB, exposures: squatStreak(), runAt: STALL_RUN, decisions: { [offer.proposalId]: { action: 'accept', option: 'SWAP_VARIATION' } },
    });
    assert.deepEqual([entriesIn(candidate, 'A').filter((id) => id === 'leg_press').length, entriesIn(candidate, 'B').filter((id) => id === 'leg_press').length], [1, 1]);
    assert.equal(slotsOfEntry(candidate, 'squat_barbell').length, 0);
    assert.equal(slotsOfEntry(candidate, 'goblet_squat').length, 1);
    for (const session of candidate.plan.prescription.sessions) {
      const ids = session.slots.map((s) => s.entryId);
      assert.equal(new Set(ids).size, ids.length, `session ${session.key} holds no exercise twice`);
    }
    covered(head, candidate);
  });

  test('without the goblet squat in B the first same-stimulus swap, Goblet Squat, is offered', () => {
    const p = stallOf(runRecalc({ plan: sharedSquatPlan({ gobletInB: false }), db: SQUAT_SWAPS_DB, exposures: squatStreak(), runAt: STALL_RUN }), SQUAT);
    assert.equal(optionOf(p, 'SWAP_VARIATION').effect.entryId, 'goblet_squat');
  });

  test('a stored offer whose target a session of the track now holds is not applied: NO_ELIGIBLE_SWAP, cause in_session', () => {
    const offer = stallOf(runRecalc({ plan: sharedSquatPlan({ gobletInB: false }), db: SQUAT_SWAPS_DB, exposures: squatStreak(), runAt: STALL_RUN }), SQUAT);
    assert.equal(optionOf(offer, 'SWAP_VARIATION').effect.entryId, 'goblet_squat');
    const head = sharedSquatPlan({ squat: { state: 'STALLED', pending: offer.proposalId }, runtime: { proposals: { [offer.proposalId]: offer } } });
    const candidate = runRecalc({
      plan: head, db: SQUAT_SWAPS_DB, exposures: [], runAt: '2026-11-18T09:00:00Z', decisions: { [offer.proposalId]: { action: 'accept', option: 'SWAP_VARIATION' } },
    });
    assert.equal(slotsOfEntry(candidate, 'goblet_squat').length, 1, 'B keeps its own goblet squat only');
    assert.deepEqual(slotsOfEntry(candidate, 'squat_barbell').map((s) => s.key).sort(), ['A1', 'B1'], 'the squat stays');
    const blocked = suggestions(candidate, 'OPTION_BLOCKED').find((x) => x.params.proposalId === offer.proposalId);
    assert.equal(blocked?.params.blockedBy, 'NO_ELIGIBLE_SWAP');
    const open = candidate.plan.runtime.proposals[offer.proposalId];
    assert.equal(open?.status, 'open', 'the proposal stays open');
    assert.deepEqual([optionOf(open, 'SWAP_VARIATION').validatorOk, optionOf(open, 'SWAP_VARIATION').effect.cause], [false, 'in_session']);
  });
});

// A Smith-machine squat built from the toy squat: a main lift of the same pattern on other equipment.
function smithSquat() {
  const base = toyEntry('squat_barbell');
  return {
    ...base, id: 'smith_squat_toy', name: 'Squat (Smith Machine) (toy)', hevy: { ...base.hevy, templateId: '6E4B3D1A', title: 'Squat (Smith Machine)' },
    equipment: { class: 'smith', requires: [['smith_machine']], loadClass: null }, swaps: [],
  };
}
const SMITH_DB = makeDatabase({
  squat_barbell: {
    swaps: [
      { entryId: 'goblet_squat', reasons: ['same_stimulus_other_equipment', 'joint_friendlier', 'easier'] },
      { entryId: 'smith_squat_toy', reasons: ['same_stimulus_other_equipment', 'easier'] },
    ],
  },
}, [smithSquat()]);

describe('a strength main lift\'s swap keeps the main lift (Stage 6 finding p2-intermediate N1)', () => {
  const topSquat = {
    method: 'top_backoff', range: [3, 5], target: 4, sets: 4, topSet: { repRange: [3, 5], target: 4 }, backoff: { sets: 3, repRange: [5, 6], load: 9250 },
    blockBest: { load: 10000, sum: 15 },
  };
  const topStreak = () => STALL_DATES.map((d, i) => makeExposure({ id: `w-sq${i}`, slot: 'A1', trackId: SQUAT, at: `${d}T17:00:00Z`, sets: at(100, 4, 4, 4, 3) }));

  test('a top-set squat: the same-stimulus swap is the Smith-machine squat, which keeps the top set, before the goblet squat', () => {
    const plan = sharedSquatPlan({
      db: SMITH_DB, gobletInB: false, squat: topSquat, squatSlot: { scheme: 'top_backoff', restSeconds: 180 }, profile: { goals: ['strength'] },
    });
    const p = stallOf(runRecalc({ plan, db: SMITH_DB, exposures: topStreak(), runAt: STALL_RUN }), SQUAT);
    assert.ok(p, 'a STALL on the top-set squat');
    assert.equal(optionOf(p, 'SWAP_VARIATION').effect.entryId, 'smith_squat_toy');
  });

  test('a double-progression squat keeps the database order: the goblet squat', () => {
    const p = stallOf(runRecalc({ plan: sharedSquatPlan({ db: SMITH_DB, gobletInB: false }), db: SMITH_DB, exposures: squatStreak(), runAt: STALL_RUN }), SQUAT);
    assert.equal(optionOf(p, 'SWAP_VARIATION').effect.entryId, 'goblet_squat');
  });
});

// One exercise in sessions A and B beside the bench and the cable row (`track` is its track, slots A1 and B1), for a
// proposal at the top of its range; `slotSpec` overrides its slots' fields.
function onePlan({ db, track, entryId, slotSpec = {} }) {
  const tracks = [
    makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], load: 8000, target: 10, slots: ['A0', 'B0'], lastExposureAt: STALL_SEEN }),
    makeTrack({ ...track, slots: ['A1', 'B1'], lastExposureAt: STALL_SEEN }),
    makeTrack({ templateId: '0393F233', entryId: 'cable_row_v', grid: GRID.STACK, range: [8, 12], load: 5000, target: 10, slots: ['A2', 'B2'], role: 'accessory', lastExposureAt: STALL_SEEN }),
  ];
  const sessions = ['A', 'B'].map((k) => makeSession(k, [slot(`${k}0`, 'bench_press_barbell'), slot(`${k}1`, entryId, slotSpec), slot(`${k}2`, 'cable_row_v')]));
  return makePlan({
    tracks, sessions, db, planState: { lastEasyWeekEnd: '2026-10-20T09:00:00Z' }, runtime: { activeFrom: '2026-10-01T10:00:00Z' }, header: { createdAt: '2026-11-01T09:00:00Z' },
  });
}
const proposalFor = (candidate, kind, trackId) => candidate.proposals.find((p) => p.kind === kind && p.scope?.trackId === trackId);

describe('"finer" compares the load step both sides move (Stage 6 finding p1-beginner N-4)', () => {
  // Chest Press (Machine) at 15 kg on the 5 kg stack, every set at 15 (top(15 kg) = ceil((2000 x 41 - 1500 x 31) /
  // 1500) = 24 > the cap 15: JUMP_TOO_LARGE, a COARSE_STEP). Its same-stimulus swap is Incline Bench Press (Dumbbell),
  // 2.5 kg per dumbbell: a pair steps 5 kg, as the stack does (15 to 20 kg is +33 %, and so is 7.5 to 10 kg per hand).
  const PRESS = 'tr-7EB3F7C3-1';
  const press = { templateId: '7EB3F7C3', entryId: 'chest_press_machine', grid: GRID.STACK, range: [8, 12], shownTop: 15, load: 1500, target: 15, role: 'accessory' };
  const topped = () => STALL_DATES.slice(1).map((d, i) => makeExposure({ id: `w-cp${i}`, slot: 'A1', trackId: PRESS, at: `${d}T17:00:00Z`, sets: at(15, 15, 15, 15) }));
  const coarse = (db) => proposalFor(runRecalc({ plan: onePlan({ db, track: press, entryId: 'chest_press_machine' }), db, exposures: topped(), runAt: STALL_RUN }), 'COARSE_STEP', PRESS);

  test('a pair of 2.5 kg dumbbells is no finer than a 5 kg stack plate: SWAP_VARIATION is blocked NO_ELIGIBLE_SWAP', () => {
    const p = coarse(makeDatabase());
    assert.ok(p, 'a COARSE_STEP on the chest press');
    const swap = optionOf(p, 'SWAP_VARIATION');
    assert.deepEqual([swap.validatorOk, swap.blockedBy, swap.effect.direction], [false, 'NO_ELIGIBLE_SWAP', 'finer']);
    assert.notEqual(p.recommended, 'SWAP_VARIATION');
  });

  test('1 kg steps per dumbbell (a pair steps 2 kg) are finer than the 5 kg plate: the incline press is offered', () => {
    const db = makeDatabase({ incline_press_dumbbell: { smallestStep: { ...toyEntry('incline_press_dumbbell').smallestStep, kg: 1 } } });
    const swap = optionOf(coarse(db), 'SWAP_VARIATION');
    assert.deepEqual([swap.effect.entryId, swap.effect.direction], ['incline_press_dumbbell', 'finer']);
  });

  // Stage 6 finding p1-beginner N-7: an entry prescribed per stack on two stacks (smallestStep.stacks 2, as the cable
  // lateral raise and the cable reverse fly; implements stays 1) moves its 5 kg step on both, 10 kg in all, so the pair of
  // 2.5 kg dumbbells (5 kg) is finer, and the swap is offered.
  test('a 5 kg step per stack on two stacks (10 kg both sides) against a pair of 2.5 kg dumbbells (5 kg): the incline press is finer and offered (N-7)', () => {
    const db = makeDatabase({ chest_press_machine: { smallestStep: { ...toyEntry('chest_press_machine').smallestStep, stacks: 2 } } });
    const swap = optionOf(coarse(db), 'SWAP_VARIATION');
    assert.deepEqual([swap.validatorOk, swap.effect.entryId, swap.effect.direction], [true, 'incline_press_dumbbell', 'finer']);
  });
});

describe('PROGRESS_BEYOND offers a same-stimulus exercise that can pass the ceiling when no harder one exists (Stage 6 findings P3-11, P4-02)', () => {
  // Push Up (reps only, repsCap 15) at 15 on every set: PROGRESS_BEYOND (NO_HEAVIER_LOAD). It has no harder swap; its
  // same-stimulus swap Chest Press (Machine) carries a load.
  const PUSH = `tr-${T('push_up')}-1`;
  const push = { templateId: T('push_up'), entryId: 'push_up', templateType: 'reps_only', grid: null, range: [8, 15], load: null, target: 15, role: 'accessory' };
  const pushTop = () => STALL_DATES.slice(1).map((d, i) => makeExposure({ id: `w-pu${i}`, slot: 'A1', trackId: PUSH, at: `${d}T17:00:00Z`, sets: at(null, 15, 15, 15) }));
  // Incline Bench Press (Dumbbell) at 30 kg, the heaviest dumbbell of the list, every set at 15: no heavier load. Its
  // swap Chest Press (Machine) is another load class (a stack), with a heaviest load of its own.
  const INCLINE = 'tr-07B38369-1';
  const incline = { templateId: '07B38369', entryId: 'incline_press_dumbbell', grid: GRID.DB, range: [8, 12], shownTop: 15, load: 3000, target: 15, role: 'accessory' };
  const inclineTop = () => STALL_DATES.slice(1).map((d, i) => makeExposure({ id: `w-ip${i}`, slot: 'A1', trackId: INCLINE, at: `${d}T17:00:00Z`, sets: at(30, 15, 15, 15) }));

  test('a reps-only track at its cap: SWAP_VARIATION is the loaded Chest Press (Machine), direction loaded, and passes', () => {
    const db = makeDatabase();
    const p = proposalFor(runRecalc({ plan: onePlan({ db, track: push, entryId: 'push_up', slotSpec: { templateType: 'reps_only' } }), db, exposures: pushTop(), runAt: STALL_RUN }), 'PROGRESS_BEYOND', PUSH);
    assert.ok(p, 'a PROGRESS_BEYOND on the push-up');
    const swap = optionOf(p, 'SWAP_VARIATION');
    assert.deepEqual([swap.effect.direction, swap.effect.entryId, swap.validatorOk], ['loaded', 'chest_press_machine', true]);
    assert.equal(p.recommended, 'SWAP_VARIATION');
  });

  test('a dumbbell at the heaviest dumbbell: SWAP_VARIATION is the machine press, another load class', () => {
    const db = makeDatabase();
    const p = proposalFor(runRecalc({ plan: onePlan({ db, track: incline, entryId: 'incline_press_dumbbell' }), db, exposures: inclineTop(), runAt: STALL_RUN }), 'PROGRESS_BEYOND', INCLINE);
    assert.ok(p, 'a PROGRESS_BEYOND on the incline press');
    const swap = optionOf(p, 'SWAP_VARIATION');
    assert.deepEqual([swap.effect.direction, swap.effect.entryId], ['loaded', 'chest_press_machine']);
  });

  test('a harder swap still comes first: with Push Up tagging the machine press harder, the direction is harder', () => {
    const db = makeDatabase({ push_up: { swaps: [{ entryId: 'chest_press_machine', reasons: ['same_stimulus_other_equipment', 'harder'] }] } });
    const p = proposalFor(runRecalc({ plan: onePlan({ db, track: push, entryId: 'push_up', slotSpec: { templateType: 'reps_only' } }), db, exposures: pushTop(), runAt: STALL_RUN }), 'PROGRESS_BEYOND', PUSH);
    assert.deepEqual([optionOf(p, 'SWAP_VARIATION').effect.direction, optionOf(p, 'SWAP_VARIATION').effect.entryId], ['harder', 'chest_press_machine']);
  });

  // Stage 6 finding P4F-04: the same incline press at 30 kg with a target of 8 (the floor its step up to 30 kg set)
  // reaches 15 on every set: the candidate keeps 30 kg, its target becomes 15 and a REPS_UP item tells it, so the local
  // plan's "Target reps" is what the lifter does at the heaviest dumbbell, never the 8 it showed before.
  test('the heaviest dumbbell reached at 15 with a target of 8: the candidate\'s target is 15, told as REPS_UP (P4F-04)', () => {
    const db = makeDatabase();
    const head = onePlan({ db, track: { ...incline, target: 8 }, entryId: 'incline_press_dumbbell' });
    const candidate = runRecalc({ plan: head, db, exposures: inclineTop(), runAt: STALL_RUN });
    const after = candidate.plan.prescription.tracks[INCLINE];
    assert.deepEqual([after.rx.load, after.rx.target, after.rx.repRange], [3000, 15, [8, 15]]);
    const item = candidate.changelog.find((c) => c.kind === 'REPS_UP' && c.scope?.trackId === INCLINE);
    assert.deepEqual([item?.from.target, item?.to.target, item?.reason.code], [8, 15, 'ALL_SETS_AT_TOP']);
    assert.ok(proposalFor(candidate, 'PROGRESS_BEYOND', INCLINE), 'the ceiling proposal opens as before');
    covered(head, candidate);
  });

  // Stage 6 finding p4-pounds/coach/P4-02 (D-055: never name an option the planner may not have): with no swap past the
  // ceiling and the set count at sets.max (5), nothing passes, and the recommendation names a blocked option, the sign
  // ([PRO 2.12]) that no option is suggested: the skill and the plan file say "Not now", never "suggested: swap".
  test('nothing passes (no swap past the ceiling, 5 sets already): the recommended option is a blocked one, so none is suggested (P4-02)', () => {
    const db = makeDatabase({ chest_press_machine: { equipment: { class: 'dumbbell', requires: [['dumbbells']], loadClass: null } } });
    const p = proposalFor(runRecalc({ plan: onePlan({ db, track: { ...incline, sets: 5 }, entryId: 'incline_press_dumbbell' }), db, exposures: inclineTop().map((x) => ({ ...x, sets: at(30, 15, 15, 15, 15, 15) })), runAt: STALL_RUN }), 'PROGRESS_BEYOND', INCLINE);
    assert.deepEqual(p.options.map((o) => [o.id, o.validatorOk, o.blockedBy]), [['SWAP_VARIATION', false, 'NO_ELIGIBLE_SWAP'], ['SET_COUNT', false, 'SETS_MAX']]);
    assert.equal(p.options.find((o) => o.id === p.recommended).validatorOk, false);
  });

  // Stage 6 finding p4-pounds/coach/P4-02 (a lever within the equipment): Goblet Squat on a linear track, 3 x 8 at 30 kg,
  // the heaviest dumbbell of the list, done twice. A linear track holds its 8 reps there for good; switching it to the
  // double progression keeps the exercise and the load and lets the reps rise to the rep cap ([PRO 2.2]: at the heaviest
  // load the top of the range is the cap, 15). With no swap past the ceiling, that is the option recommended, before one
  // more set.
  const GOBLET = `tr-${T('goblet_squat')}-1`;
  const goblet = { templateId: T('goblet_squat'), entryId: 'goblet_squat', method: 'linear', grid: GRID.DB, range: [8, 8], load: 3000, target: 8, role: 'main' };
  const gobletDone = () => STALL_DATES.slice(1).map((d, i) => makeExposure({ id: `w-gs${i}`, slot: 'A1', trackId: GOBLET, at: `${d}T17:00:00Z`, sets: at(30, 8, 8, 8) }));
  const NO_GOBLET_SWAPS = makeDatabase({ goblet_squat: { swaps: [] } });

  test('a linear track at the heaviest dumbbell offers SWITCH_TO_DOUBLE, reps up to the cap at the same load, and recommends it when no swap passes (P4-02)', () => {
    const db = NO_GOBLET_SWAPS;
    const p = proposalFor(runRecalc({ plan: onePlan({ db, track: goblet, entryId: 'goblet_squat', slotSpec: { scheme: 'linear' } }), db, exposures: gobletDone(), runAt: STALL_RUN }), 'PROGRESS_BEYOND', GOBLET);
    assert.ok(p, 'a PROGRESS_BEYOND on the goblet squat');
    assert.deepEqual(p.options.map((o) => [o.id, o.validatorOk]), [['SWAP_VARIATION', false], ['SWITCH_TO_DOUBLE', true], ['SET_COUNT', true]]);
    assert.deepEqual(optionOf(p, 'SWITCH_TO_DOUBLE').effect, { method: 'double', repRange: [8, 15], baseRange: [8, 12], load: 3000, target: 8 });
    assert.equal(p.recommended, 'SWITCH_TO_DOUBLE');
  });

  test('accepted, the goblet squat stays at 30 kg on the double progression, its reps free to rise to 15 (P4-02)', () => {
    const db = NO_GOBLET_SWAPS;
    const head = onePlan({ db, track: goblet, entryId: 'goblet_squat', slotSpec: { scheme: 'linear' } });
    const p = proposalFor(runRecalc({ plan: head, db, exposures: gobletDone(), runAt: STALL_RUN }), 'PROGRESS_BEYOND', GOBLET);
    const candidate = runRecalc({ plan: head, db, exposures: gobletDone(), runAt: STALL_RUN, decisions: { [p.proposalId]: { action: 'accept', option: 'SWITCH_TO_DOUBLE' } } });
    const after = candidate.plan.prescription.tracks[GOBLET];
    assert.deepEqual([after.method, after.rx.load, after.rx.repRange, after.base.repRange, after.rx.target], ['double', 3000, [8, 15], [8, 12], 8]);
    assert.ok(candidate.changelog.some((c) => c.kind === 'METHOD_SWITCH' && c.scope?.trackId === GOBLET), 'a METHOD_SWITCH item tells it');
    for (const s of candidate.plan.prescription.sessions) for (const x of s.slots) if (x.trackId === GOBLET) assert.equal(x.scheme, 'double');
    covered(head, candidate);
  });

  test('a double track at the heaviest load already climbs to the cap, so it gets no SWITCH_TO_DOUBLE', () => {
    const db = makeDatabase();
    const p = proposalFor(runRecalc({ plan: onePlan({ db, track: incline, entryId: 'incline_press_dumbbell' }), db, exposures: inclineTop(), runAt: STALL_RUN }), 'PROGRESS_BEYOND', INCLINE);
    assert.equal(optionOf(p, 'SWITCH_TO_DOUBLE'), undefined);
  });

  test('a same-stimulus swap of the same load class cannot pass the ceiling: none is offered (NO_ELIGIBLE_SWAP)', () => {
    // The incline press's only same-stimulus swap made a dumbbell exercise: it would meet the same heaviest dumbbell.
    const db = makeDatabase({ chest_press_machine: { equipment: { class: 'dumbbell', requires: [['dumbbells']], loadClass: null } } });
    const p = proposalFor(runRecalc({ plan: onePlan({ db, track: incline, entryId: 'incline_press_dumbbell' }), db, exposures: inclineTop(), runAt: STALL_RUN }), 'PROGRESS_BEYOND', INCLINE);
    const swap = optionOf(p, 'SWAP_VARIATION');
    assert.deepEqual([swap.validatorOk, swap.blockedBy], [false, 'NO_ELIGIBLE_SWAP']);
  });
});

// Stage 6 finding P1F-03 (D-071; DESIGN.md 5.3 `swapTo`): a swap option names the method the exercise gets when swapped
// in, so the preview can say a method change before the user chooses. A beginner's Leg Press (Machine), double
// progression 3 x 10-15 at 100 kg, stalls (12, 12, 12 three times); its same-stimulus swap is Squat (Barbell), a main lift
// that a beginner progresses linearly ([PRO 2.3], §6: linear loading for a beginner's main lifts). The option carries
// method 'linear', and the preview's swap target reads it as a method change from double to linear.
describe('a swap option carries the method the exercise gets when swapped in (Stage 6 finding P1F-03)', () => {
  const LP = `tr-${T('leg_press')}-1`;
  const db = makeDatabase({ leg_press: { swaps: [{ entryId: 'squat_barbell', reasons: ['same_stimulus_other_equipment'] }] } });
  const legPress = { templateId: T('leg_press'), entryId: 'leg_press', grid: GRID.STACK, range: [10, 15], load: 10000, target: 12, role: 'accessory', blockBest: { load: 10000, sum: 36 } };
  const stalled = (level) => {
    const plan = onePlan({ db, track: legPress, entryId: 'leg_press' });
    plan.profile.experience = { stated: level, confirmed: level, returning: false };
    const head = makePlan({
      tracks: Object.values(plan.prescription.tracks), sessions: plan.prescription.sessions, db, profile: { experience: plan.profile.experience },
      planState: { lastEasyWeekEnd: '2026-10-20T09:00:00Z' }, runtime: { activeFrom: '2026-10-01T10:00:00Z' }, header: { createdAt: '2026-11-01T09:00:00Z' },
    });
    const streak = STALL_DATES.map((d, i) => makeExposure({ id: `w-lp${i}`, slot: 'A1', trackId: LP, at: `${d}T17:00:00Z`, sets: at(100, 12, 12, 12) }));
    const p = proposalFor(runRecalc({ plan: head, db, exposures: streak, runAt: STALL_RUN }), 'STALL', LP);
    assert.ok(p, 'a STALL on the leg press');
    return { p, track: head.prescription.tracks[LP] };
  };

  test('a beginner: SWAP_VARIATION is Squat (Barbell) with method linear, and swapTo says double -> linear', () => {
    const { p, track } = stalled('beginner');
    const swap = optionOf(p, 'SWAP_VARIATION');
    assert.deepEqual(swap.effect, { direction: 'same', entryId: 'squat_barbell', templateId: T('squat_barbell'), method: 'linear' });
    assert.deepEqual(swapTarget(swap, track, () => 'Squat (Barbell)'), { entryId: 'squat_barbell', name: 'Squat (Barbell)', method: { from: 'double', to: 'linear' } });
  });

  test('an intermediate with a mass goal: the squat swapped in keeps double progression, so swapTo names no method change', () => {
    const { p, track } = stalled('intermediate');
    const swap = optionOf(p, 'SWAP_VARIATION');
    assert.equal(swap.effect.method, 'double');
    assert.deepEqual(swapTarget(swap, track, () => 'Squat (Barbell)'), { entryId: 'squat_barbell', name: 'Squat (Barbell)' });
  });

  test('a PAIN\'s SWAP carries the method too', () => {
    const painDb = makeDatabase({ leg_press: { swaps: [{ entryId: 'goblet_squat', reasons: ['same_stimulus_other_equipment', 'joint_friendlier'] }] } });
    const head = makePlan({
      tracks: [makeTrack({ ...legPress, slots: ['A0'], lastExposureAt: STALL_SEEN })], sessions: [makeSession('A', [slot('A0', 'leg_press')])], db: painDb,
      planState: { lastEasyWeekEnd: '2026-10-20T09:00:00Z' }, runtime: { activeFrom: '2026-10-01T10:00:00Z' }, header: { createdAt: '2026-11-01T09:00:00Z' },
    });
    const p = painOf(runRecalc({ plan: head, db: painDb, exposures: [], runAt: STALL_RUN, checkin: pain({ region: 'knee', quality: 'sharp', exercises: ['leg_press'] }) }), LP);
    assert.ok(p, 'a PAIN on the leg press');
    const swap = optionOf(p, 'SWAP');
    assert.deepEqual([swap.effect.entryId, swap.effect.method], ['goblet_squat', 'double']);
  });
});

// Stage 6 finding P1F-05 (N-7) on the shipped database: the cable lateral raise, the cable reverse fly and the cable
// crossover fly prescribe their weight per stack on two stacks (smallestStep.stacks 2, data/exercises), so their 5 kg
// plate moves 10 kg in all, and a COARSE_STEP finds the exercise with smaller steps among their shipped swaps: the
// dumbbell lateral raise (a pair of 2.5 kg dumbbells, 5 kg), the reverse-fly machine and the pec deck (one 5 kg plate).
// With one stack counted none of them was finer and the swap was blocked (NO_ELIGIBLE_SWAP). The entries are the shipped
// ones, put in the toy database in place of any toy entry with the same Hevy template.
describe('per-stack cable entries offer their finer swaps on the shipped database (Stage 6 finding P1F-05)', () => {
  const SHIPPED = loadDatabase({ root: REPOSITORY_ROOT }, TAXONOMY);
  function withShipped(ids) {
    const toy = makeDatabase();
    const shipped = ids.map((id) => clone(SHIPPED.entries.get(id)));
    const templates = new Set(shipped.map((e) => e.hevy.templateId));
    const list = [...[...toy.entries.values()].filter((e) => !templates.has(e.hevy.templateId)), ...shipped].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return { ...toy, hash: contentHash(list), entries: new Map(list.map((e) => [e.id, e])), byTemplate: new Map(list.map((e) => [e.hevy.templateId, e.id])) };
  }
  // onePlan's layout (the bench and the cable row beside the exercise in sessions A and B) for an entry outside the toy
  // database.
  function shippedPlan(db, track) {
    const at = (key, entryId) => makeSlot({ key, entryId, templateId: db.entries.get(entryId).hevy.templateId });
    const tracks = [
      makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], load: 8000, target: 10, slots: ['A0', 'B0'], lastExposureAt: STALL_SEEN }),
      makeTrack({ ...track, slots: ['A1', 'B1'], lastExposureAt: STALL_SEEN }),
      makeTrack({ templateId: '0393F233', entryId: 'cable_row_v', grid: GRID.STACK, range: [8, 12], load: 5000, target: 10, slots: ['A2', 'B2'], role: 'accessory', lastExposureAt: STALL_SEEN }),
    ];
    const sessions = ['A', 'B'].map((k) => makeSession(k, [at(`${k}0`, 'bench_press_barbell'), at(`${k}1`, track.entryId), at(`${k}2`, 'cable_row_v')]));
    return makePlan({
      tracks, sessions, db, planState: { lastEasyWeekEnd: '2026-10-20T09:00:00Z' }, runtime: { activeFrom: '2026-10-01T10:00:00Z' }, header: { createdAt: '2026-11-01T09:00:00Z' },
    });
  }
  const CASES = [
    ['cable_lateral_raise', 'dumbbell_lateral_raise'],
    ['cable_reverse_fly', 'machine_reverse_fly'],
    ['cable_crossover_fly', 'pec_deck_fly'],
  ];
  for (const [cable, finer] of CASES) {
    test(`${cable}: stacks 2 on the shipped entry, and the COARSE_STEP's finer swap is ${finer}`, () => {
      const entry = SHIPPED.entries.get(cable);
      assert.deepEqual([entry.smallestStep.kg, entry.smallestStep.stacks, entry.implements], [5, 2, 1]);
      const db = withShipped([cable, ...entry.swaps.map((s) => s.entryId)]);
      const template = entry.hevy.templateId;
      const id = `tr-${template}-1`;
      // 10 kg per stack on the 5 kg stack in the entry's hypertrophy range (12-20 or 10-15, RIR 0-2): the next plate,
      // +50 %, puts top(10 kg) past the entry's repsCap (25 or 15), so the range shows up to the cap, and three sets at
      // the cap meet the jump that is too large (COARSE_STEP).
      const { repRange, rir } = entry.coaching.defaults.hypertrophy;
      const cap = entry.repsCap;
      const track = { templateId: template, entryId: cable, grid: GRID.STACK, range: repRange, effort: rir, load: 1000, target: cap, shownTop: cap, repsCap: cap, role: 'accessory' };
      const topped = STALL_DATES.slice(1).map((d, i) => makeExposure({ id: `w-cs${i}`, slot: 'A1', trackId: id, at: `${d}T17:00:00Z`, sets: at(10, cap, cap, cap) }));
      const p = proposalFor(runRecalc({ plan: shippedPlan(db, track), db, exposures: topped, runAt: STALL_RUN }), 'COARSE_STEP', id);
      assert.ok(p, `a COARSE_STEP on ${cable}`);
      const swap = optionOf(p, 'SWAP_VARIATION');
      assert.deepEqual([swap.validatorOk, swap.effect.direction, swap.effect.entryId], [true, 'finer', finer]);
    });
  }
});

// Stage 6 finding P4F-03 (E7; [SYN 2.3.3] step 6): a swap the user made in the app and kept gets a track of its own, and
// the sync's second pass gives it the sets the user did with it. In the run that adopts it, the new track
// (applyNeedsTargets) is decided on those sets at once: done at the heaviest dumbbell (30 kg, the toy list's last) at
// 15 on every set, it opens at that ceiling with its target at the top, 15, and PROGRESS_BEYOND, with no week-one note
// and never a restart at the range's floor.
describe('a kept app swap whose own sets sit at the heaviest dumbbell opens at that ceiling (Stage 6 finding P4F-03)', () => {
  const OWN = 'tr-07B38369-2';
  test('B\'s row swapped for Incline Bench Press (Dumbbell) and kept, done 30 x 15, 15, 15: 30 kg, target 15, PROGRESS_BEYOND, no weekOne', () => {
    const db = makeDatabase();
    const head = onePlan({ db, track: { templateId: T('leg_press'), entryId: 'leg_press', grid: GRID.STACK, range: [10, 15], load: 10000, target: 12, role: 'accessory' }, entryId: 'leg_press' });
    const rebasedPlan = clone(head);
    const b = rebasedPlan.prescription.sessions.find((s) => s.key === 'B');
    b.slots[2] = makeSlot({ key: 'B3', entryId: 'incline_press_dumbbell', templateId: '07B38369', trackId: OWN, restSeconds: 150, restSource: 'user', slotType: 'adopted' });
    rebasedPlan.prescription.tracks['tr-0393F233-1'].slots = ['A2'];
    rebasedPlan.prescription.tracks[OWN] = makeTrack({
      trackId: OWN, templateId: '07B38369', entryId: 'incline_press_dumbbell', grid: null, range: [8, 12], load: null, target: 8, sets: 3, slots: ['B3'], state: 'CALIBRATING', role: 'accessory',
    });
    const adopted = [{
      kind: 'swap', scope: { session: 'B', slot: 'B3', trackId: OWN }, paths: ['/sessions', `/tracks/${OWN}`, '/tracks/tr-0393F233-1'],
      from: { slot: 'B2', templateId: '0393F233', entryId: 'cable_row_v' },
      to: { slot: 'B3', templateId: '07B38369', entryId: 'incline_press_dumbbell', title: 'Incline Bench Press (Dumbbell)', templateType: 'weight_reps' },
      reason: { code: 'APP_SWAP', params: {} }, needsTargets: true, swapped: true, replaces: 'B2', prefill: [],
    }];
    const own = makeExposure({ id: 'w-b1', slot: 'B3', trackId: OWN, at: '2026-11-16T17:00:00Z', sets: at(30, 15, 15, 15), matchedBy: 'exercise' });
    const candidate = runRecalc({ plan: head, db, rebased: { plan: rebasedPlan, adopted, adoptedSlots: ['B3'] }, exposures: [own], runAt: STALL_RUN });
    const track = candidate.plan.prescription.tracks[OWN];
    assert.deepEqual([track.rx.load, track.rx.target, track.state], [3000, 15, 'STALLED']);
    assert.equal(Object.hasOwn(track, 'weekOne'), false);
    assert.ok(proposalFor(candidate, 'PROGRESS_BEYOND', OWN), 'the ceiling proposal of the kept swap');
    covered(head, candidate);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// D-091 (BRIEF §6 Experience; Stage 7 audit R-06-057): a true beginner's loaded compound anchor lift is a main lift on a
// linear track whatever its database role, and recalculation's swap-ins read it as the build does (structure.mjs
// `slotMethod`): an exercise swapped into a slot whose origin is a knee, hip, push or pull anchor is linear at
// rx.linear.repsOther (8) for a beginner, and double progression in any other slot. Before D-091 every swap-in to an
// accessory-role compound was double. The head: a beginner with Bench Press (Barbell) in A0, B0, C0 and Leg Press in
// A1, B1, C1, both on linear tracks; `anchors` marks the slots as the push and knee anchors (the control: rotation
// slots of the same plan).
describe('a beginner\'s exercise swapped into an anchor is a main lift on a linear track (D-091, R-06-057)', () => {
  const PRESS = `tr-${T('leg_press')}-1`;
  const BEGINNER = { experience: { stated: 'beginner', confirmed: 'beginner', returning: false } };
  function beginnerPlan(anchors) {
    const kind = (anchor) => (anchors ? { slotType: 'anchor', anchor } : { slotType: 'rotation' });
    const tracks = [
      makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', method: 'linear', grid: GRID.BAR, range: [8, 8], effort: [2, 3], load: 6000, target: 8, slots: ['A0', 'B0', 'C0'], lastExposureAt: LAST }),
      makeTrack({ templateId: T('leg_press'), entryId: 'leg_press', method: 'linear', grid: GRID.BAR, range: [8, 8], effort: [2, 3], load: 10000, target: 8, slots: ['A1', 'B1', 'C1'], role: 'accessory', lastExposureAt: LAST }),
    ];
    const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
      slot(`${k}0`, 'bench_press_barbell', { scheme: 'linear', ...kind('push') }),
      slot(`${k}1`, 'leg_press', { scheme: 'linear', ...kind('knee') }),
    ]));
    return makePlan({ tracks, sessions, profile: BEGINNER, ...SCHEDULE });
  }

  for (const anchors of [true, false]) {
    const want = anchors ? 'linear' : 'double';
    test(`a swap request for A1's leg press: Goblet Squat (an accessory squat) in ${anchors ? 'the knee anchor is linear 8' : 'a rotation slot is double'}`, () => {
      const head = beginnerPlan(anchors);
      const candidate = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, requests: [{ kind: 'SWAP', slot: 'A1', reason: 'dislike', entryId: 'goblet_squat' }] });
      const track = trackOfEntry(candidate, 'goblet_squat');
      assert.equal(track.method, want);
      if (anchors) assert.deepEqual(track.base.repRange, [R.get('rx.linear').repsOther, R.get('rx.linear').repsOther]);
      assert.deepEqual(slotsOfEntry(candidate, 'goblet_squat').map((s) => s.scheme), [want]);
      covered(head, candidate);
    });

    test(`sharp shoulder pain on bench: the PAIN SWAP names the method the exercise gets (${want}), and accepting it puts it on one ${want} track in A, B and C`, () => {
      const head = beginnerPlan(anchors);
      const checkin = pain({ quality: 'sharp', exercises: ['79D0BB3A'] });
      const offer = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, checkin });
      const p = painOf(offer, BENCH);
      assert.ok(p, 'a PAIN proposal on bench');
      const swap = optionOf(p, 'SWAP');
      assert.equal(swap.validatorOk, true, JSON.stringify(swap));
      assert.equal(swap.effect.method, want);
      const candidate = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, checkin, decisions: { [p.proposalId]: { action: 'accept', option: 'SWAP' } } });
      const slots = slotsOfEntry(candidate, swap.effect.entryId);
      assert.equal(slots.length, 3);
      assert.equal(new Set(slots.map((s) => s.trackId)).size, 1);
      assert.equal(trackOfEntry(candidate, swap.effect.entryId).method, want);
      assert.deepEqual(slots.map((s) => s.scheme), [want, want, want]);
      covered(head, candidate);
    });

    test(`an exercise swapped in in the app for B1's leg press gets the engine's targets: Goblet Squat ${anchors ? 'filling the knee anchor is linear' : 'in a rotation slot is double'}`, () => {
      const head = beginnerPlan(anchors);
      const GOBLET = `tr-${T('goblet_squat')}-1`;
      const rebasedPlan = clone(head);
      rebasedPlan.prescription.sessions[1].slots[1] = makeSlot({ key: 'B2', entryId: 'goblet_squat', templateId: T('goblet_squat'), trackId: GOBLET, restSeconds: 120, restSource: 'user', slotType: 'adopted' });
      rebasedPlan.prescription.tracks[PRESS].slots = ['A1', 'C1'];
      rebasedPlan.prescription.tracks[GOBLET] = makeTrack({
        templateId: T('goblet_squat'), entryId: 'goblet_squat', grid: GRID.DB, range: [8, 12], load: null, target: 8, sets: 3, slots: ['B2'], role: 'accessory', state: 'CALIBRATING',
      });
      const adopted = [{
        kind: 'swap', scope: { session: 'B', slot: 'B2', trackId: GOBLET }, paths: ['/sessions', `/tracks/${GOBLET}`, `/tracks/${PRESS}`],
        from: { slot: 'B1', templateId: T('leg_press'), entryId: 'leg_press' },
        to: { slot: 'B2', templateId: T('goblet_squat'), entryId: 'goblet_squat', title: toyEntry('goblet_squat').hevy.title, templateType: 'weight_reps' },
        reason: { code: 'USER_EDIT', params: {} }, needsTargets: true, swapped: true, replaces: 'B1', prefill: [],
      }];
      const candidate = runRecalc({ plan: head, rebased: { plan: rebasedPlan, adopted, adoptedSlots: ['B2'] }, exposures: [], runAt: RUN_AT });
      assert.equal(candidate.plan.prescription.tracks[GOBLET].method, want);
      assert.equal(slotsOfEntry(candidate, 'goblet_squat')[0].scheme, want);
    });
  }
});

// D-102 (b) (final coach finding P7-S7-02): for D-091 a "loaded" anchor is one with a load step in the user's kit, and
// recalculation's swap-ins read it as the build does (`swapInRule` passes `slotMethod` the grid the new track gets).
// Negative Pull Up (toy, from the shipped entry): bodyweight_weighted, requiring a pull-up bar and nothing that adds
// load, so its added-load kit is body weight alone ([0], D-067); swapped into a beginner's pull anchor it keeps the
// entry's 5-8 double progression, never a fixed linear 8 with no load to step. The control lists plates or dumbbells,
// which the gym has: its grid has a step, so it is linear 8 (D-091). The profile gives no added_load answer, so the
// kit grids the added load (DESIGN.md 4.7).
describe('a negative pull-up swapped into a beginner\'s pull anchor on body weight alone keeps rep progression (D-102 (b), P7-S7-02)', () => {
  const PULLDOWN = `tr-${T('lat_pulldown_cable')}-1`;
  const negative = (patch = {}) => {
    const base = toyEntry('lat_pulldown_cable');
    return {
      ...base,
      id: 'negative_pull_up_toy',
      name: 'Negative Pull Up (toy)',
      hevy: { ...base.hevy, templateId: 'F60BDDF8', title: 'Negative Pull Up', type: 'bodyweight_weighted' },
      equipment: { class: 'bodyweight', requires: [['pull_up_bar']], loadClass: null },
      bodyweightFraction: 0.95,
      repsCap: 10,
      smallestStep: { kg: null, lb: null, basis: 'No load step: body weight alone.' },
      coaching: { ...base.coaching, defaults: { hypertrophy: { repRange: [5, 8], rir: [1, 2], restSec: 120 }, strength: { repRange: [5, 8], rir: [1, 2], restSec: 150 } } },
      swaps: [],
      ...patch,
    };
  };
  const BEGINNER_NO_ADDED_LOAD = {
    experience: { stated: 'beginner', confirmed: 'beginner', returning: false },
    equipment: { ...makeProfile().equipment, grids: { dumbbell: clone(GRID_ANSWERS.dumbbell), machine: clone(GRID_ANSWERS.machine) } },
  };
  function pullPlan(db) {
    const tracks = [
      makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', method: 'linear', grid: GRID.BAR, range: [8, 8], effort: [2, 3], load: 6000, target: 8, slots: ['A0', 'B0', 'C0'], lastExposureAt: LAST }),
      makeTrack({ templateId: T('lat_pulldown_cable'), entryId: 'lat_pulldown_cable', method: 'linear', grid: GRID.STACK, range: [8, 8], effort: [2, 3], load: 4000, target: 8, slots: ['A1', 'B1', 'C1'], role: 'accessory', lastExposureAt: LAST }),
    ];
    const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
      slot(`${k}0`, 'bench_press_barbell', { scheme: 'linear', slotType: 'anchor', anchor: 'push' }),
      slot(`${k}1`, 'lat_pulldown_cable', { scheme: 'linear', slotType: 'anchor', anchor: 'pull' }),
    ]));
    return makePlan({ tracks, sessions, db, profile: BEGINNER_NO_ADDED_LOAD, ...SCHEDULE });
  }
  const swapIn = (entry) => {
    const db = makeDatabase({}, [entry]);
    const head = pullPlan(db);
    const candidate = runRecalc({ plan: head, db, exposures: [], runAt: RUN_AT, requests: [{ kind: 'SWAP', slot: 'A1', reason: 'dislike', entryId: entry.id }] });
    return { head, candidate, track: trackOfEntry(candidate, entry.id) };
  };

  test('body weight alone ([0]): a double track at the entry\'s 5-8, its slot double', () => {
    const { head, candidate, track } = swapIn(negative());
    assert.deepEqual(track.grid, { kind: 'list', unit: 'kg', loads: [0] });
    assert.equal(track.method, 'double');
    assert.deepEqual(track.base.repRange, [5, 8]);
    assert.deepEqual(slotsOfEntry(candidate, 'negative_pull_up_toy').map((s) => s.scheme), ['double']);
    assert.ok(candidate.plan.prescription.tracks[PULLDOWN], 'the pulldown keeps B1 and C1');
    covered(head, candidate);
  });

  test('the control: plates or dumbbells listed, which the gym has, give the added load a step, so the anchor is linear 8 (D-091)', () => {
    const { track } = swapIn(negative({ equipment: { class: 'bodyweight', requires: [['pull_up_bar'], ['weight_plates', 'dumbbells']], loadClass: null } }));
    assert.notDeepEqual(track.grid, { kind: 'list', unit: 'kg', loads: [0] });
    assert.equal(track.method, 'linear');
    assert.deepEqual(track.base.repRange, [R.get('rx.linear').repsOther, R.get('rx.linear').repsOther]);
  });
});
