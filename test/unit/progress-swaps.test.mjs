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

import { contentHash } from '../../engine/util/canonical.mjs';
import {
  GRID, GRID_ANSWERS, R, api, at, clone, commit, makeDatabase, makeExposure, makePlan, makeProfile, makeSession, makeSlot, makeTrack, recalcInput,
  recordingGenerator, runRecalc, toyEntry, uncoveredPaths,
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
// without the cable curl, so dropping the cable curl passes the validator.
function curlPlan({ db, profile = {}, cableSets = 3 } = {}) {
  const tracks = [
    benchTrack(), squatTrack(), rdlTrack(),
    makeTrack({ templateId: T('bicep_curl_cable'), entryId: 'bicep_curl_cable', grid: GRID.STACK, range: [10, 15], repsCap: 30, load: 1500, target: 10, shownTop: 24, sets: cableSets, slots: ['A3', 'B3', 'C3'], role: 'accessory', lastExposureAt: LAST }),
    makeTrack({ templateId: T('bicep_curl_dumbbell'), entryId: 'bicep_curl_dumbbell', grid: GRID.DB, range: [10, 15], repsCap: 30, load: 1000, target: 10, shownTop: 19, sets: 4, slots: ['A4', 'B4', 'C4'], role: 'accessory', lastExposureAt: LAST }),
  ];
  const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
    slot(`${k}0`, 'bench_press_barbell'), slot(`${k}1`, 'squat_barbell'), slot(`${k}2`, 'romanian_deadlift_barbell'),
    slot(`${k}3`, 'bicep_curl_cable', { restSeconds: 60 }), slot(`${k}4`, 'bicep_curl_dumbbell', { restSeconds: 60 }),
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
    assert.deepEqual(swap.effect, { entryId: 'incline_press_dumbbell', templateId: T('incline_press_dumbbell'), cause: 'harsher' });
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
