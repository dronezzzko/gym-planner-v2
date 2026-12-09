// Tests for the basis plan-generate gives each starting weight (R-07-128; BRIEF §7 "show each starting weight with its
// basis (which sets, related lift or known lift it came from)"; DESIGN.md 5.3 "plan summary" `loads`). The plan
// summary is built in process from synthetic starting-load results in [STR 4.2]'s shape (D-010), so each source kind
// is covered: the lifter's own sets, a variant or related lift with its ratio (D-028, D-087), a reported lift, a hold
// and a carry, in kilograms and pounds. Each load names the set it rests on as logged, the sessions behind it and, for
// a related source, that lift by its Hevy title.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { planSummary } from '../../engine/commands/plan-generate.mjs';
import { RULES } from './store-fake-harness.test.mjs';

const AS_OF = '2026-12-05';

const ENTRIES = [
  { id: 'barbell_bench_press', name: 'Barbell Bench Press', implements: 1, hevy: { status: 'resolved', templateId: 'T-BENCH', title: 'Bench Press (Barbell)', type: 'weight_reps' } },
  { id: 'incline_press_dumbbell', name: 'Incline Dumbbell Press', implements: 2, hevy: { status: 'resolved', templateId: 'T-INCLINE', title: 'Incline Bench Press (Dumbbell)', type: 'weight_reps' } },
  { id: 'weighted_dip', name: 'Weighted Dip', implements: 1, hevy: { status: 'resolved', templateId: 'T-DIP', title: 'Chest Dip (Weighted)', type: 'bodyweight_reps' } },
  { id: 'assisted_dip', name: 'Assisted Dip', implements: 1, hevy: { status: 'resolved', templateId: 'T-ADIP', title: 'Chest Dip (Assisted)', type: 'bodyweight_assisted_reps' } },
  { id: 'plank', name: 'Plank', implements: 1, hevy: { status: 'resolved', templateId: 'T-PLANK', title: 'Plank', type: 'duration' } },
  { id: 'farmers_walk', name: 'Farmers Walk', implements: 2, hevy: { status: 'resolved', templateId: 'T-FARMER', title: 'Farmers Walk', type: 'short_distance_weight' } },
  { id: 'leg_press', name: 'Leg Press', implements: 1, hevy: { status: 'resolved', templateId: 'T-LEGPRESS', title: 'Leg Press (Machine)', type: 'weight_reps' } },
];
const DB = { entries: new Map(ENTRIES.map((e) => [e.id, e])) };
const RESOLUTION = {
  entries: Object.fromEntries(ENTRIES.map((e) => [e.id, { status: 'available', via: 'id', templateId: e.hevy.templateId, reason: null, titleDrift: null, candidates: [], keptBy: null }])),
  templateToEntry: Object.fromEntries(ENTRIES.map((e) => [e.hevy.templateId, e.id])),
};

const set = (date, weightKg, reps, rpe = null) => ({ workoutId: 'w-1', exerciseIndex: 0, setIndex: 1, date, weightKg, reps, rpe, rir: 2, rirSource: rpe === null ? 'assumed' : 'rpe' });

/**
 * The plan summary of a one-session draft whose slots hold `rows`, each `{slot, entryId, templateType, load, unit,
 * confidence, result}`: `load` the draft's starting load in C, `result` the starting-load result of [STR 4.2].
 */
function summaryOf(rows) {
  const slots = rows.map((r) => ({ key: r.slot, entryId: r.entryId, templateId: DB.entries.get(r.entryId).hevy.templateId, templateType: r.templateType, trackId: null }));
  const draft = {
    prescription: { sessions: [{ key: 'A', status: 'active', slots }], tracks: {} },
    draft: {
      findings: [],
      loads: rows.map((r) => ({ slot: r.slot, load: r.load, unit: r.unit ?? 'kg', confidence: r.confidence ?? 'medium', flags: [] })),
      validation: { passed: true, blocking: [] },
    },
  };
  const baseline = { status: 'ok', split: { planType: 'full_body', kinds: [] }, budget: {}, sessions: [], weekly: { muscles: {} }, options: [] };
  const loads = rows.map((r) => ({ key: r.slot, ...r.result }));
  const summary = planSummary({ baseline, draft, loads, profile: { language: 'en' }, db: DB, R: RULES, resolution: RESOLUTION, phrasebook: null, requests: [], asOf: AS_OF, truncated: {} });
  return Object.fromEntries(summary.loads.map((l) => [l.slot, l]));
}

describe('plan-generate names the sets or the lift behind each starting weight (R-07-128)', () => {
  test('the lifter\'s own sets: the set the estimate rests on, as logged, and the sessions it used', () => {
    const { A0 } = summaryOf([{
      slot: 'A0', entryId: 'barbell_bench_press', templateType: 'weight_reps', load: 7500, confidence: 'high',
      result: { status: 'ok', strength: { kind: 'load', source: 'own_history', basisSet: set('2026-11-28', 80, 8, 8.5), sessionsUsed: 3 } },
    }]);
    assert.equal(A0.basis, 'own_history');
    assert.deepEqual(A0.basedOn, { set: { date: '2026-11-28', load: '80 kg', reps: 8, rpe: 8.5 }, sessions: 3 }, 'no lift is named: the sets are the exercise\'s own');
    assert.equal(A0.value, '75 kg');
  });

  test('a related lift (D-087): that lift by its Hevy title, the ratio applied, and its set', () => {
    const { A1 } = summaryOf([{
      slot: 'A1', entryId: 'incline_press_dumbbell', templateType: 'weight_reps', load: 2000, confidence: 'low',
      result: { status: 'ok', strength: { kind: 'load', source: 'related', from: 'T-BENCH', ratio: 0.36, basisSet: set('2026-11-21', 82.5, 6), sessionsUsed: 2 } },
    }]);
    assert.equal(A1.basis, 'related');
    assert.deepEqual(A1.basedOn, { lift: 'Bench Press (Barbell)', ratio: 0.36, set: { date: '2026-11-21', load: '82.5 kg', reps: 6 }, sessions: 2 });
  });

  test('a variant whose source holds added weight shows that set\'s load as weight added', () => {
    const { A2 } = summaryOf([{
      slot: 'A2', entryId: 'assisted_dip', templateType: 'bodyweight_assisted', load: 2000,
      result: { status: 'ok', strength: { kind: 'load', source: 'variant', from: 'T-DIP', ratio: 1, basisSet: set('2026-11-30', 10, 8), sessionsUsed: 3 } },
    }]);
    assert.deepEqual(A2.basedOn, { lift: 'Chest Dip (Weighted)', ratio: 1, set: { date: '2026-11-30', load: '10 kg added', reps: 8 }, sessions: 3 });
  });

  test('an assisted exercise\'s own sets show their assistance', () => {
    const { A3 } = summaryOf([{
      slot: 'A3', entryId: 'assisted_dip', templateType: 'bodyweight_assisted', load: 2500,
      result: { status: 'ok', strength: { kind: 'load', source: 'own_history', basisSet: set('2026-12-01', 25, 10), sessionsUsed: 3 } },
    }]);
    assert.deepEqual(A3.basedOn.set, { date: '2026-12-01', load: '25 kg assistance', reps: 10 });
  });

  test('a reported lift: the day, load and reps the user gave', () => {
    const { A4 } = summaryOf([{
      slot: 'A4', entryId: 'leg_press', templateType: 'weight_reps', load: 10000, confidence: 'low',
      result: { status: 'ok', strength: { kind: 'load', source: 'reported', basisSet: { workoutId: null, exerciseIndex: null, setIndex: null, date: '2026-10-01', weightKg: 140, reps: 10, rpe: null, rir: 3, rirSource: 'assumed' }, sessionsUsed: 1 } },
    }]);
    assert.equal(A4.basis, 'reported');
    assert.deepEqual(A4.basedOn, { set: { date: '2026-10-01', load: '140 kg', reps: 10 }, sessions: 1 });
  });

  test('in pounds the set\'s load is the one Hevy shows the lifter', () => {
    const { A5 } = summaryOf([{
      slot: 'A5', entryId: 'barbell_bench_press', templateType: 'weight_reps', load: 13000, unit: 'lb',
      result: { status: 'ok', strength: { kind: 'load', source: 'own_history', basisSet: set('2026-11-28', 135 * 0.45359237, 5), sessionsUsed: 3 } },
    }]);
    assert.equal(A5.value, '130 lb');
    assert.deepEqual(A5.basedOn.set, { date: '2026-11-28', load: '135 lb', reps: 5 });
  });

  test('a reps-only capacity, a hold and a carry name their reps, seconds and metres', () => {
    const loads = summaryOf([
      {
        slot: 'B0', entryId: 'weighted_dip', templateType: 'bodyweight_weighted', load: null,
        result: { status: 'ok', strength: { kind: 'capacity', source: 'own_history', basisSet: set('2026-11-29', null, 14), sessionsUsed: 2 } },
      },
      {
        slot: 'B1', entryId: 'plank', templateType: 'duration', load: null,
        result: { status: 'ok', strength: { kind: 'hold', source: 'own_history', basisSet: { workoutId: 'w-2', exerciseIndex: 1, setIndex: 0, date: '2026-11-27', seconds: 60 }, sessionsUsed: 3 } },
      },
      {
        slot: 'B2', entryId: 'farmers_walk', templateType: 'short_distance_weight', load: 3000,
        result: { status: 'ok', strength: { kind: 'carry', source: 'own_history', basisSet: { workoutId: 'w-3', exerciseIndex: 2, setIndex: 0, date: '2026-11-26', weightKg: 32, distanceMeters: 40, durationSeconds: 35 }, sessionsUsed: 2 } },
      },
    ]);
    assert.deepEqual(loads.B0.basedOn, { set: { date: '2026-11-29', reps: 14 }, sessions: 2 }, 'no load for a set of reps alone');
    assert.deepEqual(loads.B1.basedOn, { set: { date: '2026-11-27', seconds: 60 }, sessions: 3 });
    assert.deepEqual(loads.B2.basedOn, { set: { date: '2026-11-26', load: '32 kg', seconds: 35, metres: 40 }, sessions: 2 });
  });

  test('a load with nothing behind it (no history, an open question) has no basedOn, only its basis', () => {
    const loads = summaryOf([
      { slot: 'C0', entryId: 'leg_press', templateType: 'weight_reps', load: null, confidence: null, result: { status: 'no_history', strength: null, start: null } },
      { slot: 'C1', entryId: 'incline_press_dumbbell', templateType: 'weight_reps', load: null, confidence: null, result: { status: 'needs_input', needs: 'dumbbell_convention', strength: null, start: null } },
    ]);
    assert.equal(loads.C0.basis, 'no_history');
    assert.equal('basedOn' in loads.C0, false);
    assert.equal(loads.C1.basis, 'needs_input');
    assert.equal('basedOn' in loads.C1, false);
  });
});
