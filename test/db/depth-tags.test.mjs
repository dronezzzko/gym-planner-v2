// Depth tags on the shipped database (DESIGN.md 8.10 step 2; Stage 6 finding p3-advanced N1, safety). A depth tag
// follows an entry's standard range, not the least it can be made to do: every squat-pattern entry takes the loaded
// knee and hip to about parallel or deeper, so each carries deep_knee_flexion and deep_hip_flexion even when a box,
// pins or a seat can stop it higher, and a lifter who reports deep knee or hip flexion gets none of them. The box
// squat (a parallel box) lacked both and led both leg days for such a lifter.
//
// The same holds for every knee-dominant entry, not only the squats (Stage 6 finding p3-advanced N6, safety): a lunge or
// split squat lowers the back knee to just above the floor, a step-up from a box at knee height starts each rep with the
// front thigh about parallel, and a wall sit holds the thighs about parallel, so each takes the loaded knee to about 90
// degrees and carries deep_knee_flexion; the step-up's start is a split stance and carries lunge too. The only
// knee-dominant entries left untagged are the open-chain extensions, whose knee bend is not a loaded closed-chain
// depth. A lifter who reports deep knee flexion and lunges was given a knee-height step-up on both leg days; the
// generator now trains that lifter's quads with the leg extensions instead.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { REPOSITORY_ROOT, loadDatabase, loadTaxonomy } from '../../engine/db/load.mjs';
import { buildGeneratorInput, generatePlan } from '../../engine/plan/generate.mjs';
import { buildPool } from '../../engine/plan/select.mjs';
import { loadRules } from '../../engine/rules/load.mjs';

const ROOT = { root: REPOSITORY_ROOT };
const TAXONOMY = loadTaxonomy(ROOT);
const DB = loadDatabase(ROOT, TAXONOMY);
const DEPTH_TAGS = ['deep_knee_flexion', 'deep_hip_flexion'];
const active = () => [...DB.entries.values()].filter((e) => e.status === 'active');
const KNEE_DOMINANT = new Set(['squat', 'single_leg', 'knee_extension']);
const OPEN_CHAIN = 'knee_extension_open_chain';
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** `base` with `patch` merged in, objects key by key (as the e2e build harness's makeProfile merges a variant). */
function merged(base, patch) {
  const out = structuredClone(base);
  for (const [key, value] of Object.entries(patch)) out[key] = isPlainObject(value) && isPlainObject(out[key]) ? merged(out[key], value) : structuredClone(value);
  return out;
}
const availableResolution = () => ({ entries: Object.fromEntries(active().map((e) => [e.id, { status: 'available', templateId: e.hevy.templateId ?? null }])) });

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

test('every active knee-dominant entry except the open-chain extensions carries deep_knee_flexion (N6)', () => {
  const knee = active().filter((e) => KNEE_DOMINANT.has(e.movementPattern));
  assert.ok(knee.length >= 20, `knee-dominant entries: ${knee.length}`);
  const missing = knee.filter((e) => !e.tags.includes(OPEN_CHAIN) && !e.tags.includes('deep_knee_flexion')).map((e) => e.id);
  assert.deepEqual(missing, []);
  for (const id of ['dumbbell_step_up', 'wall_sit', 'dumbbell_reverse_lunge', 'bodyweight_reverse_lunge', 'dumbbell_split_squat', 'dumbbell_walking_lunge']) {
    assert.ok(DB.entries.get(id).tags.includes('deep_knee_flexion'), `${id} carries deep_knee_flexion`);
  }
  assert.ok(DB.entries.get('dumbbell_step_up').tags.includes('lunge'), 'the step-up starts in a split stance and carries lunge');
});

test('a knee report without the depth tags keeps the step-up and the wall sit, each with its knee caution (D-053)', () => {
  const rules = loadRules(ROOT);
  const profile = {
    experience: { confirmed: 'intermediate', returning: false },
    equipment: { location: 'commercial_gym', items: [], confirmed: [] },
    injuries: [{ region: 'knee', severity: 'moderate', aggravatingTags: [], restrictionTags: [] }],
    preferences: { mustInclude: [], mustExclude: [] },
    overrides: { ban: [] },
    health: { screen: {} },
    population: {},
  };
  const ids = buildPool({ profile, db: DB, rules, taxonomy: TAXONOMY, resolution: availableResolution() }).pool.map((e) => e.id);
  for (const id of ['dumbbell_step_up', 'wall_sit']) {
    assert.ok(ids.includes(id), `${id} stays in the pool`);
    assert.ok(DB.entries.get(id).cautions.some((c) => c.region === 'knee'), `${id} has a knee caution`);
  }
});

test('the generator gives a lifter whose knee deep flexion and lunges aggravate no closed-chain knee-dominant exercise, and still trains the quads (N6)', () => {
  const rules = loadRules(ROOT);
  // A synthetic profile (D-010): the e2e build fixture's intermediate upper/lower lifter with the knee of finding N6.
  const profiles = JSON.parse(fs.readFileSync(path.join(REPOSITORY_ROOT, 'test', 'fixtures', 'engine', 'e2e-build-profiles.json'), 'utf8'));
  const profile = merged(merged(profiles.base, profiles.variants.intermediateUpperLowerKg), {
    planName: 'Lower Body Check',
    injuries: [{ region: 'knee', severity: 'moderate', aggravatingTags: ['deep_knee_flexion', 'lunge'], restrictionTags: [], adviceUnmapped: false, description: '', professionalAdvice: null }],
  });
  assert.equal(profile.planType, 'upper_lower', 'the fixture variant has lower-body days');
  const input = buildGeneratorInput({ profile, asOf: '2026-12-03', resolution: availableResolution(), history: null, versions: {} });
  const plan = generatePlan(input, DB, rules, TAXONOMY);
  assert.equal(plan.status, 'ok', JSON.stringify(plan.findings));
  const chosen = plan.sessions.flatMap((s) => s.exercises.map((x) => DB.entries.get(x.entryId)));
  const kneeDominant = chosen.filter((e) => KNEE_DOMINANT.has(e.movementPattern));
  // No squat, lunge, split squat, step-up or wall sit: each takes the loaded knee to about parallel.
  assert.deepEqual(kneeDominant.filter((e) => !e.tags.includes(OPEN_CHAIN)).map((e) => e.id), []);
  assert.deepEqual(chosen.filter((e) => e.tags.includes('deep_knee_flexion') || e.tags.includes('lunge')).map((e) => e.id), []);
  // The knee-friendly choice: open-chain extensions train the quads, at least to the weekly floor.
  assert.ok(kneeDominant.length > 0 && kneeDominant.every((e) => e.muscles.primary.includes('quads')), kneeDominant.map((e) => e.id).join(', '));
  const quads = plan.weekly.muscles.quads;
  assert.ok(quads.sets >= quads.floor, `quads: ${quads.sets} weekly sets, floor ${quads.floor}`);
});
