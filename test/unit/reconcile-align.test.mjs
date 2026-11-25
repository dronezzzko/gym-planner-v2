/**
 * Exercise identity, alignment and diff items (DESIGN.md 4.13 `assignKeys`, `align`, `diffItems`; the
 * reconciliation design 2.3.4, 2.3.5, 7 items 3 and 4, E1, E2 and E18). Expected values are worked out by hand
 * from the design.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  T,
  canonRoutineForTest,
  currentOf,
  deepFreeze,
  exOf,
  fixtureF,
  nset,
  routineStatesPlan,
  rsRaw,
  syncFn,
  tags,
} from './reconcile-fixtures.test.mjs';

const assignKeys = (...args) => syncFn('assignKeys')(...args);
const align = (...args) => syncFn('align')(...args);
const diffItems = (...args) => syncFn('diffItems')(...args);

/** A routine exercise (NRoutine shape) with `sets` of `[type, weightKg, [start, end] | null]`. */
function ex(templateId, sets, extra = {}) {
  return {
    templateId,
    trackKey: null,
    supersetId: null,
    restSeconds: 90,
    note: null,
    sets: sets.map(([type, weightKg, range]) => nset(type, weightKg, null, range)),
    ...extra,
  };
}

const n3 = (kg, range) => [
  ['normal', kg, range],
  ['normal', kg, range],
  ['normal', kg, range],
];
const n2 = (kg, range) => [
  ['normal', kg, range],
  ['normal', kg, range],
];

/** align's swap pairs as `[refIndex, otherIndex]`, whether returned as pairs or as objects. */
function swapPairs(result) {
  return (result.swaps ?? []).map((s) =>
    Array.isArray(s) ? [s[0], s[1]] : [s.ref ?? s.refIndex ?? s.i ?? s.from, s.other ?? s.otherIndex ?? s.j ?? s.to],
  );
}

function alignView(result) {
  return {
    matched: [...result.matched],
    moved: [...result.moved],
    swaps: swapPairs(result),
    removed: [...(result.removed ?? [])],
    added: [...(result.added ?? [])],
  };
}

const A = 'AAAAAAAA';
const B = 'BBBBBBBB';
const C = 'CCCCCCCC';
const D = 'DDDDDDDD';
const X = 'XXXXXXXX';
const Y = 'YYYYYYYY';
const one = (t) => ex(t, n3(50, [8, 12]));

describe('assignKeys (reconciliation design 2.3.4)', () => {
  test('keys the reference ordinally and, for equal counts, gives each other-side occurrence the reference key of the same ordinal', () => {
    const ref = [ex(T.BENCH, n3(100, [3, 5])), ex(T.ROW, n3(70, [8, 12])), ex(T.BENCH, n2(80, [8, 10]))];
    const other = [ex(T.ROW, n3(70, [8, 12])), ex(T.BENCH, n3(100, [3, 5])), ex(T.BENCH, n2(80, [8, 10]))];
    const { refKeys, otherKeys } = assignKeys(ref, other);
    assert.deepEqual(refKeys, ['79D0BB3A#0', '55E6546F#0', '79D0BB3A#1']);
    assert.deepEqual(otherKeys, ['55E6546F#0', '79D0BB3A#0', '79D0BB3A#1']);
  });

  test('equal counts pair by ordinal even when similarity would cross the pairs', () => {
    const ref = [ex(T.BENCH, n3(100, [3, 5])), ex(T.BENCH, n2(80, [8, 10]))];
    const other = [ex(T.BENCH, n2(80, [8, 10])), ex(T.BENCH, n3(100, [3, 5]))];
    assert.deepEqual(assignKeys(ref, other).otherKeys, ['79D0BB3A#0', '79D0BB3A#1']);
  });

  test('E18: when counts differ, the remaining Bench scores 8 against the back-off entry and 2 against the top set', () => {
    const ref = [ex(T.BENCH, n3(100, [3, 5])), ex(T.ROW, n3(70, [8, 12])), ex(T.BENCH, n2(80, [8, 10]))];
    const other = [ex(T.ROW, n3(70, [8, 12])), ex(T.BENCH, n2(80, [8, 10]))];
    const { refKeys, otherKeys } = assignKeys(ref, other);
    assert.deepEqual(refKeys, ['79D0BB3A#0', '55E6546F#0', '79D0BB3A#1']);
    assert.deepEqual(otherKeys, ['55E6546F#0', '79D0BB3A#1']);
  });

  test('numbers other-side occurrences without a reference partner #new0, #new1 in other-side order', () => {
    const ref = [ex(T.BENCH, n3(80, [6, 10])), ex(T.ROW, n3(70, [8, 12]))];
    const other = [
      ex(T.FACE_PULL, n3(20, [12, 15])),
      ex(T.BENCH, n2(60, [8, 12])),
      ex(T.BENCH, n3(80, [6, 10])),
      ex(T.FACE_PULL, n3(20, [12, 15])),
      ex(T.BENCH, n2(65, [10, 12])),
    ];
    const { refKeys, otherKeys } = assignKeys(ref, other);
    assert.deepEqual(refKeys, ['79D0BB3A#0', '55E6546F#0']);
    // Bench: sims against the one reference Bench are 0+2*1 = 2, 2+3*3 = 11 and 0+2*1 = 2; the 11 takes #0.
    assert.deepEqual(otherKeys, ['BE640BA0#new0', '79D0BB3A#new0', '79D0BB3A#0', 'BE640BA0#new1', '79D0BB3A#new1']);
  });

  test('a template only on the reference side gives the other side no key for it', () => {
    const { refKeys, otherKeys } = assignKeys([ex(T.BENCH, n3(80, [6, 10])), ex(T.ROW, n3(70, [8, 12]))], [ex(T.ROW, n3(70, [8, 12]))]);
    assert.deepEqual(refKeys, ['79D0BB3A#0', '55E6546F#0']);
    assert.deepEqual(otherKeys, ['55E6546F#0']);
  });

  test('the matching preserves order and maximises total similarity over matchings of size min(|r|, |o|)', () => {
    // sim(a, O1) = 0 + 2*1 = 2, sim(a, O2) = 2 + 2*3 = 8, sim(a, O3) = 0;
    // sim(b, O1) = 2 + 3*3 = 11, sim(b, O2) = 0 + 2*1 = 2, sim(b, O3) = 0.
    // Order-preserving pairs: (a,O1)(b,O2) = 4, (a,O1)(b,O3) = 2, (a,O2)(b,O3) = 8; the crossing (a,O2)(b,O1) = 19 is not allowed.
    const a = ex(T.BENCH, n2(100, [6, 10]));
    const b = ex(T.BENCH, n3(60, [8, 12]));
    const o1 = ex(T.BENCH, n3(60, [8, 12]));
    const o2 = ex(T.BENCH, n2(100, [6, 10]));
    const o3 = ex(T.BENCH, [['warmup', 20, null]]);
    assert.deepEqual(assignKeys([a, b], [o1, o2, o3]).otherKeys, ['79D0BB3A#new0', '79D0BB3A#0', '79D0BB3A#1']);
  });

  test('the best order-preserving matching may skip an occurrence in the middle', () => {
    // sim(a, O1) = 8 and sim(b, O3) = 11 beat every other order-preserving pair; O2 is unrelated (0 against both).
    const a = ex(T.BENCH, n2(100, [6, 10]));
    const b = ex(T.BENCH, n3(60, [8, 12]));
    const o1 = ex(T.BENCH, n2(100, [6, 10]));
    const o2 = ex(T.BENCH, [['warmup', 20, null]]);
    const o3 = ex(T.BENCH, n3(60, [8, 12]));
    assert.deepEqual(assignKeys([a, b], [o1, o2, o3]).otherKeys, ['79D0BB3A#0', '79D0BB3A#new0', '79D0BB3A#1']);
  });

  test('ties go to the lexicographically smallest index tuple on the longer side', () => {
    const same = () => ex(T.BENCH, n3(80, [6, 10]));
    // Other side longer: (0) beats (1).
    assert.deepEqual(assignKeys([same()], [same(), same()]).otherKeys, ['79D0BB3A#0', '79D0BB3A#new0']);
    // Reference side longer: reference tuple (0) beats (1), so the one other occurrence takes #0.
    assert.deepEqual(assignKeys([same(), same()], [same()]).otherKeys, ['79D0BB3A#0']);
    // Size-2 matchings over three other occurrences: (0,1) beats (0,2) and (1,2).
    assert.deepEqual(assignKeys([same(), same()], [same(), same(), same()]).otherKeys, ['79D0BB3A#0', '79D0BB3A#1', '79D0BB3A#new0']);
  });

  test('similarity compares weights within the 0.01 kg tolerance, so a pound conversion still counts as the same weight', () => {
    // Exact comparison would tie at 6 and give #0 to index 0; with the tolerance the second scores 8.
    const ref = [ex(T.BENCH, n2(61.23496995, [10, 12]))];
    const other = [ex(T.BENCH, n2(61.5, [10, 12])), ex(T.BENCH, n2(61.235042773811365, [10, 12]))];
    assert.deepEqual(assignKeys(ref, other).otherKeys, ['79D0BB3A#new0', '79D0BB3A#0']);
  });

  test('per-set points can outweigh the set-count bonus, and a range differs when its end differs', () => {
    // sim(ref, O1) = 2 (3 sets each, every set a warm-up with another range and weight); sim(ref, O2) = 0 + 2*3 = 6.
    const ref = [ex(T.BENCH, n3(80, [6, 10]))];
    const o1 = ex(T.BENCH, [
      ['warmup', 40, [6, null]],
      ['warmup', 40, [6, null]],
      ['warmup', 40, [6, null]],
    ]);
    const o2 = ex(T.BENCH, n2(80, [6, 10]));
    assert.deepEqual(assignKeys(ref, [o1, o2]).otherKeys, ['79D0BB3A#new0', '79D0BB3A#0']);
  });
});

describe('align (reconciliation design 2.3.4)', () => {
  test('an unchanged list is all matched anchors: nothing moved, swapped, removed or added', () => {
    const list = [one(A), one(B), one(C)];
    assert.deepEqual(alignView(align(list, structuredClone(list))), { matched: [0, 1, 2], moved: [], swaps: [], removed: [], added: [] });
  });

  test('a reorder moves only the entries off the longest increasing run (A,B,C to B,C,A moves A)', () => {
    const view = alignView(align([one(A), one(B), one(C)], [one(B), one(C), one(A)]));
    assert.deepEqual(view, { matched: [0, 1, 2], moved: [2], swaps: [], removed: [], added: [] });
  });

  test('the first-found tie wins: A,B to B,A keeps B and moves A', () => {
    assert.deepEqual(alignView(align([one(A), one(B)], [one(B), one(A)])).moved, [1]);
  });

  test('A,B,C,D to B,A,D,C keeps B and D as anchors and moves A and C', () => {
    assert.deepEqual(alignView(align([one(A), one(B), one(C), one(D)], [one(B), one(A), one(D), one(C)])).moved, [1, 3]);
  });

  test('A,B,C to C,A,B keeps A and B and moves C', () => {
    assert.deepEqual(alignView(align([one(A), one(B), one(C)], [one(C), one(A), one(B)])).moved, [0]);
  });

  test('a replacement between two anchors is a swap pair', () => {
    const view = alignView(align([one(A), one(B), one(C)], [one(A), one(X), one(C)]));
    assert.deepEqual(view, { matched: [0, 2], moved: [], swaps: [[1, 1]], removed: [], added: [] });
  });

  test('inside a gap, removed and added entries pair in order and the leftovers stay removed', () => {
    const view = alignView(align([one(A), one(B), one(C), one(D)], [one(A), one(X), one(Y)]));
    assert.deepEqual(view, { matched: [0], moved: [], swaps: [[1, 1], [2, 2]], removed: [3], added: [] });
  });

  test('an entry before the first anchor is added; one after it pairs with the removed reference entry', () => {
    const view = alignView(align([one(A), one(B)], [one(X), one(A), one(Y)]));
    assert.deepEqual(view, { matched: [1], moved: [], swaps: [[1, 2]], removed: [], added: [0] });
  });

  test('moved entries are neither removed nor added, and gaps end at the anchors', () => {
    // Anchor C (ref 2, other 0): the first gap holds A (moved) and B (removed); the second holds X (added) and A.
    const view = alignView(align([one(A), one(B), one(C)], [one(C), one(X), one(A)]));
    assert.deepEqual(view, { matched: [0, 2], moved: [2], swaps: [], removed: [1], added: [1] });
  });

  test('E18: deleting the first of two Bench entries leaves one removal and no swap', () => {
    const ref = [ex(T.BENCH, n3(100, [3, 5])), ex(T.ROW, n3(70, [8, 12])), ex(T.BENCH, n2(80, [8, 10]))];
    const other = [ex(T.ROW, n3(70, [8, 12])), ex(T.BENCH, n2(80, [8, 10]))];
    const result = align(ref, other);
    assert.deepEqual(result.otherKeys, ['55E6546F#0', '79D0BB3A#1']);
    assert.deepEqual(alignView(result), { matched: [0, 1], moved: [], swaps: [], removed: [0], added: [] });
  });
});

describe('diffItems: one fixture per item kind (reconciliation design 2.3.5, 7 item 4)', () => {
  const plan = fixtureF();
  const B = plan.runtime.pushed.A.baseline;
  const at = '2026-11-25T08:00:00.000Z';
  const cur = (mutate) => currentOf(plan, 'A', at, mutate);

  test('a routine equal to its baseline gives no item, whatever its trackKeys and updatedAt', () => {
    assert.deepEqual(diffItems(B, cur()), []);
  });

  test('title', () => {
    assert.deepEqual(diffItems(B, cur((c) => { c.title = 'A - Upper (mine)'; })).map((i) => i.kind), ['title']);
  });

  test('folder, including a move to "My Routines"', () => {
    assert.deepEqual(diffItems(B, cur((c) => { c.folderId = 9002; })).map((i) => i.kind), ['folder']);
    assert.deepEqual(diffItems(B, cur((c) => { c.folderId = null; })).map((i) => i.kind), ['folder']);
  });

  test('routineNote only when readable on both sides (R-09-031)', () => {
    const readable = (text) => ({ readable: true, text });
    const b2 = { ...structuredClone(B), note: readable('Upper Lower v1.') };
    assert.deepEqual(diffItems(b2, cur((c) => { c.note = readable('Upper Lower v1.\nMy line.'); })).map((i) => i.kind), ['routineNote']);
    assert.deepEqual(diffItems(b2, cur((c) => { c.note = readable('Upper Lower v1.'); })), []);
    assert.deepEqual(diffItems(B, cur((c) => { c.note = readable('Anything at all.'); })), [], 'baseline unreadable');
    assert.deepEqual(diffItems(b2, cur()), [], 'current unreadable');
    assert.deepEqual(diffItems(B, cur()), [], 'both unreadable');
  });

  test('moved', () => {
    const items = diffItems(B, cur((c) => { c.exercises.push(c.exercises.shift()); }));
    assert.deepEqual(tags(items), ['moved 79D0BB3A#0']);
  });

  test('a moved exercise also reports its own field changes', () => {
    const items = diffItems(B, cur((c) => {
      c.exercises.push(c.exercises.shift());
      exOf(c, T.BENCH).restSeconds = 150;
    }));
    assert.deepEqual(tags(items), ['moved 79D0BB3A#0', 'rest 79D0BB3A#0']);
  });

  test('swap: the new exercise is taken whole, with no field items', () => {
    const items = diffItems(B, cur((c) => {
      c.exercises[0] = { templateId: T.CHEST_PRESS, trackKey: null, supersetId: null, restSeconds: 120, note: null, sets: [nset('normal', 50, 10, null), nset('normal', 50, 10, null)] };
    }));
    assert.deepEqual(tags(items), ['swap 79D0BB3A#0 79D0BB3A>7EB3F7C3']);
    assert.equal(items[0].from, T.BENCH);
    assert.equal(items[0].to, T.CHEST_PRESS);
  });

  test('removed', () => {
    assert.deepEqual(tags(diffItems(B, cur((c) => { c.exercises.splice(2, 1); }))), ['removed 07B38369#0']);
  });

  test('added', () => {
    const items = diffItems(B, cur((c) => {
      c.exercises.push({ templateId: T.FACE_PULL, trackKey: null, supersetId: null, restSeconds: 60, note: null, sets: [nset('normal', 20, 15, null)] });
    }));
    assert.deepEqual(tags(items), ['added BE640BA0#new0']);
  });

  test('rest', () => {
    assert.deepEqual(tags(diffItems(B, cur((c) => { exOf(c, T.ROW).restSeconds = 120; }))), ['rest 55E6546F#0']);
  });

  test('superset: one item per exercise whose partner set changed, for an unpaired pair', () => {
    const items = diffItems(B, cur((c) => {
      exOf(c, T.LATERAL).supersetId = null;
      exOf(c, T.CURL).supersetId = null;
    }));
    assert.deepEqual(tags(items), ['superset 37FCC2BB#0', 'superset 422B08F1#0']);
  });

  test('superset: a new pair', () => {
    const items = diffItems(B, cur((c) => {
      exOf(c, T.BENCH).supersetId = 0;
      exOf(c, T.ROW).supersetId = 0;
      exOf(c, T.LATERAL).supersetId = 1;
      exOf(c, T.CURL).supersetId = 1;
    }));
    assert.deepEqual(tags(items), ['superset 55E6546F#0', 'superset 79D0BB3A#0']);
  });

  test("superset: a swapped-in exercise's partners are named by the key it replaced, so the pairing is unchanged", () => {
    const items = diffItems(B, cur((c) => {
      const lateral = exOf(c, T.LATERAL);
      lateral.templateId = T.FACE_PULL;
      lateral.note = null;
      lateral.sets = [nset('normal', 20, 15, null), nset('normal', 20, 15, null), nset('normal', 20, 15, null)];
    }));
    assert.deepEqual(tags(items), ['swap 422B08F1#0 422B08F1>BE640BA0']);
  });

  test('exerciseNote, for appended text and for a cleared note', () => {
    const appended = diffItems(B, cur((c) => { exOf(c, T.BENCH).note += '\nBelt from set 2.'; }));
    assert.deepEqual(tags(appended), ['exerciseNote 79D0BB3A#0']);
    const cleared = diffItems(B, cur((c) => { exOf(c, T.ROW).note = null; }));
    assert.deepEqual(tags(cleared), ['exerciseNote 55E6546F#0']);
  });

  test('setType', () => {
    assert.deepEqual(tags(diffItems(B, cur((c) => { exOf(c, T.ROW).sets[0].type = 'warmup'; }))), ['setType 55E6546F#0 s0']);
  });

  test('repRange, for a changed range, a cleared range and an open end', () => {
    const items = diffItems(B, cur((c) => {
      const row = exOf(c, T.ROW);
      row.sets[0].repRange = { start: 6, end: 12 };
      row.sets[1].repRange = null;
      row.sets[2].repRange = { start: 8, end: null };
    }));
    assert.deepEqual(tags(items), ['repRange 55E6546F#0 s0', 'repRange 55E6546F#0 s1', 'repRange 55E6546F#0 s2']);
  });

  test('value: one item per set listing every differing value field', () => {
    const items = diffItems(B, cur((c) => {
      const row = exOf(c, T.ROW);
      row.sets[0].weightKg = 72.5;
      row.sets[0].reps = 12;
      row.sets[1].durationSeconds = 30;
      row.sets[2].distanceMeters = 20;
    }));
    assert.deepEqual(tags(items), [
      'value 55E6546F#0 s0 reps+weightKg',
      'value 55E6546F#0 s1 durationSeconds',
      'value 55E6546F#0 s2 distanceMeters',
    ]);
  });

  test('setAdded and setRemoved, one item per set beyond the shorter list', () => {
    const items = diffItems(B, cur((c) => {
      const row = exOf(c, T.ROW);
      row.sets.push(structuredClone(row.sets[0]), structuredClone(row.sets[0]));
      exOf(c, T.INCLINE_DB).sets.pop();
    }));
    assert.deepEqual(tags(items), ['setAdded 55E6546F#0 s3', 'setAdded 55E6546F#0 s4', 'setRemoved 07B38369#0 s2']);
  });

  test('diffItems does not change its inputs', () => {
    const b = deepFreeze(structuredClone(B));
    const c = deepFreeze(cur((r) => { exOf(r, T.ROW).sets[0].weightKg = 75; r.exercises.push(r.exercises.shift()); }));
    assert.doesNotThrow(() => diffItems(b, c));
  });
});

describe('diffItems on the routine-states fixtures and E18', () => {
  const B = routineStatesPlan().runtime.pushed.A.baseline;

  test('E1 (a to b): three value items on Leg Extension, weight on sets 0 and 1, weight and reps on set 2', () => {
    const C = canonRoutineForTest(rsRaw('b-after-auto-update'));
    assert.deepEqual(tags(diffItems(B, C)), [
      'value 75A4F6C4#0 s0 weightKg',
      'value 75A4F6C4#0 s1 weightKg',
      'value 75A4F6C4#0 s2 reps+weightKg',
    ]);
  });

  test('E2 (a to c): the three Leg Extension values, the Bench swap, the removed Squat set and the Lat Pulldown note', () => {
    const C = canonRoutineForTest(rsRaw('c-after-app-edit'));
    const items = diffItems(B, C);
    assert.deepEqual(tags(items), [
      'exerciseNote 6A6C31A5#0',
      'setRemoved D04AC939#0 s2',
      'swap 79D0BB3A#0 79D0BB3A>07B38369',
      'value 75A4F6C4#0 s0 weightKg',
      'value 75A4F6C4#0 s1 weightKg',
      'value 75A4F6C4#0 s2 reps+weightKg',
    ]);
  });

  test('E18: deleting the first Bench of routine-D is one removed item, not eight', () => {
    const routineD = (exercises) => ({ title: 'D - Strength', folderId: 9001, note: { readable: false }, updatedAt: '2026-11-21T10:00:05.000Z', exercises });
    const bTop = ex(T.BENCH, n3(100, [3, 5]), { trackKey: 'D0', restSeconds: 180 });
    const row = ex(T.ROW, n3(70, [8, 12]), { trackKey: 'D1', restSeconds: 150 });
    const bBack = ex(T.BENCH, n2(80, [8, 10]), { trackKey: 'D2', restSeconds: 120 });
    const baseline = routineD([bTop, row, bBack]);
    const current = routineD([{ ...structuredClone(row), trackKey: null }, { ...structuredClone(bBack), trackKey: null }]);
    current.updatedAt = '2026-11-26T09:00:00.000Z';
    assert.deepEqual(tags(diffItems(baseline, current)), ['removed 79D0BB3A#0']);
  });
});
