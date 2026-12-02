// Depth tags on the shipped database (DESIGN.md 8.10 step 2; Stage 6 finding p3-advanced N1, safety). A depth tag
// follows an entry's standard range, not the least it can be made to do: every squat-pattern entry takes the loaded
// knee and hip to about parallel or deeper, so each carries deep_knee_flexion and deep_hip_flexion even when a box,
// pins or a seat can stop it higher, and a lifter who reports deep knee or hip flexion gets none of them. The box
// squat (a parallel box) lacked both and led both leg days for such a lifter.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { REPOSITORY_ROOT, loadDatabase, loadTaxonomy } from '../../engine/db/load.mjs';
import { buildPool } from '../../engine/plan/select.mjs';
import { loadRules } from '../../engine/rules/load.mjs';

const ROOT = { root: REPOSITORY_ROOT };
const TAXONOMY = loadTaxonomy(ROOT);
const DB = loadDatabase(ROOT, TAXONOMY);
const DEPTH_TAGS = ['deep_knee_flexion', 'deep_hip_flexion'];
const active = () => [...DB.entries.values()].filter((e) => e.status === 'active');

test('every active squat-pattern entry carries both depth tags', () => {
  const squats = active().filter((e) => e.movementPattern === 'squat');
  assert.ok(squats.length >= 10, `squat-pattern entries: ${squats.length}`);
  const missing = squats.flatMap((e) => DEPTH_TAGS.filter((t) => !e.tags.includes(t)).map((t) => `${e.id} lacks ${t}`));
  assert.deepEqual(missing, []);
});

test('a moderate knee report aggravated by deep knee flexion leaves no squat-pattern entry in the pool, the box squat included', () => {
  const rules = loadRules(ROOT);
  const resolution = { entries: Object.fromEntries(active().map((e) => [e.id, { status: 'available', templateId: e.hevy.templateId ?? null }])) };
  const profile = {
    experience: { confirmed: 'advanced', returning: false },
    equipment: { location: 'commercial_gym', items: [], confirmed: [] },
    injuries: [{ region: 'knee', severity: 'moderate', aggravatingTags: ['deep_knee_flexion'], restrictionTags: [] }],
    preferences: { mustInclude: [], mustExclude: [] },
    overrides: { ban: [] },
    health: { screen: {} },
    population: {},
  };
  const out = buildPool({ profile, db: DB, rules, taxonomy: TAXONOMY, resolution });
  const squats = out.pool.filter((e) => e.movementPattern === 'squat').map((e) => e.id);
  assert.deepEqual(squats, []);
  assert.deepEqual(out.removed.filter((r) => r.entryId === 'box_squat'), [{ entryId: 'box_squat', reason: 'injury_pattern' }]);
});
