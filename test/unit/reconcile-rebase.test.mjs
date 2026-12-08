/**
 * The rebase on the user's answers (DESIGN.md 4.13 `rebase` and `Rebased`; the reconciliation design 2.4 steps 1 to 6,
 * 2.3.3 steps 1 and 6 and 2.3.9 across two runs, 2.3.10, 2.5 step 2, 2.7, 5, 7 items 8, 21 and 23; E2, E4 to E8, E20;
 * DESIGN.md 6c `restSource`, `supersetSource` and the split rule, C6, C16, C18, 16.4 #27, and 4.14's no-silent-change
 * check over the adopted edits' paths). `Rebased` is DESIGN.md 4.13's: `plan` (the head with the run's ledger, exposures,
 * repairs and adopted edits applied), `exposures` (the open exposures this run decides), `pinned` (track ids pinned by
 * adopted values), `adopted` (adopted edits; a swap-in or addition carries `needsTargets: true`, a swap `replaces`,
 * `typeUnknown` or `unmanaged` when no type is known or it cannot be planned), `adoptedSlots`, `skipped`, `workouts`,
 * `questions` (always empty) and `routines` (one status per session: `resolved`, `skipped` with the open question ids,
 * `recreate` or `retired`). Answers use the `answers/1` file of DESIGN.md 5.4, with reconciliation answers under
 * `reconcile`. Slot keys and track ids follow DESIGN.md 6c: a slot swapped in or added takes the next free index of its
 * session, and a track is `tr-<templateId>-<n>`.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CUSTOM_TEMPLATE,
  ENGINE_VERSION,
  RS_ROUTINE_ID,
  R,
  T,
  TAXONOMY,
  appExercise,
  autoUpdate,
  baselineOf,
  currentOf,
  decideSpy,
  decisionOf,
  deepFreeze,
  exOf,
  exposureOf,
  failureRuledOutPlan,
  fingerprintOf,
  fixtureF,
  labelsOf,
  ledgerEntry,
  liveEntries,
  live,
  makeRules,
  nset,
  optionId,
  planProblems,
  questionsOf,
  readsFor,
  reconcileCtx,
  routineStatesPlan,
  rsRaw,
  rsWorkout,
  syncFn,
  tombstone,
  toyCatalog,
  toyDb,
  tset,
  twoRampSquatPlan,
  versionsOf,
  withNoClock,
  workout,
  workoutCache,
  ws,
  wx,
} from './reconcile-fixtures.test.mjs';
import * as progress from './progress-harness.test.mjs';
import { floorG } from '../../engine/load/grid.mjs';
import { coversTrack, easyWeekOverlay, painOverlay, renderTrack, volumeDownOverlay } from '../../engine/progress/overlays.mjs';

const reconcile = (...args) => syncFn('reconcile')(...args);
const rebase = (...args) => syncFn('rebase')(...args);

const LATER = '2026-11-25T08:00:00.000Z';
const keyOf = (e) => `${e.workoutId}@${e.slotKey}`;

function answersFile(plan, report, reconcileAnswers, extra = {}) {
  return {
    schema: 'answers/1',
    planId: plan.planId,
    runId: report.runId,
    reconcile: reconcileAnswers,
    freeText: {},
    checkin: {},
    profileChanges: {},
    decisions: {},
    answers: {},
    requests: [],
    ...extra,
  };
}

/** The reconciliation answers that pick, for each `[kind, label]`, that option of the report's question of that kind. */
function picks(report, ...choices) {
  const out = {};
  for (const [kind, label] of choices) {
    const found = questionsOf(report, kind);
    assert.equal(found.length, 1, `exactly one ${kind} question`);
    out[found[0].id] = optionId(found[0], label);
  }
  return out;
}

function rebaseWith(plan, report, ...choices) {
  return rebase(plan, report, answersFile(plan, report, picks(report, ...choices)));
}

function sessionOf(plan, key) {
  const found = plan.prescription.sessions.find((s) => s.key === key);
  assert.ok(found, `session ${key}`);
  return found;
}

function slotKeys(plan, key) {
  return sessionOf(plan, key).slots.map((s) => s.key);
}

function slotOf(plan, key, slotKey) {
  const found = sessionOf(plan, key).slots.find((s) => s.key === slotKey);
  assert.ok(found, `slot ${slotKey}`);
  return found;
}

function statusOf(rebased, key) {
  const found = rebased.routines.find((r) => r.session === key);
  assert.ok(found, `rebased.routines has session ${key}`);
  return found;
}

function swapIns(rebased) {
  return rebased.adopted.filter((a) => a.needsTargets === true);
}

function usedByActiveSlot(plan, trackId) {
  return plan.prescription.sessions.some((s) => s.status === 'active' && s.slots.some((slot) => slot.trackId === trackId));
}

const set = (weightKg, reps) => ({ type: 'normal', weightKg, reps, rpe: null });

// ---------------------------------------------------------------------------------------------------------------
// Fixture F workouts and current states of the design's examples.

const w101 = workout({
  id: 'w-101',
  routineId: 'routine-A',
  start: '2026-11-23T18:00:00+00:00',
  created: '2026-11-23T19:02:10.000Z',
  exercises: [
    wx(T.BENCH, [[82.5, 10], [82.5, 9], [82.5, 8]]),
    wx(T.ROW, [[70, 12], [70, 12], [70, 11]]),
    wx(T.INCLINE_DB, [[26, 12], [26, 11], [26, 10]]),
    wx(T.LATERAL, [[10, 15], [10, 14], [10, 13]], 0),
    wx(T.CURL, [[14, 12], [14, 11], [14, 10]], 0),
  ],
});

const w102 = workout({
  id: 'w-102',
  routineId: 'routine-B',
  start: '2026-11-24T18:00:00+00:00',
  created: '2026-11-24T19:30:00.000Z',
  exercises: [
    wx(T.SQUAT, [ws(60, 5, { type: 'warmup' }), ws(100, 8), ws(100, 7), ws(100, 6)]),
    wx(T.LEG_PRESS, [[160, 12], [160, 11], [160, 10]]),
    wx(T.RDL, [[90, 10], [90, 9], [90, 9]]),
    wx(T.LEG_CURL, [[45, 12], [45, 11], [45, 10]]),
  ],
});

const w103 = workout({
  id: 'w-103',
  routineId: 'routine-B',
  start: '2026-11-24T18:15:00+00:00',
  created: '2026-11-24T19:30:00.000Z',
  exercises: [
    wx(T.SQUAT, [ws(60, 5, { type: 'warmup' }), ws(102.5, 8), ws(102.5, 7), ws(102.5, 6)]),
    wx(T.HACK_SQUAT, [[120, 12], [120, 11], [120, 10]]),
    wx(T.RDL, [[90, 10], [90, 9], [90, 9]]),
  ],
});

const w104 = workout({
  id: 'w-104',
  routineId: 'routine-A',
  start: '2026-11-28T17:40:00+00:00',
  created: '2026-11-28T18:45:30.000Z',
  exercises: [
    wx(T.BENCH, [[80, 10], [80, 9], [80, 8]]),
    wx(T.ROW, [[70, 12], [70, 12], [70, 11]]),
    wx(T.INCLINE_DB, [[26, 12], [26, 11], [26, 10]]),
    wx(T.LATERAL, [[10, 15], [10, 14], [10, 13]], 0),
    wx(T.CURL, [[14, 12], [14, 11], [14, 10]], 0),
  ],
});

function e7(edit = null) {
  const plan = fixtureF();
  if (edit) edit(plan);
  const C = currentOf(plan, 'B', '2026-11-24T19:30:00.600Z', (c) => {
    autoUpdate(c, w103);
    c.exercises[1] = { templateId: T.HACK_SQUAT, trackKey: null, supersetId: null, restSeconds: 120, note: null, sets: [12, 11, 10].map((r) => nset('normal', 120, r, null)) };
    c.exercises.pop();
  });
  const report = reconcile(plan, workoutCache(liveEntries(w103)), readsFor(plan, { B: C }), reconcileCtx(plan));
  return { plan, report, C };
}

function e2() {
  const plan = routineStatesPlan();
  const w = rsWorkout();
  const report = reconcile(plan, workoutCache({ [w.id]: live(w) }), new Map([[RS_ROUTINE_ID, { status: 'present', routine: rsRaw('c-after-app-edit') }]]), reconcileCtx(plan));
  return { plan, report };
}

/** Fixture F at version 2: Bench written at 4 x 82.5 kg on 2026-11-28 (E8's baseline). */
function e8() {
  const v1 = fixtureF();
  const v2 = fixtureF((spec) => {
    spec.version = 2;
    spec.appliedAt = '2026-11-28T18:00:00.000Z';
    spec.sessions[0].baselineAt = '2026-11-28T18:00:05.000Z';
    Object.assign(spec.sessions[0].slots[0], { kg: 82.5, sets: 4 });
  });
  const C = currentOf(v2, 'A', '2026-11-28T18:45:30.400Z', (c) => {
    exOf(c, T.BENCH).sets.pop();
    autoUpdate(c, w104);
  });
  const report = reconcile(v2, workoutCache(liveEntries(w104)), readsFor(v2, { A: C }), reconcileCtx(v2, { versions: versionsOf(v1, v2) }));
  return { plan: v2, report };
}

/** Every working set of one exercise of a session's routine set to `kg` (E5). */
function valuesC(plan, key, templateId, kg, at = LATER) {
  return currentOf(plan, key, at, (c) => {
    for (const s of exOf(c, templateId).sets) if (s.type !== 'warmup') s.weightKg = kg;
  });
}

function reportFor(plan, changes, cache = workoutCache(), ctx = {}) {
  return reconcile(plan, cache, readsFor(plan, changes), reconcileCtx(plan, ctx));
}

// ---------------------------------------------------------------------------------------------------------------

describe('E7: "Update Routine" with a swap and a skipped exercise (2.4 steps 1, 2 and 6)', () => {
  test('"Put them back": Lying Leg Curl goes back after RDL, its nearest preceding baseline neighbour, and the kept swap is slot B4 on a new track replacing B1', () => {
    const { plan, report } = e7();
    const rebased = rebaseWith(plan, report, ['removal', 'Put them back']);
    assert.equal(statusOf(rebased, 'B').status, 'resolved');
    const out = rebased.plan;
    assert.deepEqual(slotKeys(out, 'B'), ['B0', 'B4', 'B2', 'B3']);
    const b4 = slotOf(out, 'B', 'B4');
    assert.deepEqual([b4.templateId, b4.trackId, b4.managed], [T.HACK_SQUAT, 'tr-1E42FD5F-1', true]);
    assert.deepEqual([b4.restSeconds, b4.restSource], [120, 'user'], 'a swapped-in exercise takes its rest from C as the user\'s (2.4 step 4)');
    const tracks = out.prescription.tracks;
    assert.equal(tracks['tr-1E42FD5F-1'].templateId, T.HACK_SQUAT);
    assert.deepEqual(tracks['tr-1E42FD5F-1'].slots, ['B4']);
    assert.equal(tracks['tr-C7973E0E-1'].state, 'RETIRED', 'the swap retires Leg Press\'s track');
    assert.deepEqual(tracks['tr-C7973E0E-1'].rx, plan.prescription.tracks['tr-C7973E0E-1'].rx, 'its state is kept for history and rollback');
    assert.ok(!usedByActiveSlot(out, 'tr-C7973E0E-1'));
    assert.notEqual(tracks['tr-B8127AD1-1'].state, 'RETIRED', 'Lying Leg Curl is back and keeps its track');
    assert.deepEqual(slotOf(out, 'B', 'B3').trackId, 'tr-B8127AD1-1');
    const ins = swapIns(rebased);
    assert.equal(ins.length, 1, 'one swap-in needs targets');
    assert.equal(ins[0].replaces, 'B1');
    assert.equal(rebased.adopted.filter((a) => a.replaces !== undefined).length, 1, 'nothing else is replaced');
    assert.deepEqual(rebased.adoptedSlots, ['B4']);
    assert.deepEqual(rebased.skipped.map((s) => [s.workoutId, s.slots]), [['w-103', ['B3']]], 'w-103 skipped B3: input for "repeatedly skipped"');
  });

  test('the 7 automatic values are discarded: Squat and RDL keep the plan\'s targets and nothing is pinned', () => {
    const { plan, report } = e7();
    const rebased = rebaseWith(plan, report, ['removal', 'Put them back']);
    const tracks = rebased.plan.prescription.tracks;
    assert.deepEqual(tracks['tr-D04AC939-1'].rx, plan.prescription.tracks['tr-D04AC939-1'].rx, 'Squat stays at 100 kg, not the copied 102.5 kg');
    assert.equal(tracks['tr-D04AC939-1'].rx.load, 10000);
    assert.deepEqual(tracks['tr-2B4B7310-1'].rx, plan.prescription.tracks['tr-2B4B7310-1'].rx);
    assert.deepEqual(rebased.pinned, []);
  });

  test('pass 2 (7 item 8): B4 gets w-103\'s Hack Squat sets as its first exposure, matched by exercise; B0 and B2 keep theirs, matched by routine', () => {
    const { plan, report } = e7();
    const rebased = rebaseWith(plan, report, ['removal', 'Put them back']);
    const ex = rebased.plan.runtime.exposures;
    assert.deepEqual(Object.keys(ex).sort(), ['w-103@B0', 'w-103@B2', 'w-103@B4']);
    assert.deepEqual(ex['w-103@B4'], {
      workoutId: 'w-103',
      slotKey: 'B4',
      trackId: 'tr-1E42FD5F-1',
      matchedBy: 'exercise',
      startTime: '2026-11-24T18:15:00.000Z',
      sets: [set(120, 12), set(120, 11), set(120, 10)],
      extras: [],
      droppedSets: 0,
      possiblePlaceholder: false,
      decisionId: null,
    });
    assert.deepEqual([ex['w-103@B0'].matchedBy, ex['w-103@B0'].trackId, ex['w-103@B0'].sets], ['routine', 'tr-D04AC939-1', [set(102.5, 8), set(102.5, 7), set(102.5, 6)]]);
    assert.deepEqual([ex['w-103@B2'].matchedBy, ex['w-103@B2'].trackId, ex['w-103@B2'].sets], ['routine', 'tr-2B4B7310-1', [set(90, 10), set(90, 9), set(90, 9)]]);
    const L = rebased.plan.runtime.ledger['w-103'];
    assert.deepEqual({ ...L, exposureKeys: [...L.exposureKeys].sort() }, {
      status: 'matched',
      fingerprint: fingerprintOf(w103),
      routineId: 'routine-B',
      startTime: '2026-11-24T18:15:00.000Z',
      matchedVersion: 1,
      exposureKeys: ['w-103@B0', 'w-103@B2', 'w-103@B4'],
      detached: {},
    });
    assert.deepEqual(rebased.exposures.map(keyOf).sort(), ['w-103@B0', 'w-103@B2', 'w-103@B4'], 'all three are open and decided this run');
  });

  test('keys are never renumbered or reused: B1 keeps its earlier exposure, and with B4 held by an earlier slot the kept swap becomes B5', () => {
    const w090 = workout({ id: 'w-090', routineId: 'routine-B', start: '2026-11-22T18:00:00.000Z', created: '2026-11-22T19:00:00.000Z', exercises: [wx(T.LEG_PRESS, [[160, 12], [160, 11], [160, 10]]), wx(T.SEATED_LEG_CURL, [[40, 12], [40, 12], [40, 11]])] });
    const legPress = exposureOf(w090, 'B1', 'tr-C7973E0E-1', [[160, 12], [160, 11], [160, 10]], { decisionId: 'run-0005/tr-C7973E0E-1' });
    const seated = exposureOf(w090, 'B4', 'tr-11A123F3-1', [[40, 12], [40, 12], [40, 11]], { decisionId: 'run-0005/tr-11A123F3-1' });
    const { plan, report } = e7((p) => {
      const retired = structuredClone(p.prescription.tracks['tr-B8127AD1-1']);
      Object.assign(retired, { trackId: 'tr-11A123F3-1', templateId: T.SEATED_LEG_CURL, entryId: 'seated_leg_curl_machine', slots: [], state: 'RETIRED', stateSince: 1 });
      p.prescription.tracks['tr-11A123F3-1'] = retired;
      p.runtime.ledger['w-090'] = ledgerEntry(w090, { exposureKeys: ['w-090@B1', 'w-090@B4'] });
      p.runtime.exposures['w-090@B1'] = legPress;
      p.runtime.exposures['w-090@B4'] = seated;
      for (const [id, trackId] of [['run-0005/tr-C7973E0E-1', 'tr-C7973E0E-1'], ['run-0005/tr-11A123F3-1', 'tr-11A123F3-1']]) {
        const track = p.prescription.tracks[trackId];
        p.runtime.decisions[id] = decisionOf({ runId: 'run-0005', stateBefore: track, basis: [id === 'run-0005/tr-C7973E0E-1' ? 'w-090@B1' : 'w-090@B4'], outcome: { kind: 'HOLD', load: track.rx.load, target: track.rx.target, repRange: track.rx.repRange, sets: track.rx.sets }, stateAfter: track });
      }
    });
    const rebased = rebaseWith(plan, report, ['removal', 'Put them back']);
    assert.deepEqual(slotKeys(rebased.plan, 'B'), ['B0', 'B5', 'B2', 'B3']);
    assert.equal(slotOf(rebased.plan, 'B', 'B5').trackId, 'tr-1E42FD5F-1');
    const ex = rebased.plan.runtime.exposures;
    assert.deepEqual(ex['w-090@B1'], legPress, 'B1 keeps its old exposure');
    assert.deepEqual(ex['w-090@B4'], seated, 'the earlier B4 keeps its exposure');
    assert.deepEqual([ex['w-103@B5'].trackId, ex['w-103@B5'].matchedBy], ['tr-1E42FD5F-1', 'exercise']);
    assert.ok(!Object.hasOwn(ex, 'w-103@B4'));
  });

  test('"Keep them out": Lying Leg Curl leaves the session and its track is retired with its state kept', () => {
    const { plan, report } = e7();
    const rebased = rebaseWith(plan, report, ['removal', 'Keep them out']);
    const out = rebased.plan;
    assert.equal(statusOf(rebased, 'B').status, 'resolved');
    assert.deepEqual(slotKeys(out, 'B'), ['B0', 'B4', 'B2']);
    assert.equal(out.prescription.tracks['tr-B8127AD1-1'].state, 'RETIRED');
    assert.deepEqual(out.prescription.tracks['tr-B8127AD1-1'].rx, plan.prescription.tracks['tr-B8127AD1-1'].rx);
    assert.ok(!usedByActiveSlot(out, 'tr-B8127AD1-1'));
    assert.equal(out.prescription.tracks['tr-C7973E0E-1'].state, 'RETIRED');
    assert.deepEqual(swapIns(rebased).map((a) => a.replaces), ['B1']);
    assert.ok(Object.hasOwn(out.runtime.exposures, 'w-103@B4'), 'the second pass runs whatever the removal answer');
  });

  test('unanswered (7 item 21): routine-B is left out; its exposures are recorded but stay open, and none is decided this run', () => {
    const { plan, report } = e7();
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    assert.equal(statusOf(rebased, 'B').status, 'skipped');
    assert.deepEqual(sessionOf(rebased.plan, 'B'), sessionOf(plan, 'B'), 'session B is unchanged');
    assert.deepEqual(rebased.plan.runtime.pushed.B, plan.runtime.pushed.B, 'its baseline stays');
    for (const id of ['tr-D04AC939-1', 'tr-C7973E0E-1', 'tr-2B4B7310-1', 'tr-B8127AD1-1']) {
      assert.deepEqual(rebased.plan.prescription.tracks[id], plan.prescription.tracks[id], `${id} is unchanged`);
    }
    assert.ok(!Object.keys(rebased.plan.prescription.tracks).some((id) => id.startsWith('tr-1E42FD5F')), 'no track for the swap');
    assert.deepEqual(rebased.adopted, []);
    assert.deepEqual(rebased.adoptedSlots, []);
    assert.deepEqual(rebased.pinned, []);
    const ex = rebased.plan.runtime.exposures;
    assert.deepEqual(Object.keys(ex).sort(), ['w-103@B0', 'w-103@B2']);
    for (const k of Object.keys(ex)) assert.equal(ex[k].decisionId, null, `${k} stays open`);
    assert.deepEqual(rebased.exposures, [], 'the skipped routine\'s tracks are not decided this run');
    for (const r of ['A', 'C']) assert.equal(statusOf(rebased, r).status, 'resolved', `routine ${r} has no question`);
  });

  test('an answers file written for another run answers nothing: routine-B is skipped', () => {
    const { plan, report } = e7();
    const choices = picks(report, ['removal', 'Put them back']);
    const rebased = rebase(plan, report, answersFile(plan, report, choices, { runId: 'run-0006' }));
    assert.equal(statusOf(rebased, 'B').status, 'skipped');
    assert.deepEqual(sessionOf(rebased.plan, 'B'), sessionOf(plan, 'B'));
    assert.deepEqual(rebased.adopted, []);
  });

  test('an "Update Routine" that removed every managed exercise, answered "Retire session": the session and its tracks are retired', () => {
    const plan = fixtureF();
    const face = { templateId: T.FACE_PULL, trackKey: null, supersetId: null, restSeconds: 60, note: null, sets: [0, 1, 2].map(() => nset('normal', 20, 15, null)) };
    plan.runtime.pushed.B.baseline.exercises.push(face);
    const wOnly = workout({ id: 'w-105', routineId: 'routine-B', start: '2026-11-25T18:00:00+00:00', created: '2026-11-25T19:00:00.000Z', exercises: [wx(T.FACE_PULL, [[20, 15], [20, 15], [20, 15]])] });
    const C = currentOf(plan, 'B', '2026-11-25T19:00:00.400Z', (c) => { c.exercises = c.exercises.filter((e) => e.templateId === T.FACE_PULL); });
    const report = reconcile(plan, workoutCache(liveEntries(wOnly)), readsFor(plan, { B: C }), reconcileCtx(plan));
    const rebased = rebaseWith(plan, report, ['removal', 'Retire session']);
    assert.equal(statusOf(rebased, 'B').status, 'retired');
    assert.equal(sessionOf(rebased.plan, 'B').status, 'retired');
    for (const id of ['tr-D04AC939-1', 'tr-C7973E0E-1', 'tr-2B4B7310-1', 'tr-B8127AD1-1']) {
      const track = rebased.plan.prescription.tracks[id];
      assert.equal(track.state, 'RETIRED', id);
      assert.deepEqual(track.rx, plan.prescription.tracks[id].rx, `${id} keeps its state`);
    }
    for (const key of ['A', 'C']) assert.equal(sessionOf(rebased.plan, key).status, 'active');
  });

  test('E7b: the editor removal is adopted with no question; the acknowledged state keeps each exercise\'s slot key', () => {
    const plan = fixtureF();
    const report = reportFor(plan, { B: currentOf(plan, 'B', '2026-11-26T09:00:00.000Z', (c) => { c.exercises.pop(); }) });
    assert.deepEqual(report.questions, []);
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    assert.deepEqual(slotKeys(rebased.plan, 'B'), ['B0', 'B1', 'B2']);
    assert.equal(rebased.plan.prescription.tracks['tr-B8127AD1-1'].state, 'RETIRED');
    const status = statusOf(rebased, 'B');
    assert.equal(status.status, 'resolved');
    assert.deepEqual(status.acknowledge.exercises.map((e) => [e.templateId, e.trackKey]), [[T.SQUAT, 'B0'], [T.LEG_PRESS, 'B1'], [T.RDL, 'B2']]);
  });
});

describe('E2 and E8: the layout source (2.4 steps 1 to 3)', () => {
  test('E2: Incline Bench Press (Dumbbell) swapped in for Bench becomes slot A6 on a new track that needs targets and replaces A1; Squat keeps 2 sets', () => {
    const { plan, report } = e2();
    assert.deepEqual(report.questions, [], 'E2 asks nothing');
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    const out = rebased.plan;
    assert.deepEqual(slotKeys(out, 'A'), ['A0', 'A6', 'A2', 'A3', 'A4', 'A5']);
    const a6 = slotOf(out, 'A', 'A6');
    assert.deepEqual([a6.templateId, a6.trackId, a6.restSeconds, a6.restSource], [T.INCLINE_DB, 'tr-07B38369-1', 150, 'user']);
    assert.deepEqual(out.prescription.tracks['tr-07B38369-1'].slots, ['A6']);
    const ins = swapIns(rebased);
    assert.equal(ins.length, 1);
    assert.equal(ins[0].replaces, 'A1');
    assert.equal(rebased.adopted.filter((a) => a.replaces !== undefined).length, 1);
    assert.equal(out.prescription.tracks['tr-79D0BB3A-1'].state, 'RETIRED', 'Bench\'s track is retired');
    assert.deepEqual(out.prescription.tracks['tr-79D0BB3A-1'].rx, plan.prescription.tracks['tr-79D0BB3A-1'].rx);
    const squat = out.prescription.tracks['tr-D04AC939-1'];
    assert.equal(squat.rx.sets, 2, 'Squat keeps 2 sets (the adopted setRemoved)');
    assert.deepEqual([squat.rx.load, squat.rx.repRange], [8000, [6, 10]], 'its load and range stay the plan\'s');
    assert.deepEqual(out.prescription.tracks['tr-75A4F6C4-1'].rx, plan.prescription.tracks['tr-75A4F6C4-1'].rx, 'Leg Extension\'s automatic values are discarded');
    assert.deepEqual(rebased.pinned, []);
  });

  test('E8 answered "Re-apply plan": the layout comes from the baseline, so Bench keeps 4 sets at 82.5 kg', () => {
    const { plan, report } = e8();
    const rebased = rebaseWith(plan, report, ['stale', 'Re-apply plan']);
    assert.equal(statusOf(rebased, 'A').status, 'resolved');
    const bench = rebased.plan.prescription.tracks['tr-79D0BB3A-1'];
    assert.deepEqual([bench.rx.sets, bench.rx.load], [4, 8250]);
    assert.deepEqual(bench.rx, plan.prescription.tracks['tr-79D0BB3A-1'].rx);
    assert.deepEqual(slotKeys(rebased.plan, 'A'), ['A0', 'A1', 'A2', 'A3', 'A4']);
    assert.deepEqual(rebased.pinned, []);
  });

  test('E8 answered "Keep Hevy\'s layout": the set removal is adopted (3 sets), while the automatic 80 kg is still discarded', () => {
    const { plan, report } = e8();
    const rebased = rebaseWith(plan, report, ['stale', "Keep Hevy's layout"]);
    const bench = rebased.plan.prescription.tracks['tr-79D0BB3A-1'];
    assert.deepEqual([bench.rx.sets, bench.rx.load], [3, 8250]);
    assert.deepEqual(rebased.pinned, []);
  });

  test('"Put them back" on a set an "Update Routine" removed re-appends it; "Keep them out" adopts the shorter list', () => {
    const plan = fixtureF();
    const w = workout({
      id: 'w-130',
      routineId: 'routine-A',
      start: '2026-11-26T18:00:00+00:00',
      created: '2026-11-26T19:00:00.000Z',
      exercises: [
        wx(T.BENCH, [[80, 9], [80, 8]]),
        wx(T.ROW, [[70, 12], [70, 11], [70, 10]]),
        wx(T.INCLINE_DB, [[26, 12], [26, 11], [26, 10]]),
        wx(T.LATERAL, [[10, 15], [10, 14], [10, 13]], 0),
        wx(T.CURL, [[14, 12], [14, 11], [14, 10]], 0),
      ],
    });
    const C = currentOf(plan, 'A', '2026-11-26T19:00:00.400Z', (c) => {
      exOf(c, T.BENCH).sets.pop();
      autoUpdate(c, w);
    });
    const report = reconcile(plan, workoutCache(liveEntries(w)), readsFor(plan, { A: C }), reconcileCtx(plan));
    const [q] = questionsOf(report, 'removal');
    assert.deepEqual(labelsOf(q), ['Put them back', 'Keep them out']);
    const back = rebaseWith(plan, report, ['removal', 'Put them back']).plan.prescription.tracks['tr-79D0BB3A-1'];
    assert.deepEqual([back.rx.sets, back.rx.load], [3, 8000]);
    const out = rebaseWith(plan, report, ['removal', 'Keep them out']).plan.prescription.tracks['tr-79D0BB3A-1'];
    assert.deepEqual([out.rx.sets, out.rx.load], [2, 8000]);
  });
});

describe('values (2.4 step 3): adopted values become targets and pin the track; automatic, display and "plan" values are discarded', () => {
  const rows = [
    { name: 'E5 Squat 100 to 97.5 kg (V5)', key: 'B', t: T.SQUAT, kg: 97.5, trackId: 'tr-D04AC939-1', load: 9750 },
    { name: 'E5 Squat 100 to 102.5 kg (one step harder, V5)', key: 'B', t: T.SQUAT, kg: 102.5, trackId: 'tr-D04AC939-1', load: 10250 },
    { name: 'E5 Pull Up (Assisted) 20 to 25 kg (more assistance, V5)', key: 'C', t: T.PULL_UP_ASSISTED, kg: 25, trackId: 'tr-2C37EC5E-1', load: 2500 },
    { name: 'E5 Pull Up (Assisted) 20 to 15 kg (one step less assistance, V5)', key: 'C', t: T.PULL_UP_ASSISTED, kg: 15, trackId: 'tr-2C37EC5E-1', load: 1500 },
  ];
  for (const row of rows) {
    test(`${row.name}: the track's load becomes ${row.load} and the track is pinned`, () => {
      const plan = fixtureF();
      const report = reportFor(plan, { [row.key]: valuesC(plan, row.key, row.t, row.kg) });
      assert.deepEqual(report.questions, []);
      const rebased = rebase(plan, report, answersFile(plan, report, {}));
      const track = rebased.plan.prescription.tracks[row.trackId];
      assert.equal(track.rx.load, row.load);
      assert.equal(track.rx.sets, 3);
      assert.deepEqual(track.rx.repRange, plan.prescription.tracks[row.trackId].rx.repRange);
      assert.deepEqual(rebased.pinned, [row.trackId]);
    });
  }

  test('E5 Squat 100 to 105 kg (V4): "Use plan numbers" keeps 100 kg unpinned; "Keep Hevy\'s numbers" adopts 105 kg and pins the track', () => {
    const plan = fixtureF();
    const report = reportFor(plan, { B: valuesC(plan, 'B', T.SQUAT, 105) });
    const usePlan = rebaseWith(plan, report, ['value', 'Use plan numbers']);
    assert.equal(statusOf(usePlan, 'B').status, 'resolved');
    assert.deepEqual(usePlan.plan.prescription.tracks['tr-D04AC939-1'].rx, plan.prescription.tracks['tr-D04AC939-1'].rx);
    assert.deepEqual(usePlan.pinned, []);
    const keep = rebaseWith(plan, report, ['value', "Keep Hevy's numbers"]);
    assert.equal(keep.plan.prescription.tracks['tr-D04AC939-1'].rx.load, 10500);
    assert.deepEqual(keep.pinned, ['tr-D04AC939-1']);
  });

  test('E6 "Keep Hevy\'s numbers": the residual 95 kg of Squat\'s last set is adopted (the easier, safety-first single load) and pins the track; the automatic reps are not', () => {
    const plan = fixtureF();
    const C = currentOf(plan, 'B', LATER, (c) => {
      autoUpdate(c, w102);
      exOf(c, T.SQUAT).sets[3].weightKg = 95;
    });
    const report = reportFor(plan, { B: C }, workoutCache(liveEntries(w102)));
    const keep = rebaseWith(plan, report, ['value', "Keep Hevy's numbers"]);
    const squat = keep.plan.prescription.tracks['tr-D04AC939-1'];
    assert.equal(squat.rx.load, 9500);
    assert.deepEqual([squat.rx.sets, squat.rx.repRange, squat.rx.target], [3, [5, 8], plan.prescription.tracks['tr-D04AC939-1'].rx.target], 'the automatic reps 8, 7, 6 change no target');
    assert.deepEqual(keep.pinned, ['tr-D04AC939-1']);
    for (const id of ['tr-C7973E0E-1', 'tr-2B4B7310-1', 'tr-B8127AD1-1']) {
      assert.deepEqual(keep.plan.prescription.tracks[id].rx, plan.prescription.tracks[id].rx, `${id}: automatic values discarded`);
    }
    const usePlan = rebaseWith(plan, report, ['value', 'Use plan numbers']);
    assert.deepEqual(usePlan.plan.prescription.tracks['tr-D04AC939-1'].rx, plan.prescription.tracks['tr-D04AC939-1'].rx);
    assert.deepEqual(usePlan.pinned, []);
  });

  test('E4: values Hevy copied from w-101 are discarded: routine-A\'s tracks keep the plan\'s targets, nothing is pinned, and the observations are committed', () => {
    const plan = fixtureF();
    const report = reportFor(plan, { A: currentOf(plan, 'A', '2026-11-23T19:02:10.300Z', (c) => autoUpdate(c, w101)) }, workoutCache(liveEntries(w101)));
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    for (const id of ['tr-79D0BB3A-1', 'tr-55E6546F-1', 'tr-07B38369-1', 'tr-422B08F1-1', 'tr-37FCC2BB-1']) {
      assert.deepEqual(rebased.plan.prescription.tracks[id].rx, plan.prescription.tracks[id].rx, id);
    }
    assert.deepEqual(rebased.pinned, []);
    assert.deepEqual(rebased.plan.runtime.sync.observations, { rangedUpdated: 5, rangedKept: 0, fixedUpdated: 0, fixedKept: 0 });
  });

  test('E20: reps Hevy shows on Lat Pulldown\'s ranged sets are display data: discarded, nothing pinned', () => {
    const plan = fixtureF();
    const report = reportFor(plan, { C: currentOf(plan, 'C', '2026-11-26T09:00:00.000Z', (c) => { exOf(c, T.LAT_PULLDOWN).sets.forEach((s) => { s.reps = 12; }); }) });
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    assert.deepEqual(rebased.plan.prescription.tracks['tr-6A6C31A5-1'].rx, plan.prescription.tracks['tr-6A6C31A5-1'].rx);
    assert.deepEqual(rebased.pinned, []);
  });
});

/**
 * Fixture F with a second slot on each of two tracks, prescribed as the first one is, so the sessions share the track
 * (DESIGN.md 6c and 8.16 step 1; the progression design's Track definition: "squat in sessions A and C of a full-body
 * plan"): Squat as C3 on B0's track tr-D04AC939-1, and
 * Pull Up (Assisted) as A5 on C2's track tr-2C37EC5E-1.
 */
function sharedTracksPlan() {
  return fixtureF((spec) => {
    spec.sessions[2].slots.push({ key: 'C3', t: T.SQUAT, entryId: 'squat_barbell', kg: 100, range: [5, 8], rest: 180, stepKg: 2.5 });
    spec.sessions[0].slots.push({ key: 'A5', t: T.PULL_UP_ASSISTED, entryId: 'pull_up_assisted', type: 'bodyweight_assisted', kg: 20, range: [6, 10], rest: 120, stepKg: 5 });
  });
}

/** The shared-tracks plan with one template's working sets set in the app to `kgs[session]` in each named session. */
function sharedEdit(templateId, kgs) {
  const plan = sharedTracksPlan();
  const changes = Object.fromEntries(Object.entries(kgs).map(([key, kg]) => [key, valuesC(plan, key, templateId, kg)]));
  const report = reportFor(plan, changes);
  return { plan, report, rebased: rebase(plan, report, answersFile(plan, report, {})) };
}

describe('a track that two sessions share, its values edited in both (2.4 step 3; DESIGN.md 16.4 #27: one load per track, never a heavier set than one the user chose)', () => {
  const SQUAT = 'tr-D04AC939-1';
  const ASSISTED = 'tr-2C37EC5E-1';
  const valueRecords = (rebased, trackId) => rebased.adopted.filter((a) => a.scope?.trackId === trackId && a.kind === 'values');

  test('the premise: B0 and C3 share Squat\'s track, A5 and C2 the assisted pull-up\'s, and the head conforms to the plan schema', () => {
    const plan = sharedTracksPlan();
    assert.deepEqual(plan.prescription.tracks[SQUAT].slots, ['B0', 'C3']);
    assert.deepEqual(plan.prescription.tracks[ASSISTED].slots, ['A5', 'C2']);
    assert.deepEqual(planProblems(plan), []);
  });

  const squatRows = [
    { name: 'B lowered to 95 kg, C to 97.5 kg', kgs: { B: 95, C: 97.5 }, load: 9500 },
    { name: 'B lowered to 97.5 kg, C to 95 kg (the easier value in the routine processed last)', kgs: { B: 97.5, C: 95 }, load: 9500 },
    { name: 'B raised one step to 102.5 kg, C lowered to 97.5 kg', kgs: { B: 102.5, C: 97.5 }, load: 9750 },
    { name: 'B lowered to 97.5 kg, C raised one step to 102.5 kg', kgs: { B: 97.5, C: 102.5 }, load: 9750 },
  ];
  for (const row of squatRows) {
    test(`Squat ${row.name}: both are edits with no question, and the track takes the easiest, ${row.load}, so neither session is written heavier than the user set it there`, () => {
      const { plan, report, rebased } = sharedEdit(T.SQUAT, row.kgs);
      assert.deepEqual(report.questions, [], 'values set with no workout since the baseline are edits (V5)');
      const track = rebased.plan.prescription.tracks[SQUAT];
      assert.equal(track.rx.load, row.load);
      for (const [key, kg] of Object.entries(row.kgs)) assert.ok(track.rx.load <= kg * 100, `session ${key} is written at most at the ${kg} kg the user set there`);
      assert.deepEqual([track.rx.sets, track.rx.repRange], [plan.prescription.tracks[SQUAT].rx.sets, plan.prescription.tracks[SQUAT].rx.repRange]);
      assert.deepEqual(rebased.pinned, [SQUAT]);
      const records = valueRecords(rebased, SQUAT);
      assert.deepEqual(records.map((a) => a.scope.slot).sort(), ['B0', 'C3'], 'one adopted item per edited slot');
      for (const a of records) {
        assert.deepEqual([a.from.load, a.to.load], [10000, row.load], `${a.scope.slot}'s item shows the track as the run found it and as it leaves it, never a raise the user did not make`);
      }
      assert.deepEqual(planProblems(rebased.plan), []);
    });
  }

  const assistedRows = [
    { name: 'A to 25 kg of assistance, C to 15 kg', kgs: { A: 25, C: 15 } },
    { name: 'A to 15 kg of assistance, C to 25 kg (the easier value in the routine processed last)', kgs: { A: 15, C: 25 } },
  ];
  for (const row of assistedRows) {
    test(`Pull Up (Assisted) ${row.name}: the track takes the most assistance, 2500, in whichever routine it was set`, () => {
      const { report, rebased } = sharedEdit(T.PULL_UP_ASSISTED, row.kgs);
      assert.deepEqual(report.questions, []);
      const track = rebased.plan.prescription.tracks[ASSISTED];
      assert.equal(track.rx.load, 2500);
      assert.deepEqual(rebased.pinned, [ASSISTED]);
      const records = valueRecords(rebased, ASSISTED);
      assert.deepEqual(records.map((a) => a.scope.slot).sort(), ['A5', 'C2']);
      for (const a of records) assert.deepEqual([a.from.load, a.to.load], [2000, 2500], a.scope.slot);
      assert.deepEqual(planProblems(rebased.plan), []);
    });
  }
});

describe('Stage 6 P2 N2: an adopted edit on one slot of a track another session shares applies to that slot alone (2.4 step 3; DESIGN.md 6c: a slot holds no set count of its own)', () => {
  const SQUAT = 'tr-D04AC939-1';
  const OWN = 'tr-D04AC939-2';
  const addSquatSet = (c) => { const e = exOf(c, T.SQUAT); e.sets.push(structuredClone(e.sets.at(-1))); };
  const dropSquatSet = (c) => { exOf(c, T.SQUAT).sets.pop(); };
  /** The head's Squat track with another set count and slot list, for comparing what else a split track carries. */
  const asHead = (track, head) => ({ ...track, trackId: head.trackId, slots: head.slots, pending: head.pending, rx: { ...track.rx, sets: head.rx.sets }, base: { ...track.base, sets: head.base.sets } });

  test('a set added to Squat in B, after a workout of B this run: B0 moves to a track of its own with the extra set and the head\'s progression state; C3 keeps the head\'s track as it was; B0\'s open exposure goes with it', () => {
    const plan = sharedTracksPlan();
    const head = plan.prescription.tracks[SQUAT];
    const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, addSquatSet) }, workoutCache(liveEntries(w102)));
    assert.deepEqual(report.questions, [], 'an edit in the app (S3), adopted with no question');
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    const tracks = rebased.plan.prescription.tracks;
    assert.equal(slotOf(rebased.plan, 'B', 'B0').trackId, OWN);
    assert.equal(slotOf(rebased.plan, 'C', 'C3').trackId, SQUAT);
    assert.deepEqual(tracks[SQUAT], { ...head, slots: ['C3'] }, 'C3\'s track is the head\'s, only its slot list changes');
    assert.deepEqual([tracks[OWN].trackId, tracks[OWN].slots, tracks[OWN].rx.sets, tracks[OWN].base.sets, tracks[OWN].pending], [OWN, ['B0'], head.rx.sets + 1, head.base.sets + 1, null]);
    assert.deepEqual(asHead(tracks[OWN], head), { ...head, pending: head.pending }, 'every other field is the head track\'s state');
    const records = rebased.adopted.filter((a) => a.scope?.trackId === OWN || a.scope?.trackId === SQUAT);
    assert.deepEqual(records.map((a) => [a.kind, a.scope, a.splitFrom]), [['sets', { session: 'B', slot: 'B0', trackId: OWN }, SQUAT]]);
    assert.deepEqual([records[0].from.sets, records[0].to.sets], [head.rx.sets, head.rx.sets + 1]);
    for (const path of [`/tracks/${OWN}`, `/tracks/${SQUAT}/slots`, '/sessions/B/slots/B0']) assert.ok(records[0].paths.includes(path), `the record covers ${path}`);
    assert.ok(!records[0].paths.some((x) => x.startsWith(`/tracks/${SQUAT}/rx`) || x.startsWith('/sessions/C')), 'nothing of C3 is the edit\'s');
    assert.deepEqual(rebased.adopted.filter((a) => a.scope?.session === 'C'), [], 'no adopted edit in C');
    const squatExposures = rebased.exposures.filter((e) => e.workoutId === 'w-102' && e.slotKey === 'B0');
    assert.equal(squatExposures.length, 1, 'the workout\'s Squat exposure is open');
    assert.equal(squatExposures[0].trackId, OWN, 'and goes with B0 to its own track');
    assert.equal(rebased.plan.runtime.exposures['w-102@B0'].trackId, OWN);
    assert.deepEqual(rebased.pinned, [], 'a set count pins nothing');
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('Squat raised one step in B only: B0\'s own track takes the user\'s 102.5 kg and is pinned; C3 keeps the plan\'s 100 kg, never a weight the user did not set there', () => {
    const { plan, report, rebased } = sharedEdit(T.SQUAT, { B: 102.5 });
    assert.deepEqual(report.questions, []);
    const tracks = rebased.plan.prescription.tracks;
    assert.deepEqual([slotOf(rebased.plan, 'B', 'B0').trackId, slotOf(rebased.plan, 'C', 'C3').trackId], [OWN, SQUAT]);
    assert.equal(tracks[OWN].rx.load, 10250);
    assert.deepEqual(tracks[SQUAT].rx, plan.prescription.tracks[SQUAT].rx);
    assert.deepEqual(rebased.pinned, [OWN]);
    const [record] = rebased.adopted.filter((a) => a.kind === 'values');
    assert.deepEqual([record.scope, record.splitFrom, record.from.load, record.to.load], [{ session: 'B', slot: 'B0', trackId: OWN }, SQUAT, 10000, 10250]);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('a set added in B and one removed in C: each slot ends with the count the user set in its session, B0 on the track (the first in session order), C3 on a track of its own', () => {
    const plan = sharedTracksPlan();
    const head = plan.prescription.tracks[SQUAT];
    const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, addSquatSet), C: currentOf(plan, 'C', LATER, dropSquatSet) });
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    const tracks = rebased.plan.prescription.tracks;
    assert.deepEqual([slotOf(rebased.plan, 'B', 'B0').trackId, slotOf(rebased.plan, 'C', 'C3').trackId], [SQUAT, OWN]);
    assert.deepEqual([tracks[SQUAT].rx.sets, tracks[OWN].rx.sets], [head.rx.sets + 1, head.rx.sets - 1]);
    assert.deepEqual([tracks[SQUAT].slots, tracks[OWN].slots], [['B0'], ['C3']]);
    assert.deepEqual(rebased.adopted.filter((a) => a.kind === 'sets').map((a) => [a.scope.slot, a.scope.trackId, a.splitFrom ?? null, a.to.sets]), [
      ['B0', SQUAT, null, head.rx.sets + 1],
      ['C3', OWN, SQUAT, head.rx.sets - 1],
    ]);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('the same set added to Squat in B and in C: both slots stay on the one track, which takes the count', () => {
    const plan = sharedTracksPlan();
    const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, addSquatSet), C: currentOf(plan, 'C', LATER, addSquatSet) });
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    const tracks = rebased.plan.prescription.tracks;
    assert.deepEqual([slotOf(rebased.plan, 'B', 'B0').trackId, slotOf(rebased.plan, 'C', 'C3').trackId], [SQUAT, SQUAT]);
    assert.equal(tracks[OWN], undefined);
    assert.equal(tracks[SQUAT].rx.sets, plan.prescription.tracks[SQUAT].rx.sets + 1);
    assert.ok(rebased.adopted.every((a) => a.splitFrom === undefined));
  });

  test('a pain reduction that covers the shared track covers the split track too, and the record names the overlay', () => {
    const plan = sharedTracksPlan();
    plan.prescription.overlays['ov-0001'] = painOverlay({ id: 'ov-0001', tracks: [SQUAT], region: 'knee', appliedIn: plan.header.version, appliedAt: '2026-11-20T09:00:00.000Z' }, R);
    assert.deepEqual(planProblems(plan), [], 'the premise: the head with its overlay conforms to the schema');
    const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, addSquatSet) });
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    assert.deepEqual(rebased.plan.prescription.overlays['ov-0001'].scope.tracks, [SQUAT, OWN]);
    const [record] = rebased.adopted.filter((a) => a.kind === 'sets');
    assert.ok(record.paths.includes('/overlays/ov-0001'));
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('an assisted pull-up given more assistance in A only: A5 moves to a track of its own; C2 keeps the head\'s 20 kg', () => {
    const { plan, rebased } = sharedEdit(T.PULL_UP_ASSISTED, { A: 25 });
    const ASSISTED = 'tr-2C37EC5E-1';
    const tracks = rebased.plan.prescription.tracks;
    assert.deepEqual([slotOf(rebased.plan, 'A', 'A5').trackId, slotOf(rebased.plan, 'C', 'C2').trackId], ['tr-2C37EC5E-2', ASSISTED]);
    assert.deepEqual([tracks['tr-2C37EC5E-2'].rx.load, tracks[ASSISTED].rx.load], [2500, plan.prescription.tracks[ASSISTED].rx.load]);
    assert.deepEqual(planProblems(rebased.plan), []);
  });
});

describe('Stage 6 p2-intermediate week 7: an edit made under an overlay that scales what Hevy holds is read against what we wrote and applied to the base as a difference (2.4 step 3)', () => {
  const SQUAT = 'tr-D04AC939-1';
  const OWN = 'tr-D04AC939-2';
  const ASSISTED = 'tr-2C37EC5E-1';
  const AT = '2026-11-20T09:00:00.000Z';
  const addSquatSet = (c) => { const e = exOf(c, T.SQUAT); e.sets.push(structuredClone(e.sets.at(-1))); };
  const squatAt = (kg) => (c) => { for (const s of exOf(c, T.SQUAT).sets) if (s.type !== 'warmup') s.weightKg = kg; };
  const tracks = (rebased) => rebased.plan.prescription.tracks;

  /** Fixture F with Squat at 4 sets of 100 kg in B (B0, with its 60 kg ramp set) and in C (C3), one track, as persona P2's Squat in B and D. */
  function fourSetSquatPlan() {
    return fixtureF((spec) => {
      spec.sessions[1].slots[0].sets = 4;
      spec.sessions[2].slots.push({ key: 'C3', t: T.SQUAT, entryId: 'squat_barbell', kg: 100, range: [5, 8], rest: 180, stepKg: 2.5, sets: 4 });
    });
  }

  /**
   * The head with `overlay` added and every baseline exercise of a track it covers as the last write left it while the
   * overlay runs: the working sets, top set and back-off sets `renderTrack` renders, and the slot's ramp sets at their
   * share of the rendered load on the track's grid (writeplan.mjs `rampLoads`).
   */
  function underOverlay(plan, overlay) {
    plan.prescription.overlays[overlay.id] = overlay;
    for (const session of plan.prescription.sessions) {
      const baseline = plan.runtime.pushed[session.key].baseline;
      for (const slot of session.slots) {
        const track = plan.prescription.tracks[slot.trackId];
        if (!coversTrack(overlay, track.trackId)) continue;
        const r = renderTrack(track, plan.prescription.overlays, R);
        const ex = baseline.exercises.find((e) => e.trackKey === slot.key);
        const ramps = slot.warmups.map((w) => nset('warmup', floorG(track.grid, (r.load * w.loadPct) / 100) / 100, null, [w.reps, w.reps]));
        const working = r.topSet && r.backoff
          ? [nset('normal', r.load / 100, null, r.topSet.repRange), ...Array.from({ length: r.backoff.sets }, () => nset('normal', r.backoff.load / 100, null, r.backoff.repRange))]
          : Array.from({ length: r.sets }, () => nset('normal', r.load / 100, null, r.repRange));
        ex.sets = [...ramps, ...working];
      }
    }
    return plan;
  }
  const easyWeek = (scope) => easyWeekOverlay({ id: 'ov-0001', scope, daysPerWeek: 3, appliedIn: 1, appliedAt: AT, reason: { code: 'EASY_WEEK_PLANNED', params: {} } }, R);
  const pain = (tracks) => painOverlay({ id: 'ov-0001', tracks, region: 'knee', appliedIn: 1, appliedAt: AT }, R);
  const setCut = (tracks) => volumeDownOverlay({ id: 'ov-0001', tracks, daysPerWeek: 3, appliedIn: 1, appliedAt: AT, reason: { code: 'VOLUME_DOWN_REMOVE_SETS', params: {} } }, R);
  const workingOf = (plan, session, k = 0) => exOf(baselineOf(plan, session), T.SQUAT, k).sets.filter((s) => s.type !== 'warmup');
  const rebasedFor = (plan, changes) => {
    const report = reportFor(plan, changes);
    assert.deepEqual(report.questions, [], 'edits in the app with no workout since the baseline (S3), adopted with no question');
    return rebase(plan, report, answersFile(plan, report, {}));
  };
  const shown = (rebased, trackId) => renderTrack(rebased.plan.prescription.tracks[trackId], rebased.plan.prescription.overlays, R);

  test('the premise: under an easy week on Squat\'s track, Hevy holds B0 and C3 at 2 working sets of 90 kg (half the 4 sets, 90 % of 100 kg) and B0\'s ramp set at 52.5 kg; the head conforms to the plan schema', () => {
    const plan = underOverlay(fourSetSquatPlan(), easyWeek({ tracks: [SQUAT] }));
    assert.deepEqual(plan.prescription.tracks[SQUAT].slots, ['B0', 'C3']);
    assert.deepEqual([plan.prescription.tracks[SQUAT].rx.sets, plan.prescription.tracks[SQUAT].rx.load], [4, 10000]);
    for (const [session, k] of [['B', 0], ['C', 0]]) assert.deepEqual(workingOf(plan, session, k).map((s) => s.weightKg), [90, 90], session);
    assert.equal(exOf(baselineOf(plan, 'B'), T.SQUAT).sets[0].weightKg, 52.5);
    assert.deepEqual(planProblems(plan), []);
  });

  test('a set added to C3 under the easy week (2 -> 3): C3 moves to its own track at 5 sets, the base\'s 4 plus the user\'s one, which the easy week renders at the 3 the user set; B0 keeps the head\'s 4', () => {
    const plan = underOverlay(fourSetSquatPlan(), easyWeek({ tracks: [SQUAT] }));
    const rebased = rebasedFor(plan, { C: currentOf(plan, 'C', LATER, addSquatSet) });
    const own = tracks(rebased)[OWN];
    assert.deepEqual([slotOf(rebased.plan, 'B', 'B0').trackId, slotOf(rebased.plan, 'C', 'C3').trackId], [SQUAT, OWN]);
    assert.deepEqual([own.rx.sets, own.base.sets], [5, 5], 'the base gains the one set the user added, never the easy week\'s count as the base');
    assert.equal(shown(rebased, OWN).sets, 3, 'while the easy week runs, C3 is written as the user left it');
    assert.deepEqual(tracks(rebased)[SQUAT].rx, plan.prescription.tracks[SQUAT].rx, 'B0\'s track is the head\'s');
    const [record] = rebased.adopted.filter((a) => a.kind === 'sets');
    assert.deepEqual([record.scope.slot, record.scope.trackId, record.splitFrom, record.from.sets, record.to.sets], ['C3', OWN, SQUAT, 4, 5]);
    assert.ok(record.paths.includes('/overlays/ov-0001'), 'the split track stays under the easy week');
    assert.deepEqual(rebased.plan.prescription.overlays['ov-0001'].scope.tracks, [SQUAT, OWN]);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('a set removed from C3 under the easy week (2 -> 1): the base goes from 4 to 3, never to the 1 set the easy week left', () => {
    const plan = underOverlay(fourSetSquatPlan(), easyWeek({ tracks: [SQUAT] }));
    const rebased = rebasedFor(plan, { C: currentOf(plan, 'C', LATER, (c) => { exOf(c, T.SQUAT).sets.pop(); }) });
    assert.equal(slotOf(rebased.plan, 'C', 'C3').trackId, OWN);
    assert.deepEqual([tracks(rebased)[OWN].rx.sets, tracks(rebased)[OWN].base.sets], [3, 3]);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('the same set added to Squat in B and in C under a plan-wide easy week: both slots stay on the one track at 5 sets, the user\'s one set counted once', () => {
    const plan = underOverlay(fourSetSquatPlan(), easyWeek('plan'));
    const rebased = rebasedFor(plan, { B: currentOf(plan, 'B', LATER, addSquatSet), C: currentOf(plan, 'C', LATER, addSquatSet) });
    assert.deepEqual([slotOf(rebased.plan, 'B', 'B0').trackId, slotOf(rebased.plan, 'C', 'C3').trackId], [SQUAT, SQUAT]);
    assert.equal(tracks(rebased)[OWN], undefined);
    assert.deepEqual([tracks(rebased)[SQUAT].rx.sets, tracks(rebased)[SQUAT].base.sets], [5, 5]);
  });

  test('a pain reduction keeps every set (setsBp 10000), so a set added under it is the routine\'s count, as with no overlay', () => {
    const plan = underOverlay(fourSetSquatPlan(), pain([SQUAT]));
    assert.equal(workingOf(plan, 'C').length, 4, 'the premise: Hevy holds C3\'s 4 sets');
    const rebased = rebasedFor(plan, { C: currentOf(plan, 'C', LATER, addSquatSet) });
    assert.equal(tracks(rebased)[OWN].rx.sets, 5);
  });

  // Stage 7 audit R-09-071: the reactive set cut is an overlay too (VOLUME_DOWN, setsLess 1). Hevy holds one set fewer
  // than the base while it runs, so a set count changed under it is read against what we wrote, as under an easy week.
  test('a set added to C3 under the set cut (3 -> 4): C3 moves to its own track at 5 sets, the base\'s 4 plus the user\'s one, which the cut renders at the 4 the user set', () => {
    const plan = underOverlay(fourSetSquatPlan(), setCut([SQUAT]));
    assert.deepEqual(workingOf(plan, 'C').map((x) => x.weightKg), [100, 100, 100], 'the premise: Hevy holds C3 at 3 sets of 100 kg, one fewer than the base\'s 4');
    const rebased = rebasedFor(plan, { C: currentOf(plan, 'C', LATER, addSquatSet) });
    const own = tracks(rebased)[OWN];
    assert.deepEqual([own.rx.sets, own.base.sets], [5, 5], 'the base gains the one set the user added, never the cut\'s count as the base');
    assert.equal(shown(rebased, OWN).sets, 4, 'while the cut runs, C3 is written as the user left it');
    assert.deepEqual(rebased.plan.prescription.overlays['ov-0001'].scope.tracks, [SQUAT, OWN], 'the split track stays under the cut');
  });

  test('a rep range set on C3 under the easy week is taken as written: an overlay never scales ranges', () => {
    const plan = underOverlay(fourSetSquatPlan(), easyWeek({ tracks: [SQUAT] }));
    const rebased = rebasedFor(plan, { C: currentOf(plan, 'C', LATER, (c) => { for (const s of exOf(c, T.SQUAT).sets) s.repRange = { start: 6, end: 10 }; }) });
    const own = tracks(rebased)[OWN];
    assert.deepEqual([own.rx.repRange, own.base.repRange, own.rx.sets, own.rx.load], [[6, 10], [6, 10], 4, 10000]);
  });

  const loadRows = [
    { name: 'raised one step under the easy week (90 -> 92.5 kg)', overlay: () => easyWeek({ tracks: [SQUAT] }), kg: 92.5, written: 9000, load: 10250, render: 9250, restart: { from: 7, to: 5 } },
    { name: 'lowered one step under the easy week (90 -> 87.5 kg)', overlay: () => easyWeek({ tracks: [SQUAT] }), kg: 87.5, written: 9000, load: 9750, render: 8750, restart: null },
    { name: 'lowered by a quarter under a pain reduction (80 -> 60 kg)', overlay: () => pain([SQUAT]), kg: 60, written: 8000, load: 7750, render: 6000, restart: null },
  ];
  for (const row of loadRows) {
    test(`C3's weight ${row.name}: the base moves by the user's change and steps easier until the overlay writes it no heavier than the user set it, ${row.load} rendered at ${row.render}, never the overlay's weight as the base`, () => {
      const plan = underOverlay(fourSetSquatPlan(), row.overlay());
      plan.prescription.tracks[SQUAT].rx.target = 7;
      assert.deepEqual(workingOf(plan, 'C').map((s) => s.weightKg * 100), Array(workingOf(plan, 'C').length).fill(row.written), 'the premise: the weight Hevy holds');
      const rebased = rebasedFor(plan, { C: currentOf(plan, 'C', LATER, squatAt(row.kg)) });
      const own = tracks(rebased)[OWN];
      assert.equal(own.rx.load, row.load);
      const render = shown(rebased, OWN).load;
      assert.equal(render, row.render);
      assert.ok(render <= row.kg * 100, 'never written heavier than the user set it while the overlay runs (DESIGN.md 16.4 #27)');
      assert.deepEqual(rebased.pinned, [OWN]);
      const [record] = rebased.adopted.filter((a) => a.kind === 'values');
      assert.deepEqual([record.from.load, record.to.load], [10000, row.load]);
      assert.deepEqual(record.reason.params.targetRestart ?? null, row.restart, 'a heavier base restarts the rep target at the floor (FR-02)');
      assert.deepEqual(tracks(rebased)[SQUAT].rx, plan.prescription.tracks[SQUAT].rx, 'B0 keeps the head\'s track');
      assert.deepEqual(planProblems(rebased.plan), []);
    });
  }
  test('Pull Up (Assisted) under a pain reduction, which writes 25 kg of assistance for the head\'s 20: less assistance (20 kg, harder) takes 5 kg off the base (15 kg); more (35 kg, easier) is the base as the user set it, since its rendering needs the body weight', () => {
    const plan = underOverlay(fixtureF(), pain([ASSISTED]));
    assert.deepEqual(exOf(baselineOf(plan, 'C'), T.PULL_UP_ASSISTED).sets.map((s) => s.weightKg), [25, 25, 25], 'the premise');
    const harder = rebasedFor(plan, { C: valuesC(plan, 'C', T.PULL_UP_ASSISTED, 20) });
    assert.equal(tracks(harder)[ASSISTED].rx.load, 1500);
    assert.ok(shown(harder, ASSISTED).load >= 2000, 'never less assistance than the user set while the reduction runs');
    const easier = rebasedFor(plan, { C: valuesC(plan, 'C', T.PULL_UP_ASSISTED, 35) });
    assert.equal(tracks(easier)[ASSISTED].rx.load, 3500);
  });

  test('a ramp set the user set to 45 kg beside the easy week\'s 90 kg working sets is half the working weight (50 %), never 45 % of the base\'s 100 kg', () => {
    const plan = underOverlay(fourSetSquatPlan(), easyWeek({ tracks: [SQUAT] }));
    const rebased = rebasedFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { exOf(c, T.SQUAT).sets[0].weightKg = 45; }) });
    assert.deepEqual(slotOf(rebased.plan, 'B', 'B0').warmups, [{ reps: 5, loadPct: 50 }]);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('a back-off weight raised one step under the easy week on a top set plus back-off track: the base back-off load rises one step from its own 90 kg, never set to the easy week\'s back-off weight plus a step', () => {
    const plan = fixtureF((spec) => { Object.assign(spec.sessions[1].slots[0], { range: [3, 5], sets: 4, method: 'top_backoff' }); });
    const head = plan.prescription.tracks[SQUAT];
    head.base = { ...head.base, sets: 4, repRange: [3, 5] };
    head.rx = { ...head.rx, sets: 4, repRange: [3, 5], target: 3, topSet: { repRange: [3, 5], target: 3 }, backoff: { sets: 3, repRange: [5, 6], load: 9000 } };
    underOverlay(plan, easyWeek({ tracks: [SQUAT] }));
    const written = exOf(baselineOf(plan, 'B'), T.SQUAT).sets.filter((s) => s.type !== 'warmup');
    assert.equal(written.length, 2, 'the premise: a top set and one back-off set');
    assert.notEqual(written[1].weightKg, 90, 'the premise: the easy week writes its own back-off weight');
    assert.deepEqual(planProblems(plan), []);
    const rebased = rebasedFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { exOf(c, T.SQUAT).sets.at(-1).weightKg = written[1].weightKg + 2.5; }) });
    const rx = tracks(rebased)[SQUAT].rx;
    assert.deepEqual([rx.load, rx.sets, rx.backoff.load, rx.backoff.sets], [10000, 4, 9250, 3]);
  });

  test('an overlay that covers another track only changes nothing: Squat\'s set added in C is the routine\'s count', () => {
    const plan = underOverlay(fourSetSquatPlan(), easyWeek({ tracks: [ASSISTED] }));
    const rebased = rebasedFor(plan, { C: currentOf(plan, 'C', LATER, addSquatSet) });
    assert.equal(tracks(rebased)[OWN].rx.sets, 5);
  });
});

describe('ranges cleared with an automatic update (2.3.10 range-cleared)', () => {
  function e4b() {
    const plan = fixtureF();
    const C = currentOf(plan, 'A', '2026-11-23T19:02:10.300Z', (c) => {
      autoUpdate(c, w101);
      exOf(c, T.BENCH).sets.forEach((s) => { s.repRange = null; });
    });
    return { plan, report: reportFor(plan, { A: C }, workoutCache(liveEntries(w101))) };
  }

  test('"Restore ranges" stores the policy restore; Bench keeps its 6-10 range and the plan\'s load', () => {
    const { plan, report } = e4b();
    const rebased = rebaseWith(plan, report, ['range-cleared', 'Restore ranges']);
    assert.equal(rebased.plan.runtime.sync.policy.rangeClearedByAuto, 'restore');
    assert.deepEqual(rebased.policy, { rangeClearedByAuto: 'restore' });
    assert.deepEqual(rebased.plan.prescription.tracks['tr-79D0BB3A-1'].rx, plan.prescription.tracks['tr-79D0BB3A-1'].rx);
  });

  test('"Keep fixed reps" stores the policy adopt and Bench\'s sets keep fixed reps', () => {
    const { plan, report } = e4b();
    const rebased = rebaseWith(plan, report, ['range-cleared', 'Keep fixed reps']);
    assert.equal(rebased.plan.runtime.sync.policy.rangeClearedByAuto, 'adopt');
    assert.deepEqual(rebased.policy, { rangeClearedByAuto: 'adopt' });
    const range = rebased.plan.prescription.tracks['tr-79D0BB3A-1'].rx.repRange;
    assert.ok(Array.isArray(range) && range[0] === range[1], `a fixed rep target, got ${JSON.stringify(range)}`);
  });

  test('Stage 6 P9 R-01: the user raises Bench to 85 kg after the copy cleared its ranges; "Restore ranges" and "Keep Hevy\'s numbers" give 85 kg at Bench\'s own 6-10 range, never the copied reps', () => {
    const plan = fixtureF();
    const C = currentOf(plan, 'A', LATER, (c) => {
      autoUpdate(c, w101);
      exOf(c, T.BENCH).sets.forEach((s) => { s.repRange = null; s.weightKg = 85; });
    });
    const report = reportFor(plan, { A: C }, workoutCache(liveEntries(w101)));
    const bench = report.routines.find((r) => r.session === 'A').items.filter((x) => x.key === `${T.BENCH}#0`);
    assert.deepEqual([...new Set(bench.filter((x) => x.kind === 'repRange').map((x) => x.class))], ['auto-range'], 'the cleared ranges are Hevy\'s copy, not the user\'s range edit');
    assert.deepEqual(bench.filter((x) => x.kind === 'value').map((x) => x.residual), [['weightKg'], ['weightKg'], ['weightKg']], 'only the weight is the user\'s');
    const rebased = rebaseWith(plan, report, ['range-cleared', 'Restore ranges'], ['value', "Keep Hevy's numbers"]);
    const head = plan.prescription.tracks['tr-79D0BB3A-1'];
    const track = rebased.plan.prescription.tracks['tr-79D0BB3A-1'];
    assert.equal(track.rx.load, 8500, 'the weight the user set');
    // Stage 6 FR-02 changed what this asserts: a heavier weight the user set restarts the rep target at the range's
    // floor, so the target is the plan's range floor, not the head's target kept at the user's heavier load.
    assert.deepEqual([track.rx.repRange, track.base.repRange, track.rx.target], [head.rx.repRange, head.base.repRange, head.base.repRange[0]], 'the plan\'s range, its target restarted at the range floor');
    const records = rebased.adopted.filter((a) => a.scope?.trackId === 'tr-79D0BB3A-1');
    assert.deepEqual(records.map((a) => a.kind), ['values'], 'a value edit, no range edit');
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('unanswered: no policy is stored and routine-A is skipped', () => {
    const { plan, report } = e4b();
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    assert.equal(rebased.plan.runtime.sync.policy.rangeClearedByAuto, null);
    assert.equal(statusOf(rebased, 'A').status, 'skipped');
    assert.deepEqual(rebased.exposures.filter((e) => e.workoutId === 'w-101'), [], 'routine-A\'s tracks keep their exposures open');
  });
});

describe('Stage 6 FR-02: a heavier weight the user set in the app, the reps left to the plan, restarts the rep target at the range floor, as a heavier weight the user lifted does (2.4 step 3; the progression\'s REBASED)', () => {
  const ROW = 'tr-55E6546F-1';
  const ASSISTED = 'tr-2C37EC5E-1';
  const SQUAT = 'tr-D04AC939-1';
  /** Fixture F with Row (A1) as the finding's Chest Press (Machine): 3 x 8-14 at 35 kg on a 5 kg step, aiming for 13. */
  function aimingPlan() {
    const plan = fixtureF((spec) => { Object.assign(spec.sessions[0].slots[1], { kg: 35, range: [8, 14], stepKg: 5 }); });
    plan.prescription.tracks[ROW].rx.target = 13;
    return plan;
  }
  /** Routine A done at the head's 35 kg: 13, 13 and 14 reps on Row. */
  const w401 = workout({ id: 'w-401', routineId: 'routine-A', start: '2026-11-23T18:00:00+00:00', created: '2026-11-23T19:00:00.000Z', exercises: [wx(T.ROW, [[35, 13], [35, 13], [35, 14]])] });
  const rowAt = (kg, extra = () => {}) => (c) => {
    for (const s of exOf(c, T.ROW).sets) if (s.type !== 'warmup') s.weightKg = kg;
    extra(c);
  };
  const rowRecord = (rebased) => {
    const records = rebased.adopted.filter((a) => a.scope?.trackId === ROW);
    assert.equal(records.length, 1, 'one adopted item for Row');
    return records[0];
  };

  test('the premise: Row is 35 kg on 8-14 aiming for 13, and the head conforms to the plan schema', () => {
    const plan = aimingPlan();
    const rx = plan.prescription.tracks[ROW].rx;
    assert.deepEqual([rx.load, rx.repRange, rx.target, plan.prescription.tracks[ROW].base.repRange], [3500, [8, 14], 13, [8, 14]]);
    assert.deepEqual(planProblems(plan), []);
  });

  test('40 kg typed after a workout of 13, 13 and 14 reps at 35 kg, kept with "Keep Hevy\'s numbers": 40 kg on 8-14 with the target restarted at 8, never the 13 aimed for at 35 kg; the adopted item shows 13 -> 8 and names the restart', () => {
    const plan = aimingPlan();
    const C = currentOf(plan, 'A', LATER, (c) => { autoUpdate(c, w401); rowAt(40)(c); });
    const report = reportFor(plan, { A: C }, workoutCache(liveEntries(w401)));
    const rebased = rebaseWith(plan, report, ['value', "Keep Hevy's numbers"]);
    const track = rebased.plan.prescription.tracks[ROW];
    assert.deepEqual([track.rx.load, track.rx.repRange, track.base.repRange, track.rx.target], [4000, [8, 14], [8, 14], 8]);
    assert.deepEqual(rebased.pinned, [ROW]);
    const record = rowRecord(rebased);
    assert.deepEqual([record.kind, record.from.load, record.to.load, record.from.target, record.to.target], ['values', 3500, 4000, 13, 8]);
    assert.deepEqual(record.reason.params.targetRestart, { from: 13, to: 8 });
    assert.deepEqual(planProblems(rebased.plan), []);
    const usePlan = rebaseWith(plan, report, ['value', 'Use plan numbers']);
    assert.deepEqual(usePlan.plan.prescription.tracks[ROW].rx, plan.prescription.tracks[ROW].rx, '"Use plan numbers" keeps 35 kg aiming for 13');
  });

  test('40 kg set in the editor with no workout since the baseline (V5, one load step): the same restart at 8', () => {
    const plan = aimingPlan();
    const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, rowAt(40)) });
    assert.deepEqual(report.questions, []);
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    const track = rebased.plan.prescription.tracks[ROW];
    assert.deepEqual([track.rx.load, track.rx.target], [4000, 8]);
    assert.deepEqual(rowRecord(rebased).reason.params.targetRestart, { from: 13, to: 8 });
  });

  test('a lighter weight the user set (30 kg) keeps the target of 13: an easier load needs no restart', () => {
    const plan = aimingPlan();
    const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, rowAt(30)) });
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    const track = rebased.plan.prescription.tracks[ROW];
    assert.deepEqual([track.rx.load, track.rx.target], [3000, 13]);
    assert.equal(rowRecord(rebased).reason.params.targetRestart, undefined);
  });

  test('fixed reps the user typed with the heavier weight are the user\'s target: 40 kg x 10 gives [10, 10] aiming for 10, no restart', () => {
    const plan = aimingPlan();
    const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, rowAt(40, (c) => { for (const s of exOf(c, T.ROW).sets) Object.assign(s, { repRange: null, reps: 10 }); })) });
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    const track = rebased.plan.prescription.tracks[ROW];
    assert.deepEqual([track.rx.load, track.rx.repRange, track.rx.target], [4000, [10, 10], 10]);
    assert.equal(rowRecord(rebased).reason.params.targetRestart, undefined);
  });

  test('Pull Up (Assisted) aiming for 9 on 6-10: less assistance (15 kg, harder) restarts the target at 6; more assistance (25 kg, easier) keeps 9', () => {
    const plan = fixtureF();
    plan.prescription.tracks[ASSISTED].rx.target = 9;
    const harder = reportFor(plan, { C: valuesC(plan, 'C', T.PULL_UP_ASSISTED, 15) });
    const h = rebase(plan, harder, answersFile(plan, harder, {})).plan.prescription.tracks[ASSISTED];
    assert.deepEqual([h.rx.load, h.rx.target], [1500, 6]);
    const easier = reportFor(plan, { C: valuesC(plan, 'C', T.PULL_UP_ASSISTED, 25) });
    const e = rebase(plan, easier, answersFile(plan, easier, {})).plan.prescription.tracks[ASSISTED];
    assert.deepEqual([e.rx.load, e.rx.target], [2500, 9]);
  });

  test('a top set raised one step (102.5 kg) on a top set plus back-off track aiming for 5 on 3-5: the top set\'s target restarts at 3; a back-off edit alone keeps it', () => {
    const plan = fixtureF((spec) => { Object.assign(spec.sessions[1].slots[0], { range: [3, 5], sets: 4, method: 'top_backoff' }); });
    const track = plan.prescription.tracks[SQUAT];
    track.base = { ...track.base, sets: 4, repRange: [3, 5] };
    track.rx = { ...track.rx, sets: 4, repRange: [3, 5], target: 5, topSet: { repRange: [3, 5], target: 5 }, backoff: { sets: 3, repRange: [5, 6], load: 9000 } };
    for (const s of plan.runtime.pushed.B.baseline.exercises[0].sets.slice(2)) Object.assign(s, { weightKg: 90, repRange: { start: 5, end: 6 } });
    assert.deepEqual(planProblems(plan), [], 'the premise');
    const top = reportFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { exOf(c, T.SQUAT).sets[1].weightKg = 102.5; }) });
    assert.deepEqual(top.questions, []);
    const t = rebase(plan, top, answersFile(plan, top, {})).plan.prescription.tracks[SQUAT].rx;
    assert.deepEqual([t.load, t.target, t.topSet.target, t.backoff.load], [10250, 3, 3, 9000]);
    const backoff = reportFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { exOf(c, T.SQUAT).sets.slice(2).forEach((s) => { s.weightKg = 92.5; }); }) });
    const b = rebase(plan, backoff, answersFile(plan, backoff, {})).plan.prescription.tracks[SQUAT].rx;
    assert.deepEqual([b.load, b.target, b.topSet.target, b.backoff.load], [10000, 5, 5, 9250]);
  });

  test('a shared track raised in one session only: the slot that moves to its own track restarts at the floor; the other session keeps the head\'s track and target', () => {
    const plan = sharedTracksPlan();
    plan.prescription.tracks[SQUAT].rx.target = 7;
    const report = reportFor(plan, { B: valuesC(plan, 'B', T.SQUAT, 102.5) });
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    const tracks = rebased.plan.prescription.tracks;
    assert.deepEqual([slotOf(rebased.plan, 'B', 'B0').trackId, slotOf(rebased.plan, 'C', 'C3').trackId], ['tr-D04AC939-2', SQUAT]);
    assert.deepEqual([tracks['tr-D04AC939-2'].rx.load, tracks['tr-D04AC939-2'].rx.target], [10250, 5]);
    assert.deepEqual(tracks[SQUAT].rx, plan.prescription.tracks[SQUAT].rx);
  });
});

describe('other fields (2.4 step 4): rest, supersets, title and folder come from C', () => {
  test('an adopted rest is the user\'s: Row\'s 120 s gets restSource user; every other slot keeps its rest and source', () => {
    const plan = fixtureF();
    const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, (c) => { exOf(c, T.ROW).restSeconds = 120; }) });
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    const slots = sessionOf(rebased.plan, 'A').slots;
    assert.deepEqual(slots.map((s) => [s.key, s.restSeconds, s.restSource]), [
      ['A0', 180, 'plan'],
      ['A1', 120, 'user'],
      ['A2', 120, 'plan'],
      ['A3', 0, 'plan'],
      ['A4', 90, 'plan'],
    ]);
    assert.deepEqual(rebased.pinned, [], 'a rest is not a value');
  });

  test('an app edit that ungroups the Lateral Raise and Curl pair: the split rule gives every member, the last included, its rest snapped into the isolation range [60, 120] (A3 0 s to 60 s, A4 90 s stays), restSource and supersetSource plan', () => {
    const plan = fixtureF();
    assert.deepEqual(R.get('rest.ranges').isolation, [60, 120], 'the 6b default the expected values assume');
    const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, (c) => { exOf(c, T.LATERAL).supersetId = null; exOf(c, T.CURL).supersetId = null; }) });
    assert.deepEqual(report.questions, []);
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    const view = (s) => [s.supersetGroup, s.restSeconds, s.restSource, s.supersetSource];
    assert.deepEqual(view(slotOf(rebased.plan, 'A', 'A3')), [null, 60, 'plan', 'plan'], 'the first member\'s 0 s served the pair: the range\'s low end');
    assert.deepEqual(view(slotOf(rebased.plan, 'A', 'A4')), [null, 90, 'plan', 'plan'], 'the last member\'s round rest is snapped too (DESIGN.md 8.1 change 95): 90 s lies in the range');
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('the same ungrouping with the first member\'s timer also set to 90 s keeps 90 s as the user\'s; the last member still gets the plan\'s rest', () => {
    const plan = fixtureF();
    const report = reportFor(plan, {
      A: currentOf(plan, 'A', LATER, (c) => {
        exOf(c, T.LATERAL).supersetId = null;
        exOf(c, T.LATERAL).restSeconds = 90;
        exOf(c, T.CURL).supersetId = null;
      }),
    });
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    const a3 = slotOf(rebased.plan, 'A', 'A3');
    assert.deepEqual([a3.supersetGroup, a3.restSeconds, a3.restSource, a3.supersetSource], [null, 90, 'user', 'plan']);
    const a4 = slotOf(rebased.plan, 'A', 'A4');
    assert.deepEqual([a4.supersetGroup, a4.restSeconds, a4.restSource, a4.supersetSource], [null, 90, 'plan', 'plan']);
  });

  test('a renamed routine moved to another folder: the session takes the user\'s title and the write keeps the user\'s folder', () => {
    const plan = fixtureF();
    const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, (c) => { c.title = 'Upper A'; c.folderId = 9002; }) });
    assert.deepEqual(report.questions, []);
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    assert.equal(sessionOf(rebased.plan, 'A').title, 'Upper A');
    assert.equal(statusOf(rebased, 'A').folderId, 9002);
    assert.equal(rebased.plan.hevy.folderId, 9001, 'the plan folder itself is unchanged');
    assert.equal(sessionOf(rebased.plan, 'B').title, 'B - Lower');
  });
});

describe('deleted routines (2.4 step 5) and the folder question', () => {
  test('"Recreate it" queues a recreation; the session keeps its slots and tracks', () => {
    const plan = fixtureF();
    const report = reportFor(plan, { A: 'deleted' });
    const rebased = rebaseWith(plan, report, ['deleted', 'Recreate it']);
    assert.equal(statusOf(rebased, 'A').status, 'recreate');
    assert.deepEqual(sessionOf(rebased.plan, 'A'), sessionOf(plan, 'A'));
  });

  test('"Retire session" takes the session out of the plan and retires its tracks, keeping their state', () => {
    const plan = fixtureF();
    const report = reportFor(plan, { A: 'deleted' });
    const rebased = rebaseWith(plan, report, ['deleted', 'Retire session']);
    assert.equal(statusOf(rebased, 'A').status, 'retired');
    assert.equal(sessionOf(rebased.plan, 'A').status, 'retired');
    for (const id of ['tr-79D0BB3A-1', 'tr-55E6546F-1', 'tr-07B38369-1', 'tr-422B08F1-1', 'tr-37FCC2BB-1']) {
      assert.equal(rebased.plan.prescription.tracks[id].state, 'RETIRED', id);
      assert.deepEqual(rebased.plan.prescription.tracks[id].rx, plan.prescription.tracks[id].rx);
    }
    assert.notEqual(rebased.plan.prescription.tracks['tr-79D0BB3A-2'].state, 'RETIRED', 'session C\'s Bench track is another track');
  });

  test('"Not now" skips the session this run and changes nothing of it', () => {
    const plan = fixtureF();
    const report = reportFor(plan, { A: 'deleted' });
    const rebased = rebaseWith(plan, report, ['deleted', 'Not now']);
    assert.equal(statusOf(rebased, 'A').status, 'skipped');
    assert.deepEqual(sessionOf(rebased.plan, 'A'), sessionOf(plan, 'A'));
  });

  test('a recreation when the plan folder is gone needs the folder answer: "Use My Routines" recreates there, "Not now" or no answer skips', () => {
    const plan = fixtureF();
    const report = reportFor(plan, { A: 'deleted' }, workoutCache(), { folderDeleted: true });
    assert.deepEqual(report.questions.map((q) => q.kind), ['deleted', 'folder']);
    const [folderQ] = questionsOf(report, 'folder');
    const mine = rebaseWith(plan, report, ['deleted', 'Recreate it'], ['folder', 'Use My Routines']);
    assert.equal(statusOf(mine, 'A').status, 'recreate');
    assert.equal(statusOf(mine, 'A').folder, optionId(folderQ, 'Use My Routines'));
    const fresh = rebaseWith(plan, report, ['deleted', 'Recreate it'], ['folder', 'New plan folder']);
    assert.equal(statusOf(fresh, 'A').folder, optionId(folderQ, 'New plan folder'));
    assert.equal(statusOf(rebaseWith(plan, report, ['deleted', 'Recreate it'], ['folder', 'Not now']), 'A').status, 'skipped');
    assert.equal(statusOf(rebaseWith(plan, report, ['deleted', 'Recreate it']), 'A').status, 'skipped');
  });
});

describe('rebase is pure and changes nothing without a cause', () => {
  test('it reads no clock, leaves its inputs unchanged and is deterministic', () => {
    const { plan, report } = e7();
    const answers = deepFreeze(answersFile(plan, report, picks(report, ['removal', 'Put them back'])));
    deepFreeze(plan);
    deepFreeze(report);
    const first = withNoClock(() => rebase(plan, report, answers));
    assert.deepEqual(withNoClock(() => rebase(plan, report, answers)), first);
  });

  test('a deleted workout\'s cache entry and a never-seen deletion leave every routine resolved with nothing to decide', () => {
    const plan = fixtureF();
    const gone = workout({ id: 'w-190', routineId: null, start: '2026-11-22T07:00:00.000Z', created: '2026-11-22T07:40:00.000Z', exercises: [wx(T.RUNNING, [ws(null, null, { durationSeconds: 1200, distanceMeters: 3000 })])] });
    const report = reconcile(plan, workoutCache({ 'w-190': tombstone(gone, '2026-11-23T09:00:00.000Z'), 'w-191': tombstone(null, '2026-11-20T09:00:00.000Z') }), readsFor(plan), reconcileCtx(plan));
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    for (const key of ['A', 'B', 'C']) assert.equal(statusOf(rebased, key).status, 'resolved');
    assert.deepEqual(rebased.exposures, []);
    assert.deepEqual(rebased.plan.prescription, plan.prescription);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The Stage 4c design delta: the split rule at an app ungroup (DESIGN.md 8.1 changes 90 and 95), supersetSource
// (change 96), the Rebased shape of DESIGN.md 4.13, the template type of an app swap-in (4.13 reconcile ctx), per-set
// values on a top set plus back-off track and the set-type question (16.4 #27, 5.3), re-baseline mode (5.3, the
// reconciliation design's 5), and a routine whose every exercise the editor removed (5, 7 item 21).

const slotView = (s) => [s.supersetGroup, s.restSeconds, s.restSource, s.supersetSource];

/**
 * Fixture F with session A's Row and Incline Bench Press replaced by the generator's 6.11 pair of progression edge
 * case 76: Bent Over Row (Barbell) first at 0 s and Chest Press (Machine) last at its round rest 90 s, both compounds
 * under rest.ranges compound [120, 180]; Lateral Raise and Curl become superset 1.
 */
function compoundPairPlan() {
  return fixtureF((spec) => {
    const a = spec.sessions[0];
    a.slots[1] = { ...a.slots[1], rest: 0, ss: 0 };
    a.slots[2] = { key: 'A2', t: T.CHEST_PRESS, entryId: 'chest_press_machine', kg: 50, range: [8, 12], rest: 90, stepKg: 5, ss: 0, swap: 'Incline Bench Press (Dumbbell)' };
    a.slots[3] = { ...a.slots[3], ss: 1 };
    a.slots[4] = { ...a.slots[4], ss: 1 };
  });
}

describe('the split rule at an app ungroup of a pair the plan formed of two compounds (2.4 step 4; 7 item 23; progression edge case 76)', () => {
  function ungroup(rowTimer = null) {
    const plan = compoundPairPlan();
    const C = currentOf(plan, 'A', LATER, (c) => {
      exOf(c, T.ROW).supersetId = null;
      exOf(c, T.CHEST_PRESS).supersetId = null;
      if (rowTimer !== null) exOf(c, T.ROW).restSeconds = rowTimer;
    });
    const report = reportFor(plan, { A: C });
    return { plan, report, rebased: rebase(plan, report, answersFile(plan, report, {})) };
  }

  test('the head holds the pair the design describes and conforms to the plan schema', () => {
    const plan = compoundPairPlan();
    assert.deepEqual(R.get('rest.ranges').compound, [120, 180], 'the 6b default the expected values assume');
    assert.deepEqual(sessionOf(plan, 'A').slots.map(slotView), [
      [null, 180, 'plan', 'plan'],
      [0, 0, 'plan', 'plan'],
      [0, 90, 'plan', 'plan'],
      [1, 0, 'plan', 'plan'],
      [1, 90, 'plan', 'plan'],
    ]);
    assert.deepEqual(planProblems(plan), []);
  });

  test('both timers left as they were: both members get 120 s with restSource and supersetSource plan, and nothing is asked', () => {
    const { report, rebased } = ungroup();
    assert.deepEqual(report.questions, []);
    assert.equal(statusOf(rebased, 'A').status, 'resolved');
    assert.deepEqual(slotView(slotOf(rebased.plan, 'A', 'A1')), [null, 120, 'plan', 'plan'], 'the row\'s 0 s served the pair: the compound range\'s low end');
    assert.deepEqual(slotView(slotOf(rebased.plan, 'A', 'A2')), [null, 120, 'plan', 'plan'], 'the chest press\'s round rest 90 s lies below the range: 120 s');
    const a3 = slotOf(rebased.plan, 'A', 'A3');
    const a4 = slotOf(rebased.plan, 'A', 'A4');
    assert.ok(Number.isInteger(a3.supersetGroup) && a3.supersetGroup === a4.supersetGroup, 'Lateral Raise and Curl stay paired');
    assert.deepEqual([a3.restSeconds, a3.restSource, a3.supersetSource, a4.restSeconds, a4.restSource, a4.supersetSource], [0, 'plan', 'plan', 90, 'plan', 'plan']);
    assert.deepEqual(rebased.pinned, [], 'a rest is not a value');
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('the row\'s timer set to 150 s in the same edit: 150 s is the user\'s with no question; the chest press, whose timer the edit left, gets 120 s (plan)', () => {
    const { report, rebased } = ungroup(150);
    assert.deepEqual(report.questions, []);
    assert.deepEqual(slotView(slotOf(rebased.plan, 'A', 'A1')), [null, 150, 'user', 'plan']);
    assert.deepEqual(slotView(slotOf(rebased.plan, 'A', 'A2')), [null, 120, 'plan', 'plan']);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('the row\'s timer set to 90 s: 90 s stays the user\'s, never snapped (C16 asks about it in phase 4); the chest press gets 120 s (plan)', () => {
    const { report, rebased } = ungroup(90);
    assert.deepEqual(report.questions, []);
    assert.deepEqual(slotView(slotOf(rebased.plan, 'A', 'A1')), [null, 90, 'user', 'plan']);
    assert.deepEqual(slotView(slotOf(rebased.plan, 'A', 'A2')), [null, 120, 'plan', 'plan']);
  });
});

describe('the split rule\'s class is C16\'s one rule, per member: under disjoint rest.ranges, and with the taxonomy left out of ctx (2.4 step 4; DESIGN.md 6c, C16, 8.1 changes 95 and 118 (e))', () => {
  const DISJOINT = makeRules({ 'rest.ranges': { compound: [150, 210], heavyStrength: [180, 300], isolation: [60, 120] } });
  const ISOLATION_PAIR = [T.LATERAL, T.CURL];
  const COMPOUND_PAIR = [T.ROW, T.CHEST_PRESS];

  /** C16's class of a fixture slot by its entry's pattern kind: isolation for an isolation, trunk or carry pattern. */
  function classOf(plan, key, slotKey) {
    const kind = TAXONOMY.pattern(toyDb().entries.get(slotOf(plan, key, slotKey).entryId).movementPattern)?.kind;
    return ['isolation', 'trunk', 'carry'].includes(kind) ? 'isolation' : 'compound';
  }

  function ungroupPair(plan, pair, ctx, rowTimer = null) {
    const C = currentOf(plan, 'A', LATER, (c) => {
      for (const t of pair) exOf(c, t).supersetId = null;
      if (rowTimer !== null) exOf(c, T.ROW).restSeconds = rowTimer;
    });
    const report = reconcile(plan, workoutCache(), readsFor(plan, { A: C }), ctx);
    return { report, rebased: rebase(plan, report, answersFile(plan, report, {})) };
  }

  /** The ungroup with `ctx.taxonomy` deleted: `{error}` when reconcile or rebase refuses it, else its result. */
  function ungroupWithoutTaxonomy(plan, pair, rules) {
    const ctx = reconcileCtx(plan, { rules });
    delete ctx.taxonomy;
    try {
      return { error: null, ...ungroupPair(plan, pair, ctx) };
    } catch (error) {
      return { error };
    }
  }

  test('the premise: compound [150, 210] and isolation [60, 120] share no rest; Lateral Raise and Curl are isolation, Row and Chest Press compound', () => {
    const [compound, isolation] = [DISJOINT.get('rest.ranges').compound, DISJOINT.get('rest.ranges').isolation];
    assert.ok(isolation[1] < compound[0]);
    assert.deepEqual(['A3', 'A4'].map((k) => classOf(fixtureF(), 'A', k)), ['isolation', 'isolation']);
    assert.deepEqual(['A1', 'A2'].map((k) => classOf(compoundPairPlan(), 'A', k)), ['compound', 'compound']);
  });

  test('the Lateral Raise and Curl pair ungrouped, both timers left: each member gets its own class\'s range, isolation [60, 120], never the compound one: A3 0 s to 60 s, A4 90 s stays, restSource and supersetSource plan, nothing asked', () => {
    const plan = fixtureF();
    const { report, rebased } = ungroupPair(plan, ISOLATION_PAIR, reconcileCtx(plan, { rules: DISJOINT }));
    assert.deepEqual(report.questions, []);
    assert.deepEqual(slotView(slotOf(rebased.plan, 'A', 'A3')), [null, 60, 'plan', 'plan']);
    assert.deepEqual(slotView(slotOf(rebased.plan, 'A', 'A4')), [null, 90, 'plan', 'plan']);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('the compound pair ungrouped, both timers left: the row\'s 0 s and the chest press\'s round rest 90 s both become 150 s, the compound range\'s low end, never the isolation range', () => {
    const plan = compoundPairPlan();
    const { report, rebased } = ungroupPair(plan, COMPOUND_PAIR, reconcileCtx(plan, { rules: DISJOINT }));
    assert.deepEqual(report.questions, []);
    assert.deepEqual(slotView(slotOf(rebased.plan, 'A', 'A1')), [null, 150, 'plan', 'plan']);
    assert.deepEqual(slotView(slotOf(rebased.plan, 'A', 'A2')), [null, 150, 'plan', 'plan']);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('the compound pair ungrouped with the row\'s timer set to 120 s: 120 s stays the user\'s although compound [150, 210] rejects it (C16 asks in phase 4), while the chest press gets 150 s (plan)', () => {
    const plan = compoundPairPlan();
    const { report, rebased } = ungroupPair(plan, COMPOUND_PAIR, reconcileCtx(plan, { rules: DISJOINT }), 120);
    assert.deepEqual(report.questions, []);
    assert.deepEqual(slotView(slotOf(rebased.plan, 'A', 'A1')), [null, 120, 'user', 'plan']);
    assert.deepEqual(slotView(slotOf(rebased.plan, 'A', 'A2')), [null, 150, 'plan', 'plan']);
  });

  test('without the taxonomy (4.13\'s ctx does not name it), under the default ranges: either reconcile refuses with a TypeError, or the documented fallback gives both members of the isolation pair 120 s, the one rest inside both the compound and the isolation range', () => {
    const out = ungroupWithoutTaxonomy(fixtureF(), ISOLATION_PAIR, R);
    if (out.error !== null) {
      assert.ok(out.error instanceof TypeError, `a refusal is a TypeError, got ${out.error}`);
      return;
    }
    assert.deepEqual(out.report.questions, []);
    assert.deepEqual(slotView(slotOf(out.rebased.plan, 'A', 'A3')), [null, 120, 'plan', 'plan']);
    assert.deepEqual(slotView(slotOf(out.rebased.plan, 'A', 'A4')), [null, 120, 'plan', 'plan']);
  });

  test('without the taxonomy, under disjoint ranges: no rest fits both classes, so reconcile either refuses with a TypeError or still gives each member of the isolation pair a plan rest inside isolation [60, 120]; the compound range\'s 150 s would be a plan rest C16 rejects, an engine bug (section 9)', () => {
    const out = ungroupWithoutTaxonomy(fixtureF(), ISOLATION_PAIR, DISJOINT);
    if (out.error !== null) {
      assert.ok(out.error instanceof TypeError, `a refusal is a TypeError, got ${out.error}`);
      return;
    }
    for (const key of ['A3', 'A4']) {
      const slot = slotOf(out.rebased.plan, 'A', key);
      assert.equal(slot.restSource, 'plan');
      assert.ok(slot.restSeconds >= 60 && slot.restSeconds <= 120, `${key}'s plan rest ${slot.restSeconds} s lies in its class's range [60, 120]`);
    }
  });
});

describe('supersetSource (2.4 step 4; DESIGN.md 6c, 8.1 change 96)', () => {
  const view = (s) => [s.key, s.supersetGroup, s.supersetSource, s.restSeconds, s.restSource];

  test('an app edit that groups RDL and Lying Leg Curl gives both supersetSource user and superset 0; their rests and every other slot keep their values and sources', () => {
    const plan = fixtureF();
    const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { exOf(c, T.RDL).supersetId = 0; exOf(c, T.LEG_CURL).supersetId = 0; }) });
    assert.deepEqual(report.questions, [], 'a superset edit is adopted (E1); C17 asks in phase 4 when it rejects the pair');
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    assert.deepEqual(sessionOf(rebased.plan, 'B').slots.map(view), [
      ['B0', null, 'plan', 180, 'plan'],
      ['B1', null, 'plan', 120, 'plan'],
      ['B2', 0, 'user', 150, 'plan'],
      ['B3', 0, 'user', 90, 'plan'],
    ]);
    for (const s of sessionOf(rebased.plan, 'A').slots) assert.equal(s.supersetSource, 'plan', `${s.key} keeps its source`);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  function swapCurl(edit = null) {
    const plan = fixtureF(edit);
    const C = currentOf(plan, 'A', LATER, (c) => {
      c.exercises[4] = { templateId: T.TRICEPS_ROPE, trackKey: null, supersetId: 0, restSeconds: 90, note: null, sets: [0, 1, 2].map(() => nset('normal', 25, null, [10, 12])) };
    });
    const report = reportFor(plan, { A: C });
    return { plan, report, rebased: rebase(plan, report, answersFile(plan, report, {})) };
  }

  test('an exercise swapped into a pair takes the replaced slot\'s pair and supersetSource: Triceps Rope Pushdown in Curl\'s place is slot A5, paired with Lateral Raise (plan)', () => {
    const { report, rebased } = swapCurl();
    assert.deepEqual(report.questions, []);
    assert.deepEqual(slotKeys(rebased.plan, 'A'), ['A0', 'A1', 'A2', 'A3', 'A5']);
    const a5 = slotOf(rebased.plan, 'A', 'A5');
    assert.deepEqual([a5.templateId, a5.supersetGroup, a5.supersetSource], [T.TRICEPS_ROPE, 0, 'plan']);
    assert.deepEqual([a5.restSeconds, a5.restSource], [90, 'user'], 'the rest of an exercise swapped in is the user\'s');
    assert.deepEqual(view(slotOf(rebased.plan, 'A', 'A3')), ['A3', 0, 'plan', 0, 'plan']);
    assert.deepEqual(swapIns(rebased).map((a) => a.replaces), ['A4']);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('a pair the user formed in an earlier run passes supersetSource user to the exercise swapped into it', () => {
    const { rebased } = swapCurl((spec) => {
      for (const s of spec.sessions[0].slots.slice(3)) s.ssSource = 'user';
    });
    assert.deepEqual([slotOf(rebased.plan, 'A', 'A3').supersetSource, slotOf(rebased.plan, 'A', 'A5').supersetSource], ['user', 'user']);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('an unrelated adopted edit leaves a pair the user formed in an earlier run as it is: both members keep superset 0 and supersetSource user', () => {
    const plan = fixtureF((spec) => {
      const b = spec.sessions[1];
      b.slots[2] = { ...b.slots[2], ss: 0, ssSource: 'user' };
      b.slots[3] = { ...b.slots[3], ss: 0, ssSource: 'user' };
    });
    assert.deepEqual(planProblems(plan), []);
    const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { exOf(c, T.SQUAT).restSeconds = 150; }) });
    assert.deepEqual(report.questions, []);
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    assert.deepEqual(sessionOf(rebased.plan, 'B').slots.map(view), [
      ['B0', null, 'plan', 150, 'user'],
      ['B1', null, 'plan', 120, 'plan'],
      ['B2', 0, 'user', 150, 'plan'],
      ['B3', 0, 'user', 90, 'plan'],
    ]);
  });

  test('an exercise added in the app sits outside any pair: slot B4 with supersetSource plan, its rest the user\'s, on a new track that needs targets and replaces nothing', () => {
    const plan = fixtureF();
    const face = { templateId: T.FACE_PULL, trackKey: null, supersetId: null, restSeconds: 60, note: null, sets: [0, 1, 2].map(() => nset('normal', 20, null, [12, 15])) };
    const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { c.exercises.push(face); }) });
    assert.deepEqual(report.questions, []);
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    assert.deepEqual(slotKeys(rebased.plan, 'B'), ['B0', 'B1', 'B2', 'B3', 'B4']);
    assert.deepEqual(view(slotOf(rebased.plan, 'B', 'B4')), ['B4', null, 'plan', 60, 'user']);
    assert.equal(slotOf(rebased.plan, 'B', 'B4').templateId, T.FACE_PULL);
    const ins = swapIns(rebased);
    assert.equal(ins.length, 1);
    assert.equal(ins[0].replaces ?? null, null, 'an addition replaces no slot');
    assert.deepEqual(rebased.adoptedSlots, ['B4']);
    assert.deepEqual(planProblems(rebased.plan), []);
  });
});

// D-091 (BRIEF §6 Experience; R-06-057): a beginner's loaded compound anchor lift is linear, and every swap-in reads the
// anchor of the slot it takes (progression design 2.22, `anchorOf`: a slot whose origin is `slotType` anchor). An
// exercise swapped in in the app takes the place of the slot it replaced, so its new slot keeps that slot's knee, hip,
// push or pull anchor, as an exercise the engine swaps in keeps its slot's origin; without it a later engine swap-in
// into that slot could not see the anchor and would put a beginner's anchor lift on double progression. A swap for a
// slot that fills no anchor, and every addition, is `adopted`.
describe('an exercise swapped in in the app keeps the anchor of the slot it replaced (D-091)', () => {
  const anchored = (session, index, anchor) => (p) => {
    p.prescription.sessions[session].slots[index].origin = { slotType: 'anchor', anchor };
  };

  test('Hack Squat swapped in for Leg Press, B\'s knee anchor: slot B4\'s origin is that knee anchor', () => {
    const { plan, report } = e7(anchored(1, 1, 'knee'));
    const rebased = rebaseWith(plan, report, ['removal', 'Put them back']);
    const b4 = slotOf(rebased.plan, 'B', 'B4');
    assert.deepEqual([b4.templateId, b4.managed], [T.HACK_SQUAT, true]);
    assert.deepEqual(b4.origin, { slotType: 'anchor', anchor: 'knee' });
    assert.deepEqual(swapIns(rebased).map((a) => a.replaces), ['B1']);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('the same swap for a Leg Press that fills no anchor (a count slot): slot B4 is adopted', () => {
    const { plan, report } = e7();
    assert.deepEqual(slotOf(plan, 'B', 'B1').origin, { slotType: 'count' }, 'test setup: fixture F\'s slots fill no anchor');
    const rebased = rebaseWith(plan, report, ['removal', 'Put them back']);
    assert.deepEqual(slotOf(rebased.plan, 'B', 'B4').origin, { slotType: 'adopted' });
  });

  test('an exercise added in the app replaces no slot and is adopted, even beside an anchor', () => {
    const plan = fixtureF(null);
    anchored(1, 1, 'knee')(plan);
    const face = { templateId: T.FACE_PULL, trackKey: null, supersetId: null, restSeconds: 60, note: null, sets: [0, 1, 2].map(() => nset('normal', 20, null, [12, 15])) };
    const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { c.exercises.push(face); }) });
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    assert.deepEqual(slotOf(rebased.plan, 'B', 'B4').origin, { slotType: 'adopted' });
    assert.deepEqual(slotOf(rebased.plan, 'B', 'B1').origin, { slotType: 'anchor', anchor: 'knee' }, 'the kept anchor is unchanged');
  });

  test('Seated Leg Curl swapped in for RDL, B\'s hip anchor, with a failure set: the anchor stays with slot B4 whether "Put plan\'s back" keeps it managed or "Keep mine unmanaged" leaves it the user\'s', () => {
    const plan = fixtureF(null);
    anchored(1, 2, 'hip')(plan);
    for (const label of ["Put plan's back", 'Keep mine unmanaged']) {
      const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { c.exercises[2] = seatedWithFailure(); }) });
      const rebased = rebaseWith(plan, report, ['set-type', label]);
      const b4 = slotOf(rebased.plan, 'B', 'B4');
      assert.deepEqual([b4.templateId, b4.managed], [T.SEATED_LEG_CURL, label === "Put plan's back"], label);
      assert.deepEqual(b4.origin, { slotType: 'anchor', anchor: 'hip' }, label);
      assert.deepEqual(planProblems(rebased.plan), [], label);
    }
  });

  test('a second app swap of that slot carries the anchor on: Leg Press -> Hack Squat (B4) -> Leg Extension (B5)', () => {
    const { plan, report } = e7(anchored(1, 1, 'knee'));
    const first = rebaseWith(plan, report, ['removal', 'Put them back']);
    // The next run's head: the first run's rebased plan with B's baseline now Hevy's routine as that run wrote it.
    const head = structuredClone(first.plan);
    head.runtime.pushed.B.baseline = structuredClone(statusOf(first, 'B').acknowledge);
    const C = currentOf(head, 'B', '2026-11-26T08:00:00.000Z', (c) => {
      const at = c.exercises.findIndex((e) => e.templateId === T.HACK_SQUAT);
      c.exercises[at] = { ...c.exercises[at], templateId: T.LEG_EXTENSION, trackKey: null, sets: [0, 1, 2].map(() => nset('normal', 50, null, [10, 15])) };
    });
    const second = reconcile(head, workoutCache(), readsFor(head, { B: C }), reconcileCtx(head, { runId: 'run-0008' }));
    const rebased = rebase(head, second, answersFile(head, second, {}));
    const b5 = slotOf(rebased.plan, 'B', 'B5');
    assert.deepEqual([b5.templateId, b5.origin], [T.LEG_EXTENSION, { slotType: 'anchor', anchor: 'knee' }]);
    assert.deepEqual(swapIns(rebased).map((a) => a.replaces), ['B4']);
  });

  // The next run's engine swap-in reads the origin this rebase gave the slot (recalculate.mjs `anchorOf`). The head, on
  // the progression tests' toy database: a beginner with Bench Press (Barbell) as each session's push anchor and Leg
  // Press as A's and C's knee anchor, all linear; in B the user swapped Leg Press for Squat (Barbell) in the app in an
  // earlier run, so B2 holds the squat with the origin the rebase gives such a swap. This run the user asks to swap the
  // squat for Goblet Squat (an accessory-role squat): in the knee anchor it is a main lift, linear at
  // rx.linear.repsOther; with the origin of a swap for a slot that fills no anchor it is double progression.
  for (const anchor of [true, false]) {
    test(`a later engine swap-in reads it: a beginner's Goblet Squat requested for the slot an app swap gave Squat (Barbell) is ${anchor ? 'linear in Leg Press\'s knee anchor' : 'double when the slot filled no anchor'}`, () => {
      const { plan, report } = e7(anchor ? anchored(1, 1, 'knee') : null);
      const origin = slotOf(rebaseWith(plan, report, ['removal', 'Put them back']).plan, 'B', 'B4').origin;
      assert.deepEqual(origin, anchor ? { slotType: 'anchor', anchor: 'knee' } : { slotType: 'adopted' }, 'the rebase\'s origin for the app swap');
      const P = progress;
      const T2 = (id) => P.toyEntry(id).hevy.templateId;
      const LAST = '2026-11-20T17:00:00Z';
      const knee = anchor ? { slotType: 'anchor', anchor: 'knee' } : { slotType: 'rotation' };
      const linear = { method: 'linear', grid: P.GRID.BAR, range: [8, 8], effort: [2, 3], target: 8, lastExposureAt: LAST };
      const tracks = [
        P.makeTrack({ templateId: T2('bench_press_barbell'), entryId: 'bench_press_barbell', ...linear, load: 6000, slots: ['A0', 'B0', 'C0'] }),
        P.makeTrack({ templateId: T2('leg_press'), entryId: 'leg_press', ...linear, load: 10000, slots: ['A1', 'C1'], role: 'accessory' }),
        P.makeTrack({ templateId: T2('squat_barbell'), entryId: 'squat_barbell', ...linear, load: 6000, slots: ['B2'] }),
      ];
      const at = (key, entryId, extra) => P.makeSlot({ key, entryId, templateId: T2(entryId), scheme: 'linear', ...extra });
      const squat = { ...at('B2', 'squat_barbell', { restSource: 'user' }), origin: structuredClone(origin) };
      const sessions = [
        P.makeSession('A', [at('A0', 'bench_press_barbell', { slotType: 'anchor', anchor: 'push' }), at('A1', 'leg_press', knee)]),
        P.makeSession('B', [at('B0', 'bench_press_barbell', { slotType: 'anchor', anchor: 'push' }), squat]),
        P.makeSession('C', [at('C0', 'bench_press_barbell', { slotType: 'anchor', anchor: 'push' }), at('C1', 'leg_press', knee)]),
      ];
      const head = P.makePlan({
        tracks, sessions, profile: { experience: { stated: 'beginner', confirmed: 'beginner', returning: false } },
        planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: '2026-09-01T10:00:00Z' }, header: { createdAt: '2026-11-21T09:00:00Z' },
      });
      const candidate = P.runRecalc({ plan: head, exposures: [], runAt: '2026-11-24T09:00:00Z', requests: [{ kind: 'SWAP', slot: 'B2', reason: 'dislike', entryId: 'goblet_squat' }] });
      const slots = candidate.plan.prescription.sessions.flatMap((s) => s.slots).filter((s) => s.entryId === 'goblet_squat');
      assert.equal(slots.length, 1, 'the requested swap was made');
      const track = candidate.plan.prescription.tracks[slots[0].trackId];
      const want = anchor ? 'linear' : 'double';
      assert.deepEqual([track.method, slots[0].scheme], [want, want]);
      if (anchor) {
        const reps = P.R.get('rx.linear').repsOther;
        assert.deepEqual(track.base.repRange, [reps, reps]);
        assert.deepEqual(slots[0].origin, { slotType: 'anchor', anchor: 'knee' }, 'the engine\'s swap keeps the slot\'s anchor');
      }
    });
  }
});

describe('Rebased (DESIGN.md 4.13)', () => {
  const KEYS = ['planId', 'runId', 'plan', 'exposures', 'pinned', 'adopted', 'adoptedSlots', 'repairs', 'skipped', 'evidenceOnly', 'workouts', 'questions', 'routines', 'policy'];

  test('rebase returns the fourteen fields of Rebased; questions is always empty, routines has one entry per active routine, policy is the run\'s sync.policy', () => {
    const { plan, report } = e7();
    const rebased = rebaseWith(plan, report, ['removal', 'Put them back']);
    for (const key of KEYS) assert.ok(Object.hasOwn(rebased, key), `Rebased.${key}`);
    for (const key of KEYS.filter((k) => !['planId', 'runId', 'plan', 'policy'].includes(k))) assert.ok(Array.isArray(rebased[key]), `Rebased.${key} is a list`);
    assert.equal(rebased.planId, plan.planId);
    assert.equal(rebased.runId, report.runId);
    assert.deepEqual(rebased.questions, []);
    const routines = [...rebased.routines].sort((p, q) => (p.session < q.session ? -1 : 1)).map((r) => [r.session, r.routineId, r.status]);
    assert.deepEqual(routines, [['A', 'routine-A', 'resolved'], ['B', 'routine-B', 'resolved'], ['C', 'routine-C', 'resolved']]);
    assert.deepEqual(rebased.policy, plan.runtime.sync.policy);
    assert.deepEqual(rebased.plan.runtime.sync.policy, rebased.policy);
    assert.deepEqual(rebased.workouts.find((w) => w.id === 'w-103'), { id: 'w-103', startTime: '2026-11-24T18:15:00.000Z', endTime: '2026-11-24T19:15:00.000Z', routineId: 'routine-B' }, 'the time-cap signal\'s plan workouts (progression design 2.13)');
  });

  test('an unanswered routine is skipped with the ids of the questions left open, which never reach Rebased.questions', () => {
    const { plan, report } = e7();
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    const b = statusOf(rebased, 'B');
    assert.equal(b.status, 'skipped');
    assert.deepEqual(b.questions, questionsOf(report, 'removal').map((q) => q.id));
    assert.deepEqual(rebased.questions, []);
  });

  test('"Not now" on a deleted routine skips it with that question\'s id listed', () => {
    const plan = fixtureF();
    const report = reportFor(plan, { A: 'deleted' });
    const rebased = rebaseWith(plan, report, ['deleted', 'Not now']);
    assert.deepEqual([statusOf(rebased, 'A').status, statusOf(rebased, 'A').questions], ['skipped', questionsOf(report, 'deleted').map((q) => q.id)]);
  });
});

describe('the template type of an exercise swapped in or added in the app: the catalog, then the database, then the plan\'s slots, never its sets (DESIGN.md 4.13 reconcile ctx)', () => {
  const weighted = () => [0, 1, 2].map(() => nset('normal', 40, null, [10, 12]));

  function addToB(templateId, sets, ctx = {}) {
    const plan = fixtureF();
    const added = { templateId, trackKey: null, supersetId: null, restSeconds: 90, note: null, sets };
    const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { c.exercises.push(added); }) }, workoutCache(), ctx);
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    assert.equal(rebased.adoptedSlots.length, 1, 'one slot added in the app');
    const ins = swapIns(rebased);
    return { rebased, slot: slotOf(rebased.plan, 'B', rebased.adoptedSlots[0]), item: ins.length === 1 ? ins[0] : null, ins };
  }

  test('a custom template the catalog holds and the database does not: the catalog\'s type, no database entry', () => {
    const { rebased, slot, item } = addToB(CUSTOM_TEMPLATE, weighted());
    assert.deepEqual([slot.key, slot.templateId, slot.templateType, slot.entryId], ['B4', CUSTOM_TEMPLATE, 'weight_reps', null]);
    assert.ok(item, 'one adopted item needs targets');
    assert.notEqual(item.typeUnknown, true);
    assert.equal(rebased.plan.prescription.tracks[slot.trackId].templateType, 'weight_reps');
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('a template the catalog lacks and the database holds: the database entry\'s type and id', () => {
    const catalog = toyCatalog();
    catalog.templates = catalog.templates.filter((t) => t.id !== T.FACE_PULL);
    const { slot, item } = addToB(T.FACE_PULL, weighted(), { catalog });
    assert.deepEqual([slot.templateType, slot.entryId], ['weight_reps', 'face_pull_cable']);
    assert.ok(item, 'one adopted item needs targets');
    assert.notEqual(item.typeUnknown, true);
  });

  test('local-only mode (catalog null): the database gives the type and entry', () => {
    const { slot, item } = addToB(T.FACE_PULL, weighted(), { catalog: null });
    assert.deepEqual([slot.templateType, slot.entryId], ['weight_reps', 'face_pull_cable']);
    assert.ok(item, 'one adopted item needs targets');
    assert.notEqual(item.typeUnknown, true);
  });

  test('a template neither holds that the plan prescribes: the type of the plan\'s own slot of that template, Pull Up (Assisted) bodyweight_assisted, although Hevy shows 20 kg', () => {
    const db = { ...toyDb(), entries: new Map(), byTemplate: new Map() };
    const catalog = { ...toyCatalog(), templates: [] };
    const { slot, item } = addToB(T.PULL_UP_ASSISTED, [0, 1, 2].map(() => nset('normal', 20, null, [6, 10])), { catalog, db });
    assert.equal(slot.templateType, 'bodyweight_assisted');
    assert.ok(item, 'one adopted item needs targets');
    assert.notEqual(item.typeUnknown, true);
  });

  test('a template no source knows: planned unloaded as reps_only and flagged typeUnknown, never weight_reps guessed from the 40 kg Hevy prefilled', () => {
    const { rebased, slot, item } = addToB('UNKNOWN-TPL-1', weighted());
    assert.ok(item, 'one adopted item needs targets');
    assert.equal(item.typeUnknown, true);
    assert.equal(item.needsTargets, true);
    assert.deepEqual([slot.templateType, slot.entryId], ['reps_only', null]);
    const track = rebased.plan.prescription.tracks[slot.trackId];
    assert.deepEqual([track.templateType, track.rx.load], ['reps_only', null], 'planned unloaded');
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('a template whose type cannot be planned (Running, distance_duration in the catalog): flagged unmanaged, and its slot is unmanaged', () => {
    const { rebased, slot } = addToB(T.RUNNING, [nset('normal', null, null, null, { durationSeconds: 1200, distanceMeters: 3000 })]);
    assert.ok(rebased.adopted.some((a) => a.unmanaged === true), 'the adopted addition is flagged unmanaged');
    assert.equal(slot.managed, false, 'copied unchanged into every write, never prescribed');
    assert.deepEqual(planProblems(rebased.plan), []);
  });
});

describe('per-set values on a top set plus back-off track (2.4 step 3; DESIGN.md 16.4 #27)', () => {
  /** Fixture F with Squat B0 on a top_backoff track: one top set 3-5 at 100 kg, then three back-off sets 5-6 at 90 kg. */
  function topBackoffPlan() {
    const plan = fixtureF((spec) => {
      Object.assign(spec.sessions[1].slots[0], { range: [3, 5], sets: 4, method: 'top_backoff' });
    });
    const track = plan.prescription.tracks['tr-D04AC939-1'];
    track.base = { ...track.base, sets: 4, repRange: [3, 5] };
    track.rx = { ...track.rx, sets: 4, repRange: [3, 5], target: 3, topSet: { repRange: [3, 5], target: 3 }, backoff: { sets: 3, repRange: [5, 6], load: 9000 } };
    const squat = plan.runtime.pushed.B.baseline.exercises[0];
    for (const s of squat.sets.slice(2)) Object.assign(s, { weightKg: 90, repRange: { start: 5, end: 6 } });
    return plan;
  }

  function backoffEdit(kgs) {
    const plan = topBackoffPlan();
    const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { exOf(c, T.SQUAT).sets.slice(2).forEach((s, i) => { s.weightKg = kgs[i]; }); }) });
    assert.deepEqual(report.questions, [], 'easier values with no workout since the baseline are edits (V5)');
    return { plan, rebased: rebase(plan, report, answersFile(plan, report, {})) };
  }

  test('the head conforms to the plan schema', () => {
    assert.deepEqual(planProblems(topBackoffPlan()), []);
  });

  test('back-off sets edited to 87.5 kg: the back-off load becomes 8750, the top load stays 10000, the track is pinned, and the rebased plan conforms to the schema (no bp in rx.backoff)', () => {
    const { rebased } = backoffEdit([87.5, 87.5, 87.5]);
    const rx = rebased.plan.prescription.tracks['tr-D04AC939-1'].rx;
    assert.deepEqual([rx.load, rx.backoff.load, rx.backoff.sets, rx.backoff.repRange], [10000, 8750, 3, [5, 6]]);
    assert.deepEqual(rx.topSet, { repRange: [3, 5], target: 3 });
    assert.deepEqual(rebased.pinned, ['tr-D04AC939-1']);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('back-off sets edited to different loads: the easiest back-off value (85 kg) becomes the back-off load', () => {
    const { rebased } = backoffEdit([87.5, 85, 87.5]);
    const rx = rebased.plan.prescription.tracks['tr-D04AC939-1'].rx;
    assert.deepEqual([rx.load, rx.backoff.load], [10000, 8500]);
    assert.deepEqual(planProblems(rebased.plan), []);
  });
});

describe('set types the plan file cannot hold: the set-type question\'s answers (DESIGN.md 16.4 #27, 5.3)', () => {
  function failureOnBench(type = 'failure') {
    const plan = fixtureF();
    const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, (c) => { exOf(c, T.BENCH).sets[2].type = type; }) });
    return { plan, report };
  }

  test('"Put plan\'s back": routine-A is resolved, Bench stays managed on its track with the plan\'s three normal sets', () => {
    const { plan, report } = failureOnBench();
    const rebased = rebaseWith(plan, report, ['set-type', "Put plan's back"]);
    assert.equal(statusOf(rebased, 'A').status, 'resolved');
    const a0 = slotOf(rebased.plan, 'A', 'A0');
    assert.deepEqual([a0.managed, a0.trackId], [true, 'tr-79D0BB3A-1']);
    assert.deepEqual(rebased.plan.prescription.tracks['tr-79D0BB3A-1'].rx, plan.prescription.tracks['tr-79D0BB3A-1'].rx);
  });

  test('"Keep mine unmanaged": Bench stays in its place, no longer managed', () => {
    const { plan, report } = failureOnBench('dropset');
    const rebased = rebaseWith(plan, report, ['set-type', 'Keep mine unmanaged']);
    assert.equal(statusOf(rebased, 'A').status, 'resolved');
    assert.deepEqual(slotKeys(rebased.plan, 'A'), ['A0', 'A1', 'A2', 'A3', 'A4']);
    assert.equal(slotOf(rebased.plan, 'A', 'A0').managed, false);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('unanswered: routine-A is skipped and nothing of it changes', () => {
    const { plan, report } = failureOnBench();
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    assert.equal(statusOf(rebased, 'A').status, 'skipped');
    assert.deepEqual(sessionOf(rebased.plan, 'A'), sessionOf(plan, 'A'));
  });
});

/** Seated Leg Curl (Machine) as the user swaps it in for Romanian Deadlift (B2): two normal sets and a failure set. */
const seatedWithFailure = () => appExercise(T.SEATED_LEG_CURL, [nset('normal', 40, null, [10, 12]), nset('normal', 40, null, [10, 12]), nset('failure', 40, null, [10, 12])]);
/** Face Pull as the user adds it to routine-B: two normal sets and a drop set. */
const faceWithDropSet = () => appExercise(T.FACE_PULL, [nset('normal', 20, null, [12, 15]), nset('normal', 20, null, [12, 15]), nset('dropset', 15, null, [12, 15])], { restSeconds: 60 });
/** Plank (duration) as the user adds it to routine-B: a 20 s warm-up, then two 45 s sets. */
const plankWithWarmup = () => appExercise(T.PLANK, [tset('warmup', 20), tset('normal', 45), tset('normal', 45)], { restSeconds: 60 });

describe('the set-type answers beyond a set retyped on Bench (DESIGN.md 16.4 #27, 5.3; C6): an exercise swapped in or added stays adopted, "Put plan\'s back" keeping only the sets the plan can hold and "Keep mine unmanaged" making it the user\'s', () => {
  function answered(plan, key, edit, label) {
    const report = reportFor(plan, { [key]: currentOf(plan, key, LATER, edit) });
    const rebased = rebaseWith(plan, report, ['set-type', label]);
    assert.equal(statusOf(rebased, key).status, 'resolved');
    return rebased;
  }

  /** Hevy's exercise of a template in the state the rebase acknowledges: its slot key (null when unmanaged) and set types. */
  function acknowledged(rebased, key, templateId) {
    const found = statusOf(rebased, key).acknowledge.exercises.find((e) => e.templateId === templateId);
    assert.ok(found, `the acknowledged state holds ${templateId}`);
    return [found.trackKey, found.sets.map((s) => s.type)];
  }

  const counts = (rebased, key) => {
    const s = sessionOf(rebased.plan, key);
    return [s.agreedCount, s.slots.filter((x) => x.managed !== false).length];
  };

  test('Seated Leg Curl swapped in for RDL with a failure set, "Put plan\'s back": the swap stays adopted as slot B4, managed on a new calibrating track with the two normal sets, the failure set left out; RDL\'s track is retired, and agreedCount stays 4', () => {
    const plan = fixtureF();
    const rebased = answered(plan, 'B', (c) => { c.exercises[2] = seatedWithFailure(); }, "Put plan's back");
    assert.deepEqual(slotKeys(rebased.plan, 'B'), ['B0', 'B1', 'B4', 'B3']);
    const b4 = slotOf(rebased.plan, 'B', 'B4');
    assert.deepEqual([b4.templateId, b4.managed, b4.warmups], [T.SEATED_LEG_CURL, true, []]);
    const track = rebased.plan.prescription.tracks[b4.trackId];
    assert.deepEqual([track.state, track.rx.sets, track.base.sets], ['CALIBRATING', 2, 2]);
    assert.equal(rebased.plan.prescription.tracks['tr-2B4B7310-1'].state, 'RETIRED');
    const ins = swapIns(rebased);
    assert.deepEqual(ins.map((a) => [a.replaces, a.unmanaged === true]), [['B2', false]]);
    assert.deepEqual(counts(rebased, 'B'), [4, 4]);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('the same swap, "Keep mine unmanaged": slot B4 is the user\'s, unmanaged, with Hevy\'s three sets kept as they are (the failure set included) and counted by a retired stand-in track; RDL\'s track is retired, and agreedCount becomes 3', () => {
    const plan = fixtureF();
    const rebased = answered(plan, 'B', (c) => { c.exercises[2] = seatedWithFailure(); }, 'Keep mine unmanaged');
    assert.deepEqual(slotKeys(rebased.plan, 'B'), ['B0', 'B1', 'B4', 'B3']);
    const b4 = slotOf(rebased.plan, 'B', 'B4');
    assert.deepEqual([b4.templateId, b4.managed], [T.SEATED_LEG_CURL, false]);
    const track = rebased.plan.prescription.tracks[b4.trackId];
    assert.deepEqual([track.state, track.rx.sets], ['RETIRED', 3]);
    assert.deepEqual(acknowledged(rebased, 'B', T.SEATED_LEG_CURL), [null, ['normal', 'normal', 'failure']]);
    assert.equal(rebased.plan.prescription.tracks['tr-2B4B7310-1'].state, 'RETIRED');
    assert.deepEqual(swapIns(rebased).map((a) => [a.replaces, a.unmanaged === true]), [['B2', true]]);
    assert.deepEqual(counts(rebased, 'B'), [3, 3]);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('Face Pull added with a drop set: "Put plan\'s back" makes slot B4 managed with the two normal sets (agreedCount 5); "Keep mine unmanaged" leaves it the user\'s with Hevy\'s three sets (agreedCount 4)', () => {
    const plan = fixtureF();
    const back = answered(plan, 'B', (c) => { c.exercises.push(faceWithDropSet()); }, "Put plan's back");
    const b4 = slotOf(back.plan, 'B', 'B4');
    assert.deepEqual([b4.templateId, b4.managed, back.plan.prescription.tracks[b4.trackId].rx.sets], [T.FACE_PULL, true, 2]);
    assert.deepEqual(counts(back, 'B'), [5, 5]);
    assert.deepEqual(planProblems(back.plan), []);
    const mine = answered(plan, 'B', (c) => { c.exercises.push(faceWithDropSet()); }, 'Keep mine unmanaged');
    assert.equal(slotOf(mine.plan, 'B', 'B4').managed, false);
    assert.deepEqual(acknowledged(mine, 'B', T.FACE_PULL), [null, ['normal', 'normal', 'dropset']]);
    assert.deepEqual(counts(mine, 'B'), [4, 4]);
    assert.deepEqual(planProblems(mine.plan), []);
  });

  test('a failure set added after Bench\'s three sets: "Put plan\'s back" leaves it out, so Bench keeps the plan\'s track unchanged and unpinned; "Keep mine unmanaged" leaves Bench the user\'s with Hevy\'s four sets, its track retired (agreedCount 4)', () => {
    const plan = fixtureF();
    const edit = (c) => { exOf(c, T.BENCH).sets.push(nset('failure', 80, null, [6, 10])); };
    const back = answered(plan, 'A', edit, "Put plan's back");
    assert.equal(slotOf(back.plan, 'A', 'A0').managed, true);
    assert.deepEqual(back.plan.prescription.tracks['tr-79D0BB3A-1'], plan.prescription.tracks['tr-79D0BB3A-1']);
    assert.deepEqual(back.pinned, []);
    assert.deepEqual(counts(back, 'A'), [5, 5]);
    const mine = answered(plan, 'A', edit, 'Keep mine unmanaged');
    assert.deepEqual(slotKeys(mine.plan, 'A'), ['A0', 'A1', 'A2', 'A3', 'A4']);
    assert.equal(slotOf(mine.plan, 'A', 'A0').managed, false);
    assert.equal(mine.plan.prescription.tracks['tr-79D0BB3A-1'].state, 'RETIRED');
    assert.deepEqual(acknowledged(mine, 'A', T.BENCH), [null, ['normal', 'normal', 'normal', 'failure']]);
    assert.deepEqual(counts(mine, 'A'), [4, 4]);
    assert.deepEqual(planProblems(mine.plan), []);
  });

  test('a normal set and then a failure set added to Bench, "Put plan\'s back": the added normal set is adopted as a fourth working set and the failure set is left out; the load stays the plan\'s', () => {
    const plan = fixtureF();
    const rebased = answered(plan, 'A', (c) => { exOf(c, T.BENCH).sets.push(nset('normal', 80, null, [6, 10]), nset('failure', 80, null, [6, 10])); }, "Put plan's back");
    const track = rebased.plan.prescription.tracks['tr-79D0BB3A-1'];
    assert.deepEqual([track.rx.sets, track.rx.load, track.rx.repRange], [4, 8000, [6, 10]]);
    assert.equal(slotOf(rebased.plan, 'A', 'A0').managed, true);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('Pull Up (Assisted)\'s first set retyped to a warm-up: "Put plan\'s back" gives it back as a working set, so the slot holds no ramp set and the track keeps the plan\'s three sets at 20 kg of assistance; "Keep mine unmanaged" leaves Hevy\'s warm-up and two sets the user\'s (agreedCount 2)', () => {
    const plan = fixtureF();
    const edit = (c) => { exOf(c, T.PULL_UP_ASSISTED).sets[0].type = 'warmup'; };
    const back = answered(plan, 'C', edit, "Put plan's back");
    const c2 = slotOf(back.plan, 'C', 'C2');
    assert.deepEqual([c2.managed, c2.warmups], [true, []]);
    assert.deepEqual(back.plan.prescription.tracks['tr-2C37EC5E-1'], plan.prescription.tracks['tr-2C37EC5E-1']);
    assert.deepEqual(back.pinned, []);
    const mine = answered(plan, 'C', edit, 'Keep mine unmanaged');
    assert.equal(slotOf(mine.plan, 'C', 'C2').managed, false);
    assert.deepEqual(acknowledged(mine, 'C', T.PULL_UP_ASSISTED), [null, ['warmup', 'normal', 'normal']]);
    assert.deepEqual(counts(mine, 'C'), [2, 2]);
    assert.deepEqual(planProblems(mine.plan), []);
  });

  test('a warm-up added before Pull Up (Assisted)\'s working sets: "Put plan\'s back" keeps the exercise managed with no ramp set and the plan\'s 20 kg of assistance, the 40 kg typed on the warm-up not adopted; "Keep mine unmanaged" leaves Hevy\'s four sets the user\'s', () => {
    const plan = fixtureF();
    const edit = (c) => { exOf(c, T.PULL_UP_ASSISTED).sets.unshift(nset('warmup', 40, null, [5, 5])); };
    const back = answered(plan, 'C', edit, "Put plan's back");
    const c2 = slotOf(back.plan, 'C', 'C2');
    assert.deepEqual([c2.managed, c2.warmups], [true, []]);
    const track = back.plan.prescription.tracks['tr-2C37EC5E-1'];
    assert.deepEqual([track.rx.load, track.rx.repRange, track.state], [2000, [6, 10], plan.prescription.tracks['tr-2C37EC5E-1'].state]);
    assert.deepEqual(back.pinned, []);
    const mine = answered(plan, 'C', edit, 'Keep mine unmanaged');
    assert.equal(slotOf(mine.plan, 'C', 'C2').managed, false);
    assert.deepEqual(acknowledged(mine, 'C', T.PULL_UP_ASSISTED), [null, ['warmup', 'normal', 'normal', 'normal']]);
    assert.deepEqual(counts(mine, 'C'), [2, 2]);
  });

  test('Plank added with a warm-up: "Put plan\'s back" makes slot B4 a managed duration slot with no ramp set and the two 45 s sets (agreedCount 5); "Keep mine unmanaged" leaves Hevy\'s warm-up and two sets the user\'s (agreedCount 4)', () => {
    const plan = fixtureF();
    const back = answered(plan, 'B', (c) => { c.exercises.push(plankWithWarmup()); }, "Put plan's back");
    const b4 = slotOf(back.plan, 'B', 'B4');
    assert.deepEqual([b4.templateId, b4.templateType, b4.managed, b4.warmups], [T.PLANK, 'duration', true, []]);
    const track = back.plan.prescription.tracks[b4.trackId];
    assert.deepEqual([track.state, track.method, track.rx.sets, track.rx.durationSec, track.rx.repRange], ['CALIBRATING', 'duration', 2, 45, null]);
    assert.deepEqual(counts(back, 'B'), [5, 5]);
    assert.deepEqual(planProblems(back.plan), []);
    const mine = answered(plan, 'B', (c) => { c.exercises.push(plankWithWarmup()); }, 'Keep mine unmanaged');
    assert.deepEqual([slotOf(mine.plan, 'B', 'B4').templateId, slotOf(mine.plan, 'B', 'B4').managed], [T.PLANK, false]);
    assert.deepEqual(acknowledged(mine, 'B', T.PLANK), [null, ['warmup', 'normal', 'normal']]);
    assert.deepEqual(counts(mine, 'B'), [4, 4]);
    assert.deepEqual(planProblems(mine.plan), []);
  });

  test('Squat on two ramp sets, the first retyped to a working set and the second to a drop set: "Put plan\'s back" gives both back, so the slot keeps the plan\'s two ramp sets and the track its three working sets, with nothing of the edit adopted; "Keep mine unmanaged" leaves Hevy\'s sets the user\'s (agreedCount 3)', () => {
    const plan = twoRampSquatPlan();
    assert.deepEqual(planProblems(plan), [], 'the head conforms to the plan schema');
    const edit = (c) => {
      exOf(c, T.SQUAT).sets[0].type = 'normal';
      exOf(c, T.SQUAT).sets[1].type = 'dropset';
    };
    const back = answered(plan, 'B', edit, "Put plan's back");
    const b0 = slotOf(back.plan, 'B', 'B0');
    assert.deepEqual([b0.managed, b0.warmups], [true, [{ reps: 8, loadPct: 50 }, { reps: 5, loadPct: 70 }]]);
    assert.deepEqual(back.plan.prescription.tracks['tr-D04AC939-1'], plan.prescription.tracks['tr-D04AC939-1']);
    assert.deepEqual(back.adopted, []);
    assert.deepEqual(back.pinned, []);
    const mine = answered(plan, 'B', edit, 'Keep mine unmanaged');
    assert.equal(slotOf(mine.plan, 'B', 'B0').managed, false);
    assert.deepEqual(acknowledged(mine, 'B', T.SQUAT), [null, ['normal', 'dropset', 'normal', 'normal', 'normal']]);
    assert.deepEqual(counts(mine, 'B'), [3, 3]);
    assert.deepEqual(planProblems(mine.plan), []);
  });
});

describe('the set-type question\'s safety form when the profile keeps every set short of failure (a health flag or a minor; C3, C19; Stage 6 finding P6-02): "Drop it" takes the exercise with the failure or drop set out of the session, its history kept', () => {
  function answered(plan, key, edit, label) {
    const report = reportFor(plan, { [key]: currentOf(plan, key, LATER, edit) });
    const rebased = rebaseWith(plan, report, ['set-type', label]);
    return { report, rebased };
  }

  function acknowledgedKey(rebased, key, templateId) {
    const found = statusOf(rebased, key).acknowledge.exercises.find((e) => e.templateId === templateId);
    assert.ok(found, `the acknowledged state holds ${templateId}`);
    return found.trackKey;
  }

  const counts = (rebased, key) => {
    const s = sessionOf(rebased.plan, key);
    return [s.agreedCount, s.slots.filter((x) => x.managed !== false).length];
  };

  test('set 3 of Bench retyped to a failure set under a health flag, "Drop it": routine-A is resolved without Bench, whose track is retired; one adopted removal records the answer (SET_TYPES_DROPPED, with the question and its item), and agreedCount becomes 4', () => {
    const plan = failureRuledOutPlan('health');
    const { report, rebased } = answered(plan, 'A', (c) => { exOf(c, T.BENCH).sets[2].type = 'failure'; }, 'Drop it');
    assert.equal(statusOf(rebased, 'A').status, 'resolved');
    assert.deepEqual(slotKeys(rebased.plan, 'A'), ['A1', 'A2', 'A3', 'A4']);
    assert.equal(rebased.plan.prescription.tracks['tr-79D0BB3A-1'].state, 'RETIRED');
    assert.equal(rebased.plan.prescription.tracks['tr-79D0BB3A-2'].state, plan.prescription.tracks['tr-79D0BB3A-2'].state, 'session C\'s Bench track is another track and stays');
    const [q] = questionsOf(report, 'set-type');
    const removals = rebased.adopted.filter((a) => a.kind === 'remove');
    assert.deepEqual(removals.map((a) => [a.scope.slot, a.reason.code, a.reason.params.questionId, a.items]), [['A0', 'SET_TYPES_DROPPED', q.id, q.items]]);
    assert.equal(acknowledgedKey(rebased, 'A', T.BENCH), null, 'the plan no longer holds Hevy\'s Bench, so the next write takes it out');
    assert.deepEqual(counts(rebased, 'A'), [4, 4]);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('the same edit, "Put plan\'s back": Bench stays managed on its track with the plan\'s sets, and nothing is adopted', () => {
    const plan = failureRuledOutPlan('health');
    const { rebased } = answered(plan, 'A', (c) => { exOf(c, T.BENCH).sets[2].type = 'failure'; }, "Put plan's back");
    assert.deepEqual(slotKeys(rebased.plan, 'A'), ['A0', 'A1', 'A2', 'A3', 'A4']);
    assert.deepEqual(rebased.plan.prescription.tracks['tr-79D0BB3A-1'], plan.prescription.tracks['tr-79D0BB3A-1']);
    assert.deepEqual(rebased.adopted, []);
  });

  test('Seated Leg Curl swapped in for Romanian Deadlift with a failure set, "Drop it": the swap is not adopted and RDL\'s slot leaves the session, its track retired; agreedCount becomes 3', () => {
    const plan = failureRuledOutPlan('health');
    const { rebased } = answered(plan, 'B', (c) => { c.exercises[2] = seatedWithFailure(); }, 'Drop it');
    assert.equal(statusOf(rebased, 'B').status, 'resolved');
    assert.deepEqual(slotKeys(rebased.plan, 'B'), ['B0', 'B1', 'B3']);
    assert.ok(!sessionOf(rebased.plan, 'B').slots.some((s) => s.templateId === T.SEATED_LEG_CURL), 'no slot for the exercise swapped in');
    assert.equal(rebased.plan.prescription.tracks['tr-2B4B7310-1'].state, 'RETIRED');
    assert.deepEqual(swapIns(rebased), []);
    assert.deepEqual(rebased.adopted.map((a) => [a.kind, a.scope.slot, a.reason.code]), [['remove', 'B2', 'SET_TYPES_DROPPED']]);
    assert.equal(acknowledgedKey(rebased, 'B', T.SEATED_LEG_CURL), null);
    assert.deepEqual(counts(rebased, 'B'), [3, 3]);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('Face Pull added with a drop set for a lifter under 18, "Drop it": the addition is not adopted, so the plan is unchanged and the next write leaves Face Pull out', () => {
    const plan = failureRuledOutPlan('minor');
    const { rebased } = answered(plan, 'B', (c) => { c.exercises.push(faceWithDropSet()); }, 'Drop it');
    assert.equal(statusOf(rebased, 'B').status, 'resolved');
    assert.deepEqual(sessionOf(rebased.plan, 'B'), sessionOf(plan, 'B'));
    assert.deepEqual(rebased.adopted, []);
    assert.equal(acknowledgedKey(rebased, 'B', T.FACE_PULL), null);
  });

  test('a failure set on Bench and a warm-up after a working set on Bent Over Row, "Drop it": Bench leaves the session and the Row keeps the plan\'s sets and track', () => {
    const plan = failureRuledOutPlan('health');
    const { rebased } = answered(plan, 'A', (c) => {
      exOf(c, T.BENCH).sets[2].type = 'failure';
      exOf(c, T.ROW).sets[2].type = 'warmup';
    }, 'Drop it');
    assert.deepEqual(slotKeys(rebased.plan, 'A'), ['A1', 'A2', 'A3', 'A4']);
    const a1 = slotOf(rebased.plan, 'A', 'A1');
    assert.deepEqual([a1.managed, a1.warmups], [true, slotOf(plan, 'A', 'A1').warmups]);
    assert.deepEqual(rebased.plan.prescription.tracks['tr-55E6546F-1'], plan.prescription.tracks['tr-55E6546F-1']);
    assert.deepEqual(rebased.adopted.map((a) => [a.kind, a.scope.slot, a.reason.code]), [['remove', 'A0', 'SET_TYPES_DROPPED']]);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('on the session\'s last managed exercise, "Not now": routine-A is skipped and nothing of it changes', () => {
    const plan = failureRuledOutPlan('health', (spec) => { spec.sessions[0].slots = spec.sessions[0].slots.slice(0, 1); });
    const { rebased } = answered(plan, 'A', (c) => { exOf(c, T.BENCH).sets[2].type = 'failure'; }, 'Not now');
    assert.equal(statusOf(rebased, 'A').status, 'skipped');
    assert.deepEqual(sessionOf(rebased.plan, 'A'), sessionOf(plan, 'A'));
  });
});

describe('re-baseline mode: a routine without a baseline (the reconciliation design 5; DESIGN.md 5.3 baseline)', () => {
  function noBaseline() {
    const C = currentOf(fixtureF(), 'A', LATER, (c) => { for (const s of exOf(c, T.BENCH).sets) s.weightKg = 82.5; });
    const plan = fixtureF();
    delete plan.runtime.pushed.A;
    return { plan, report: reportFor(plan, { A: C }) };
  }

  test('"Use plan version": routine-A is resolved and Bench keeps the plan\'s 80 kg, unpinned', () => {
    const { plan, report } = noBaseline();
    const rebased = rebaseWith(plan, report, ['baseline', 'Use plan version']);
    assert.equal(statusOf(rebased, 'A').status, 'resolved');
    assert.deepEqual(rebased.plan.prescription.tracks['tr-79D0BB3A-1'].rx, plan.prescription.tracks['tr-79D0BB3A-1'].rx);
    assert.deepEqual(rebased.pinned, []);
  });

  test('"Keep Hevy\'s version": every difference from the prescription is the user\'s edit: Bench 82.5 kg, pinned', () => {
    const { report, plan } = noBaseline();
    const rebased = rebaseWith(plan, report, ['baseline', "Keep Hevy's version"]);
    assert.equal(statusOf(rebased, 'A').status, 'resolved');
    assert.equal(rebased.plan.prescription.tracks['tr-79D0BB3A-1'].rx.load, 8250);
    assert.deepEqual(rebased.pinned, ['tr-79D0BB3A-1']);
  });

  test('"Not now": routine-A is skipped', () => {
    const { plan, report } = noBaseline();
    const rebased = rebaseWith(plan, report, ['baseline', 'Not now']);
    assert.equal(statusOf(rebased, 'A').status, 'skipped');
    assert.deepEqual(sessionOf(rebased.plan, 'A'), sessionOf(plan, 'A'));
  });
});

describe('every exercise of a routine removed in the editor (the reconciliation design 5, 7 item 21; C6)', () => {
  function emptied() {
    const plan = fixtureF();
    const report = reportFor(plan, { B: currentOf(plan, 'B', '2026-11-26T09:00:00.000Z', (c) => { c.exercises = []; }) });
    return { plan, report };
  }

  test('with no workout, the removals still raise the removal question, "Put them back" first and "Retire session" instead of "Keep them out"', () => {
    const { report } = emptied();
    const found = questionsOf(report, 'removal');
    assert.equal(found.length, 1, 'one removal question for routine-B');
    assert.deepEqual(labelsOf(found[0]), ['Put them back', 'Retire session']);
    assert.equal(found[0].recommended, found[0].options[0].id);
  });

  test('"Put them back" restores every slot on its track; "Retire session" retires the session and its tracks; unanswered skips it', () => {
    const { plan, report } = emptied();
    const back = rebaseWith(plan, report, ['removal', 'Put them back']);
    assert.equal(statusOf(back, 'B').status, 'resolved');
    assert.deepEqual(sessionOf(back.plan, 'B').slots.map((s) => [s.key, s.trackId]), sessionOf(plan, 'B').slots.map((s) => [s.key, s.trackId]));
    const retired = rebaseWith(plan, report, ['removal', 'Retire session']);
    assert.equal(statusOf(retired, 'B').status, 'retired');
    assert.equal(sessionOf(retired.plan, 'B').status, 'retired');
    assert.equal(statusOf(rebase(plan, report, answersFile(plan, report, {})), 'B').status, 'skipped');
  });
});

describe('an unmanaged slot keeps its place (DESIGN.md 4.13 Never; [SYN 4.1] trackKey null for an unmanaged exercise)', () => {
  test('Incline Bench Press unmanaged in the head, its baseline trackKey null: an adopted rest on Row leaves A2 where it was and unchanged, and the acknowledged state keys it null', () => {
    const plan = fixtureF();
    slotOf(plan, 'A', 'A2').managed = false;
    plan.runtime.pushed.A.baseline.exercises[2].trackKey = null;
    delete plan.runtime.pushed.A.generatedLines.A2;
    delete plan.runtime.pushed.A.generatedInputs.A2;
    assert.deepEqual(planProblems(plan), []);
    const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, (c) => { exOf(c, T.ROW).restSeconds = 120; }) });
    assert.deepEqual(report.questions, []);
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    assert.deepEqual(slotKeys(rebased.plan, 'A'), ['A0', 'A1', 'A2', 'A3', 'A4']);
    assert.deepEqual(slotOf(rebased.plan, 'A', 'A2'), slotOf(plan, 'A', 'A2'));
    assert.deepEqual([slotOf(rebased.plan, 'A', 'A1').restSeconds, slotOf(rebased.plan, 'A', 'A1').restSource], [120, 'user']);
    const ack = statusOf(rebased, 'A').acknowledge;
    assert.deepEqual(ack.exercises.map((e) => [e.templateId, e.trackKey]), [[T.BENCH, 'A0'], [T.ROW, 'A1'], [T.INCLINE_DB, null], [T.LATERAL, 'A3'], [T.CURL, 'A4']]);
  });
});

describe('every rebased plan of the design\'s examples conforms to schemas/plan.schema.json (restSource and supersetSource on every slot, new slots included)', () => {
  const cases = [
    ['E7 "Put them back"', () => { const { plan, report } = e7(); return rebaseWith(plan, report, ['removal', 'Put them back']); }],
    ['E7 "Keep them out"', () => { const { plan, report } = e7(); return rebaseWith(plan, report, ['removal', 'Keep them out']); }],
    ['E7 unanswered', () => { const { plan, report } = e7(); return rebase(plan, report, answersFile(plan, report, {})); }],
    ['E7b', () => { const plan = fixtureF(); const report = reportFor(plan, { B: currentOf(plan, 'B', '2026-11-26T09:00:00.000Z', (c) => { c.exercises.pop(); }) }); return rebase(plan, report, answersFile(plan, report, {})); }],
    ['E2', () => { const { plan, report } = e2(); return rebase(plan, report, answersFile(plan, report, {})); }],
    ['E8 "Re-apply plan"', () => { const { plan, report } = e8(); return rebaseWith(plan, report, ['stale', 'Re-apply plan']); }],
    ['E8 "Keep Hevy\'s layout"', () => { const { plan, report } = e8(); return rebaseWith(plan, report, ['stale', "Keep Hevy's layout"]); }],
    ['E5 Squat 97.5 kg', () => { const plan = fixtureF(); const report = reportFor(plan, { B: valuesC(plan, 'B', T.SQUAT, 97.5) }); return rebase(plan, report, answersFile(plan, report, {})); }],
    ['E5 Pull Up (Assisted) 25 kg', () => { const plan = fixtureF(); const report = reportFor(plan, { C: valuesC(plan, 'C', T.PULL_UP_ASSISTED, 25) }); return rebase(plan, report, answersFile(plan, report, {})); }],
    ['an adopted rest', () => { const plan = fixtureF(); const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, (c) => { exOf(c, T.ROW).restSeconds = 120; }) }); return rebase(plan, report, answersFile(plan, report, {})); }],
    ['a deleted routine retired', () => { const plan = fixtureF(); const report = reportFor(plan, { A: 'deleted' }); return rebaseWith(plan, report, ['deleted', 'Retire session']); }],
  ];
  for (const [name, run] of cases) {
    test(name, () => {
      const rebased = run();
      assert.deepEqual(planProblems(rebased.plan), []);
      for (const session of rebased.plan.prescription.sessions) {
        for (const slot of session.slots) {
          assert.ok(['plan', 'user'].includes(slot.restSource), `${slot.key}.restSource`);
          assert.ok(['plan', 'user'].includes(slot.supersetSource), `${slot.key}.supersetSource`);
          if (slot.supersetGroup === null) assert.equal(slot.supersetSource, 'plan', `${slot.key} outside a pair has supersetSource plan (C17)`);
        }
      }
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Across runs and toward the commit: the second pass when a later run amends the workout or adopts the swap of a
// routine an earlier run skipped (2.3.3 steps 1 and 6, 2.3.9; 7 item 8), adopted values past the engine's own limits
// (2.5 step 2; DESIGN.md C16, C18, 8.1 change 71), agreedCount (C6), and the paths every adopted edit names for the
// commit's no-silent-change check (DESIGN.md 4.13 `Rebased.adopted`, 4.14 `uncoveredPaths`).

/** w-103 amended after the run that matched it: its last Hack Squat set corrected from 10 reps to 8 (2.3.2 AMENDED). */
const w103Amended = workout({
  id: 'w-103',
  routineId: 'routine-B',
  start: '2026-11-24T18:15:00+00:00',
  created: '2026-11-24T19:30:00.000Z',
  updated: '2026-11-26T08:00:00.000Z',
  exercises: [
    wx(T.SQUAT, [ws(60, 5, { type: 'warmup' }), ws(102.5, 8), ws(102.5, 7), ws(102.5, 6)]),
    wx(T.HACK_SQUAT, [[120, 12], [120, 11], [120, 8]]),
    wx(T.RDL, [[90, 10], [90, 9], [90, 9]]),
  ],
});

/** A rebased plan as its run's commit leaves it: version 2, applied after that run. */
function committedAsVersion2(rebased, kind) {
  const head = structuredClone(rebased.plan);
  head.header = { ...head.header, version: 2, parentVersion: 1, kind, source: 'recalc', createdAt: '2026-11-25T08:59:00.000Z', appliedAt: '2026-11-25T09:00:00.000Z' };
  return head;
}

/**
 * E7 answered "Put them back" in run-0007 and committed as version 2: the progression decided each open exposure (a
 * HOLD per track, `run-0007/<trackId>`), and routine-B, written as B0, B4 (Hack Squat), B2 and B3, was read back as
 * session B's baseline.
 */
function e7Decided() {
  const { plan: v1, report } = e7();
  const run = rebaseWith(v1, report, ['removal', 'Put them back']);
  const v2 = committedAsVersion2(run, 'prescription');
  for (const e of run.exposures) {
    const id = `run-0007/${e.trackId}`;
    const track = v2.prescription.tracks[e.trackId];
    const outcome = { kind: 'HOLD', load: track.rx.load, target: track.rx.target, repRange: track.rx.repRange, sets: track.rx.sets };
    v2.runtime.decisions[id] = decisionOf({ runId: 'run-0007', stateBefore: track, basis: [keyOf(e)], outcome, stateAfter: track });
    v2.runtime.exposures[keyOf(e)].decisionId = id;
  }
  const baseline = v2.runtime.pushed.B.baseline;
  baseline.exercises[1] = { templateId: T.HACK_SQUAT, trackKey: 'B4', supersetId: null, restSeconds: 120, note: null, sets: [0, 1, 2].map(() => nset('normal', null, null, [10, 12])) };
  baseline.updatedAt = '2026-11-25T09:00:05.000Z';
  return { v1, v2 };
}

describe('the second pass across runs (2.3.3 steps 1 and 6, 2.3.9; 7 item 8; I1: one decision per exposure for its whole life)', () => {
  test('w-103 amended in a later run: the exposure the second pass gave B4 follows the edit and stays with run-0007\'s decision, which is re-decided on the amended sets; nothing is detached or re-opened', () => {
    const { v1, v2 } = e7Decided();
    assert.deepEqual(planProblems(v2), [], 'the committed head conforms to the plan schema');
    assert.ok(!slotKeys(v1, 'B').includes('B4'), 'the premise: version 1, the one the ledger names, has no slot B4');
    const decide = decideSpy((stateBefore) => {
      const D = v2.runtime.decisions[`run-0007/${stateBefore.trackId}`];
      return { outcome: structuredClone(D.outcome), stateAfter: structuredClone(D.stateAfter) };
    });
    const ctx = reconcileCtx(v2, { runId: 'run-0008', versions: versionsOf(v1, v2), decide, engineVersion: ENGINE_VERSION });
    const report = reconcile(v2, workoutCache({ 'w-103': live(w103Amended, [w103]) }), readsFor(v2), ctx);
    assert.equal(report.workouts.find((w) => w.id === 'w-103')?.transition, 'AMENDED');
    const rebased = rebase(v2, report, answersFile(v2, report, {}));
    const L = rebased.plan.runtime.ledger['w-103'];
    assert.deepEqual(
      { keys: [...L.exposureKeys].sort(), detached: L.detached, matchedVersion: L.matchedVersion, fingerprint: L.fingerprint },
      { keys: ['w-103@B0', 'w-103@B2', 'w-103@B4'], detached: {}, matchedVersion: 1, fingerprint: fingerprintOf(w103Amended) },
    );
    assert.deepEqual(rebased.plan.runtime.exposures['w-103@B4'], {
      workoutId: 'w-103',
      slotKey: 'B4',
      trackId: 'tr-1E42FD5F-1',
      matchedBy: 'exercise',
      startTime: '2026-11-24T18:15:00.000Z',
      sets: [set(120, 12), set(120, 11), set(120, 8)],
      extras: [],
      droppedSets: 0,
      possiblePlaceholder: false,
      decisionId: 'run-0007/tr-1E42FD5F-1',
    });
    const call = decide.calls.find((c) => c.stateBefore.trackId === 'tr-1E42FD5F-1');
    assert.ok(call, 'run-0007\'s Hack Squat decision is re-decided');
    assert.deepEqual(call.exposures.map((e) => [keyOf(e), e.sets.map((s) => s.reps)]), [['w-103@B4', [12, 11, 8]]], 'from its attached basis: the amended sets');
    const repair = rebased.repairs.find((r) => r.decisionId === 'run-0007/tr-1E42FD5F-1');
    assert.deepEqual([repair?.result, repair?.basis], ['repaired', ['w-103@B4']]);
    assert.deepEqual(rebased.exposures, [], 'every exposure of w-103 keeps its decision: none is open for a second one');
  });

  test('a swap asked about in a run that skipped its routine: the later run that answers "Put them back" gives the new slot B4 w-103\'s Hack Squat sets, although w-103 is not new in that run', () => {
    const { plan: v1, report: first, C } = e7();
    const skipped = rebase(v1, first, answersFile(v1, first, {}));
    assert.equal(statusOf(skipped, 'B').status, 'skipped');
    const head = committedAsVersion2(skipped, 'state');
    assert.deepEqual(head.runtime.ledger['w-103'].exposureKeys, ['w-103@B0', 'w-103@B2'], 'run-0007 recorded w-103 with routine-B\'s own exposures, left open');
    const report = reconcile(head, workoutCache(liveEntries(w103)), readsFor(head, { B: C }), reconcileCtx(head, { runId: 'run-0008', versions: versionsOf(v1, head) }));
    assert.equal(report.workouts.find((w) => w.id === 'w-103'), undefined, 'w-103 is SAME in run-0008');
    assert.deepEqual(questionsOf(report, 'removal').map((q) => q.id), questionsOf(first, 'removal').map((q) => q.id), 'asked again under the same id while C is unchanged (2.3.10)');
    const rebased = rebaseWith(head, report, ['removal', 'Put them back']);
    assert.equal(statusOf(rebased, 'B').status, 'resolved');
    assert.deepEqual(slotKeys(rebased.plan, 'B'), ['B0', 'B4', 'B2', 'B3']);
    assert.deepEqual(rebased.plan.runtime.exposures['w-103@B4'], {
      workoutId: 'w-103',
      slotKey: 'B4',
      trackId: 'tr-1E42FD5F-1',
      matchedBy: 'exercise',
      startTime: '2026-11-24T18:15:00.000Z',
      sets: [set(120, 12), set(120, 11), set(120, 10)],
      extras: [],
      droppedSets: 0,
      possiblePlaceholder: false,
      decisionId: null,
    });
    assert.deepEqual([...rebased.plan.runtime.ledger['w-103'].exposureKeys].sort(), ['w-103@B0', 'w-103@B2', 'w-103@B4']);
    assert.deepEqual(rebased.exposures.map(keyOf).sort(), ['w-103@B0', 'w-103@B2', 'w-103@B4'], 'decided this run with the exposures run-0007 left open');
  });
});

// Stage 6 finding P4F-03: routine C done with Incline Bench Press (Dumbbell) in Bench Press's place and saved ("Update
// Routine"), while session A plans the incline press as A2. The first pass, which cannot know the swap will be kept,
// credits the incline sets to A2 by exercise; the kept swap must still receive them as its new track's first exposure
// (2.3.3 step 6, E7), never start with none while A2's track counts them.
describe('Stage 6 P4F-03: a kept swap or addition receives the sets the user did with it in its session, even where another session plans the exercise (2.3.3 step 6; E7; I1)', () => {
  const INCLINE = 'tr-07B38369-1';
  const OWN = 'tr-07B38369-2';
  const inclineSets = [[28, 12], [28, 11], [28, 10]];
  const C_EXERCISES = [wx(T.LAT_PULLDOWN, [[60, 12], [60, 11], [60, 10]]), wx(T.PULL_UP_ASSISTED, [[20, 8], [20, 7], [20, 6]])];
  /** Routine C with the incline press in Bench Press's place. */
  const w301 = workout({ id: 'w-301', routineId: 'routine-C', start: '2026-11-24T17:00:00+00:00', created: '2026-11-24T18:00:00.000Z', exercises: [wx(T.INCLINE_DB, inclineSets), ...C_EXERCISES] });
  const w301Amended = workout({ id: 'w-301', routineId: 'routine-C', start: '2026-11-24T17:00:00+00:00', created: '2026-11-24T18:00:00.000Z', updated: '2026-11-26T08:00:00.000Z', exercises: [wx(T.INCLINE_DB, [[28, 12], [28, 11], [28, 8]]), ...C_EXERCISES] });
  /** Routine C with Bench Press as planned and the incline press added at the end. */
  const w302 = workout({ id: 'w-302', routineId: 'routine-C', start: '2026-11-24T17:00:00+00:00', created: '2026-11-24T18:00:00.000Z', exercises: [wx(T.BENCH, [[65, 12], [65, 11], [65, 10]]), ...C_EXERCISES, wx(T.INCLINE_DB, inclineSets)] });
  /** Routine C with the incline press in Bench Press's place and Pull Up (Assisted) left out, which asks `removal`. */
  const w303 = workout({ id: 'w-303', routineId: 'routine-C', start: '2026-11-24T17:00:00+00:00', created: '2026-11-24T18:00:00.000Z', exercises: [wx(T.INCLINE_DB, inclineSets), C_EXERCISES[0]] });
  const SAVED_AT = '2026-11-24T18:00:00.400Z';
  const inclineEx = () => appExercise(T.INCLINE_DB, inclineSets.map(([kg, r]) => nset('normal', kg, r, null)), { restSeconds: 120 });
  /** "Update Routine" at the workout's save: routine C as the workout left it. */
  const savedC = (plan, w, change) => currentOf(plan, 'C', SAVED_AT, (c) => { autoUpdate(c, w); change(c); });
  const swapIn = (c) => { c.exercises[0] = inclineEx(); };
  const swapAndDrop = (c) => { c.exercises[0] = inclineEx(); c.exercises.pop(); };
  const addIn = (c) => { c.exercises.push(inclineEx()); };
  const expected = (w, slotKey, trackId, decisionId = null, sets = inclineSets) => ({
    workoutId: w.id,
    slotKey,
    trackId,
    matchedBy: 'exercise',
    startTime: w.startTime,
    sets: sets.map(([kg, r]) => set(kg, r)),
    extras: [],
    droppedSets: 0,
    possiblePlaceholder: false,
    decisionId,
  });

  test('the swap kept with no question: the first pass credits A2 by exercise; the rebase gives C3, the kept swap on a track of its own, w-301\'s incline sets, and A2\'s track keeps none of them', () => {
    const plan = fixtureF();
    const report = reportFor(plan, { C: savedC(plan, w301, swapIn) }, workoutCache(liveEntries(w301)));
    assert.deepEqual(report.questions, []);
    assert.deepEqual([report.runtime.exposures['w-301@A2']?.matchedBy, report.runtime.exposures['w-301@A2']?.trackId], ['exercise', INCLINE], 'the premise: pass 1 has only A2 for the incline press');
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    const c3 = slotOf(rebased.plan, 'C', 'C3');
    assert.deepEqual([c3.templateId, c3.trackId, slotKeys(rebased.plan, 'C')], [T.INCLINE_DB, OWN, ['C3', 'C1', 'C2']]);
    const ex = rebased.plan.runtime.exposures;
    assert.ok(!Object.hasOwn(ex, 'w-301@A2'), 'A2 no longer holds w-301\'s incline sets');
    assert.deepEqual(ex['w-301@C3'], expected(w301, 'C3', OWN));
    assert.deepEqual([...rebased.plan.runtime.ledger['w-301'].exposureKeys].sort(), ['w-301@C1', 'w-301@C2', 'w-301@C3']);
    assert.deepEqual(rebased.exposures.map(keyOf).sort(), ['w-301@C1', 'w-301@C2', 'w-301@C3'], 'one exposure per template: the incline sets count once, for C3');
    assert.deepEqual(rebased.exposures.filter((e) => e.trackId === INCLINE), []);
    assert.deepEqual(planProblems(rebased.plan), []);
  });

  test('an addition kept with no question: C3, the incline press added after the session\'s exercises, gets w-302\'s incline sets; A2 none', () => {
    const plan = fixtureF();
    const report = reportFor(plan, { C: savedC(plan, w302, addIn) }, workoutCache(liveEntries(w302)));
    assert.deepEqual(report.questions, []);
    assert.equal(report.runtime.exposures['w-302@A2']?.trackId, INCLINE, 'the premise');
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    const c3 = slotOf(rebased.plan, 'C', 'C3');
    assert.deepEqual([c3.templateId, c3.trackId], [T.INCLINE_DB, OWN]);
    const ex = rebased.plan.runtime.exposures;
    assert.ok(!Object.hasOwn(ex, 'w-302@A2'));
    assert.deepEqual(ex['w-302@C3'], expected(w302, 'C3', OWN));
    assert.deepEqual(rebased.exposures.map(keyOf).sort(), ['w-302@C0', 'w-302@C1', 'w-302@C2', 'w-302@C3']);
  });

  test('routine C left out by an unanswered question: no swap is kept, so the incline sets stay A2\'s by exercise', () => {
    const plan = fixtureF();
    const report = reportFor(plan, { C: savedC(plan, w303, swapAndDrop) }, workoutCache(liveEntries(w303)));
    assert.deepEqual(report.questions.map((q) => q.kind), ['removal']);
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    assert.equal(statusOf(rebased, 'C').status, 'skipped');
    assert.deepEqual(rebased.plan.runtime.exposures['w-303@A2'], { ...report.runtime.exposures['w-303@A2'] });
    assert.ok(!Object.keys(rebased.plan.runtime.exposures).some((k) => k.startsWith('w-303@C3')));
  });

  test('the swap kept in a later run while the incline sets are still open (routines A and C both left out the first time): the later run moves them to the kept swap', () => {
    const v1 = fixtureF();
    const rowRaised = currentOf(v1, 'A', LATER, (c) => { for (const s of exOf(c, T.ROW).sets) s.weightKg = 80; });
    const C = savedC(v1, w303, swapAndDrop);
    const first = reportFor(v1, { A: rowRaised, C }, workoutCache(liveEntries(w303)));
    assert.deepEqual(first.questions.map((q) => q.kind).sort(), ['removal', 'value']);
    const skipped = rebase(v1, first, answersFile(v1, first, {}));
    assert.deepEqual([statusOf(skipped, 'A').status, statusOf(skipped, 'C').status], ['skipped', 'skipped']);
    const head = committedAsVersion2(skipped, 'state');
    assert.equal(head.runtime.exposures['w-303@A2']?.decisionId, null, 'the premise: A2\'s incline exposure is still open');
    const report = reconcile(head, workoutCache(liveEntries(w303)), readsFor(head, { A: rowRaised, C }), reconcileCtx(head, { runId: 'run-0008', versions: versionsOf(v1, head) }));
    assert.equal(report.workouts.find((w) => w.id === 'w-303'), undefined, 'w-303 is SAME in run-0008');
    const rebased = rebaseWith(head, report, ['removal', 'Keep them out'], ['value', 'Use plan numbers']);
    const ex = rebased.plan.runtime.exposures;
    assert.equal(slotOf(rebased.plan, 'C', 'C3').trackId, OWN);
    assert.ok(!Object.hasOwn(ex, 'w-303@A2'));
    assert.deepEqual(ex['w-303@C3'], expected(w303, 'C3', OWN));
    assert.deepEqual([...rebased.plan.runtime.ledger['w-303'].exposureKeys].sort(), ['w-303@C1', 'w-303@C3']);
  });

  test('w-301 amended in a later run: the exposure the kept swap received follows the edit and stays with its decision; A2 gets no second exposure of the same sets', () => {
    const { plan: v1, report: first } = (() => { const p = fixtureF(); return { plan: p, report: reportFor(p, { C: savedC(p, w301, swapIn) }, workoutCache(liveEntries(w301))) }; })();
    const run = rebase(v1, first, answersFile(v1, first, {}));
    const v2 = committedAsVersion2(run, 'prescription');
    for (const e of run.exposures) {
      const id = `run-0007/${e.trackId}`;
      const track = v2.prescription.tracks[e.trackId];
      const outcome = { kind: 'HOLD', load: track.rx.load, target: track.rx.target, repRange: track.rx.repRange, sets: track.rx.sets };
      v2.runtime.decisions[id] = decisionOf({ runId: 'run-0007', stateBefore: track, basis: [keyOf(e)], outcome, stateAfter: track });
      v2.runtime.exposures[keyOf(e)].decisionId = id;
    }
    const baseline = v2.runtime.pushed.C.baseline;
    baseline.exercises[0] = { ...inclineEx(), trackKey: 'C3' };
    baseline.updatedAt = '2026-11-25T09:00:05.000Z';
    const decide = decideSpy((stateBefore) => {
      const D = v2.runtime.decisions[`run-0007/${stateBefore.trackId}`];
      return { outcome: structuredClone(D.outcome), stateAfter: structuredClone(D.stateAfter) };
    });
    const ctx = reconcileCtx(v2, { runId: 'run-0008', versions: versionsOf(v1, v2), decide, engineVersion: ENGINE_VERSION });
    const report = reconcile(v2, workoutCache({ 'w-301': live(w301Amended, [w301]) }), readsFor(v2), ctx);
    assert.equal(report.workouts.find((w) => w.id === 'w-301')?.transition, 'AMENDED');
    assert.ok(!Object.hasOwn(report.runtime.exposures, 'w-301@A2') || report.runtime.exposures['w-301@A2'] === null, 'the re-match gives A2 nothing');
    const rebased = rebase(v2, report, answersFile(v2, report, {}));
    const ex = rebased.plan.runtime.exposures;
    assert.ok(!Object.hasOwn(ex, 'w-301@A2'));
    assert.deepEqual(ex['w-301@C3'], expected(w301Amended, 'C3', OWN, `run-0007/${OWN}`, [[28, 12], [28, 11], [28, 8]]));
    const L = rebased.plan.runtime.ledger['w-301'];
    assert.deepEqual({ keys: [...L.exposureKeys].sort(), detached: L.detached }, { keys: ['w-301@C1', 'w-301@C2', 'w-301@C3'], detached: {} });
    assert.deepEqual(rebased.exposures, [], 'every exposure of w-301 keeps its decision: none is open for a second one');
  });

  test('a swap kept in B and the same exercise added in A in one run: w-103\'s Hack Squat sets go to B4, the swap in the session w-103 was done as, not to A5, which comes first in session order', () => {
    const plan = fixtureF();
    const { C } = e7();
    const hackA = currentOf(plan, 'A', LATER, (c) => { c.exercises.push(appExercise(T.HACK_SQUAT, [0, 1, 2].map(() => nset('normal', 100, null, [10, 12])))); });
    const report = reportFor(plan, { A: hackA, B: C }, workoutCache(liveEntries(w103)));
    const rebased = rebaseWith(plan, report, ['removal', 'Put them back']);
    assert.equal(slotOf(rebased.plan, 'A', 'A5').templateId, T.HACK_SQUAT);
    assert.equal(slotOf(rebased.plan, 'B', 'B4').templateId, T.HACK_SQUAT);
    const ex = rebased.plan.runtime.exposures;
    assert.ok(Object.hasOwn(ex, 'w-103@B4'), 'B4 gets w-103\'s Hack Squat sets');
    assert.ok(!Object.hasOwn(ex, 'w-103@A5'));
  });
});

describe('adopted values past the engine\'s own limits reach the validator as the user wrote them, never clamped (2.5 step 2; DESIGN.md C16, C18, 8.1 change 71)', () => {
  /** Session A edited in the app with no workout since its baseline: Row's timer at 420 s, Curl's sets at 8-40, Lateral Raise's at a fixed 45 reps. */
  function pastLimits() {
    const plan = fixtureF();
    const report = reportFor(plan, {
      A: currentOf(plan, 'A', LATER, (c) => {
        exOf(c, T.ROW).restSeconds = 420;
        for (const s of exOf(c, T.CURL).sets) s.repRange = { start: 8, end: 40 };
        for (const s of exOf(c, T.LATERAL).sets) Object.assign(s, { repRange: null, reps: 45 });
      }),
    });
    return { plan, report, rebased: rebase(plan, report, answersFile(plan, report, {})) };
  }

  test('the limits the values pass: Hevy\'s rest cap of 300 s (C16) and C18\'s rep limits, 15 and 30 for small isolation (the 6b defaults)', () => {
    assert.equal(R.get('rest.grid').max, 300);
    assert.deepEqual([R.get('loadReps.maxReps'), R.get('loadReps.smallIsolationMaxReps')], [15, 30]);
  });

  test('editor edits with no workout since the baseline: adopted with no phase-2 question, so the validator\'s question in phase 4 is the one that asks', () => {
    const { report, rebased } = pastLimits();
    assert.deepEqual(report.questions, []);
    assert.equal(statusOf(rebased, 'A').status, 'resolved');
  });

  test('a rest above 300 s: Row keeps 420 s as the user\'s, and its adopted edit carries 420 s', () => {
    const { rebased } = pastLimits();
    const a1 = slotOf(rebased.plan, 'A', 'A1');
    assert.deepEqual([a1.restSeconds, a1.restSource], [420, 'user']);
    assert.deepEqual(rebased.adopted.find((a) => a.kind === 'rest' && a.scope.slot === 'A1')?.to, { restSeconds: 420, restSource: 'user' });
  });

  test('a rep range above 30: Curl\'s track takes 8-40 in rx and base, its target 10 still inside it', () => {
    const { plan, rebased } = pastLimits();
    const track = rebased.plan.prescription.tracks['tr-37FCC2BB-1'];
    assert.equal(plan.prescription.tracks['tr-37FCC2BB-1'].rx.target, 10);
    assert.deepEqual([track.rx.repRange, track.base.repRange, track.rx.target], [[8, 40], [8, 40], 10]);
  });

  test('fixed reps above 30: Lateral Raise\'s track takes the fixed target [45, 45] with target 45 and is pinned by the adopted reps; the range and the rest pin nothing', () => {
    const { rebased } = pastLimits();
    const track = rebased.plan.prescription.tracks['tr-422B08F1-1'];
    assert.deepEqual([track.rx.repRange, track.base.repRange, track.rx.target], [[45, 45], [45, 45], 45]);
    assert.deepEqual(rebased.pinned, ['tr-422B08F1-1']);
  });

  test('an exercise added in the app with its timer at 330 s and sets of 12-40: its new slot keeps 330 s as the user\'s and its new track 12-40', () => {
    const plan = fixtureF();
    const face = { templateId: T.FACE_PULL, trackKey: null, supersetId: null, restSeconds: 330, note: null, sets: [0, 1, 2].map(() => nset('normal', 20, null, [12, 40])) };
    const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { c.exercises.push(face); }) });
    assert.deepEqual(report.questions, []);
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    const b4 = slotOf(rebased.plan, 'B', 'B4');
    assert.deepEqual([b4.templateId, b4.restSeconds, b4.restSource], [T.FACE_PULL, 330, 'user']);
    const track = rebased.plan.prescription.tracks[b4.trackId];
    assert.deepEqual([track.rx.repRange, track.base.repRange], [[12, 40], [12, 40]]);
  });
});

/** The design's examples as a head and its rebase on the answers named, for C6 and the no-silent-change check. */
const EXAMPLES = {
  'E7 "Put them back"': () => { const { plan, report } = e7(); return { plan, rebased: rebaseWith(plan, report, ['removal', 'Put them back']) }; },
  'E7 "Keep them out"': () => { const { plan, report } = e7(); return { plan, rebased: rebaseWith(plan, report, ['removal', 'Keep them out']) }; },
  'E7b: an editor removal': () => {
    const plan = fixtureF();
    const report = reportFor(plan, { B: currentOf(plan, 'B', '2026-11-26T09:00:00.000Z', (c) => { c.exercises.pop(); }) });
    return { plan, rebased: rebase(plan, report, answersFile(plan, report, {})) };
  },
  'E2: an app swap and a removed set': () => { const { plan, report } = e2(); return { plan, rebased: rebase(plan, report, answersFile(plan, report, {})) }; },
  'E8 "Keep Hevy\'s layout"': () => { const { plan, report } = e8(); return { plan, rebased: rebaseWith(plan, report, ['stale', "Keep Hevy's layout"]) }; },
  'E5: Squat 100 to 97.5 kg': () => {
    const plan = fixtureF();
    const report = reportFor(plan, { B: valuesC(plan, 'B', T.SQUAT, 97.5) });
    return { plan, rebased: rebase(plan, report, answersFile(plan, report, {})) };
  },
  'a shared track\'s Squat lowered in both sessions that prescribe it': () => {
    const { plan, rebased } = sharedEdit(T.SQUAT, { B: 97.5, C: 95 });
    return { plan, rebased };
  },
  'E6 "Keep Hevy\'s numbers"': () => {
    const plan = fixtureF();
    const C = currentOf(plan, 'B', LATER, (c) => {
      autoUpdate(c, w102);
      exOf(c, T.SQUAT).sets[3].weightKg = 95;
    });
    const report = reportFor(plan, { B: C }, workoutCache(liveEntries(w102)));
    return { plan, rebased: rebaseWith(plan, report, ['value', "Keep Hevy's numbers"]) };
  },
  'a reorder': () => {
    const plan = fixtureF();
    const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, (c) => { const [bench, row] = c.exercises.splice(0, 2); c.exercises.unshift(row, bench); }) });
    return { plan, rebased: rebase(plan, report, answersFile(plan, report, {})) };
  },
  'an app ungroup of a pair': () => {
    const plan = fixtureF();
    const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, (c) => { exOf(c, T.LATERAL).supersetId = null; exOf(c, T.CURL).supersetId = null; }) });
    return { plan, rebased: rebase(plan, report, answersFile(plan, report, {})) };
  },
  'a pair grouped in the app': () => {
    const plan = fixtureF();
    const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { exOf(c, T.RDL).supersetId = 0; exOf(c, T.LEG_CURL).supersetId = 0; }) });
    return { plan, rebased: rebase(plan, report, answersFile(plan, report, {})) };
  },
  'values, a range and a removed set on Squat': () => {
    const plan = fixtureF();
    const report = reportFor(plan, {
      B: currentOf(plan, 'B', LATER, (c) => {
        const squat = exOf(c, T.SQUAT);
        for (const s of squat.sets) if (s.type !== 'warmup') Object.assign(s, { weightKg: 97.5, repRange: { start: 4, end: 6 } });
        squat.sets.pop();
      }),
    });
    return { plan, rebased: rebase(plan, report, answersFile(plan, report, {})) };
  },
  'a renamed routine moved to another folder': () => {
    const plan = fixtureF();
    const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, (c) => { c.title = 'Upper A'; c.folderId = 9002; }) });
    return { plan, rebased: rebase(plan, report, answersFile(plan, report, {})) };
  },
  'an exercise added in the app': () => {
    const plan = fixtureF();
    const face = { templateId: T.FACE_PULL, trackKey: null, supersetId: null, restSeconds: 60, note: null, sets: [0, 1, 2].map(() => nset('normal', 20, null, [12, 15])) };
    const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { c.exercises.push(face); }) });
    return { plan, rebased: rebase(plan, report, answersFile(plan, report, {})) };
  },
  'a custom template added in the app': () => {
    const plan = fixtureF();
    const custom = { templateId: CUSTOM_TEMPLATE, trackKey: null, supersetId: null, restSeconds: 90, note: null, sets: [0, 1, 2].map(() => nset('normal', 40, null, [10, 12])) };
    const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { c.exercises.push(custom); }) });
    return { plan, rebased: rebase(plan, report, answersFile(plan, report, {})) };
  },
  'an exercise swapped into a pair': () => {
    const plan = fixtureF();
    const rope = { templateId: T.TRICEPS_ROPE, trackKey: null, supersetId: 0, restSeconds: 90, note: null, sets: [0, 1, 2].map(() => nset('normal', 25, null, [10, 12])) };
    const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, (c) => { c.exercises[4] = rope; }) });
    return { plan, rebased: rebase(plan, report, answersFile(plan, report, {})) };
  },
  'a warm-up set added': () => {
    const plan = fixtureF();
    const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, (c) => { exOf(c, T.BENCH).sets.unshift(nset('warmup', 40, null, [8, 8])); }) });
    return { plan, rebased: rebase(plan, report, answersFile(plan, report, {})) };
  },
  'an adopted rest': () => {
    const plan = fixtureF();
    const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, (c) => { exOf(c, T.ROW).restSeconds = 120; }) });
    return { plan, rebased: rebase(plan, report, answersFile(plan, report, {})) };
  },
  '"Keep mine unmanaged" on a drop set': () => {
    const plan = fixtureF();
    const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, (c) => { exOf(c, T.BENCH).sets[2].type = 'dropset'; }) });
    return { plan, rebased: rebaseWith(plan, report, ['set-type', 'Keep mine unmanaged']) };
  },
  '"Put plan\'s back" on an exercise swapped in with a failure set': () => {
    const plan = fixtureF();
    const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { c.exercises[2] = seatedWithFailure(); }) });
    return { plan, rebased: rebaseWith(plan, report, ['set-type', "Put plan's back"]) };
  },
  '"Keep mine unmanaged" on an exercise swapped in with a failure set': () => {
    const plan = fixtureF();
    const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { c.exercises[2] = seatedWithFailure(); }) });
    return { plan, rebased: rebaseWith(plan, report, ['set-type', 'Keep mine unmanaged']) };
  },
  '"Keep mine unmanaged" on Plank added with a warm-up': () => {
    const plan = fixtureF();
    const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { c.exercises.push(plankWithWarmup()); }) });
    return { plan, rebased: rebaseWith(plan, report, ['set-type', 'Keep mine unmanaged']) };
  },
  '"Put plan\'s back" on a normal and a failure set added to Bench': () => {
    const plan = fixtureF();
    const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, (c) => { exOf(c, T.BENCH).sets.push(nset('normal', 80, null, [6, 10]), nset('failure', 80, null, [6, 10])); }) });
    return { plan, rebased: rebaseWith(plan, report, ['set-type', "Put plan's back"]) };
  },
  '"Drop it" on a failure set under a health flag': () => {
    const plan = failureRuledOutPlan('health');
    const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, (c) => { exOf(c, T.BENCH).sets[2].type = 'failure'; }) });
    return { plan, rebased: rebaseWith(plan, report, ['set-type', 'Drop it']) };
  },
  '"Drop it" on an exercise swapped in with a failure set under a health flag': () => {
    const plan = failureRuledOutPlan('health');
    const report = reportFor(plan, { B: currentOf(plan, 'B', LATER, (c) => { c.exercises[2] = seatedWithFailure(); }) });
    return { plan, rebased: rebaseWith(plan, report, ['set-type', 'Drop it']) };
  },
  '"Keep Hevy\'s version" in re-baseline mode': () => {
    const C = currentOf(fixtureF(), 'A', LATER, (c) => { for (const s of exOf(c, T.BENCH).sets) s.weightKg = 82.5; });
    const plan = fixtureF();
    delete plan.runtime.pushed.A;
    return { plan, rebased: rebaseWith(plan, reportFor(plan, { A: C }), ['baseline', "Keep Hevy's version"]) };
  },
  'a deleted routine retired': () => { const plan = fixtureF(); return { plan, rebased: rebaseWith(plan, reportFor(plan, { A: 'deleted' }), ['deleted', 'Retire session']) }; },
  'an emptied routine retired': () => {
    const plan = fixtureF();
    const report = reportFor(plan, { B: currentOf(plan, 'B', '2026-11-26T09:00:00.000Z', (c) => { c.exercises = []; }) });
    return { plan, rebased: rebaseWith(plan, report, ['removal', 'Retire session']) };
  },
};

const managedIn = (session) => session.slots.filter((s) => s.managed !== false).length;

describe('agreedCount follows the managed exercises the rebase leaves (DESIGN.md C6: every active session holds exactly its agreedCount managed exercises, unmanaged ones not counted)', () => {
  const rows = [
    ['E7b: an editor removal', 'B', 4, 3],
    ['E7 "Keep them out"', 'B', 4, 3],
    ['an exercise added in the app', 'B', 4, 5],
    ['"Keep mine unmanaged" on a drop set', 'A', 5, 4],
    ['"Put plan\'s back" on an exercise swapped in with a failure set', 'B', 4, 4],
    ['"Keep mine unmanaged" on an exercise swapped in with a failure set', 'B', 4, 3],
    ['"Keep mine unmanaged" on Plank added with a warm-up', 'B', 4, 4],
    ['"Drop it" on a failure set under a health flag', 'A', 5, 4],
    ['"Drop it" on an exercise swapped in with a failure set under a health flag', 'B', 4, 3],
    ['E7 "Put them back"', 'B', 4, 4],
    ['E2: an app swap and a removed set', 'A', 6, 6],
  ];
  for (const [name, key, before, after] of rows) {
    test(`${name}: session ${key}'s agreedCount goes from ${before} to ${after}, the managed exercises it then holds`, () => {
      const { plan, rebased } = EXAMPLES[name]();
      assert.deepEqual([sessionOf(plan, key).agreedCount, managedIn(sessionOf(plan, key))], [before, before], 'the head holds its agreedCount');
      assert.deepEqual([sessionOf(rebased.plan, key).agreedCount, managedIn(sessionOf(rebased.plan, key))], [after, after]);
    });
  }
});

let storeModule = null;

/** DESIGN.md 4.14's prescription diff and no-silent-change check (engine/store/versions.mjs), loaded on first use. */
async function storeVersions() {
  storeModule ??= await import('../../engine/store/versions.mjs');
  return storeModule;
}

describe('every adopted edit names the paths it changes, keyed down to the session at least and never /sessions alone: the commit\'s no-silent-change check finds every change of the rebase covered (DESIGN.md 4.13 Rebased.adopted, 4.14 uncoveredPaths; [PRO 2.17])', () => {
  for (const [name, run] of Object.entries(EXAMPLES)) {
    test(name, async () => {
      const { prescriptionOf, diffPrescriptions, uncoveredPaths } = await storeVersions();
      const { plan, rebased } = run();
      const ops = diffPrescriptions(prescriptionOf(plan), prescriptionOf(rebased.plan));
      assert.ok(uncoveredPaths(ops, []).length > 0, 'the premise: the rebase changes what the check guards');
      assert.deepEqual(uncoveredPaths(ops, rebased.adopted), []);
      const paths = rebased.adopted.flatMap((a) => a.paths);
      assert.ok(!paths.includes('/sessions'), 'no adopted edit names /sessions alone');
      for (const p of paths) assert.match(p, /^\/(sessions|tracks)\/[^/]+(\/|$)/, `${p} names one session or one track`);
      for (const s of rebased.plan.prescription.sessions.filter((x) => x.status === 'active')) {
        assert.equal(s.agreedCount, managedIn(s), `session ${s.key} holds its agreedCount (C6)`);
      }
    });
  }
});
