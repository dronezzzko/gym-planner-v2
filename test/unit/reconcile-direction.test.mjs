/**
 * Type-aware "harder" and "easier" for each read-side template type (the reconciliation design 2.3.7, 2.3.9 and 2.3.10,
 * 7 item 6; D-015): for `weight_reps`, `bodyweight_weighted`, `short_distance_weight` and `weight_duration` more weight
 * is harder, for `bodyweight_assisted` less weight (assistance) is harder, and more reps, duration or distance is
 * harder. Checked on `changeDirection` (engine/sync/classify.mjs), through `reconcile` on the `value` question's
 * recommended option ("Keep Hevy's numbers" first when every residual field is easier or equal) and on
 * `large-harder-change` (MAX_ADOPTED_HARDER_CHANGE: one load step), and through `repairs` on the easier comparison of
 * outcomes (the load by template type, then the rep target, then the set count).
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ENGINE_VERSION,
  R,
  T,
  buildPlan,
  currentOf,
  decideSpy,
  decisionOf,
  exOf,
  exposureOf,
  fixtureF,
  fixtureFSpec,
  ledgerEntry,
  live,
  questionsOf,
  readsFor,
  reasonsOf,
  reconcileCtx,
  recommendedLabel,
  routineReport,
  syncFn,
  tombstone,
  versionsOf,
  workout,
  workoutCache,
  wx,
} from './reconcile-fixtures.test.mjs';

const changeDirection = (...args) => syncFn('changeDirection')(...args);
const reconcile = (...args) => syncFn('reconcile')(...args);
const transitions = (...args) => syncFn('transitions')(...args);
const repairs = (...args) => syncFn('repairs')(...args);

const LOADED = ['weight_reps', 'bodyweight_weighted', 'short_distance_weight', 'weight_duration'];
const EVERY_TYPE = [...LOADED, 'bodyweight_assisted', 'reps_only', 'duration', 'distance_duration'];
const KEEP = "Keep Hevy's numbers";
const USE_PLAN = 'Use plan numbers';

describe('changeDirection: harder, easier or the same, by read-side template type and value field', () => {
  test('weight: more is harder for the loaded types, within WEIGHT_TOL_KG is the same', () => {
    for (const type of LOADED) {
      assert.equal(changeDirection(type, 'weightKg', 80, 82.5), 'harder', type);
      assert.equal(changeDirection(type, 'weightKg', 80, 77.5), 'easier', type);
      assert.equal(changeDirection(type, 'weightKg', 80, 80), 'same', type);
      assert.equal(changeDirection(type, 'weightKg', 61.23496995, 61.235042773811365), 'same', `${type}: E13's two pound conversions`);
    }
  });

  test('weight on bodyweight_assisted is assistance: less is harder, more is easier', () => {
    assert.equal(changeDirection('bodyweight_assisted', 'weightKg', 20, 15), 'harder');
    assert.equal(changeDirection('bodyweight_assisted', 'weightKg', 20, 25), 'easier');
    assert.equal(changeDirection('bodyweight_assisted', 'weightKg', 20, 20), 'same');
  });

  test('reps, duration and distance: more is harder for every type, assisted included', () => {
    for (const type of EVERY_TYPE) {
      for (const [field, from, up, down] of [['reps', 10, 11, 9], ['durationSeconds', 60, 75, 45], ['distanceMeters', 5000, 6000, 4000]]) {
        assert.equal(changeDirection(type, field, from, up), 'harder', `${type} ${field} up`);
        assert.equal(changeDirection(type, field, from, down), 'easier', `${type} ${field} down`);
        assert.equal(changeDirection(type, field, from, from), 'same', `${type} ${field} same`);
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// A plan whose session D holds one slot per read-side template type (synthetic template ids, D-010).

const TPL = Object.freeze({
  WEIGHTED_DIP: 'A0000001',
  FARMERS_WALK: 'A0000002',
  WEIGHTED_PLANK: 'A0000003',
  PUSH_UP: 'A0000004',
  PLANK: 'A0000005',
});

const D_SLOTS = [
  { key: 'D0', t: T.SQUAT, entryId: 'squat_barbell', kg: 100, range: [5, 8], rest: 180, stepKg: 2.5 },
  { key: 'D1', t: TPL.WEIGHTED_DIP, entryId: 'dip_weighted', type: 'bodyweight_weighted', kg: 20, range: [6, 10], rest: 150, stepKg: 2.5 },
  { key: 'D2', t: T.PULL_UP_ASSISTED, entryId: 'pull_up_assisted', type: 'bodyweight_assisted', kg: 20, range: [6, 10], rest: 120, stepKg: 5, trackN: 2 },
  { key: 'D3', t: TPL.FARMERS_WALK, entryId: 'farmers_walk', type: 'short_distance_weight', kg: 30, range: [1, 1], rest: 120, stepKg: 2, timed: { distanceMeters: 40 } },
  { key: 'D4', t: TPL.WEIGHTED_PLANK, entryId: 'plank_weighted', type: 'weight_duration', kg: 20, range: [1, 1], rest: 90, stepKg: 2.5, timed: { durationSeconds: 45 } },
  { key: 'D5', t: TPL.PUSH_UP, entryId: 'push_up', type: 'reps_only', kg: null, range: [15, 15], fixed: true, rest: 90, stepKg: 1 },
  { key: 'D6', t: TPL.PLANK, entryId: 'plank', type: 'duration', kg: null, range: [1, 1], rest: 60, stepKg: 1, timed: { durationSeconds: 60 } },
  { key: 'D7', t: T.RUNNING, entryId: 'running', type: 'distance_duration', kg: null, range: [1, 1], rest: 0, stepKg: 1, timed: { distanceMeters: 5000, durationSeconds: 1800 } },
];

function typesPlan() {
  const spec = fixtureFSpec();
  spec.sessions.push({ key: 'D', title: 'D - Mixed', kind: 'FB', routineId: 'routine-D', slots: D_SLOTS.map(({ timed: _timed, ...slot }) => slot) });
  const plan = buildPlan(spec);
  const baseline = plan.runtime.pushed.D.baseline;
  D_SLOTS.forEach((slot, i) => {
    if (!slot.timed) return;
    for (const s of baseline.exercises[i].sets) Object.assign(s, { reps: null, repRange: null }, slot.timed);
  });
  return plan;
}

const slotSpec = (key) => D_SLOTS.find((s) => s.key === key);

/** Hevy's routine-D with `field` of every set of slot `key` changed to `to`. */
function changedD(plan, key, field, to) {
  return currentOf(plan, 'D', '2026-11-25T08:00:00.000Z', (c) => {
    for (const s of exOf(c, slotSpec(key).t).sets) s[field] = to;
  });
}

function itemsOf(report, plan, key) {
  return routineReport(report, plan, 'D').items.filter((i) => i.key === `${slotSpec(key).t}#0`);
}

describe('the value question recommends the easier side, by template type (2.3.10 value)', () => {
  const rows = [
    ['weight_reps', 'D0', 'weightKg', 97.5, 'easier'],
    ['weight_reps', 'D0', 'weightKg', 102.5, 'harder'],
    ['bodyweight_weighted', 'D1', 'weightKg', 17.5, 'easier'],
    ['bodyweight_weighted', 'D1', 'weightKg', 22.5, 'harder'],
    ['bodyweight_assisted', 'D2', 'weightKg', 25, 'easier'],
    ['bodyweight_assisted', 'D2', 'weightKg', 15, 'harder'],
    ['short_distance_weight', 'D3', 'weightKg', 28, 'easier'],
    ['short_distance_weight', 'D3', 'weightKg', 32, 'harder'],
    ['short_distance_weight', 'D3', 'distanceMeters', 30, 'easier'],
    ['short_distance_weight', 'D3', 'distanceMeters', 50, 'harder'],
    ['weight_duration', 'D4', 'weightKg', 17.5, 'easier'],
    ['weight_duration', 'D4', 'weightKg', 22.5, 'harder'],
    ['weight_duration', 'D4', 'durationSeconds', 30, 'easier'],
    ['weight_duration', 'D4', 'durationSeconds', 60, 'harder'],
    ['reps_only', 'D5', 'reps', 12, 'easier'],
    ['reps_only', 'D5', 'reps', 18, 'harder'],
    ['duration', 'D6', 'durationSeconds', 45, 'easier'],
    ['duration', 'D6', 'durationSeconds', 75, 'harder'],
    ['distance_duration', 'D7', 'distanceMeters', 4000, 'easier'],
    ['distance_duration', 'D7', 'distanceMeters', 6000, 'harder'],
    ['distance_duration', 'D7', 'durationSeconds', 1500, 'easier'],
    ['distance_duration', 'D7', 'durationSeconds', 2100, 'harder'],
  ];
  for (const [type, key, field, to, direction] of rows) {
    const recommended = direction === 'easier' ? KEEP : USE_PLAN;
    test(`${type} ${field} to ${to} (${direction}), asked because of a never-seen deletion: "${recommended}" first`, () => {
      const plan = typesPlan();
      const cache = workoutCache({ 'w-gone': tombstone(null, '2026-11-24T12:00:00.000Z') });
      const report = reconcile(plan, cache, readsFor(plan, { D: changedD(plan, key, field, to) }), reconcileCtx(plan));
      const items = itemsOf(report, plan, key);
      assert.equal(items.length, slotSpec(key).sets ?? 3, 'one value item per set');
      for (const item of items) {
        assert.deepEqual([item.kind, item.class, reasonsOf(item)], ['value', 'ambiguous', ['unseen-deleted-workout']]);
        assert.deepEqual(item.fields, [field]);
      }
      const asked = questionsOf(report, 'value');
      assert.equal(asked.length, 1, 'one value question for the exercise');
      assert.equal(recommendedLabel(asked[0]), recommended);
    });
  }
});

describe('large-harder-change: harder than the baseline by more than one load step, by template type (2.3.7 V4)', () => {
  const rows = [
    ['weight_reps', 'D0', 102.5, 'edit'],
    ['weight_reps', 'D0', 105, 'ambiguous'],
    ['weight_reps', 'D0', 95, 'edit'],
    ['bodyweight_weighted', 'D1', 22.5, 'edit'],
    ['bodyweight_weighted', 'D1', 25, 'ambiguous'],
    ['bodyweight_weighted', 'D1', 15, 'edit'],
    ['short_distance_weight', 'D3', 32, 'edit'],
    ['short_distance_weight', 'D3', 34, 'ambiguous'],
    ['short_distance_weight', 'D3', 26, 'edit'],
    ['weight_duration', 'D4', 22.5, 'edit'],
    ['weight_duration', 'D4', 25, 'ambiguous'],
    ['weight_duration', 'D4', 15, 'edit'],
    ['bodyweight_assisted', 'D2', 15, 'edit'],
    ['bodyweight_assisted', 'D2', 10, 'ambiguous'],
    ['bodyweight_assisted', 'D2', 30, 'edit'],
  ];
  for (const [type, key, to, cls] of rows) {
    const from = slotSpec(key).kg;
    test(`${type} ${from} to ${to} kg: ${cls}${cls === 'ambiguous' ? ' (large-harder-change), "Use plan numbers" first' : ', adopted with no question'}`, () => {
      const plan = typesPlan();
      const report = reconcile(plan, workoutCache(), readsFor(plan, { D: changedD(plan, key, 'weightKg', to) }), reconcileCtx(plan));
      const items = itemsOf(report, plan, key);
      assert.equal(items.length, 3);
      for (const item of items) {
        assert.equal(item.class, cls);
        assert.deepEqual(reasonsOf(item), cls === 'ambiguous' ? ['large-harder-change'] : []);
      }
      const asked = questionsOf(report, 'value');
      if (cls === 'edit') assert.deepEqual(asked, []);
      else assert.deepEqual(asked.map(recommendedLabel), [USE_PLAN]);
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// The repairs' easier comparison (2.3.9): an amended workout re-decides run-0003's decision on one track.

function amendedRun({ key, trackId, t, routineId, logged, stored }) {
  const plan = fixtureF();
  const before = structuredClone(plan.prescription.tracks[trackId]);
  const original = workout({ id: 'w-301', routineId, start: '2026-11-26T18:00:00.000Z', created: '2026-11-26T19:00:00.000Z', exercises: [wx(t, logged)] });
  const current = structuredClone(original);
  current.updatedAt = '2026-11-28T08:00:00.000Z';
  current.exercises[0].sets[2].reps -= 1;
  const id = `run-0003/${trackId}`;
  plan.runtime.ledger['w-301'] = ledgerEntry(original, { exposureKeys: [`w-301@${key}`] });
  plan.runtime.exposures[`w-301@${key}`] = exposureOf(original, key, trackId, logged, { decisionId: id });
  plan.runtime.decisions[id] = decisionOf({ runId: 'run-0003', stateBefore: before, basis: [`w-301@${key}`], outcome: stored, stateAfter: before });
  const cache = workoutCache({ 'w-301': live(current, [original]) });
  return (redecided) => {
    const decide = decideSpy((stateBefore) => ({ outcome: redecided, stateAfter: stateBefore, rule: 'test', reason: { code: 'TEST', params: {} } }));
    const list = repairs(plan, transitions(cache, plan.runtime.ledger, plan.runtime.activeFrom), decide, { runId: 'run-0004', rules: R, versions: versionsOf(plan), engineVersion: ENGINE_VERSION });
    assert.equal(decide.calls.length, 1);
    assert.equal(list.length, 1);
    assert.equal(list[0].decisionId, id);
    return list[0].result;
  };
}

describe('the repairs\' easier comparison: the load by template type, then the rep target, then the set count (2.3.9)', () => {
  const assisted = (stored) => amendedRun({ key: 'C2', trackId: 'tr-2C37EC5E-1', t: T.PULL_UP_ASSISTED, routineId: 'routine-C', logged: [[20, 10], [20, 10], [20, 10]], stored });
  const bench = (stored) => amendedRun({ key: 'A0', trackId: 'tr-79D0BB3A-1', t: T.BENCH, routineId: 'routine-A', logged: [[80, 10], [80, 10], [80, 10]], stored });
  const out = (kind, load, target, sets, repRange) => ({ kind, load, target, repRange, sets });

  test('assisted: re-deciding to more assistance (20 kg instead of 15 kg) is easier, so it is corrected', () => {
    assert.equal(assisted(out('LOAD_UP', 1500, 6, 3, [6, 10]))(out('HOLD', 2000, 10, 3, [6, 10])), 'corrected');
  });

  test('assisted: re-deciding to less assistance (15 kg instead of 20 kg) is harder, so it is kept for the next session', () => {
    assert.equal(assisted(out('HOLD', 2000, 9, 3, [6, 10]))(out('LOAD_UP', 1500, 6, 3, [6, 10])), 'kept');
  });

  test('loaded: a lower load is easier (corrected), a higher one harder (kept)', () => {
    assert.equal(bench(out('LOAD_UP', 8250, 6, 3, [6, 10]))(out('HOLD', 8000, 9, 3, [6, 10])), 'corrected');
    assert.equal(bench(out('HOLD', 8000, 9, 3, [6, 10]))(out('LOAD_UP', 8250, 6, 3, [6, 10])), 'kept');
  });

  test('equal loads: a lower rep target is easier (corrected), a higher one harder (kept), on assisted and loaded tracks alike', () => {
    assert.equal(bench(out('REPS_UP', 8000, 8, 3, [6, 10]))(out('HOLD', 8000, 7, 3, [6, 10])), 'corrected');
    assert.equal(bench(out('HOLD', 8000, 8, 3, [6, 10]))(out('REPS_UP', 8000, 9, 3, [6, 10])), 'kept');
    assert.equal(assisted(out('REPS_UP', 2000, 9, 3, [6, 10]))(out('HOLD', 2000, 8, 3, [6, 10])), 'corrected');
    assert.equal(assisted(out('HOLD', 2000, 8, 3, [6, 10]))(out('REPS_UP', 2000, 9, 3, [6, 10])), 'kept');
  });

  test('equal loads and targets: fewer sets are easier (corrected), more sets harder (kept)', () => {
    assert.equal(bench(out('HOLD', 8000, 8, 3, [6, 10]))(out('HOLD', 8000, 8, 2, [6, 10])), 'corrected');
    assert.equal(bench(out('HOLD', 8000, 8, 3, [6, 10]))(out('HOLD', 8000, 8, 4, [6, 10])), 'kept');
  });
});
