/**
 * The classification table of the reconciliation design 2.3.6 and 2.3.7 (DESIGN.md 4.13 `classify`; 7 item 5;
 * DESIGN.md 13.2 "Drift detection"): one fixture per rule U1, V1 to V5, R1, R2, S1 to S3, E1 and N1, the
 * newest-workout rule (R-09-025), the corresponding set when set counts differ, and ranged and fixed sets treated
 * alike (D-016). Items come from `diffItems`. The candidate rules of 2.3.6 (earlier bodies of an edited workout, the
 * last body of a deleted one, a workout new this run that was saved before the baseline, and the inclusive SKEW_MS
 * bounds of `K`, `Kall` and coincidence) are tested through `reconcile`, which builds the candidates from the cache.
 *
 * The `classify` context of DESIGN.md 4.13 carries no template type and no load step, which `large-harder-change`
 * needs; that reason, E5 and the type-aware "harder" are tested through `reconcile` in reconcile-report.test.mjs and
 * reconcile-direction.test.mjs. Here every residual change is easier for every template type (less weight on a
 * non-assisted exercise, fewer reps) unless a test says otherwise.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  R,
  SKEW_MS,
  T,
  addMs,
  autoUpdate,
  currentOf,
  decisionOf,
  deepFreeze,
  exOf,
  exposureOf,
  fixtureF,
  itemTag,
  ledgerEntry,
  live,
  liveEntries,
  nset,
  questionsOf,
  readsFor,
  reasonsOf,
  reconcileCtx,
  routineReport,
  routineStatesPlan,
  RS_ROUTINE_ID,
  syncFn,
  tombstone,
  withNoClock,
  workout,
  workoutCache,
  ws,
  wx,
} from './reconcile-fixtures.test.mjs';

const diffItems = (...args) => syncFn('diffItems')(...args);
const classify = (...args) => syncFn('classify')(...args);
const reconcile = (...args) => syncFn('reconcile')(...args);

const NO_POLICY = Object.freeze({ rangeClearedByAuto: null });

/** Classifies diffItems(B, C) and returns the classified items keyed by their tag. */
function classified(B, C, { K = [], Kall = K, unseenDeletion = false, policy = NO_POLICY } = {}) {
  const items = diffItems(B, C);
  const out = classify(items, { B, C, K, Kall, unseenDeletion, policy, rules: R });
  assert.equal(out.length, items.length, 'one classified item per diff item');
  return new Map(out.map((item) => [itemTag(item), item]));
}

function classesOf(byTag) {
  return Object.fromEntries([...byTag].map(([tag, item]) => [tag, item.class]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function assertAll(byTag, cls, { source, prefix = '' } = {}) {
  const chosen = [...byTag].filter(([tag]) => tag.startsWith(prefix));
  assert.ok(chosen.length > 0, `some item starts with "${prefix}"`);
  for (const [tag, item] of chosen) {
    assert.equal(item.class, cls, `${tag} is ${cls}`);
    if (source !== undefined) assert.equal(item.source, source, `${tag} source`);
  }
}

const plan = fixtureF();
const B_A = plan.runtime.pushed.A.baseline;
const B_B = plan.runtime.pushed.B.baseline;
const B_C = plan.runtime.pushed.C.baseline;
const cur = (key, at, mutate) => currentOf(plan, key, at, mutate);
const LATER = '2026-11-25T08:00:00.000Z';

// E6's workout from routine-B (created 2026-11-24T19:30:00.000Z).
const w102 = workout({
  id: 'w-102',
  routineId: 'routine-B',
  start: '2026-11-24T18:00:00.000Z',
  created: '2026-11-24T19:30:00.000Z',
  exercises: [
    wx(T.SQUAT, [ws(60, 5, { type: 'warmup' }), ws(100, 8), ws(100, 7), ws(100, 6)]),
    wx(T.LEG_PRESS, [[160, 12], [160, 11], [160, 10]]),
    wx(T.RDL, [[90, 10], [90, 9], [90, 9]]),
    wx(T.LEG_CURL, [[45, 12], [45, 11], [45, 10]]),
  ],
});

// E7's "Update Routine" workout: Leg Press swapped for Hack Squat, Lying Leg Curl skipped.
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

// A workout from routine-B saved after C's last change: in Kall, never in K.
const LATE_SPEC = Object.freeze({
  id: 'w-late',
  routineId: 'routine-B',
  start: '2026-11-25T09:00:00.000Z',
  created: '2026-11-25T10:00:00.000Z',
  exercises: [wx(T.RDL, [[90, 10], [90, 9], [90, 9]])],
});
const wLate = workout(LATE_SPEC);

describe('U1: an exercise unmanaged in the baseline', () => {
  const BU = structuredClone(B_B);
  BU.exercises.push({ templateId: T.FACE_PULL, trackKey: null, supersetId: null, restSeconds: 60, note: 'My face pulls.', sets: [0, 1, 2].map(() => nset('normal', 20, 15, null)) });
  const wU = workout({ id: 'w-u', routineId: 'routine-B', start: '2026-11-24T18:00:00.000Z', created: '2026-11-24T19:30:00.000Z', exercises: [wx(T.FACE_PULL, [[25, 15], [25, 15], [25, 15]])] });

  test('every item on it is unmanaged, even values a candidate would explain', () => {
    const C = structuredClone(BU);
    C.updatedAt = '2026-11-24T19:30:00.300Z';
    for (const e of C.exercises) e.trackKey = null;
    const face = exOf(C, T.FACE_PULL);
    face.sets.forEach((s) => { s.weightKg = 25; });
    face.restSeconds = 90;
    face.note = 'My face pulls, rope.';
    const byTag = classified(BU, C, { K: [wU] });
    assert.deepEqual(classesOf(byTag), {
      'exerciseNote BE640BA0#0': 'unmanaged',
      'rest BE640BA0#0': 'unmanaged',
      'value BE640BA0#0 s0 weightKg': 'unmanaged',
      'value BE640BA0#0 s1 weightKg': 'unmanaged',
      'value BE640BA0#0 s2 weightKg': 'unmanaged',
    });
  });

  test('its removal is unmanaged too', () => {
    const C = structuredClone(BU);
    C.updatedAt = LATER;
    for (const e of C.exercises) e.trackKey = null;
    C.exercises.pop();
    assert.deepEqual(classesOf(classified(BU, C)), { 'removed BE640BA0#0': 'unmanaged' });
  });
});

describe('V1 and V2: automatic updates come from the newest candidate only', () => {
  test('V1: every value equal on every value field to the newest candidate is auto, sourced to it', () => {
    const C = cur('B', '2026-11-24T19:30:00.300Z', (c) => autoUpdate(c, w102));
    const byTag = classified(B_B, C, { K: [w102] });
    assert.equal(byTag.size, 13);
    assertAll(byTag, 'auto', { source: 'w-102' });
  });

  test('V1 sources values to the newest candidate even when an older one logged some of the same values', () => {
    const wOlder = workout({ ...w102, id: 'w-101b', start: '2026-11-23T18:00:00.000Z', created: '2026-11-23T19:00:00.000Z', exercises: [
      wx(T.SQUAT, [ws(60, 5, { type: 'warmup' }), ws(100, 8), ws(100, 7), ws(100, 6)]),
      wx(T.LEG_PRESS, [[160, 12], [160, 11], [160, 10]]),
      wx(T.RDL, [[90, 8], [90, 8], [90, 8]]),
      wx(T.LEG_CURL, [[45, 12], [45, 11], [45, 10]]),
    ] });
    const C = cur('B', '2026-11-24T19:30:00.300Z', (c) => autoUpdate(c, w102));
    assertAll(classified(B_B, C, { K: [w102, wOlder] }), 'auto', { source: 'w-102' });
  });

  test('V2 (E6): the user typed 95 kg into Squat set 3 after the update; reps stay automatic, the weight is asked', () => {
    const C = cur('B', LATER, (c) => {
      autoUpdate(c, w102);
      exOf(c, T.SQUAT).sets[3].weightKg = 95;
    });
    const byTag = classified(B_B, C, { K: [w102] });
    const split = byTag.get('value D04AC939#0 s3 reps+weightKg');
    assert.equal(split.class, 'ambiguous');
    assert.deepEqual(reasonsOf(split), ['workout-since-baseline']);
    const others = [...byTag].filter(([tag]) => tag !== 'value D04AC939#0 s3 reps+weightKg');
    assert.equal(others.length, 12, 'E6: 12 auto items');
    for (const [tag, item] of others) assert.equal(item.class, 'auto', tag);
  });

  test('set counts differ: the corresponding set is the one with the same ordinal among warm-up sets or among working sets', () => {
    const w160 = workout({ id: 'w-160', routineId: 'routine-B', start: '2026-11-24T18:00:00.000Z', created: '2026-11-24T19:30:00.000Z', exercises: [
      wx(T.SQUAT, [ws(40, 8, { type: 'warmup' }), ws(60, 5, { type: 'warmup' }), ws(102.5, 8), ws(102.5, 7), ws(102.5, 6)]),
    ] });
    const C = cur('B', '2026-11-24T19:30:00.300Z', (c) => {
      const squat = exOf(c, T.SQUAT);
      Object.assign(squat.sets[0], { weightKg: 40, reps: 8 });
      [8, 7, 6].forEach((reps, k) => Object.assign(squat.sets[k + 1], { weightKg: 102.5, reps }));
    });
    const byTag = classified(B_B, C, { K: [w160] });
    assert.deepEqual([...byTag.keys()].sort(), [
      'value D04AC939#0 s0 reps+weightKg',
      'value D04AC939#0 s1 reps+weightKg',
      'value D04AC939#0 s2 reps+weightKg',
      'value D04AC939#0 s3 reps+weightKg',
    ]);
    assertAll(byTag, 'auto', { source: 'w-160' });
  });

  test('set counts differ: a working set holding the values of the workout\'s set at the same index (a warm-up) is not explained', () => {
    const w161 = workout({ id: 'w-161', routineId: 'routine-B', start: '2026-11-24T18:00:00.000Z', created: '2026-11-24T19:30:00.000Z', exercises: [
      wx(T.SQUAT, [ws(40, 8, { type: 'warmup' }), ws(60, 5, { type: 'warmup' }), ws(102.5, 8), ws(102.5, 7), ws(102.5, 6)]),
    ] });
    const C = cur('B', '2026-11-24T19:30:00.300Z', (c) => { Object.assign(exOf(c, T.SQUAT).sets[1], { weightKg: 60, reps: 5 }); });
    const item = classified(B_B, C, { K: [w161] }).get('value D04AC939#0 s1 reps+weightKg');
    assert.equal(item.class, 'ambiguous');
    assert.deepEqual(reasonsOf(item), ['workout-since-baseline']);
  });

  test('R-09-025: a value that matches only an older workout (the newest has other values) is asked, never auto', () => {
    const wOld = workout({ id: 'w-old', routineId: 'routine-B', start: '2026-11-23T18:00:00.000Z', created: '2026-11-23T19:00:00.000Z', exercises: [wx(T.RDL, [[92.5, 10], [92.5, 9], [92.5, 9]])] });
    const wNew = workout({ id: 'w-new', routineId: 'routine-B', start: '2026-11-24T18:00:00.000Z', created: '2026-11-24T19:30:00.000Z', exercises: [wx(T.RDL, [[90, 10], [90, 10], [90, 10]])] });
    const C = cur('B', LATER, (c) => autoUpdate(c, wOld));
    const byTag = classified(B_B, C, { K: [wNew, wOld] });
    assert.deepEqual([...byTag.keys()].sort(), ['value 2B4B7310#0 s0 reps+weightKg', 'value 2B4B7310#0 s1 reps+weightKg', 'value 2B4B7310#0 s2 reps+weightKg']);
    for (const [tag, item] of byTag) {
      assert.equal(item.class, 'ambiguous', tag);
      assert.ok(reasonsOf(item).includes('workout-since-baseline'), `${tag} reasons`);
    }
  });
});

describe('D-016 and R-09-025: identical drift on a ranged and a fixed exercise gets the same class', () => {
  const rs = routineStatesPlan();
  const B = rs.runtime.pushed.A.baseline;
  const wA = workout({ id: 'w-a', routineId: RS_ROUTINE_ID, start: '2026-11-17T18:05:31+00:00', created: '2026-11-17T19:02:38.440Z', exercises: [
    wx(T.SQUAT, [[82.5, 10], [82.5, 9], [82.5, 8]]),
    wx(T.LEG_EXTENSION, [[45, 12], [45, 12], [45, 10]]),
  ] });
  const classesFor = (byTag, templateId) => new Set([...byTag].filter(([tag]) => tag.includes(`${templateId}#0`)).map(([, item]) => item.class));

  test('copied from the newest workout: auto on both', () => {
    const C = currentOf(rs, 'A', '2026-11-17T19:02:38.748Z', (c) => autoUpdate(c, wA));
    const byTag = classified(B, C, { K: [wA] });
    assert.deepEqual(classesFor(byTag, T.SQUAT), new Set(['auto']));
    assert.deepEqual(classesFor(byTag, T.LEG_EXTENSION), new Set(['auto']));
  });

  test('copied from an older workout only: ambiguous on both', () => {
    const wNew = workout({ id: 'w-new', routineId: RS_ROUTINE_ID, start: '2026-11-18T18:00:00.000Z', created: '2026-11-18T19:00:00.000Z', exercises: [
      wx(T.SQUAT, [[80, 10], [80, 10], [80, 10]]),
      wx(T.LEG_EXTENSION, [[40, 12], [40, 12], [40, 12]]),
    ] });
    const C = currentOf(rs, 'A', '2026-11-19T08:00:00.000Z', (c) => autoUpdate(c, wA));
    const byTag = classified(B, C, { K: [wNew, wA] });
    assert.deepEqual(classesFor(byTag, T.SQUAT), new Set(['ambiguous']));
    assert.deepEqual(classesFor(byTag, T.LEG_EXTENSION), new Set(['ambiguous']));
  });
});

describe('V3: reps on a set that keeps its range are display data (H-APP-7)', () => {
  test('E20: Lat Pulldown shows 12 reps on its ranged sets and no workout exists: three display items', () => {
    const C = cur('C', '2026-11-26T09:00:00.000Z', (c) => {
      exOf(c, T.LAT_PULLDOWN).sets.forEach((s) => { s.reps = 12; });
    });
    const byTag = classified(B_C, C);
    assert.deepEqual([...byTag.keys()].sort(), ['value 6A6C31A5#0 s0 reps', 'value 6A6C31A5#0 s1 reps', 'value 6A6C31A5#0 s2 reps']);
    for (const item of byTag.values()) {
      assert.equal(item.class, 'display');
      assert.deepEqual(item.displayFields, ['reps']);
    }
  });

  test('on fixed sets the same reps change is not display: fewer reps with nothing to explain them is an edit', () => {
    const rs = routineStatesPlan();
    const C = currentOf(rs, 'A', '2026-11-12T09:00:00.000Z', (c) => {
      exOf(c, T.LEG_EXTENSION).sets.forEach((s) => { s.reps = 10; });
    });
    const byTag = classified(rs.runtime.pushed.A.baseline, C);
    assert.equal(byTag.size, 3);
    assertAll(byTag, 'edit');
  });
});

describe('V4: residual values are asked, with every applicable reason', () => {
  test('value-cleared: a weight that became null', () => {
    const byTag = classified(B_B, cur('B', LATER, (c) => { exOf(c, T.RDL).sets[0].weightKg = null; }));
    const item = byTag.get('value 2B4B7310#0 s0 weightKg');
    assert.equal(item.class, 'ambiguous');
    assert.deepEqual(reasonsOf(item), ['value-cleared']);
  });

  test('possible-typo: new/old outside [0.5, 1.5]; exactly 0.5 is inside the band', () => {
    const typo = classified(B_B, cur('B', LATER, (c) => {
      exOf(c, T.SQUAT).sets[1].weightKg = 10;
      exOf(c, T.SQUAT).sets[2].weightKg = 49;
      exOf(c, T.SQUAT).sets[3].weightKg = 50;
    }));
    assert.equal(typo.get('value D04AC939#0 s1 weightKg').class, 'ambiguous');
    assert.deepEqual(reasonsOf(typo.get('value D04AC939#0 s1 weightKg')), ['possible-typo']);
    assert.equal(typo.get('value D04AC939#0 s2 weightKg').class, 'ambiguous');
    assert.deepEqual(reasonsOf(typo.get('value D04AC939#0 s2 weightKg')), ['possible-typo']);
    assert.equal(typo.get('value D04AC939#0 s3 weightKg').class, 'edit');
  });

  test('workout-since-baseline: a workout saved since the baseline performed the exercise, even when it cannot explain C', () => {
    const byTag = classified(B_B, cur('B', LATER, (c) => { exOf(c, T.RDL).sets.forEach((s) => { s.weightKg = 85; }); }), { K: [], Kall: [wLate] });
    assert.equal(byTag.size, 3);
    for (const item of byTag.values()) {
      assert.equal(item.class, 'ambiguous');
      assert.deepEqual(reasonsOf(item), ['workout-since-baseline']);
    }
  });

  test('unseen-deleted-workout: a never-seen workout was deleted after the baseline', () => {
    const byTag = classified(B_B, cur('B', LATER, (c) => { exOf(c, T.RDL).sets.forEach((s) => { s.weightKg = 85; }); }), { unseenDeletion: true });
    for (const item of byTag.values()) {
      assert.equal(item.class, 'ambiguous');
      assert.deepEqual(reasonsOf(item), ['unseen-deleted-workout']);
    }
  });

  test('reasons accumulate', () => {
    const byTag = classified(B_B, cur('B', LATER, (c) => { exOf(c, T.RDL).sets[0].weightKg = null; }), { K: [], Kall: [wLate] });
    assert.deepEqual(reasonsOf(byTag.get('value 2B4B7310#0 s0 weightKg')), ['value-cleared', 'workout-since-baseline']);
  });
});

describe('V5: a residual change nothing could have written is the user\'s edit', () => {
  test('Squat 100 to 97.5 kg on the three working sets, no workout since the baseline (E5)', () => {
    const byTag = classified(B_B, cur('B', LATER, (c) => { exOf(c, T.SQUAT).sets.slice(1).forEach((s) => { s.weightKg = 97.5; }); }));
    assert.deepEqual([...byTag.keys()].sort(), ['value D04AC939#0 s1 weightKg', 'value D04AC939#0 s2 weightKg', 'value D04AC939#0 s3 weightKg']);
    for (const item of byTag.values()) {
      assert.equal(item.class, 'edit');
      assert.deepEqual(reasonsOf(item), []);
    }
  });

  test('a workout since the baseline that did not perform the exercise does not make its change ambiguous', () => {
    const wOther = workout({ ...LATE_SPEC, id: 'w-other', exercises: [wx(T.LEG_PRESS, [[160, 12], [160, 11], [160, 10]])] });
    const byTag = classified(B_B, cur('B', LATER, (c) => { exOf(c, T.RDL).sets.forEach((s) => { s.weightKg = 85; }); }), { Kall: [wOther] });
    assertAll(byTag, 'edit');
  });

  test('an exercise listed in a workout with no set is not "performed"', () => {
    const wEmpty = workout({ ...LATE_SPEC, id: 'w-empty', exercises: [wx(T.RDL, [])] });
    const byTag = classified(B_B, cur('B', LATER, (c) => { exOf(c, T.RDL).sets.forEach((s) => { s.weightKg = 85; }); }), { Kall: [wEmpty] });
    assertAll(byTag, 'edit');
  });
});

describe('R1 and R2: rep ranges', () => {
  const autoC = (mutate) => cur('B', '2026-11-24T19:30:00.300Z', (c) => {
    autoUpdate(c, w102);
    mutate(c);
  });
  const cleared = () => autoC((c) => { exOf(c, T.LEG_PRESS).sets.forEach((s) => { s.repRange = null; }); });

  test('E4b: ranges cleared with an automatic value, policy unset: auto-range (the question is asked once per plan)', () => {
    const byTag = classified(B_B, cleared(), { K: [w102] });
    for (const j of [0, 1, 2]) assert.equal(byTag.get(`repRange C7973E0E#0 s${j}`).class, 'auto-range');
    assertAll(byTag, 'auto', { prefix: 'value', source: 'w-102' });
  });

  test('E4b with the policy stored as restore: the range items are auto', () => {
    const byTag = classified(B_B, cleared(), { K: [w102], policy: { rangeClearedByAuto: 'restore' } });
    for (const j of [0, 1, 2]) assert.equal(byTag.get(`repRange C7973E0E#0 s${j}`).class, 'auto');
  });

  test('E4b with the policy stored as adopt: the range items are edits', () => {
    const byTag = classified(B_B, cleared(), { K: [w102], policy: { rangeClearedByAuto: 'adopt' } });
    for (const j of [0, 1, 2]) assert.equal(byTag.get(`repRange C7973E0E#0 s${j}`).class, 'edit');
  });

  test('R1 (Stage 6 P9 R-01): a weight typed after Hevy\'s copy cleared the ranges leaves the reps automatic, so each cleared range follows the policy, sourced to the copy, and only the weight is the user\'s', () => {
    const retyped = () => autoC((c) => {
      exOf(c, T.LEG_PRESS).sets.forEach((s) => { s.repRange = null; s.weightKg = 170; });
    });
    for (const [policy, cls] of [[null, 'auto-range'], ['restore', 'auto'], ['adopt', 'edit']]) {
      const byTag = classified(B_B, retyped(), { K: [w102], policy: { rangeClearedByAuto: policy } });
      for (const j of [0, 1, 2]) {
        const range = byTag.get(`repRange C7973E0E#0 s${j}`);
        assert.equal(range.class, cls, `policy ${policy}: set ${j}'s cleared range`);
        assert.equal(range.source, 'w-102', `policy ${policy}: set ${j}'s range is sourced to the copy`);
        const value = byTag.get(`value C7973E0E#0 s${j} reps+weightKg`);
        assert.equal(value.class, 'ambiguous', `set ${j}'s typed weight is asked about (a workout since the baseline)`);
        assert.deepEqual([value.autoFields, value.residual], [['reps'], ['weightKg']], `set ${j}: the reps are Hevy's copy, the weight the user's`);
      }
    }
  });

  test('R1 does not apply when the reps themselves are residual: a range cleared while the user also typed the reps is an R2 edit', () => {
    const byTag = classified(B_B, autoC((c) => {
      exOf(c, T.LEG_PRESS).sets.forEach((s) => { s.repRange = null; s.weightKg = 170; s.reps = 6; });
    }), { K: [w102] });
    for (const j of [0, 1, 2]) {
      assert.equal(byTag.get(`repRange C7973E0E#0 s${j}`).class, 'edit', `set ${j}`);
      assert.deepEqual([...byTag.get(`value C7973E0E#0 s${j} reps+weightKg`).residual].sort(), ['reps', 'weightKg']);
    }
  });

  test('R1 needs the same set\'s value item to be auto: ranges cleared with no value change are R2 edits', () => {
    const byTag = classified(B_B, cur('B', LATER, (c) => { exOf(c, T.LEG_PRESS).sets.forEach((s) => { s.repRange = null; }); }));
    assert.equal(byTag.size, 3);
    assertAll(byTag, 'edit', { prefix: 'repRange' });
  });

  test('R2: a changed (not cleared) range is an edit, even next to an automatic value', () => {
    const byTag = classified(B_B, autoC((c) => { exOf(c, T.LEG_PRESS).sets[0].repRange = { start: 8, end: 12 }; }), { K: [w102] });
    assert.equal(byTag.get('repRange C7973E0E#0 s0').class, 'edit');
    assert.equal(byTag.get('value C7973E0E#0 s0 reps').class, 'auto');
  });
});

describe('S1 to S3: structure', () => {
  const e7C = () => cur('B', '2026-11-24T19:30:00.600Z', (c) => {
    autoUpdate(c, w103);
    c.exercises[1] = { templateId: T.HACK_SQUAT, trackKey: null, supersetId: null, restSeconds: 120, note: null, sets: [12, 11, 10].map((r) => nset('normal', 120, r, null)) };
    c.exercises.pop();
  });

  test('S2 (E7): the layout of a workout started after the baseline is "Update Routine": mirror, sourced to it', () => {
    const byTag = classified(B_B, e7C(), { K: [w103] });
    assert.equal(byTag.get('swap C7973E0E#0 C7973E0E>1E42FD5F').class, 'mirror');
    assert.equal(byTag.get('swap C7973E0E#0 C7973E0E>1E42FD5F').source, 'w-103');
    assert.equal(byTag.get('removed B8127AD1#0').class, 'mirror');
    assert.equal(byTag.get('removed B8127AD1#0').source, 'w-103');
    const values = [...byTag].filter(([tag]) => tag.startsWith('value'));
    assert.equal(values.length, 7, 'E7: Squat warm-up reps, Squat sets 1 to 3, RDL 3');
    for (const [tag, item] of values) {
      assert.equal(item.class, 'auto', tag);
      assert.equal(item.source, 'w-103', tag);
    }
  });

  test('S1 (E8): the same layout from a workout that started before the baseline was written is stale', () => {
    const B2 = structuredClone(B_A);
    B2.updatedAt = '2026-11-28T18:00:05.000Z';
    exOf(B2, T.BENCH).sets = [0, 1, 2, 3].map(() => nset('normal', 82.5, null, [6, 10]));
    const w104 = workout({ id: 'w-104', routineId: 'routine-A', start: '2026-11-28T17:40:00+00:00', created: '2026-11-28T18:45:30.000Z', exercises: [
      wx(T.BENCH, [[80, 10], [80, 9], [80, 8]]),
      wx(T.ROW, [[70, 12], [70, 12], [70, 11]]),
      wx(T.INCLINE_DB, [[26, 12], [26, 11], [26, 10]]),
      wx(T.LATERAL, [[10, 15], [10, 14], [10, 13]], 0),
      wx(T.CURL, [[14, 12], [14, 11], [14, 10]], 0),
    ] });
    const C = structuredClone(B2);
    for (const e of C.exercises) e.trackKey = null;
    C.updatedAt = '2026-11-28T18:45:30.400Z';
    exOf(C, T.BENCH).sets.pop();
    autoUpdate(C, w104);
    const byTag = classified(B2, C, { K: [w104] });
    assert.equal(byTag.get('setRemoved 79D0BB3A#0 s3').class, 'stale');
    assert.equal(byTag.get('setRemoved 79D0BB3A#0 s3').source, 'w-104');
    const values = [...byTag].filter(([tag]) => tag.startsWith('value'));
    assert.equal(values.length, 15);
    for (const [tag, item] of values) assert.equal(item.class, 'auto', tag);
  });

  test('S3 (E7b): an editor removal with no workout is an edit', () => {
    assert.deepEqual(classesOf(classified(B_B, cur('B', '2026-11-26T09:00:00.000Z', (c) => { c.exercises.pop(); }))), { 'removed B8127AD1#0': 'edit' });
  });

  test('S3: a structure that matches no candidate is an edit even when a workout explains the values (E2)', () => {
    const C = cur('B', '2026-11-24T19:30:00.300Z', (c) => {
      autoUpdate(c, w102);
      c.exercises.pop();
    });
    const byTag = classified(B_B, C, { K: [w102] });
    assert.equal(byTag.get('removed B8127AD1#0').class, 'edit');
    assertAll(byTag, 'auto', { prefix: 'value' });
  });
});

describe('E1 and N1: other kinds', () => {
  test('rest, superset, title and folder changes are edits', () => {
    const byTag = classified(B_A, cur('A', LATER, (c) => {
      exOf(c, T.ROW).restSeconds = 120;
      exOf(c, T.LATERAL).supersetId = null;
      exOf(c, T.CURL).supersetId = null;
      c.title = 'Upper A';
      c.folderId = 9002;
    }));
    assert.deepEqual(classesOf(byTag), {
      folder: 'edit',
      'rest 55E6546F#0': 'edit',
      'superset 37FCC2BB#0': 'edit',
      'superset 422B08F1#0': 'edit',
      title: 'edit',
    });
  });

  test('an exercise note and a readable routine note are classed note', () => {
    const B = { ...structuredClone(B_A), note: { readable: true, text: 'Upper Lower v1.' } };
    const C = cur('A', LATER, (c) => {
      exOf(c, T.BENCH).note += '\nBelt from set 2.';
      c.note = { readable: true, text: 'Upper Lower v1.\nMy line.' };
    });
    assert.deepEqual(classesOf(classified(B, C)), { 'exerciseNote 79D0BB3A#0': 'note', routineNote: 'note' });
  });
});

describe('candidates through reconcile (2.3.6): earlier bodies, deleted bodies, offline saves and the SKEW_MS bounds', () => {
  const rdlItems = (report, p) => routineReport(report, p, 'B').items.filter((i) => i.key === '2B4B7310#0');
  const run = (p, entries, C) => reconcile(p, workoutCache(entries), readsFor(p, { B: C }), reconcileCtx(p));

  // E6's workout with RDL logged at 92.5 kg, which Hevy copied into routine-B; the user later corrects it to 90 kg.
  const typed = workout({ id: 'w-102', routineId: 'routine-B', start: '2026-11-24T18:00:00.000Z', created: '2026-11-24T19:30:00.000Z', exercises: [
    wx(T.SQUAT, [ws(60, 5, { type: 'warmup' }), ws(100, 8), ws(100, 7), ws(100, 6)]),
    wx(T.LEG_PRESS, [[160, 12], [160, 11], [160, 10]]),
    wx(T.RDL, [[92.5, 10], [92.5, 9], [92.5, 9]]),
    wx(T.LEG_CURL, [[45, 12], [45, 11], [45, 10]]),
  ] });
  const corrected = (() => {
    const w = structuredClone(typed);
    w.updatedAt = '2026-11-25T07:00:00.000Z';
    for (const s of exOf(w, T.RDL).sets) s.weightKg = 90;
    return w;
  })();
  const copiedC = () => cur('B', '2026-11-24T19:30:00.300Z', (c) => autoUpdate(c, typed));

  test('a workout edited after it updated the routine still explains what it wrote, through its earlier body', () => {
    const report = run(plan, { 'w-102': live(corrected, [typed]) }, copiedC());
    const rr = routineReport(report, plan, 'B');
    assert.equal(rr.state, 'auto-only');
    assert.equal(rr.items.length, 13);
    for (const item of rr.items) assert.deepEqual([item.class, item.source], ['auto', 'w-102'], itemTag(item));
    assert.deepEqual(rdlItems(report, plan).map((i) => [i.set, [...i.fields].sort()]), [[0, ['reps', 'weightKg']], [1, ['reps', 'weightKg']], [2, ['reps', 'weightKg']]]);
    assert.deepEqual(report.questions, []);
  });

  test('without that earlier body the copied 92.5 kg is no longer explained: asked, with the reps still automatic', () => {
    const report = run(plan, { 'w-102': live(corrected) }, copiedC());
    const rdl = rdlItems(report, plan);
    assert.equal(rdl.length, 3);
    for (const item of rdl) {
      assert.equal(item.class, 'ambiguous');
      assert.deepEqual(item.residual, ['weightKg']);
      assert.deepEqual(reasonsOf(item), ['workout-since-baseline']);
    }
    assert.deepEqual(questionsOf(report, 'value').length, 1);
  });

  test('a deleted workout\'s last body explains what it wrote', () => {
    const report = run(plan, { 'w-102': tombstone(typed, '2026-11-25T07:00:00.000Z') }, copiedC());
    const rr = routineReport(report, plan, 'B');
    assert.equal(rr.state, 'auto-only');
    assert.equal(rr.items.length, 13);
    for (const item of rr.items) assert.deepEqual([item.class, item.source], ['auto', 'w-102'], itemTag(item));
  });

  test('a deleted workout\'s last body is a workout since the baseline: an unexplained change on an exercise it performed is asked', () => {
    const C = cur('B', LATER, (c) => { exOf(c, T.RDL).sets.forEach((s) => { s.weightKg = 85; }); });
    const rdl = rdlItems(run(plan, { 'w-late': tombstone(wLate, '2026-11-25T12:00:00.000Z') }, C), plan);
    assert.equal(rdl.length, 3);
    for (const item of rdl) {
      assert.equal(item.class, 'ambiguous');
      assert.deepEqual(reasonsOf(item), ['workout-since-baseline']);
    }
  });

  test('a workout NEW this run that was saved before the baseline (offline, synced late) is a candidate; the same workout already in the ledger is not', () => {
    const p = fixtureF((spec) => { spec.sessions[1].baselineAt = '2026-11-24T12:00:05.000Z'; });
    const offline = workout({ id: 'w-140', routineId: 'routine-B', start: '2026-11-24T09:00:00.000Z', created: '2026-11-24T10:00:00.000Z', exercises: [wx(T.RDL, [[92.5, 10], [92.5, 9], [92.5, 9]])] });
    const C = currentOf(p, 'B', LATER, (c) => autoUpdate(c, offline));
    const fresh = rdlItems(run(p, liveEntries(offline), C), p);
    assert.equal(fresh.length, 3);
    for (const item of fresh) assert.deepEqual([item.class, item.source], ['auto', 'w-140'], itemTag(item));

    const seen = structuredClone(p);
    seen.runtime.ledger['w-140'] = ledgerEntry(offline, { exposureKeys: ['w-140@B2'] });
    seen.runtime.exposures['w-140@B2'] = exposureOf(offline, 'B2', 'tr-2B4B7310-1', [[92.5, 10], [92.5, 9], [92.5, 9]], { decisionId: 'run-0005/tr-2B4B7310-1' });
    const track = seen.prescription.tracks['tr-2B4B7310-1'];
    seen.runtime.decisions['run-0005/tr-2B4B7310-1'] = decisionOf({ runId: 'run-0005', stateBefore: track, basis: ['w-140@B2'], outcome: { kind: 'HOLD', load: 9000, target: 8, repRange: [8, 10], sets: 3 }, stateAfter: track });
    const old = rdlItems(run(seen, liveEntries(offline), C), seen);
    assert.equal(old.length, 3);
    for (const item of old) assert.deepEqual([item.class, item.source, reasonsOf(item)], ['edit', undefined, []], `${itemTag(item)}: saved before the baseline and seen before, it cannot have written C`);
  });

  test('K is bounded by C.updatedAt + SKEW_MS inclusive: a NEW workout saved exactly 5 min after the change explains it, 1 ms later it does not', () => {
    const w = (created) => workout({ id: 'w-170', routineId: 'routine-B', start: '2026-11-25T07:00:00.000Z', created, exercises: [wx(T.RDL, [[92.5, 10], [92.5, 9], [92.5, 9]])] });
    const C = cur('B', LATER, (c) => autoUpdate(c, w(LATER)));
    const inside = rdlItems(run(plan, liveEntries(w(addMs(LATER, SKEW_MS))), C), plan);
    for (const item of inside) assert.deepEqual([item.class, item.source], ['auto', 'w-170']);
    const outside = rdlItems(run(plan, liveEntries(w(addMs(LATER, SKEW_MS + 1))), C), plan);
    assert.equal(outside.length, 3);
    for (const item of outside) assert.deepEqual([item.class, reasonsOf(item)], ['ambiguous', ['workout-since-baseline']], 'still in Kall: a workout since the baseline');
  });

  test('Kall is bounded by B.updatedAt - SKEW_MS inclusive: a workout already in the ledger saved exactly 5 min before the baseline makes a change asked, 1 ms earlier it does not', () => {
    const p = fixtureF((spec) => { spec.sessions[1].baselineAt = '2026-11-24T12:00:05.000Z'; });
    const at = (created) => {
      const s = structuredClone(p);
      const w = workout({ id: 'w-171', routineId: 'routine-B', start: '2026-11-24T10:55:00.000Z', created, exercises: [wx(T.RDL, [[90, 10], [90, 9], [90, 9]])] });
      s.runtime.ledger['w-171'] = ledgerEntry(w, { exposureKeys: ['w-171@B2'] });
      s.runtime.exposures['w-171@B2'] = exposureOf(w, 'B2', 'tr-2B4B7310-1', [[90, 10], [90, 9], [90, 9]], { decisionId: 'run-0006/tr-2B4B7310-1' });
      const track = s.prescription.tracks['tr-2B4B7310-1'];
      s.runtime.decisions['run-0006/tr-2B4B7310-1'] = decisionOf({ runId: 'run-0006', stateBefore: track, basis: ['w-171@B2'], outcome: { kind: 'HOLD', load: 9000, target: 8, repRange: [8, 10], sets: 3 }, stateAfter: track });
      const C = currentOf(s, 'B', LATER, (c) => { exOf(c, T.RDL).sets.forEach((x) => { x.weightKg = 85; }); });
      return rdlItems(run(s, liveEntries(w), C), s);
    };
    const inside = at(addMs('2026-11-24T12:00:05.000Z', -SKEW_MS));
    assert.equal(inside.length, 3);
    for (const item of inside) assert.deepEqual([item.class, reasonsOf(item)], ['ambiguous', ['workout-since-baseline']]);
    const outside = at(addMs('2026-11-24T12:00:05.000Z', -SKEW_MS - 1));
    assert.equal(outside.length, 3);
    for (const item of outside) assert.deepEqual([item.class, reasonsOf(item)], ['edit', []]);
  });

  test('coincidence is |createdAt - C.updatedAt| <= SKEW_MS inclusive on both sides (E14: touched, else unexplained-update)', () => {
    const changedAt = '2026-11-27T12:00:00.000Z';
    const stateFor = (created) => {
      const w = workout({ id: 'w-114', routineId: 'routine-C', start: '2026-11-27T10:00:00.000Z', created, exercises: [wx(T.BENCH, [[65, 12], [65, 11], [65, 10]])] });
      const report = reconcile(plan, workoutCache(liveEntries(w)), readsFor(plan, { C: currentOf(plan, 'C', changedAt) }), reconcileCtx(plan));
      return routineReport(report, plan, 'C').state;
    };
    assert.equal(stateFor(addMs(changedAt, -SKEW_MS)), 'touched');
    assert.equal(stateFor(addMs(changedAt, -SKEW_MS - 1)), 'unexplained-update');
    assert.equal(stateFor(addMs(changedAt, SKEW_MS)), 'touched');
    assert.equal(stateFor(addMs(changedAt, SKEW_MS + 1)), 'unexplained-update');
  });
});

describe('classify is pure', () => {
  test('it reads no clock, calls no random source and leaves its inputs unchanged', () => {
    const C = cur('B', '2026-11-24T19:30:00.600Z', (c) => {
      autoUpdate(c, w103);
      c.exercises[1] = { templateId: T.HACK_SQUAT, trackKey: null, supersetId: null, restSeconds: 120, note: null, sets: [12, 11, 10].map((r) => nset('normal', 120, r, null)) };
      c.exercises.pop();
    });
    const items = deepFreeze(diffItems(B_B, C));
    const ctx = deepFreeze({ B: structuredClone(B_B), C, K: [structuredClone(w103)], Kall: [structuredClone(w103)], unseenDeletion: false, policy: { rangeClearedByAuto: null }, rules: R });
    const first = withNoClock(() => classify(items, ctx));
    const second = withNoClock(() => classify(items, ctx));
    assert.deepEqual(first, second);
  });
});
