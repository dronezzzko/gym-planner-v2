/**
 * The reconciliation design's worked examples through DESIGN.md 4.13 `reconcile` (the routine-states series E1 to
 * E3 and fixture F E4 to E8, E13, E14, E20; 7 items 5, 13 and 15, item 6 for E5's assisted rows, the other template
 * types being in reconcile-direction.test.mjs; DESIGN.md 13.2 "Drift detection"): routine states, the `unexplained`
 * flag, classes and reasons, questions (kinds, headers, options, the recommended option, the AskUserQuestion limits,
 * stable ids, their order) and observations, with the report fields of the design's 4.5 (`schema`, `mirror`,
 * `routineNote`, `counts`).
 *
 * Inputs follow DESIGN.md 4.13 as read in reconcile-fixtures.test.mjs: `reads` maps each routine id to the client's
 * getRoutine result (`{status: 'present', routine: <Hevy GET body>}` or `{status: 'deleted', routine: null}`), and
 * `versions` maps version numbers to plans.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  QUESTION_ORDER,
  RS_ROUTINE_ID,
  RS_WORKOUT_ID,
  T,
  assertAskable,
  assertClassCount,
  autoUpdate,
  currentOf,
  deepFreeze,
  exOf,
  fieldsOf,
  fixtureF,
  itemTag,
  labelsOf,
  live,
  liveEntries,
  nset,
  questionsOf,
  readsFor,
  reasonsOf,
  reconcileCtx,
  recommendedLabel,
  routineReport,
  routineStatesPlan,
  rsRaw,
  rsWorkout,
  substitutedSlot,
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

function run(plan, { cache = workoutCache(), changes = {}, reads, ctx = {} } = {}) {
  return reconcile(plan, cache, reads ?? readsFor(plan, changes), reconcileCtx(plan, ctx));
}

function nonAuto(rr) {
  return rr.items.filter((item) => item.class !== 'auto');
}

function classTags(items) {
  return items.map((item) => itemTag(item, { withClass: true })).sort();
}

function workoutReport(report, id) {
  const found = report.workouts.find((w) => w.id === id);
  assert.ok(found, `the report lists workout ${id}`);
  return found;
}

const LATER = '2026-11-25T08:00:00.000Z';

// Fixture F workouts of the design's examples.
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

function e4C(plan) {
  return currentOf(plan, 'A', '2026-11-23T19:02:10.300Z', (c) => autoUpdate(c, w101));
}

function e4bC(plan) {
  const c = e4C(plan);
  exOf(c, T.BENCH).sets.forEach((s) => { s.repRange = null; });
  return c;
}

function e7C(plan, edit = () => {}) {
  return currentOf(plan, 'B', '2026-11-24T19:30:00.600Z', (c) => {
    autoUpdate(c, w103);
    c.exercises[1] = { templateId: T.HACK_SQUAT, trackKey: null, supersetId: null, restSeconds: 120, note: null, sets: [12, 11, 10].map((r) => nset('normal', 120, r, null)) };
    c.exercises.pop();
    edit(c);
  });
}

function e5C(plan, key, templateId, kg) {
  return currentOf(plan, key, LATER, (c) => {
    for (const s of exOf(c, templateId).sets) if (s.type !== 'warmup') s.weightKg = kg;
  });
}

/** Fixture F at version 2: Bench written at 4 x 82.5 kg on 2026-11-28 (E8's baseline). */
function fixtureFv2() {
  return fixtureF((spec) => {
    spec.version = 2;
    spec.appliedAt = '2026-11-28T18:00:00.000Z';
    const a = spec.sessions[0];
    a.baselineAt = '2026-11-28T18:00:05.000Z';
    Object.assign(a.slots[0], { kg: 82.5, sets: 4 });
  });
}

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

function e8(plan) {
  return currentOf(plan, 'A', '2026-11-28T18:45:30.400Z', (c) => {
    exOf(c, T.BENCH).sets.pop();
    autoUpdate(c, w104);
  });
}

describe('E1 to E3: the routine-states series', () => {
  const rsReads = (state) => new Map([[RS_ROUTINE_ID, { status: 'present', routine: rsRaw(state) }]]);

  test('E1: an automatic update of the fixed Leg Extension, ranged exercises kept: auto-only, no question', () => {
    const plan = routineStatesPlan();
    const w = rsWorkout();
    const report = run(plan, { cache: workoutCache({ [w.id]: live(w) }), reads: rsReads('b-after-auto-update') });
    const rr = routineReport(report, plan, 'A');
    assert.equal(rr.state, 'auto-only');
    assert.equal(rr.unexplained, false, 'the routine changed 308 ms after the save: coincident');
    assertClassCount(rr, 'auto', 3);
    assert.deepEqual(nonAuto(rr), []);
    for (const item of rr.items) {
      assert.equal(item.key, '75A4F6C4#0');
      assert.equal(item.source, RS_WORKOUT_ID);
    }
    assert.deepEqual(report.questions, []);
    assert.equal(report.nothingNew, false);
    assert.equal(report.planId, plan.planId);
    assert.equal(report.runId, 'run-0007');
    assert.equal(report.schema, 'reconcile-report/1');
    assert.ok(!rr.items.some((i) => i.kind === 'routineNote'), 'R-09-031: no routine-note drift while GET cannot read it');
    assert.equal(rr.routineNote, 'unreadable');
    assert.equal(rr.mirror, null, 'no "Update Routine" in E1');
    assert.deepEqual(report.observations, { rangedUpdated: 0, rangedKept: 5, fixedUpdated: 1, fixedKept: 0 });
    const wr = workoutReport(report, RS_WORKOUT_ID);
    assert.equal(wr.transition, 'NEW');
    assert.equal(wr.session, 'A');
    assert.deepEqual([...wr.exposures].sort(), ['A0', 'A1', 'A2', 'A3', 'A4', 'A5']);
    assert.deepEqual(wr.substituted, []);
    assert.deepEqual(wr.skipped, []);
    assert.deepEqual(wr.unplanned, []);
  });

  test('E2: in-app edits on top of the automatic update: a swap, a removed set and a note edit, adopted without a question', () => {
    const plan = routineStatesPlan();
    const w = rsWorkout();
    const report = run(plan, { cache: workoutCache({ [w.id]: live(w) }), reads: rsReads('c-after-app-edit') });
    const rr = routineReport(report, plan, 'A');
    assert.equal(rr.state, 'drifted');
    assert.equal(rr.unexplained, false);
    assertClassCount(rr, 'auto', 3);
    assert.deepEqual(classTags(nonAuto(rr)), [
      'exerciseNote 6A6C31A5#0 =note',
      'setRemoved D04AC939#0 s2 =edit',
      'swap 79D0BB3A#0 79D0BB3A>07B38369 =edit',
    ]);
    assert.deepEqual(report.questions, []);
  });

  test('E3: a JSON 404 read as deleted gives the deleted state and the deleted question, "Recreate it" recommended', () => {
    const plan = routineStatesPlan();
    const report = run(plan, { reads: new Map([[RS_ROUTINE_ID, { status: 'deleted', routine: null }]]) });
    assert.equal(routineReport(report, plan, 'A').state, 'deleted');
    const [q] = questionsOf(report, 'deleted');
    assert.equal(report.questions.length, 1);
    assert.equal(q.header, 'Session');
    assert.deepEqual(labelsOf(q), ['Recreate it', 'Retire session', 'Not now']);
    assert.equal(recommendedLabel(q), 'Recreate it');
    assert.equal(report.nothingNew, false);
  });
});

describe('E4: automatic updates on ranged sets (D-016)', () => {
  test('15 value items, all auto from w-101; auto-only; rangedUpdated 5', () => {
    const plan = fixtureF();
    const report = run(plan, { cache: workoutCache(liveEntries(w101)), changes: { A: e4C(plan) } });
    const rr = routineReport(report, plan, 'A');
    assert.equal(rr.state, 'auto-only');
    assert.equal(rr.unexplained, false);
    assertClassCount(rr, 'auto', 15);
    assert.deepEqual(nonAuto(rr), []);
    for (const item of rr.items) assert.equal(item.source, 'w-101');
    const bench = rr.items.filter((i) => i.key === '79D0BB3A#0');
    assert.deepEqual(bench.map((i) => [i.kind, i.set, fieldsOf(i)]), [0, 1, 2].map((j) => ['value', j, ['reps', 'weightKg']]), 'Bench sets 0 to 2 with weight 80 to 82.5 and reps');
    assert.equal(rr.items.filter((i) => i.key !== '79D0BB3A#0' && fieldsOf(i).join() === 'reps').length, 12, '12 reps-only items');
    assert.deepEqual(report.questions, []);
    assert.deepEqual(report.observations, { rangedUpdated: 5, rangedKept: 0, fixedUpdated: 0, fixedKept: 0 });
    for (const key of ['B', 'C']) assert.equal(routineReport(report, plan, key).state, 'unchanged');
    const wr = workoutReport(report, 'w-101');
    assert.equal(wr.transition, 'NEW');
    assert.equal(wr.session, 'A');
    assert.deepEqual([...wr.exposures].sort(), ['A0', 'A1', 'A2', 'A3', 'A4']);
  });

  test('E4b: Bench comes back without rep_range: 3 auto-range items, drifted, one range-cleared question', () => {
    const plan = fixtureF();
    const report = run(plan, { cache: workoutCache(liveEntries(w101)), changes: { A: e4bC(plan) } });
    const rr = routineReport(report, plan, 'A');
    assert.equal(rr.state, 'drifted');
    assertClassCount(rr, 'auto', 15);
    assert.deepEqual(classTags(nonAuto(rr)), [
      'repRange 79D0BB3A#0 s0 =auto-range',
      'repRange 79D0BB3A#0 s1 =auto-range',
      'repRange 79D0BB3A#0 s2 =auto-range',
    ]);
    assert.deepEqual(report.questions.map((q) => q.kind), ['range-cleared']);
    const [q] = report.questions;
    assert.equal(q.header, 'Rep ranges');
    assert.deepEqual(labelsOf(q), ['Restore ranges', 'Keep fixed reps']);
    assert.equal(recommendedLabel(q), 'Restore ranges');
  });

  test('E4b with the policy stored as restore: 3 auto range items, auto-only, no question', () => {
    const plan = fixtureF();
    plan.runtime.sync.policy.rangeClearedByAuto = 'restore';
    const report = run(plan, { cache: workoutCache(liveEntries(w101)), changes: { A: e4bC(plan) } });
    const rr = routineReport(report, plan, 'A');
    assert.equal(rr.state, 'auto-only');
    assertClassCount(rr, 'auto', 18);
    assert.deepEqual(nonAuto(rr), []);
    assert.deepEqual(report.questions, []);
  });

  test('E4b with the policy stored as adopt: 3 edit range items, no question', () => {
    const plan = fixtureF();
    plan.runtime.sync.policy.rangeClearedByAuto = 'adopt';
    const report = run(plan, { cache: workoutCache(liveEntries(w101)), changes: { A: e4bC(plan) } });
    const rr = routineReport(report, plan, 'A');
    assert.equal(rr.state, 'drifted');
    assert.deepEqual(classTags(nonAuto(rr)), ['repRange 79D0BB3A#0 s0 =edit', 'repRange 79D0BB3A#0 s1 =edit', 'repRange 79D0BB3A#0 s2 =edit']);
    assert.deepEqual(report.questions, []);
  });
});

describe('E5: value edits with no workout since the baseline (MAX_ADOPTED_HARDER_CHANGE = one load step)', () => {
  const rows = [
    { name: 'Squat 100 to 97.5 kg', key: 'B', t: T.SQUAT, kg: 97.5, cls: 'edit' },
    { name: 'Squat 100 to 102.5 kg (one step harder)', key: 'B', t: T.SQUAT, kg: 102.5, cls: 'edit' },
    { name: 'Squat 100 to 105 kg', key: 'B', t: T.SQUAT, kg: 105, cls: 'ambiguous', reasons: ['large-harder-change'], recommended: 'Use plan numbers' },
    { name: 'Squat 100 to 1000 kg', key: 'B', t: T.SQUAT, kg: 1000, cls: 'ambiguous', reasons: ['large-harder-change', 'possible-typo'], recommended: 'Use plan numbers' },
    { name: 'Pull Up (Assisted) 20 to 15 kg (one step harder)', key: 'C', t: T.PULL_UP_ASSISTED, kg: 15, cls: 'edit' },
    { name: 'Pull Up (Assisted) 20 to 10 kg', key: 'C', t: T.PULL_UP_ASSISTED, kg: 10, cls: 'ambiguous', reasons: ['large-harder-change'], recommended: 'Use plan numbers' },
    { name: 'Pull Up (Assisted) 20 to 25 kg (easier)', key: 'C', t: T.PULL_UP_ASSISTED, kg: 25, cls: 'edit' },
  ];
  for (const row of rows) {
    test(`${row.name}: ${row.cls}${row.reasons ? ` (${row.reasons.join(', ')})` : ''}`, () => {
      const plan = fixtureF();
      const report = run(plan, { changes: { [row.key]: e5C(plan, row.key, row.t, row.kg) } });
      const rr = routineReport(report, plan, row.key);
      assert.equal(rr.state, 'drifted');
      assert.equal(rr.unexplained, false);
      const items = rr.items.filter((i) => i.key === `${row.t}#0`);
      assert.equal(items.length, 3, 'one value item per working set');
      for (const item of items) {
        assert.equal(item.kind, 'value');
        assert.deepEqual(fieldsOf(item), ['weightKg']);
        assert.equal(item.class, row.cls);
        assert.deepEqual(reasonsOf(item), row.reasons ?? []);
      }
      if (row.cls === 'edit') {
        assert.deepEqual(report.questions, []);
      } else {
        assert.deepEqual(report.questions.map((q) => q.kind), ['value'], 'one value question for the exercise');
        const [q] = report.questions;
        assert.equal(q.header, 'Values');
        assert.deepEqual(new Set(labelsOf(q)), new Set(["Keep Hevy's numbers", 'Use plan numbers']));
        assert.equal(recommendedLabel(q), row.recommended);
      }
    });
  }

  test('Squat 100 to 90 kg plus a deleted event for a never-seen id after the baseline: unseen-deleted-workout, "Keep Hevy\'s numbers"', () => {
    const plan = fixtureF();
    const cache = workoutCache({ 'w-gone': tombstone(null, '2026-11-24T12:00:00.000Z') });
    const report = run(plan, { cache, changes: { B: e5C(plan, 'B', T.SQUAT, 90) } });
    const items = routineReport(report, plan, 'B').items.filter((i) => i.key === 'D04AC939#0');
    assert.equal(items.length, 3);
    for (const item of items) {
      assert.equal(item.class, 'ambiguous');
      assert.deepEqual(reasonsOf(item), ['unseen-deleted-workout']);
    }
    const [q] = questionsOf(report, 'value');
    assert.equal(recommendedLabel(q), "Keep Hevy's numbers");
  });

  test('a never-seen deletion dated before the baseline flags nothing: the same change is an edit', () => {
    const plan = fixtureF();
    const cache = workoutCache({ 'w-gone': tombstone(null, '2026-11-20T12:00:00.000Z') });
    const report = run(plan, { cache, changes: { B: e5C(plan, 'B', T.SQUAT, 90) } });
    for (const item of routineReport(report, plan, 'B').items) assert.equal(item.class, 'edit');
    assert.deepEqual(report.questions, []);
  });

  test('a never-seen deletion without deleted_at flags every routine', () => {
    const plan = fixtureF();
    const cache = workoutCache({ 'w-gone': tombstone(null, null) });
    const report = run(plan, { cache, changes: { B: e5C(plan, 'B', T.SQUAT, 90), C: e5C(plan, 'C', T.LAT_PULLDOWN, 57.5) } });
    for (const key of ['B', 'C']) {
      for (const item of routineReport(report, plan, key).items) assert.deepEqual(reasonsOf(item), ['unseen-deleted-workout'], `${key} ${itemTag(item)}`);
    }
  });
});

describe('E6: a value typed after a workout from the same routine', () => {
  test('12 auto items; Squat set 3 is split and its residual 95 kg is asked, "Keep Hevy\'s numbers" recommended', () => {
    const plan = fixtureF();
    const C = currentOf(plan, 'B', LATER, (c) => {
      autoUpdate(c, w102);
      exOf(c, T.SQUAT).sets[3].weightKg = 95;
    });
    const report = run(plan, { cache: workoutCache(liveEntries(w102)), changes: { B: C } });
    const rr = routineReport(report, plan, 'B');
    assert.equal(rr.state, 'drifted');
    assert.equal(rr.unexplained, false);
    assertClassCount(rr, 'auto', 12);
    const asked = nonAuto(rr);
    assert.deepEqual(classTags(asked), ['value D04AC939#0 s3 reps+weightKg =ambiguous']);
    assert.deepEqual(reasonsOf(asked[0]), ['workout-since-baseline']);
    assert.deepEqual(report.questions.map((q) => q.kind), ['value']);
    assert.equal(recommendedLabel(report.questions[0]), "Keep Hevy's numbers");
  });
});

describe('E7: "Update Routine" with a swap and a skipped exercise', () => {
  test('the swap is a mirror, the removal a mirror asked about, 7 values auto', () => {
    const plan = fixtureF();
    const report = run(plan, { cache: workoutCache(liveEntries(w103)), changes: { B: e7C(plan) } });
    const rr = routineReport(report, plan, 'B');
    assert.equal(rr.state, 'drifted');
    assert.equal(rr.unexplained, false);
    assert.equal(rr.mirror, 'w-103');
    assertClassCount(rr, 'auto', 7);
    assertClassCount(rr, 'mirror', 2);
    assert.deepEqual(classTags(nonAuto(rr)), ['removed B8127AD1#0 =mirror', 'swap C7973E0E#0 C7973E0E>1E42FD5F =mirror']);
    for (const item of nonAuto(rr)) assert.equal(item.source, 'w-103');
    assert.deepEqual(report.questions.map((q) => q.kind), ['removal']);
    const [q] = report.questions;
    assert.equal(q.header, 'Removed');
    assert.deepEqual(labelsOf(q), ['Put them back', 'Keep them out']);
    assert.equal(recommendedLabel(q), 'Put them back');
    const wr = workoutReport(report, 'w-103');
    assert.equal(wr.transition, 'NEW');
    assert.equal(wr.session, 'B');
    assert.deepEqual([...wr.exposures].sort(), ['B0', 'B2']);
    assert.deepEqual(wr.substituted.map((s) => [substitutedSlot(s), s.by]), [['B1', T.HACK_SQUAT]]);
    assert.deepEqual(wr.skipped, ['B3']);
    assert.deepEqual(wr.unplanned, [T.HACK_SQUAT]);
  });

  test('E7b: the same removal made in the editor with no workout is one edit item and no question', () => {
    const plan = fixtureF();
    const report = run(plan, { changes: { B: currentOf(plan, 'B', '2026-11-26T09:00:00.000Z', (c) => { c.exercises.pop(); }) } });
    const rr = routineReport(report, plan, 'B');
    assert.equal(rr.state, 'drifted');
    assert.deepEqual(classTags(rr.items), ['removed B8127AD1#0 =edit']);
    assert.deepEqual(report.questions, []);
  });

  test('an "Update Routine" that removes every managed exercise offers "Retire session" instead of "Keep them out"', () => {
    const plan = fixtureF();
    const face = { templateId: T.FACE_PULL, trackKey: null, supersetId: null, restSeconds: 60, note: null, sets: [0, 1, 2].map(() => nset('normal', 20, 15, null)) };
    plan.runtime.pushed.B.baseline.exercises.push(face);
    const wOnly = workout({ id: 'w-105', routineId: 'routine-B', start: '2026-11-25T18:00:00+00:00', created: '2026-11-25T19:00:00.000Z', exercises: [wx(T.FACE_PULL, [[20, 15], [20, 15], [20, 15]])] });
    const C = currentOf(plan, 'B', '2026-11-25T19:00:00.400Z', (c) => { c.exercises = c.exercises.filter((e) => e.templateId === T.FACE_PULL); });
    const report = run(plan, { cache: workoutCache(liveEntries(wOnly)), changes: { B: C } });
    const removed = routineReport(report, plan, 'B').items.filter((i) => i.kind === 'removed');
    assert.deepEqual(removed.map((i) => [i.key, i.class]).sort(), [
      ['2B4B7310#0', 'mirror'],
      ['B8127AD1#0', 'mirror'],
      ['C7973E0E#0', 'mirror'],
      ['D04AC939#0', 'mirror'],
    ]);
    const [q] = questionsOf(report, 'removal');
    assert.deepEqual(labelsOf(q), ['Put them back', 'Retire session']);
    assert.equal(recommendedLabel(q), 'Put them back');
  });
});

describe('E8: stale base', () => {
  test('a workout started before the write saved the old layout: setRemoved is stale, "Re-apply plan" recommended; 15 values auto', () => {
    const v1 = fixtureF();
    const v2 = fixtureFv2();
    const report = reconcile(v2, workoutCache(liveEntries(w104)), readsFor(v2, { A: e8(v2) }), reconcileCtx(v2, { versions: versionsOf(v1, v2) }));
    const rr = routineReport(report, v2, 'A');
    assertClassCount(rr, 'auto', 15);
    assert.deepEqual(classTags(nonAuto(rr)), ['setRemoved 79D0BB3A#0 s3 =stale']);
    assert.equal(nonAuto(rr)[0].source, 'w-104');
    assert.deepEqual(report.questions.map((q) => q.kind), ['stale']);
    const [q] = report.questions;
    assert.equal(q.header, 'Old layout');
    assert.deepEqual(labelsOf(q), ['Re-apply plan', "Keep Hevy's layout"]);
    assert.equal(recommendedLabel(q), 'Re-apply plan');
    const wr = workoutReport(report, 'w-104');
    assert.equal(wr.transition, 'NEW');
    assert.deepEqual([...wr.exposures].sort(), ['A0', 'A1', 'A2', 'A3', 'A4']);
  });
});

describe('E13: pounds', () => {
  function lbPlan() {
    return fixtureF((spec) => {
      Object.assign(spec.sessions[2].slots[0], { unit: 'lb', loadC: 13500, stepC: 500, weightKg: 135 * 0.45359237 });
    });
  }
  const w113 = (benchKg) => workout({
    id: 'w-113',
    routineId: 'routine-C',
    start: '2026-11-26T18:00:00+00:00',
    created: '2026-11-26T19:00:00.000Z',
    exercises: [
      wx(T.BENCH, [[benchKg, 12], [benchKg, 11], [benchKg, 10]]),
      wx(T.LAT_PULLDOWN, [[60, 12], [60, 11], [60, 10]]),
      wx(T.PULL_UP_ASSISTED, [[20, 10], [20, 9], [20, 8]]),
    ],
  });

  test('a: 135 lb logged as 135 / 2.20462 kg: the Bench items carry only reps, all auto', () => {
    const plan = lbPlan();
    const w = w113(135 / 2.20462);
    const report = run(plan, { cache: workoutCache(liveEntries(w)), changes: { C: currentOf(plan, 'C', '2026-11-26T19:00:00.300Z', (c) => autoUpdate(c, w)) } });
    const rr = routineReport(report, plan, 'C');
    assert.equal(rr.state, 'auto-only');
    assertClassCount(rr, 'auto', 9);
    const bench = rr.items.filter((i) => i.key === '79D0BB3A#0');
    assert.deepEqual(bench.map((i) => fieldsOf(i)), [['reps'], ['reps'], ['reps']], 'the 0.0000728 kg difference is no weight item');
  });

  test('b: a logged 140 lb gives weight and reps items, all auto', () => {
    const plan = lbPlan();
    const w = w113(140 / 2.20462);
    const report = run(plan, { cache: workoutCache(liveEntries(w)), changes: { C: currentOf(plan, 'C', '2026-11-26T19:00:00.300Z', (c) => autoUpdate(c, w)) } });
    const rr = routineReport(report, plan, 'C');
    assert.equal(rr.state, 'auto-only');
    assertClassCount(rr, 'auto', 9);
    const bench = rr.items.filter((i) => i.key === '79D0BB3A#0');
    assert.deepEqual(bench.map((i) => fieldsOf(i)), [['reps', 'weightKg'], ['reps', 'weightKg'], ['reps', 'weightKg']]);
  });
});

describe('E14: a change GET cannot show (routine-C equal to its baseline, updated_at 2026-11-27T12:00:00.000Z)', () => {
  const unchangedC = (plan, at = '2026-11-27T12:00:00.000Z') => currentOf(plan, 'C', at);
  const fromC = (created, logged = [[65, 12], [65, 11], [65, 10]]) => workout({
    id: 'w-114',
    routineId: 'routine-C',
    start: '2026-11-27T10:00:00+00:00',
    created,
    exercises: [wx(T.BENCH, logged), wx(T.LAT_PULLDOWN, [[60, 12], [60, 11], [60, 10]]), wx(T.PULL_UP_ASSISTED, [[20, 10], [20, 9], [20, 8]])],
  });

  test('no workout: unexplained-update, unexplained set, no item', () => {
    const plan = fixtureF();
    const rr = routineReport(run(plan, { changes: { C: unchangedC(plan) } }), plan, 'C');
    assert.equal(rr.state, 'unexplained-update');
    assert.equal(rr.unexplained, true);
    assert.deepEqual(rr.items, []);
  });

  test('a workout saved at 11:59:58.000Z: touched, no question', () => {
    const plan = fixtureF();
    const report = run(plan, { cache: workoutCache(liveEntries(fromC('2026-11-27T11:59:58.000Z'))), changes: { C: unchangedC(plan) } });
    const rr = routineReport(report, plan, 'C');
    assert.equal(rr.state, 'touched');
    assert.equal(rr.unexplained, false);
    assert.deepEqual(report.questions, []);
  });

  test('a workout saved at 11:40:00.000Z (20 minutes, beyond SKEW_MS): unexplained-update', () => {
    const plan = fixtureF();
    const rr = routineReport(run(plan, { cache: workoutCache(liveEntries(fromC('2026-11-27T11:40:00.000Z'))), changes: { C: unchangedC(plan) } }), plan, 'C');
    assert.equal(rr.state, 'unexplained-update');
    assert.equal(rr.unexplained, true);
  });

  test('d: a workout saved at 11:00:00.000Z explains 9 auto values and updated_at is 13:30: auto-only with unexplained set', () => {
    const plan = fixtureF();
    const w = fromC('2026-11-27T11:00:00.000Z');
    const C = currentOf(plan, 'C', '2026-11-27T13:30:00.000Z', (c) => autoUpdate(c, w));
    const rr = routineReport(run(plan, { cache: workoutCache(liveEntries(w)), changes: { C } }), plan, 'C');
    assert.equal(rr.state, 'auto-only');
    assert.equal(rr.unexplained, true);
    assertClassCount(rr, 'auto', 9);
  });
});

describe('E20 and U1', () => {
  test('E20: reps on ranged sets with nothing to explain them: 3 display items, drifted, not unexplained, no question', () => {
    const plan = fixtureF();
    const C = currentOf(plan, 'C', '2026-11-26T09:00:00.000Z', (c) => { exOf(c, T.LAT_PULLDOWN).sets.forEach((s) => { s.reps = 12; }); });
    const report = run(plan, { changes: { C } });
    const rr = routineReport(report, plan, 'C');
    assert.equal(rr.state, 'drifted');
    assert.equal(rr.unexplained, false);
    assert.deepEqual(classTags(rr.items), ['value 6A6C31A5#0 s0 reps =display', 'value 6A6C31A5#0 s1 reps =display', 'value 6A6C31A5#0 s2 reps =display']);
    for (const item of rr.items) assert.deepEqual(item.displayFields, ['reps']);
    assert.deepEqual(report.questions, []);
  });

  test('U1: changes on an exercise unmanaged in the baseline are unmanaged and never asked about', () => {
    const plan = fixtureF();
    plan.runtime.pushed.A.baseline.exercises.push({ templateId: T.FACE_PULL, trackKey: null, supersetId: null, restSeconds: 60, note: 'Mine.', sets: [0, 1, 2].map(() => nset('normal', 20, 15, null)) });
    const C = currentOf(plan, 'A', LATER, (c) => {
      const face = exOf(c, T.FACE_PULL);
      face.sets.forEach((s) => { s.weightKg = 40; });
      face.restSeconds = 90;
    });
    const report = run(plan, { changes: { A: C } });
    const rr = routineReport(report, plan, 'A');
    assert.ok(rr.items.length >= 4);
    for (const item of rr.items) assert.equal(item.class, 'unmanaged', itemTag(item));
    assert.deepEqual(report.questions, []);
  });

  test('routines equal to their baselines are unchanged', () => {
    const plan = fixtureF();
    const report = run(plan);
    for (const key of ['A', 'B', 'C']) {
      const rr = routineReport(report, plan, key);
      assert.equal(rr.state, 'unchanged');
      assert.deepEqual(rr.items, []);
    }
    assert.deepEqual(report.questions, []);
  });
});

describe('questions (reconciliation design 2.3.10, 7 item 15)', () => {
  function scenarioS1() {
    const plan = fixtureF();
    const cache = workoutCache(liveEntries(w101, w103));
    return { plan, cache, reads: readsFor(plan, { A: e4bC(plan), B: e7C(plan), C: e5C(plan, 'C', T.PULL_UP_ASSISTED, 10) }) };
  }

  test('questions come in the order pending, deleted, folder, validator, stale, removal, value, range-cleared, ...', () => {
    const s1 = scenarioS1();
    const r1 = reconcile(s1.plan, s1.cache, s1.reads, reconcileCtx(s1.plan));
    assert.deepEqual(r1.questions.map((q) => q.kind), ['removal', 'value', 'range-cleared']);

    const plan2 = fixtureF();
    const C2 = currentOf(plan2, 'B', LATER, (c) => {
      autoUpdate(c, w102);
      exOf(c, T.SQUAT).sets[3].weightKg = 95;
    });
    const r2 = run(plan2, { cache: workoutCache(liveEntries(w102)), changes: { A: 'deleted', B: C2 } });
    assert.deepEqual(r2.questions.map((q) => q.kind), ['deleted', 'value']);

    const v1 = fixtureF();
    const v2 = fixtureFv2();
    const r3 = reconcile(v2, workoutCache(liveEntries(w104, w103)), readsFor(v2, { A: e8(v2), B: e7C(v2) }), reconcileCtx(v2, { versions: versionsOf(v1, v2) }));
    assert.deepEqual(r3.questions.map((q) => q.kind), ['stale', 'removal']);

    for (const report of [r1, r2, r3]) {
      const ranks = report.questions.map((q) => QUESTION_ORDER.indexOf(q.kind));
      assert.ok(ranks.every((r) => r >= 0), 'every kind is one of 2.3.10');
      assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
    }
  });

  test('question ids are stable across identical runs and change when Hevy\'s state changes', () => {
    const first = scenarioS1();
    const second = scenarioS1();
    const a = reconcile(first.plan, first.cache, first.reads, reconcileCtx(first.plan));
    const b = reconcile(second.plan, second.cache, second.reads, reconcileCtx(second.plan));
    assert.deepEqual(a.questions.map((q) => q.id), b.questions.map((q) => q.id));
    assert.equal(new Set(a.questions.map((q) => q.id)).size, a.questions.length, 'ids are distinct');
    const plan = fixtureF();
    const changed = reconcile(plan, workoutCache(liveEntries(w101, w103)), readsFor(plan, {
      A: e4bC(plan),
      B: e7C(plan, (c) => { exOf(c, T.RDL).restSeconds = 120; }),
      C: e5C(plan, 'C', T.PULL_UP_ASSISTED, 10),
    }), reconcileCtx(plan));
    const removalBefore = questionsOf(a, 'removal')[0].id;
    const removalAfter = questionsOf(changed, 'removal')[0].id;
    assert.notEqual(removalAfter, removalBefore, 'a different C gives a different removal question id');
    assert.equal(questionsOf(changed, 'value')[0].id, questionsOf(a, 'value')[0].id, 'routine-C is unchanged, so its question keeps its id');
  });

  test('every question kind reconcile raises fits AskUserQuestion: a header of 12 characters or fewer, 2 to 4 options, labels of 1 to 5 words without commas, the recommended option first', () => {
    const reports = [];
    const s1 = scenarioS1();
    reports.push(reconcile(s1.plan, s1.cache, s1.reads, reconcileCtx(s1.plan)));
    const p2 = fixtureF();
    reports.push(run(p2, { changes: { A: 'deleted', B: e5C(p2, 'B', T.SQUAT, 105) } }));
    const v1 = fixtureF();
    const v2 = fixtureFv2();
    reports.push(reconcile(v2, workoutCache(liveEntries(w104)), readsFor(v2, { A: e8(v2) }), reconcileCtx(v2, { versions: versionsOf(v1, v2) })));
    const questions = reports.flatMap((r) => r.questions);
    assert.deepEqual([...new Set(questions.map((q) => q.kind))].sort(), ['deleted', 'range-cleared', 'removal', 'stale', 'value']);
    for (const q of questions) assertAskable(q);
  });
});

describe('reconcile is pure', () => {
  test('it reads no clock, leaves its inputs unchanged and gives the same report twice', () => {
    const plan = deepFreeze(fixtureF());
    const cache = deepFreeze(workoutCache(liveEntries(w101, w103)));
    const reads = deepFreeze(readsFor(plan, { A: e4bC(plan), B: e7C(plan) }));
    const ctx = deepFreeze(reconcileCtx(plan));
    const first = withNoClock(() => reconcile(plan, cache, reads, ctx));
    const second = withNoClock(() => reconcile(plan, cache, reads, ctx));
    assert.deepEqual(first, second);
  });

  test('the order of the cache\'s workouts and of the reads does not change the report', () => {
    const plan = fixtureF();
    const forward = reconcile(plan, workoutCache(liveEntries(w101, w103)), readsFor(plan, { A: e4bC(plan), B: e7C(plan) }), reconcileCtx(plan));
    const reads = readsFor(plan, { A: e4bC(plan), B: e7C(plan) });
    const reversedReads = new Map([...reads].reverse());
    const backward = reconcile(plan, workoutCache(liveEntries(w103, w101)), reversedReads, reconcileCtx(plan));
    assert.deepEqual(backward, forward);
  });
});
