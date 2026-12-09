// The progression package's public interface (DESIGN.md 4.15): twelve exports (methodFor, createTrack, topOfRange,
// decide, renderTrack, planSignals, proposalId, recalculate, reentryDue, dueState, refitPlan, asPrescriptionVersion) across engine/progress/decide.mjs,
// overlays.mjs, signals.mjs, proposals.mjs and recalculate.mjs. The design does not say which module holds which
// export, so this file only requires that each is a function somewhere in the package and that a name exported by two
// modules is the same function (a re-export), never two implementations that could disagree.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { EXPORT_NAMES, MODULE_FILES, importErrors, loadedModules, providersOf } from './progress-harness.test.mjs';

describe('engine/progress exports (DESIGN.md 4.15)', () => {
  test('all five modules of S4-14 import without error', () => {
    const failed = Object.entries(importErrors).map(([file, error]) => `${file}.mjs: ${error.message}`);
    assert.deepEqual(failed, []);
    assert.deepEqual(Object.keys(loadedModules).sort(), [...MODULE_FILES].sort());
  });

  for (const name of EXPORT_NAMES) {
    test(`${name} is exported as a function`, () => {
      const found = providersOf(name);
      assert.ok(found.length > 0, `no module of engine/progress/ exports ${name}`);
      for (const { file, value } of found) assert.equal(typeof value, 'function', `${file}.mjs ${name}`);
      const distinct = new Set(found.map((f) => f.value));
      assert.equal(distinct.size, 1, `${name} has ${distinct.size} different implementations: ${found.map((f) => f.file).join(', ')}`);
    });
  }
});

// The synthetic inputs of these tests must themselves be valid, so a failure points at the package, not at a fixture.
describe('the harness builds schema-valid inputs (plan.schema.json, profile.schema.json)', () => {
  test('tracks of every method and type used by the progress tests', async () => {
    const { GRID, makeTrack, schemaProblems } = await import('./progress-harness.test.mjs');
    const tracks = [
      makeTrack({ load: 6000, target: 11 }),
      makeTrack({ load: null }),
      makeTrack({ templateId: '422B08F1', grid: GRID.DB, range: [10, 15], repsCap: 30, load: 800, target: 15, shownTop: 21 }),
      makeTrack({ templateId: 'D04AC939', method: 'linear', range: [5, 5], effort: [2, 3], load: 6000, target: 5 }),
      makeTrack({
        templateId: 'C6272009', method: 'top_backoff', range: [3, 5], sets: 1, load: 18000, target: 4,
        topSet: { repRange: [3, 5], target: 4 }, backoff: { sets: 3, repRange: [5, 6], load: 16750 }, e1rmRecent: [21500, 21800],
      }),
      makeTrack({ templateId: '2C37EC5E', templateType: 'bodyweight_assisted', grid: GRID.ASSIST, range: [6, 10], load: 2500, bodyweight: 8000 }),
      makeTrack({ templateId: '392887AA', templateType: 'reps_only', grid: null, range: [8, 12], load: null, shownTop: 15, state: 'PROGRESSING' }),
      makeTrack({ templateId: 'C6C9B8A0', templateType: 'duration', method: 'duration', grid: null, range: null, load: null, target: null, durationSec: 45 }),
      makeTrack({
        templateId: 'AAAA0002', templateType: 'short_distance_weight', method: 'carry', grid: GRID.DB25, range: null, load: 2500,
        target: null, distanceM: 40,
      }),
      makeTrack({ load: 7250, ceiling: 8000, reentryAt: '2026-10-16T09:00:00Z', counters: { noProgress: 2, noProgressSince: 'p1' } }),
    ];
    for (const t of tracks) assert.deepEqual(schemaProblems('track', t), [], t.trackId);
  });

  test('exposures, including extras, failure sets, RPE, durations and distances', async () => {
    const { at, carried, makeExposure, rpeAt, s, schemaProblems, timed } = await import('./progress-harness.test.mjs');
    const exposures = [
      makeExposure({ id: 'w-1', at: '2026-11-10T17:00:00Z', sets: at(60, 12, 12, 12), extras: at(50, 8) }),
      makeExposure({ id: 'w-2', at: '2026-11-10T17:00:00Z', sets: [...rpeAt(60, [12, 8]), s(60, 12, { type: 'failure', rpe: 9 })] }),
      makeExposure({ id: 'w-3', at: '2026-11-10T17:00:00Z', sets: [timed(45), timed(50)] }),
      makeExposure({ id: 'w-4', at: '2026-11-10T17:00:00Z', sets: [carried(25, 40)], placeholder: true }),
      makeExposure({ id: 'w-5', at: '2026-11-10T17:00:00Z', sets: at(null, 10, 10) }),
    ];
    for (const e of exposures) assert.deepEqual(schemaProblems('exposure', e), [], e.workoutId);
  });

  test('a plan with sessions, tracks, an overlay, ledger entries and exposures', async () => {
    const h = await import('./progress-harness.test.mjs');
    const bench = h.makeTrack({ load: 6000, target: 10, slots: ['A0', 'B0'] });
    const squat = h.makeTrack({ templateId: 'D04AC939', range: [6, 10], effort: [1, 3], load: 10000, target: 7, slots: ['A1'] });
    const sessions = [
      h.makeSession('A', [h.makeSlot({ key: 'A0', templateId: '79D0BB3A' }), h.makeSlot({ key: 'A1', templateId: 'D04AC939' })]),
      h.makeSession('B', [h.makeSlot({ key: 'B0', templateId: '79D0BB3A' })]),
    ];
    const ex = h.makeExposure({ id: 'w-9', slot: 'A0', at: '2026-11-20T17:00:00Z', sets: h.at(60, 10, 10, 10) });
    const plan = h.makePlan({
      tracks: [bench, squat], sessions,
      overlays: {
        'ov-0003': {
          id: 'ov-0003', kind: 'EASY_WEEK', scope: 'plan', effects: { setsBp: 5000, loadBp: 9000, rirAdd: 2 },
          expires: { sessions: 3, days: 7 }, progress: { sessions: 1 }, appliedIn: 7, appliedAt: '2026-11-17T09:02:00Z',
          reason: { code: 'BROAD_DROP', params: {} },
        },
      },
      runtime: {
        ledger: { 'w-9': h.ledgerEntry('2026-11-20T17:00:00Z', 'A', ['w-9@A0']) },
        exposures: { 'w-9@A0': ex },
      },
      settle: false,
    });
    assert.deepEqual(h.planProblems(plan), []);
    assert.deepEqual(h.profileProblems(plan.profile), []);
  });
});

describe('the harness stamps heads as the validator does (DESIGN.md 4.12 inputsHash, stampMatches)', () => {
  // recalculate gates the re-fit on the head's stamp, so a head the harness calls unchanged must match under the
  // validator's own definition; otherwise every run would re-fit.
  test('a settled head passes validatePlan, and its stamp matches its profile and the inputs it was built with', async () => {
    const h = await import('./progress-harness.test.mjs');
    const { inputsHash, stampMatches } = await import('../../engine/plan/validate.mjs');
    const plan = h.pairPlan();
    const db = h.makeDatabase();
    const ctx = h.validatorContext(plan, { db });
    assert.equal(plan.validation.passed, true);
    assert.deepEqual(h.headProblems(plan, { db }), []);
    assert.equal(plan.validation.inputsSha256, inputsHash(ctx), 'inputsSha256 is inputsHash of the profile and inputs');
    assert.equal(stampMatches(plan, ctx), true);
    const changed = { ...ctx, profile: { ...plan.profile, supersets: 'no' } };
    assert.equal(stampMatches(plan, changed), false, 'a changed profile no longer matches');
  });
});
