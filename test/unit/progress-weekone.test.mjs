// The week-one note instruction a track keeps (CLI-08; [STR K3], DESIGN.md 4.6 `NoteInstruction`, 4.15 `createTrack`,
// `decide`, `recalculate`'s `instructions`, 10.1 PROGRESS, 8.1 change 18; plan.schema.json `track.weekOne`):
// - createTrack copies a `calibrate` or `find_working_weight` instruction of its start into `weekOne`; any other start
//   gives no `weekOne` field.
// - decide removes `weekOne` at the track's first exposure and leaves it on a run without one.
// - recalculate carries `weekOne` through a run that trains only other tracks and lists it in `instructions` by slot;
//   it is gone once the track is trained, and when anything moves the track's load before then (here a re-entry
//   discount), since the instruction is the starting load's.
// The worked example: a cable lat pulldown (toy database, 6A6C31A5) swapped into slot A2 on 2026-11-17 at 45 kg on the
// 5 kg stack with medium confidence, its start's instruction "week 1 = calibration: set 1 over 12 -> add 5 kg; under
// 8 -> drop 5 kg" ({calibrate, upIfRepsAbove 12, downIfRepsBelow 8, rir 2, step 5, unit kg}); bench (A0, B0, C0) and
// squat (A1, B1, C1) were trained through 2026-11-20.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, R, api, assertSchema, at, clone, commit, decideContext, deepFreeze, ledgerEntry, makeDatabase, makeExposure, makePlan, makeSession,
  makeSlot, makeTrack, rpeAt, runDecide, runRecalc,
} from './progress-harness.test.mjs';

const BENCH = 'tr-79D0BB3A-1';
const SQUAT = 'tr-D04AC939-1';
const PULL = 'tr-6A6C31A5-1';
const CALIBRATE = Object.freeze({ kind: 'calibrate', upIfRepsAbove: 12, downIfRepsBelow: 8, rir: 2, step: 5, unit: 'kg' });
const FIND = Object.freeze({ kind: 'find_working_weight', reps: 10, rir: 2 });
const PULLDOWN = makeDatabase().entries.get('lat_pulldown_cable');

function startOf(weightKg, noteInstruction, confidence = 'medium') {
  return {
    key: 'A2', templateId: '6A6C31A5', status: weightKg === null ? 'no_history' : 'ok',
    strength: weightKg === null ? null : { kind: 'load', source: 'own_history', flags: [] },
    start: {
      weightKg,
      display: weightKg === null ? null : { value: weightKg, unit: 'kg', field: 'load', routineValue: weightKg },
      confidence: weightKg === null ? null : confidence, confidenceReasons: [], flags: [], noteInstruction, hint: null,
    },
  };
}

function pulldown(start, loadSetAt = '2026-11-17T09:02:00Z') {
  const x = {
    trackId: PULL, slots: ['A2'], start, grid: GRID.STACK, entry: PULLDOWN, unit: 'kg', method: 'double', version: 7, loadSetAt,
    rx: { load: null, sets: 3, repRange: [8, 12], target: 8, effort: { rirMin: 1, rirMax: 2 }, topSet: null, backoff: null },
  };
  const track = api('createTrack')(deepFreeze(clone(x)), R);
  assertSchema('track', track, 'createTrack');
  return track;
}

// Twelve consumed workouts in the four weeks before 2026-11-21, sessions A, B, C in turn, bench 80 x 10 and squat
// 100 x 7 at the prescribed loads, so no plan-level signal fires.
const HISTORY_DATES = ['10-26', '10-28', '10-30', '11-02', '11-04', '11-06', '11-09', '11-11', '11-13', '11-16', '11-18', '11-20'];
function history() {
  const ledger = {};
  const exposures = {};
  HISTORY_DATES.forEach((d, i) => {
    const id = `h-${String(i + 1).padStart(2, '0')}`;
    const session = ['A', 'B', 'C'][i % 3];
    const when = `2026-${d}T17:00:00Z`;
    const keys = [`${id}@${session}0`, `${id}@${session}1`];
    exposures[keys[0]] = { ...makeExposure({ id, slot: `${session}0`, trackId: BENCH, at: when, sets: at(80, 10, 10, 10) }), decisionId: `run-0006/${BENCH}` };
    exposures[keys[1]] = { ...makeExposure({ id, slot: `${session}1`, trackId: SQUAT, at: when, sets: at(100, 7, 7, 7) }), decisionId: `run-0006/${SQUAT}` };
    ledger[id] = ledgerEntry(when, session, keys);
  });
  return { ledger, exposures };
}

function headWith(pull) {
  const last = '2026-11-20T17:00:00Z';
  const tracks = [
    makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], load: 8000, target: 10, slots: ['A0', 'B0', 'C0'], lastExposureAt: last }),
    makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], load: 10000, target: 7, slots: ['A1', 'B1', 'C1'], lastExposureAt: last }),
    pull,
  ];
  const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
    makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
    makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939' }),
    ...(k === 'A' ? [makeSlot({ key: 'A2', entryId: 'lat_pulldown_cable', templateId: '6A6C31A5' })] : []),
  ]));
  return makePlan({ tracks, sessions, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: '2026-06-01T10:00:00Z', ...history() } });
}

const session = (id, key, when, { pull = null } = {}) => [
  makeExposure({ id, slot: `${key}0`, trackId: BENCH, at: when, sets: at(80, 10, 10, 10) }),
  makeExposure({ id, slot: `${key}1`, trackId: SQUAT, at: when, sets: at(100, 7, 7, 7) }),
  ...(pull === null ? [] : [makeExposure({ id, slot: 'A2', trackId: PULL, at: when, sets: pull })]),
];

describe('createTrack keeps the start\'s week-one instruction as weekOne', () => {
  test('a calibrate instruction with an estimated load: weekOne is a copy of it', () => {
    const start = startOf(45, clone(CALIBRATE));
    const track = pulldown(start);
    assert.equal(track.rx.load, 4500);
    assert.equal(track.state, 'PROGRESSING');
    assert.deepEqual(track.weekOne, CALIBRATE);
    assert.notEqual(track.weekOne, start.start.noteInstruction, 'a copy, not the start\'s object');
  });

  test('a find-your-working-weight instruction with an empty load: CALIBRATING with weekOne', () => {
    const track = pulldown(startOf(null, clone(FIND)));
    assert.equal(track.rx.load, null);
    assert.equal(track.state, 'CALIBRATING');
    assert.deepEqual(track.weekOne, FIND);
  });

  test('no instruction, an unknown kind, or no start at all: no weekOne field', () => {
    assert.equal(Object.hasOwn(pulldown(startOf(45, null, 'high')), 'weekOne'), false);
    assert.equal(Object.hasOwn(pulldown(startOf(45, { kind: 'retest', reps: 5 })), 'weekOne'), false);
    assert.equal(Object.hasOwn(pulldown(null), 'weekOne'), false);
  });
});

describe('decide ends week one at the first exposure', () => {
  test('one exposure: stateAfter has no weekOne; the frozen stateBefore keeps it', () => {
    const before = pulldown(startOf(45, clone(CALIBRATE)));
    const result = runDecide(before, [makeExposure({ id: 'w-1124', slot: 'A2', trackId: PULL, at: '2026-11-24T17:00:00Z', sets: at(45, 10, 10, 10) })], decideContext({ repClass: 'isolation' }));
    assert.equal(Object.hasOwn(result.stateAfter, 'weekOne'), false);
    assert.equal(result.stateAfter.lastExposureAt, '2026-11-24T17:00:00Z');
    assertSchema('track', result.stateAfter, 'stateAfter');
    assert.deepEqual(before.weekOne, CALIBRATE);
  });

  test('no exposure: stateAfter keeps weekOne', () => {
    const result = runDecide(pulldown(startOf(45, clone(CALIBRATE))), [], decideContext({ repClass: 'isolation' }));
    assert.deepEqual(result.stateAfter.weekOne, CALIBRATE);
  });
});

describe('recalculate carries weekOne until the track is trained', () => {
  const instructionsOf = (candidate) => candidate.instructions.map((l) => [l.slot, l.trackId, l.instruction]);

  test('two runs that train only sessions B and C keep the pulldown\'s instruction; the run that trains it drops it', () => {
    let head = headWith(pulldown(startOf(45, clone(CALIBRATE))));
    const runs = [
      { exposures: session('w-1122', 'B', '2026-11-22T17:00:00Z'), runAt: '2026-11-23T09:00:00Z' },
      { exposures: session('w-1124', 'C', '2026-11-24T17:00:00Z'), runAt: '2026-11-25T09:00:00Z' },
    ];
    for (const run of runs) {
      const candidate = runRecalc({ plan: head, ...run });
      const pull = candidate.plan.prescription.tracks[PULL];
      assert.equal(candidate.kind === 'none', false, 'the run builds a candidate');
      assert.equal(pull.lastExposureAt, null);
      assert.equal(pull.rx.load, 4500);
      assert.deepEqual(pull.weekOne, CALIBRATE);
      assert.deepEqual(instructionsOf(candidate), [['A2', PULL, CALIBRATE]]);
      assert.equal(Object.hasOwn(candidate.plan.prescription.tracks[BENCH], 'weekOne'), false);
      head = commit(candidate);
    }
    const trained = runRecalc({ plan: head, exposures: session('w-1126', 'A', '2026-11-26T17:00:00Z', { pull: at(45, 10, 10, 10) }), runAt: '2026-11-27T09:00:00Z' });
    const pull = trained.plan.prescription.tracks[PULL];
    assert.equal(pull.lastExposureAt, '2026-11-26T17:00:00Z');
    assert.equal(Object.hasOwn(pull, 'weekOne'), false);
    assert.deepEqual(trained.instructions, []);
    const later = runRecalc({ plan: commit(trained), exposures: session('w-1128', 'B', '2026-11-28T17:00:00Z'), runAt: '2026-11-29T09:00:00Z' });
    assert.equal(Object.hasOwn(later.plan.prescription.tracks[PULL], 'weekOne'), false, 'it does not come back');
    assert.deepEqual(later.instructions, []);
  });

  test('an untrained find-your-working-weight track keeps its instruction with its empty load', () => {
    const head = headWith(pulldown(startOf(null, clone(FIND))));
    const candidate = runRecalc({ plan: head, exposures: session('w-1122', 'B', '2026-11-22T17:00:00Z'), runAt: '2026-11-23T09:00:00Z' });
    assert.equal(candidate.plan.prescription.tracks[PULL].rx.load, null);
    assert.deepEqual(candidate.plan.prescription.tracks[PULL].weekOne, FIND);
    assert.deepEqual(instructionsOf(candidate), [['A2', PULL, FIND]]);
  });

  test('a re-entry discount moves the untrained load (set 2026-09-01, 82 days before the run\'s first workout): the instruction goes with it', () => {
    const head = headWith(pulldown(startOf(45, clone(CALIBRATE)), '2026-09-01T09:00:00Z'));
    const candidate = runRecalc({ plan: head, exposures: session('w-1122', 'B', '2026-11-22T17:00:00Z'), runAt: '2026-11-23T09:00:00Z' });
    const pull = candidate.plan.prescription.tracks[PULL];
    assert.ok(pull.rx.load < 4500, `the discount lowers the load (${pull.rx.load})`);
    assert.ok(candidate.changelog.some((c) => c.kind === 'REENTRY' && c.paths.some((p) => p.startsWith(`/tracks/${PULL}/rx`))), JSON.stringify(candidate.changelog.map((c) => c.kind)));
    assert.equal(pull.lastExposureAt, null);
    assert.equal(Object.hasOwn(pull, 'weekOne'), false);
    assert.deepEqual(candidate.instructions, []);
  });
});

// Stage 6 finding P7-02 (safety; DESIGN.md 8.17 REFIT "a load lowered to match any added reserve", [STR K3]): an empty
// load has no number to lower, so the week-one instruction ("find a weight for about N reps with R left"), the only
// thing that sets the weight the lifter picks, carries the added reserve. The untrained pulldown (shoulder stress 2) on
// FIND {reps 10, rir 2} at effort 1-2: a new moderate shoulder injury adds effort.injuryExtraRir (1), effort 2-3, so the
// instruction's reserve rises to max(startingLoad.weekOne.minRir, rirMax) = 3; a new shoulder pain covers it with
// pain.reduction's rirAdd 2 (rendered 3-4), so the instruction's reserve rises to 4, and "keep reduced" keeps it there.
describe('an added reserve on an empty load raises the week-one instruction\'s reserve (Stage 6 P7-02)', () => {
  const SHOULDER = {
    region: 'shoulder', severity: 'moderate', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false,
    description: 'synthetic test injury', professionalAdvice: null,
  };
  const pain = (status) => ({ pain: [{ region: 'shoulder', status, quality: 'mild', exercises: [] }] });
  const runAt = '2026-11-23T09:00:00Z';

  test('a new injury\'s re-fit: effort 2-3 and the instruction "about 10 reps with 3 left"; the load stays empty', () => {
    const head = headWith(pulldown(startOf(null, clone(FIND))));
    const candidate = runRecalc({ plan: head, exposures: [], runAt, profileChanges: { injuries: [SHOULDER] } });
    const pull = candidate.plan.prescription.tracks[PULL];
    assert.equal(pull.rx.load, null);
    assert.deepEqual(pull.rx.effort, { rirMin: 2, rirMax: 3 });
    assert.deepEqual(pull.weekOne, { ...FIND, rir: 3 });
    assert.deepEqual(candidate.instructions.map((l) => [l.slot, l.instruction]), [['A2', { ...FIND, rir: 3 }]]);
    assertSchema('track', pull, 'the re-fitted track');
  });

  test('a calibrate instruction on a loaded track is not touched: its load drops for the reserve and the instruction goes with it', () => {
    const head = headWith(pulldown(startOf(45, clone(CALIBRATE))));
    const candidate = runRecalc({ plan: head, exposures: [], runAt, profileChanges: { injuries: [SHOULDER] } });
    const pull = candidate.plan.prescription.tracks[PULL];
    assert.ok(pull.rx.load < 4500, `the reserve lowers the load (${pull.rx.load})`);
    assert.equal(Object.hasOwn(pull, 'weekOne'), false);
  });

  test('a new pain report: the instruction\'s reserve is the rendered 4 (2 + rirAdd 2), and "keep reduced" keeps it', () => {
    const head = headWith(pulldown(startOf(null, clone(FIND))));
    const opened = runRecalc({ plan: head, exposures: [], runAt, checkin: pain('new') });
    const pull = opened.plan.prescription.tracks[PULL];
    assert.equal(pull.state, 'PAIN_HOLD');
    assert.deepEqual(pull.rx.effort, { rirMin: 1, rirMax: 2 }, 'the base effort is the overlay\'s to change, not the run\'s');
    assert.deepEqual(pull.weekOne, { ...FIND, rir: 4 });
    const painId = opened.proposals.find((p) => p.kind === 'PAIN' && p.scope.trackId === PULL).proposalId;
    const kept = runRecalc({
      plan: commit(opened), exposures: [], runAt: '2026-11-25T09:00:00Z', checkin: pain('same'), decisions: { [painId]: { action: 'accept', option: 'KEEP_REDUCED' } },
    });
    const after = kept.plan.prescription.tracks[PULL];
    assert.equal(after.rx.load, null);
    assert.ok(!Object.values(kept.plan.prescription.overlays).some((o) => o.kind === 'PAIN_REDUCTION' && o.scope.tracks.includes(PULL)), 'the reduction ended');
    assert.deepEqual(after.weekOne, { ...FIND, rir: 4 }, 'the lighter pick is the plan\'s own');
  });

  // Stage 6 finding P3-06 (the empty load): a new injury and new pain in the same region are one complaint, also when
  // the re-fit has no load to cut. The reserve's +1 is owed to the reduction (a RESERVE_OWED mark of 1), so the hold
  // renders the pre-report 1-2 plus the reduction's 2, 3-4, not the re-fitted 2-3 plus 2 (4-4 at the cap); the base
  // keeps 2-3 for C2, and the instruction's reserve is the rendered 4. "Better" and "keep reduced" spend the mark.
  const reportedTogether = () => runRecalc({
    plan: headWith(pulldown(startOf(null, clone(FIND)))), exposures: [], runAt, profileChanges: { injuries: [SHOULDER] }, checkin: pain('new'),
  });
  const owed = (track) => track.counters.loadDowns.filter((e) => e?.kind === 'RESERVE_OWED');
  const renderedEffort = (candidate) => api('renderTrack')(candidate.plan.prescription.tracks[PULL], Object.values(candidate.plan.prescription.overlays), R).effort;

  test('a new injury and new pain in one run on the empty load: base 2-3, the hold renders 3-4, the reserve owed (P3-06)', () => {
    const candidate = reportedTogether();
    const pull = candidate.plan.prescription.tracks[PULL];
    assert.equal(pull.state, 'PAIN_HOLD');
    assert.equal(pull.rx.load, null);
    assert.deepEqual(pull.rx.effort, { rirMin: 2, rirMax: 3 }, 'the injury reserve is on the base');
    assert.deepEqual(owed(pull), [{ kind: 'RESERVE_OWED', rir: 1 }]);
    assert.deepEqual(renderedEffort(candidate), { rirMin: 3, rirMax: 4 }, 'the pre-report effort plus the reduction\'s 2');
    assert.deepEqual(pull.weekOne, { ...FIND, rir: 4 });
    assertSchema('track', pull, 'the held track');
  });

  test('"better" after the joint report: the mark is spent and the base effort 2-3 renders unchanged (P3-06)', () => {
    const better = runRecalc({ plan: commit(reportedTogether()), exposures: [], runAt: '2026-11-25T09:00:00Z', checkin: pain('better') });
    const pull = better.plan.prescription.tracks[PULL];
    assert.equal(pull.state, 'PROGRESSING');
    assert.deepEqual(owed(pull), []);
    assert.deepEqual(renderedEffort(better), { rirMin: 2, rirMax: 3 });
  });

  test('"keep reduced" on the empty load spends the owed mark (P3-06)', () => {
    const opened = reportedTogether();
    const painId = opened.proposals.find((p) => p.kind === 'PAIN' && p.scope.trackId === PULL).proposalId;
    const kept = runRecalc({
      plan: commit(opened), exposures: [], runAt: '2026-11-25T09:00:00Z', checkin: pain('same'), decisions: { [painId]: { action: 'accept', option: 'KEEP_REDUCED' } },
    });
    const pull = kept.plan.prescription.tracks[PULL];
    assert.equal(pull.rx.load, null);
    assert.deepEqual(owed(pull), [], 'no mark outlives the hold');
    assert.deepEqual(pull.weekOne, { ...FIND, rir: 4 });
  });
});

// Stage 6 finding p3-advanced/final/N10 (T3, [PRO 2.11] calibration; [PRO 2.14] an overlay renders on top of the base): a
// find-a-weight track gets its working weight from the weight the lifter logged even when that exposure is evidence
// only, so its note stops saying "find a weight". A pain hold changes no load, but an empty one has none to keep, so the
// session logged before this run's pain report sets it, and the reduction then renders on top: 40 kg on the 5 kg stack,
// rendered at scale(4000, 0.80, easier) = 3200 -> 30 kg. A session logged under an overlay (listed evidence only) sets it
// too, brought to the base effort when its RPE is logged: 75 kg x 12 at RPE 6 (4 RIR, "4+") is floor(7500 x (30 + 12 + 4)
// / (30 + 12 + 1)) = 8023 -> 80 kg at the base's 1 RIR; without an RPE the logged 75 kg itself.
describe('an empty load takes the weight the lifter logged, under a pain hold or an overlay (Stage 6 finding N10)', () => {
  const pain = (status) => ({ pain: [{ region: 'shoulder', status, quality: 'mild', exercises: [] }] });
  const runAt = '2026-11-23T09:00:00Z';
  const logged = (sets, id = 'w-31') => makeExposure({ id, slot: 'A2', trackId: PULL, at: '2026-11-22T17:00:00Z', sets });

  test('a find-a-weight track logged once, then new pain in the same run: CALIBRATED at 40 kg, held, rendered at 30 kg under the reduction', () => {
    const head = headWith(pulldown(startOf(null, clone(FIND))));
    const candidate = runRecalc({ plan: head, exposures: session('w-21', 'A', '2026-11-22T17:00:00Z', { pull: at(40, 11, 10, 10) }), runAt, checkin: pain('new') });
    const pull = candidate.plan.prescription.tracks[PULL];
    assert.equal(pull.state, 'PAIN_HOLD');
    assert.equal(pull.rx.load, 4000);
    assert.equal(pull.rx.target, 8);
    assert.equal(Object.hasOwn(pull, 'weekOne'), false, 'the note no longer says to find a weight');
    assert.deepEqual(candidate.instructions.filter((l) => l.slot === 'A2'), []);
    assert.equal(api('renderTrack')(pull, Object.values(candidate.plan.prescription.overlays), R).load, 3000, 'the reduction renders on top of the base');
    assert.ok(candidate.changelog.some((c) => c.kind === 'CALIBRATED' && c.scope?.trackId === PULL), 'the working weight is told');
    const keep = candidate.proposals.find((p) => p.kind === 'PAIN' && p.scope.trackId === PULL)?.options.find((o) => o.id === 'KEEP_REDUCED');
    assert.equal(keep?.effect.load, 3000, 'KEEP_REDUCED quotes the reduced load of the found weight');
    assertSchema('track', pull, 'the held track');
  });

  test('decide on a held empty load: REBASED (CALIBRATED) at the logged anchor, the state stays PAIN_HOLD, no proposal', () => {
    const held = { ...clone(pulldown(startOf(null, clone(FIND)))), state: 'PAIN_HOLD' };
    const result = runDecide(held, [logged(at(40, 11, 10, 10))], decideContext());
    assert.equal(result.outcome.kind, 'REBASED');
    assert.equal(result.reason.code, 'CALIBRATED');
    assert.deepEqual([result.stateAfter.rx.load, result.stateAfter.rx.target, result.stateAfter.state], [4000, 8, 'PAIN_HOLD']);
    assert.deepEqual(result.proposals, []);
  });

  test('logged only under an overlay (listed evidence only): CALIBRATED at the logged 75 kg; with RPE 6 logged, 80 kg at the base effort', () => {
    const track = pulldown(startOf(null, clone(FIND)));
    const plain = runDecide(track, [logged(at(75, 12, 12, 12))], decideContext({ evidenceOnly: ['w-31@A2'] }));
    assert.deepEqual([plain.outcome.kind, plain.reason.code, plain.stateAfter.rx.load, plain.stateAfter.state], ['REBASED', 'CALIBRATED', 7500, 'PROGRESSING']);
    assert.equal(plain.stateAfter.counters.calibrationRuns, 0, 'not a run without a load (T4)');
    const rated = runDecide(track, [logged(rpeAt(75, [12, 6], [12, 6], [12, 6]))], decideContext({ evidenceOnly: ['w-31@A2'] }));
    assert.deepEqual([rated.reason.code, rated.stateAfter.rx.load, rated.stateAfter.rx.target], ['CALIBRATED', 8000, 8]);
  });

  // A usable exposure takes [PRO 2.7] as before (in the range, 10 reps: re-based at its anchor; the logged RPE converts
  // nothing there), and an incomplete one is no evidence of a working weight.
  test('a usable exposure still calibrates by 2.7 at its own anchor, and an incomplete evidence-only one (1 of 3 sets) does not', () => {
    const track = pulldown(startOf(null, clone(FIND)));
    assert.equal(runDecide(track, [logged(rpeAt(75, [10, 6], [10, 6], [10, 6]))], decideContext()).stateAfter.rx.load, 7500);
    const one = runDecide(track, [logged(at(75, 12))], decideContext({ evidenceOnly: ['w-31@A2'] }));
    assert.deepEqual([one.stateAfter.rx.load, one.stateAfter.state, one.stateAfter.counters.calibrationRuns], [null, 'CALIBRATING', 1]);
  });
});
