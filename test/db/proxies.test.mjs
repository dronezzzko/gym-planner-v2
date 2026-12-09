// The shipped database's related-lift proxies (BRIEF §7 "No history for an exercise: estimate from a closely related
// lift with a wider safety margin and mark it low-confidence"; REQUIREMENTS R-07-110; D-028, D-087; DESIGN.md 6a
// `proxies`, [STR 2.9]). The starting-load engine reads only the database's proxies, so these tests run the real
// database through the real engine: an exercise with no history of its own takes its start from a closely related lift
// in the history, at low confidence, with the related margin and a week-one calibration.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadDatabase, loadTaxonomy } from '../../engine/db/load.mjs';
import { buildStrengthInput } from '../../engine/load/history.mjs';
import { startingLoads } from '../../engine/load/start.mjs';
import { loadRules } from '../../engine/rules/load.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PATHS = { root: REPO };
const TAXONOMY = loadTaxonomy(PATHS);
const DB = loadDatabase(PATHS, TAXONOMY);
const R = loadRules(PATHS);
const AS_OF = '2026-11-21';

const entry = (id) => {
  const e = DB.entries.get(id);
  if (e === undefined) throw new Error(`test setup: no entry ${id}`);
  return e;
};
const templateOf = (id) => entry(id).hevy.templateId;

// A synthetic history (D-010): `sessions` workouts of one exercise, a week apart before asOf, each with three working
// sets of `kg` x `reps` at RPE 8, in the cache's NWorkout shape ([SYN 2.3.1]).
function historyOf(entryId, { kg, reps, sessions = 4 }) {
  const workouts = {};
  for (let i = 0; i < sessions; i += 1) {
    const day = new Date(Date.parse(`${AS_OF}T18:00:00Z`) - (7 * (sessions - i) - 2) * 86_400_000).toISOString();
    const id = `w-${entryId}-${i + 1}`;
    const body = {
      id, routineId: null, startTime: day, endTime: day, createdAt: day, updatedAt: day,
      exercises: [{
        index: 0, templateId: templateOf(entryId), title: entry(entryId).hevy.title, supersetId: null,
        sets: [0, 1, 2].map((index) => ({ index, type: 'normal', weightKg: kg, reps, durationSeconds: null, distanceMeters: null, rpe: 8, customMetric: null })),
      }],
    };
    workouts[id] = { fingerprint: `fp-${id}`, deleted: null, body, previous: [] };
  }
  return { schema: 'workout-cache/1', since: null, lastFullPullAt: null, knownIds: Object.keys(workouts).sort(), workouts };
}

const PROFILE = {
  schema: 'profile/1', planName: 'Test Plan', language: 'en', confirmedAt: '2026-11-20',
  experience: { stated: 'intermediate', confirmed: 'intermediate', returning: false },
  goals: ['mass'], population: { ageRange: '18_39', ageYears: null },
  equipment: { location: 'commercial_gym', items: [], confirmed: [], exclude: [], grids: {}, dumbbellConvention: 'per_dumbbell', gymChanged: false },
  units: { weight: 'kg', perEntry: {} }, bodyweight: { kg: null, source: null, date: null }, knownLifts: [],
};

function startFor(prescribedId, history) {
  const prescription = { key: 'A1', entryId: prescribedId, sets: 3, repRange: { start: 8, end: 12 }, rir: { min: 1, max: 2 }, durationSeconds: null, distanceMeters: null };
  const input = buildStrengthInput({
    asOf: AS_OF, account: { weightUnit: 'kg' }, profile: PROFILE, cache: history, bodyWeights: [], catalog: null, resolution: null,
    db: DB, prescriptions: [prescription], taxonomy: TAXONOMY, rules: R, links: null, overrides: null,
  });
  const results = startingLoads(input, R);
  assert.equal(results.length, 1, 'one result for the one prescription');
  return results[0];
}

describe('R-07-110: an exercise with no history starts from a closely related lift in the history', () => {
  test('the incline dumbbell press lists the flat dumbbell press as an estimate proxy (D-087)', () => {
    const proxy = entry('incline_dumbbell_press').proxies.find((p) => p.entryId === 'dumbbell_bench_press');
    assert.ok(proxy, 'incline_dumbbell_press has a proxy to dumbbell_bench_press');
    assert.equal(proxy.kind, 'related');
    assert.equal(proxy.provenance, 'estimate');
    assert.equal(proxy.confidence, 'low');
    assert.ok(proxy.ratio > 0 && proxy.ratio < 1, `an incline press moves less than the flat press: ratio ${proxy.ratio}`);
  });

  test('an incline dumbbell press with no history is estimated from the flat dumbbell press history, low confidence, wider margin, calibrated', () => {
    const r = startFor('incline_dumbbell_press', historyOf('dumbbell_bench_press', { kg: 30, reps: 10 }));
    assert.equal(r.status, 'ok', `a start, not ${r.status}`);
    assert.equal(r.strength.source, 'related');
    assert.equal(r.strength.from, templateOf('dumbbell_bench_press'));
    assert.equal(r.strength.ratio, entry('incline_dumbbell_press').proxies.find((p) => p.entryId === 'dumbbell_bench_press').ratio);
    assert.equal(r.start.confidence, 'low');
    const related = r.start.margins.find((m) => m.kind === 'related');
    assert.ok(related && related.pct > 0, `the related margin applies: ${JSON.stringify(r.start.margins)}`);
    assert.ok(r.start.weightKg > 0, `a starting weight: ${r.start.weightKg}`);
    assert.ok(r.start.weightKg < 30 * r.strength.ratio, `below the flat load times the ratio: ${r.start.weightKg}`);
    assert.equal(r.start.noteInstruction?.kind, 'calibrate', 'week one calibrates the estimate');
  });

  test('without any related history the same prescription still finds its working weight', () => {
    const r = startFor('incline_dumbbell_press', historyOf('leg_extension', { kg: 40, reps: 12 }));
    assert.equal(r.status, 'no_history');
  });
});

describe('the shipped proxies (D-028, D-087)', () => {
  const proxies = [...DB.entries.values()].flatMap((e) => e.proxies.map((p) => ({ from: e, p })));

  test('every related proxy is labelled sourced or estimate, every variant definition', () => {
    for (const { from, p } of proxies) {
      const expected = p.kind === 'variant' ? ['definition'] : ['sourced', 'estimate'];
      assert.ok(expected.includes(p.provenance), `${from.id} -> ${p.entryId}: ${p.kind} with provenance ${p.provenance}`);
    }
  });

  test('every estimate is low confidence, has a note that says it is unverified, and stays within one movement pattern', () => {
    const estimates = proxies.filter(({ p }) => p.provenance === 'estimate');
    assert.ok(estimates.length > 0, 'the database carries estimate proxies');
    for (const { from, p } of estimates) {
      assert.equal(p.confidence, 'low', `${from.id} -> ${p.entryId}`);
      assert.match(p.note, /unverified/i, `${from.id} -> ${p.entryId}`);
      assert.equal(entry(p.entryId).movementPattern, from.movementPattern, `${from.id} -> ${p.entryId}`);
    }
  });

  test('each pair of proxies in both directions is conservative: the ratios multiply to at most 1', () => {
    for (const { from, p } of proxies) {
      const back = entry(p.entryId).proxies.find((q) => q.entryId === from.id);
      if (back) assert.ok(p.ratio * back.ratio <= 1 + 1e-9, `${from.id} <-> ${p.entryId}: ${p.ratio} x ${back.ratio}`);
    }
  });
});
