// Unit tests for engine/plan/validate.mjs, the plan validator (DESIGN.md 4.12, section 9 checks C1 to C27, 13.2;
// BRIEF §11 "Plan validator"; D-018). Expected values come from the design and from hand calculation with its formulas
// (node as a calculator), never from running the validator.
//
// Readings of points the design leaves open (each is listed in the package report):
// - The plan argument is a Prescription ({sessions, tracks, overlays, planState}); ctx.phrasebook is null for an English
//   plan (plan.versions.phrasebook); ctx.taxonomy is data/taxonomy.json as loadTaxonomy returns it; ctx.db is the
//   in-memory Database of DESIGN.md section 4; ctx.retiredCount counts the other routines already in the account (C20).
// - Section 9 names no finding codes for its block checks, so a block is recognised by its severity and by the session,
//   slot, entry or template its scope or params name. Decision codes and scopes are exactly the ones section 9 names.
// - ValidationResult.blocking holds one string per unaccepted block or decision finding, containing its code.
// - C14 with carried-over HOW and SWAP lines: each case is built so that both readings of 10.6 (the validator re-runs
//   the triggers and renders the line again, or it rejects a carried line whose recorded inputs are no longer safe)
//   give the same verdict: wherever a fresh render would be needed, the entry's database text makes it too long.
// - A slot outside the database (8.11) is checked against ctx.catalog (the synced catalog, 6d catalog.json) and
//   ctx.links (the user's links with their anatomy overrides, [TAX 4.3]), which 4.12's context does not list. Its
//   must-exclude and ban check "by template" finds the template id in those lists (the profile schema allows entry ids
//   only). It has no setup class, so its fixtures fit the cap with any transition time.
// - A duration or carry track prescribes rx.durationSec or rx.distanceM, whole seconds or metres per set ([PRO 2.10,
//   2.23]), with no rep range in base or rx; it keeps an effort record, which no carry check reads. C5 times such sets
//   on their base, which progression never moves (8.3; section 9 "time on base ranges"): G5's 30-45 s for a trunk
//   duration and, for a carry, half the entry's cap on progression.carry's step ([GEN 2.7], [PRO 2.23]).
// - COVERAGE_GAP names its pair in session order; the pair of a one-session plan is that session alone ([A]).
// - DESIGN.md 6b keys that the rules fixture lacks (superset.excludedMainClasses, time.carrySecPerMetre) enter a test as
//   overrides with 6b values; superset.beginnerCompoundPairs is set by every test that depends on it (the fixture holds
//   push_pull_only, 6b's default is push_pull_stable_only).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { canonicalJson, contentHash } from '../../engine/util/canonical.mjs';
import { loadTaxonomy } from '../../engine/db/load.mjs';
import * as validator from '../../engine/plan/validate.mjs';

const { validatePlan, inputsHash, stampFor, stampMatches } = validator;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const RULES_FILE = JSON.parse(
  readFileSync(path.join(REPO_ROOT, 'test', 'fixtures', 'engine', 'rules-defaults.json'), 'utf8'),
);
const TAXONOMY = loadTaxonomy({ root: REPO_ROOT });
const MAJORS = TAXONOMY.muscles.filter((m) => m.role === 'major').map((m) => m.id);
const NEGLECTED_GROUPS = TAXONOMY.neglectedGroups.map((g) => g.id);
const DAY = '2026-11-24';
const KIND_LABEL = { FB: 'Full Body', U: 'Upper', L: 'Lower', PUSH: 'Push', PULL: 'Pull', LEGS: 'Legs' };
const SLICES = ['push-horizontal', 'push-vertical', 'pull-horizontal', 'pull-vertical', 'knee', 'hip', 'arms', 'trunk-calves-neck'];
const STAMP_FIELDS = ['databaseVersion', 'inputsSha256', 'planSha256', 'rulesVersion', 'validatorVersion'];

// ---------------------------------------------------------------------------------------------------------------
// Rules: the 6b defaults of test/fixtures/engine/rules-defaults.json, shaped like loadRules' object (version, hash of
// the file content, get, meta); an override changes the hash as an edited rules file would.

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

const RULES_6B_ONLY = new Set(['superset.excludedMainClasses', 'time.carrySecPerMetre']);

function makeRules(overrides = {}) {
  const raw = structuredClone(RULES_FILE);
  for (const [key, value] of Object.entries(overrides)) {
    if (!Object.hasOwn(raw.parameters, key)) {
      if (!RULES_6B_ONLY.has(key)) throw new Error(`test rules override names an unknown key: ${key}`);
      raw.parameters[key] = { value: null, rationale: 'Test: a DESIGN.md 6b key the fixture predates.' };
    }
    raw.parameters[key].value = structuredClone(value);
  }
  const hash = contentHash(raw);
  deepFreeze(raw);
  const record = (key) => {
    if (!Object.hasOwn(raw.parameters, key)) throw new RangeError(`${JSON.stringify(key)} is not a rules key of DESIGN.md 6b.`);
    return raw.parameters[key];
  };
  return Object.freeze({ version: raw.rulesVersion, hash, get: (key) => record(key).value, meta: (key) => record(key) });
}

// ---------------------------------------------------------------------------------------------------------------
// Load grids in C (hundredths of the display unit), from rules startingLoad.defaultGrids [STR 3.1].

const BAR = { kind: 'linear', unit: 'kg', base: 2000, step: 250, max: null };
const STACK = { kind: 'linear', unit: 'kg', base: 500, step: 500, max: null };
const DUMBBELLS = { kind: 'list', unit: 'kg', loads: Array.from({ length: 20 }, (_, i) => 250 * (i + 1)) };
const BAR_LB = { kind: 'linear', unit: 'lb', base: 4500, step: 500, max: null };

// ---------------------------------------------------------------------------------------------------------------
// Toy exercise database (DESIGN.md 6a fields). Every major muscle but triceps, calves and abs has a pool entry that
// lists it as primary, so only those three can be excused by the pool (C7); the TEST_ONLY_ENTRIES are added by the
// tests that need them.

const ZERO_JOINTS = { shoulder: 0, elbow: 0, wrist: 0, neck: 0, lower_back: 0, hip: 0, knee: 0, ankle: 0 };
const SOURCE = 'SRC-toy-2026#1';
const LOAD_CLASS = { barbell: 'barbell', dumbbell: 'dumbbell', cable: 'machine', machine: 'machine', bodyweight: 'none', plate: 'plate_held' };
const STEP = { barbell: [2.5, 5], dumbbell: [2.5, 5], machine: [5, 10], none: [null, null], plate_held: [1.25, 2.5] };
const HEVY_EQUIPMENT = { barbell: 'barbell', dumbbell: 'dumbbell', cable: 'machine', machine: 'machine', bodyweight: 'none', plate: 'plate' };
const LONG_TITLE = 'Floor Press With Paused Reps And A Long Descriptive Title '.repeat(6).trim();

const ENTRY_SPECS = [
  {
    id: 'back_squat', title: 'Squat (Barbell)', templateId: 'C0000001', pattern: 'squat', primary: ['quads'],
    secondary: ['glutes', 'adductors'], role: 'main', liftFamily: 'squat', cls: 'barbell', requires: [['barbell'], ['rack']],
    setup: 'high', skill: 'moderate', stability: 'medium', fatigue: 'medium',
    joints: { lower_back: 2, knee: 2, hip: 1, shoulder: 1, neck: 1, ankle: 1 }, tags: ['axial_load', 'deep_knee_flexion', 'bar_on_back'],
    cautions: [['squat_brace', 'lower_back', 'Brace before each rep.'], ['squat_knees', 'knee', 'Knees track over the toes.']],
    swaps: [['leg_press', 'same_stimulus_other_equipment', 'joint_friendlier'], ['goblet_squat', 'easier', 'joint_friendlier']],
    note: ['Bar on upper back, feet hip width', 'Sit down between the hips', 'Drive the floor away'],
  },
  {
    id: 'romanian_deadlift', title: 'Romanian Deadlift (Barbell)', templateId: 'C0000002', pattern: 'hinge', primary: ['hamstrings'],
    secondary: ['glutes', 'erectors'], role: 'main', liftFamily: 'deadlift', cls: 'barbell', requires: [['barbell']],
    setup: 'medium', skill: 'moderate', stability: 'medium', fatigue: 'medium', joints: { lower_back: 2, hip: 2, knee: 1 },
    tags: ['hinge', 'axial_load'],
    cautions: [['rdl_spine', 'lower_back', 'Keep the spine neutral.'], ['rdl_hips', 'hip', 'Hinge to a comfortable depth.']],
    swaps: [['hip_thrust', 'joint_friendlier', 'easier'], ['good_morning', 'harder']],
    note: ['Bar close, soft knees', 'Push the hips back', 'Stand tall at the top'],
  },
  {
    id: 'bench_press', title: 'Bench Press (Barbell)', templateId: 'C0000003', pattern: 'push_horizontal', primary: ['chest'],
    secondary: ['triceps', 'front_delts'], role: 'main', liftFamily: 'bench_press', cls: 'barbell',
    requires: [['barbell'], ['flat_bench'], ['rack']], setup: 'high', skill: 'moderate', stability: 'medium', fatigue: 'medium',
    joints: { shoulder: 2, elbow: 1, wrist: 1 }, tags: ['horizontal_press', 'deep_shoulder_extension'],
    cautions: [['moderate_grip_controlled_lowering', 'shoulder', 'Moderate grip, slow lowering.']],
    swaps: [['bench_press_dumbbell', 'same_stimulus_other_equipment', 'joint_friendlier'], ['chest_press_machine', 'joint_friendlier', 'easier']],
    note: ['Feet planted, shoulder blades pinched', 'Lower to mid-chest', 'Press up and slightly back'],
  },
  {
    id: 'seated_cable_row', title: 'Seated Cable Row (Cable)', templateId: 'C0000004', pattern: 'pull_horizontal',
    primary: ['upper_back', 'lats'], secondary: ['biceps', 'rear_delts'], liftFamily: 'row', cls: 'cable',
    requires: [['cable_station', 'pulldown_row_station']], setup: 'low', joints: { shoulder: 1, elbow: 1, lower_back: 1 },
    failureLowRisk: true, station: 'cable_station', swaps: [['dumbbell_row', 'same_stimulus_other_equipment', 'joint_friendlier']],
    note: ['Sit tall, chest up', 'Pull to the lower ribs', 'Pause, then reach forward'],
  },
  {
    id: 'lateral_raise', title: 'Lateral Raise (Dumbbell)', templateId: 'C0000005', pattern: 'shoulder_abduction',
    primary: ['side_delts'], cls: 'dumbbell', requires: [['dumbbells']], setup: 'low', joints: { shoulder: 1 }, tags: ['lateral_raise'],
    repsCap: 30, swaps: [['cable_lateral_raise', 'same_stimulus_other_equipment', 'joint_friendlier']],
    note: ['Stand tall, slight lean', 'Lead with the elbows', 'Stop at shoulder height'],
  },
  {
    id: 'leg_press', title: 'Leg Press (Machine)', templateId: 'C0000006', pattern: 'squat', primary: ['quads'], secondary: ['glutes'],
    cls: 'machine', requires: [['leg_press']], setup: 'medium', fatigue: 'medium', joints: { knee: 2, hip: 1, lower_back: 1 },
    tags: ['deep_knee_flexion'], cautions: [['lp_depth', 'knee', 'Lower to a comfortable depth.']], failureLowRisk: true,
    station: 'leg_press', swaps: [['goblet_squat', 'same_stimulus_other_equipment', 'joint_friendlier'], ['back_squat', 'harder']],
    note: ['Feet mid-platform, back flat', 'Lower under control', 'Press through the heels'],
  },
  {
    id: 'good_morning', title: 'Good Morning (Barbell)', templateId: 'C0000007', pattern: 'hinge', primary: ['hamstrings'],
    secondary: ['glutes', 'erectors'], cls: 'barbell', requires: [['barbell'], ['rack']], setup: 'medium', skill: 'moderate',
    stability: 'medium', fatigue: 'medium', joints: { lower_back: 2, hip: 2, knee: 1, neck: 1 }, tags: ['hinge', 'axial_load', 'bar_on_back'],
    cautions: [['gm_spine', 'lower_back', 'Keep the spine neutral.'], ['gm_hips', 'hip', 'Hinge to a comfortable depth.']],
    swaps: [['hip_thrust', 'joint_friendlier', 'easier']],
    note: ['Bar on upper back, soft knees', 'Hinge at the hips', 'Keep the back flat'],
  },
  {
    id: 'incline_press', title: 'Incline Bench Press (Dumbbell)', templateId: 'C0000008', pattern: 'push_horizontal',
    primary: ['chest'], secondary: ['front_delts', 'triceps'], cls: 'dumbbell', requires: [['dumbbells'], ['adjustable_bench']],
    setup: 'medium', skill: 'moderate', stability: 'medium', fatigue: 'medium', joints: { shoulder: 2, elbow: 1, wrist: 1 },
    tags: ['horizontal_press'], cautions: [['incline_grip', 'shoulder', 'Elbows in, slow lowering.']],
    swaps: [['chest_press_machine', 'same_stimulus_other_equipment', 'joint_friendlier']],
    note: ['Bench at 30 degrees, feet down', 'Lower to the upper chest', 'Press up over the eyes'],
  },
  {
    id: 'lat_pulldown', title: 'Lat Pulldown (Cable)', templateId: 'C0000009', pattern: 'pull_vertical',
    primary: ['lats', 'upper_back'], secondary: ['biceps'], liftFamily: 'pull_up', cls: 'cable',
    requires: [['pulldown_row_station', 'cable_station']], setup: 'low', joints: { shoulder: 1, elbow: 1 }, failureLowRisk: true,
    station: 'cable_station', swaps: [['pull_up', 'harder'], ['dumbbell_row', 'same_stimulus_other_equipment']],
    note: ['Thighs under the pads', 'Pull to the upper chest', 'Control the way up'],
  },
  {
    id: 'dumbbell_curl', title: 'Bicep Curl (Dumbbell)', templateId: 'C000000A', pattern: 'elbow_flexion', primary: ['biceps'],
    secondary: ['forearms'], cls: 'dumbbell', requires: [['dumbbells']], setup: 'low', joints: { elbow: 1, wrist: 1 },
    tags: ['elbow_flexion_loaded'], repsCap: 30, failureLowRisk: true, swaps: [['hammer_curl', 'joint_friendlier']],
    note: ['Stand tall, elbows at sides', 'Curl without swinging', 'Lower slowly'],
  },
  {
    id: 'goblet_squat', title: 'Goblet Squat', templateId: 'C0000011', pattern: 'squat', primary: ['quads'], secondary: ['glutes'],
    cls: 'dumbbell', requires: [['dumbbells']], setup: 'low', joints: { knee: 1, lower_back: 1, hip: 1 }, tags: ['deep_knee_flexion'],
    swaps: [['leg_press', 'harder']], note: ['Hold the bell at the chest', 'Sit between the heels', 'Stand up tall'],
  },
  {
    id: 'hip_thrust', title: 'Hip Thrust (Barbell)', templateId: 'C0000012', pattern: 'bridge', primary: ['glutes'],
    secondary: ['hamstrings'], liftFamily: 'hip_thrust', cls: 'barbell', requires: [['barbell'], ['flat_bench']], setup: 'medium',
    fatigue: 'medium', joints: { hip: 1, lower_back: 1 }, tags: ['hip_thrust'], swaps: [['glute_bridge', 'easier', 'joint_friendlier']],
    note: ['Upper back on the bench', 'Drive through the heels', 'Squeeze at the top'],
  },
  {
    id: 'bench_press_dumbbell', title: 'Bench Press (Dumbbell)', templateId: 'C0000013', pattern: 'push_horizontal',
    primary: ['chest'], secondary: ['triceps', 'front_delts'], cls: 'dumbbell', requires: [['dumbbells'], ['flat_bench']],
    setup: 'medium', skill: 'moderate', stability: 'medium', fatigue: 'medium', joints: { shoulder: 1, elbow: 1, wrist: 1 },
    tags: ['horizontal_press'], swaps: [['chest_press_machine', 'joint_friendlier']],
    note: ['Feet planted, back set', 'Lower to the chest', 'Press up together'],
  },
  {
    id: 'chest_press_machine', title: 'Chest Press (Machine)', templateId: 'C0000014', pattern: 'push_horizontal',
    primary: ['chest'], secondary: ['triceps', 'front_delts'], cls: 'machine', requires: [['chest_press_machine']], setup: 'low',
    joints: { shoulder: 1, elbow: 1 }, tags: ['horizontal_press'], failureLowRisk: true, station: 'chest_press_machine',
    swaps: [['bench_press_dumbbell', 'same_stimulus_other_equipment']],
    note: ['Handles at mid-chest', 'Press out smoothly', 'Control the return'],
  },
  {
    id: 'dumbbell_row', title: 'Dumbbell Row', templateId: 'C0000015', pattern: 'pull_horizontal', primary: ['upper_back', 'lats'],
    secondary: ['biceps', 'rear_delts'], cls: 'dumbbell', requires: [['dumbbells'], ['flat_bench']], setup: 'low',
    joints: { shoulder: 1, elbow: 1, lower_back: 1 }, swaps: [['seated_cable_row', 'same_stimulus_other_equipment']],
    note: ['Hand and knee on the bench', 'Pull to the hip', 'Lower to a full stretch'],
  },
  {
    id: 'reverse_fly', title: 'Rear Delt Reverse Fly (Dumbbell)', templateId: 'C0000016', pattern: 'shoulder_horizontal_abduction',
    primary: ['rear_delts'], secondary: ['upper_back'], cls: 'dumbbell', requires: [['dumbbells']], setup: 'low',
    joints: { shoulder: 1 }, repsCap: 30, swaps: [['dumbbell_row', 'harder']],
    note: ['Hinge forward, arms hanging', 'Lead with the elbows', 'Squeeze the upper back'],
  },
  {
    id: 'pull_up', title: 'Pull Up', templateId: 'C0000017', type: 'reps_only', pattern: 'pull_vertical', primary: ['lats'],
    secondary: ['upper_back', 'biceps'], liftFamily: 'pull_up', cls: 'bodyweight', requires: [['pull_up_bar']], setup: 'low',
    skill: 'moderate', stability: 'medium', fatigue: 'medium', joints: { shoulder: 2, elbow: 1 }, tags: ['hanging'],
    cautions: [['pullup_range', 'shoulder', 'Stop short of a full hang.']], swaps: [['lat_pulldown', 'easier', 'joint_friendlier']],
    note: ['Hang with straight arms', 'Pull the chest to the bar', 'Lower all the way'],
  },
  {
    id: 'hammer_curl', title: 'Hammer Curl (Dumbbell)', templateId: 'C0000018', pattern: 'elbow_flexion', primary: ['biceps'],
    secondary: ['forearms'], cls: 'dumbbell', requires: [['dumbbells']], setup: 'low', joints: { elbow: 1, wrist: 1 },
    repsCap: 30, failureLowRisk: true, swaps: [['dumbbell_curl', 'joint_friendlier']],
    note: ['Stand tall, thumbs up', 'Curl to the shoulder', 'Lower slowly'],
  },
  {
    id: 'cable_lateral_raise', title: 'Lateral Raise (Cable)', templateId: 'C0000019', pattern: 'shoulder_abduction',
    primary: ['side_delts'], cls: 'cable', requires: [['cable_station']], setup: 'low', joints: { shoulder: 1 }, repsCap: 30,
    station: 'cable_station', swaps: [['lateral_raise', 'same_stimulus_other_equipment']],
    note: ['Side to the cable stack', 'Raise to shoulder height', 'Lower slowly'],
  },
  {
    id: 'calf_raise', title: 'Standing Calf Raise (Machine)', templateId: 'C000001A', pattern: 'plantar_flexion', primary: ['calves'],
    cls: 'machine', requires: [['calf_raise_standing_machine']], setup: 'low', joints: { ankle: 1 }, tags: ['calf_raise'],
    repsCap: 30, failureLowRisk: true, station: 'calf_raise_standing_machine', swaps: [['leg_press', 'easier']],
    note: ['Balls of the feet on the step', 'Rise as high as you can', 'Pause at the bottom'],
  },
  {
    id: 'split_squat', title: 'Bulgarian Split Squat (Dumbbell)', templateId: 'C000001B', pattern: 'single_leg',
    primary: ['quads', 'glutes'], secondary: ['adductors'], unilateral: true, cls: 'dumbbell', requires: [['dumbbells'], ['flat_bench']],
    setup: 'medium', skill: 'moderate', stability: 'low', fatigue: 'medium', joints: { knee: 2, hip: 1, ankle: 1 },
    tags: ['lunge', 'deep_knee_flexion'], cautions: [['split_knee', 'knee', 'Front knee over the foot.']],
    swaps: [['goblet_squat', 'easier', 'joint_friendlier']],
    note: ['Rear foot on the bench', 'Drop the back knee', 'Drive through the front foot'],
  },
  {
    id: 'glute_bridge', title: 'Glute Bridge (Barbell)', templateId: 'C000001C', pattern: 'bridge', primary: ['glutes'],
    cls: 'barbell', requires: [['barbell'], ['floor']], setup: 'medium', joints: { hip: 1, lower_back: 1 }, tags: ['hip_thrust'],
    swaps: [['hip_thrust', 'harder']], note: ['Back flat on the floor', 'Drive through the heels', 'Squeeze at the top'],
  },
  {
    id: 'barbell_shrug', title: 'Shrug (Barbell)', templateId: 'C000001D', pattern: 'scapular_elevation', primary: ['traps'],
    cls: 'barbell', requires: [['barbell']], setup: 'low', joints: { neck: 1 }, repsCap: 30, swaps: [['dumbbell_row', 'easier']],
    note: ['Stand tall, bar at the thighs', 'Shrug straight up', 'Pause at the top'],
  },
  {
    id: 'neck_curl', title: 'Neck Curl (Plate)', templateId: 'C000001E', pattern: 'neck', primary: ['neck'], cls: 'plate',
    requires: [['weight_plates']], setup: 'low', joints: { neck: 1 }, repsCap: 30, swaps: [['barbell_shrug', 'easier']],
    note: ['Lie on a bench, plate on head', 'Nod the chin down', 'Lower slowly'],
  },
  {
    id: 'triceps_pushdown', title: 'Triceps Pushdown (Cable)', templateId: 'C000001F', pattern: 'elbow_extension',
    primary: ['triceps'], cls: 'cable', requires: [['cable_station']], setup: 'low', joints: { elbow: 1 },
    tags: ['elbow_extension_loaded'], repsCap: 30, station: 'cable_station', swaps: [['dumbbell_curl', 'easier']],
    note: ['Elbows pinned at the sides', 'Push down to straight arms', 'Control the way up'],
  },
  {
    id: 'long_title_press', title: LONG_TITLE, templateId: 'C0000020', pattern: 'push_horizontal', primary: ['chest'],
    secondary: ['triceps'], cls: 'dumbbell', requires: [['dumbbells']], setup: 'low', joints: { shoulder: 1, elbow: 1 },
    swaps: [['bench_press_dumbbell', 'harder']], note: ['Lie on the floor, knees bent', 'Lower to the floor', 'Press up'],
  },
  {
    id: 'plank', title: 'Plank', templateId: 'C0000021', type: 'duration', pattern: 'trunk_bracing', primary: ['abs'],
    cls: 'bodyweight', requires: [['floor']], setup: 'low', joints: { shoulder: 1, lower_back: 1 }, durationKind: 'hold',
    durationCapSec: 180, progression: 'duration', swaps: [['glute_bridge', 'easier']],
    note: ['Forearms under the shoulders', 'Squeeze glutes and abs', 'Breathe behind the brace'],
  },
  {
    id: 'suitcase_hold', title: 'Suitcase Hold (Dumbbell)', templateId: 'C0000022', type: 'weight_duration', pattern: 'carry',
    primary: ['forearms'], cls: 'dumbbell', requires: [['dumbbells']], setup: 'low', joints: { wrist: 1, shoulder: 1 },
    durationCapSec: 120, progression: 'carry', swaps: [['barbell_shrug', 'easier']],
    note: ['Bell at the side, stand tall', 'Stay level, do not lean', 'Grip hard and breathe'],
  },
  {
    id: 'farmers_walk', title: 'Farmers Walk', templateId: 'C0000023', type: 'short_distance_weight', pattern: 'carry',
    primary: ['forearms', 'traps'], cls: 'dumbbell', requires: [['dumbbells']], setup: 'low',
    joints: { wrist: 1, shoulder: 1, lower_back: 1 }, distanceCapM: 120, progression: 'carry', swaps: [['barbell_shrug', 'easier']],
    note: ['Bells at the sides, stand tall', 'Short quick steps', 'Grip hard, shoulders down'],
  },
  {
    id: 'straight_arm_pulldown', title: 'Straight Arm Pulldown (Cable)', templateId: 'C0000024', pattern: 'shoulder_extension',
    primary: ['lats'], cls: 'cable', requires: [['cable_station']], setup: 'low', joints: { shoulder: 1, elbow: 1 },
    station: 'cable_station', swaps: [['lat_pulldown', 'harder']],
    note: ['Arms long, slight hinge', 'Sweep the bar to the thighs', 'Control the way up'],
  },
];

const TEST_ONLY_ENTRIES = new Set(['triceps_pushdown', 'long_title_press', 'plank', 'suitcase_hold', 'farmers_walk', 'straight_arm_pulldown']);

function caution([id, region, noteText]) {
  return {
    id, region, complaint: 'discomfort around the joint', modify: 'Shorten the range.', avoid: 'Grinding reps.',
    why: 'Less load on the joint.', noteText, confidence: 'low', sources: [SOURCE], attributions: [], basis: 'general_practice',
    dissent: null,
  };
}

function rating(tier) {
  return { tier, rationale: 'Toy rating for the validator tests.', confidence: 'moderate', sources: [SOURCE], attributions: [], basis: 'general_practice', dissent: null };
}

function makeEntry(x) {
  const type = x.type ?? 'weight_reps';
  const loadClass = type === 'reps_only' ? 'none' : LOAD_CLASS[x.cls];
  const [kg, lb] = STEP[loadClass];
  return {
    id: x.id, name: x.title, status: 'active',
    hevy: {
      status: 'resolved', templateId: x.templateId, title: x.title, type, verifiedAt: '2026-11-20',
      snapshot: { equipment: HEVY_EQUIPMENT[x.cls], primary: x.primary[0], secondary: [] }, aliases: [], reviewOk: [],
    },
    muscles: { primary: [...x.primary], secondary: [...(x.secondary ?? [])], emphasis: [] },
    movementPattern: x.pattern, unilateral: x.unilateral ?? false, liftFamily: x.liftFamily ?? null, role: x.role ?? 'accessory',
    assistance: [], longLength: { value: 'partial', note: 'Toy entry.', sources: [SOURCE], confidence: 'low' },
    equipment: { class: x.cls, requires: structuredClone(x.requires), loadClass: null }, implements: 1,
    bodyweightFraction: type === 'reps_only' ? 0.95 : null, loadModel: 'standard', durationKind: x.durationKind ?? null,
    setup: x.setup, skill: x.skill ?? 'low', stability: x.stability ?? 'high', fatigue: x.fatigue ?? 'low',
    smallestStep: { kg, lb, basis: 'the default step of the load class' },
    failure: { lowRisk: x.failureLowRisk ?? false, note: 'Toy failure note.' },
    portable: x.cls === 'dumbbell' || x.cls === 'bodyweight', station: x.station ?? null, repsCap: x.repsCap ?? 15,
    durationCapSec: x.durationCapSec ?? null, distanceCapM: x.distanceCapM ?? null, adjustments: [],
    tiers: { hypertrophy: rating('upper'), strength: rating('middle') },
    joints: { ...ZERO_JOINTS, ...(x.joints ?? {}) }, tags: [...(x.tags ?? [])], cautions: (x.cautions ?? []).map(caution),
    swaps: x.swaps.map(([entryId, ...reasons]) => ({ entryId, reasons })), proxies: [],
    coaching: {
      setup: `${x.note[0]}.`, cues: [x.note[1], x.note[2]], rom: 'Full range you control.', commonError: 'Rushing the reps.',
      progression: x.progression ?? 'double',
      defaults: { hypertrophy: { repRange: [8, 12], rir: [1, 2], restSec: 120 }, strength: { repRange: [4, 6], rir: [1, 2], restSec: 180 } },
      rangeAlternatives: [],
    },
    note: { setup: x.note[0], cues: [x.note[1], x.note[2]] },
  };
}

const SPEC_BY_ID = Object.fromEntries(ENTRY_SPECS.map((x) => [x.id, x]));
const ENTRY_BY_ID = Object.fromEntries(ENTRY_SPECS.map((x) => [x.id, makeEntry(x)]));

// ---------------------------------------------------------------------------------------------------------------
// Tracks and slots (DESIGN.md 6c, [PRO 4.1]).

const TRACK_SPECS = {
  back_squat: { grid: BAR, load: 10000, sets: 5, range: [6, 10], target: 8 },
  romanian_deadlift: { grid: BAR, load: 8000, sets: 5, range: [6, 10], target: 8 },
  bench_press: { grid: BAR, load: 6000, sets: 5, range: [8, 12], target: 10 },
  seated_cable_row: { grid: STACK, load: 6000, sets: 5, range: [6, 10], target: 8 },
  lateral_raise: { grid: DUMBBELLS, load: 1000, sets: 3, range: [10, 20], target: 14 },
  leg_press: { grid: STACK, load: 12000, sets: 5, range: [6, 10], target: 8 },
  good_morning: { grid: BAR, load: 6000, sets: 5, range: [6, 10], target: 8 },
  incline_press: { grid: DUMBBELLS, load: 2500, sets: 5, range: [6, 10], target: 8 },
  lat_pulldown: { grid: STACK, load: 6000, sets: 5, range: [6, 10], target: 8 },
  dumbbell_curl: { grid: DUMBBELLS, load: 1250, sets: 3, range: [10, 15], target: 12 },
  calf_raise: { grid: STACK, load: 6000, sets: 3, range: [10, 20], target: 12 },
  hip_thrust: { grid: BAR, load: 8000, sets: 3, range: [6, 10], target: 8 },
  glute_bridge: { grid: BAR, load: 6000, sets: 5, range: [6, 10], target: 8 },
  chest_press_machine: { grid: STACK, load: 5000, sets: 2, range: [8, 12], target: 10 },
  hammer_curl: { grid: DUMBBELLS, load: 1250, sets: 3, range: [10, 15], target: 12 },
  cable_lateral_raise: { grid: STACK, load: 2500, sets: 3, range: [10, 20], target: 12 },
  reverse_fly: { grid: DUMBBELLS, load: 750, sets: 3, range: [10, 20], target: 12 },
  barbell_shrug: { grid: BAR, load: 6000, sets: 3, range: [10, 15], target: 12 },
};

// C18 limit of a rep class (6a): 30 for an isolation or trunk pattern whose primaries are all small, else 15.
function repLimit(pattern, primary) {
  const kind = TAXONOMY.pattern(pattern).kind;
  if (kind !== 'isolation' && kind !== 'trunk') return 15;
  return primary.every((m) => TAXONOMY.muscle(m).volumeTier === 'small') ? 30 : 15;
}

const repClassLimit = (entryId) => repLimit(ENTRY_BY_ID[entryId].movementPattern, ENTRY_BY_ID[entryId].muscles.primary);

function harderLoad(grid, load) {
  if (grid.kind === 'linear') {
    const next = load + grid.step;
    return grid.max !== null && grid.max !== undefined && next > grid.max ? null : next;
  }
  const i = grid.loads.indexOf(load);
  return i >= 0 && i + 1 < grid.loads.length ? grid.loads[i + 1] : null;
}

// [PRO 2.2] top(L) of a double track on a weight_reps entry: need = ceil((harder x (30 + lo + r) - L x (30 + r)) / L).
function topOfRange({ load, range: [lo, hi], rirMin, grid, cap }) {
  if (load === null) return hi;
  const harder = harderLoad(grid, load);
  if (harder === null) return cap;
  const need = Math.ceil((harder * (30 + lo + rirMin) - load * (30 + rirMin)) / load);
  return need > cap ? cap : Math.max(hi, need);
}

function refreshTop(track) {
  if (track.method !== 'double') return;
  const cap = Math.min(track.repsCap, repClassLimit(track.entryId));
  const top = topOfRange({ load: track.rx.load, range: track.base.repRange, rirMin: track.rx.effort.rirMin, grid: track.grid, cap });
  track.rx.repRange = [track.base.repRange[0], top];
}

const trackIdOf = (entryId) => `tr-${ENTRY_BY_ID[entryId].hevy.templateId}-1`;

function trackShell(fields) {
  return {
    confidence: 'high', state: 'PROGRESSING', stateSince: 1, ceiling: null, reentryAt: null,
    counters: {
      belowStreak: 0, lighterStreak: 0, failStreak: 0, resets: 0, noProgress: 0, noProgressSince: null, placeholderStreak: 0,
      skipStreak: 0, calibrationRuns: 0, loadDowns: [],
    },
    blockBest: null, e1rmRecent: [], lastAnchor: null, lastExposureAt: null, pending: null, snooze: null, remediesTried: [],
    ...fields,
  };
}

function makeTrack(entryId, slots, spec = TRACK_SPECS[entryId]) {
  const e = ENTRY_BY_ID[entryId];
  const track = trackShell({
    trackId: trackIdOf(entryId), slots: [...slots], entryId, templateId: e.hevy.templateId, templateType: e.hevy.type,
    unit: spec.grid.unit, method: 'double', role: e.role, unilateral: e.unilateral,
    base: { sets: spec.sets, repRange: [...spec.range], effort: { rirMin: 1, rirMax: 2 } },
    rx: { load: spec.load, sets: spec.sets, repRange: [...spec.range], target: spec.target, effort: { rirMin: 1, rirMax: 2 }, topSet: null, backoff: null },
    grid: structuredClone(spec.grid), repsCap: e.repsCap,
  });
  refreshTop(track);
  return track;
}

// A duration or carry track ([PRO 2.10, 2.23]): whole seconds or metres per set, no reps.
function timedTrack(entryId, slots, { method, sets = 3, durationSec = null, distanceM = null, load = null, grid = null }) {
  const e = ENTRY_BY_ID[entryId];
  const rx = { load, sets, repRange: null, target: null, effort: { rirMin: 1, rirMax: 2 }, topSet: null, backoff: null };
  if (durationSec !== null) rx.durationSec = durationSec;
  if (distanceM !== null) rx.distanceM = distanceM;
  return trackShell({
    trackId: trackIdOf(entryId), slots: [...slots], entryId, templateId: e.hevy.templateId, templateType: e.hevy.type,
    unit: grid?.unit ?? 'kg', method, role: e.role, unilateral: e.unilateral,
    base: { sets, repRange: null, effort: { rirMin: 1, rirMax: 2 } }, rx, grid: grid === null ? null : structuredClone(grid),
    repsCap: e.repsCap,
  });
}

function makeSlot(key, entryId, rest, origin = { slotType: 'volume' }) {
  const e = ENTRY_BY_ID[entryId];
  return {
    key, entryId, templateId: e.hevy.templateId, templateType: e.hevy.type, trackId: trackIdOf(entryId), managed: true,
    noteMode: 'generated', origin, scheme: 'double', warmups: [], restSeconds: rest, restSource: 'plan', supersetGroup: null,
    cautionIds: [], extraRir: 0, alternatives: [], because: 'tier', clearedRegions: [],
  };
}

// sessions: [{key, kind, slots: [[slotKey, entryId, restSeconds, origin]]}]; slots of one entry share its track.
function buildPlan(sessions, specs = {}) {
  const tracks = {};
  const out = sessions.map((s) => ({
    key: s.key, title: `${s.key} - ${KIND_LABEL[s.kind]}`, kind: s.kind, status: 'active', agreedCount: s.slots.length,
    userRoutineLines: [],
    slots: s.slots.map(([key, entryId, rest, origin]) => {
      const id = trackIdOf(entryId);
      if (tracks[id]) tracks[id].slots.push(key);
      else tracks[id] = makeTrack(entryId, [key], specs[entryId] ?? TRACK_SPECS[entryId]);
      return makeSlot(key, entryId, rest, origin);
    }),
  }));
  return { sessions: out, tracks, overlays: {}, planState: { state: 'ACTIVE', lastEasyWeekEnd: null, lastVolumeChange: null, overlayHistory: [] } };
}

const anchor = (a) => ({ slotType: 'anchor', anchor: a });
const rotation = (m) => ({ slotType: 'rotation', muscle: m });

// The base plan: an intermediate's two-day full-body plan, five exercises per session, 75-minute cap.
// Time [GEN 2.8]: A = 300 + squat 915 (120 + 5 x 39 + 4 x 150) + RDL 885 + bench 825 (120 + 5 x 45 + 4 x 120) + row 735
// + lateral raise 420 (60 + 3 x 60 + 2 x 90) = 4,080 s; B = 300 + 885 + 885 + 765 + 735 + curl 397.5 = 3,967.5 s; budget
// (75 - 4) x 60 = 4,260 s. Volume: quads, glutes, hamstrings, chest, upper back and lats each 10 sets a week (the
// intermediate floor, 20 half-sets), each trained in both sessions; push 10, pull 10, knee 10, hip 10; direct upper back
// and hamstrings 10. Side delts, triceps and biceps are excluded; rear delts, calves and trunk are opted out.
const BASE_SESSIONS = [
  {
    key: 'A', kind: 'FB',
    slots: [
      ['A0', 'back_squat', 150, anchor('knee')], ['A1', 'romanian_deadlift', 150, anchor('hip')],
      ['A2', 'bench_press', 120, anchor('push')], ['A3', 'seated_cable_row', 120, anchor('pull')],
      ['A4', 'lateral_raise', 90, rotation('side_delts')],
    ],
  },
  {
    key: 'B', kind: 'FB',
    slots: [
      ['B0', 'leg_press', 150, anchor('knee')], ['B1', 'good_morning', 150, anchor('hip')],
      ['B2', 'incline_press', 120, anchor('push')], ['B3', 'lat_pulldown', 120, anchor('pull')],
      ['B4', 'dumbbell_curl', 90, rotation('biceps')],
    ],
  },
];

function baseProfile() {
  return {
    schema: 'profile/1', planName: 'Full Body 2x', language: 'en', confirmedAt: DAY,
    experience: { stated: 'intermediate', confirmed: 'intermediate', returning: false },
    goals: ['mass'], schedule: { days: 2, reliable: true }, sessionCapMin: 75, exercisesPerSession: 5, focus: null, injuries: [],
    health: {
      screen: { heartCondition: false, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false },
      flag: false, clearance: 'not_needed',
    },
    population: { ageRange: '18_39', ageYears: 34 }, conservative: { value: false, reasons: [] },
    planType: 'full_body', customSessions: null,
    equipment: {
      location: 'commercial_gym', items: [], confirmed: [], exclude: [], grids: {}, dumbbellConvention: 'per_dumbbell',
      gymChanged: false,
    },
    units: { weight: 'kg', perEntry: {} }, bodyweight: { kg: 80, source: 'interview', date: '2026-11-20' },
    preferences: { loved: [], disliked: [], mustInclude: [], mustExclude: [], notes: '' },
    warmupSets: false, supersets: 'if_needed',
    optOuts: ['rear_delts', 'calves', 'trunk'], excludedMuscles: ['side_delts', 'triceps', 'biceps'],
    knownLifts: [], lifestyle: { sleepStress: null, physicalJob: null, cardio: null }, anythingElse: '',
    acceptedDecisions: [], overrides: { ban: [], pin: [], setsDelta: [], forcePair: [], forbidPair: [] },
    consents: { customExercises: [] },
  };
}

function baseFixture() {
  return {
    profile: baseProfile(),
    entries: ENTRY_SPECS.filter((x) => !TEST_ONLY_ENTRIES.has(x.id)).map(makeEntry),
    plan: buildPlan(BASE_SESSIONS),
    rules: {}, unavailable: {}, account: { isPro: true }, retiredCount: 0, mode: 'build', phrasebook: null,
  };
}

function makeDb(entries) {
  const sorted = [...entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const byTemplate = new Map();
  for (const e of sorted) if (!byTemplate.has(e.hevy.templateId)) byTemplate.set(e.hevy.templateId, e.id);
  return {
    version: '1.0.0', hash: contentHash(sorted), taxonomyVersion: TAXONOMY.taxonomyVersion,
    entries: new Map(sorted.map((e) => [e.id, e])), byTemplate, slices: [...SLICES],
  };
}

// [TAX 4.4] resolution: every entry available through its stored id unless `unavailable` gives a reason.
function makeResolution(db, unavailable) {
  const entries = {};
  const templateToEntry = {};
  for (const e of db.entries.values()) {
    const reason = unavailable[e.id] ?? null;
    entries[e.id] = reason === null
      ? { status: 'available', via: 'id', templateId: e.hevy.templateId, reason: null, titleDrift: null, candidates: [], keptBy: null }
      : { status: 'unavailable', via: null, templateId: null, reason, titleDrift: null, candidates: [], keptBy: null };
    if (reason === null) templateToEntry[e.hevy.templateId] = e.id;
  }
  return { taxonomyVersion: TAXONOMY.taxonomyVersion, dbVersion: db.version, catalogFetchedAt: '2026-11-24T08:00:00Z', entries, templateToEntry };
}

function ctxOf(fx) {
  const db = makeDb(fx.entries);
  const ctx = {
    profile: fx.profile, db, rules: makeRules(fx.rules), taxonomy: fx.taxonomy ?? TAXONOMY, resolution: makeResolution(db, fx.unavailable),
    account: fx.account, phrasebook: fx.phrasebook, retiredCount: fx.retiredCount, mode: fx.mode,
  };
  if (fx.pushed !== undefined) ctx.pushed = fx.pushed;
  if (fx.userOwned !== undefined) ctx.userOwned = fx.userOwned;
  if (fx.catalog !== undefined) ctx.catalog = fx.catalog;
  if (fx.links !== undefined) ctx.links = fx.links;
  return ctx;
}

const run = (fx) => validatePlan(fx.plan, ctxOf(fx));

// ---------------------------------------------------------------------------------------------------------------
// Fixture edits.

const allSlots = (fx) => fx.plan.sessions.flatMap((s) => s.slots);
const sessionOf = (fx, key) => fx.plan.sessions.find((s) => s.key === key);

function slotOf(fx, key) {
  const slot = allSlots(fx).find((s) => s.key === key);
  if (slot === undefined) throw new Error(`fixture has no slot ${key}`);
  return slot;
}

const trackOf = (fx, key) => fx.plan.tracks[slotOf(fx, key).trackId];

function entryOf(fx, id) {
  const entry = fx.entries.find((e) => e.id === id);
  if (entry === undefined) throw new Error(`fixture has no entry ${id}`);
  return entry;
}

const addEntry = (fx, id) => fx.entries.push(makeEntry(SPEC_BY_ID[id]));

function setEffort(fx, key, rirMin, rirMax) {
  const t = trackOf(fx, key);
  t.base.effort = { rirMin, rirMax };
  t.rx.effort = { rirMin, rirMax };
  refreshTop(t);
}

function setSets(fx, key, sets) {
  const t = trackOf(fx, key);
  t.base.sets = sets;
  t.rx.sets = sets;
}

function setRange(fx, key, lo, hi, target = lo) {
  const t = trackOf(fx, key);
  t.base.repRange = [lo, hi];
  t.rx.target = target;
  refreshTop(t);
}

function addSlot(fx, sessionKey, key, entryId, rest, origin = { slotType: 'volume' }) {
  const slot = makeSlot(key, entryId, rest, origin);
  sessionOf(fx, sessionKey).slots.push(slot);
  const track = fx.plan.tracks[slot.trackId];
  if (track) track.slots.push(key);
  else fx.plan.tracks[slot.trackId] = makeTrack(entryId, [key]);
  return slot;
}

function removeSlot(fx, key) {
  const slot = slotOf(fx, key);
  for (const s of fx.plan.sessions) s.slots = s.slots.filter((x) => x.key !== key);
  const track = fx.plan.tracks[slot.trackId];
  track.slots = track.slots.filter((k) => k !== key);
  if (track.slots.length === 0) delete fx.plan.tracks[slot.trackId];
}

function accept(fx, code, scope, extra = {}) {
  fx.profile.acceptedDecisions.push({ code, scope, choice: 'accept', at: DAY, ...extra });
  return fx;
}

const capOverride = (fx, minutes) => accept(fx, 'CAP_OVERRIDE', {}, { value: minutes });

function asLevel(fx, level) {
  fx.profile.experience = { stated: level, confirmed: level, returning: false };
  return fx;
}

function asReturning(fx) {
  fx.profile.experience = { stated: 'returning', confirmed: 'intermediate', returning: true };
  fx.profile.conservative = { value: true, reasons: ['returning'] };
  return fx;
}

// Health flag (8.12): any screen answer true; conservative reason health_flag (medical: beginner band, floors x 0.75);
// clearance recommended; C3 needs every RIR lower bound at least 2.
function withHealthFlag(fx) {
  fx.profile.health = {
    screen: { heartCondition: true, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false },
    flag: true, clearance: 'recommended',
  };
  fx.profile.conservative = { value: true, reasons: ['health_flag'] };
  for (const s of allSlots(fx)) setEffort(fx, s.key, 2, 3);
  return fx;
}

function asMinor(fx) {
  fx.profile.population = { ageRange: 'under_18', ageYears: 16 };
  fx.profile.conservative = { value: true, reasons: ['minor'] };
  fx.profile.health.clearance = 'recommended';
  for (const s of allSlots(fx)) setEffort(fx, s.key, 2, 3);
  return fx;
}

const injury = (region, more = {}) => ({
  region, severity: 'moderate', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false, description: '',
  professionalAdvice: null, ...more,
});

// A moderate knee report (maximum stress 2): the squat and the leg press (knee 2) carry their first knee caution and
// one more rep in reserve (effort.injuryExtraRir); the RDL and good morning (knee 1) have no knee caution to carry.
function withKneeInjury(fx, more = {}) {
  fx.profile.injuries.push(injury('knee', { description: 'Twinges on stairs', ...more }));
  for (const [key, cautionId] of [['A0', 'squat_knees'], ['B0', 'lp_depth']]) {
    Object.assign(slotOf(fx, key), { cautionIds: [cautionId], extraRir: 1 });
    setEffort(fx, key, 2, 3);
  }
  return fx;
}

// A moderate shoulder report: bench and incline press (shoulder 2) carry their shoulder caution and one more RIR.
function withShoulderInjury(fx, aggravatingTags = []) {
  fx.profile.injuries.push(injury('shoulder', { aggravatingTags }));
  for (const [key, cautionId] of [['A2', 'moderate_grip_controlled_lowering'], ['B2', 'incline_grip']]) {
    Object.assign(slotOf(fx, key), { cautionIds: [cautionId], extraRir: 1 });
    setEffort(fx, key, 2, 3);
  }
  return fx;
}

function pairUp(fx, first, second, group = 0, roundRest = 90) {
  Object.assign(slotOf(fx, first), { supersetGroup: group, restSeconds: 0 });
  Object.assign(slotOf(fx, second), { supersetGroup: group, restSeconds: roundRest });
  return fx;
}

// Squat as top set plus back-off ([PRO 4.1]): one top set 3-5 and four back-off sets 5-6 at 9,000 bp (90 kg); five
// working sets, so quads keep 10 sets; time 120 + 27 + 4 x 31.5 + 4 x 180 = 993 s, A = 4,158 s.
function squatTopSet(fx, topRange = [3, 5]) {
  Object.assign(slotOf(fx, 'A0'), { scheme: 'top_backoff', restSeconds: 180 });
  const t = trackOf(fx, 'A0');
  t.method = 'top_backoff';
  t.base = { sets: 5, repRange: [...topRange], effort: { rirMin: 1, rirMax: 2 } };
  t.rx = {
    load: 10000, sets: 5, repRange: [...topRange], target: 4, effort: { rirMin: 1, rirMax: 2 },
    topSet: { repRange: [...topRange], target: 4 }, backoff: { sets: 4, repRange: [5, 6], bp: 9000, load: 9000 },
  };
  return fx;
}

// The upper/lower layout of the same exercises: A = 300 + 825 + 765 + 735 + 735 + 420 = 3,780 s; B = 300 + 915 + 885
// + 885 + 885 + calf raise 360 (60 + 3 x 60 + 2 x 60) = 4,230 s. Weekly volume and balance as the base plan; each
// checked muscle is trained in one session only.
function upperLowerPlan(kindA, kindB) {
  return buildPlan([
    {
      key: 'A', kind: kindA,
      slots: [
        ['A0', 'bench_press', 120, anchor('push')], ['A1', 'incline_press', 120, anchor('push')],
        ['A2', 'seated_cable_row', 120, anchor('pull')], ['A3', 'lat_pulldown', 120, anchor('pull')],
        ['A4', 'lateral_raise', 90, rotation('side_delts')],
      ],
    },
    {
      key: 'B', kind: kindB,
      slots: [
        ['B0', 'back_squat', 150, anchor('knee')], ['B1', 'leg_press', 150, anchor('knee')],
        ['B2', 'romanian_deadlift', 150, anchor('hip')], ['B3', 'good_morning', 150, anchor('hip')],
        ['B4', 'calf_raise', 60, rotation('calves')],
      ],
    },
  ]);
}

// Session B's curl (B4) replaced by a timed exercise on its own track. Time [GEN 2.8]: B without B4 is 300 + 885 + 885
// + 765 + 735 = 3,570 s; a 3-set plank or carry adds at most 60 + 3 x (60 + 15) + 2 x 90 = 465 s.
function withTimed(fx, entryId, rest, rx) {
  addEntry(fx, entryId);
  removeSlot(fx, 'B4');
  const slot = makeSlot('B4', entryId, rest, rotation(ENTRY_BY_ID[entryId].muscles.primary[0]));
  slot.scheme = rx.method;
  sessionOf(fx, 'B').slots.push(slot);
  fx.plan.tracks[slot.trackId] = timedTrack(entryId, ['B4'], rx);
  return fx;
}

const PLANK_RX = { method: 'duration', durationSec: 30 };
const HOLD_RX = { method: 'carry', durationSec: 30, load: 2000, grid: DUMBBELLS };
const WALK_RX = { method: 'carry', distanceM: 40, load: 2000, grid: DUMBBELLS };

// A full-body week of four-exercise sessions at 3 sets an exercise: knee, push and pull alternate squat / leg press,
// bench / incline press and row / pulldown by session; the hip slot is a hinge (the RDL, then the good morning, 5 sets
// each) in the sessions of `hinges` and the 2-set glute bridge elsewhere, so hamstrings are trained only there. With
// two hinges in four sessions: quads, chest, lats and upper back 12, glutes 15, hamstrings 10, push 12, pull 12, knee
// 12, hip 14; in five sessions: 15, 18.5 and 10, push and pull 15, knee 15, hip 16. No session reaches 2,700 s.
function fullBodyWeek(keys, hinges) {
  const fx = baseFixture();
  Object.assign(fx.profile, {
    planName: `Full Body ${keys.length}x`, schedule: { days: keys.length, reliable: true }, planType: 'full_body', exercisesPerSession: 4,
  });
  const hips = ['romanian_deadlift', 'good_morning'];
  let next = 0;
  const sessions = keys.map((key, i) => {
    const even = i % 2 === 0;
    return {
      key, kind: 'FB',
      slots: [
        [`${key}0`, even ? 'back_squat' : 'leg_press', 150, anchor('knee')],
        [`${key}1`, hinges.includes(key) ? hips[next++] : 'glute_bridge', 150, anchor('hip')],
        [`${key}2`, even ? 'bench_press' : 'incline_press', 120, anchor('push')],
        [`${key}3`, even ? 'seated_cable_row' : 'lat_pulldown', 120, anchor('pull')],
      ],
    };
  });
  const sets = (id, n) => [id, { ...TRACK_SPECS[id], sets: n }];
  fx.plan = buildPlan(sessions, Object.fromEntries([
    sets('back_squat', 3), sets('leg_press', 3), sets('glute_bridge', 2), sets('bench_press', 3), sets('incline_press', 3),
    sets('seated_cable_row', 3), sets('lat_pulldown', 3),
  ]));
  return fx;
}

// One full-body session a week (8.8: the only session trains every checked major) for a beginner (band 6-10): squat,
// the hip exercise, bench and row at 6 sets, the lateral raise at 3. Time 300 + 1,104 + 1,074 + 990 + 894 + 420 =
// 4,782 s under a 90-minute cap override, (90 - 5) x 60 = 5,100 s.
function oneDayFullBody(hip = 'romanian_deadlift') {
  const fx = capOverride(asLevel(baseFixture(), 'beginner'), 90);
  Object.assign(fx.profile, { planName: 'Full Body 1x', schedule: { days: 1, reliable: true }, planType: 'full_body' });
  fx.plan = buildPlan(
    [{
      key: 'A', kind: 'FB',
      slots: [
        ['A0', 'back_squat', 150, anchor('knee')], ['A1', hip, 150, anchor('hip')],
        ['A2', 'bench_press', 120, anchor('push')], ['A3', 'seated_cable_row', 120, anchor('pull')],
        ['A4', 'lateral_raise', 90, rotation('side_delts')],
      ],
    }],
    Object.fromEntries(['back_squat', hip, 'bench_press', 'seated_cable_row'].map((id) => [id, { ...TRACK_SPECS[id], sets: 6 }])),
  );
  return fx;
}

// ---------------------------------------------------------------------------------------------------------------
// Exercises outside the database (8.11): the user's own templates (Hevy lists custom ids as UUID strings, H-EX-5), in
// the synced catalog and, for a managed slot, with a confirmed anatomy override in the links.

const PULLOVER = {
  id: '5f0c2a9e-7d41-4b8a-9c3e-1a2b3c4d5e01', title: 'My Cable Pullover', type: 'weight_reps', equipment: 'machine', group: 'lats',
  override: { primary: ['lats'], secondary: [], pattern: 'shoulder_extension' },
};
const FLY = {
  id: '5f0c2a9e-7d41-4b8a-9c3e-1a2b3c4d5e02', title: 'My Cable Fly', type: 'weight_reps', equipment: 'machine', group: 'shoulders',
  override: { primary: ['chest'], secondary: ['front_delts'], pattern: 'shoulder_horizontal_adduction' },
};
const RAISE = {
  id: '5f0c2a9e-7d41-4b8a-9c3e-1a2b3c4d5e03', title: 'My Lateral Raise', type: 'weight_reps', equipment: 'dumbbell', group: 'shoulders',
  override: { primary: ['side_delts'], secondary: [], pattern: 'shoulder_abduction' },
};
const BAND_ROW = {
  id: '5f0c2a9e-7d41-4b8a-9c3e-1a2b3c4d5e04', title: 'My Band Row', type: 'weight_reps', equipment: 'resistance_band', group: 'upper_back',
  override: null,
};

function listTemplate(fx, t) {
  fx.catalog ??= { schema: 'catalog/1', fetchedAt: '2026-11-24T08:00:00Z', templates: [] };
  fx.catalog.templates.push({
    id: t.id, title: t.title, type: t.type, primary_muscle_group: t.group, secondary_muscle_groups: [], equipment: t.equipment,
    is_custom: true, thumbnail_url: null,
  });
  fx.links ??= { entries: {}, aliases: {}, overrides: {} };
  if (t.override !== null) fx.links.overrides[t.id] = { ...structuredClone(t.override), confirmedAt: '2026-11-21' };
}

// A managed slot outside the database in place of session A's lateral raise (A4): pinned, low-confidence, on a double
// track whose top is capped at the override's rep class.
function withTransient(fx, t, { grid, load, sets = 3, range, target, rest }) {
  removeSlot(fx, 'A4');
  const trackId = `tr-${t.id}-1`;
  sessionOf(fx, 'A').slots.push({
    key: 'A4', entryId: null, templateId: t.id, templateType: t.type, trackId, managed: true, noteMode: 'generated',
    origin: { slotType: 'pinned' }, scheme: 'double', warmups: [], restSeconds: rest, restSource: 'plan', supersetGroup: null,
    cautionIds: [], extraRir: 0, alternatives: [], because: 'pinned', clearedRegions: [],
  });
  const cap = repLimit(t.override.pattern, t.override.primary);
  fx.plan.tracks[trackId] = trackShell({
    trackId, slots: ['A4'], entryId: null, templateId: t.id, templateType: t.type, unit: grid.unit, method: 'double',
    role: 'accessory', unilateral: false, confidence: 'low',
    base: { sets, repRange: [...range], effort: { rirMin: 1, rirMax: 2 } },
    rx: {
      load, sets, repRange: [range[0], topOfRange({ load, range, rirMin: 1, grid, cap })], target, effort: { rirMin: 1, rirMax: 2 },
      topSet: null, backoff: null,
    },
    grid: structuredClone(grid), repsCap: cap,
  });
  listTemplate(fx, t);
  return fx;
}

// The cable pullover (lats, an isolation pattern on the pull side, limit 15) at 20 kg on the stack, 3 x 10-15, rest 120,
// inside both the isolation and the compound range: lats 13 sets, pull 13 against push 10. A = 4,080 - 420 + at most
// 517.5 (a high-setup transition: 120 + 3 x 52.5 + 2 x 120) = 4,177.5 s.
const pulloverFixture = () => withTransient(baseFixture(), PULLOVER, { grid: STACK, load: 2000, range: [10, 15], target: 12, rest: 120 });

// The user's own exercise, added in the app and kept unmanaged (8.11): no override, no track, no note.
function withOwnExercise(fx, sessionKey, key, t = BAND_ROW) {
  sessionOf(fx, sessionKey).slots.push({
    key, entryId: null, templateId: t.id, templateType: t.type, trackId: null, managed: false, noteMode: 'user',
    origin: { slotType: 'adopted' }, scheme: 'double', warmups: [], restSeconds: 60, restSource: 'user', supersetGroup: null,
    cautionIds: [], extraRir: 0, alternatives: [], because: 'adopted', clearedRegions: [],
  });
  listTemplate(fx, t);
  return fx;
}

// ---------------------------------------------------------------------------------------------------------------
// The one-session plan for the note checks: Bench Press (Barbell), 3 x 8-12, RIR 1-2, rest 120, 60 kg on the 2.5 kg
// bar grid, whose note is DESIGN.md 10.1's example: 254 characters at level 0, 240 at level 2 ("1-2 reps short"), 310
// and 296 with the STOP line. Every major is excluded and every neglected group opted out, so volume rules are silent;
// the push-only balance failure is an accepted decision; one training day, so no frequency rule.

const EXAMPLE_NOTE = {
  DO: 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min.',
  HOW: 'HOW: Feet planted, shoulder blades pinched. Lower to mid-chest. Press up and slightly back.',
  PROGRESS: 'PROGRESS: all sets at 12 -> add 2.5 kg, restart at 8.',
  SWAP: 'SWAP: Bench Press (Dumbbell) / Chest Press (Machine)',
  STOP: 'STOP: sharp, rising or lingering pain -> stop and swap.',
};

// 328 characters: a fresh HOW from this setup leaves the note at 531 characters at level 3, over 400.
const LONG_SETUP = 'Set the rack and the bench, lie back with the eyes under the bar, take a grip just wider than the '
  + 'shoulders, plant both feet flat on the floor, squeeze the shoulder blades together and down, keep the hips on the '
  + 'bench, take a big breath, brace the trunk hard, lift the bar out with straight arms and settle it over the shoulders';

// 363 characters: counted, it leaves the note at 512 characters even with DO's short form.
const LONG_HOW = 'HOW: Lie back on the flat bench with the eyes under the bar, grip the bar a little wider than the '
  + 'shoulders, set both feet flat and wide, pull the shoulder blades back and down, keep the hips down, breathe in and '
  + 'brace, lower the bar slowly to the middle of the chest, touch lightly, then press up and slightly back until the arms '
  + 'are straight over the shoulders.';

function notesFixture() {
  const fx = baseFixture();
  Object.assign(fx.profile, {
    planName: 'Push Day 1x', schedule: { days: 1, reliable: true }, sessionCapMin: 30, exercisesPerSession: 'auto',
    planType: 'custom', customSessions: [{ kind: 'U' }], optOuts: [...NEGLECTED_GROUPS], excludedMuscles: [...MAJORS],
  });
  accept(fx, 'BALANCE_OUT_OF_TOLERANCE', { check: 'pushPull' });
  fx.plan = buildPlan(
    [{ key: 'A', kind: 'U', slots: [['A0', 'bench_press', 120, anchor('push')]] }],
    { bench_press: { ...TRACK_SPECS.bench_press, sets: 3 } },
  );
  return fx;
}

// runtime.pushed of the head (6c): the stored lines and render inputs of A0, and the read-back baseline.
function pushedFor(fx, lines, inputs = {}) {
  const session = fx.plan.sessions[0];
  return {
    A: {
      runId: 'run-0001', payloadHash: `sha256:${'1'.repeat(64)}`,
      baseline: {
        title: session.title, folderId: 4242, note: { readable: false }, updatedAt: '2026-11-20T10:00:00Z',
        exercises: session.slots.map((slot) => {
          const t = fx.plan.tracks[slot.trackId];
          return {
            templateId: slot.templateId, trackKey: slot.key, supersetId: null, restSeconds: slot.restSeconds,
            note: slot.key === 'A0' ? Object.values(lines).join('\n') : null,
            sets: Array.from({ length: t.rx.sets }, () => ({
              type: 'normal', weightKg: t.rx.load / 100, reps: null,
              repRange: { start: t.rx.repRange[0], end: t.rx.repRange[1] }, durationSeconds: null, distanceMeters: null,
            })),
          };
        }),
      },
      routineNote: 'Push Day 1x v1.', routineNoteLines: ['Push Day 1x v1.'],
      generatedLines: { A0: { ...lines } },
      generatedInputs: {
        A0: { cautionIds: [], swapIds: ['bench_press_dumbbell', 'chest_press_machine'], databaseVersion: '1.0.0', phrasebookHash: null, ...inputs },
      },
      verification: { status: 'verified', fields: [], routineNote: 'not_readable', at: '2026-11-20T10:00:05Z' },
    },
  };
}

// A recalculation of the one-session plan whose head wrote `storedHow` into bench's note.
function carriedFixture({ storedHow = EXAMPLE_NOTE.HOW, longSetup = true } = {}) {
  const fx = notesFixture();
  fx.mode = 'recalc';
  if (longSetup) entryOf(fx, 'bench_press').note.setup = LONG_SETUP;
  fx.pushed = pushedFor(fx, { ...EXAMPLE_NOTE, HOW: storedHow });
  fx.userOwned = {};
  return fx;
}

// ---------------------------------------------------------------------------------------------------------------
// Result checks.

const SEVERITIES = new Set(['block', 'decision', 'tradeoff', 'info']);
// Section 9 "Finding scope": the exact keys of every named code.
const SCOPE_KEYS = {
  VOLUME_BELOW_FLOOR: ['muscle'], VOLUME_ABOVE_CEILING: ['muscle'], FREQUENCY_ONCE: ['muscle'], MUSCLE_ZERO: ['muscle'],
  MUSCLE_EXCUSED: ['muscle'], NEGLECTED_MISSING: ['group'], BALANCE_OUT_OF_TOLERANCE: ['check'], BALANCE_WAIVED: ['check'],
  PATTERN_WAIVED: ['anchor', 'session'], COVERAGE_GAP: ['muscle', 'pair'], COUNT_REDUCED: ['session'],
  MUST_INCLUDE_OVER_COUNT: ['session'], MUST_INCLUDE_UNAVAILABLE: ['entryId'], MUST_INCLUDE_NO_SLOT: ['entryId'],
  SUPERSET_COMPETING: ['session', 'slots'], SUPERSET_HEAVY: ['session', 'slots'], SUPERSET_DECLINED: ['session', 'slots'],
  REST_OUTSIDE_RANGE: ['session', 'slot'],
  COUNT_TOO_SMALL: [], CAP_OVERRIDE: [],
};

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const keyOf = (f) => `${f.code} ${canonicalJson(f.scope)}`;
const dkey = (code, scope) => `${code} ${canonicalJson(scope)}`;
const open = (r) => r.findings.filter((f) => (f.severity === 'block' || f.severity === 'decision') && f.accepted !== true);
const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k]]));

function mentions(value, needle) {
  if (value === needle) return true;
  if (Array.isArray(value)) return value.some((v) => mentions(v, needle));
  if (isPlainObject(value)) return Object.values(value).some((v) => mentions(v, needle));
  return false;
}

const names = (f, options) => options.some((o) => mentions(f.scope, o) || mentions(f.params, o));

function checkResult(r) {
  assert.ok(isPlainObject(r), 'validatePlan returns an object');
  assert.equal(typeof r.passed, 'boolean');
  assert.ok(Array.isArray(r.findings), 'findings is a list');
  assert.ok(Array.isArray(r.blocking) && r.blocking.every((b) => typeof b === 'string'), 'blocking is a list of strings');
  for (const f of r.findings) {
    assert.match(f.code, /^[A-Z][A-Z0-9_]*$/, `finding code ${f.code}`);
    assert.ok(SEVERITIES.has(f.severity), `severity ${f.severity} of ${f.code}`);
    assert.ok(isPlainObject(f.scope), `scope of ${f.code}`);
    assert.ok(f.params !== null && typeof f.params === 'object', `params of ${f.code}`);
    assert.equal(typeof f.accepted, 'boolean', `accepted of ${f.code}`);
    if (f.severity === 'block') assert.equal(f.accepted, false, `a block finding is never accepted: ${keyOf(f)}`);
    if (Object.hasOwn(SCOPE_KEYS, f.code)) assert.deepEqual(Object.keys(f.scope).sort(), SCOPE_KEYS[f.code], `scope keys of ${keyOf(f)}`);
  }
  const unresolved = open(r);
  assert.equal(r.passed, unresolved.length === 0, `passed iff no unaccepted block or decision: ${unresolved.map(keyOf).join('; ')}`);
  assert.equal(r.blocking.length === 0, r.passed, 'blocking is empty exactly when the plan passes');
  for (const f of unresolved) assert.ok(r.blocking.some((b) => b.includes(f.code)), `blocking names ${f.code}`);
  if (r.passed) assert.ok(isPlainObject(r.stamp), 'a passing plan is stamped');
  else assert.equal(r.stamp, null, 'a failing plan gets no stamp');
}

function assertPasses(r) {
  checkResult(r);
  assert.deepEqual(open(r).map(keyOf), []);
  assert.equal(r.passed, true);
}

// The unaccepted findings are exactly these decisions (no block).
function assertOpen(r, expected) {
  checkResult(r);
  assert.deepEqual(open(r).map(keyOf).sort(), expected.map(([code, scope]) => dkey(code, scope)).sort());
}

function assertAccepted(r, code, scope) {
  const f = r.findings.find((x) => keyOf(x) === dkey(code, scope));
  assert.ok(f, `a finding ${dkey(code, scope)}`);
  assert.equal(f.severity, 'decision');
  assert.equal(f.accepted, true);
}

// The plan fails on a block finding that names each needle (a string, or a list of alternatives) in its scope or params.
function assertBlocked(r, ...needles) {
  checkResult(r);
  assert.equal(r.passed, false);
  const blocks = r.findings.filter((f) => f.severity === 'block');
  assert.ok(blocks.length > 0, 'at least one block finding');
  for (const needle of needles) {
    const options = [needle].flat();
    assert.ok(blocks.some((f) => names(f, options)), `a block finding names one of ${options.join(', ')}: ${blocks.map(keyOf).join('; ')}`);
  }
}

// The plan fails on an unaccepted finding (block or decision; section 9 names no code for it) that names each needle.
function assertFailsOn(r, ...needles) {
  checkResult(r);
  assert.equal(r.passed, false);
  const unresolved = open(r);
  for (const needle of needles) {
    const options = [needle].flat();
    assert.ok(unresolved.some((f) => names(f, options)), `an unaccepted finding names one of ${options.join(', ')}: ${unresolved.map(keyOf).join('; ')}`);
  }
}

// Fail closed: the call throws an EngineError, or the plan does not pass.
function failsClosed(fn) {
  let r;
  try {
    r = fn();
  } catch (error) {
    assert.equal(error?.name, 'EngineError', `a thrown error must be an EngineError, got ${error?.stack ?? error}`);
    assert.equal(typeof error.code, 'string');
    return;
  }
  checkResult(r);
  assert.equal(r.passed, false);
}

const tradeoffs = (r) => r.findings.filter((f) => f.severity === 'tradeoff');

// ===============================================================================================================

describe('exports (DESIGN.md 4.12)', () => {
  test('validatePlan, inputsHash, stampFor and stampMatches are functions', () => {
    for (const name of ['validatePlan', 'inputsHash', 'stampFor', 'stampMatches']) assert.equal(typeof validator[name], 'function', name);
  });
});

describe('test fixture arithmetic (no validator call)', () => {
  test('the top-of-range helper reproduces [PRO] E1 and E4', () => {
    assert.equal(topOfRange({ load: 6000, range: [8, 12], rirMin: 1, grid: BAR, cap: 15 }), 12);
    const db2 = { kind: 'list', unit: 'kg', loads: Array.from({ length: 15 }, (_, i) => 200 * (i + 1)) };
    const tops = [800, 1000, 1200, 2000].map((load) => topOfRange({ load, range: [10, 15], rirMin: 1, grid: db2, cap: 30 }));
    assert.deepEqual(tops, [21, 19, 17, 15]);
    assert.equal(topOfRange({ load: 600, range: [8, 12], rirMin: 1, grid: db2, cap: 15 }), 15);
    const db25 = { kind: 'list', unit: 'kg', loads: [250, 500, 750, 1000, 1250] };
    assert.equal(topOfRange({ load: 750, range: [6, 10], rirMin: 1, grid: db25, cap: 15 }), 15);
  });

  test('the base tracks show [lo, top(L)]: the lateral raise widens to 21 and the curl to 19', () => {
    const fx = baseFixture();
    const ranges = Object.fromEntries(allSlots(fx).map((s) => [s.key, trackOf(fx, s.key).rx.repRange]));
    assert.deepEqual(ranges, {
      A0: [6, 10], A1: [6, 10], A2: [8, 12], A3: [6, 10], A4: [10, 21],
      B0: [6, 10], B1: [6, 10], B2: [6, 10], B3: [6, 10], B4: [10, 19],
    });
  });
});

describe('a plan that passes every check', () => {
  test('the two-day full-body base plan passes in build mode, stamped as stampFor gives', () => {
    const fx = baseFixture();
    const ctx = ctxOf(fx);
    const r = validatePlan(fx.plan, ctx);
    assertPasses(r);
    assert.deepEqual(pick(r.stamp, STAMP_FIELDS), stampFor(fx.plan, ctx));
    assert.equal(r.stamp.planSha256, contentHash(fx.plan));
  });

  test('the base plan also passes in recalc and rollback modes', () => {
    for (const mode of ['recalc', 'rollback']) {
      const fx = baseFixture();
      fx.mode = mode;
      assertPasses(run(fx));
    }
  });

  test('the one-session plan of the note checks passes', () => {
    assertPasses(run(notesFixture()));
  });
});

describe('C1 every exercise resolves to a Hevy template (block)', () => {
  test('an entry the catalog resolution marks unavailable blocks its slot (R-11-052)', () => {
    const fx = baseFixture();
    fx.unavailable.seated_cable_row = 'not_found';
    assertBlocked(run(fx), ['A3', 'seated_cable_row', 'C0000004']);
  });

  test('a slot whose template id is not the one its entry resolves to blocks', () => {
    const fx = baseFixture();
    slotOf(fx, 'B3').templateId = 'FFFFFFFF';
    assertBlocked(run(fx), ['B3', 'lat_pulldown', 'FFFFFFFF']);
  });

  test('a slot whose read-side type differs from its entry\'s type blocks', () => {
    const fx = baseFixture();
    slotOf(fx, 'A2').templateType = 'reps_only';
    assertBlocked(run(fx), ['A2', 'bench_press', 'C0000003']);
  });

  test('an entry mapped to an archived built-in template blocks', () => {
    const fx = baseFixture();
    const row = entryOf(fx, 'seated_cable_row');
    row.hevy.templateId = '4377A52A';
    const track = fx.plan.tracks['tr-C0000004-1'];
    delete fx.plan.tracks['tr-C0000004-1'];
    Object.assign(track, { trackId: 'tr-4377A52A-1', templateId: '4377A52A' });
    fx.plan.tracks['tr-4377A52A-1'] = track;
    Object.assign(slotOf(fx, 'A3'), { templateId: '4377A52A', trackId: 'tr-4377A52A-1' });
    assertBlocked(run(fx), ['A3', 'seated_cable_row', '4377A52A']);
  });

  test('an entry whose type is not plannable fails closed', () => {
    const fx = baseFixture();
    entryOf(fx, 'lat_pulldown').hevy.type = 'distance_duration';
    slotOf(fx, 'B3').templateType = 'distance_duration';
    trackOf(fx, 'B3').templateType = 'distance_duration';
    failsClosed(() => run(fx));
  });
});

describe('C2 injury exclusions are honoured (block)', () => {
  test('a moderate knee report passes when the stressed slots carry their caution and one more rep in reserve', () => {
    assertPasses(run(withKneeInjury(baseFixture())));
  });

  test('a slot at knee stress 2 without the knee caution blocks', () => {
    const fx = withKneeInjury(baseFixture());
    slotOf(fx, 'A0').cautionIds = [];
    assertBlocked(run(fx), ['A0', 'back_squat']);
  });

  test('a slot at knee stress 2 without the extra rep in reserve blocks', () => {
    const fx = withKneeInjury(baseFixture());
    slotOf(fx, 'B0').extraRir = 0;
    setEffort(fx, 'B0', 1, 2);
    assertBlocked(run(fx), ['B0', 'leg_press']);
  });

  test('the caution carried must be the entry\'s first one for the reported region', () => {
    const fx = withKneeInjury(baseFixture());
    slotOf(fx, 'A0').cautionIds = ['squat_brace'];
    assertBlocked(run(fx), ['A0', 'back_squat']);
    const second = withKneeInjury(baseFixture());
    entryOf(second, 'back_squat').cautions.push(caution(['squat_depth', 'knee', 'Squat to a comfortable depth.']));
    slotOf(second, 'A0').cautionIds = ['squat_depth'];
    assertBlocked(run(second), ['A0', 'back_squat']);
  });

  test('an entry above the severity\'s stress limit blocks (moderate allows 2, the squat now loads the knee at 3)', () => {
    const fx = withKneeInjury(baseFixture());
    entryOf(fx, 'back_squat').joints.knee = 3;
    assertBlocked(run(fx), ['A0', 'back_squat']);
  });

  test('an entry with an aggravating movement tag blocks (R-11-053)', () => {
    const fx = withKneeInjury(baseFixture(), { aggravatingTags: ['deep_knee_flexion'] });
    assertBlocked(run(fx), ['A0', 'back_squat'], ['B0', 'leg_press']);
  });

  test('an entry with a professional\'s restriction tag blocks', () => {
    const fx = withKneeInjury(baseFixture(), { restrictionTags: ['axial_load'] });
    assertBlocked(run(fx), ['A0', 'back_squat'], ['A1', 'romanian_deadlift'], ['B1', 'good_morning']);
  });

  test('at stress 1 an entry that has a caution for the region must carry it', () => {
    const fx = withKneeInjury(baseFixture());
    entryOf(fx, 'romanian_deadlift').cautions.push(caution(['rdl_knees', 'knee', 'Keep a soft bend in the knees.']));
    assertBlocked(run(fx), ['A1', 'romanian_deadlift']);
    slotOf(fx, 'A1').cautionIds = ['rdl_knees'];
    assertPasses(run(fx));
  });

  test('an accepted decision with a block finding\'s code and scope relaxes nothing', () => {
    const fx = withKneeInjury(baseFixture());
    slotOf(fx, 'A0').cautionIds = [];
    const first = run(fx);
    assertBlocked(first, ['A0', 'back_squat']);
    for (const f of first.findings.filter((x) => x.severity === 'block')) accept(fx, f.code, f.scope);
    const again = run(fx);
    assertBlocked(again, ['A0', 'back_squat']);
    assert.ok(again.findings.filter((f) => f.severity === 'block').every((f) => f.accepted === false));
  });
});

describe('C3 health constraints (block)', () => {
  test('a health flag passes with every RIR lower bound at 2 or more and no high-skill or high-fatigue entry', () => {
    assertPasses(run(withHealthFlag(baseFixture())));
  });

  test('with a health flag an RIR lower bound below effort.healthMinRir blocks', () => {
    const fx = withHealthFlag(baseFixture());
    setEffort(fx, 'A2', 1, 2);
    assertBlocked(run(fx), ['A2', 'bench_press', 'tr-C0000003-1']);
  });

  test('with a health flag a high-fatigue entry blocks', () => {
    const fx = withHealthFlag(baseFixture());
    entryOf(fx, 'bench_press').fatigue = 'high';
    assertBlocked(run(fx), ['A2', 'bench_press']);
  });

  test('with a health flag a high-skill entry blocks', () => {
    const fx = withHealthFlag(baseFixture());
    entryOf(fx, 'good_morning').skill = 'high';
    assertBlocked(run(fx), ['B1', 'good_morning']);
  });

  test('the conservative reason minor applies the same limits', () => {
    const fx = asMinor(baseFixture());
    assertPasses(run(fx));
    setEffort(fx, 'B3', 1, 2);
    assertBlocked(run(fx), ['B3', 'lat_pulldown', 'tr-C0000009-1']);
  });
});

describe('C4 equipment and exclusions (block)', () => {
  test('an entry the inventory cannot serve blocks (the leg press excluded from a commercial gym)', () => {
    const fx = baseFixture();
    fx.profile.equipment.exclude = ['leg_press'];
    assertBlocked(run(fx), ['B0', 'leg_press']);
  });

  test('a must-exclude entry in the plan blocks; excluding an entry the plan does not hold changes nothing (R-11-053)', () => {
    const fx = baseFixture();
    fx.profile.preferences.mustExclude = ['lat_pulldown'];
    assertBlocked(run(fx), ['B3', 'lat_pulldown']);
    const other = baseFixture();
    other.profile.preferences.mustExclude = ['dumbbell_row'];
    assertPasses(run(other));
  });

  test('a banned entry blocks', () => {
    const fx = baseFixture();
    fx.profile.overrides.ban = ['good_morning'];
    assertBlocked(run(fx), ['B1', 'good_morning']);
  });
});

describe('C5 session time is within the cap (decision through CAP_OVERRIDE)', () => {
  test('a session over budgetSec(cap) fails: cap 71 gives (71 - 4) x 60 = 4,020 s and session A takes 4,080 s (R-11-054)', () => {
    const fx = baseFixture();
    fx.profile.sessionCapMin = 71;
    assertFailsOn(run(fx), 'A');
  });

  test('a session exactly at the budget fits: cap 72 gives (72 - 4) x 60 = 4,080 s', () => {
    const fx = baseFixture();
    fx.profile.sessionCapMin = 72;
    assertPasses(run(fx));
  });

  test('an accepted CAP_OVERRIDE replaces the cap with its value', () => {
    const fx = baseFixture();
    fx.profile.sessionCapMin = 71;
    capOverride(fx, 72);
    assertPasses(run(fx));
  });

  test('a CAP_OVERRIDE whose value is still too short does not relax the check', () => {
    const fx = baseFixture();
    fx.profile.sessionCapMin = 70;
    capOverride(fx, 71);
    assertFailsOn(run(fx), 'A');
  });

  test('a CAP_OVERRIDE whose scope is not {} does not apply', () => {
    const fx = baseFixture();
    fx.profile.sessionCapMin = 71;
    accept(fx, 'CAP_OVERRIDE', { session: 'A' }, { value: 90 });
    assertFailsOn(run(fx), 'A');
  });

  // Timed sets are timed on their base (8.3, section 9 "time on base ranges"), never on what progression has added:
  // G5's 30-45 s for a trunk duration, and for a carry the base it starts from and returns to, half the entry's cap on
  // progression.carry's 5-unit step ([GEN 2.7], [PRO 2.23]): 60 s or 60 m of a 120 cap. Caps 73, 74 and 75 give 4,140,
  // 4,200 and 4,260 s; session A takes 4,080 s.
  const timedAtCap = (cap, entryId, rest, rx, rules = {}) => {
    const fx = withTimed(baseFixture(), entryId, rest, rx);
    fx.profile.sessionCapMin = cap;
    fx.rules = rules;
    return fx;
  };

  test('a duration set works mid(30, 45) + 15 = 52.5 s whatever seconds the track has reached: 6 sets, rest 60, fit cap 75, not 74', () => {
    // B = 3,570 + 60 + 6 x 52.5 + 5 x 60 = 4,245 s (on the 30 s now prescribed it would be 4,200 s; on 180 s, 5,100 s).
    for (const durationSec of [30, 180]) {
      const plank = (cap) => timedAtCap(cap, 'plank', 60, { method: 'duration', sets: 6, durationSec });
      assertPasses(run(plank(75)));
      assertFailsOn(run(plank(74)), 'B');
    }
  });

  test('a carry by duration is timed on its base, 60 s of a 120 s cap: 4 sets, rest 90, fit cap 74 exactly, not 73', () => {
    // B = 3,570 + 60 + 4 x (60 + 15) + 3 x 90 = 4,200 s (on 90 s reached by progression it would be 4,320 s).
    for (const durationSec of [60, 90]) {
      const hold = (cap) => timedAtCap(cap, 'suitcase_hold', 90, { ...HOLD_RX, sets: 4, durationSec });
      assertPasses(run(hold(74)));
      assertFailsOn(run(hold(73)), 'B');
    }
  });

  test('a carry by distance works its base metres x time.carrySecPerMetre: 60 of 120 m at 1 s/m fit cap 74 exactly, at 1.5 s/m not', () => {
    // B = 3,570 + 60 + 4 x (60 x 1 + 15) + 3 x 90 = 4,200 s; at 1.5 s/m, 4,320 s (on 80 m reached, 4,280 s at 1 s/m).
    for (const distanceM of [60, 80]) {
      const walk = (cap, pace) => timedAtCap(cap, 'farmers_walk', 90, { ...WALK_RX, sets: 4, distanceM }, { 'time.carrySecPerMetre': pace });
      assertPasses(run(walk(74, 1)));
      assertFailsOn(run(walk(73, 1)), 'B');
      assertFailsOn(run(walk(74, 1.5)), 'B');
    }
  });
});

describe('C6 the exercise count is as agreed (R-11-055)', () => {
  test('a session holding one managed exercise more than its agreedCount fails', () => {
    const fx = baseFixture();
    capOverride(fx, 90);
    addSlot(fx, 'A', 'A5', 'hip_thrust', 150);
    assertFailsOn(run(fx), 'A');
  });

  test('a session holding one managed exercise fewer than its agreedCount fails', () => {
    const fx = baseFixture();
    removeSlot(fx, 'A4');
    assertFailsOn(run(fx), 'A');
  });

  test('an unmanaged exercise does not count toward agreedCount', () => {
    const fx = baseFixture();
    fx.mode = 'recalc';
    capOverride(fx, 90);
    Object.assign(addSlot(fx, 'A', 'A5', 'hip_thrust', 150, { slotType: 'adopted' }), { managed: false, noteMode: 'user' });
    assertPasses(run(fx));
  });

  test('at build, agreedCount below the agreed N needs COUNT_REDUCED per session; each acceptance relaxes its session only', () => {
    const fx = baseFixture();
    for (const key of ['A4', 'B4']) removeSlot(fx, key);
    for (const s of fx.plan.sessions) s.agreedCount = 4;
    assertOpen(run(fx), [['COUNT_REDUCED', { session: 'A' }], ['COUNT_REDUCED', { session: 'B' }]]);
    accept(fx, 'COUNT_REDUCED', { session: 'A' });
    const one = run(fx);
    assertOpen(one, [['COUNT_REDUCED', { session: 'B' }]]);
    assertAccepted(one, 'COUNT_REDUCED', { session: 'A' });
    accept(fx, 'COUNT_REDUCED', { session: 'B' });
    assertPasses(run(fx));
  });

  test('at recalculation agreedCount is not compared with the profile\'s N', () => {
    const fx = baseFixture();
    fx.mode = 'recalc';
    for (const key of ['A4', 'B4']) removeSlot(fx, key);
    for (const s of fx.plan.sessions) s.agreedCount = 4;
    assertPasses(run(fx));
  });

  test('agreedCount above N for a must-include needs MUST_INCLUDE_OVER_COUNT for that session', () => {
    const fx = baseFixture();
    capOverride(fx, 90);
    fx.profile.preferences.mustInclude = ['hip_thrust'];
    addSlot(fx, 'A', 'A5', 'hip_thrust', 150);
    sessionOf(fx, 'A').agreedCount = 6;
    assertOpen(run(fx), [['MUST_INCLUDE_OVER_COUNT', { session: 'A' }]]);
    accept(fx, 'MUST_INCLUDE_OVER_COUNT', { session: 'A' });
    assertPasses(run(fx));
  });

  test('"you decide": a count within generator.countAutoMax passes', () => {
    const fx = baseFixture();
    fx.profile.exercisesPerSession = 'auto';
    assertPasses(run(fx));
  });

  test('"you decide": nine exercises exceed an intermediate\'s countAutoMax of 8 and fit an advanced lifter\'s 9', () => {
    const nine = () => {
      const fx = baseFixture();
      fx.profile.exercisesPerSession = 'auto';
      capOverride(fx, 120);
      addSlot(fx, 'A', 'A5', 'hammer_curl', 90, rotation('biceps'));
      addSlot(fx, 'A', 'A6', 'cable_lateral_raise', 90, rotation('side_delts'));
      addSlot(fx, 'A', 'A7', 'reverse_fly', 90, rotation('rear_delts'));
      addSlot(fx, 'A', 'A8', 'barbell_shrug', 90);
      sessionOf(fx, 'A').agreedCount = 9;
      return fx;
    };
    assertFailsOn(run(nine()), 'A');
    assertPasses(run(asLevel(nine(), 'advanced')));
  });
});

describe('C7 no checked major muscle at zero (block MUSCLE_ZERO)', () => {
  // Both hip anchors become the glute bridge (one shared track): glutes 2.5 + 5 + 2.5 + 5 = 15, hamstrings 0.
  const zeroHamstrings = () => {
    const fx = baseFixture();
    fx.plan = buildPlan([
      { key: 'A', kind: 'FB', slots: BASE_SESSIONS[0].slots.map((s) => (s[0] === 'A1' ? ['A1', 'glute_bridge', 150, anchor('hip')] : s)) },
      { key: 'B', kind: 'FB', slots: BASE_SESSIONS[1].slots.map((s) => (s[0] === 'B1' ? ['B1', 'glute_bridge', 150, anchor('hip')] : s)) },
    ]);
    return fx;
  };

  test('a plan with zero hamstring sets is blocked (R-11-057)', () => {
    const r = run(zeroHamstrings());
    checkResult(r);
    assert.equal(r.passed, false);
    const zero = r.findings.find((f) => keyOf(f) === dkey('MUSCLE_ZERO', { muscle: 'hamstrings' }));
    assert.ok(zero, 'MUSCLE_ZERO for hamstrings');
    assert.equal(zero.severity, 'block');
  });

  test('the same plan passes when the profile excludes hamstrings (its neglected group goes with it)', () => {
    const fx = zeroHamstrings();
    fx.profile.excludedMuscles.push('hamstrings');
    assertPasses(run(fx));
  });

  test('no decision relaxes MUSCLE_ZERO', () => {
    const fx = zeroHamstrings();
    accept(fx, 'MUSCLE_ZERO', { muscle: 'hamstrings' });
    const r = run(fx);
    checkResult(r);
    assert.equal(r.passed, false);
    const zero = r.findings.find((f) => keyOf(f) === dkey('MUSCLE_ZERO', { muscle: 'hamstrings' }));
    assert.equal(zero.accepted, false);
  });

  test('a muscle is excused only when the pool, recomputed, has no entry listing it as primary', () => {
    // Triceps no longer excluded: 2.5 sets in each session from the presses' secondary credit, 5 a week.
    const fx = baseFixture();
    fx.profile.excludedMuscles = ['side_delts', 'biceps'];
    assertPasses(run(fx));
    addEntry(fx, 'triceps_pushdown');
    assertOpen(run(fx), [['VOLUME_BELOW_FLOOR', { muscle: 'triceps' }]]);
    fx.profile.injuries.push(injury('elbow', { aggravatingTags: ['elbow_extension_loaded'] }));
    assertPasses(run(fx));
  });
});

describe('C8 weekly sets per muscle within the band (decision per muscle)', () => {
  test('a muscle below the floor is VOLUME_BELOW_FLOOR for that muscle only: chest 4 + 5 = 9 sets < 10 (R-11-056)', () => {
    const fx = baseFixture();
    setSets(fx, 'A2', 4);
    assertOpen(run(fx), [['VOLUME_BELOW_FLOOR', { muscle: 'chest' }]]);
    accept(fx, 'VOLUME_BELOW_FLOOR', { muscle: 'chest' });
    const r = run(fx);
    assertPasses(r);
    assertAccepted(r, 'VOLUME_BELOW_FLOOR', { muscle: 'chest' });
  });

  test('accepting one muscle relaxes no other: chest, lats and upper back at 9 sets', () => {
    const fx = baseFixture();
    setSets(fx, 'A2', 4);
    setSets(fx, 'B3', 4);
    const all = [['VOLUME_BELOW_FLOOR', { muscle: 'chest' }], ['VOLUME_BELOW_FLOOR', { muscle: 'lats' }], ['VOLUME_BELOW_FLOOR', { muscle: 'upper_back' }]];
    assertOpen(run(fx), all);
    accept(fx, 'VOLUME_BELOW_FLOOR', { muscle: 'chest' });
    assertOpen(run(fx), all.slice(1));
  });

  test('a beginner at 10 sets sits on the ceiling and passes; 11 is VOLUME_ABOVE_CEILING', () => {
    const fx = asLevel(baseFixture(), 'beginner');
    assertPasses(run(fx));
    setSets(fx, 'A2', 6);
    assertOpen(run(fx), [['VOLUME_ABOVE_CEILING', { muscle: 'chest' }]]);
  });

  test('a decision of another code with the same scope relaxes nothing', () => {
    const fx = asLevel(baseFixture(), 'beginner');
    setSets(fx, 'A2', 6);
    accept(fx, 'VOLUME_BELOW_FLOOR', { muscle: 'chest' });
    assertOpen(run(fx), [['VOLUME_ABOVE_CEILING', { muscle: 'chest' }]]);
    accept(fx, 'VOLUME_ABOVE_CEILING', { muscle: 'chest', session: 'A' });
    assertOpen(run(fx), [['VOLUME_ABOVE_CEILING', { muscle: 'chest' }]]);
  });

  test('a medical reason multiplies the floor by medicalFloorFactor: 5 chest sets pass at round(2 x 6 x 0.75) = 9 half-sets', () => {
    const fewer = (fx) => {
      setSets(fx, 'A2', 2);
      setSets(fx, 'B2', 3);
      return fx;
    };
    assertPasses(run(fewer(withHealthFlag(baseFixture()))));
    // A returning lifter has the beginner band without the factor: floor 12 half-sets, chest at 10.
    assertOpen(run(fewer(asReturning(baseFixture()))), [['VOLUME_BELOW_FLOOR', { muscle: 'chest' }]]);
  });
});

describe('C9 frequency and C12 the full-body rule', () => {
  const freq = (muscles, severity) => muscles.map((m) => ['FREQUENCY_ONCE', { muscle: m }, severity]);
  const UPPER = ['chest', 'lats', 'upper_back'];
  const LOWER = ['glutes', 'hamstrings', 'quads'];

  test('an upper/lower plan is not checked for the full-body rule; its once-a-week muscles are trade-offs (R-11-060)', () => {
    const fx = baseFixture();
    fx.profile.planType = 'upper_lower';
    fx.plan = upperLowerPlan('U', 'L');
    const r = run(fx);
    assertPasses(r);
    for (const [code, scope] of freq([...UPPER, ...LOWER])) {
      const f = r.findings.find((x) => keyOf(x) === dkey(code, scope));
      assert.ok(f, `${dkey(code, scope)} is reported`);
      assert.equal(f.severity, 'tradeoff');
    }
    assert.ok(!r.findings.some((f) => ['PATTERN_WAIVED', 'COVERAGE_GAP', 'COUNT_TOO_SMALL'].includes(f.code)));
  });

  test('the same sessions as a full-body plan miss two anchors each and train every muscle once: decisions', () => {
    const fx = baseFixture();
    fx.plan = upperLowerPlan('FB', 'FB');
    const expected = [
      ['PATTERN_WAIVED', { session: 'A', anchor: 'knee' }], ['PATTERN_WAIVED', { session: 'A', anchor: 'hip' }],
      ['PATTERN_WAIVED', { session: 'B', anchor: 'push' }], ['PATTERN_WAIVED', { session: 'B', anchor: 'pull' }],
      ...freq([...UPPER, ...LOWER]),
    ];
    assertOpen(run(fx), expected);
    accept(fx, 'PATTERN_WAIVED', { session: 'A', anchor: 'knee' });
    accept(fx, 'FREQUENCY_ONCE', { muscle: 'chest' });
    const r = run(fx);
    assertOpen(r, expected.filter(([code, scope]) => dkey(code, scope) !== dkey('PATTERN_WAIVED', { session: 'A', anchor: 'knee' })
      && dkey(code, scope) !== dkey('FREQUENCY_ONCE', { muscle: 'chest' })));
    assertAccepted(r, 'PATTERN_WAIVED', { session: 'A', anchor: 'knee' });
  });

  // Knee report removing every knee-dominant entry (both patterns restricted), three exercises a session: the knee slot
  // is waived (trade-off), quads are excused, knee/hip balance is waived, and three exercises are below
  // fullBody.minExercises. RDL and good morning list glutes as a primary here: glutes 10, hamstrings 10.
  const kneeWaived = () => {
    const fx = baseFixture();
    for (const id of ['romanian_deadlift', 'good_morning']) entryOf(fx, id).muscles = { primary: ['hamstrings', 'glutes'], secondary: ['erectors'], emphasis: [] };
    fx.profile.injuries.push(injury('knee', { aggravatingTags: ['deep_knee_flexion'] }));
    fx.profile.exercisesPerSession = 3;
    fx.plan = buildPlan([
      { key: 'A', kind: 'FB', slots: [['A0', 'romanian_deadlift', 150, anchor('hip')], ['A1', 'bench_press', 120, anchor('push')], ['A2', 'seated_cable_row', 120, anchor('pull')]] },
      { key: 'B', kind: 'FB', slots: [['B0', 'good_morning', 150, anchor('hip')], ['B1', 'incline_press', 120, anchor('push')], ['B2', 'lat_pulldown', 120, anchor('pull')]] },
    ]);
    return fx;
  };

  test('fewer than fullBody.minExercises a session is COUNT_TOO_SMALL; an injury-restricted slot is a trade-off', () => {
    const fx = kneeWaived();
    const r = run(fx);
    assertOpen(r, [['COUNT_TOO_SMALL', {}]]);
    for (const session of ['A', 'B']) {
      const f = r.findings.find((x) => keyOf(x) === dkey('PATTERN_WAIVED', { session, anchor: 'knee' }));
      assert.ok(f, `PATTERN_WAIVED for ${session}'s knee anchor is reported`);
      assert.equal(f.severity, 'tradeoff');
    }
    assert.ok(tradeoffs(r).some((f) => f.code.startsWith('BALANCE_') && mentions(f.scope, 'kneeHip')), 'knee/hip balance waived');
  });

  test('COUNT_TOO_SMALL relaxes only with the plan-wide scope {}', () => {
    const fx = kneeWaived();
    accept(fx, 'COUNT_TOO_SMALL', { session: 'A' }, { choice: 'keep' });
    assertOpen(run(fx), [['COUNT_TOO_SMALL', {}]]);
    accept(fx, 'COUNT_TOO_SMALL', {}, { choice: 'keep' });
    assertPasses(run(fx));
  });

  test('a pair of sessions that leaves a checked muscle untrained is COVERAGE_GAP for that muscle and pair', () => {
    // Focus on traps and neck promotes them to checked muscles; each gets 0.5 sets in one session (below trainedMin).
    const fx = baseFixture();
    fx.profile.focus = { kind: 'muscle', muscles: ['traps', 'neck'], preferEmphasis: [] };
    entryOf(fx, 'lateral_raise').muscles.secondary = ['traps'];
    entryOf(fx, 'dumbbell_curl').muscles.secondary = ['neck'];
    setSets(fx, 'A4', 1);
    setSets(fx, 'B4', 1);
    const expected = ['traps', 'neck'].flatMap((m) => [
      ['VOLUME_BELOW_FLOOR', { muscle: m }], ['FREQUENCY_ONCE', { muscle: m }], ['COVERAGE_GAP', { muscle: m, pair: ['A', 'B'] }],
    ]);
    assertOpen(run(fx), expected);
    accept(fx, 'COVERAGE_GAP', { muscle: 'traps', pair: ['A', 'B'] });
    const r = run(fx);
    assertOpen(r, expected.filter(([code, scope]) => dkey(code, scope) !== dkey('COVERAGE_GAP', { muscle: 'traps', pair: ['A', 'B'] })));
    assertAccepted(r, 'COVERAGE_GAP', { muscle: 'traps', pair: ['A', 'B'] });
  });

  describe('every pair of a longer full-body week (R-06-092, R-06-093) and the one-session week (R-06-099)', () => {
    const hamstringGap = (pair) => ['COVERAGE_GAP', { muscle: 'hamstrings', pair }];

    test('hamstrings in B and D only of four sessions leave the non-adjacent pair A and C, and nothing else', () => {
      const fx = fullBodyWeek(['A', 'B', 'C', 'D'], ['B', 'D']);
      assertOpen(run(fx), [hamstringGap(['A', 'C'])]);
      accept(fx, ...hamstringGap(['A', 'C']));
      const r = run(fx);
      assertPasses(r);
      assertAccepted(r, ...hamstringGap(['A', 'C']));
    });

    test('the last and the first session are a pair too: hamstrings in B and C only leave A and D', () => {
      assertOpen(run(fullBodyWeek(['A', 'B', 'C', 'D'], ['B', 'C'])), [hamstringGap(['A', 'D'])]);
    });

    test('accepting one pair relaxes neither another pair of the muscle nor another muscle of the pair (five sessions)', () => {
      const fx = fullBodyWeek(['A', 'B', 'C', 'D', 'E'], ['B', 'D']);
      const gaps = [['A', 'C'], ['A', 'E'], ['C', 'E']].map(hamstringGap);
      assertOpen(run(fx), gaps);
      accept(fx, 'COVERAGE_GAP', { muscle: 'quads', pair: ['A', 'C'] });
      assertOpen(run(fx), gaps);
      accept(fx, ...gaps[0]);
      const r = run(fx);
      assertOpen(r, gaps.slice(1));
      assertAccepted(r, ...gaps[0]);
    });

    test('a one-session plan whose session leaves a checked muscle untrained is COVERAGE_GAP for the pair [A]', () => {
      const fx = oneDayFullBody();
      assertPasses(run(fx));
      // Focus promotes traps; the lateral raise credits them 0.5 sets (below trainedMin and the beginner floor of 6).
      fx.profile.focus = { kind: 'muscle', muscles: ['traps'], preferEmphasis: [] };
      entryOf(fx, 'lateral_raise').muscles.secondary = ['traps'];
      setSets(fx, 'A4', 1);
      const gap = ['COVERAGE_GAP', { muscle: 'traps', pair: ['A'] }];
      assertOpen(run(fx), [['VOLUME_BELOW_FLOOR', { muscle: 'traps' }], gap]);
      accept(fx, ...gap);
      const r = run(fx);
      assertOpen(r, [['VOLUME_BELOW_FLOOR', { muscle: 'traps' }]]);
      assertAccepted(r, ...gap);
    });

    test('a one-session plan missing a major muscle is rejected: the glute bridge as its hip slot leaves hamstrings at zero', () => {
      const r = run(oneDayFullBody('glute_bridge'));
      checkResult(r);
      assert.equal(r.passed, false);
      assert.equal(r.findings.find((f) => keyOf(f) === dkey('MUSCLE_ZERO', { muscle: 'hamstrings' }))?.severity, 'block');
      assert.equal(r.findings.find((f) => keyOf(f) === dkey(...hamstringGap(['A'])))?.severity, 'decision');
    });
  });
});

describe('C10 neglected areas (decision NEGLECTED_MISSING)', () => {
  // Rear delts back in: 2.5 indirect sets in A from the row, none in B, no direct set.
  const rearDelts = () => {
    const fx = baseFixture();
    fx.profile.optOuts = ['calves', 'trunk'];
    return fx;
  };
  const expected = [
    ['NEGLECTED_MISSING', { group: 'rear_delts' }], ['VOLUME_BELOW_FLOOR', { muscle: 'rear_delts' }], ['FREQUENCY_ONCE', { muscle: 'rear_delts' }],
  ];

  test('a neglected group without neglectedDirectMin direct sets is NEGLECTED_MISSING for that group', () => {
    assertOpen(run(rearDelts()), expected);
  });

  test('a decision for another group relaxes nothing; the right ones pass', () => {
    const fx = rearDelts();
    accept(fx, 'NEGLECTED_MISSING', { group: 'calves' });
    assertOpen(run(fx), expected);
    for (const [code, scope] of expected) accept(fx, code, scope);
    assertPasses(run(fx));
  });

  test('an excluded muscle takes its neglected group out of the check', () => {
    const fx = rearDelts();
    fx.profile.excludedMuscles.push('rear_delts');
    assertPasses(run(fx));
  });
});

describe('C11 push/pull and knee/hip balance (decision BALANCE_OUT_OF_TOLERANCE)', () => {
  // Bench at 10 sets: push 15, pull 10, 4 x 15 = 60 > max(4 x 12, 5 x 10) = 50. Squat at 10 sets: knee 15, hip 10.
  const pushHeavy = (fx) => {
    setSets(fx, 'A2', 10);
    return fx;
  };
  const kneeHeavy = (fx) => {
    setSets(fx, 'A0', 10);
    return fx;
  };
  const roomy = () => capOverride(baseFixture(), 120);

  test('a push-heavy plan outside tolerance fails pushPull (R-11-058)', () => {
    const fx = pushHeavy(roomy());
    assertOpen(run(fx), [['BALANCE_OUT_OF_TOLERANCE', { check: 'pushPull' }]]);
    accept(fx, 'BALANCE_OUT_OF_TOLERANCE', { check: 'pushPull' });
    assertPasses(run(fx));
  });

  test('a knee-heavy plan outside tolerance fails kneeHip (R-11-059)', () => {
    assertOpen(run(kneeHeavy(roomy())), [['BALANCE_OUT_OF_TOLERANCE', { check: 'kneeHip' }]]);
  });

  test('accepting one check relaxes only that check', () => {
    const fx = kneeHeavy(pushHeavy(roomy()));
    accept(fx, 'BALANCE_OUT_OF_TOLERANCE', { check: 'pushPull' });
    assertOpen(run(fx), [['BALANCE_OUT_OF_TOLERANCE', { check: 'kneeHip' }]]);
  });

  test('the check is waived, a trade-off, when the injury handling restricts the deficient side', () => {
    // An aggravating "hanging" removes the pull-up: the pull side is restricted, and pull is the deficient side.
    const fx = withShoulderInjury(pushHeavy(roomy()), ['hanging']);
    const r = run(fx);
    assertPasses(r);
    assert.ok(tradeoffs(r).some((f) => f.code.startsWith('BALANCE_') && mentions(f.scope, 'pushPull')), 'push/pull balance waived');
  });
});

describe('C13 no routine exceeds 150 sets, warm-ups included (block)', () => {
  // Session A holds 23 working sets; ramp sets are added to the squat (90 s each, under a 300-minute cap override).
  const withWarmups = (count) => {
    const fx = capOverride(baseFixture(), 300);
    fx.profile.warmupSets = true;
    slotOf(fx, 'A0').warmups = Array.from({ length: count }, () => ({ reps: 5, loadPct: 50 }));
    return fx;
  };

  test('23 working sets and 127 warm-up sets make 150 and pass', () => {
    assertPasses(run(withWarmups(127)));
  });

  test('23 working sets and 128 warm-up sets make 151 and block (R-11-061, R-11-062)', () => {
    assertBlocked(run(withWarmups(128)), 'A');
  });
});

describe('C14 notes within budget, plain and impersonal; C26 the pain rule in an exercise note', () => {
  describe('the 10.1 example note against the budget (254 characters, 240 at level 2; 310 and 296 with STOP)', () => {
    const withBudget = (chars) => {
      const fx = notesFixture();
      fx.rules = { 'notes.exerciseBudgetChars': chars };
      return fx;
    };

    test('it fits the default 400 with the STOP line', () => {
      assertPasses(run(withBudget(400)));
    });

    test('at 268 it fits only without STOP, so the STOP line goes on it outside the budget (10.1 second step)', () => {
      assertPasses(run(withBudget(268)));
    });

    test('at 240 it fits exactly at level 2', () => {
      assertPasses(run(withBudget(240)));
    });

    test('at 239 it is over budget at every level and blocks', () => {
      assertBlocked(run(withBudget(239)), ['A0', 'bench_press']);
    });
  });

  test('an exercise note over budget blocks (R-11-063)', () => {
    const fx = baseFixture();
    entryOf(fx, 'bench_press').note.setup = LONG_SETUP;
    assertBlocked(run(fx), ['A2', 'bench_press']);
  });

  test('a forbidden character that would reach a note fails closed', () => {
    const fx = baseFixture();
    entryOf(fx, 'bench_press').note.cues[0] = 'Lower to @ mid-chest';
    failsClosed(() => run(fx));
  });

  test('a Markdown marker that would reach a note fails closed', () => {
    const fx = baseFixture();
    entryOf(fx, 'incline_press').note.cues[1] = 'Press up **hard**';
    failsClosed(() => run(fx));
  });

  test('a routine title with a Markdown marker blocks', () => {
    const fx = baseFixture();
    sessionOf(fx, 'A').title = 'A - Full Body #1';
    assertBlocked(run(fx));
  });

  describe('the plan name, checked in build mode only (10.7)', () => {
    const named = (planName, more = {}) => {
      const fx = notesFixture();
      fx.profile.planName = planName;
      Object.assign(fx.profile, more);
      return fx;
    };

    test('a name with a reported region\'s label is refused, though the database text uses the word', () => {
      for (const planName of ['Knee Strength', 'Knee rehab plan']) {
        assertBlocked(run(named(planName, { injuries: [injury('knee')] })));
      }
    });

    test('at recalculation and rollback the name is not checked again', () => {
      for (const mode of ['recalc', 'rollback']) {
        const fx = named('Knee Strength', { injuries: [injury('knee')] });
        fx.mode = mode;
        assertPasses(run(fx));
      }
    });

    test('a marker phrase matches only as a whole run: "lower back" is not in "Upper Lower 4x" or "Back to basics"', () => {
      for (const planName of ['Upper Lower 4x', 'Back to basics']) {
        assertPasses(run(named(planName, { injuries: [injury('lower_back')] })));
      }
    });

    test('a word of four or more letters from the profile\'s free text is refused', () => {
      assertBlocked(run(named('Hospital Plan', { anythingElse: 'I work night shifts at the hospital' })));
    });

    test('free-text words that the database text also uses are allowed', () => {
      assertPasses(run(named('Shoulder Blades 2x', { anythingElse: 'my shoulder blades feel tight' })));
    });

    test('the phrasebook\'s label for a reported region is a marker phrase too', () => {
      const fx = named('Knie Kraft 1x', { injuries: [injury('knee')], language: 'de' });
      assertPasses(run(fx));
      fx.phrasebook = { schema: 'phrasebook/1', lang: 'de', phrases: { 'region.knee': 'Knie' } };
      assertBlocked(run(fx));
    });
  });

  describe('translated phrases and the personal-text check (D-012, 10.4, 10.7)', () => {
    const german = (phrases) => ({ schema: 'phrasebook/1', lang: 'de', phrases: { 'region.knee': 'Knie', ...phrases } });
    const KNEE_TEXT = 'Knie schmerzt beim Treppensteigen';
    const COPIED_RUN = { 'caution.back_squat.squat_knees': 'Knie schmerzt beim Absenken.' };
    const BENCH_KNEE_CUE = { 'entry.bench_press.cue.1': 'Bis zum Knie absenken' };

    const kneeNotes = (phrases) => {
      const fx = notesFixture();
      fx.profile.language = 'de';
      fx.profile.injuries.push(injury('knee', { description: KNEE_TEXT }));
      fx.phrasebook = german(phrases);
      return fx;
    };
    const kneeBase = (phrases) => {
      const fx = withKneeInjury(baseFixture(), { description: KNEE_TEXT });
      fx.profile.language = 'de';
      fx.phrasebook = german(phrases);
      return fx;
    };

    test('in build mode a phrase naming a reported region its source does not concern blocks: a bench cue naming the knee', () => {
      assertBlocked(run(kneeNotes(BENCH_KNEE_CUE)), 'entry.bench_press.cue.1');
    });

    test('phrases whose source concerns the region pass, and the notes take the translated labels', () => {
      const fx = kneeBase({
        'label.DO': 'MACHEN:', 'label.HOW': 'WIE:', 'label.PROGRESS': 'STEIGERN:', 'label.SWAP': 'TAUSCH:', 'label.STOP': 'STOPP:',
        'entry.back_squat.cue.1': 'Knie zeigen zu den Zehen', 'caution.back_squat.squat_knees': 'Knie über den Zehen halten.',
      });
      assertPasses(run(fx));
    });

    test('a phrase copying three words in a row of the profile\'s free text blocks, though its source concerns the region (R-10-044)', () => {
      assertBlocked(run(kneeBase(COPIED_RUN)), 'caution.back_squat.squat_knees');
    });

    test('at recalculation and rollback a stored phrase naming a newly reported region is dropped, so the note is written in English', () => {
      // At a 240-character budget the English note fits exactly at level 2; a cue 3 or 4 characters longer cannot fit.
      for (const mode of ['recalc', 'rollback']) {
        const dropped = kneeNotes(BENCH_KNEE_CUE);
        Object.assign(dropped, { mode, rules: { 'notes.exerciseBudgetChars': 240 } });
        assertPasses(run(dropped));
        const kept = kneeNotes({ 'entry.bench_press.cue.1': 'Bis zur Brust absenken' });
        Object.assign(kept, { mode, rules: { 'notes.exerciseBudgetChars': 240 } });
        assertBlocked(run(kept), ['A0', 'bench_press']);
      }
    });

    test('at recalculation and rollback a stored phrase is not checked again for copied free text', () => {
      for (const mode of ['recalc', 'rollback']) {
        const fx = kneeBase(COPIED_RUN);
        fx.mode = mode;
        assertPasses(run(fx));
      }
    });
  });

  describe('carried-over HOW and SWAP lines at recalculation (10.2, 10.6)', () => {
    test('a carried-over HOW whose recorded inputs are still safe is kept at its written length', () => {
      // A fresh HOW from the current database text would leave the note at 531 characters; the stored line fits.
      assertPasses(run(carriedFixture()));
    });

    test('once the slot\'s caution set changes, the carried-over HOW cannot stay', () => {
      const fx = carriedFixture();
      fx.profile.injuries.push(injury('shoulder'));
      Object.assign(slotOf(fx, 'A0'), { cautionIds: ['moderate_grip_controlled_lowering'], extraRir: 1 });
      setEffort(fx, 'A0', 2, 3);
      assertBlocked(run(fx), ['A0', 'bench_press']);
    });

    test('a carried-over HOW is measured as written: a stored line that no longer fits blocks', () => {
      assertBlocked(run(carriedFixture({ storedHow: LONG_HOW })), ['A0', 'bench_press']);
    });

    test('a carried-over HOW the user rewrote in the app (userOwned) is not counted, so the same note passes', () => {
      const fx = carriedFixture({ storedHow: LONG_HOW });
      fx.userOwned = { A: { A0: ['HOW'] } };
      assertPasses(run(fx));
    });

    test('a carried-over SWAP stays when a swap it names has entered the session', () => {
      const fx = notesFixture();
      fx.mode = 'recalc';
      fx.plan = buildPlan(
        [{ key: 'A', kind: 'U', slots: [['A0', 'bench_press', 120, anchor('push')], ['A1', 'chest_press_machine', 120, { slotType: 'adopted' }]] }],
        { bench_press: { ...TRACK_SPECS.bench_press, sets: 3 } },
      );
      fx.pushed = pushedFor(fx, EXAMPLE_NOTE);
      fx.pushed.A.baseline.exercises[1].templateId = 'C0000008';
      fx.userOwned = {};
      assertPasses(run(fx));
    });

    test('a carried-over SWAP whose named swap no longer passes the pool cannot stay', () => {
      // The only other joint-friendlier swap has a 347-character title, so a fresh SWAP line cannot fit either.
      const fx = carriedFixture({ longSetup: false });
      addEntry(fx, 'long_title_press');
      entryOf(fx, 'bench_press').swaps.push({ entryId: 'long_title_press', reasons: ['joint_friendlier'] });
      assertPasses(run(fx));
      fx.profile.overrides.ban = ['chest_press_machine'];
      assertBlocked(run(fx), ['A0', 'bench_press']);
    });
  });

  test('C26: a session whose only managed note is in the user\'s mode carries the STOP line after the user\'s text', () => {
    const fx = notesFixture();
    fx.mode = 'recalc';
    slotOf(fx, 'A0').noteMode = 'user';
    assertPasses(run(fx));
  });

  test('C26: an active session without a managed exercise cannot carry the pain rule and fails', () => {
    const fx = notesFixture();
    fx.mode = 'recalc';
    Object.assign(slotOf(fx, 'A0'), { managed: false, noteMode: 'user' });
    assertBlocked(run(fx));
  });
});

describe('C15 loads are round numbers in the user\'s unit (block)', () => {
  test('a kilogram load off its grid blocks (101 kg on a 2.5 kg bar grid)', () => {
    const fx = baseFixture();
    trackOf(fx, 'A0').rx.load = 10100;
    assertBlocked(run(fx), ['A0', 'tr-C0000001-1', 'back_squat']);
  });

  test('a dumbbell load that is not on the dumbbell list blocks', () => {
    const fx = baseFixture();
    trackOf(fx, 'B2').rx.load = 2600;
    assertBlocked(run(fx), ['B2', 'tr-C0000008-1', 'incline_press']);
  });

  test('a load above its grid\'s maximum blocks', () => {
    const fx = baseFixture();
    trackOf(fx, 'B0').grid.max = 10000;
    assertBlocked(run(fx), ['B0', 'tr-C0000006-1', 'leg_press']);
  });

  test('an empty load (a calibrating track) needs no rounding', () => {
    const fx = baseFixture();
    Object.assign(trackOf(fx, 'A4'), { state: 'CALIBRATING', confidence: null });
    trackOf(fx, 'A4').rx.load = null;
    refreshTop(trackOf(fx, 'A4'));
    assertPasses(run(fx));
  });

  describe('a pounds user (R-11-064)', () => {
    const inPounds = (load) => {
      const fx = baseFixture();
      fx.profile.units.perEntry = { bench_press: 'lb' };
      const t = trackOf(fx, 'A2');
      Object.assign(t, { unit: 'lb', grid: structuredClone(BAR_LB) });
      t.rx.load = load;
      refreshTop(t);
      return fx;
    };

    test('135 lb on the 5 lb bar grid passes', () => {
      assertPasses(run(inPounds(13500)));
    });

    test('a load that displays as 134.7 lb blocks', () => {
      assertBlocked(run(inPounds(13470)), ['A2', 'tr-C0000003-1', 'bench_press']);
    });

    test('a 60 kg load (132.28 lb) blocks', () => {
      assertBlocked(run(inPounds(13228)), ['A2', 'tr-C0000003-1', 'bench_press']);
      const fx = baseFixture();
      fx.profile.units.perEntry = { bench_press: 'lb' };
      assertBlocked(run(fx), ['A2', 'tr-C0000003-1', 'bench_press']);
    });
  });
});

describe('C16 rest timers (block for Hevy\'s grid and 300 s; decision REST_OUTSIDE_RANGE per slot)', () => {
  test('a straight-set rest outside its class range is REST_OUTSIDE_RANGE for that slot', () => {
    // 105 s is on Hevy's grid, below the compound range 120-180.
    const fx = baseFixture();
    slotOf(fx, 'A1').restSeconds = 105;
    assertOpen(run(fx), [['REST_OUTSIDE_RANGE', { session: 'A', slot: 'A1' }]]);
    accept(fx, 'REST_OUTSIDE_RANGE', { session: 'B', slot: 'B1' });
    assertOpen(run(fx), [['REST_OUTSIDE_RANGE', { session: 'A', slot: 'A1' }]]);
    accept(fx, 'REST_OUTSIDE_RANGE', { session: 'A', slot: 'A1' });
    assertPasses(run(fx));
  });

  test('an accepted range decision relaxes exactly one slot', () => {
    const fx = baseFixture();
    slotOf(fx, 'A1').restSeconds = 105;
    slotOf(fx, 'B1').restSeconds = 195;
    accept(fx, 'REST_OUTSIDE_RANGE', { session: 'A', slot: 'A1' });
    const r = run(fx);
    assertOpen(r, [['REST_OUTSIDE_RANGE', { session: 'B', slot: 'B1' }]]);
    assertAccepted(r, 'REST_OUTSIDE_RANGE', { session: 'A', slot: 'A1' });
  });

  test('a straight-set rest of 0 is on the grid but outside the range', () => {
    const fx = baseFixture();
    slotOf(fx, 'A3').restSeconds = 0;
    assertOpen(run(fx), [['REST_OUTSIDE_RANGE', { session: 'A', slot: 'A3' }]]);
  });

  test('a rest off Hevy\'s grid blocks, also with the slot\'s range decision accepted', () => {
    const fx = baseFixture();
    slotOf(fx, 'A4').restSeconds = 125;
    accept(fx, 'REST_OUTSIDE_RANGE', { session: 'A', slot: 'A4' });
    assertBlocked(run(fx), ['A4', 'lateral_raise']);
  });

  test('a rest above 300 s blocks', () => {
    const fx = baseFixture();
    slotOf(fx, 'B1').restSeconds = 315;
    accept(fx, 'REST_OUTSIDE_RANGE', { session: 'B', slot: 'B1' });
    assertBlocked(run(fx), ['B1', 'good_morning']);
  });

  test('a rest the user set in the app keeps its decision: needed at recalculation and at rollback alike', () => {
    for (const mode of ['recalc', 'rollback']) {
      const fx = baseFixture();
      fx.mode = mode;
      Object.assign(slotOf(fx, 'A1'), { restSeconds: 105, restSource: 'user' });
      assertOpen(run(fx), [['REST_OUTSIDE_RANGE', { session: 'A', slot: 'A1' }]]);
      accept(fx, 'REST_OUTSIDE_RANGE', { session: 'A', slot: 'A1' }, { choice: 'keep' });
      assertPasses(run(fx));
    }
  });

  test('a top set plus back-off rests in the heavy strength range, 180-300 s', () => {
    const fx = squatTopSet(baseFixture());
    assertPasses(run(fx));
    slotOf(fx, 'A0').restSeconds = 150;
    assertOpen(run(fx), [['REST_OUTSIDE_RANGE', { session: 'A', slot: 'A0' }]]);
  });
});

describe('C17 supersets', () => {
  test('an adjacent non-competing pair, numbered 0, first rest 0 and round rest 90, passes (members outside the ranges)', () => {
    assertPasses(run(pairUp(baseFixture(), 'B2', 'B3')));
  });

  test('a pair numbered 1 in a routine without a pair 0 blocks', () => {
    assertBlocked(run(pairUp(baseFixture(), 'B2', 'B3', 1)), ['B2', 'B3', 'B']);
  });

  test('pairs numbered out of their order of appearance block', () => {
    // Session B laid out as curl + leg press (pair 0), good morning, incline press + pulldown (pair 1).
    const layout = (first, second) => {
      const fx = baseFixture();
      fx.mode = 'recalc';
      setSets(fx, 'B4', 5);
      const b = sessionOf(fx, 'B');
      b.slots = ['B4', 'B0', 'B1', 'B2', 'B3'].map((key) => b.slots.find((s) => s.key === key));
      pairUp(fx, 'B4', 'B0', first);
      return pairUp(fx, 'B2', 'B3', second);
    };
    assertPasses(run(layout(0, 1)));
    assertBlocked(run(layout(1, 0)), ['B4', 'B0', 'B2', 'B3', 'B']);
  });

  test('a round rest below superset.minRoundRestSec blocks', () => {
    assertBlocked(run(pairUp(baseFixture(), 'B2', 'B3', 0, 45)), ['B3', 'B2', 'B']);
  });

  test('a first member with a rest blocks', () => {
    const fx = pairUp(baseFixture(), 'B2', 'B3');
    slotOf(fx, 'B2').restSeconds = 60;
    assertBlocked(run(fx), ['B2', 'B3', 'B']);
  });

  test('members that are not adjacent block', () => {
    const fx = baseFixture();
    setSets(fx, 'B4', 5);
    assertBlocked(run(pairUp(fx, 'B2', 'B4')), ['B2', 'B4', 'B']);
  });

  test('a superset group with one member blocks', () => {
    const fx = baseFixture();
    Object.assign(slotOf(fx, 'B2'), { supersetGroup: 0, restSeconds: 0 });
    assertBlocked(run(fx), ['B2', 'B']);
  });

  test('competing members need SUPERSET_COMPETING for their slots: a shared muscle (pulldown and curl)', () => {
    const fx = baseFixture();
    setSets(fx, 'B4', 5);
    pairUp(fx, 'B3', 'B4');
    assertOpen(run(fx), [['SUPERSET_COMPETING', { session: 'B', slots: ['B3', 'B4'] }]]);
    accept(fx, 'SUPERSET_COMPETING', { session: 'B', slots: ['B3', 'B4'] });
    assertPasses(run(fx));
  });

  // The squat and the RDL are database-main barbell lifts; with superset.excludedMainClasses empty only competition is left.
  const NO_EXCLUDED_MAIN = { 'superset.excludedMainClasses': [] };

  test('competing members: a joint region above superset.maxSharedJointStress in both (squat and RDL, lower back 2)', () => {
    const fx = pairUp(baseFixture(), 'A0', 'A1');
    fx.rules = NO_EXCLUDED_MAIN;
    assertOpen(run(fx), [['SUPERSET_COMPETING', { session: 'A', slots: ['A0', 'A1'] }]]);
  });

  test('accepting one competing pair relaxes only that pair', () => {
    const fx = baseFixture();
    fx.rules = NO_EXCLUDED_MAIN;
    setSets(fx, 'B4', 5);
    pairUp(fx, 'A0', 'A1');
    pairUp(fx, 'B3', 'B4');
    accept(fx, 'SUPERSET_COMPETING', { session: 'B', slots: ['B3', 'B4'] });
    assertOpen(run(fx), [['SUPERSET_COMPETING', { session: 'A', slots: ['A0', 'A1'] }]]);
  });

  describe('the safety conditions of [GEN 2.9]\'s compatibility test (decision SUPERSET_HEAVY)', () => {
    const heavy = (session, slots) => ['SUPERSET_HEAVY', { session, slots }];

    test('a member above superset.maxFatigue needs SUPERSET_HEAVY for its slots; the limit is the rules file\'s', () => {
      const fx = pairUp(baseFixture(), 'B2', 'B3');
      entryOf(fx, 'incline_press').fatigue = 'high';
      assertOpen(run(fx), [heavy('B', ['B2', 'B3'])]);
      fx.rules = { 'superset.maxFatigue': 'high' };
      assertPasses(run(fx));
      fx.rules = {};
      accept(fx, ...heavy('B', ['B2', 'B3']));
      const r = run(fx);
      assertPasses(r);
      assertAccepted(r, ...heavy('B', ['B2', 'B3']));
    });

    test('a database-main entry of a class in superset.excludedMainClasses needs it (bench press and row); a barbell accessory does not', () => {
      const main = (excluded) => {
        const fx = pairUp(baseFixture(), 'A2', 'A3');
        fx.rules = { 'superset.excludedMainClasses': excluded };
        return fx;
      };
      assertOpen(run(main(['barbell'])), [heavy('A', ['A2', 'A3'])]);
      assertPasses(run(main([])));
      const accessory = pairUp(baseFixture(), 'B1', 'B2');
      accessory.rules = { 'superset.excludedMainClasses': ['barbell'] };
      assertPasses(run(accessory));
    });

    test('a beginner\'s two compounds pair only as a push and a pull: a hinge with a press needs it under either rule', () => {
      const hingeAndPress = (level, rule) => {
        const fx = asLevel(pairUp(baseFixture(), 'B1', 'B2'), level);
        fx.rules = { 'superset.beginnerCompoundPairs': rule };
        return fx;
      };
      assertPasses(run(hingeAndPress('intermediate', 'push_pull_stable_only')));
      for (const rule of ['push_pull_only', 'push_pull_stable_only']) {
        assertOpen(run(hingeAndPress('beginner', rule)), [heavy('B', ['B1', 'B2'])]);
      }
    });

    test('push_pull_stable_only also needs both members stable: class machine, smith or cable, or stability high', () => {
      const pushPull = (rule) => {
        const fx = asLevel(pairUp(baseFixture(), 'B2', 'B3'), 'beginner');
        fx.rules = { 'superset.beginnerCompoundPairs': rule };
        return fx;
      };
      assertPasses(run(pushPull('push_pull_only')));
      const stableOnly = pushPull('push_pull_stable_only');
      assertOpen(run(stableOnly), [heavy('B', ['B2', 'B3'])]);
      entryOf(stableOnly, 'incline_press').stability = 'high';
      assertPasses(run(stableOnly));
    });

    test('accepting SUPERSET_HEAVY for one pair relaxes no other pair, and another code with its scope relaxes nothing', () => {
      const fx = pairUp(pairUp(baseFixture(), 'A2', 'A3'), 'B2', 'B3');
      entryOf(fx, 'bench_press').fatigue = 'high';
      entryOf(fx, 'incline_press').fatigue = 'high';
      const both = [heavy('A', ['A2', 'A3']), heavy('B', ['B2', 'B3'])];
      assertOpen(run(fx), both);
      accept(fx, 'SUPERSET_COMPETING', { session: 'B', slots: ['B2', 'B3'] });
      assertOpen(run(fx), both);
      accept(fx, ...both[1]);
      const r = run(fx);
      assertOpen(r, [both[0]]);
      assertAccepted(r, ...both[1]);
    });

    test('with the 6b default ["barbell"] the squat and RDL pair needs both codes; accepting SUPERSET_COMPETING leaves SUPERSET_HEAVY', () => {
      const fx = pairUp(baseFixture(), 'A0', 'A1');
      fx.rules = { 'superset.excludedMainClasses': ['barbell'] };
      const scope = { session: 'A', slots: ['A0', 'A1'] };
      assertOpen(run(fx), [['SUPERSET_COMPETING', scope], ['SUPERSET_HEAVY', scope]]);
      accept(fx, 'SUPERSET_COMPETING', scope);
      assertOpen(run(fx), [['SUPERSET_HEAVY', scope]]);
    });
  });

  test('a superset in a plan whose profile declined supersets needs SUPERSET_DECLINED', () => {
    const fx = pairUp(baseFixture(), 'B2', 'B3');
    fx.profile.supersets = 'no';
    assertOpen(run(fx), [['SUPERSET_DECLINED', { session: 'B', slots: ['B2', 'B3'] }]]);
    accept(fx, 'SUPERSET_DECLINED', { session: 'B', slots: ['B2', 'B3'] });
    assertPasses(run(fx));
  });
});

describe('C18 rep schemes (block)', () => {
  test('a compound range ending at 15 passes; at 16 it blocks', () => {
    const fx = baseFixture();
    setRange(fx, 'A2', 8, 15, 10);
    assertPasses(run(fx));
    setRange(fx, 'A2', 8, 16, 10);
    assertBlocked(run(fx), ['A2', 'tr-C0000003-1', 'bench_press']);
  });

  test('a small-isolation range may end at 30, not 31', () => {
    const fx = baseFixture();
    setRange(fx, 'B4', 10, 30, 12);
    assertPasses(run(fx));
    setRange(fx, 'B4', 10, 31, 12);
    assertBlocked(run(fx), ['B4', 'tr-C000000A-1', 'dumbbell_curl']);
  });

  test('a range whose low end is above its high end fails closed (sessionSec of 4.10 itself rejects it)', () => {
    const fx = baseFixture();
    const t = trackOf(fx, 'A2');
    t.base.repRange = [12, 8];
    t.rx.repRange = [12, 8];
    failsClosed(() => run(fx));
  });

  test('a range starting at 0 blocks', () => {
    const fx = baseFixture();
    setRange(fx, 'A3', 0, 10, 8);
    assertBlocked(run(fx), ['A3', 'tr-C0000004-1', 'seated_cable_row']);
  });

  test('a range with a fractional bound blocks', () => {
    const fx = baseFixture();
    setRange(fx, 'A2', 8.5, 12, 10);
    assertBlocked(run(fx), ['A2', 'tr-C0000003-1', 'bench_press']);
  });

  test('a top set inside loadReps.strengthReps passes; one ending at 8 blocks', () => {
    assertPasses(run(squatTopSet(baseFixture())));
    assertBlocked(run(squatTopSet(baseFixture(), [3, 8])), ['A0', 'tr-C0000001-1', 'back_squat']);
  });

  describe('timed work and mixed sets (R-04-042)', () => {
    const PLANK = ['B4', 'tr-C0000021-1', 'plank'];
    const plank = () => withTimed(baseFixture(), 'plank', 60, PLANK_RX);
    const giveReps = (t) => Object.assign(t, { rx: { ...t.rx, repRange: [8, 12], target: 10 } });

    test('a duration exercise carries whole seconds and no reps: a 3 x 30 s plank passes', () => {
      assertPasses(run(plank()));
    });

    test('a duration track prescribing a rep range blocks', () => {
      const fx = plank();
      giveReps(trackOf(fx, 'B4'));
      assertBlocked(run(fx), PLANK);
    });

    test('a duration track without its seconds blocks', () => {
      const fx = plank();
      delete trackOf(fx, 'B4').rx.durationSec;
      assertBlocked(run(fx), PLANK);
    });

    test('a carry carries the measure of its type and no reps: seconds for weight_duration, metres for short_distance_weight', () => {
      const HOLD = ['B4', 'tr-C0000022-1', 'suitcase_hold'];
      const WALK = ['B4', 'tr-C0000023-1', 'farmers_walk'];
      const hold = () => withTimed(baseFixture(), 'suitcase_hold', 90, HOLD_RX);
      const walk = () => Object.assign(withTimed(baseFixture(), 'farmers_walk', 90, WALK_RX), { rules: { 'time.carrySecPerMetre': 1 } });
      assertPasses(run(hold()));
      assertPasses(run(walk()));
      const holdReps = hold();
      giveReps(trackOf(holdReps, 'B4'));
      assertBlocked(run(holdReps), HOLD);
      const holdNoSeconds = hold();
      delete trackOf(holdNoSeconds, 'B4').rx.durationSec;
      assertBlocked(run(holdNoSeconds), HOLD);
      const walkNoMetres = walk();
      delete trackOf(walkNoMetres, 'B4').rx.distanceM;
      assertBlocked(run(walkNoMetres), WALK);
    });

    test('the method must suit the type: a plank on a double track with reps and a lateral raise on a duration track block', () => {
      const fx = plank();
      const t = giveReps(trackOf(fx, 'B4'));
      Object.assign(t, { method: 'double', base: { ...t.base, repRange: [8, 12] } });
      delete t.rx.durationSec;
      slotOf(fx, 'B4').scheme = 'double';
      assertBlocked(run(fx), PLANK);
      const raise = baseFixture();
      const r = trackOf(raise, 'A4');
      Object.assign(r, { method: 'duration', base: { ...r.base, repRange: null }, rx: { ...r.rx, repRange: null, target: null, durationSec: 30 } });
      slotOf(raise, 'A4').scheme = 'duration';
      assertBlocked(run(raise), ['A4', 'tr-C0000005-1', 'lateral_raise']);
    });

    test('ramp sets on a duration exercise mix rep sets with timed sets and block', () => {
      const fx = plank();
      fx.profile.warmupSets = true;
      slotOf(fx, 'B4').warmups = [{ reps: 5, loadPct: 50 }];
      assertBlocked(run(fx), PLANK);
    });

    test('a ramp set without a whole rep count of 1 or more cannot be the {n, n} range, so its exercise mixes ranged and unranged sets', () => {
      const ramp = (reps) => {
        const fx = capOverride(baseFixture(), 90);
        fx.profile.warmupSets = true;
        slotOf(fx, 'A0').warmups = [{ reps: 5, loadPct: 50 }, { reps, loadPct: 70 }];
        return fx;
      };
      assertPasses(run(ramp(3)));
      for (const reps of [null, 0, 2.5]) assertBlocked(run(ramp(reps)), ['A0', 'tr-C0000001-1', 'back_squat']);
    });
  });
});

describe('C19 effort targets and failure (block)', () => {
  test('a failure-low-risk isolation may end at 0 RIR for an intermediate', () => {
    const fx = baseFixture();
    setEffort(fx, 'B4', 0, 2);
    assertPasses(run(fx));
  });

  test('a failure-low-risk accessory compound, not a heavy compound, may end at 0 RIR', () => {
    const fx = baseFixture();
    setEffort(fx, 'A3', 0, 2);
    assertPasses(run(fx));
  });

  test('0 RIR on an entry whose failure is not low-risk blocks', () => {
    const fx = baseFixture();
    setEffort(fx, 'A4', 0, 2);
    assertBlocked(run(fx), ['A4', 'tr-C0000005-1', 'lateral_raise']);
  });

  test('0 RIR for a beginner blocks', () => {
    const fx = asLevel(baseFixture(), 'beginner');
    setEffort(fx, 'B4', 0, 2);
    assertBlocked(run(fx), ['B4', 'tr-C000000A-1', 'dumbbell_curl']);
  });

  test('a heavy compound (a main entry) below effort.heavyCompoundMinRir blocks', () => {
    const fx = baseFixture();
    setEffort(fx, 'A2', 0, 2);
    assertBlocked(run(fx), ['A2', 'tr-C0000003-1', 'bench_press']);
  });

  test('rirMin above rirMax blocks', () => {
    const fx = baseFixture();
    setEffort(fx, 'A3', 2, 1);
    assertBlocked(run(fx), ['A3', 'tr-C0000004-1', 'seated_cable_row']);
  });

  test('a base target outside effort.hypertrophyRir blocks (4-4 with no addition)', () => {
    const fx = baseFixture();
    setEffort(fx, 'A3', 4, 4);
    assertBlocked(run(fx), ['A3', 'tr-C0000004-1', 'seated_cable_row']);
  });

  test('an effort above effort.rirCap without an overlay blocks', () => {
    const fx = baseFixture();
    setEffort(fx, 'A3', 3, 5);
    assertBlocked(run(fx), ['A3', 'tr-C0000004-1', 'seated_cable_row']);
  });

  test('a pain-reduction overlay lifts effort (+2 RIR) and lowers load on the grid; the plan still passes', () => {
    const fx = baseFixture();
    fx.mode = 'recalc';
    const t = trackOf(fx, 'A2');
    t.state = 'PAIN_HOLD';
    fx.plan.overlays['ov-0001'] = {
      id: 'ov-0001', kind: 'PAIN_REDUCTION', scope: { tracks: [t.trackId] }, effects: { setsBp: 10000, loadBp: 8000, rirAdd: 2 },
      expires: null, progress: { sessions: 0 }, appliedIn: 2, appliedAt: '2026-11-22T10:00:00Z',
      reason: { code: 'PAIN_REPORTED', params: { checkinVersion: 2 } },
    };
    assertPasses(run(fx));
  });
});

describe('C20 free account (block)', () => {
  test('two routines plus two others make 4 and pass on a free account', () => {
    const fx = baseFixture();
    Object.assign(fx, { account: { isPro: false }, retiredCount: 2 });
    assertPasses(run(fx));
  });

  test('two routines plus three others make 5 and block on a free account', () => {
    const fx = baseFixture();
    Object.assign(fx, { account: { isPro: false }, retiredCount: 3 });
    assertBlocked(run(fx));
  });

  test('a Pro account has no routine limit', () => {
    const fx = baseFixture();
    Object.assign(fx, { account: { isPro: true }, retiredCount: 10 });
    assertPasses(run(fx));
  });
});

describe('C21 must-includes (decision)', () => {
  test('a must-include in the plan passes', () => {
    const fx = baseFixture();
    fx.profile.preferences.mustInclude = ['bench_press'];
    assertPasses(run(fx));
  });

  test('an available must-include with no slot is MUST_INCLUDE_NO_SLOT for its entry', () => {
    const fx = baseFixture();
    fx.profile.preferences.mustInclude = ['hip_thrust'];
    assertOpen(run(fx), [['MUST_INCLUDE_NO_SLOT', { entryId: 'hip_thrust' }]]);
    accept(fx, 'MUST_INCLUDE_NO_SLOT', { entryId: 'hip_thrust' });
    assertPasses(run(fx));
  });

  test('accepting one must-include relaxes no other', () => {
    const fx = baseFixture();
    fx.profile.preferences.mustInclude = ['hip_thrust', 'reverse_fly'];
    accept(fx, 'MUST_INCLUDE_NO_SLOT', { entryId: 'hip_thrust' });
    assertOpen(run(fx), [['MUST_INCLUDE_NO_SLOT', { entryId: 'reverse_fly' }]]);
  });

  test('a must-include the pool removed is MUST_INCLUDE_UNAVAILABLE', () => {
    const fx = baseFixture();
    fx.profile.preferences.mustInclude = ['pull_up'];
    fx.profile.equipment.exclude = ['pull_up_bar'];
    assertOpen(run(fx), [['MUST_INCLUDE_UNAVAILABLE', { entryId: 'pull_up' }]]);
  });
});

describe('C22 payload shape (block)', () => {
  test('a routine title over 100 characters blocks', () => {
    const fx = baseFixture();
    sessionOf(fx, 'A').title = `A - Full Body ${'x'.repeat(90)}`;
    assertBlocked(run(fx));
  });

  test('a routine title that is not "<key> - <kind label>" blocks', () => {
    const fx = baseFixture();
    sessionOf(fx, 'B').title = 'Session B';
    assertBlocked(run(fx));
  });

  test('a rest that is not a whole number of seconds blocks', () => {
    const fx = baseFixture();
    slotOf(fx, 'A1').restSeconds = 150.5;
    assertBlocked(run(fx), ['A1', 'romanian_deadlift']);
  });

  test('a plan name with a Markdown marker fails in build mode', () => {
    const fx = baseFixture();
    fx.profile.planName = 'Full Body #2';
    assertBlocked(run(fx));
  });
});

describe('C23 progression invariants (block)', () => {
  test('a double track whose range is not [lo, top(L)] blocks', () => {
    const fx = baseFixture();
    trackOf(fx, 'A2').rx.repRange = [8, 13];
    assertBlocked(run(fx), ['A2', 'tr-C0000003-1', 'bench_press']);
  });

  test('a range top(L) widens must be shown widened: the lateral raise at 10 kg shows 10-21, not 10-20', () => {
    const fx = baseFixture();
    trackOf(fx, 'A4').rx.repRange = [10, 20];
    assertBlocked(run(fx), ['A4', 'tr-C0000005-1', 'lateral_raise']);
  });

  test('a target outside [lo, top] blocks', () => {
    const fx = baseFixture();
    trackOf(fx, 'A2').rx.target = 13;
    assertBlocked(run(fx), ['A2', 'tr-C0000003-1', 'bench_press']);
  });

  test('a calibrating track shows its base range; a widened one blocks', () => {
    const fx = baseFixture();
    const t = trackOf(fx, 'A4');
    Object.assign(t, { state: 'CALIBRATING', confidence: null });
    t.rx.load = null;
    t.rx.repRange = [10, 21];
    assertBlocked(run(fx), ['A4', 'tr-C0000005-1', 'lateral_raise']);
  });

  test('two slots of one template prescribed the same way share one track', () => {
    const fx = baseFixture();
    fx.plan = buildPlan([
      BASE_SESSIONS[0],
      { key: 'B', kind: 'FB', slots: BASE_SESSIONS[1].slots.map((s) => (s[0] === 'B1' ? ['B1', 'romanian_deadlift', 150, anchor('hip')] : s)) },
    ]);
    assert.deepEqual(fx.plan.tracks['tr-C0000002-1'].slots, ['A1', 'B1']);
    assertPasses(run(fx));
  });

  test('an active slot on a retired track blocks', () => {
    const fx = baseFixture();
    trackOf(fx, 'B4').state = 'RETIRED';
    assertBlocked(run(fx), ['B4', 'tr-C000000A-1', 'dumbbell_curl']);
  });

  test('a slot whose track does not exist fails closed', () => {
    const fx = baseFixture();
    slotOf(fx, 'B4').trackId = 'tr-NOTRACK-1';
    failsClosed(() => run(fx));
  });
});

describe('C24 order (info, never blocks)', () => {
  test('a muscle focus trained after other non-priority work is an info finding', () => {
    const plan = (focusFirst) => {
      const fx = baseFixture();
      fx.mode = 'recalc';
      fx.profile.focus = { kind: 'muscle', muscles: ['chest'], preferEmphasis: [] };
      if (focusFirst) {
        for (const [key, first] of [['A', 'A2'], ['B', 'B2']]) {
          const s = sessionOf(fx, key);
          s.slots = [s.slots.find((x) => x.key === first), ...s.slots.filter((x) => x.key !== first)];
        }
      }
      return fx;
    };
    const late = run(plan(false));
    const early = run(plan(true));
    assertPasses(late);
    assertPasses(early);
    const earlyKeys = new Set(early.findings.map((f) => `${f.severity} ${keyOf(f)}`));
    const extra = late.findings.filter((f) => !earlyKeys.has(`${f.severity} ${keyOf(f)}`));
    assert.ok(extra.length > 0, 'the late focus is reported');
    assert.ok(extra.every((f) => f.severity === 'info'), extra.map(keyOf).join('; '));
  });
});

describe('C25 training days (block)', () => {
  test('more active sessions than training days block', () => {
    const fx = baseFixture();
    fx.profile.schedule.days = 1;
    assertBlocked(run(fx));
  });

  test('a retired session does not count, and its slots are not checked', () => {
    const fx = baseFixture();
    fx.mode = 'recalc';
    const retired = makeTrack('bench_press', ['C0']);
    Object.assign(retired, { trackId: 'tr-C0000003-2', state: 'RETIRED' });
    fx.plan.tracks['tr-C0000003-2'] = retired;
    fx.plan.sessions.push({
      key: 'C', title: 'C - Full Body', kind: 'FB', status: 'retired', agreedCount: 1, userRoutineLines: [],
      slots: [{ ...makeSlot('C0', 'bench_press', 120, anchor('push')), trackId: 'tr-C0000003-2' }],
    });
    assertPasses(run(fx));
  });

  test('a custom layout with more sessions than training days blocks', () => {
    const fx = baseFixture();
    fx.profile.planType = 'custom';
    fx.profile.customSessions = [{ kind: 'FB' }, { kind: 'FB' }];
    assertPasses(run(fx));
    fx.profile.customSessions.push({ kind: 'FB' });
    assertBlocked(run(fx));
  });
});

describe('C27 derived profile fields (block)', () => {
  test('a conservative reason the answers imply must be stored: physical job', () => {
    const fx = baseFixture();
    fx.profile.lifestyle.physicalJob = true;
    assertBlocked(run(fx));
    fx.profile.conservative = { value: true, reasons: ['physical_job'] };
    assertPasses(run(fx));
  });

  test('a forgotten minor reason blocks', () => {
    const fx = baseFixture();
    fx.profile.population = { ageRange: 'under_18', ageYears: 16 };
    assertBlocked(run(fx));
  });

  test('a stored health flag that no answer implies blocks', () => {
    const fx = baseFixture();
    fx.profile.health = { ...fx.profile.health, flag: true, clearance: 'recommended' };
    fx.profile.conservative = { value: true, reasons: ['health_flag'] };
    for (const s of allSlots(fx)) setEffort(fx, s.key, 2, 3);
    assertBlocked(run(fx));
  });
});

describe('slots outside the database (8.11): C1, C2, C4 and what the anatomy override sets', () => {
  const PULLOVER_SLOT = ['A4', PULLOVER.id];

  test('a managed slot whose template the synced catalog lists with a plannable type and a confirmed override passes', () => {
    assertPasses(run(pulloverFixture()));
  });

  test('C1: a template the synced catalog does not list blocks', () => {
    const fx = pulloverFixture();
    fx.catalog.templates = [];
    assertBlocked(run(fx), PULLOVER_SLOT);
  });

  test('C1: a template whose catalog type plans never use blocks', () => {
    const fx = pulloverFixture();
    fx.catalog.templates[0].type = 'distance_duration';
    assertBlocked(run(fx), PULLOVER_SLOT);
  });

  test('C1: a managed slot needs a confirmed anatomy override; the user\'s unmanaged exercise needs none, but its template listed', () => {
    const fx = pulloverFixture();
    fx.links.overrides = {};
    assertBlocked(run(fx), PULLOVER_SLOT);
    const own = withOwnExercise(baseFixture(), 'B', 'B5');
    own.mode = 'recalc';
    assertPasses(run(own));
    own.catalog.templates = [];
    assertBlocked(run(own), ['B5', BAND_ROW.id]);
  });

  test('C2: while an injury is reported, every reported region must be in the slot\'s clearedRegions', () => {
    const fx = withKneeInjury(pulloverFixture());
    assertBlocked(run(fx), PULLOVER_SLOT);
    slotOf(fx, 'A4').clearedRegions = ['knee'];
    assertPasses(run(fx));
    withShoulderInjury(fx);
    assertBlocked(run(fx), PULLOVER_SLOT);
    slotOf(fx, 'A4').clearedRegions = ['knee', 'shoulder'];
    assertPasses(run(fx));
  });

  test('C2 holds for the user\'s unmanaged exercise as well', () => {
    const fx = withOwnExercise(withKneeInjury(baseFixture()), 'B', 'B5');
    fx.mode = 'recalc';
    assertBlocked(run(fx), ['B5', BAND_ROW.id]);
    slotOf(fx, 'B5').clearedRegions = ['knee'];
    assertPasses(run(fx));
  });

  test('C4: it is checked against must-exclude and bans by its template', () => {
    const excluded = pulloverFixture();
    excluded.profile.preferences.mustExclude = [PULLOVER.id];
    assertBlocked(run(excluded), PULLOVER_SLOT);
    const banned = pulloverFixture();
    banned.profile.overrides.ban = [PULLOVER.id];
    assertBlocked(run(banned), PULLOVER_SLOT);
  });

  test('its volume counts through the override, not Hevy\'s muscle group: a fly Hevy files under shoulders brings chest to 10', () => {
    // Bench at 2 sets: chest 2 + incline 5 + fly 3 = 10, the floor; push 10, pull 10. With 2 fly sets chest is at 9.
    const fx = withTransient(baseFixture(), FLY, { grid: STACK, load: 2000, range: [10, 15], target: 12, rest: 120 });
    setSets(fx, 'A2', 2);
    assertPasses(run(fx));
    setSets(fx, 'A4', 2);
    assertOpen(run(fx), [['VOLUME_BELOW_FLOOR', { muscle: 'chest' }]]);
  });

  describe('a small-isolation override (side delts, shoulder abduction)', () => {
    // 10 kg on the dumbbell list: need = ceil((1,250 x 41 - 1,000 x 31) / 1,000) = 21 reps, under the cap of 30.
    const raise = (range, rest) => withTransient(baseFixture(), RAISE, { grid: DUMBBELLS, load: 1000, range, target: 14, rest });
    const RAISE_TRACK = ['A4', `tr-${RAISE.id}-1`, RAISE.id];

    test('sets the rep class: the range shows 10-21 and may end at 30, not 31 (rest 120 is in either rest range)', () => {
      const fx = raise([10, 20], 120);
      assert.deepEqual(trackOf(fx, 'A4').rx.repRange, [10, 21]);
      assertPasses(run(fx));
      assertPasses(run(raise([10, 30], 120)));
      assertBlocked(run(raise([10, 31], 120)), RAISE_TRACK);
    });

    test('sets the rest class: isolation, 60-120 s', () => {
      assertPasses(run(raise([10, 20], 60)));
      assertOpen(run(raise([10, 20], 150)), [['REST_OUTSIDE_RANGE', { session: 'A', slot: 'A4' }]]);
    });
  });

  test('C15 checks its loads on its track\'s grid', () => {
    const fx = pulloverFixture();
    trackOf(fx, 'A4').rx.load = 2100;
    assertBlocked(run(fx), ['A4', `tr-${PULLOVER.id}-1`, PULLOVER.id]);
  });

  test('its SWAP line names pool entries of the override\'s pattern sharing a primary; with none it is an info finding only', () => {
    const only = (a, b) => {
      const keys = new Set(b.findings.map((f) => `${f.severity} ${keyOf(f)}`));
      return a.findings.filter((f) => !keys.has(`${f.severity} ${keyOf(f)}`));
    };
    const noSwapFor = (extra) => extra.length > 0 && extra.every((f) => f.severity === 'info') && extra.some((f) => names(f, PULLOVER_SLOT));
    // The pool's other lats exercises (row, pulldown, dumbbell row) have other patterns.
    const none = run(pulloverFixture());
    const fx = pulloverFixture();
    addEntry(fx, 'straight_arm_pulldown');
    const some = run(fx);
    assertPasses(none);
    assertPasses(some);
    assert.deepEqual(only(some, none).map(keyOf), []);
    assert.ok(noSwapFor(only(none, some)), only(none, some).map(keyOf).join('; '));
    fx.profile.overrides.ban = ['straight_arm_pulldown'];
    const banned = run(fx);
    assertPasses(banned);
    assert.ok(noSwapFor(only(banned, some)), only(banned, some).map(keyOf).join('; '));
  });
});

describe('the stamp: inputsHash, stampFor and stampMatches (section 9 "Stamp")', () => {
  const stamped = (fx, ctx) => ({
    schema: 'plan/1', planId: 'full-body-2x', name: fx.profile.planName, profile: fx.profile, prescription: fx.plan,
    validation: { ...stampFor(fx.plan, ctx), passed: true, at: '2026-11-24T10:00:00Z' },
  });

  test('stampFor gives the prescription\'s content hash, the inputs hash and the versions', () => {
    const fx = baseFixture();
    const ctx = ctxOf(fx);
    const stamp = stampFor(fx.plan, ctx);
    assert.deepEqual(Object.keys(stamp).sort(), STAMP_FIELDS);
    assert.equal(stamp.planSha256, contentHash(fx.plan));
    assert.match(stamp.inputsSha256, /^sha256:[0-9a-f]{64}$/);
    assert.equal(stamp.inputsSha256, inputsHash(ctx));
    assert.equal(stamp.rulesVersion, RULES_FILE.rulesVersion);
    assert.equal(stamp.databaseVersion, '1.0.0');
    assert.ok(typeof stamp.validatorVersion === 'string' && stamp.validatorVersion.length > 0);
  });

  test('a failing plan gets no stamp', () => {
    const fx = baseFixture();
    setSets(fx, 'A2', 4);
    assert.equal(run(fx).stamp, null);
  });

  test('inputsHash is deterministic and independent of key order', () => {
    const ctx = ctxOf(baseFixture());
    assert.equal(inputsHash(ctxOf(baseFixture())), inputsHash(ctx));
    assert.equal(inputsHash(Object.fromEntries(Object.entries(ctx).reverse())), inputsHash(ctx));
  });

  test('inputsHash changes with the profile, the rules, the database, the taxonomy version, the phrasebook and isPro', () => {
    const base = inputsHash(ctxOf(baseFixture()));
    const changes = {
      profile: (fx) => { fx.profile.sessionCapMin = 74; },
      rules: (fx) => { fx.rules = { 'notes.routineBudgetChars': 599 }; },
      database: (fx) => { entryOf(fx, 'bench_press').name = 'Bench Press (Barbell) 2'; },
      taxonomy: (fx) => { fx.taxonomy = { ...TAXONOMY, taxonomyVersion: '9.9.9' }; },
      phrasebook: (fx) => { fx.phrasebook = { lang: 'de', hash: `sha256:${'a'.repeat(64)}`, phrases: { 'label.DO': 'MACHEN:' } }; },
      isPro: (fx) => { fx.account = { isPro: false }; },
    };
    for (const [name, change] of Object.entries(changes)) {
      const fx = baseFixture();
      change(fx);
      assert.notEqual(inputsHash(ctxOf(fx)), base, name);
    }
  });

  test('stampMatches accepts a plan stamped for its prescription and the current inputs', () => {
    const fx = baseFixture();
    const ctx = ctxOf(fx);
    assert.equal(stampMatches(stamped(fx, ctx), ctx), true);
  });

  test('stampMatches rejects a prescription changed after stamping', () => {
    const fx = baseFixture();
    const ctx = ctxOf(fx);
    const plan = stamped(fx, ctx);
    slotOf(fx, 'A1').restSeconds = 135;
    assert.equal(stampMatches(plan, ctx), false);
  });

  test('stampMatches rejects a changed profile, rules file, database, taxonomy, phrasebook or Pro status', () => {
    const changes = {
      'a shorter cap': (fx) => { fx.profile.sessionCapMin = 74; },
      'a new injury': (fx) => { fx.profile.injuries.push(injury('wrist')); },
      'lost equipment': (fx) => { fx.profile.equipment.exclude = ['ez_bar']; },
      'an edited rules file': (fx) => { fx.rules = { 'notes.routineBudgetChars': 599 }; },
      'a database release': (fx) => { entryOf(fx, 'lat_pulldown').note.cues = ['Pull to the chest', 'Control the way up']; },
      'a taxonomy release': (fx) => { fx.taxonomy = { ...TAXONOMY, taxonomyVersion: '9.9.9' }; },
      'a new phrasebook': (fx) => { fx.phrasebook = { lang: 'de', hash: `sha256:${'b'.repeat(64)}`, phrases: {} }; },
      'a lapsed Pro subscription': (fx) => { fx.account = { isPro: false }; },
    };
    for (const [name, change] of Object.entries(changes)) {
      const fx = baseFixture();
      const plan = stamped(fx, ctxOf(fx));
      change(fx);
      assert.equal(stampMatches(plan, ctxOf(fx)), false, name);
    }
  });

  test('a re-synced catalog invalidates the stamp only through a template of the plan, not one a SWAP line names', () => {
    const fx = baseFixture();
    const plan = stamped(fx, ctxOf(fx));
    fx.unavailable = { chest_press_machine: 'not_found' };
    assert.equal(stampMatches(plan, ctxOf(fx)), true, 'chest press machine is named only by SWAP lines');
    fx.unavailable = { lat_pulldown: 'not_found' };
    assert.equal(stampMatches(plan, ctxOf(fx)), false, 'the lat pulldown is a slot of the plan');
  });

  test('stampMatches rejects a plan without a stamp', () => {
    const fx = baseFixture();
    const ctx = ctxOf(fx);
    assert.equal(stampMatches({ ...stamped(fx, ctx), validation: null }, ctx), false);
  });
});

describe('purity and failing closed', () => {
  test('the same inputs give the same result', () => {
    assert.deepEqual(run(baseFixture()), run(baseFixture()));
    const fx = baseFixture();
    setSets(fx, 'A2', 4);
    setSets(fx, 'B3', 4);
    const again = baseFixture();
    setSets(again, 'A2', 4);
    setSets(again, 'B3', 4);
    assert.deepEqual(run(fx), run(again));
  });

  test('validatePlan never edits its inputs: frozen plan, profile and entries validate and stay byte-identical', () => {
    const fx = baseFixture();
    const before = canonicalJson({ plan: fx.plan, profile: fx.profile, entries: fx.entries });
    deepFreeze(fx.plan);
    deepFreeze(fx.profile);
    deepFreeze(fx.entries);
    assertPasses(run(fx));
    assert.equal(canonicalJson({ plan: fx.plan, profile: fx.profile, entries: fx.entries }), before);
  });

  test('an unknown mode fails closed', () => {
    const fx = baseFixture();
    fx.mode = 'deploy';
    failsClosed(() => run(fx));
  });
});
