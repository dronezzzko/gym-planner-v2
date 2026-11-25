/**
 * The rebase on the user's answers (DESIGN.md 4.13 `rebase`; the reconciliation design 2.4 steps 1 to 6, 2.3.3 step 6,
 * 2.3.10, 2.7, 7 items 8 and 21; E2, E4 to E8, E20). `Rebased` is read as the input DESIGN.md 4.15 `recalculate`
 * takes: `plan` (the head with the run's ledger, exposures, repairs and adopted edits applied), `exposures` (the open
 * exposures this run decides), `pinned` (track ids pinned by adopted values), `adopted` (adopted edits; a swap-in or
 * addition carries `needsTargets: true`, a swap `replaces`), `skipped` and `routines` (one status per session:
 * `resolved`, `skipped`, `recreate` or `retired`). Answers use the `answers/1` file of DESIGN.md 5.4, with
 * reconciliation answers under `reconcile`. Slot keys and track ids follow DESIGN.md 6c: a slot swapped in or added
 * takes the next free index of its session, and a track is `tr-<templateId>-<n>`.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RS_ROUTINE_ID,
  R,
  T,
  autoUpdate,
  currentOf,
  decisionOf,
  deepFreeze,
  exOf,
  exposureOf,
  fingerprintOf,
  fixtureF,
  labelsOf,
  ledgerEntry,
  liveEntries,
  live,
  nset,
  optionId,
  questionsOf,
  readsFor,
  reconcileCtx,
  routineStatesPlan,
  rsRaw,
  rsWorkout,
  syncFn,
  tombstone,
  versionsOf,
  withNoClock,
  workout,
  workoutCache,
  ws,
  wx,
} from './reconcile-fixtures.test.mjs';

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
  return { plan, report };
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

  test('unanswered: no policy is stored and routine-A is skipped', () => {
    const { plan, report } = e4b();
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    assert.equal(rebased.plan.runtime.sync.policy.rangeClearedByAuto, null);
    assert.equal(statusOf(rebased, 'A').status, 'skipped');
    assert.deepEqual(rebased.exposures.filter((e) => e.workoutId === 'w-101'), [], 'routine-A\'s tracks keep their exposures open');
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

  test('an app edit that ungroups the Lateral Raise and Curl pair: the first member gets a straight-set plan rest, never 0 s; the last keeps its 90 s', () => {
    const plan = fixtureF();
    const report = reportFor(plan, { A: currentOf(plan, 'A', LATER, (c) => { exOf(c, T.LATERAL).supersetId = null; exOf(c, T.CURL).supersetId = null; }) });
    const rebased = rebase(plan, report, answersFile(plan, report, {}));
    const a3 = slotOf(rebased.plan, 'A', 'A3');
    const a4 = slotOf(rebased.plan, 'A', 'A4');
    assert.deepEqual([a3.supersetGroup, a4.supersetGroup], [null, null]);
    const [lo, hi] = R.get('rest.ranges').isolation;
    assert.ok(a3.restSeconds >= lo && a3.restSeconds <= hi, `A3's rest ${a3.restSeconds} s is a straight-set rest within the isolation range [${lo}, ${hi}]`);
    assert.equal(a3.restSource, 'plan');
    assert.deepEqual([a4.restSeconds, a4.restSource], [90, 'plan']);
  });

  test('the same ungrouping with the first member\'s timer also set to 90 s keeps 90 s as the user\'s', () => {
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
    assert.deepEqual([a3.supersetGroup, a3.restSeconds, a3.restSource], [null, 90, 'user']);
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
