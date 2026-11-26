/**
 * Canonical equality as reconciliation applies it (DESIGN.md 4.13 `diffItems` on NRoutines; the reconciliation
 * design 2.3.1, E13, 7 item 1 for the comparisons this package makes), and checks of the fixtures every reconcile
 * test uses: the E16 fingerprint vector, conformance to schemas/plan.schema.json, and the canonical form of the
 * routine-states series. Canonicalising Hevy bodies is S4-04's (`engine/sync/canonical.mjs`, tested in
 * sync-canonical.test.mjs); here every input is already canonical.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../../engine/util/canonical.mjs';
import { validateJson } from '../../engine/util/json-schema.mjs';
import {
  CUSTOM_TEMPLATE,
  CUSTOM_TEMPLATE_2,
  ROOT,
  T,
  TAXONOMY,
  canonRoutineForTest,
  currentOf,
  exOf,
  fingerprintOf,
  fixtureF,
  nset,
  routineStatesPlan,
  rsRaw,
  rsWorkout,
  syncFn,
  tags,
  toRawRoutine,
  toyCatalog,
  toyDb,
  workout,
  ws,
  wx,
} from './reconcile-fixtures.test.mjs';

const diffItems = (...args) => syncFn('diffItems')(...args);

const LB_KG = 0.45359237;

function routineC(benchKg) {
  return {
    title: 'C - Upper 2',
    folderId: 9001,
    note: { readable: false },
    updatedAt: '2026-11-21T10:00:05.000Z',
    exercises: [
      { templateId: T.BENCH, trackKey: 'C0', supersetId: null, restSeconds: 120, note: null, sets: [0, 1, 2].map(() => nset('normal', benchKg, null, [10, 12])) },
    ],
  };
}

function current(baseline, edit) {
  const c = structuredClone(baseline);
  for (const e of c.exercises) e.trackKey = null;
  c.updatedAt = '2026-11-26T19:00:00.300Z';
  edit(c);
  return c;
}

describe('canonical equality in the diff (reconciliation design 2.3.1, E13)', () => {
  test('E13: the target 135 lb is sent as 135 x 0.45359237 = 61.23496995 kg', () => {
    assert.ok(Math.abs(135 * LB_KG - 61.23496995) < 1e-9);
  });

  test('E13a: 135 lb logged by the app (61.235042773811365 kg, 0.0000728 kg apart) is the same weight; only reps differ', () => {
    const B = routineC(61.23496995);
    const C = current(B, (c) => {
      c.exercises[0].sets.forEach((s, j) => {
        s.weightKg = 135 / 2.20462;
        s.reps = [12, 11, 10][j];
      });
    });
    assert.ok(Math.abs(135 / 2.20462 - 61.235042773811365) < 1e-12);
    assert.deepEqual(tags(diffItems(B, C)), ['value 79D0BB3A#0 s0 reps', 'value 79D0BB3A#0 s1 reps', 'value 79D0BB3A#0 s2 reps']);
  });

  test('E13b: a logged 140 lb (63.50300732098956 kg, 2.268 kg more) changes weight and reps', () => {
    const B = routineC(61.23496995);
    const C = current(B, (c) => {
      c.exercises[0].sets.forEach((s, j) => {
        s.weightKg = 140 / 2.20462;
        s.reps = [12, 11, 10][j];
      });
    });
    assert.ok(Math.abs(140 / 2.20462 - 63.50300732098956) < 1e-12);
    assert.deepEqual(tags(diffItems(B, C)), [
      'value 79D0BB3A#0 s0 reps+weightKg',
      'value 79D0BB3A#0 s1 reps+weightKg',
      'value 79D0BB3A#0 s2 reps+weightKg',
    ]);
  });

  test('weights are equal within WEIGHT_TOL_KG = 0.01 and different beyond it', () => {
    const B = routineC(80);
    assert.deepEqual(diffItems(B, current(B, (c) => { c.exercises[0].sets[0].weightKg = 80.009; })), []);
    assert.deepEqual(diffItems(B, current(B, (c) => { c.exercises[0].sets[0].weightKg = 79.991; })), []);
    assert.deepEqual(tags(diffItems(B, current(B, (c) => { c.exercises[0].sets[0].weightKg = 80.011; }))), ['value 79D0BB3A#0 s0 weightKg']);
    assert.deepEqual(tags(diffItems(B, current(B, (c) => { c.exercises[0].sets[0].weightKg = 79.98; }))), ['value 79D0BB3A#0 s0 weightKg']);
  });

  test('null equals only null: a weight cleared or filled with 0, reps 0, a duration 0', () => {
    const B = routineC(80);
    assert.deepEqual(tags(diffItems(B, current(B, (c) => { c.exercises[0].sets[0].weightKg = null; }))), ['value 79D0BB3A#0 s0 weightKg']);
    const nullWeight = routineC(null);
    assert.deepEqual(tags(diffItems(nullWeight, current(nullWeight, (c) => { c.exercises[0].sets[1].weightKg = 0; }))), ['value 79D0BB3A#0 s1 weightKg']);
    assert.deepEqual(tags(diffItems(B, current(B, (c) => { c.exercises[0].sets[2].reps = 0; }))), ['value 79D0BB3A#0 s2 reps']);
    assert.deepEqual(tags(diffItems(B, current(B, (c) => { c.exercises[0].sets[2].durationSeconds = 0; }))), ['value 79D0BB3A#0 s2 durationSeconds']);
    assert.deepEqual(diffItems(nullWeight, current(nullWeight, () => {})), [], 'null against null is equal');
  });

  test('trackKey is ignored by every comparison', () => {
    const plan = fixtureF();
    const B = plan.runtime.pushed.B.baseline;
    const relabelled = structuredClone(B);
    relabelled.exercises.forEach((e, i) => { e.trackKey = `Z${i}`; });
    assert.deepEqual(diffItems(B, relabelled), []);
    assert.deepEqual(diffItems(B, currentOf(plan, 'B', '2026-11-26T09:00:00.000Z')), []);
  });

  test('supersets are compared through partner sets, so a renumbering after a reorder is not drift (H-APP-8)', () => {
    const base = {
      title: 'A - Upper',
      folderId: 9001,
      note: { readable: false },
      updatedAt: '2026-11-21T10:00:05.000Z',
      exercises: [
        { templateId: T.BENCH, trackKey: 'A0', supersetId: 0, restSeconds: 0, note: null, sets: [nset('normal', 80, null, [6, 10])] },
        { templateId: T.ROW, trackKey: 'A1', supersetId: 0, restSeconds: 120, note: null, sets: [nset('normal', 70, null, [8, 12])] },
        { templateId: T.LATERAL, trackKey: 'A2', supersetId: 1, restSeconds: 0, note: null, sets: [nset('normal', 10, null, [12, 15])] },
        { templateId: T.CURL, trackKey: 'A3', supersetId: 1, restSeconds: 90, note: null, sets: [nset('normal', 14, null, [10, 12])] },
      ],
    };
    const reordered = current(base, (c) => {
      c.exercises = [c.exercises[2], c.exercises[3], c.exercises[0], c.exercises[1]];
      c.exercises[0].supersetId = 0;
      c.exercises[1].supersetId = 0;
      c.exercises[2].supersetId = 1;
      c.exercises[3].supersetId = 1;
    });
    // Anchors are Lateral and Curl (the first longest increasing run); Bench and Row moved; no superset item.
    assert.deepEqual(tags(diffItems(base, reordered)), ['moved 55E6546F#0', 'moved 79D0BB3A#0']);
  });

  test('a range with an open end equals the same open range and differs from a closed one', () => {
    const B = routineC(80);
    B.exercises[0].sets.forEach((s) => { s.repRange = { start: 8, end: null }; });
    assert.deepEqual(diffItems(B, current(B, () => {})), []);
    assert.deepEqual(tags(diffItems(B, current(B, (c) => { c.exercises[0].sets[1].repRange = { start: 8, end: 12 }; }))), ['repRange 79D0BB3A#0 s1']);
  });
});

describe('fixtures of the reconcile tests', () => {
  test('the fingerprint helper reproduces the E16 test vector, and title, description and updatedAt edits keep it', () => {
    const w201 = (third, extra = {}) => workout({
      id: 'w-201',
      routineId: 'routine-A',
      start: '2026-11-26T18:00:00.000Z',
      end: '2026-11-26T18:58:00.000Z',
      created: '2026-11-26T19:00:00.000Z',
      exercises: [wx(T.BENCH, [ws(80, 10), ws(80, 10), ws(80, third)])],
      ...extra,
    });
    const view = (w) => ({
      routineId: w.routineId,
      startTime: w.startTime,
      endTime: w.endTime,
      exercises: w.exercises.map((e) => ({ templateId: e.templateId, supersetId: e.supersetId, sets: e.sets.map(({ index: _i, ...s }) => s) })),
    });
    assert.equal(canonicalJson(view(w201(10))).length, 522);
    assert.equal(fingerprintOf(w201(10)), '7b57436a4a9e8ce2648c04d755b788b21166b5ee3697783860fa57ab19dbb387');
    assert.equal(fingerprintOf(w201(7)), 'fefa0ae1f4ac82e0ae73ac17c2e691ddf58f6a01a4031bf1d972508a3ffc63e4');
    const retitled = w201(10, { updated: '2026-11-28T08:00:00.000Z' });
    retitled.exercises[0].title = 'Bench (mine)';
    assert.equal(fingerprintOf(retitled), '7b57436a4a9e8ce2648c04d755b788b21166b5ee3697783860fa57ab19dbb387');
  });

  test('fixture F and the routine-states plan conform to schemas/plan.schema.json', () => {
    const schema = JSON.parse(readFileSync(path.join(ROOT, 'schemas', 'plan.schema.json'), 'utf8'));
    for (const plan of [fixtureF(), routineStatesPlan()]) {
      for (const part of ['header', 'versions', 'prescription', 'hevy', 'notes', 'runtime', 'validation']) {
        assert.deepEqual(validateJson({ $defs: schema.$defs, ...schema.properties[part] }, plan[part]), [], `${plan.planId}.${part}`);
      }
    }
  });

  test('fixture F holds the routines of the design table (section 6)', () => {
    const plan = fixtureF();
    const summary = (key) => plan.runtime.pushed[key].baseline.exercises.map((e) => [
      e.trackKey,
      e.templateId,
      e.restSeconds,
      e.supersetId,
      e.sets.map((s) => `${s.type === 'warmup' ? 'w' : ''}${s.weightKg}:${s.repRange.start}-${s.repRange.end}`).join(' '),
    ]);
    assert.deepEqual(summary('A'), [
      ['A0', T.BENCH, 180, null, '80:6-10 80:6-10 80:6-10'],
      ['A1', T.ROW, 150, null, '70:8-12 70:8-12 70:8-12'],
      ['A2', T.INCLINE_DB, 120, null, '26:8-12 26:8-12 26:8-12'],
      ['A3', T.LATERAL, 0, 0, '10:12-15 10:12-15 10:12-15'],
      ['A4', T.CURL, 90, 0, '14:10-12 14:10-12 14:10-12'],
    ]);
    assert.deepEqual(summary('B'), [
      ['B0', T.SQUAT, 180, null, 'w60:5-5 100:5-8 100:5-8 100:5-8'],
      ['B1', T.LEG_PRESS, 120, null, '160:10-12 160:10-12 160:10-12'],
      ['B2', T.RDL, 150, null, '90:8-10 90:8-10 90:8-10'],
      ['B3', T.LEG_CURL, 90, null, '45:10-12 45:10-12 45:10-12'],
    ]);
    assert.deepEqual(summary('C'), [
      ['C0', T.BENCH, 120, null, '65:10-12 65:10-12 65:10-12'],
      ['C1', T.LAT_PULLDOWN, 120, null, '60:10-12 60:10-12 60:10-12'],
      ['C2', T.PULL_UP_ASSISTED, 120, null, '20:6-10 20:6-10 20:6-10'],
    ]);
    assert.equal(plan.prescription.tracks['tr-2C37EC5E-1'].templateType, 'bodyweight_assisted');
    assert.deepEqual(plan.prescription.tracks['tr-79D0BB3A-2'].slots, ['C0']);
    for (const s of Object.values(plan.runtime.pushed)) assert.equal(s.baseline.updatedAt, '2026-11-21T10:00:05.000Z');
  });

  test('the routine-states series canonicalises as test/fixtures/hevy/README.md describes it', () => {
    const a = canonRoutineForTest(rsRaw('a-planner-written'));
    assert.equal(a.updatedAt, '2026-11-10T19:30:12.481Z');
    assert.deepEqual(a.note, { readable: false });
    assert.deepEqual(a.exercises.map((e) => e.templateId), [T.SQUAT, T.BENCH, T.LEG_EXTENSION, T.LAT_PULLDOWN, T.LATERAL, T.TRICEPS_ROPE]);
    assert.deepEqual(a.exercises.map((e) => e.supersetId), [null, null, null, null, 0, 0]);
    assert.deepEqual(exOf(a, T.LEG_EXTENSION).sets.map((s) => [s.weightKg, s.reps, s.repRange]), [[40, 12, null], [40, 12, null], [40, 12, null]]);
    assert.deepEqual(exOf(a, T.LAT_PULLDOWN).sets.map((s) => [s.weightKg, s.reps, s.repRange]), [0, 1, 2].map(() => [null, null, { start: 10, end: 15 }]));
    const b = canonRoutineForTest(rsRaw('b-after-auto-update'));
    assert.equal(b.updatedAt, '2026-11-17T19:02:38.748Z');
    assert.deepEqual(exOf(b, T.LEG_EXTENSION).sets.map((s) => [s.weightKg, s.reps]), [[45, 12], [45, 12], [45, 10]]);
    const c = canonRoutineForTest(rsRaw('c-after-app-edit'));
    assert.deepEqual(c.exercises.map((e) => e.templateId), [T.SQUAT, T.INCLINE_DB, T.LEG_EXTENSION, T.LAT_PULLDOWN, T.LATERAL, T.TRICEPS_ROPE]);
    assert.equal(exOf(c, T.SQUAT).sets.length, 2);
    assert.ok(exOf(c, T.LAT_PULLDOWN).note.endsWith('\nUse the V handle, not the wide bar.'));
    const w = rsWorkout();
    assert.equal(w.createdAt, '2026-11-17T19:02:38.440Z');
    assert.equal(w.startTime, '2026-11-17T18:05:31.000Z');
    assert.equal(new Date('2026-11-17T19:02:38.748Z') - new Date(w.createdAt), 308, 'E1: the routine changed 308 ms after the save');
  });

  test('every fixture-F slot is the plan\'s: restSource and supersetSource plan, the Lateral Raise and Curl pair included (DESIGN.md 6c)', () => {
    const plan = fixtureF();
    for (const session of plan.prescription.sessions) {
      for (const slot of session.slots) assert.deepEqual([slot.restSource, slot.supersetSource], ['plan', 'plan'], slot.key);
    }
    assert.deepEqual(plan.prescription.sessions[0].slots.map((x) => x.supersetGroup), [null, null, null, 0, 0]);
  });

  test('the toy catalog and database hold every fixture-F template with the slot\'s type and entry; the custom templates are in the catalog only', () => {
    const plan = fixtureF();
    const catalog = toyCatalog();
    const db = toyDb();
    const byId = new Map(catalog.templates.map((t) => [t.id, t]));
    assert.deepEqual(catalog.templates.map((t) => t.id), [...catalog.templates.map((t) => t.id)].sort(), 'templates sorted by id');
    for (const slot of plan.prescription.sessions.flatMap((x) => x.slots)) {
      assert.equal(byId.get(slot.templateId)?.type, slot.templateType, `${slot.key} in the catalog`);
      assert.equal(db.byTemplate.get(slot.templateId), slot.entryId, `${slot.key} in the database`);
      assert.equal(db.entries.get(slot.entryId).hevy.type, slot.templateType);
    }
    for (const id of [CUSTOM_TEMPLATE, CUSTOM_TEMPLATE_2]) {
      assert.equal(byId.get(id).is_custom, true);
      assert.ok(!db.byTemplate.has(id), `${id} is outside the database`);
    }
    for (const entry of db.entries.values()) {
      assert.ok(byId.has(entry.hevy.templateId), `${entry.id}'s template is in the catalog`);
      assert.ok(TAXONOMY.patterns.some((x) => x.id === entry.movementPattern), `${entry.id}'s pattern is a taxonomy pattern`);
    }
  });

  test('toRawRoutine is the inverse of canonicalisation on every fixture-F routine', () => {
    const plan = fixtureF();
    for (const key of ['A', 'B', 'C']) {
      const c = currentOf(plan, key, '2026-11-25T08:00:00.000Z');
      assert.deepEqual(canonRoutineForTest(toRawRoutine(c, `routine-${key}`)), c);
    }
  });
});
