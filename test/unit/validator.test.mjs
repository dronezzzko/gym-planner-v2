// Unit tests for engine/plan/validate.mjs, the plan validator (DESIGN.md 4.12, section 9 checks C1 to C27, 13.2;
// BRIEF §11 "Plan validator"; D-018). Expected values come from the design and from hand calculation with its formulas
// (node as a calculator), never from running the validator.
//
// Readings of points the design leaves open (each is listed in the package report):
// - The plan argument is a Prescription ({sessions, tracks, overlays, planState}) and ctx is 4.12's context:
//   ctx.phrasebook is null for an English plan (plan.versions.phrasebook); ctx.taxonomy is data/taxonomy.json as
//   loadTaxonomy returns it; ctx.db is the in-memory Database of DESIGN.md section 4; ctx.retiredCount counts the other
//   routines already in the account (C20); ctx.catalog and ctx.links are the synced catalog (6d catalog.json) and the
//   user's links with their anatomy overrides ([TAX 4.3]), which serve slots outside the database (8.11).
// - Findings carry section 9's codes and scopes ("Codes"): a test names the code and the exact scope, and a reason only
//   where one reason alone can apply. Where two named codes fit one fault (a rest of 150.5 s is neither a whole number
//   of seconds, C22, nor on Hevy's grid, C16) the test accepts either.
// - ValidationResult.blocking names the code of every unaccepted block or decision finding and is empty exactly when the
//   plan passes; passed and blocking leave out C14's NOTE_AT_CAP, which blocks only its routine's write (section 9, 4.12).
//   SUPERSET_SOURCE on a slot outside a pair is scoped {session, slots: [that slot]}.
// - In recalc and rollback mode the preview passes userOwned and written (4.12). Where a test does not set them, ctxOf
//   supplies no line the user owns and, for every managed note of an active session, the merge's measure of a note far
//   below notes.hardCapChars that holds no STOP line of ours, so every note qualifies for the STOP line, as at a build
//   that creates its routines.
// - C14 with carried-over HOW and SWAP lines: each case is built so that both readings of 10.6 (the validator re-runs
//   the triggers and renders the line again, or it rejects a carried line whose recorded inputs are no longer safe)
//   give the same verdict: wherever a fresh render would be needed, the entry's database text makes it too long.
// - A slot outside the database (8.11): its must-exclude and ban check "by template" finds the template id in those
//   lists (the profile schema allows entry ids only). It has no setup class, so its fixtures fit the cap with any
//   transition time. An unmanaged slot references a track, as plan.schema.json requires of every slot, and counts
//   toward time, sets and volume through it (section 9 "Unmanaged slots"); its effort is not prescribed, so of C3 only
//   the skill and fatigue rule reads it.
// - A duration or carry track prescribes rx.durationSec or rx.distanceM, whole seconds or metres per set ([PRO 2.10,
//   2.23]), with no rep range in base or rx. C5 times such sets on their base, which progression never moves (8.3;
//   section 9 "time on base ranges"): G5's 30-45 s for a trunk duration and, for a carry, half the entry's cap on
//   progression.carry's step ([GEN 2.7], [PRO 2.23]). A carry's track stores the compound row's effort of the level
//   with [GEN 2.7]'s adjustments (6c), which only C2's extra reserve reads.
// - C2's extra reserve: at stress 2 or more the RIR lower bound is at least the lower bound of the generator's effort
//   for the slot's method, category and entry without the injury, plus effort.injuryExtraRir.add, capped at
//   effort.rirCap (the effort the re-fit gives, [PRO 2.22] step 4). A fixture whose verdict depends on it gives the
//   entries per-goal defaults equal to the rules' effort for the level, so the entry's defaults cannot move it.
// - COVERAGE_GAP names its pair in session order; the pair of a one-session plan is that session alone ([A]).
// - C14's NOTE_AT_CAP (10.2): a stored DO line equal to this run's DO line in either of its compaction forms (the long
//   phrases of levels 0 and 1, the short ones of levels 2 and 3) is unchanged, since a change of level alone changes
//   nothing DO prescribes; a missing stored HOW hides a safety change when the slot must carry a caution (C2), and
//   otherwise hides none.
// - A load grid in the plan that the load maths refuses (4.7 GRID_INVALID) fails C15 for its track (LOAD_NOT_ROUND
//   {trackId}; the design names no other code), and validatePlan returns that failed result instead of throwing.
// - Accepted amounts (Stage 6 review findings P5-06 and P2-04): an accepted C8 decision records the weekly sets under
//   the floor or over the ceiling as its value, so one shortfall measure covers both a lower count and a higher floor
//   (the same shortfall under a higher floor stays covered); a decision without a value, as recorded before amounts
//   were, still relaxes by code and scope. An accepted CAP_TOO_SHORT records the session's estimate in seconds and
//   relaxes it only within the cap itself (the margin of budgetSec is the planner's allowance for its estimate, the
//   cap the user's hard constraint); without a value it relaxes nothing, as before.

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

function makeRules(overrides = {}) {
  const raw = structuredClone(RULES_FILE);
  for (const [key, value] of Object.entries(overrides)) {
    if (!Object.hasOwn(raw.parameters, key)) throw new Error(`test rules override names an unknown key: ${key}`);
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
  {
    id: 'weighted_pull_up', title: 'Pull Up (Weighted)', templateId: 'C0000025', type: 'bodyweight_weighted', pattern: 'pull_vertical',
    primary: ['lats'], secondary: ['upper_back', 'biceps'], liftFamily: 'pull_up', cls: 'bodyweight',
    requires: [['pull_up_bar'], ['dip_belt', 'dumbbells']], setup: 'low', skill: 'moderate', stability: 'medium', fatigue: 'medium',
    joints: { shoulder: 2, elbow: 1 }, tags: ['hanging'], cautions: [['wpu_range', 'shoulder', 'Stop short of a full hang.']],
    swaps: [['pull_up', 'easier']], note: ['Hang with straight arms', 'Pull the chest to the bar', 'Lower all the way'],
  },
];

const TEST_ONLY_ENTRIES = new Set(['triceps_pushdown', 'long_title_press', 'plank', 'suitcase_hold', 'farmers_walk', 'straight_arm_pulldown', 'weighted_pull_up']);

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
    bodyweightFraction: type === 'reps_only' || type === 'bodyweight_weighted' ? 0.95 : null, loadModel: 'standard', durationKind: x.durationKind ?? null,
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
    unit: spec.grid?.unit ?? 'kg', method: 'double', role: e.role, unilateral: e.unilateral,
    base: { sets: spec.sets, repRange: [...spec.range], effort: { rirMin: 1, rirMax: 2 } },
    rx: { load: spec.load, sets: spec.sets, repRange: [...spec.range], target: spec.target, effort: { rirMin: 1, rirMax: 2 }, topSet: null, backoff: null },
    grid: structuredClone(spec.grid), repsCap: e.repsCap,
  });
  if (spec.load === null) track.confidence = null;
  refreshTop(track);
  return track;
}

// A duration or carry track ([PRO 2.10, 2.23]): whole seconds or metres per set, no reps. Its effort is the
// intermediate's trunk row (duration) or, for a carry, the compound row rx.doubleCompound.rirOther that 6c stores.
function timedTrack(entryId, slots, { method, sets = 3, durationSec = null, distanceM = null, load = null, grid = null, effort = [1, 2] }) {
  const e = ENTRY_BY_ID[entryId];
  const [rirMin, rirMax] = effort;
  const rx = { load, sets, repRange: null, target: null, effort: { rirMin, rirMax }, topSet: null, backoff: null };
  if (durationSec !== null) rx.durationSec = durationSec;
  if (distanceM !== null) rx.distanceM = distanceM;
  return trackShell({
    trackId: trackIdOf(entryId), slots: [...slots], entryId, templateId: e.hevy.templateId, templateType: e.hevy.type,
    unit: grid?.unit ?? 'kg', method, role: e.role, unilateral: e.unilateral,
    base: { sets, repRange: null, effort: { rirMin, rirMax } }, rx, grid: grid === null ? null : structuredClone(grid),
    repsCap: e.repsCap,
  });
}

function makeSlot(key, entryId, rest, origin = { slotType: 'volume' }) {
  const e = ENTRY_BY_ID[entryId];
  return {
    key, entryId, templateId: e.hevy.templateId, templateType: e.hevy.type, trackId: trackIdOf(entryId), managed: true,
    noteMode: 'generated', origin, scheme: 'double', warmups: [], restSeconds: rest, restSource: 'plan', supersetGroup: null,
    supersetSource: 'plan', cautionIds: [], extraRir: 0, alternatives: [], because: 'tier', clearedRegions: [],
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

// The base plan: an intermediate's two-day full-body plan, five exercises per session, 82-minute cap.
// Time [GEN 2.8]: A = 300 + squat 915 (120 + 5 x 39 + 4 x 150) + RDL 885 + bench 825 (120 + 5 x 45 + 4 x 120) + row 735
// + lateral raise 420 (60 + 3 x 60 + 2 x 90) = 4,080 s; B = 300 + 885 + 885 + 765 + 735 + curl 397.5 = 3,967.5 s. The
// profile writes no ramp sets (warmupSets false), so the routine note describes 2 before the first loaded upper-body and
// the first loaded lower-body compound (DESIGN.md 8.5, D-062: A's squat and bench press, B's leg press and incline
// press), which C5 counts at 90 s each: 360 s a session, so A = 4,440 s and B = 4,327.5 s against a budget of (82 - 5) x
// 60 = 4,620 s, the room of 180 and 292.5 s the plan had at 75 minutes before described ramp sets were timed (Stage 6
// P8-03). A session time below that names no ramp sets is without them; C5 adds them. Volume: quads, glutes, hamstrings, chest, upper back and lats each 10 sets a week (the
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
    goals: ['mass'], schedule: { days: 2, reliable: true }, sessionCapMin: 82, exercisesPerSession: 5, focus: null, injuries: [],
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
  for (const e of sorted) if (e.hevy.templateId !== undefined && !byTemplate.has(e.hevy.templateId)) byTemplate.set(e.hevy.templateId, e.id);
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

// The merge's measure of a managed note (4.18 NoteWritten) far below notes.hardCapChars with no STOP line of ours: the
// note qualifies for the STOP line at every step of 10.1's order.
const ROOMY = Object.freeze({ capped: false, hasStop: false, withStop: 500 });

function roomyWritten(plan) {
  const written = {};
  for (const s of plan.sessions.filter((x) => x.status === 'active')) {
    written[s.key] = Object.fromEntries(s.slots.filter((x) => x.managed).map((x) => [x.key, { ...ROOMY }]));
  }
  return written;
}

const CTX_PASSED = ['pushed', 'userOwned', 'written', 'held', 'catalog', 'links', 'refreshNotes', 'noteVersion', 'runAt', 'asOf'];

function ctxOf(fx) {
  const db = makeDb(fx.entries);
  const ctx = {
    profile: fx.profile, db, rules: makeRules(fx.rules), taxonomy: fx.taxonomy ?? TAXONOMY, resolution: makeResolution(db, fx.unavailable),
    account: fx.account, phrasebook: fx.phrasebook, retiredCount: fx.retiredCount, mode: fx.mode,
  };
  for (const key of CTX_PASSED) if (fx[key] !== undefined) ctx[key] = fx[key];
  if (fx.mode === 'recalc' || fx.mode === 'rollback') {
    ctx.userOwned ??= {};
    ctx.written ??= roomyWritten(fx.plan);
  }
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

// DESIGN.md 8.12 medicalPrescription (D-052, Stage 6 P6-01): under a medical conservative reason every rep range starts
// at the low end of rx.doubleCompound.beginner (8-12), a lower double range moving up with its width inside the cap, as
// the generator and the re-fit prescribe it: the base plan's 6-10 compounds become 8-12, the target its new floor.
const MEDICAL_FLOOR = 8;

function withMedicalRanges(fx) {
  for (const t of Object.values(fx.plan.tracks)) {
    if (t.method !== 'double' || !Array.isArray(t.base.repRange) || t.base.repRange[0] >= MEDICAL_FLOOR) continue;
    const [lo, hi] = t.base.repRange;
    const cap = Math.min(t.repsCap, repClassLimit(t.entryId));
    t.base.repRange = [MEDICAL_FLOOR, Math.min(cap, hi + MEDICAL_FLOOR - lo)];
    t.rx.target = Math.max(t.rx.target, MEDICAL_FLOOR);
    refreshTop(t);
  }
  return fx;
}

// Health flag (8.12): any screen answer true; conservative reason health_flag (medical: beginner band, floors x 0.75,
// the medical prescription's ranges); clearance recommended; C3 needs every RIR lower bound at least 2.
// Under the health flag the routine note prescribes a cool-down, and C5 counts it once per session at time.cooldownSec
// (D-081; Stage 6 P6L-01): 5 minutes. So the flagged lifter's cap is the base fixture's plus those minutes, the plain
// cap and an accepted CAP_OVERRIDE alike, and the C3, C18 and C19 tests built on this fixture keep the room the base
// plan has; C5's own tests below count the cool-down against the base cap.
const COOLDOWN_MIN = RULES_FILE.parameters['time.cooldownSec'].value / 60;

function withHealthFlag(fx) {
  fx.profile.health = {
    screen: { heartCondition: true, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false },
    flag: true, clearance: 'recommended',
  };
  fx.profile.conservative = { value: true, reasons: ['health_flag'] };
  fx.profile.sessionCapMin += COOLDOWN_MIN;
  for (const d of fx.profile.acceptedDecisions) if (d.code === 'CAP_OVERRIDE') d.value += COOLDOWN_MIN;
  for (const s of allSlots(fx)) setEffort(fx, s.key, 2, 3);
  return withMedicalRanges(fx);
}

function asMinor(fx) {
  fx.profile.population = { ageRange: 'under_18', ageYears: 16 };
  fx.profile.conservative = { value: true, reasons: ['minor'] };
  fx.profile.health.clearance = 'recommended';
  for (const s of allSlots(fx)) setEffort(fx, s.key, 2, 3);
  return withMedicalRanges(fx);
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

// A superset of the given slots, numbered `group`: the first member rests `firstRest` (0 in a pair the plan laid out),
// the last the round rest; `source` says who formed it (6c supersetSource: plan for the generator's, a restructure's
// or a build's forcePair pair, user for a pair adopted from the app).
function pairUp(fx, first, second, group = 0, roundRest = 90, { source = 'plan', firstRest = 0 } = {}) {
  Object.assign(slotOf(fx, first), { supersetGroup: group, restSeconds: firstRest, supersetSource: source });
  Object.assign(slotOf(fx, second), { supersetGroup: group, restSeconds: roundRest, supersetSource: source });
  return fx;
}

// Squat as top set plus back-off ([PRO 4.1]): one top set 3-5 and four back-off sets 5-6 at 90 kg (the back-off load
// follows the top load by the e1RM relation; the plan file no longer stores a back-off percentage, 8.1 change 81); five
// working sets, so quads keep 10 sets; time 120 + 27 + 4 x 31.5 + 4 x 180 = 993 s, A = 4,158 s (4,518 s with its
// described ramp sets).
function squatTopSet(fx, topRange = [3, 5], backoffRange = [5, 6]) {
  Object.assign(slotOf(fx, 'A0'), { scheme: 'top_backoff', restSeconds: 180 });
  const t = trackOf(fx, 'A0');
  t.method = 'top_backoff';
  t.base = { sets: 5, repRange: [...topRange], effort: { rirMin: 1, rirMax: 2 } };
  t.rx = {
    load: 10000, sets: 5, repRange: [...topRange], target: 4, effort: { rirMin: 1, rirMax: 2 },
    topSet: { repRange: [...topRange], target: 4 }, backoff: { sets: 4, repRange: [...backoffRange], load: 9000 },
  };
  return fx;
}

// The squat on a linear track at fixed reps [R, R] ([PRO 2.8]; rx.linear: R 5 for strength, else 8; RIR 2-3); five sets
// keep quads at 10. Time: 120 + 5 x (15 + 3R) + 4 x rest.
function squatLinear(fx, reps, rest) {
  Object.assign(slotOf(fx, 'A0'), { scheme: 'linear', restSeconds: rest });
  const t = trackOf(fx, 'A0');
  t.method = 'linear';
  t.base = { sets: 5, repRange: [reps, reps], effort: { rirMin: 2, rirMax: 3 } };
  t.rx = { load: 10000, sets: 5, repRange: [reps, reps], target: reps, effort: { rirMin: 2, rirMax: 3 }, topSet: null, backoff: null };
  return fx;
}

// The upper/lower layout of the same exercises: A = 300 + 825 + 765 + 735 + 735 + 420 = 3,780 s; B = 300 + 915 + 885
// + 885 + 885 + calf raise 360 (60 + 3 x 60 + 2 x 60) = 4,230 s; with the 2 ramp sets the routine note describes before
// the first compound of the session's one region (the bench press, the squat), 3,960 and 4,410 s. Weekly volume and balance as the base plan; each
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
// 12, hip 14; in five sessions: 15, 18.5 and 10, push and pull 15, knee 15, hip 16. No session reaches 3,060 s, the 360
// s of its described ramp sets included.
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
// 4,782 s, 5,142 s with the 360 s of the ramp sets the routine note describes before the squat and the bench press,
// under a 96-minute cap override, (96 - 5) x 60 = 5,460 s.
function oneDayFullBody(hip = 'romanian_deadlift') {
  const fx = capOverride(asLevel(baseFixture(), 'beginner'), 96);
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
    supersetSource: 'plan', cautionIds: [], extraRir: 0, alternatives: [], because: 'pinned', clearedRegions: [],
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
// 517.5 (a high-setup transition: 120 + 3 x 52.5 + 2 x 120) = 4,177.5 s, 4,537.5 s with its described ramp sets.
const pulloverFixture = () => withTransient(baseFixture(), PULLOVER, { grid: STACK, load: 2000, range: [10, 15], target: 12, rest: 120 });

// The user's own exercise, added in the app and kept unmanaged (8.11): no override and no note; its track holds the
// sets Hevy holds, 2 x 10-15 with no load (a band has no grid), timed at most 120 + 2 x 52.5 + 60 = 285 s, so session B
// takes at most 3,967.5 + 285 + 360 (its described ramp sets; the band row, outside the database, is no compound for
// them) = 4,612.5 s of its 4,620. Without an override it counts no volume.
function withOwnExercise(fx, sessionKey, key, t = BAND_ROW) {
  const trackId = `tr-${t.id}-1`;
  sessionOf(fx, sessionKey).slots.push({
    key, entryId: null, templateId: t.id, templateType: t.type, trackId, managed: false, noteMode: 'user',
    origin: { slotType: 'adopted' }, scheme: 'double', warmups: [], restSeconds: 60, restSource: 'user', supersetGroup: null,
    supersetSource: 'plan', cautionIds: [], extraRir: 0, alternatives: [], because: 'adopted', clearedRegions: [],
  });
  fx.plan.tracks[trackId] = trackShell({
    trackId, slots: [key], entryId: null, templateId: t.id, templateType: t.type, unit: 'kg', method: 'double',
    role: 'accessory', unilateral: false, confidence: null,
    base: { sets: 2, repRange: [10, 15], effort: { rirMin: 1, rirMax: 2 } },
    rx: { load: null, sets: 2, repRange: [10, 15], target: 12, effort: { rirMin: 1, rirMax: 2 }, topSet: null, backoff: null },
    grid: null, repsCap: 15,
  });
  listTemplate(fx, t);
  return fx;
}

// ---------------------------------------------------------------------------------------------------------------
// The one-session plan for the note checks: Bench Press (Barbell), 3 x 8-12, RIR 1-2, rest 120, 60 kg on the 2.5 kg
// bar grid, whose note is DESIGN.md 10.1's example: 254 characters at level 0, 240 at level 2 ("1-2 reps short"), 341
// and 327 with the STOP line in D-088's wording. Every major is excluded and every neglected group opted out, so volume
// rules are silent; the push-only balance failure is an accepted decision; one training day, so no frequency rule.

const EXAMPLE_NOTE = {
  DO: 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min.',
  HOW: 'HOW: Feet planted, shoulder blades pinched. Lower to mid-chest. Press up and slightly back.',
  PROGRESS: 'PROGRESS: all sets at 12 -> add 2.5 kg, restart at 8.',
  SWAP: 'SWAP: Bench Press (Dumbbell) / Chest Press (Machine)',
  STOP: 'STOP: sharp, rising or lingering pain -> stop; take the gentler swap or skip it today.',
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

// 233 characters: with the example's DO, PROGRESS and SWAP it makes the 396-character note of 4.18's tests.
const HOW_233 = 'HOW: Lie back with the eyes under the bar, grip it a little wider than the shoulders, set the feet flat, pull '
  + 'the shoulder blades back and down, lower the bar slowly to the middle of the chest, then press the bar up and '
  + 'lightly back.';

// [PRO 2.14] a pain reduction on one track: load x 0.8 on the grid, effort + 2 capped at effort.rirCap, sets unchanged.
const painOverlay = (trackId) => ({
  id: 'ov-0001', kind: 'PAIN_REDUCTION', scope: { tracks: [trackId] }, effects: { setsBp: 10000, loadBp: 8000, rirAdd: 2 },
  expires: null, progress: { sessions: 0 }, appliedIn: 2, appliedAt: '2026-11-22T10:00:00Z',
  reason: { code: 'PAIN_REPORTED', params: { checkinVersion: 2 } },
});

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

// The one-session plan with a second managed exercise, the seated cable row (A1, 3 x 6-10, rest 120): its note is 202
// characters, 289 with the STOP line; time 300 + 495 + 417 + 90 (the 1 ramp set the routine note describes before the
// bench press at a 30-minute cap, D-074) = 1,302 s of the 30-minute 1,620; push 3 sets, pull 3.
function twoNoteNotes() {
  const fx = notesFixture();
  fx.plan = buildPlan(
    [{ key: 'A', kind: 'U', slots: [['A0', 'bench_press', 120, anchor('push')], ['A1', 'seated_cable_row', 120, anchor('pull')]] }],
    { bench_press: { ...TRACK_SPECS.bench_press, sets: 3 }, seated_cable_row: { ...TRACK_SPECS.seated_cable_row, sets: 3 } },
  );
  return fx;
}

// The same exercises on two days: A bench, B the lat pulldown (3 x 6-10, rest 120, 300 + 417 = 717 s).
function twoSessionNotes() {
  const fx = notesFixture();
  Object.assign(fx.profile, { planName: 'Upper 2x', schedule: { days: 2, reliable: true }, customSessions: [{ kind: 'U' }, { kind: 'U' }] });
  fx.plan = buildPlan(
    [
      { key: 'A', kind: 'U', slots: [['A0', 'bench_press', 120, anchor('push')]] },
      { key: 'B', kind: 'U', slots: [['B0', 'lat_pulldown', 120, anchor('pull')]] },
    ],
    { bench_press: { ...TRACK_SPECS.bench_press, sets: 3 }, lat_pulldown: { ...TRACK_SPECS.lat_pulldown, sets: 3 } },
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
            templateId: slot.templateId, trackKey: slot.managed ? slot.key : null, supersetId: null, restSeconds: slot.restSeconds,
            note: slot.key === 'A0' ? Object.values(lines).join('\n') : null,
            sets: Array.from({ length: t.rx.sets }, () => ({
              type: 'normal', weightKg: t.rx.load === null ? null : t.rx.load / 100, reps: null,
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
const AT_CAP = 'NOTE_AT_CAP';

// Section 9 "Codes" and "Finding scope": the scope keys (sorted) each named code may carry, and its severities (block
// unless section 9 marks it otherwise). CAP_OVERRIDE is only an accepted decision's code.
const SS = [['session', 'slot']];
const S1 = [['session']];
const SL = [['session', 'slots']];
const TR = [['trackId']];
const MU = [['muscle']];
const EN = [['entryId']];
const NO = [[]];
const SCOPES = {
  EXERCISE_UNRESOLVED: SS,
  INJURY_EXCLUDED: SS, INJURY_NOT_CLEARED: SS, INJURY_CAUTION_MISSING: SS, INJURY_RESERVE_MISSING: SS, CAUTION_UNKNOWN: SS,
  HEALTH_EXCLUDED: SS, HEALTH_EFFORT: TR,
  EXERCISE_EXCLUDED: SS, EQUIPMENT_UNAVAILABLE: SS,
  CAP_TOO_SHORT: S1, SESSION_TIME_UNKNOWN: S1,
  COUNT_MISMATCH: S1, NO_MANAGED_EXERCISE: S1, COUNT_TOO_SMALL: NO, COUNT_REDUCED: S1, MUST_INCLUDE_OVER_COUNT: S1,
  MUSCLE_ZERO: MU, VOLUME_UNKNOWN: NO, MUSCLE_EXCUSED: MU,
  VOLUME_BELOW_FLOOR: MU, VOLUME_ABOVE_CEILING: MU,
  FREQUENCY_ONCE: MU,
  NEGLECTED_MISSING: [['group']],
  BALANCE_OUT_OF_TOLERANCE: [['check']], BALANCE_WAIVED: [['check']],
  PATTERN_WAIVED: [['anchor', 'session']], COVERAGE_GAP: [['muscle', 'pair']],
  ROUTINE_OVER_150_SETS: S1,
  NOTE_OVER_BUDGET: SS, NOTE_LAYOUT: SS, NOTE_MARKUP: SS, NOTE_RENDER_FAILED: SS, NOTE_AT_CAP: SS,
  ROUTINE_NOTE_OVER_BUDGET: S1, ROUTINE_NOTE_MARKUP: S1, ROUTINE_NOTE_RENDER_FAILED: S1, TITLE_MARKUP: S1,
  PLAN_NAME_MARKUP: NO, PLAN_NAME_PERSONAL: NO, PHRASE_PERSONAL: [['phrase']], SWAP_NONE: SS,
  LOAD_NOT_ROUND: TR,
  REST_OFF_GRID: SS, REST_OUTSIDE_RANGE: SS,
  SUPERSET_NUMBERING: S1, SUPERSET_SINGLE: SL, SUPERSET_NOT_ADJACENT: SL, SUPERSET_RESTS: SL, SUPERSET_SOURCE: SL,
  SUPERSET_COMPETING: SL, SUPERSET_HEAVY: SL, SUPERSET_DECLINED: SL,
  REP_SCHEME: TR, EFFORT: TR, FREE_ACCOUNT_LIMIT: NO, MUST_INCLUDE_UNAVAILABLE: EN, MUST_INCLUDE_NO_SLOT: EN,
  PAYLOAD_SHAPE: [['session'], ['session', 'slot'], ['trackId']], ROUTINE_TITLE: S1, FOLDER_TITLE: NO,
  PROGRESSION_INVARIANT: TR, RX_RENDER_FAILED: TR, TRACK_MISSING: SS, TRACK_RETIRED: SS, SCHEME_MISMATCH: SS,
  ORDER_STRENGTH_LATE: SS, ORDER_FOCUS_LATE: SS,
  SESSIONS_EXCEED_DAYS: NO, CUSTOM_SESSIONS_EXCEED_DAYS: NO, STOP_LINE_MISSING: S1, CONSERVATIVE_MISMATCH: NO,
  CAP_OVERRIDE: NO,
};
const DECISION_CODES = [
  'CAP_TOO_SHORT', 'COUNT_TOO_SMALL', 'COUNT_REDUCED', 'MUST_INCLUDE_OVER_COUNT', 'VOLUME_BELOW_FLOOR', 'VOLUME_ABOVE_CEILING',
  'NEGLECTED_MISSING', 'BALANCE_OUT_OF_TOLERANCE', 'COVERAGE_GAP', 'REST_OUTSIDE_RANGE', 'SUPERSET_COMPETING', 'SUPERSET_HEAVY',
  'SUPERSET_DECLINED', 'MUST_INCLUDE_UNAVAILABLE', 'MUST_INCLUDE_NO_SLOT',
];
const SEVERITY_OF = {
  ...Object.fromEntries(DECISION_CODES.map((code) => [code, ['decision']])),
  FREQUENCY_ONCE: ['decision', 'tradeoff'], PATTERN_WAIVED: ['decision', 'tradeoff'], MUSCLE_EXCUSED: ['tradeoff'],
  BALANCE_WAIVED: ['tradeoff'], SWAP_NONE: ['info'], ORDER_STRENGTH_LATE: ['info'], ORDER_FOCUS_LATE: ['info'],
};
const severitiesOf = (code) => SEVERITY_OF[code] ?? ['block'];

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const keyOf = (f) => `${f.code} ${canonicalJson(f.scope)}`;
const dkey = (code, scope) => `${code} ${canonicalJson(scope)}`;
// The unaccepted block and decision findings that hold back the plan: every one but C14's NOTE_AT_CAP.
const open = (r) => r.findings.filter((f) => (f.severity === 'block' || f.severity === 'decision') && f.accepted !== true && f.code !== AT_CAP);
const atCap = (r) => r.findings.filter((f) => f.code === AT_CAP);
const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k]]));

function checkResult(r) {
  assert.ok(isPlainObject(r), 'validatePlan returns an object');
  assert.equal(typeof r.passed, 'boolean');
  assert.ok(Array.isArray(r.findings), 'findings is a list');
  assert.ok(Array.isArray(r.blocking) && r.blocking.every((b) => typeof b === 'string'), 'blocking is a list of strings');
  const seen = new Set();
  for (const f of r.findings) {
    assert.match(f.code, /^[A-Z][A-Z0-9_]*$/, `finding code ${f.code}`);
    assert.ok(SEVERITIES.has(f.severity), `severity ${f.severity} of ${f.code}`);
    assert.ok(isPlainObject(f.scope), `scope of ${f.code}`);
    assert.ok(f.params !== null && typeof f.params === 'object', `params of ${f.code}`);
    assert.equal(typeof f.accepted, 'boolean', `accepted of ${f.code}`);
    if (f.severity === 'block') assert.equal(f.accepted, false, `a block finding is never accepted: ${keyOf(f)}`);
    assert.ok(!seen.has(keyOf(f)), `a finding of one code and scope is reported once: ${keyOf(f)}`);
    seen.add(keyOf(f));
    if (Object.hasOwn(SCOPES, f.code)) {
      const keys = canonicalJson(Object.keys(f.scope).sort());
      assert.ok(SCOPES[f.code].some((k) => canonicalJson(k) === keys), `scope keys of ${keyOf(f)}`);
      if (f.code !== 'CAP_OVERRIDE') assert.ok(severitiesOf(f.code).includes(f.severity), `severity ${f.severity} of ${keyOf(f)}`);
    }
  }
  const unresolved = open(r);
  assert.equal(r.passed, unresolved.length === 0, `passed iff no unaccepted block or decision but NOTE_AT_CAP: ${unresolved.map(keyOf).join('; ')}`);
  assert.equal(r.blocking.length === 0, r.passed, `blocking is empty exactly when the plan passes: ${r.blocking.join(' | ')}`);
  for (const f of unresolved) assert.ok(r.blocking.some((b) => b.includes(f.code)), `blocking names ${f.code}`);
  for (const f of atCap(r)) assert.ok(!r.blocking.some((b) => b.includes(AT_CAP)), `blocking leaves out ${keyOf(f)}`);
  if (r.passed) assert.ok(isPlainObject(r.stamp), 'a passing plan is stamped');
  else assert.equal(r.stamp, null, 'a failing plan gets no stamp');
}

function assertPasses(r) {
  checkResult(r);
  assert.deepEqual(open(r).map(keyOf), []);
  assert.equal(r.passed, true);
}

// The unaccepted findings are exactly these (decisions, or blocks where a test lists one).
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

function findingOf(r, code, scope) {
  return r.findings.find((f) => keyOf(f) === dkey(code, scope));
}

// The plan fails on a block finding of `code` (or one of `code`'s alternatives) with exactly `scope`; each key of
// `params` must hold its value in that finding's params.
function assertBlock(r, code, scope, params = {}) {
  checkResult(r);
  assert.equal(r.passed, false, 'the plan does not pass');
  const codes = [code].flat();
  const blocks = r.findings.filter((f) => f.severity === 'block');
  const hits = blocks.filter((f) => codes.includes(f.code) && canonicalJson(f.scope) === canonicalJson(scope));
  assert.ok(hits.length > 0, `a block ${codes.join(' or ')} ${canonicalJson(scope)}; found ${blocks.map(keyOf).join('; ') || 'none'}`);
  for (const [k, v] of Object.entries(params)) {
    assert.ok(hits.some((f) => canonicalJson(f.params[k]) === canonicalJson(v)), `params.${k} of ${codes.join('/')} is ${canonicalJson(v)}: ${hits.map((f) => canonicalJson(f.params)).join('; ')}`);
  }
}

// assertBlock for several findings at once: [code, scope, params?] each.
function assertBlocks(r, ...expected) {
  for (const [code, scope, params] of expected) assertBlock(r, code, scope, params);
}

// No finding of `code` with `scope`.
function assertNo(r, code, scope) {
  checkResult(r);
  assert.equal(findingOf(r, code, scope), undefined, `no ${dkey(code, scope)}`);
}

// Fail closed: the call throws an EngineError, or the plan does not pass (and `onResult`, given, checks the result).
function failsClosed(fn, onResult = () => {}) {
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
  onResult(r);
}

// ===============================================================================================================

describe('exports (DESIGN.md 4.12)', () => {
  test('validatePlan, inputsHash, stampFor, stampMatches and volumeBands are functions', () => {
    for (const name of ['validatePlan', 'inputsHash', 'stampFor', 'stampMatches', 'volumeBands']) assert.equal(typeof validator[name], 'function', name);
  });

  // C8's band in sets a week: floor = round(2 x lo x bandFloorMultiplier[tier] x f) / 2, ceiling = round(2 x hi) / 2,
  // with volume.bands intermediate [10, 20] and beginner [6, 10], both multipliers 1 and medicalFloorFactor 0.75.
  test('volumeBands gives C8\'s band of every checked major, in sets a week, with its band level', () => {
    const bands = (fx) => validator.volumeBands(fx.profile, { rules: makeRules(fx.rules), taxonomy: TAXONOMY });
    const intermediate = bands(baseFixture());
    for (const m of ['chest', 'lats', 'upper_back', 'glutes', 'quads', 'hamstrings']) {
      assert.deepEqual(intermediate[m], { floor: 10, ceiling: 20, level: 'intermediate' }, m);
    }
    for (const m of ['side_delts', 'triceps', 'biceps', 'calves']) assert.equal(intermediate[m], undefined, `${m} is excluded or opted out`);
    assert.deepEqual(bands(asLevel(baseFixture(), 'beginner')).chest, { floor: 6, ceiling: 10, level: 'beginner' });
    // A returning lifter trains in the beginner band without the medical factor; a health flag adds it: round(9) / 2.
    assert.deepEqual(bands(asReturning(baseFixture())).chest, { floor: 6, ceiling: 10, level: 'beginner' });
    assert.deepEqual(bands(withHealthFlag(baseFixture())).chest, { floor: 4.5, ceiling: 10, level: 'beginner' });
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
    assert.equal(r.stamp.passed, true);
  });

  test('the stamp\'s at is runAt, else asOf at midnight UTC, else null: validatePlan reads no clock', () => {
    const at = (more) => run(Object.assign(baseFixture(), more)).stamp.at;
    assert.equal(at({ runAt: '2026-11-25T09:30:00Z', asOf: '2026-11-24' }), '2026-11-25T09:30:00Z');
    assert.equal(at({ asOf: '2026-11-24' }), '2026-11-24T00:00:00Z');
    assert.equal(at({}), null);
  });

  test('a DraftPlan holding the prescription gets the prescription\'s verdict and stamp (4.12, 8.16)', () => {
    const fx = baseFixture();
    const ctx = ctxOf(fx);
    const draft = { schema: 'draft-plan/1', name: fx.profile.planName, prescription: fx.plan, draft: { loads: [] } };
    const r = validatePlan(draft, ctx);
    assertPasses(r);
    assert.equal(r.stamp.planSha256, contentHash(fx.plan));
    const failing = baseFixture();
    setSets(failing, 'A2', 4);
    assertOpen(validatePlan({ ...draft, prescription: failing.plan }, ctxOf(failing)), [['VOLUME_BELOW_FLOOR', { muscle: 'chest' }]]);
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

describe('C1 every exercise resolves to a Hevy template (block EXERCISE_UNRESOLVED)', () => {
  test('an entry the catalog resolution marks unavailable blocks its slot (R-11-052)', () => {
    const fx = baseFixture();
    fx.unavailable.seated_cable_row = 'not_found';
    assertBlock(run(fx), 'EXERCISE_UNRESOLVED', { session: 'A', slot: 'A3' });
  });

  test('a slot whose template id is not the one its entry resolves to blocks', () => {
    const fx = baseFixture();
    slotOf(fx, 'B3').templateId = 'FFFFFFFF';
    assertBlock(run(fx), 'EXERCISE_UNRESOLVED', { session: 'B', slot: 'B3' });
  });

  test('a slot whose read-side type differs from its entry\'s type blocks', () => {
    const fx = baseFixture();
    slotOf(fx, 'A2').templateType = 'reps_only';
    assertBlock(run(fx), 'EXERCISE_UNRESOLVED', { session: 'A', slot: 'A2' });
  });

  test('an entry mapped to an archived built-in template blocks (reason archived_template)', () => {
    const fx = baseFixture();
    const row = entryOf(fx, 'seated_cable_row');
    row.hevy.templateId = '4377A52A';
    const track = fx.plan.tracks['tr-C0000004-1'];
    delete fx.plan.tracks['tr-C0000004-1'];
    Object.assign(track, { trackId: 'tr-4377A52A-1', templateId: '4377A52A' });
    fx.plan.tracks['tr-4377A52A-1'] = track;
    Object.assign(slotOf(fx, 'A3'), { templateId: '4377A52A', trackId: 'tr-4377A52A-1' });
    assertBlock(run(fx), 'EXERCISE_UNRESOLVED', { session: 'A', slot: 'A3' }, { reason: 'archived_template' });
  });

  test('an entry whose type is not plannable fails closed', () => {
    const fx = baseFixture();
    entryOf(fx, 'lat_pulldown').hevy.type = 'distance_duration';
    slotOf(fx, 'B3').templateType = 'distance_duration';
    trackOf(fx, 'B3').templateType = 'distance_duration';
    failsClosed(() => run(fx), (r) => assertBlock(r, 'EXERCISE_UNRESOLVED', { session: 'B', slot: 'B3' }, { reason: 'type_unsupported' }));
  });

  // The lateral raise as a custom exercise the database plans by title (hevy unresolved, [TAX E7]) that no template of
  // the user's catalog holds yet: apply creates it first, and the slot and track hold custom:<entryId> until then.
  describe('a consented custom exercise whose template apply creates (H-EX-6, 4.11 buildPool)', () => {
    const PLACEHOLDER = 'custom:lateral_raise';
    const customRaise = ({ consent = true, reason = 'not_found' } = {}) => {
      const fx = baseFixture();
      entryOf(fx, 'lateral_raise').hevy = { status: 'unresolved', customTitle: 'Lateral Raise (Dumbbell)', type: 'weight_reps', reason: 'Toy: no built-in.' };
      fx.unavailable.lateral_raise = reason;
      if (consent) fx.profile.consents.customExercises = ['lateral_raise'];
      const track = fx.plan.tracks['tr-C0000005-1'];
      delete fx.plan.tracks['tr-C0000005-1'];
      Object.assign(track, { trackId: `tr-${PLACEHOLDER}-1`, templateId: PLACEHOLDER });
      fx.plan.tracks[`tr-${PLACEHOLDER}-1`] = track;
      Object.assign(slotOf(fx, 'A4'), { templateId: PLACEHOLDER, trackId: `tr-${PLACEHOLDER}-1` });
      return fx;
    };

    test('in Hevy mode a consented entry unavailable as not_found passes C1 with its slot on custom:<entryId>', () => {
      assertPasses(run(customRaise()));
    });

    test('without the consent, or unavailable for another reason than not_found, it blocks', () => {
      assertBlock(run(customRaise({ consent: false })), 'EXERCISE_UNRESOLVED', { session: 'A', slot: 'A4' });
      assertBlock(run(customRaise({ reason: 'ambiguous_title' })), 'EXERCISE_UNRESOLVED', { session: 'A', slot: 'A4' });
    });

    test('stampMatches counts the placeholder as resolving', () => {
      const fx = customRaise();
      const ctx = ctxOf(fx);
      const plan = { schema: 'plan/1', prescription: fx.plan, validation: { ...stampFor(fx.plan, ctx), passed: true, at: '2026-11-24T10:00:00Z' } };
      assert.equal(stampMatches(plan, ctx), true);
    });
  });
});

describe('C2 injury exclusions are honoured (block)', () => {
  test('a moderate knee report passes when the stressed slots carry their caution and one more rep in reserve', () => {
    assertPasses(run(withKneeInjury(baseFixture())));
  });

  test('a slot at knee stress 2 without the knee caution blocks', () => {
    const fx = withKneeInjury(baseFixture());
    slotOf(fx, 'A0').cautionIds = [];
    assertBlock(run(fx), 'INJURY_CAUTION_MISSING', { session: 'A', slot: 'A0' });
  });

  test('a slot at knee stress 2 without the extra rep in reserve blocks', () => {
    const fx = withKneeInjury(baseFixture());
    slotOf(fx, 'B0').extraRir = 0;
    setEffort(fx, 'B0', 1, 2);
    assertBlock(run(fx), 'INJURY_RESERVE_MISSING', { session: 'B', slot: 'B0' });
  });

  // A beginner's compound starts at 2-3 RIR (rx.doubleCompound.rirBeginner), so the knee report's reserve makes it 3-4;
  // the squat's and leg press's per-goal defaults are set to the same 2-3.
  test('the extra reserve is added to the effort the lifter\'s level gets: a beginner\'s squat at 2-3 lacks it, at 3-4 it holds', () => {
    const beginner = (squatEffort) => {
      const fx = asLevel(baseFixture(), 'beginner');
      for (const id of ['back_squat', 'leg_press']) {
        for (const goal of ['hypertrophy', 'strength']) entryOf(fx, id).coaching.defaults[goal].rir = [2, 3];
      }
      withKneeInjury(fx);
      setEffort(fx, 'A0', ...squatEffort);
      setEffort(fx, 'B0', 3, 4);
      return fx;
    };
    assertPasses(run(beginner([3, 4])));
    assertBlock(run(beginner([2, 3])), 'INJURY_RESERVE_MISSING', { session: 'A', slot: 'A0' });
  });

  test('the caution carried must be the entry\'s first one for the reported region', () => {
    const fx = withKneeInjury(baseFixture());
    slotOf(fx, 'A0').cautionIds = ['squat_brace'];
    assertBlock(run(fx), 'INJURY_CAUTION_MISSING', { session: 'A', slot: 'A0' });
    const second = withKneeInjury(baseFixture());
    entryOf(second, 'back_squat').cautions.push(caution(['squat_depth', 'knee', 'Squat to a comfortable depth.']));
    slotOf(second, 'A0').cautionIds = ['squat_depth'];
    assertBlock(run(second), 'INJURY_CAUTION_MISSING', { session: 'A', slot: 'A0' });
  });

  test('a caution id the entry does not have blocks (CAUTION_UNKNOWN)', () => {
    const fx = withKneeInjury(baseFixture());
    slotOf(fx, 'A0').cautionIds = ['squat_knees', 'no_such_caution'];
    assertBlock(run(fx), 'CAUTION_UNKNOWN', { session: 'A', slot: 'A0' });
  });

  test('an entry above the severity\'s stress limit blocks (moderate allows 2, the squat now loads the knee at 3)', () => {
    const fx = withKneeInjury(baseFixture());
    entryOf(fx, 'back_squat').joints.knee = 3;
    assertBlock(run(fx), 'INJURY_EXCLUDED', { session: 'A', slot: 'A0' }, { reason: 'injury_stress' });
  });

  test('an entry with an aggravating movement tag blocks (R-11-053)', () => {
    const fx = withKneeInjury(baseFixture(), { aggravatingTags: ['deep_knee_flexion'] });
    assertBlocks(run(fx),
      ['INJURY_EXCLUDED', { session: 'A', slot: 'A0' }, { reason: 'injury_pattern' }],
      ['INJURY_EXCLUDED', { session: 'B', slot: 'B0' }, { reason: 'injury_pattern' }]);
  });

  test('an entry with a professional\'s restriction tag blocks', () => {
    const fx = withKneeInjury(baseFixture(), { restrictionTags: ['axial_load'] });
    assertBlocks(run(fx),
      ['INJURY_EXCLUDED', { session: 'A', slot: 'A0' }, { reason: 'injury_pattern' }],
      ['INJURY_EXCLUDED', { session: 'A', slot: 'A1' }, { reason: 'injury_pattern' }],
      ['INJURY_EXCLUDED', { session: 'B', slot: 'B1' }, { reason: 'injury_pattern' }]);
  });

  test('at stress 1 an entry that has a caution for the region must carry it', () => {
    const fx = withKneeInjury(baseFixture());
    entryOf(fx, 'romanian_deadlift').cautions.push(caution(['rdl_knees', 'knee', 'Keep a soft bend in the knees.']));
    assertBlock(run(fx), 'INJURY_CAUTION_MISSING', { session: 'A', slot: 'A1' });
    slotOf(fx, 'A1').cautionIds = ['rdl_knees'];
    assertPasses(run(fx));
  });

  // The suitcase hold now loads the shoulder at 2 and has a shoulder caution; its track stores 1-2, the compound row
  // of an intermediate (6c), and the report's reserve makes it 2-3.
  test('a carry\'s reserve is read from the effort its track stores (6c)', () => {
    const hold = (extraRir, effort) => {
      const fx = withTimed(baseFixture(), 'suitcase_hold', 90, { ...HOLD_RX, effort });
      const e = entryOf(fx, 'suitcase_hold');
      e.joints.shoulder = 2;
      e.cautions.push(caution(['hold_shoulder', 'shoulder', 'Keep the shoulder packed.']));
      withShoulderInjury(fx);
      Object.assign(slotOf(fx, 'B4'), { cautionIds: ['hold_shoulder'], extraRir });
      return fx;
    };
    assertPasses(run(hold(1, [2, 3])));
    assertBlock(run(hold(0, [1, 2])), 'INJURY_RESERVE_MISSING', { session: 'B', slot: 'B4' });
  });

  // 8.1 change 133, C2 and 10.1: a hold or a carry prescribes no RIR, so its DO line shows the injury reserve only as the
  // reserve phrase, which the slot's extraRir sets; a track that stores the reserve without it leaves the lifter with
  // the uninjured prescription. The suitcase hold (a carry by duration), the farmers walk (a carry by distance) and the
  // plank (a trunk hold, the trunk row 1-2 of an intermediate, 2-3 with the reserve) load the shoulder at 2 here and
  // carry their shoulder caution.
  test('a hold or a carry at stress 2 or more needs its slot\'s extraRir even when its track already stores the reserve', () => {
    const shoulderHold = (entryId, rest, rx, extraRir) => {
      const fx = withTimed(baseFixture(), entryId, rest, { ...rx, effort: [2, 3] });
      const e = entryOf(fx, entryId);
      e.joints.shoulder = 2;
      e.cautions.push(caution([`${entryId}_shoulder`, 'shoulder', 'Keep the shoulder packed.']));
      withShoulderInjury(fx);
      Object.assign(slotOf(fx, 'B4'), { cautionIds: [`${entryId}_shoulder`], extraRir });
      return fx;
    };
    for (const [entryId, rest, rx] of [['suitcase_hold', 90, HOLD_RX], ['farmers_walk', 90, WALK_RX], ['plank', 60, PLANK_RX]]) {
      assertPasses(run(shoulderHold(entryId, rest, rx, 1)));
      assertBlock(run(shoulderHold(entryId, rest, rx, 0)), 'INJURY_RESERVE_MISSING', { session: 'B', slot: 'B4' }, { extraRir: 0, required: 1 });
    }
  });

  test('an accepted decision with a block finding\'s code and scope relaxes nothing', () => {
    const fx = withKneeInjury(baseFixture());
    slotOf(fx, 'A0').cautionIds = [];
    const first = run(fx);
    assertBlock(first, 'INJURY_CAUTION_MISSING', { session: 'A', slot: 'A0' });
    for (const f of first.findings.filter((x) => x.severity === 'block')) accept(fx, f.code, f.scope);
    const again = run(fx);
    assertBlock(again, 'INJURY_CAUTION_MISSING', { session: 'A', slot: 'A0' });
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
    assertBlock(run(fx), 'HEALTH_EFFORT', { trackId: 'tr-C0000003-1' });
  });

  test('with a health flag a high-fatigue entry blocks', () => {
    const fx = withHealthFlag(baseFixture());
    entryOf(fx, 'bench_press').fatigue = 'high';
    assertBlock(run(fx), 'HEALTH_EXCLUDED', { session: 'A', slot: 'A2' });
  });

  test('with a health flag a high-skill entry blocks', () => {
    const fx = withHealthFlag(baseFixture());
    entryOf(fx, 'good_morning').skill = 'high';
    assertBlock(run(fx), 'HEALTH_EXCLUDED', { session: 'B', slot: 'B1' });
  });

  test('the conservative reason minor applies the same limits', () => {
    const fx = asMinor(baseFixture());
    assertPasses(run(fx));
    setEffort(fx, 'B3', 1, 2);
    assertBlock(run(fx), 'HEALTH_EFFORT', { trackId: 'tr-C0000009-1' });
  });

  // The suitcase hold's track stores 1-2 (6c): a carry prescribes no RIR, so the health minimum does not read it.
  test('a carry is excepted from effort.healthMinRir', () => {
    assertPasses(run(withHealthFlag(withTimed(baseFixture(), 'suitcase_hold', 90, HOLD_RX))));
    const fx = withTimed(baseFixture(), 'suitcase_hold', 90, HOLD_RX);
    withHealthFlag(fx);
    setEffort(fx, 'B4', 1, 2);
    assertPasses(run(fx));
  });
});

describe('C4 equipment and exclusions (block)', () => {
  test('an entry the inventory cannot serve blocks (the leg press excluded from a commercial gym)', () => {
    const fx = baseFixture();
    fx.profile.equipment.exclude = ['leg_press'];
    assertBlock(run(fx), 'EQUIPMENT_UNAVAILABLE', { session: 'B', slot: 'B0' });
  });

  test('a must-exclude entry in the plan blocks; excluding an entry the plan does not hold changes nothing (R-11-053)', () => {
    const fx = baseFixture();
    fx.profile.preferences.mustExclude = ['lat_pulldown'];
    assertBlock(run(fx), 'EXERCISE_EXCLUDED', { session: 'B', slot: 'B3' }, { reason: 'must_exclude' });
    const other = baseFixture();
    other.profile.preferences.mustExclude = ['dumbbell_row'];
    assertPasses(run(other));
  });

  test('a banned entry blocks', () => {
    const fx = baseFixture();
    fx.profile.overrides.ban = ['good_morning'];
    assertBlock(run(fx), 'EXERCISE_EXCLUDED', { session: 'B', slot: 'B1' }, { reason: 'banned' });
  });
});

describe('C5 session time is within the cap (decision CAP_TOO_SHORT: the cap moves only through CAP_OVERRIDE; within the cap itself a recorded estimate keeps a session)', () => {
  const tooShort = (session) => ['CAP_TOO_SHORT', { session }];

  // Session A takes 4,440 s: 4,080 s of work, rest, transitions and general warm-up and 360 s for the 4 ramp sets the
  // routine note describes (D-062). Between caps 73 and 80 the margin is 4 minutes.
  test('a session over budgetSec(cap) fails: cap 77 gives (77 - 4) x 60 = 4,380 s and session A takes 4,440 s (R-11-054)', () => {
    const fx = baseFixture();
    fx.profile.sessionCapMin = 77;
    const r = run(fx);
    assertOpen(r, [tooShort('A')]);
    const f = findingOf(r, ...tooShort('A'));
    assert.deepEqual(pick(f.params, ['estimatedSec', 'budgetSec', 'capMin']), { estimatedSec: 4440, budgetSec: 4380, capMin: 77 });
  });

  test('a session exactly at the budget fits: cap 78 gives (78 - 4) x 60 = 4,440 s', () => {
    const fx = baseFixture();
    fx.profile.sessionCapMin = 78;
    assertPasses(run(fx));
  });

  test('an accepted CAP_OVERRIDE replaces the cap with its value', () => {
    const fx = baseFixture();
    fx.profile.sessionCapMin = 77;
    capOverride(fx, 78);
    assertPasses(run(fx));
  });

  test('accepting CAP_TOO_SHORT itself relaxes nothing', () => {
    const fx = baseFixture();
    fx.profile.sessionCapMin = 77;
    accept(fx, ...tooShort('A'));
    const r = run(fx);
    assertOpen(r, [tooShort('A')]);
    assert.equal(findingOf(r, ...tooShort('A')).accepted, false);
  });

  test('a CAP_OVERRIDE whose value is still too short does not relax the check', () => {
    const fx = baseFixture();
    fx.profile.sessionCapMin = 76;
    capOverride(fx, 77);
    assertOpen(run(fx), [tooShort('A')]);
  });

  test('a CAP_OVERRIDE whose scope is not {} does not apply', () => {
    const fx = baseFixture();
    fx.profile.sessionCapMin = 77;
    accept(fx, 'CAP_OVERRIDE', { session: 'A' }, { value: 90 });
    assertOpen(run(fx), [tooShort('A')]);
  });

  // Review finding P2-04: the margin budgetSec keeps is the planner's allowance for its own estimate (BRIEF §6), the cap
  // the user's hard constraint (§1). A session over the budget but within the cap itself (here an edit of the user's)
  // may be kept, and the decision records the estimate it was kept at.
  test('within the cap itself a session may be kept: decisionFor records its estimate, 4,440 s of a 77-minute cap (4,620 s), which relaxes it', () => {
    const fx = baseFixture();
    fx.profile.sessionCapMin = 77;
    const d = validator.decisionFor(findingOf(run(fx), ...tooShort('A')), { choice: 'keep', at: DAY });
    assert.deepEqual(d, { code: 'CAP_TOO_SHORT', scope: { session: 'A' }, choice: 'keep', value: 4440, at: DAY });
    fx.profile.acceptedDecisions.push(d);
    const r = run(fx);
    assertPasses(r);
    assertAccepted(r, ...tooShort('A'));
  });

  test('a kept session that runs longer than its recorded estimate is a new decision: 4,440 s against a value of 4,439', () => {
    const fx = baseFixture();
    fx.profile.sessionCapMin = 77;
    accept(fx, ...tooShort('A'), { choice: 'keep', value: 4439 });
    assertOpen(run(fx), [tooShort('A')]);
  });

  test('never past the cap itself: at cap 74 the 4,440 s session sits on the cap and may be kept; at cap 73 (4,380 s) nothing records or relaxes it', () => {
    // cap 74: margin max(3, ceil(3.7)) = 4, so the budget is 70 x 60 = 4,200 s and the cap 74 x 60 = 4,440 s.
    const onCap = baseFixture();
    onCap.profile.sessionCapMin = 74;
    const kept = validator.decisionFor(findingOf(run(onCap), ...tooShort('A')), { choice: 'keep', at: DAY });
    assert.equal(kept.value, 4440);
    onCap.profile.acceptedDecisions.push(kept);
    // Session B (4,327.5 s) is over the 4,200 s budget too; only A's own decision is asserted here.
    assertAccepted(run(onCap), ...tooShort('A'));
    // cap 73: 4,440 s is past 73 x 60 = 4,380 s.
    const past = baseFixture();
    past.profile.sessionCapMin = 73;
    assert.equal(validator.decisionFor(findingOf(run(past), ...tooShort('A')), { choice: 'keep', at: DAY }), null);
    accept(past, ...tooShort('A'), { choice: 'keep', value: 4440 });
    const r = run(past);
    assert.equal(r.passed, false);
    assert.equal(findingOf(r, ...tooShort('A')).accepted, false);
  });

  test('the cap that bounds a kept session is the accepted CAP_OVERRIDE\'s: cap 60 raised to 74 keeps 4,440 s', () => {
    const fx = baseFixture();
    fx.profile.sessionCapMin = 60;
    capOverride(fx, 74);
    assert.equal(findingOf(run(fx), ...tooShort('A')).accepted, false);
    accept(fx, ...tooShort('A'), { choice: 'keep', value: 4440 });
    assertAccepted(run(fx), ...tooShort('A'));
    // Without the override the cap is 60 minutes (3,600 s), and the same decision no longer relaxes anything.
    fx.profile.acceptedDecisions = fx.profile.acceptedDecisions.filter((d) => d.code !== 'CAP_OVERRIDE');
    assert.equal(findingOf(run(fx), ...tooShort('A')).accepted, false);
  });

  test('a session kept for one routine relaxes no other', () => {
    const fx = baseFixture();
    fx.profile.sessionCapMin = 77;
    accept(fx, ...tooShort('B'), { choice: 'keep', value: 4440 });
    assertOpen(run(fx), [tooShort('A')]);
  });

  // D-081 (Stage 6 P6L-01): under the health flag every routine note prescribes "Cool-down: 5 min easy.", and C5
  // counts it once per session at time.cooldownSec, as the generator does. The flagged base plan (medical ranges, RIR
  // 2-3) takes 4,530 s in A and 4,447.5 s in B before the cool-down; at cap 82 the budget is (82 - 5) x 60 = 4,620 s.
  test('under the health flag C5 counts the 300 s cool-down: at cap 82 A takes 4,830 s and B 4,747.5 s, both over 4,620 s', () => {
    const fx = withHealthFlag(baseFixture());
    fx.profile.sessionCapMin = 82;
    const r = run(fx);
    assertOpen(r, [tooShort('A'), tooShort('B')]);
    assert.deepEqual(pick(findingOf(r, ...tooShort('A')).params, ['estimatedSec', 'budgetSec', 'capMin']), { estimatedSec: 4830, budgetSec: 4620, capMin: 82 });
    assert.equal(findingOf(r, ...tooShort('B')).params.estimatedSec, 4747.5);
  });

  test('the flagged plan fits once the cap leaves room for the cool-down: cap 86 gives (86 - 5) x 60 = 4,860 s', () => {
    const fx = withHealthFlag(baseFixture());
    fx.profile.sessionCapMin = 86;
    assertPasses(run(fx));
    fx.profile.sessionCapMin = 85;
    assertOpen(run(fx), [tooShort('A')]);
  });

  test('the cool-down is the rules file\'s: time.cooldownSec 600 puts A at 5,130 s; at 60 A (4,590 s) and B (4,507.5 s) fit', () => {
    const fx = withHealthFlag(baseFixture());
    fx.profile.sessionCapMin = 82;
    fx.rules = { 'time.cooldownSec': 600 };
    assert.equal(findingOf(run(fx), ...tooShort('A')).params.estimatedSec, 5130);
    fx.rules = { 'time.cooldownSec': 60 };
    assertPasses(run(fx));
  });

  test('a medical reason without the health flag prescribes no cool-down: the minor\'s plan (A 4,530 s) passes at cap 82', () => {
    const fx = asMinor(baseFixture());
    assert.equal(fx.profile.sessionCapMin, 82);
    assertPasses(run(fx));
  });

  test('a session whose time cannot be estimated blocks (SESSION_TIME_UNKNOWN): a range running from 12 down to 8', () => {
    const fx = baseFixture();
    const t = trackOf(fx, 'A2');
    t.base.repRange = [12, 8];
    t.rx.repRange = [12, 8];
    assertBlocks(run(fx), ['SESSION_TIME_UNKNOWN', { session: 'A' }], ['REP_SCHEME', { trackId: 'tr-C0000003-1' }]);
  });

  // Timed sets are timed on their base (8.3, section 9 "time on base ranges"), never on what progression has added:
  // G5's 30-45 s for a trunk duration, and for a carry the base it starts from and returns to, half the entry's cap on
  // progression.carry's 5-unit step ([GEN 2.7], [PRO 2.23]): 60 s or 60 m of a 120 cap. Caps 79, 80, 81 and 82 give
  // 4,500, 4,560, 4,560 and 4,620 s (a margin of 4 minutes up to 80, then 5); session A takes 4,440 s. Session B adds the
  // 360 s of the ramp sets its routine note describes (leg press, incline press) to the work below; the timed exercise
  // is no compound and takes none.
  const timedAtCap = (cap, entryId, rest, rx, rules = {}) => {
    const fx = withTimed(baseFixture(), entryId, rest, rx);
    fx.profile.sessionCapMin = cap;
    fx.rules = rules;
    return fx;
  };

  test('a duration set works mid(30, 45) + 15 = 52.5 s whatever seconds the track has reached: 6 sets, rest 60, fit cap 82, not 81', () => {
    // B = 3,570 + 60 + 6 x 52.5 + 5 x 60 + 360 = 4,605 s (on the 30 s now prescribed it would be 4,560 s; on 180 s,
    // 5,460 s).
    for (const durationSec of [30, 180]) {
      const plank = (cap) => timedAtCap(cap, 'plank', 60, { method: 'duration', sets: 6, durationSec });
      assertPasses(run(plank(82)));
      assertOpen(run(plank(81)), [tooShort('B')]);
    }
  });

  test('a carry by duration is timed on its base, 60 s of a 120 s cap: 4 sets, rest 90, fit cap 80 exactly, not 79', () => {
    // B = 3,570 + 60 + 4 x (60 + 15) + 3 x 90 + 360 = 4,560 s (on 90 s reached by progression it would be 4,680 s).
    for (const durationSec of [60, 90]) {
      const hold = (cap) => timedAtCap(cap, 'suitcase_hold', 90, { ...HOLD_RX, sets: 4, durationSec });
      assertPasses(run(hold(80)));
      assertOpen(run(hold(79)), [tooShort('B')]);
    }
  });

  test('a carry by distance works its base metres x time.carrySecPerMetre: 60 of 120 m at 1 s/m fit cap 80 exactly, at 1.5 s/m not', () => {
    // B = 3,570 + 60 + 4 x (60 x 1 + 15) + 3 x 90 + 360 = 4,560 s; at 1.5 s/m, 4,680 s (on 80 m reached, 4,640 s at 1 s/m).
    for (const distanceM of [60, 80]) {
      const walk = (cap, pace) => timedAtCap(cap, 'farmers_walk', 90, { ...WALK_RX, sets: 4, distanceM }, { 'time.carrySecPerMetre': pace });
      assertPasses(run(walk(80, 1)));
      assertOpen(run(walk(79, 1)), [tooShort('B')]);
      assertOpen(run(walk(80, 1.5)), [tooShort('B')]);
    }
  });

  test('the user\'s unmanaged exercise counts toward its session\'s time through its track', () => {
    // B = 4,327.5 + at least 60 + 2 x 52.5 + 60 = 4,552.5 s with the band row (4,327.5 s without it, both with B's
    // described ramp sets): cap 79 gives 4,500.
    const fx = baseFixture();
    fx.profile.sessionCapMin = 79;
    assertPasses(run(fx));
    withOwnExercise(fx, 'B', 'B5');
    fx.mode = 'recalc';
    assertOpen(run(fx), [tooShort('B')]);
  });

  // DESIGN.md 8.3 and 8.5, D-062 (Stage 6 P8-03): when the routine writes no ramp sets, its note tells the lifter to do 2
  // (warmup.ramp.default's length) before the first upper-body and the first lower-body lift, and C5 times them as written
  // ones, at time.warmupSetSec: before the first loaded compound of each region in the session's Hevy order, a weight_reps
  // or bodyweight_weighted entry (P1F-04). The count depends on the cap (D-074: 1 at a cap of 30 minutes or less), so these
  // estimates are read at a 31-minute cap, the shortest that describes 2, with a margin (time.margin's minMinutes) of
  // all but 1 minute of it: a budget of 60 s puts every session here over it, and each session's finding carries its
  // estimate. (Until D-074 a 10-minute cap served; it now describes 1 per region, below.)
  const estimates = (fx, cap = 31) => {
    fx.profile.sessionCapMin = cap;
    fx.rules = { 'time.margin': { minMinutes: cap - 1, pct: 5 }, ...fx.rules };
    const r = run(fx);
    return Object.fromEntries(fx.plan.sessions.map((s) => [s.key, findingOf(r, ...tooShort(s.key))?.params.estimatedSec ?? null]));
  };
  const ramp = (n) => [[8, 50], [5, 70], [3, 85]].slice(0, n).map(([reps, loadPct]) => ({ reps, loadPct }));

  // One upper-body session on the note checks' profile: the bench press (3 x 8-12, rest 120, setup high) takes 120 + 3 x
  // 45 + 2 x 120 = 495 s; a weighted pull-up (bodyweight_weighted, 3 x 6-10, rest 120, setup low) 60 + 3 x 39 + 2 x 120
  // = 417 s, so the two take 300 + 417 + 495 = 1,212 s. The pull-up (reps_only, base 6-10) is timed on the range its
  // DO line shows, 6-15 (its repsCap 15, the compound limit; Stage 6 P8-F01, below): 60 + 3 x (15 + 10.5 x 3) + 2 x 120
  // = 439.5 s, so with the bench press 300 + 439.5 + 495 = 1,234.5 s.
  const UPPER_DAY = {
    bench_press: { ...TRACK_SPECS.bench_press, sets: 3 },
    pull_up: { grid: null, load: null, sets: 3, range: [6, 10], target: 8 },
    weighted_pull_up: { grid: DUMBBELLS, load: 500, sets: 3, range: [6, 10], target: 8 },
  };
  const upperDay = (ids, specs = {}) => {
    const fx = notesFixture();
    if (ids.includes('weighted_pull_up')) addEntry(fx, 'weighted_pull_up');
    fx.plan = buildPlan(
      [{ key: 'A', kind: 'U', slots: ids.map((id, i) => [`A${i}`, id, 120, anchor(id === 'bench_press' ? 'push' : 'pull')]) }],
      Object.fromEntries(ids.map((id) => [id, { ...UPPER_DAY[id], ...specs[id] }])),
    );
    return fx;
  };

  describe('the ramp sets the routine note describes count in the estimate (D-062)', () => {
    test('described (warmupSets false): 4 x 90 = 360 s in each full-body session; written (warmupSets true), only the plan\'s own, none here', () => {
      assert.deepEqual(estimates(baseFixture()), { A: 4440, B: 4327.5 });
      const written = baseFixture();
      written.profile.warmupSets = true;
      assert.deepEqual(estimates(written), { A: 4080, B: 3967.5 });
    });

    test('each is timed at time.warmupSetSec: at 60 s the 4 add 240 s', () => {
      const fx = baseFixture();
      fx.rules = { 'time.warmupSetSec': 60 };
      assert.deepEqual(estimates(fx), { A: 4320, B: 4207.5 });
    });

    test('an upper/lower plan: 2 before the first compound of the session\'s one region, the bench press and the squat (+180 s)', () => {
      const fx = baseFixture();
      fx.profile.planType = 'upper_lower';
      fx.plan = upperLowerPlan('U', 'L');
      assert.deepEqual(estimates(fx), { A: 3960, B: 4410 });
    });

    // Stage 6 P1F-04 changed this: a region's ramp sets go before its first loaded compound, so an unloaded one leading
    // the region (an in-app reorder that put a bodyweight exercise first) no longer takes the 2 from the loaded lift.
    test('they go before the region\'s first loaded compound (P1F-04): after the reps-only pull-up the bench press still takes 2, 1,234.5 + 180 = 1,414.5 s in either order', () => {
      assert.deepEqual(estimates(upperDay(['pull_up', 'bench_press'])), { A: 1414.5 });
      assert.deepEqual(estimates(upperDay(['bench_press', 'pull_up'])), { A: 1414.5 });
    });

    test('they follow the session\'s order: the region\'s first loaded compound writing 2 of its own is described none, a later one writing them adds them (1,212 + 180 = 1,392 s against 1,212 + 360 = 1,572 s)', () => {
      const first = upperDay(['bench_press', 'weighted_pull_up']);
      slotOf(first, 'A0').warmups = ramp(2);
      assert.deepEqual(estimates(first), { A: 1392 });
      const second = upperDay(['weighted_pull_up', 'bench_press']);
      slotOf(second, 'A1').warmups = ramp(2);
      assert.deepEqual(estimates(second), { A: 1572 });
    });

    test('a bodyweight_weighted compound takes them like a loaded one: the weighted pull-up first, 1,212 + 180 = 1,392 s', () => {
      assert.deepEqual(estimates(upperDay(['weighted_pull_up', 'bench_press'])), { A: 1392 });
    });

    test('ramp sets a slot writes itself (adopted from the app) count as written and the note describes only the rest: 1 on the squat keeps A at 4,440 s; 3 make 4,080 + 270 + 180 = 4,530 s', () => {
      const one = baseFixture();
      slotOf(one, 'A0').warmups = ramp(1);
      assert.equal(estimates(one).A, 4440);
      const three = baseFixture();
      slotOf(three, 'A0').warmups = ramp(3);
      assert.equal(estimates(three).A, 4530);
    });

    test('ramp sets written before an exercise the note describes none before add to the described ones: 2 on the RDL make A 4,440 + 180 = 4,620 s', () => {
      const fx = baseFixture();
      slotOf(fx, 'A1').warmups = ramp(2);
      assert.equal(estimates(fx).A, 4620);
    });

    // D-074 (amends D-062; Stage 6 P4F-02): at a session cap of 30 minutes or less the routine note describes 1 ramp set
    // per region, and C5 counts what the note says, as the generator does (`layout.mjs` `describedRampCount`), so a
    // plan the generator fits at a short cap is not refused here (GENERATOR_SELF_CHECK). The cap is the plan's: an
    // accepted CAP_OVERRIDE, else sessionCapMin.
    test('at a cap of 30 minutes or less 1 per region (D-074): 2 x 90 = 180 s in each full-body session, 4,260 and 4,147.5 s; at 31 minutes 2', () => {
      assert.deepEqual(estimates(baseFixture(), 30), { A: 4260, B: 4147.5 });
      assert.deepEqual(estimates(baseFixture(), 10), { A: 4260, B: 4147.5 });
      assert.deepEqual(estimates(baseFixture(), 31), { A: 4440, B: 4327.5 });
    });

    test('the cap that sets the count is the plan\'s: a 45-minute cap overridden to 30 describes 1 (4,260 s), a 30-minute one overridden to 31 describes 2 (4,440 s)', () => {
      const shorter = baseFixture();
      shorter.profile.sessionCapMin = 45;
      capOverride(shorter, 30);
      shorter.rules = { 'time.margin': { minMinutes: 29, pct: 5 } };
      assert.equal(findingOf(run(shorter), ...tooShort('A')).params.estimatedSec, 4260);
      const longer = baseFixture();
      longer.profile.sessionCapMin = 30;
      capOverride(longer, 31);
      longer.rules = { 'time.margin': { minMinutes: 30, pct: 5 } };
      assert.equal(findingOf(run(longer), ...tooShort('A')).params.estimatedSec, 4440);
    });

    test('at 30 minutes a slot writing ramp sets of its own is described max(0, 1 - written): 1 on the squat keeps A at 4,260 s; 3 make 4,080 + 270 + 90 = 4,440 s', () => {
      const one = baseFixture();
      slotOf(one, 'A0').warmups = ramp(1);
      assert.equal(estimates(one, 30).A, 4260);
      const three = baseFixture();
      slotOf(three, 'A0').warmups = ramp(3);
      assert.equal(estimates(three, 30).A, 4440);
    });

    test('a missing warmupSets describes them, as the routine note does: 4,260 s at 30 minutes', () => {
      const fx = baseFixture();
      delete fx.profile.warmupSets;
      assert.equal(estimates(fx, 30).A, 4260);
    });
  });

  // Stage 6 P8-F01: a reps_only entry's double track shows [lo, cap] from week one and never narrows (no load makes it
  // heavier, [PRO 2.2]), so its sets are timed on that range, as every estimate times them (`layout.mjs`
  // `timedRepRange`); every other range is timed on its base (8.3).
  describe('a reps-only track is timed on the range its DO line shows (Stage 6 P8-F01)', () => {
    test('the pull-up\'s 6-10 base at 6-15 (1,414.5 s, not 1,392); at 6-12 below a repsCap of 12 (300 + 426 + 495 + 180 = 1,401 s)', () => {
      assert.deepEqual(estimates(upperDay(['bench_press', 'pull_up'])), { A: 1414.5 });
      const capped = upperDay(['bench_press', 'pull_up']);
      entryOf(capped, 'pull_up').repsCap = 12;
      assert.deepEqual(estimates(capped), { A: 1401 });
    });

    test('whatever range its track has reached: a pull-up track at 6-12 is still timed at 6-15 (1,414.5 s)', () => {
      const fx = upperDay(['bench_press', 'pull_up']);
      trackOf(fx, 'A1').rx.repRange = [6, 12];
      assert.deepEqual(estimates(fx), { A: 1414.5 });
    });

    test('a loaded double track, the weighted pull-up included, is timed on its base range whatever its shown range: 1,392 s', () => {
      const fx = upperDay(['bench_press', 'weighted_pull_up']);
      trackOf(fx, 'A1').rx.repRange = [6, 15];
      assert.deepEqual(estimates(fx), { A: 1392 });
    });

    test('a malformed base range is not widened: a pull-up running from 10 down to 6 leaves the session\'s time unknown', () => {
      const fx = upperDay(['bench_press', 'pull_up']);
      trackOf(fx, 'A1').base.repRange = [10, 6];
      const r = run(fx);
      assert.ok(findingOf(r, 'SESSION_TIME_UNKNOWN', { session: 'A' }), 'SESSION_TIME_UNKNOWN for session A');
    });
  });

  // The two rules at the margin of 8.3 (budgetSec: max(3, ceil(5 % of the cap)) minutes), where the estimate decides.
  describe('the estimate at the budget: D-074 and the shown range of a reps-only track (Stage 6 P4F-02, P8-F01)', () => {
    // A full-body session of a 3-set squat (120 + 3 x 39 + 2 x 120 = 477 s) and a 3-set bench press (495 s), rest 120:
    // 300 + 477 + 495 = 1,272 s, 1,452 s with 1 ramp set before each (D-074), 1,632 s with 2.
    const shortFullBody = (cap) => {
      const fx = notesFixture();
      fx.profile.sessionCapMin = cap;
      fx.plan = buildPlan(
        [{ key: 'A', kind: 'FB', slots: [['A0', 'back_squat', 120, anchor('knee')], ['A1', 'bench_press', 120, anchor('push')]] }],
        { back_squat: { ...TRACK_SPECS.back_squat, sets: 3 }, bench_press: { ...TRACK_SPECS.bench_press, sets: 3 } },
      );
      return fx;
    };

    test('a 30-minute cap fits the session with the 1 ramp set per region its note describes, 1,452 s of a 1,620 s budget (2 would make 1,632 s)', () => {
      assert.equal(findingOf(run(shortFullBody(30)), ...tooShort('A')), undefined);
      assert.equal(findingOf(run(shortFullBody(28)), ...tooShort('A')), undefined);
      const f = findingOf(run(shortFullBody(27)), ...tooShort('A'));
      assert.deepEqual(pick(f.params, ['estimatedSec', 'budgetSec', 'capMin']), { estimatedSec: 1452, budgetSec: 1440, capMin: 27 });
    });

    // Five pull-up sets on the base 6-10 would take 60 + 5 x 39 + 4 x 120 = 735 s; on the shown 6-15, 60 + 5 x 46.5 + 4 x
    // 120 = 772.5 s. With the bench press and its 2 ramp sets: 300 + 772.5 + 495 + 180 = 1,747.5 s (1,710 s on the base).
    test('the pull-up\'s shown range puts 5 sets past a 32-minute budget (1,747.5 > 1,740 s), which the base range (1,710 s) would hide; 33 minutes fit', () => {
      const day = (cap) => {
        const fx = upperDay(['bench_press', 'pull_up'], { pull_up: { sets: 5 } });
        fx.profile.sessionCapMin = cap;
        return fx;
      };
      const f = findingOf(run(day(32)), ...tooShort('A'));
      assert.deepEqual(pick(f.params, ['estimatedSec', 'budgetSec', 'capMin']), { estimatedSec: 1747.5, budgetSec: 1740, capMin: 32 });
      assert.equal(findingOf(run(day(33)), ...tooShort('A')), undefined);
    });
  });
});

describe('C6 the exercise count is as agreed (R-11-055)', () => {
  test('a session holding one managed exercise more than its agreedCount blocks (COUNT_MISMATCH)', () => {
    const fx = baseFixture();
    capOverride(fx, 90);
    addSlot(fx, 'A', 'A5', 'hip_thrust', 150);
    assertBlock(run(fx), 'COUNT_MISMATCH', { session: 'A' });
  });

  test('a session holding one managed exercise fewer than its agreedCount blocks (COUNT_MISMATCH)', () => {
    const fx = baseFixture();
    removeSlot(fx, 'A4');
    assertBlock(run(fx), 'COUNT_MISMATCH', { session: 'A' });
  });

  test('an active session without a managed exercise blocks (NO_MANAGED_EXERCISE)', () => {
    const fx = baseFixture();
    fx.mode = 'recalc';
    for (const s of sessionOf(fx, 'B').slots) Object.assign(s, { managed: false, noteMode: 'user' });
    sessionOf(fx, 'B').agreedCount = 0;
    assertBlock(run(fx), 'NO_MANAGED_EXERCISE', { session: 'B' });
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

  // N = 4 is below the four anchors and one rotation each session holds (smallestCount 5), so the excess is no
  // must-include's: the plan-wide COUNT_TOO_SMALL, which "keep" relaxes.
  test('at build agreedCount above an N below smallestCount needs COUNT_TOO_SMALL {}', () => {
    const fx = baseFixture();
    fx.profile.exercisesPerSession = 4;
    assertOpen(run(fx), [['COUNT_TOO_SMALL', {}]]);
    accept(fx, 'COUNT_TOO_SMALL', {}, { choice: 'keep' });
    assertPasses(run(fx));
  });

  // The excess is classified by the structure alone ([GEN 2.6]): with N = 4 below the four anchors and one rotation, a
  // must-include that sits in an anchor slot (the squat in A's knee anchor) makes no session's excess its own.
  test('a must-include in an anchor slot leaves an N below the structure COUNT_TOO_SMALL {} alone', () => {
    const fx = baseFixture();
    fx.profile.exercisesPerSession = 4;
    fx.profile.preferences.mustInclude = ['back_squat'];
    assertOpen(run(fx), [['COUNT_TOO_SMALL', {}]]);
    accept(fx, 'COUNT_TOO_SMALL', {}, { choice: 'keep' });
    assertPasses(run(fx));
  });

  // N = 5 equals the largest number of anchor and rotation slots in a session, so A's sixth exercise, the must-include,
  // is its excess: as the generator lays it out (origin pinned, which raises smallestCount to 6 but not the structure)
  // and as a hand-edited draft could (origin volume).
  test('agreedCount above N for a must-include needs MUST_INCLUDE_OVER_COUNT for that session', () => {
    for (const origin of [{ slotType: 'pinned' }, { slotType: 'volume' }]) {
      const fx = baseFixture();
      capOverride(fx, 90);
      fx.profile.preferences.mustInclude = ['hip_thrust'];
      addSlot(fx, 'A', 'A5', 'hip_thrust', 150, origin);
      sessionOf(fx, 'A').agreedCount = 6;
      assertOpen(run(fx), [['MUST_INCLUDE_OVER_COUNT', { session: 'A' }]]);
      accept(fx, 'MUST_INCLUDE_OVER_COUNT', { session: 'A' });
      assertPasses(run(fx));
    }
  });

  test('"you decide": a count within generator.countAutoMax passes', () => {
    const fx = baseFixture();
    fx.profile.exercisesPerSession = 'auto';
    assertPasses(run(fx));
  });

  // smallestCount here is 7 (A: four anchors and three rotations), so the limit is max(countAutoMax, 7).
  test('"you decide": nine exercises exceed an intermediate\'s countAutoMax of 8 (COUNT_REDUCED) and fit an advanced lifter\'s 9', () => {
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
    const fx = nine();
    assertOpen(run(fx), [['COUNT_REDUCED', { session: 'A' }]]);
    accept(fx, 'COUNT_REDUCED', { session: 'A' });
    assertPasses(run(fx));
    assertPasses(run(asLevel(nine(), 'advanced')));
  });

  // Seven exercises in A, the two added with origin volume (no checked volume, no balance side): smallestCount stays 5.
  // The returning lifter's band level is beginner (volume.returningBandLevel), so the limit is max(6, 5) = 6; the
  // intermediate's is max(8, 5) = 8. Time A = 4,440 + 397.5 + 420 = 5,257.5 s (its described ramp sets included) within
  // the 96-minute override's (96 - 5) x 60 = 5,460 s.
  test('"you decide": the limit is countAutoMax of the band level, so a returning lifter\'s seventh exercise is COUNT_REDUCED', () => {
    const seven = (fx) => {
      fx.profile.exercisesPerSession = 'auto';
      capOverride(fx, 96);
      addSlot(fx, 'A', 'A5', 'hammer_curl', 90);
      addSlot(fx, 'A', 'A6', 'cable_lateral_raise', 90);
      sessionOf(fx, 'A').agreedCount = 7;
      return fx;
    };
    assertPasses(run(seven(baseFixture())));
    assertOpen(run(seven(asReturning(baseFixture()))), [['COUNT_REDUCED', { session: 'A' }]]);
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

  // Review finding P5-06: a decision records the amount the user accepted (decisionFor's value), so a deeper shortfall,
  // from a lower count or a higher floor, is asked again instead of hiding behind an earlier answer.
  describe('an accepted amount covers that amount and nothing deeper', () => {
    const chestLow = ['VOLUME_BELOW_FLOOR', { muscle: 'chest' }];

    test('chest at 9 of 10 is accepted 1 set under; at 8 (a lower count) it is 2 under, a new decision', () => {
      const fx = baseFixture();
      setSets(fx, 'A2', 4);
      const d = validator.decisionFor(findingOf(run(fx), ...chestLow), { choice: 'accept', at: DAY });
      assert.deepEqual(d, { code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'chest' }, choice: 'accept', value: 1, at: DAY });
      fx.profile.acceptedDecisions.push(d);
      assertPasses(run(fx));
      setSets(fx, 'A2', 3);
      const r = run(fx);
      assertOpen(r, [chestLow]);
      assert.deepEqual(pick(findingOf(r, ...chestLow).params, ['sets', 'floor']), { sets: 8, floor: 10 });
    });

    test('a returning lifter\'s 5 of 6 accepted 1 under is 5 under the floor of 10 once back to level (RETURN_TO_LEVEL): a new decision', () => {
      const fx = asReturning(baseFixture());
      setSets(fx, 'A2', 2);
      setSets(fx, 'B2', 3);
      const f = findingOf(run(fx), ...chestLow);
      assert.deepEqual(pick(f.params, ['sets', 'floor']), { sets: 5, floor: 6 });
      fx.profile.acceptedDecisions.push(validator.decisionFor(f, { choice: 'accept', at: DAY }));
      assertPasses(run(fx));
      asLevel(fx, 'intermediate');
      fx.profile.conservative = { value: false, reasons: [] };
      const r = run(fx);
      assertOpen(r, [chestLow]);
      assert.equal(findingOf(r, ...chestLow).accepted, false);
      // Taking the new shortfall records it, 5 sets, and the plan passes again.
      fx.profile.acceptedDecisions = [validator.decisionFor(findingOf(r, ...chestLow), { choice: 'accept', at: DAY })];
      assert.equal(fx.profile.acceptedDecisions[0].value, 5);
      assertPasses(run(fx));
    });

    test('a shortfall that stays or shrinks stays covered: 1 under the beginner floor, then 1 under the intermediate one (9 of 10)', () => {
      const fx = asReturning(baseFixture());
      setSets(fx, 'A2', 2);
      setSets(fx, 'B2', 3);
      fx.profile.acceptedDecisions.push(validator.decisionFor(findingOf(run(fx), ...chestLow), { choice: 'accept', at: DAY }));
      asLevel(fx, 'intermediate');
      fx.profile.conservative = { value: false, reasons: [] };
      setSets(fx, 'A2', 4);
      setSets(fx, 'B2', 5);
      const r = run(fx);
      assertPasses(r);
      assertAccepted(r, ...chestLow);
    });

    test('a beginner\'s 11 of a ceiling of 10 is accepted 1 over; at 12 it is 2 over, a new decision', () => {
      const chestHigh = ['VOLUME_ABOVE_CEILING', { muscle: 'chest' }];
      const fx = asLevel(baseFixture(), 'beginner');
      // A cap with room for the extra sets keeps C5 out of the picture.
      fx.profile.sessionCapMin = 90;
      setSets(fx, 'A2', 6);
      const d = validator.decisionFor(findingOf(run(fx), ...chestHigh), { choice: 'accept', at: DAY });
      assert.deepEqual(d, { code: 'VOLUME_ABOVE_CEILING', scope: { muscle: 'chest' }, choice: 'accept', value: 1, at: DAY });
      fx.profile.acceptedDecisions.push(d);
      assertPasses(run(fx));
      setSets(fx, 'A2', 7);
      assertOpen(run(fx), [chestHigh]);
    });

    test('a decision recorded without a value, as before amounts were recorded, still relaxes by code and scope', () => {
      const fx = baseFixture();
      setSets(fx, 'A2', 3);
      accept(fx, ...chestLow);
      assertPasses(run(fx));
    });
  });
});

describe('decisionFor and decisionCovers (section 9 accepted amounts)', () => {
  const finding = (code, severity, scope, params) => ({ code, severity, scope, params, accepted: false });

  test('a decision code without an amount records no value and relaxes by code and scope', () => {
    const f = finding('REST_OUTSIDE_RANGE', 'decision', { session: 'A', slot: 'A1' }, { restSeconds: 240, range: [60, 180] });
    const d = validator.decisionFor(f, { choice: 'keep', at: DAY });
    assert.deepEqual(d, { code: 'REST_OUTSIDE_RANGE', scope: { session: 'A', slot: 'A1' }, choice: 'keep', at: DAY });
    assert.equal(validator.decisionCovers(d, f), true);
    assert.equal(validator.decisionCovers({ ...d, scope: { session: 'A', slot: 'A2' } }, f), false);
    assert.equal(validator.decisionCovers({ ...d, code: 'REST_OFF_GRID' }, f), false);
  });

  test('a block, trade-off or info finding records no decision, and no decision relaxes it', () => {
    for (const severity of ['block', 'tradeoff', 'info']) {
      const f = finding('VOLUME_BELOW_FLOOR', severity, { muscle: 'chest' }, { sets: 9, floor: 10 });
      assert.equal(validator.decisionFor(f, { choice: 'accept', at: DAY }), null, severity);
      assert.equal(validator.decisionCovers({ code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'chest' }, choice: 'accept', value: 5, at: DAY }, f), false, severity);
    }
  });

  test('an amount the params cannot give fails closed', () => {
    const f = finding('VOLUME_BELOW_FLOOR', 'decision', { muscle: 'chest' }, { sets: null, floor: 10 });
    assert.equal(validator.decisionFor(f, { choice: 'accept', at: DAY }), null);
    assert.equal(validator.decisionCovers({ code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'chest' }, choice: 'accept', at: DAY }, f), false);
  });

  test('a fractional shortfall is recorded as it is and covers itself: 9.5 of 10 is 0.5 under', () => {
    const f = finding('VOLUME_BELOW_FLOOR', 'decision', { muscle: 'glutes' }, { sets: 9.5, floor: 10 });
    const d = validator.decisionFor(f, { choice: 'accept', at: DAY });
    assert.equal(d.value, 0.5);
    assert.equal(validator.decisionCovers(d, f), true);
    assert.equal(validator.decisionCovers(d, finding('VOLUME_BELOW_FLOOR', 'decision', { muscle: 'glutes' }, { sets: 9, floor: 10 })), false);
  });

  test('a choice or a day the profile cannot store is refused', () => {
    const f = finding('VOLUME_BELOW_FLOOR', 'decision', { muscle: 'chest' }, { sets: 9, floor: 10 });
    const refused = (error) => error?.name === 'EngineError' && error.code === 'INPUT_INVALID';
    assert.throws(() => validator.decisionFor(f, { choice: '', at: DAY }), refused);
    assert.throws(() => validator.decisionFor(f, { choice: 'accept', at: '2026-11-24T00:00:00Z' }), refused);
    assert.throws(() => validator.decisionFor({ code: 'VOLUME_BELOW_FLOOR', severity: 'decision' }, { choice: 'accept', at: DAY }), refused);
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

  // Abs are checked (trunk not opted out) and absent from the upper/lower plan, so they are trained in 0 sessions. The
  // plank lists abs alone and is eligible in U and L; the glute bridge, given abs as a second primary, is eligible in L
  // alone, since glutes are not an upper muscle (split.kinds).
  const absAbsent = (plankHardSets) => {
    const fx = baseFixture();
    fx.profile.planType = 'upper_lower';
    fx.profile.optOuts = ['rear_delts', 'calves'];
    addEntry(fx, 'plank');
    entryOf(fx, 'plank').hardSets = plankHardSets;
    entryOf(fx, 'glute_bridge').muscles.primary = ['glutes', 'abs'];
    fx.plan = upperLowerPlan('U', 'L');
    return fx;
  };

  test('a session may train a muscle only through an entry whose sets credit it: a hardSets false drill does not count ([GEN 2.11]; 8.1 change 126)', () => {
    const drill = findingOf(run(absAbsent(false)), 'FREQUENCY_ONCE', { muscle: 'abs' });
    assert.ok(drill, 'FREQUENCY_ONCE for abs is reported');
    assert.equal(drill.severity, 'tradeoff');
    assert.equal(drill.params.maySessions, 1);
    const hard = findingOf(run(absAbsent(true)), 'FREQUENCY_ONCE', { muscle: 'abs' });
    assert.ok(hard, 'FREQUENCY_ONCE for abs is reported');
    assert.equal(hard.severity, 'decision');
    assert.equal(hard.params.maySessions, 2);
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
      const f = findingOf(r, 'PATTERN_WAIVED', { session, anchor: 'knee' });
      assert.ok(f, `PATTERN_WAIVED for ${session}'s knee anchor is reported`);
      assert.equal(f.severity, 'tradeoff');
    }
    assert.equal(findingOf(r, 'BALANCE_WAIVED', { check: 'kneeHip' })?.severity, 'tradeoff', 'knee/hip balance waived');
    assert.equal(findingOf(r, 'MUSCLE_EXCUSED', { muscle: 'quads' })?.severity, 'tradeoff', 'quads excused');
    assert.equal(findingOf(r, 'MUSCLE_ZERO', { muscle: 'quads' }), undefined);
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
    assert.equal(findingOf(r, 'BALANCE_WAIVED', { check: 'pushPull' })?.severity, 'tradeoff', 'push/pull balance waived');
  });
});

describe('C13 no routine exceeds 150 sets, warm-ups included (block ROUTINE_OVER_150_SETS)', () => {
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
    assertBlock(run(withWarmups(128)), 'ROUTINE_OVER_150_SETS', { session: 'A' });
  });

  test('ramp sets the routine note describes are no sets of the routine (D-062): with warm-ups described, 23 working and 127 written warm-up sets still make 150', () => {
    // The squat writes 127 of its own, so the note describes none before it; the 2 it describes before the bench press
    // count in A's time (C5), not in its sets: counted, they would make 152.
    const fx = withWarmups(127);
    fx.profile.warmupSets = false;
    assertPasses(run(fx));
  });

  test('the sets of the user\'s unmanaged exercise count: 23 + 125 warm-ups + its 2 sets make 150, one more warm-up 151', () => {
    const withOwn = (count) => {
      const fx = withOwnExercise(withWarmups(count), 'A', 'A5');
      fx.mode = 'recalc';
      return fx;
    };
    assertPasses(run(withOwn(125)));
    assertBlock(run(withOwn(126)), 'ROUTINE_OVER_150_SETS', { session: 'A' });
  });
});

describe('C14 notes within budget, plain and impersonal; C26 the pain rule in an exercise note', () => {
  describe('the 10.1 example note against the budget (254 characters, 240 at level 2; 310 and 296 with STOP)', () => {
    // 10.1's example is a fresh build's note: the bench's target is the bottom of its range (assembleDraft), so DO
    // states no aim. A target above the bottom adds " (aim for 10)" (level 2: " (aim 10)"; Stage 6 finding P1-05), which
    // the last test measures.
    const withBudget = (chars) => {
      const fx = notesFixture();
      fx.rules = { 'notes.exerciseBudgetChars': chars };
      const rx = trackOf(fx, 'A0').rx;
      rx.target = rx.repRange[0];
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
      assertBlock(run(withBudget(239)), 'NOTE_OVER_BUDGET', { session: 'A', slot: 'A0' });
    });

    // 4.12: a DraftPlan's draft.loads[].instruction feeds the lines C14 measures. Bench's week-one calibration ([STR K3],
    // a moderate-confidence estimate: set 1 over 12 -> add 2.5 kg, under 8 -> drop 2.5 kg) makes PROGRESS "PROGRESS: week
    // 1: set 1 over 12 -> +2.5 kg; under 8 -> -2.5 kg." at level 2, 63 characters where the bare prescription's is 53, so
    // the note is 250 characters at its shortest: at 249 only the bare prescription fits, at 250 the DraftPlan does too.
    test('a DraftPlan\'s week-one calibration instruction is measured with its note: 250 characters at level 2, not 240', () => {
      const CALIBRATE = { kind: 'calibrate', upIfRepsAbove: 12, downIfRepsBelow: 8, rir: 2, step: 2.5, unit: 'kg' };
      const estimated = (budget) => {
        const fx = withBudget(budget);
        trackOf(fx, 'A0').confidence = 'moderate';
        return fx;
      };
      const draftOf = (fx) => {
        const load = {
          slot: 'A0', trackId: 'tr-C0000003-1', load: 6000, unit: 'kg', state: 'PROGRESSING', status: 'ok', confidence: 'moderate',
          instruction: CALIBRATE, flags: [],
        };
        return { schema: 'draft-plan/1', name: fx.profile.planName, prescription: fx.plan, draft: { loads: [load] } };
      };
      const tight = estimated(249);
      assertPasses(run(tight));
      assertBlock(validatePlan(draftOf(tight), ctxOf(tight)), 'NOTE_OVER_BUDGET', { session: 'A', slot: 'A0' });
      const room = estimated(250);
      assertPasses(validatePlan(draftOf(room), ctxOf(room)));
    });

    // 10.1 (Stage 6 finding P1-05): a recalculation that raised the target to 10 in 8-12 makes DO "DO: 3 x 8-12 (aim for
    // 10), stop 1-2 reps before failure. Rest 2 min." and, from level 2, "DO: 3 x 8-12 (aim 10), 1-2 reps short. Rest 2
    // min.", so the note is 267 characters, 249 at level 2: at 249 it fits exactly, at 248 it blocks.
    test('a raised rep target adds its aim to DO and C14 measures it: 249 characters at level 2, not 240', () => {
      const raised = (chars) => {
        const fx = withBudget(chars);
        fx.mode = 'recalc';
        trackOf(fx, 'A0').rx.target = 10;
        return fx;
      };
      assertPasses(run(raised(249)));
      assertBlock(run(raised(248)), 'NOTE_OVER_BUDGET', { session: 'A', slot: 'A0' });
    });
  });

  test('an exercise note over budget blocks (R-11-063)', () => {
    const fx = baseFixture();
    entryOf(fx, 'bench_press').note.setup = LONG_SETUP;
    assertBlock(run(fx), 'NOTE_OVER_BUDGET', { session: 'A', slot: 'A2' });
  });

  test('a forbidden character that would reach a note fails closed', () => {
    const fx = baseFixture();
    entryOf(fx, 'bench_press').note.cues[0] = 'Lower to @ mid-chest';
    failsClosed(() => run(fx), (r) => assertBlock(r, ['NOTE_MARKUP', 'NOTE_RENDER_FAILED'], { session: 'A', slot: 'A2' }));
  });

  test('a Markdown marker that would reach a note fails closed', () => {
    const fx = baseFixture();
    entryOf(fx, 'incline_press').note.cues[1] = 'Press up **hard**';
    failsClosed(() => run(fx), (r) => assertBlock(r, ['NOTE_MARKUP', 'NOTE_RENDER_FAILED'], { session: 'B', slot: 'B2' }));
  });

  test('a routine title with a Markdown marker blocks', () => {
    const fx = baseFixture();
    sessionOf(fx, 'A').title = 'A - Full Body #1';
    assertBlock(run(fx), 'TITLE_MARKUP', { session: 'A' });
  });

  // The routine note of 10.3 for "Full Body 2x" (full body, no ramp sets in the routine) names each session's lifts
  // the ramp sets go before (Stage 6 findings P5R-07 and P1L-01): A's "Squat (Barbell) and before Bench Press
  // (Barbell)" makes 330 characters at version 1, B's "Leg Press (Machine) and before Incline Bench Press
  // (Dumbbell)" 343, and version 10 adds one character to each (node as a calculator). D-093's range line (57
  // characters and its line break) made each 58 longer than the 272 and 285 before it.
  test('the routine note carries ctx.noteVersion, else the plan header\'s, else 1, and is measured with it', () => {
    const fx = baseFixture();
    fx.rules = { 'notes.routineBudgetChars': 343 };
    assertPasses(run(fx));
    const over = [['ROUTINE_NOTE_OVER_BUDGET', { session: 'B' }]];
    fx.noteVersion = 10;
    assertBlocks(run(fx), ...over);
    assertNo(run(fx), 'ROUTINE_NOTE_OVER_BUDGET', { session: 'A' });
    fx.noteVersion = 9;
    assertPasses(run(fx));
    // A Plan whose header says version 10, with and without ctx.noteVersion.
    delete fx.noteVersion;
    const plan = { schema: 'plan/1', header: { version: 10, noteVersion: 10 }, prescription: fx.plan };
    assertBlocks(validatePlan(plan, ctxOf(fx)), ...over);
    assertPasses(validatePlan(plan, { ...ctxOf(fx), noteVersion: 1 }));
  });

  // D-097 (DESIGN.md 10.3): the warm-up line states time.generalWarmupSec in whole minutes, the easy warm-up every
  // estimate counts; a time it cannot state (90 s) is refused, never rounded, so C14 blocks each routine note. At 0 the
  // line names the ramp sets alone and the plan still passes, as it does at 240 s (a longer warm-up would push this
  // fixture's sessions past their cap, C5).
  test('a general warm-up that is not a whole number of minutes blocks every routine note (ROUTINE_NOTE_RENDER_FAILED); 0 and 240 s pass', () => {
    const fx = baseFixture();
    fx.rules = { 'time.generalWarmupSec': 90 };
    const r = run(fx);
    for (const s of fx.plan.sessions) assertBlock(r, 'ROUTINE_NOTE_RENDER_FAILED', { session: s.key });
    for (const sec of [0, 240]) {
      fx.rules = { 'time.generalWarmupSec': sec };
      assertPasses(run(fx));
    }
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
        assertBlock(run(named(planName, { injuries: [injury('knee')] })), 'PLAN_NAME_PERSONAL', {});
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
      assertBlock(run(named('Hospital Plan', { anythingElse: 'I work night shifts at the hospital' })), 'PLAN_NAME_PERSONAL', {});
    });

    test('free-text words that the database text also uses are allowed', () => {
      assertPasses(run(named('Shoulder Blades 2x', { anythingElse: 'my shoulder blades feel tight' })));
    });

    test('the phrasebook\'s label for a reported region is a marker phrase too', () => {
      const fx = named('Knie Kraft 1x', { injuries: [injury('knee')], language: 'de' });
      assertPasses(run(fx));
      fx.phrasebook = { schema: 'phrasebook/1', lang: 'de', phrases: { 'region.knee': 'Knie' } };
      assertBlock(run(fx), 'PLAN_NAME_PERSONAL', {});
    });

    test('a name with a marker the loaded rules file forbids is refused (PLAN_NAME_MARKUP) in build mode only', () => {
      assertPasses(run(named('Push+Pull 1x')));
      const tuned = named('Push+Pull 1x');
      tuned.rules = { 'notes.markupMarkers': ['**', '__', '#', '`', '+'] };
      assertBlock(run(tuned), 'PLAN_NAME_MARKUP', {});
      tuned.mode = 'recalc';
      assertPasses(run(tuned));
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
      assertBlock(run(kneeNotes(BENCH_KNEE_CUE)), 'PHRASE_PERSONAL', { phrase: 'entry.bench_press.cue.1' });
    });

    test('phrases whose source concerns the region pass, and the notes take the translated labels', () => {
      const fx = kneeBase({
        'label.DO': 'MACHEN:', 'label.HOW': 'WIE:', 'label.PROGRESS': 'STEIGERN:', 'label.SWAP': 'TAUSCH:', 'label.STOP': 'STOPP:',
        'entry.back_squat.cue.1': 'Knie zeigen zu den Zehen', 'caution.back_squat.squat_knees': 'Knie über den Zehen halten.',
      });
      assertPasses(run(fx));
    });

    test('a phrase copying three words in a row of the profile\'s free text blocks, though its source concerns the region (R-10-044)', () => {
      assertBlock(run(kneeBase(COPIED_RUN)), 'PHRASE_PERSONAL', { phrase: 'caution.back_squat.squat_knees' });
    });

    test('at recalculation and rollback a stored phrase naming a newly reported region is dropped, so the note is written in English', () => {
      // At a 249-character budget the English note fits exactly at level 2 (its DO states the aim of the bench's target,
      // 10 in 8-12: " (aim 10)", Stage 6 finding P1-05); a cue 3 or 4 characters longer cannot fit.
      for (const mode of ['recalc', 'rollback']) {
        const dropped = kneeNotes(BENCH_KNEE_CUE);
        Object.assign(dropped, { mode, rules: { 'notes.exerciseBudgetChars': 249 } });
        assertPasses(run(dropped));
        assertNo(run(dropped), 'PHRASE_PERSONAL', { phrase: 'entry.bench_press.cue.1' });
        const kept = kneeNotes({ 'entry.bench_press.cue.1': 'Bis zur Brust absenken' });
        Object.assign(kept, { mode, rules: { 'notes.exerciseBudgetChars': 249 } });
        assertBlock(run(kept), 'NOTE_OVER_BUDGET', { session: 'A', slot: 'A0' });
      }
    });

    test('at recalculation and rollback a stored phrase is not checked again for copied free text', () => {
      for (const mode of ['recalc', 'rollback']) {
        const fx = kneeBase(COPIED_RUN);
        fx.mode = mode;
        assertPasses(run(fx));
      }
    });

    // 10.7 (8.1 change 131): a stored phrasebook in another language than English that lacks the label of a region
    // reported after it was supplied cannot show where a phrase names that region, so every stored phrase whose request
    // does not concern that region is dropped until a phrasebook with the label is supplied. Bench's cue concerns the
    // regions bench loads (shoulder, elbow, wrist), so a knee report drops it and an elbow report (stress 1, no caution
    // to carry) keeps it; at a 249-character budget the English note fits exactly at level 2 (with the aim of the bench's
    // target, Stage 6 finding P1-05) and the longer cue does not.
    test('at recalculation and rollback a phrasebook without a reported region\'s label renders every phrase not concerning it in English', () => {
      for (const mode of ['recalc', 'rollback']) {
        const unlabeled = (region, { lang = 'de', cue = 'Bis zur Brust absenken', label = null } = {}) => {
          const fx = notesFixture();
          Object.assign(fx, { mode, rules: { 'notes.exerciseBudgetChars': 249 } });
          fx.profile.language = lang.split('-')[0];
          fx.profile.injuries.push(injury(region));
          fx.phrasebook = { schema: 'phrasebook/1', lang, phrases: { 'entry.bench_press.cue.1': cue } };
          if (label !== null) fx.phrasebook.phrases[`region.${region}`] = label;
          return fx;
        };
        const over = ['NOTE_OVER_BUDGET', { session: 'A', slot: 'A0' }];
        assertPasses(run(unlabeled('knee')));
        assertBlock(run(unlabeled('knee', { label: 'Knie' })), ...over);
        assertBlock(run(unlabeled('elbow')), ...over);
        // An English phrasebook (primary subtag en) needs no label: the English one is a marker already.
        assertBlock(run(unlabeled('knee', { lang: 'en-GB', cue: 'Lower to the mid-chest' })), ...over);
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
      assertBlock(run(fx), 'NOTE_OVER_BUDGET', { session: 'A', slot: 'A0' });
    });

    test('a carried-over HOW is measured as written: a stored line that no longer fits blocks', () => {
      assertBlock(run(carriedFixture({ storedHow: LONG_HOW })), 'NOTE_OVER_BUDGET', { session: 'A', slot: 'A0' });
    });

    test('a carried-over HOW the user rewrote in the app (userOwned) is not counted, so the same note passes', () => {
      const fx = carriedFixture({ storedHow: LONG_HOW });
      fx.userOwned = { A: { A0: ['HOW'] } };
      assertPasses(run(fx));
    });

    // 4.18's case: the stored note is 396 characters at level 0 (55 + 233 + 53 + 52 and three line breaks); a pain
    // reduction adds " Lighter this week." to DO, 415 counted with the carried HOW and 401 with DO's short form, so a
    // counted HOW is rendered again, and the fresh HOW from the long setup leaves the note far over 400. Uncounted, the
    // note is 74 + 53 + 52 + 2 = 181 characters with the user's HOW carried. Bench is at 50 kg, so a PROGRESS line that
    // states the step from the reduced 40 kg (add 12.5 kg) instead of the base step (add 2.5 kg) adds one character
    // and leaves both verdicts as they are. Stage 6 p3-advanced N9 (the progression change of the last round) words a
    // pain hold's DO "Lighter for now." (17 characters with its space, 2 fewer), so the carried HOW here is 4 characters
    // longer ("and then press"): 417 counted and 403 with DO's short form, the same verdicts.
    const HOW_237 = HOW_233.replace('chest, then press', 'chest, and then press');
    test('4.18\'s note whose DO gains " Lighter for now." passes with a HOW the user owns carried and uncounted', () => {
      const lighter = (userOwned) => {
        const fx = carriedFixture({ storedHow: HOW_237 });
        const t = trackOf(fx, 'A0');
        t.rx.load = 5000;
        refreshTop(t);
        t.state = 'PAIN_HOLD';
        fx.plan.overlays['ov-0001'] = painOverlay(t.trackId);
        fx.userOwned = userOwned;
        return fx;
      };
      assert.equal([EXAMPLE_NOTE.DO, HOW_233, EXAMPLE_NOTE.PROGRESS, EXAMPLE_NOTE.SWAP].join('\n').length, 396);
      assert.equal(HOW_237.length, 237);
      assertPasses(run(lighter({ A: { A0: ['HOW'] } })));
      assertBlock(run(lighter({})), 'NOTE_OVER_BUDGET', { session: 'A', slot: 'A0' });
    });

    test('ctx.refreshNotes renders every HOW and SWAP again, and so does a stored line without recorded inputs', () => {
      // The stored HOW fits; a fresh one from the long setup leaves the note over budget.
      assertPasses(run(carriedFixture()));
      const refresh = carriedFixture();
      refresh.refreshNotes = true;
      assertBlock(run(refresh), 'NOTE_OVER_BUDGET', { session: 'A', slot: 'A0' });
      const unrecorded = carriedFixture();
      unrecorded.pushed.A.generatedInputs = {};
      assertBlock(run(unrecorded), 'NOTE_OVER_BUDGET', { session: 'A', slot: 'A0' });
    });

    // Bench's carried SWAP names Chest Press (Machine), which now holds A1 (the incline press a pain swap turned into it).
    // Rendered again, the line could not name it ("not already in the session") and would take the 347-character title
    // of the next joint-friendlier swap, over budget at every level; carried over, it passes.
    test('a carried-over SWAP stays when a swap it names has entered the session', () => {
      const fx = notesFixture();
      fx.mode = 'recalc';
      fx.plan = buildPlan(
        [{ key: 'A', kind: 'U', slots: [['A0', 'bench_press', 120, anchor('push')], ['A1', 'chest_press_machine', 120, { slotType: 'adopted' }]] }],
        { bench_press: { ...TRACK_SPECS.bench_press, sets: 3 } },
      );
      sessionOf(fx, 'A').agreedCount = 2;
      addEntry(fx, 'long_title_press');
      entryOf(fx, 'bench_press').swaps.push({ entryId: 'long_title_press', reasons: ['joint_friendlier'] });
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
      assertBlock(run(fx), 'NOTE_OVER_BUDGET', { session: 'A', slot: 'A0' });
    });
  });

  // 10.1 by D-088 (BRIEF §8 "SWAP: <option 1> / <joint-friendly option 2>", amending 8.1 change 122 and 16.4 #30): the
  // joint-friendly option 2, the only swap for pain, is no harsher than the entry (6a "Swap reasons": a shared primary
  // muscle, a hard-set target for a hard-set entry, and no joint region above the entry's): its first such
  // joint_friendlier swap, else its first such swap, else the slot's first such alternative. Option 1, for a busy or
  // missing station, is any other available swap (same stimulus on other equipment first) and may be harsher, in which
  // case the line marks option 2 "gentler:" or says "none gentler". Bench (chest; shoulder 2, elbow 1, wrist 1) lists
  // Bench Press (Dumbbell) (shoulder 1, elbow 1, wrist 1; same stimulus and joint friendlier) and Chest Press (Machine)
  // (shoulder 1, elbow 1; joint friendlier). Knee stress 1, which bench does not load, makes a target harsher. The
  // 347-character title of the floor press (chest; shoulder 1, elbow 1), added as a further joint-friendlier swap or as
  // a same-stimulus one, cannot fit the note at any level, so NOTE_OVER_BUDGET shows that it is named.
  describe('the SWAP line\'s two options: option 2, the pain route, no harsher than the entry; option 1 any available swap (10.1, 10.6, D-088)', () => {
    const BENCH = { session: 'A', slot: 'A0' };
    const noneFits = (r) => findingOf(r, 'SWAP_NONE', BENCH);
    const withLongSwap = (fx, reason = 'joint_friendlier') => {
      addEntry(fx, 'long_title_press');
      entryOf(fx, 'bench_press').swaps.push({ entryId: 'long_title_press', reasons: [reason] });
      return fx;
    };
    const harsher = (fx, ...ids) => {
      for (const id of ids) entryOf(fx, id).joints.knee = 1;
      return fx;
    };
    // The options C14 renders bench's line from (`noteSwapsFor`, which `swapsOf` calls), by entry id and role.
    const optionsOf = (fx, slotKey = 'A0') => {
      const slot = slotOf(fx, slotKey);
      const db = makeDb(fx.entries);
      const o = validator.noteSwapsFor(db.entries.get(slot.entryId), {
        selfId: slot.entryId, alternatives: slot.alternatives ?? [], sessionEntryIds: sessionOf(fx, 'A').slots.map((x) => x.entryId), inPool: (id) => db.entries.has(id), db,
      }, (id) => db.entries.get(id).hevy.title);
      return { first: o.first === null ? null : [o.first.entryId, o.first.gentle], second: o.second?.entryId ?? null };
    };

    test('with both of bench\'s swaps harsher the line still names option 1 and says "none gentler": no SWAP_NONE, which fires only when the exercise has no available swap at all', () => {
      const plain = run(notesFixture());
      assertPasses(plain);
      assert.equal(noneFits(plain), undefined);
      const both = harsher(notesFixture(), 'bench_press_dumbbell', 'chest_press_machine');
      assert.deepEqual(optionsOf(both), { first: ['bench_press_dumbbell', false], second: null });
      const named = run(both);
      assertPasses(named);
      assert.equal(noneFits(named), undefined, 'the line names Bench Press (Dumbbell) for a busy station');
      const none = notesFixture();
      entryOf(none, 'bench_press').swaps = [];
      assert.deepEqual(optionsOf(none), { first: null, second: null });
      assertPasses(run(none));
      assert.equal(noneFits(run(none))?.severity, 'info', 'no available swap at all: SWAP_NONE, an info finding only');
      const banned = notesFixture();
      banned.profile.overrides.ban = ['bench_press_dumbbell', 'chest_press_machine'];
      assert.equal(noneFits(run(banned))?.severity, 'info', 'every swap out of the pool is no available swap');
    });

    test('a harsher same-stimulus swap is option 1, named for a busy station, while option 2 stays the joint-friendly no-harsher one', () => {
      const fx = () => {
        const f = notesFixture();
        addEntry(f, 'long_title_press');
        entryOf(f, 'bench_press').swaps = [{ entryId: 'long_title_press', reasons: ['same_stimulus_other_equipment'] }, { entryId: 'chest_press_machine', reasons: ['joint_friendlier'] }];
        return f;
      };
      assert.deepEqual(optionsOf(harsher(fx(), 'long_title_press')), { first: ['long_title_press', false], second: 'chest_press_machine' });
      assertBlock(run(harsher(fx(), 'long_title_press')), 'NOTE_OVER_BUDGET', BENCH);
      assert.deepEqual(optionsOf(fx()), { first: ['long_title_press', true], second: 'chest_press_machine' });
      // With option 1 off the line (banned), option 2 alone fits.
      const banned = harsher(fx(), 'long_title_press');
      banned.profile.overrides.ban = ['long_title_press'];
      assertPasses(run(banned));
    });

    test('a harsher joint-friendlier swap is left off option 2: the next no-harsher swap takes the place, and the harsher one may be option 1', () => {
      assertPasses(run(withLongSwap(notesFixture())));
      assert.deepEqual(optionsOf(withLongSwap(notesFixture())), { first: ['chest_press_machine', true], second: 'bench_press_dumbbell' });
      assert.deepEqual(optionsOf(harsher(withLongSwap(notesFixture()), 'bench_press_dumbbell')), { first: ['bench_press_dumbbell', false], second: 'chest_press_machine' });
      assertPasses(run(harsher(withLongSwap(notesFixture()), 'bench_press_dumbbell')));
      // With both joint-friendlier presses harsher, option 2 is the floor press, whose title cannot fit.
      assert.deepEqual(optionsOf(harsher(withLongSwap(notesFixture()), 'bench_press_dumbbell', 'chest_press_machine')), { first: ['bench_press_dumbbell', false], second: 'long_title_press' });
      assertBlock(run(harsher(withLongSwap(notesFixture()), 'bench_press_dumbbell', 'chest_press_machine')), 'NOTE_OVER_BUDGET', BENCH);
      // With the floor press harsher too there is no option 2: the line names option 1 and says "none gentler".
      const none = run(harsher(withLongSwap(notesFixture()), 'bench_press_dumbbell', 'chest_press_machine', 'long_title_press'));
      assertPasses(none);
      assert.equal(noneFits(none), undefined);
    });

    test('a target that trains another muscle, or a control drill (hardSets false), is never option 2: it is option 1, with "none gentler"', () => {
      const only = (swap) => {
        const fx = notesFixture();
        entryOf(fx, 'bench_press').swaps = [swap];
        return fx;
      };
      const incline = only({ entryId: 'incline_press', reasons: ['same_stimulus_other_equipment'] });
      assert.deepEqual(optionsOf(incline), { first: null, second: 'incline_press' });
      assertPasses(run(incline));
      assert.equal(noneFits(run(incline)), undefined);
      // The pulldown loads no region above bench's, but trains the lats.
      const pulldown = only({ entryId: 'lat_pulldown', reasons: ['joint_friendlier'] });
      assert.deepEqual(optionsOf(pulldown), { first: ['lat_pulldown', false], second: null });
      assert.equal(noneFits(run(pulldown)), undefined);
      const drill = only({ entryId: 'chest_press_machine', reasons: ['joint_friendlier'] });
      entryOf(drill, 'chest_press_machine').hardSets = false;
      assert.deepEqual(optionsOf(drill), { first: ['chest_press_machine', false], second: null });
      assert.equal(noneFits(run(drill)), undefined);
    });

    test('the slot\'s alternatives fill option 2 only when no harsher, and option 1 when nothing else is available', () => {
      const alternative = () => {
        const fx = harsher(notesFixture(), 'bench_press_dumbbell', 'chest_press_machine');
        slotOf(fx, 'A0').alternatives = ['incline_press'];
        return fx;
      };
      assert.deepEqual(optionsOf(alternative()), { first: ['bench_press_dumbbell', false], second: 'incline_press' });
      const named = run(alternative());
      assertPasses(named);
      assert.equal(noneFits(named), undefined);
      assert.deepEqual(optionsOf(harsher(alternative(), 'incline_press')), { first: ['bench_press_dumbbell', false], second: null });
      assert.equal(noneFits(run(harsher(alternative(), 'incline_press'))), undefined);
      const onlyAlternative = harsher(alternative(), 'incline_press');
      entryOf(onlyAlternative, 'bench_press').swaps = [];
      assert.deepEqual(optionsOf(onlyAlternative), { first: ['incline_press', false], second: null });
      assert.equal(noneFits(run(onlyAlternative)), undefined);
    });

    test('a transient slot, which has no joint profile, keeps 8.11\'s list whatever its candidates\' joints', () => {
      const fx = pulloverFixture();
      addEntry(fx, 'straight_arm_pulldown');
      entryOf(fx, 'straight_arm_pulldown').joints = { ...ZERO_JOINTS, shoulder: 3, elbow: 3, lower_back: 3 };
      const r = run(fx);
      assertPasses(r);
      assert.equal(findingOf(r, 'SWAP_NONE', { session: 'A', slot: 'A4' }), undefined);
    });

    // The stored SWAP names Bench Press (Dumbbell) / Chest Press (Machine) unmarked, so it offers both for pain;
    // carried over it fits, rendered again with the floor press as option 2 it cannot.
    test('a carried-over SWAP whose pain route a database release made harsher is rendered again', () => {
      assertPasses(run(withLongSwap(carriedFixture({ longSetup: false }))));
      assertBlock(run(harsher(withLongSwap(carriedFixture({ longSetup: false })), 'bench_press_dumbbell', 'chest_press_machine')), 'NOTE_OVER_BUDGET', BENCH);
    });

    // D-088: C14's carried-SWAP safety holds only the line's pain route to the no-harsher rule. Chest Press (Machine)
    // holds A1, so a fresh render cannot name it and takes the floor press as option 2 (over budget at every level).
    // A release rates bench at wrist 0, which makes Bench Press (Dumbbell) (wrist 1) harsher than bench.
    test('a carried line that marks option 2 "gentler" stays when only option 1 became harsher (bench at wrist 0, the dumbbell press at 1); unmarked, or with option 2 harsher, it is rendered again', () => {
      const fx = (swapLine, swapIds) => {
        const f = withLongSwap(notesFixture());
        f.mode = 'recalc';
        f.plan = buildPlan(
          [{ key: 'A', kind: 'U', slots: [['A0', 'bench_press', 120, anchor('push')], ['A1', 'chest_press_machine', 120, { slotType: 'adopted' }]] }],
          { bench_press: { ...TRACK_SPECS.bench_press, sets: 3 } },
        );
        sessionOf(f, 'A').agreedCount = 2;
        entryOf(f, 'bench_press').joints.wrist = 0;
        f.pushed = pushedFor(f, { ...EXAMPLE_NOTE, SWAP: swapLine }, { swapIds });
        f.pushed.A.baseline.exercises[1].templateId = 'C0000008';
        f.userOwned = {};
        return f;
      };
      const ids = ['bench_press_dumbbell', 'chest_press_machine'];
      assertPasses(run(fx('SWAP: Bench Press (Dumbbell) / gentler: Chest Press (Machine)', ids)));
      assertPasses(run(fx('SWAP: Bench Press (Dumbbell) / none gentler; if pain says stop, skip it today.', ['bench_press_dumbbell'])));
      assertBlock(run(fx(EXAMPLE_NOTE.SWAP, ids)), 'NOTE_OVER_BUDGET', BENCH);
      assertBlock(run(harsher(fx('SWAP: Bench Press (Dumbbell) / gentler: Chest Press (Machine)', ids), 'chest_press_machine')), 'NOTE_OVER_BUDGET', BENCH);
      assertBlock(run(fx('SWAP: Bench Press (Dumbbell)', ['bench_press_dumbbell'])), 'NOTE_OVER_BUDGET', BENCH);
    });
  });

  // The stored SWAP line's pain route read from the line (D-088): `swapPainRoutes`, and the ids a rendered line names
  // in line order (`namedSwapIds`, 10.6 generatedInputs.swapIds).
  describe('swapPainRoutes and namedSwapIds: the roles of a SWAP line\'s names (10.1, 10.6, D-088)', () => {
    const routes = validator.swapPainRoutes;
    const NONE_GENTLER = 'none gentler; if pain says stop, skip it today.';
    const GERMAN = { schema: 'phrasebook/1', lang: 'de', phrases: { 'label.SWAP': 'TAUSCH:', 'swap.gentler': 'sanfter: {name}', 'swap.noneGentler': 'keine sanftere; wenn der Schmerz Stopp sagt, lass sie heute aus.' } };

    test('a line that marks option 2 offers only it for pain; "none gentler" offers none; every other line offers every name it records', () => {
      assert.deepEqual(routes('SWAP: Bench Press (Dumbbell) / gentler: Chest Press (Machine)', ['a', 'b'], null), ['b']);
      assert.deepEqual(routes(`SWAP: Bench Press (Dumbbell) / ${NONE_GENTLER}`, ['a'], null), []);
      assert.deepEqual(routes('SWAP: Bench Press (Dumbbell) / Chest Press (Machine)', ['a', 'b'], null), ['a', 'b']);
      assert.deepEqual(routes('SWAP: Chest Press (Machine)', ['b'], null), ['b']);
      assert.deepEqual(routes('SWAP: none as gentle here; if pain says stop, skip it today.', [], null), []);
      assert.deepEqual(routes(null, ['a'], null), ['a'], 'no stored line: the strict reading');
      assert.deepEqual(routes('SWAP: Bench Press (Dumbbell) / gentler: Chest Press (Machine)', ['b'], null), ['b'], 'one id recorded for a marked line: every recorded id');
    });

    test('a translated marker counts in the plan\'s phrasebook; one translated again since, or a translation that marks nothing, is read the strict way', () => {
      assert.deepEqual(routes('TAUSCH: Bankdrücken (Kurzhantel) / sanfter: Brustpresse (Maschine)', ['a', 'b'], GERMAN), ['b']);
      assert.deepEqual(routes('TAUSCH: Bankdrücken (Kurzhantel) / keine sanftere; wenn der Schmerz Stopp sagt, lass sie heute aus.', ['a'], GERMAN), []);
      assert.deepEqual(routes('TAUSCH: Bankdrücken (Kurzhantel) / sanfter: Brustpresse (Maschine)', ['a', 'b'], null), ['a', 'b']);
      const bare = { ...GERMAN, phrases: { ...GERMAN.phrases, 'swap.gentler': '{name}' } };
      assert.deepEqual(routes('TAUSCH: Bankdrücken (Kurzhantel) / Brustpresse (Maschine)', ['a', 'b'], bare), ['a', 'b']);
    });

    test('namedSwapIds: the options on the line in line order, a name the line does not hold left out, one exercise given as both options once', () => {
      const named = validator.namedSwapIds;
      const A = { entryId: 'a', title: 'Bench Press (Dumbbell)', gentle: false };
      const B = { entryId: 'b', title: 'Chest Press (Machine)' };
      assert.deepEqual(named('SWAP: Bench Press (Dumbbell) / gentler: Chest Press (Machine)', { first: A, second: B }, null), ['a', 'b']);
      assert.deepEqual(named(`SWAP: Bench Press (Dumbbell) / ${NONE_GENTLER}`, { first: A, second: null }, null), ['a']);
      assert.deepEqual(named('SWAP: Chest Press (Machine)', { first: { ...A, title: 'Press 100%' }, second: B }, null), ['b'], 'option 1 kept off the line');
      assert.deepEqual(named('SWAP: Chest Press (Machine)', { first: { ...B, gentle: true }, second: B }, null), ['b']);
      assert.deepEqual(named('TAUSCH: Bankdrücken (Kurzhantel) / sanfter: Brustpresse (Maschine)', { first: A, second: B }, { phrases: { 'name.a': 'Bankdrücken (Kurzhantel)', 'name.b': 'Brustpresse (Maschine)' } }), ['a', 'b']);
      assert.deepEqual(named('SWAP: Bench Press (Dumbbell) / Chest Press (Machine)', [A, B], null), ['a', 'b'], 'the list form');
      assert.deepEqual(named(undefined, { first: A, second: B }, null), []);
    });

    // Stage 7 P7-S7-05 (D-071): a stored line naming an exercise the database ranks only as harder than the slot's is
    // never carried over. The entry's own record governs an exercise it lists; one it does not list is read from its own
    // swaps and along a chain of rankings. The beginner's negative pull-up carried "Chin Up / gentler: Chest Supported
    // Incline Row (Dumbbell)": the chin-up, a slot alternative, lists the negative as joint friendlier and easier.
    test('carriedSwapSafe: a stored line naming an exercise the database ranks only as harder than the entry is not safe; a tie by equipment, the entry\'s own record and skill rank nothing', () => {
      const safe = validator.carriedSwapSafe;
      const LINE = 'SWAP: Chin Up / gentler: Chest Supported Incline Row (Dumbbell)';
      const IDS = ['chin_up', 'cs_row'];
      const toy = (id, primary, joints, skill, swaps = []) => ({ id, skill, muscles: { primary, secondary: [] }, joints, swaps: swaps.map(([entryId, ...reasons]) => ({ entryId, reasons })) });
      const negative = toy('negative_pull_up', ['lats'], { shoulder: 1, elbow: 1 }, 'low', [['cs_row', 'joint_friendlier', 'easier']]);
      const csRow = toy('cs_row', ['lats', 'upper_back'], { elbow: 1 }, 'low');
      const chinUp = toy('chin_up', ['lats', 'biceps'], { shoulder: 2, elbow: 1 }, 'moderate');
      const ranked = (...reasons) => ({ ...chinUp, swaps: [{ entryId: 'negative_pull_up', reasons }] });
      const listing = (...reasons) => ({ ...negative, swaps: [...negative.swaps, { entryId: 'chin_up', reasons }] });
      const check = (entry, ...others) => safe(LINE, IDS, { entry, inPool: () => true, db: { entries: new Map([entry, csRow, ...others].map((e) => [e.id, e])) }, phrasebook: null });
      assert.equal(check(negative, chinUp), true, 'control: a harsher option 1 of higher skill that no ranking calls harder stays, the line marking option 2');
      assert.equal(check(negative, ranked('joint_friendlier', 'easier')), false, 'the chin-up lists the negative as joint friendlier and easier');
      assert.equal(check(negative, ranked('same_stimulus_other_equipment', 'joint_friendlier', 'easier')), true, 'control: listing it for the same stimulus too, a tie by equipment');
      const pullUp = toy('pull_up', ['lats'], { shoulder: 2, elbow: 1 }, 'moderate', [['chin_up', 'harder']]);
      assert.equal(check({ ...negative, swaps: [...negative.swaps, { entryId: 'pull_up', reasons: ['harder'] }] }, chinUp, pullUp), false, 'a chain: listed only as harder by the pull-up the negative lists only as harder');
      assert.equal(check(listing('harder'), chinUp), false, 'the negative lists the chin-up only as harder');
      assert.equal(check(listing('same_stimulus_other_equipment', 'harder'), ranked('joint_friendlier', 'easier')), true, 'control: the negative lists it as harder and the same stimulus, and its own record governs');
      assert.equal(safe(LINE, IDS, { entry: negative, inPool: () => true, db: { entries: new Map([negative, csRow].map((e) => [e.id, e])) }, phrasebook: null }), false, 'a named exercise the database lacks cannot be shown no harder');
    });
  });

  describe('a note whose refresh notes.hardCapChars skips (10.2, 4.18 NoteWritten): C14\'s NOTE_AT_CAP', () => {
    // Hevy's note of bench holds the user's text near 10,000 characters around our stored lines and our intact STOP
    // line: the merge with this run's lines passes the cap, so the note is sent as Hevy holds it (9,995 characters).
    const capped = () => {
      const fx = notesFixture();
      fx.mode = 'recalc';
      fx.pushed = pushedFor(fx, EXAMPLE_NOTE);
      fx.userOwned = {};
      fx.written = { A: { A0: { capped: true, hasStop: true, withStop: 9995 } } };
      return fx;
    };
    const atCapOf = (r, session, slot) => atCap(r).find((f) => canonicalJson(f.scope) === canonicalJson({ session, slot }));

    // NOTE_AT_CAP holds back the note's routine only: passed, blocking and the stamp leave it out.
    function assertHeldBack(r, labels) {
      checkResult(r);
      assert.equal(r.passed, true, `only the routine is held back: ${open(r).map(keyOf).join('; ')}`);
      assert.deepEqual(r.blocking, []);
      assert.ok(isPlainObject(r.stamp));
      const f = atCapOf(r, 'A', 'A0');
      assert.ok(f, `NOTE_AT_CAP for A0: ${r.findings.map(keyOf).join('; ')}`);
      assert.equal(f.severity, 'block');
      assert.equal(f.accepted, false);
      assert.deepEqual([...f.params.labels].sort(), [...labels].sort());
    }

    test('a capped note whose stored lines still hold is sent as Hevy holds it: no finding', () => {
      const r = run(capped());
      assertPasses(r);
      assert.deepEqual(atCap(r), []);
    });

    test('a capped note whose only new line is PROGRESS gives no NOTE_AT_CAP', () => {
      const fx = capped();
      fx.pushed = pushedFor(fx, { ...EXAMPLE_NOTE, PROGRESS: 'PROGRESS: all sets at 12 -> add 5 kg, restart at 8.' });
      const r = run(fx);
      assertPasses(r);
      assert.deepEqual(atCap(r), []);
    });

    test('a health flag at check-in changes the DO line\'s effort (stop 2-3 reps): labels DO', () => {
      assertHeldBack(run(withHealthFlag(capped())), ['DO']);
    });

    // 10.2's example: the curl (failure-low-risk) at 25 kg on the dumbbell list, 3 x 10-15 (top(2,500) is 15 at 0 and at
    // 2 RIR), rest 60, 0-2 RIR, written "DO: 3 x 10-15, last set to failure. Rest 1 min." (47 characters) into a
    // 9,995-character note; the health flag's "DO: 3 x 10-15, stop 2-3 reps before failure. Rest 1 min." (56) would take
    // the merge to 10,004.
    test('10.2\'s example: a health flag turns "last set to failure" into "stop 2-3 reps before failure" on a capped note: labels DO', () => {
      const curl = () => {
        const fx = notesFixture();
        fx.mode = 'recalc';
        fx.plan = buildPlan(
          [{ key: 'A', kind: 'U', slots: [['A0', 'dumbbell_curl', 60, rotation('biceps')]] }],
          { dumbbell_curl: { ...TRACK_SPECS.dumbbell_curl, load: 2500, sets: 3 } },
        );
        setEffort(fx, 'A0', 0, 2);
        const lines = {
          DO: 'DO: 3 x 10-15, last set to failure. Rest 1 min.', HOW: 'HOW: Stand tall, elbows at sides. Curl without swinging. Lower slowly.',
          PROGRESS: 'PROGRESS: all sets at 15 -> add 2.5 kg, restart at 10.', SWAP: 'SWAP: Hammer Curl (Dumbbell)', STOP: EXAMPLE_NOTE.STOP,
        };
        assert.equal(lines.DO.length, 47);
        fx.pushed = pushedFor(fx, lines, { swapIds: ['hammer_curl'] });
        fx.userOwned = {};
        fx.written = { A: { A0: { capped: true, hasStop: true, withStop: 9995 } } };
        return fx;
      };
      assert.equal('DO: 3 x 10-15, stop 2-3 reps before failure. Rest 1 min.'.length, 56);
      const unchanged = run(curl());
      assertPasses(unchanged);
      assert.deepEqual(atCap(unchanged), []);
      assertHeldBack(run(withHealthFlag(curl())), ['DO']);
    });

    test('a stored DO line that is missing counts as changed: labels DO', () => {
      const fx = capped();
      delete fx.pushed.A.generatedLines.A0.DO;
      assertHeldBack(run(fx), ['DO']);
    });

    // Bench gets an elbow caution; an elbow report (stress 1) adds it to the slot without extra reserve, so DO is unchanged.
    test('a new injury\'s caution missing from the stored HOW: labels HOW', () => {
      const fx = capped();
      entryOf(fx, 'bench_press').cautions.push(caution(['bench_elbow', 'elbow', 'Elbows at 45 degrees.']));
      fx.profile.injuries.push(injury('elbow'));
      slotOf(fx, 'A0').cautionIds = ['bench_elbow'];
      assertHeldBack(run(fx), ['HOW']);
    });

    // The chest press machine now loads the elbow at 3, above a moderate report's 2, so it leaves the pool; bench (elbow 1,
    // no elbow caution) keeps its lines.
    test('a stored SWAP naming a swap the injury now excludes: labels SWAP', () => {
      const fx = capped();
      entryOf(fx, 'chest_press_machine').joints.elbow = 3;
      fx.profile.injuries.push(injury('elbow'));
      assertHeldBack(run(fx), ['SWAP']);
    });

    // 10.6 and 8.1 change 122: a database release now rates the chest press machine at knee 1, which bench (knee 0) does
    // not load, so the stored SWAP names a harsher exercise; no injury is reported and the machine stays in the pool.
    test('a stored SWAP naming a swap that a release made harsher than the entry: labels SWAP', () => {
      const fx = capped();
      entryOf(fx, 'chest_press_machine').joints.knee = 1;
      assertHeldBack(run(fx), ['SWAP']);
    });

    // D-088: a stored line that marks option 2 "gentler" offers only option 2 for pain, and one that says "none
    // gentler" offers none, so a release that makes option 1 harsher hides no safety change; one that makes option 2
    // harsher does, and so does a named swap the entry now lists only as harder (D-071; 10.6).
    test('a stored SWAP that marks option 2: no finding when only option 1 became harsher; labels SWAP when option 2 did, or when a swap it names became one the entry lists only as harder', () => {
      const MARKED = 'SWAP: Bench Press (Dumbbell) / gentler: Chest Press (Machine)';
      const withLine = (line, swapIds) => {
        const fx = capped();
        fx.pushed = pushedFor(fx, { ...EXAMPLE_NOTE, SWAP: line }, swapIds === undefined ? {} : { swapIds });
        return fx;
      };
      const option1Harsher = withLine(MARKED);
      entryOf(option1Harsher, 'bench_press_dumbbell').joints.knee = 1;
      const r = run(option1Harsher);
      assertPasses(r);
      assert.deepEqual(atCap(r), []);
      const noneGentler = withLine('SWAP: Bench Press (Dumbbell) / none gentler; if pain says stop, skip it today.', ['bench_press_dumbbell']);
      entryOf(noneGentler, 'bench_press_dumbbell').joints.knee = 1;
      assert.deepEqual(atCap(run(noneGentler)), []);
      const unmarked = capped();
      entryOf(unmarked, 'bench_press_dumbbell').joints.knee = 1;
      assertHeldBack(run(unmarked), ['SWAP']);
      const option2Harsher = withLine(MARKED);
      entryOf(option2Harsher, 'chest_press_machine').joints.knee = 1;
      assertHeldBack(run(option2Harsher), ['SWAP']);
      const harderOnly = withLine(MARKED);
      entryOf(harderOnly, 'bench_press').swaps[0].reasons = ['harder'];
      assertHeldBack(run(harderOnly), ['SWAP']);
    });

    // Stage 7 P7-S7-05 (D-071): a named exercise the entry does not list is held to the ranking read from its own swaps.
    // A release in which Bench Press (Dumbbell) leaves the barbell bench's swaps and lists the bench as easier, on no tie
    // by equipment, hides a change the skipped refresh must not; listing it for the same stimulus or the minimal home kit
    // too, or needing more skill, ranks nothing.
    test('a stored SWAP that marks option 2 labels SWAP when a release ranks option 1, which the entry no longer lists, only as harder from its own swaps', () => {
      const MARKED = 'SWAP: Bench Press (Dumbbell) / gentler: Chest Press (Machine)';
      const unlisted = (reasons, skill) => {
        const fx = capped();
        fx.pushed = pushedFor(fx, { ...EXAMPLE_NOTE, SWAP: MARKED }, {});
        const bench = entryOf(fx, 'bench_press');
        bench.swaps = bench.swaps.filter((w) => w.entryId !== 'bench_press_dumbbell');
        const dumbbell = entryOf(fx, 'bench_press_dumbbell');
        if (reasons !== null) dumbbell.swaps.push({ entryId: 'bench_press', reasons });
        if (skill !== null) dumbbell.skill = skill;
        return fx;
      };
      for (const [reasons, skill] of [[null, null], [['same_stimulus_other_equipment', 'easier'], null], [['home_minimal', 'easier'], null], [null, 'high']]) {
        const r = run(unlisted(reasons, skill));
        assertPasses(r);
        assert.deepEqual(atCap(r), [], `control: ${JSON.stringify({ reasons, skill })}`);
      }
      assertHeldBack(run(unlisted(['easier'], null)), ['SWAP']);
      assertHeldBack(run(unlisted(['joint_friendlier', 'easier'], null)), ['SWAP']);
    });

    // 8.1 change 133: the suitcase hold (a carry by duration, 3 x 30 s at 20 kg, rest 90) and the farmers walk (a carry
    // by distance, 10.1's "DO: 3 x 40 m. Rest 1 min 30 s.", at 20 kg) at a moderate shoulder report, which each now
    // loads at 2, carry the reserve on DO as 10.1's reserve phrase; a DO line stored before the report lacks it, so the
    // skipped refresh would hide the reserve. Their only swap, the shrug, trains another muscle than the hold and loads
    // the neck (1), which the walk does not, so each stored SWAP is the "none fits" line, which names no swap.
    test('a capped hold or carry whose stored DO lacks the reserve phrase its slot now carries: labels DO', () => {
      const CASES = [
        {
          entryId: 'suitcase_hold', rx: HOLD_RX, plainDo: 'DO: 3 x 30 s. Rest 1 min 30 s.',
          how: 'HOW: Keep the shoulder packed. Bell at the side, stand tall. Stay level, do not lean.', progress: 'PROGRESS: all sets done -> add 5 s.',
        },
        {
          entryId: 'farmers_walk', rx: WALK_RX, plainDo: 'DO: 3 x 40 m. Rest 1 min 30 s.',
          how: 'HOW: Keep the shoulder packed. Bells at the sides, stand tall. Short quick steps.', progress: 'PROGRESS: all sets done -> add 5 m.',
        },
      ];
      const hold = ({ entryId, rx, how, progress }, storedDo) => {
        const fx = notesFixture();
        fx.mode = 'recalc';
        addEntry(fx, entryId);
        const e = entryOf(fx, entryId);
        e.joints.shoulder = 2;
        e.cautions.push(caution(['hold_shoulder', 'shoulder', 'Keep the shoulder packed.']));
        fx.profile.injuries.push(injury('shoulder'));
        const slot = { ...makeSlot('A0', entryId, 90, rotation('forearms')), scheme: 'carry', cautionIds: ['hold_shoulder'], extraRir: 1 };
        const session = sessionOf(fx, 'A');
        session.slots = [slot];
        fx.plan.tracks = { [slot.trackId]: timedTrack(entryId, ['A0'], { ...rx, effort: [2, 3] }) };
        const lines = {
          DO: storedDo, HOW: how, PROGRESS: progress, SWAP: 'SWAP: none fits your setup; ask when you run recalculate-plan.',
          STOP: EXAMPLE_NOTE.STOP,
        };
        fx.pushed = {
          A: {
            runId: 'run-0001', payloadHash: `sha256:${'1'.repeat(64)}`,
            baseline: {
              title: session.title, folderId: 4242, note: { readable: false }, updatedAt: '2026-11-20T10:00:00Z',
              exercises: [{ templateId: slot.templateId, trackKey: 'A0', supersetId: null, restSeconds: 90, note: Object.values(lines).join('\n'), sets: [] }],
            },
            routineNote: 'Push Day 1x v1.', routineNoteLines: ['Push Day 1x v1.'], generatedLines: { A0: lines },
            generatedInputs: { A0: { cautionIds: ['hold_shoulder'], swapIds: [], databaseVersion: '1.0.0', phrasebookHash: null } },
            verification: { status: 'verified', fields: [], routineNote: 'not_readable', at: '2026-11-20T10:00:05Z' },
          },
        };
        fx.userOwned = {};
        fx.written = { A: { A0: { capped: true, hasStop: true, withStop: 9995 } } };
        return fx;
      };
      for (const c of CASES) {
        const kept = run(hold(c, `${c.plainDo} Keep every set short of your limit.`));
        assertPasses(kept);
        assert.deepEqual(atCap(kept), [], c.entryId);
        assertHeldBack(run(hold(c, c.plainDo)), ['DO']);
      }
    });

    // 10.1 and 10.6: a transient slot has no joint profile to compare, so the swaps its stored SWAP names need only pass
    // the pool. The cable pullover (A4) names the straight-arm pulldown, rated here far above anything a database
    // entry would be compared with.
    test('a capped transient note whose stored SWAP names a pool-safe swap: no SWAP label, whatever the swap\'s joints', () => {
      const fx = pulloverFixture();
      fx.mode = 'recalc';
      addEntry(fx, 'straight_arm_pulldown');
      entryOf(fx, 'straight_arm_pulldown').joints = { ...ZERO_JOINTS, shoulder: 3, elbow: 3, lower_back: 3 };
      const lines = {
        DO: 'DO: 3 x 10-15, stop 1-2 reps before failure. Rest 2 min.', HOW: 'HOW: Move slowly and under control. Stop if it hurts.',
        PROGRESS: 'PROGRESS: all sets at 15 -> add 5 kg, restart at 10.', SWAP: 'SWAP: Straight Arm Pulldown (Cable)', STOP: EXAMPLE_NOTE.STOP,
      };
      const session = sessionOf(fx, 'A');
      fx.pushed = {
        A: {
          runId: 'run-0001', payloadHash: `sha256:${'1'.repeat(64)}`,
          baseline: {
            title: session.title, folderId: 4242, note: { readable: false }, updatedAt: '2026-11-20T10:00:00Z',
            exercises: session.slots.map((s) => ({ templateId: s.templateId, trackKey: s.key, supersetId: null, restSeconds: s.restSeconds, note: s.key === 'A4' ? Object.values(lines).join('\n') : null, sets: [] })),
          },
          routineNote: 'Full Body 2x v1.', routineNoteLines: ['Full Body 2x v1.'], generatedLines: { A4: lines },
          generatedInputs: { A4: { cautionIds: [], swapIds: ['straight_arm_pulldown'], databaseVersion: '1.0.0', phrasebookHash: null } },
          verification: { status: 'verified', fields: [], routineNote: 'not_readable', at: '2026-11-20T10:00:05Z' },
        },
      };
      fx.userOwned = {};
      fx.written = { ...roomyWritten(fx.plan), A: { ...roomyWritten(fx.plan).A, A4: { capped: true, hasStop: false, withStop: 9999 } } };
      const r = run(fx);
      assertPasses(r);
      assert.equal((atCapOf(r, 'A', 'A4')?.params?.labels ?? []).includes('SWAP'), false, `no SWAP label: ${r.findings.map(keyOf).join('; ')}`);
    });

    test('a shoulder report at stress 2 changes the caution set and the effort: labels DO and HOW', () => {
      const fx = capped();
      fx.profile.injuries.push(injury('shoulder'));
      Object.assign(slotOf(fx, 'A0'), { cautionIds: ['moderate_grip_controlled_lowering'], extraRir: 1 });
      setEffort(fx, 'A0', 2, 3);
      assertHeldBack(run(fx), ['DO', 'HOW']);
    });

    // 10.2's levels: at a 240-character budget this run's note takes DO's short form "DO: 3 x 8-12, 1-2 reps short. Rest
    // 2 min." (level 2, and level 3 with the STOP line outside the budget), while the stored DO, written at level 0, is
    // the long form of the same prescription; the other way round, a stored short form meets this run's level-0 note at
    // the default budget. A change of level alone (a changed budget, a longer PROGRESS line, a moved STOP line) changes
    // nothing DO prescribes; a health flag's effort changes both forms.
    test('a stored DO that differs from this run\'s only by its compaction level gives none; a changed effort gives DO', () => {
      const lowered = capped();
      lowered.rules = { 'notes.exerciseBudgetChars': 240 };
      const short = capped();
      short.pushed = pushedFor(short, { ...EXAMPLE_NOTE, DO: 'DO: 3 x 8-12, 1-2 reps short. Rest 2 min.' });
      for (const fx of [lowered, short]) {
        const levelOnly = run(fx);
        assertPasses(levelOnly);
        assert.deepEqual(atCap(levelOnly), []);
        assertHeldBack(run(withHealthFlag(fx)), ['DO']);
      }
    });

    // 10.1 (Stage 6 findings P1-05 and N4): DO states the rep target as an aim, which recalculation raises inside the
    // range the set rows hold. This run's bench target is 10 in 8-12, so its DO reads "DO: 3 x 8-12 (aim for 10), stop
    // 1-2 reps before failure. Rest 2 min."; a stored DO written before the target moved (aim 9 or 12, the short form's
    // aim 11) or before DO stated one (10.1's example) differs only in that goal, which is no safety change: no
    // NOTE_AT_CAP. Everything else DO says still counts: a health flag's effort, another range or set count, or an aim
    // that no target of this range renders labels DO.
    test('a stored DO that differs from this run\'s only in its rep target (the aim) gives none; any other difference gives DO', () => {
      const storedDo = (DO) => {
        const fx = capped();
        fx.pushed = pushedFor(fx, { ...EXAMPLE_NOTE, DO });
        return fx;
      };
      const targetOnly = [
        'DO: 3 x 8-12 (aim for 10), stop 1-2 reps before failure. Rest 2 min.',
        'DO: 3 x 8-12 (aim for 9), stop 1-2 reps before failure. Rest 2 min.',
        'DO: 3 x 8-12 (aim for 12), stop 1-2 reps before failure. Rest 2 min.',
        'DO: 3 x 8-12 (aim 11), 1-2 reps short. Rest 2 min.',
        EXAMPLE_NOTE.DO,
      ];
      for (const DO of targetOnly) {
        const r = run(storedDo(DO));
        assertPasses(r);
        assert.deepEqual(atCap(r), [], DO);
        assertHeldBack(run(withHealthFlag(storedDo(DO))), ['DO']);
      }
      for (const DO of [
        'DO: 3 x 8-14 (aim for 10), stop 1-2 reps before failure. Rest 2 min.',
        'DO: 4 x 8-12 (aim for 10), stop 1-2 reps before failure. Rest 2 min.',
        'DO: 3 x 8-12 (aim for 10), stop 1-2 reps before failure. Rest 3 min.',
        'DO: 3 x 8-12 (aim for 14), stop 1-2 reps before failure. Rest 2 min.',
        'DO: 3 x 8-12 (aim for 8), stop 1-2 reps before failure. Rest 2 min.',
      ]) {
        assertHeldBack(run(storedDo(DO)), ['DO']);
      }
    });

    // The same for a top set's aim: the squat's top set 3-5 at target 4 ([PRO 4.1], `squatTopSet`) reads "DO: 1 x 3-5
    // (aim for 4) top set, then 4 x 5-6 lighter, stop 1-2 reps before failure. Rest 3 min."
    test('a top set\'s stored DO that differs only in its aim gives none; a changed effort or back-off gives DO', () => {
      const tail = 'top set, then 4 x 5-6 lighter, stop 1-2 reps before failure. Rest 3 min.';
      const topSet = (DO) => {
        const fx = squatTopSet(baseFixture());
        fx.mode = 'recalc';
        const lines = {
          DO, HOW: 'HOW: Bar on the upper back. Brace, sit down between the heels. Drive up.',
          PROGRESS: 'PROGRESS: top set at 5 with 1+ left -> add 2.5 kg.', SWAP: 'SWAP: none as gentle here; if pain says stop, skip it today.',
          STOP: EXAMPLE_NOTE.STOP,
        };
        fx.pushed = pushedFor(fx, lines, { swapIds: [] });
        fx.userOwned = {};
        const roomy = roomyWritten(fx.plan);
        fx.written = { ...roomy, A: { ...roomy.A, A0: { capped: true, hasStop: true, withStop: 9995 } } };
        return fx;
      };
      for (const DO of [`DO: 1 x 3-5 (aim for 4) ${tail}`, `DO: 1 x 3-5 (aim for 5) ${tail}`, `DO: 1 x 3-5 ${tail}`]) {
        const r = run(topSet(DO));
        assertPasses(r);
        assert.deepEqual(atCap(r), [], DO);
      }
      const effort = topSet(`DO: 1 x 3-5 (aim for 5) ${tail}`);
      setEffort(effort, 'A0', 2, 3);
      assertHeldBack(run(effort), ['DO']);
      assertHeldBack(run(topSet(`DO: 1 x 3-5 (aim for 4) top set, then 4 x 5-7 lighter, stop 1-2 reps before failure. Rest 3 min.`)), ['DO']);
    });

    // 10.7: after a knee report, a German phrase that names the knee outside its source's regions is dropped (bench's
    // first cue; the chest press machine's name, whose entry loads the shoulder and the elbow), so a stored line that holds
    // it can no longer be shown safe (10.6); stored lines that never used it still can.
    test('a stored HOW or SWAP holding a phrase that a new report dropped: labels HOW, SWAP', () => {
      const KNEE_HOW = 'HOW: Feet planted, shoulder blades pinched. Bis zum Knie absenken. Press up and slightly back.';
      const KNEE_SWAP = 'SWAP: Bench Press (Dumbbell) / Brustpresse sitzend, Knie gebeugt';
      const translated = (lines) => {
        const fx = capped();
        fx.profile.language = 'de';
        fx.profile.injuries.push(injury('knee'));
        fx.phrasebook = {
          schema: 'phrasebook/1', lang: 'de',
          phrases: { 'region.knee': 'Knie', 'entry.bench_press.cue.1': 'Bis zum Knie absenken', 'name.chest_press_machine': 'Brustpresse sitzend, Knie gebeugt' },
        };
        fx.pushed = pushedFor(fx, { ...EXAMPLE_NOTE, ...lines });
        return fx;
      };
      assertHeldBack(run(translated({ HOW: KNEE_HOW })), ['HOW']);
      assertHeldBack(run(translated({ SWAP: KNEE_SWAP })), ['SWAP']);
      const english = run(translated({}));
      assertPasses(english);
      assert.deepEqual(atCap(english), []);
    });

    // 4.12: a stored line whose generatedInputs are missing cannot be shown safe.
    test('stored HOW and SWAP lines without recorded inputs: labels HOW and SWAP', () => {
      const fx = capped();
      delete fx.pushed.A.generatedInputs.A0;
      assertHeldBack(run(fx), ['HOW', 'SWAP']);
    });

    // No stored HOW: Hevy's note holds no HOW of ours, so when the slot must carry a caution (C2: bench's elbow caution,
    // which the recorded inputs name) the skipped refresh would hide it; with no caution to carry, it hides nothing.
    test('no stored HOW while the slot must carry a caution: labels HOW; with no caution to carry, no finding', () => {
      const elbow = () => {
        const fx = capped();
        entryOf(fx, 'bench_press').cautions.push(caution(['bench_elbow', 'elbow', 'Elbows at 45 degrees.']));
        fx.profile.injuries.push(injury('elbow'));
        slotOf(fx, 'A0').cautionIds = ['bench_elbow'];
        fx.pushed = pushedFor(fx, { ...EXAMPLE_NOTE, HOW: `HOW: Elbows at 45 degrees. ${EXAMPLE_NOTE.HOW.slice('HOW: '.length)}` }, { cautionIds: ['bench_elbow'] });
        return fx;
      };
      const stored = run(elbow());
      assertPasses(stored);
      assert.deepEqual(atCap(stored), []);
      const missing = elbow();
      delete missing.pushed.A.generatedLines.A0.HOW;
      assertHeldBack(run(missing), ['HOW']);
      const plain = capped();
      delete plain.pushed.A.generatedLines.A0.HOW;
      const none = run(plain);
      assertPasses(none);
      assert.deepEqual(atCap(none), []);
    });

    test('C14 takes a capped note as it is sent: neither its stored lines nor a fresh render are measured against the budget', () => {
      // A fresh HOW from the long setup and the stored LONG_HOW are both over budget; capped, the note is Hevy's text.
      const fx = capped();
      entryOf(fx, 'bench_press').note.setup = LONG_SETUP;
      fx.pushed = pushedFor(fx, { ...EXAMPLE_NOTE, HOW: LONG_HOW });
      assertPasses(run(fx));
      fx.written = { A: { A0: { capped: false, hasStop: true, withStop: 700 } } };
      assertBlock(run(fx), 'NOTE_OVER_BUDGET', { session: 'A', slot: 'A0' });
    });

    test('held: a session the preview held back gets no NOTE_AT_CAP again, and neither C14 nor C26 checks its notes', () => {
      const fx = withHealthFlag(capped());
      fx.held = ['A'];
      const r = run(fx);
      assertPasses(r);
      assert.deepEqual(atCap(r), []);
      // Over budget at every level and with no note that can take the STOP line within the cap: neither is checked.
      const blocked = capped();
      Object.assign(blocked, { rules: { 'notes.exerciseBudgetChars': 239 } });
      blocked.written = { A: { A0: { capped: false, hasStop: false, withStop: 10050 } } };
      assertBlocks(run(blocked), ['NOTE_OVER_BUDGET', { session: 'A', slot: 'A0' }], ['STOP_LINE_MISSING', { session: 'A' }]);
      blocked.held = ['A'];
      assertPasses(run(blocked));
    });

    test('held: every other check still covers the held session\'s slots and tracks (C2, C3, C5, C19)', () => {
      const health = withHealthFlag(capped());
      setEffort(health, 'A0', 1, 2);
      health.held = ['A'];
      assertBlock(run(health), 'HEALTH_EFFORT', { trackId: 'tr-C0000003-1' });
      const short = capped();
      Object.assign(short, { held: ['A'] });
      short.profile.sessionCapMin = 15;
      assertOpen(run(short), [['CAP_TOO_SHORT', { session: 'A' }]]);
      const effort = capped();
      Object.assign(effort, { held: ['A'] });
      setEffort(effort, 'A0', 3, 5);
      assertBlock(run(effort), 'EFFORT', { trackId: 'tr-C0000003-1' });
      const injured = capped();
      Object.assign(injured, { held: ['A'] });
      injured.profile.injuries.push(injury('shoulder'));
      assertBlock(run(injured), 'INJURY_CAUTION_MISSING', { session: 'A', slot: 'A0' });
    });

    test('held names one session: the notes of the others are still checked', () => {
      const fx = twoSessionNotes();
      fx.mode = 'recalc';
      entryOf(fx, 'lat_pulldown').note.setup = LONG_SETUP;
      fx.held = ['A'];
      assertBlock(run(fx), 'NOTE_OVER_BUDGET', { session: 'B', slot: 'B0' });
      fx.held = ['B'];
      assertPasses(run(fx));
    });
  });

  describe('C26 the STOP line on the note placeStopLine names, given written (10.1, 4.18)', () => {
    // Session A of the one-session plan holds bench (A0) and the seated cable row (A1, 202 characters, 258 with STOP).
    const OVER_CAP = () => ({ capped: false, hasStop: false, withStop: 10050 });
    const ROOM = (withStop = 300) => ({ capped: false, hasStop: false, withStop });
    const pair = (mode, written) => {
      const fx = twoNoteNotes();
      fx.mode = mode;
      fx.pushed = pushedFor(fx, EXAMPLE_NOTE);
      fx.userOwned = {};
      if (written !== undefined) fx.written = { A: written };
      return fx;
    };
    const missing = ['STOP_LINE_MISSING', { session: 'A' }];

    test('at a build that creates its routines written is absent and every note qualifies', () => {
      const fx = twoNoteNotes();
      assertPasses(run(fx));
    });

    test('at a build on a replace a first note holding the user\'s text near the cap passes the line to the next managed note', () => {
      assertPasses(run(pair('build', { A0: OVER_CAP(), A1: ROOM() })));
    });

    test('with every managed note at the cap and none carrying our intact copy, C26 blocks (build on a replace, recalc, rollback)', () => {
      for (const mode of ['build', 'recalc', 'rollback']) {
        assertBlock(run(pair(mode, { A0: OVER_CAP(), A1: OVER_CAP() })), ...missing);
      }
    });

    test('a capped note that carries our intact STOP line keeps it, at no cost, so no other note needs room', () => {
      assertPasses(run(pair('recalc', { A0: { capped: true, hasStop: true, withStop: 9995 }, A1: OVER_CAP() })));
    });

    test('a capped note without the line never takes it: the next note does, and with none C26 blocks', () => {
      const capped = { capped: true, hasStop: false, withStop: 10051 };
      assertPasses(run(pair('recalc', { A0: capped, A1: ROOM() })));
      assertBlock(run(pair('recalc', { A0: capped, A1: OVER_CAP() })), ...missing);
    });

    test('the third step: a user-mode note at the cap is passed over for the next user-mode note, and with none C26 blocks', () => {
      const userMode = (written) => {
        const fx = pair('recalc', written);
        for (const key of ['A0', 'A1']) slotOf(fx, key).noteMode = 'user';
        return fx;
      };
      assertPasses(run(userMode({ A0: OVER_CAP(), A1: ROOM(420) })));
      assertBlock(run(userMode({ A0: OVER_CAP(), A1: OVER_CAP() })), ...missing);
    });

    test('apply\'s re-validation with the written the preview recorded places the line as the preview did', () => {
      const recorded = { A0: { capped: true, hasStop: false, withStop: 10051 }, A1: ROOM() };
      const preview = run(pair('recalc', recorded));
      const apply = run(pair('recalc', structuredClone(recorded)));
      assertPasses(preview);
      assert.deepEqual(apply, preview);
    });

    test('a session whose only managed note is in the user\'s mode carries the STOP line after the user\'s text', () => {
      const fx = notesFixture();
      fx.mode = 'recalc';
      slotOf(fx, 'A0').noteMode = 'user';
      assertPasses(run(fx));
    });

    test('an active session without a managed exercise cannot carry the pain rule and fails', () => {
      const fx = notesFixture();
      fx.mode = 'recalc';
      Object.assign(slotOf(fx, 'A0'), { managed: false, noteMode: 'user' });
      assertBlocks(run(fx), missing, ['NO_MANAGED_EXERCISE', { session: 'A' }]);
    });

    // The user swapped the routine's first exercise in the app for their own template, its note with our STOP line
    // brought along, and kept it unmanaged. The payload removes our copy from it (10.5), so that copy never counts as
    // the routine's line, whether the head's baseline alone shows it or the merge's measure of that note does too.
    const ownFirst = (bench, { measured = false } = {}) => {
      const fx = notesFixture();
      fx.mode = 'recalc';
      withOwnExercise(fx, 'A', 'A1');
      const s = sessionOf(fx, 'A');
      s.slots = [s.slots[1], s.slots[0]];
      const { STOP, ...withoutStop } = EXAMPLE_NOTE;
      const own = `My own band row\n${STOP}`;
      fx.pushed = pushedFor(fx, withoutStop);
      fx.pushed.A.baseline.exercises[0].note = own;
      fx.userOwned = {};
      fx.written = { A: { A0: bench } };
      if (measured) fx.written.A.A1 = { capped: false, hasStop: true, withStop: own.length };
      return fx;
    };

    test('the STOP line is counted on every exercise, an unmanaged one included: our copy on it is removed, so bench carries the one line', () => {
      assertPasses(run(ownFirst(ROOM(310))));
      assertPasses(run(ownFirst(ROOM(310), { measured: true })));
    });

    test('our copy on an unmanaged exercise is never the routine\'s line: with bench unable to take it within the cap, C26 blocks and names bench\'s note to shorten', () => {
      const blocksOnBench = (r) => {
        assertOpen(r, [missing]);
        assertBlock(r, ...missing, { slots: ['A0'] });
      };
      blocksOnBench(run(ownFirst(OVER_CAP())));
      blocksOnBench(run(ownFirst(OVER_CAP(), { measured: true })));
    });
  });
});

describe('C15 loads are round numbers in the user\'s unit (block LOAD_NOT_ROUND)', () => {
  test('a kilogram load off its grid blocks (101 kg on a 2.5 kg bar grid)', () => {
    const fx = baseFixture();
    trackOf(fx, 'A0').rx.load = 10100;
    assertBlock(run(fx), 'LOAD_NOT_ROUND', { trackId: 'tr-C0000001-1' });
  });

  test('a dumbbell load that is not on the dumbbell list blocks', () => {
    const fx = baseFixture();
    trackOf(fx, 'B2').rx.load = 2600;
    assertBlock(run(fx), 'LOAD_NOT_ROUND', { trackId: 'tr-C0000008-1' });
  });

  test('a load above its grid\'s maximum blocks', () => {
    const fx = baseFixture();
    trackOf(fx, 'B0').grid.max = 10000;
    assertBlock(run(fx), 'LOAD_NOT_ROUND', { trackId: 'tr-C0000006-1' });
  });

  // Grids the load maths refuses (4.7 GRID_INVALID; plan.schema.json leaves a list's order and a linear step to code):
  // no load can be shown on them, so C15 fails for the track and validatePlan returns that result.
  test('a malformed grid in the plan fails C15 for its track, and validatePlan returns the failed result', () => {
    const malformed = [
      ['B2', 'a dumbbell list out of order', (g) => { g.loads = [2500, 1250, 3000]; }],
      ['B2', 'a list load that is not a whole number of C', (g) => { g.loads = [1250, 2500.5, 3000]; }],
      ['B2', 'an unknown grid kind', (g) => { g.kind = 'ladder'; }],
      ['A0', 'a linear step of 0', (g) => { g.step = 0; }],
      ['A0', 'a negative linear base', (g) => { g.base = -2000; }],
    ];
    for (const [slot, what, spoil] of malformed) {
      const fx = baseFixture();
      spoil(trackOf(fx, slot).grid);
      let r;
      assert.doesNotThrow(() => { r = run(fx); }, what);
      assertBlock(r, 'LOAD_NOT_ROUND', { trackId: trackOf(fx, slot).trackId });
    }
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
      assertBlock(run(inPounds(13470)), 'LOAD_NOT_ROUND', { trackId: 'tr-C0000003-1' });
    });

    test('a 60 kg load (132.28 lb) blocks', () => {
      assertBlock(run(inPounds(13228)), 'LOAD_NOT_ROUND', { trackId: 'tr-C0000003-1' });
      const fx = baseFixture();
      fx.profile.units.perEntry = { bench_press: 'lb' };
      assertBlock(run(fx), 'LOAD_NOT_ROUND', { trackId: 'tr-C0000003-1' });
    });
  });

  // 8.4 (8.1 change 125): an added load with no answer of its own takes the unit of the answer of the class its kit
  // holds (4.16 addedLoadKit). A weighted pull-up (a pull-up bar, and a dip belt or a dumbbell) in a commercial gym,
  // where dumbbells and plates are standard and a dip belt is not until confirmed, holds a dumbbell, so the dumbbell
  // answer in pounds sets its unit though the account is in kilograms; with a confirmed dip belt it hangs plates, which
  // have no answer here, and the account's kilograms hold. Its track holds 10 lb or 5 kg, each on its grid with 0 first.
  describe('the unit of an added load follows its kit (8.4)', () => {
    const TRACK = `tr-${ENTRY_BY_ID.weighted_pull_up.hevy.templateId}-1`;
    const weighted = (unit, { belt = false } = {}) => {
      const fx = notesFixture();
      addEntry(fx, 'weighted_pull_up');
      fx.profile.equipment.grids = { dumbbell: { unit: 'lb', values: [5, 10, 15, 20, 25] } };
      if (belt) fx.profile.equipment.confirmed = ['dip_belt'];
      const step = unit === 'lb' ? 500 : 250;
      const grid = { kind: 'list', unit, loads: Array.from({ length: 6 }, (_, i) => step * i) };
      const slot = makeSlot('A1', 'weighted_pull_up', 120, anchor('pull'));
      sessionOf(fx, 'A').slots.push(slot);
      fx.plan.tracks[slot.trackId] = makeTrack('weighted_pull_up', ['A1'], { grid, load: 2 * step, sets: 3, range: [6, 10], target: 8 });
      return fx;
    };

    test('held as a dumbbell, the dumbbell answer\'s pounds are its unit: 10 lb passes and 5 kg blocks (not_user_unit)', () => {
      assertNo(run(weighted('lb')), 'LOAD_NOT_ROUND', { trackId: TRACK });
      assertBlock(run(weighted('kg')), 'LOAD_NOT_ROUND', { trackId: TRACK }, { userUnit: 'lb' });
    });

    test('hung from a confirmed dip belt as plates, the account\'s kilograms are its unit', () => {
      assertNo(run(weighted('kg', { belt: true })), 'LOAD_NOT_ROUND', { trackId: TRACK });
      assertBlock(run(weighted('lb', { belt: true })), 'LOAD_NOT_ROUND', { trackId: TRACK }, { userUnit: 'kg' });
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
    assertBlock(run(fx), 'REST_OFF_GRID', { session: 'A', slot: 'A4' });
  });

  test('a rest above 300 s blocks', () => {
    const fx = baseFixture();
    slotOf(fx, 'B1').restSeconds = 315;
    accept(fx, 'REST_OUTSIDE_RANGE', { session: 'B', slot: 'B1' });
    capOverride(fx, 90);
    assertBlock(run(fx), 'REST_OFF_GRID', { session: 'B', slot: 'B1' });
  });

  test('the grid and the 300 s cap hold for the user\'s unmanaged exercise, which no range check reads', () => {
    const fx = withOwnExercise(baseFixture(), 'B', 'B5');
    fx.mode = 'recalc';
    slotOf(fx, 'B5').restSeconds = 15;
    assertPasses(run(fx));
    slotOf(fx, 'B5').restSeconds = 62;
    assertBlock(run(fx), 'REST_OFF_GRID', { session: 'B', slot: 'B5' });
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

  describe('the class of a straight-set rest, read from the plan file by one rule (C16; 6b rest.ranges)', () => {
    const outside = (session, slot) => [['REST_OUTSIDE_RANGE', { session, slot }]];

    test('a top set plus back-off rests in the heavy strength range, 180-300 s', () => {
      const fx = squatTopSet(baseFixture());
      assertPasses(run(fx));
      slotOf(fx, 'A0').restSeconds = 150;
      assertOpen(run(fx), outside('A', 'A0'));
    });

    // 120 + 5 x 30 + 4 x 180 = 990 s for the squat at 5 x 5, A = 4,155 s (4,515 s with its described ramp sets); at
    // [8, 8], a 90-minute override gives room.
    test('a linear track at rx.linear.repsStrength rests in the heavy strength range; at repsOther, in the compound range', () => {
      assertPasses(run(squatLinear(baseFixture(), 5, 180)));
      assertOpen(run(squatLinear(baseFixture(), 5, 150)), outside('A', 'A0'));
      assertPasses(run(squatLinear(capOverride(baseFixture(), 90), 8, 150)));
      assertOpen(run(squatLinear(capOverride(baseFixture(), 90), 8, 195)), outside('A', 'A0'));
    });

    test('a strength main lift on a double track rests in the compound range: 195 s is outside it (the plan file records no lock)', () => {
      const fx = capOverride(baseFixture(), 90);
      slotOf(fx, 'A0').restSeconds = 195;
      assertOpen(run(fx), outside('A', 'A0'));
      slotOf(fx, 'A0').restSeconds = 180;
      assertPasses(run(fx));
    });

    // B = 3,570 + 60 + 3 x 52.5 + 2 x rest for the plank; 3,570 + 60 + 3 x 75 + 2 x rest for the hold.
    test('a duration or carry track rests in the isolation range, 60-120 s', () => {
      assertPasses(run(withTimed(baseFixture(), 'plank', 60, PLANK_RX)));
      assertOpen(run(withTimed(baseFixture(), 'plank', 150, PLANK_RX)), outside('B', 'B4'));
      assertPasses(run(withTimed(baseFixture(), 'suitcase_hold', 90, HOLD_RX)));
      assertOpen(run(withTimed(baseFixture(), 'suitcase_hold', 150, HOLD_RX)), outside('B', 'B4'));
    });

    // The method decides where the pattern would not: the plank as a hold on the bridge pattern and the suitcase hold as a
    // weighted hold on the hinge pattern (both compound, so the compound range would give the opposite verdicts) rest in
    // the isolation range. Each adds 3 sets to the hip side: hip 13 against knee 10, within both balance ratios.
    test('a duration or carry track on a compound pattern rests in the isolation range too: the method decides', () => {
      const onPattern = (entryId, rest, rx, pattern) => {
        const fx = withTimed(baseFixture(), entryId, rest, rx);
        entryOf(fx, entryId).movementPattern = pattern;
        return fx;
      };
      assertPasses(run(onPattern('plank', 90, PLANK_RX, 'bridge')));
      assertOpen(run(onPattern('plank', 150, PLANK_RX, 'bridge')), outside('B', 'B4'));
      assertPasses(run(onPattern('suitcase_hold', 90, HOLD_RX, 'hinge')));
      assertOpen(run(onPattern('suitcase_hold', 150, HOLD_RX, 'hinge')), outside('B', 'B4'));
    });
  });
});

describe('C17 supersets', () => {
  test('an adjacent non-competing pair, numbered 0, first rest 0 and round rest 90, passes (members outside the ranges)', () => {
    assertPasses(run(pairUp(baseFixture(), 'B2', 'B3')));
  });

  test('a pair numbered 1 in a routine without a pair 0 blocks', () => {
    assertBlock(run(pairUp(baseFixture(), 'B2', 'B3', 1)), 'SUPERSET_NUMBERING', { session: 'B' });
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
    assertBlock(run(layout(1, 0)), 'SUPERSET_NUMBERING', { session: 'B' });
  });

  test('a round rest below superset.minRoundRestSec blocks', () => {
    assertBlock(run(pairUp(baseFixture(), 'B2', 'B3', 0, 45)), 'SUPERSET_RESTS', { session: 'B', slots: ['B2', 'B3'] });
  });

  test('a first member with a rest blocks', () => {
    const fx = pairUp(baseFixture(), 'B2', 'B3');
    slotOf(fx, 'B2').restSeconds = 60;
    assertBlock(run(fx), 'SUPERSET_RESTS', { session: 'B', slots: ['B2', 'B3'] });
  });

  test('members that are not adjacent block', () => {
    const fx = baseFixture();
    setSets(fx, 'B4', 5);
    assertBlock(run(pairUp(fx, 'B2', 'B4')), 'SUPERSET_NOT_ADJACENT', { session: 'B', slots: ['B2', 'B4'] });
  });

  test('a superset group with one member blocks', () => {
    const fx = baseFixture();
    Object.assign(slotOf(fx, 'B2'), { supersetGroup: 0, restSeconds: 0 });
    assertBlock(run(fx), 'SUPERSET_SINGLE', { session: 'B', slots: ['B2'] });
  });

  describe('who formed the pair (6c supersetSource)', () => {
    const userPair = (fx, first, second, { firstRest = 0, roundRest = 90 } = {}) => {
      fx.mode = 'recalc';
      return pairUp(fx, first, second, 0, roundRest, { source: 'user', firstRest });
    };

    test('members that do not share one supersetSource block (SUPERSET_SOURCE)', () => {
      const fx = pairUp(baseFixture(), 'B2', 'B3');
      slotOf(fx, 'B3').supersetSource = 'user';
      assertBlock(run(fx), 'SUPERSET_SOURCE', { session: 'B', slots: ['B2', 'B3'] });
    });

    test('a slot outside a pair holds supersetSource plan: user there blocks (SUPERSET_SOURCE)', () => {
      const fx = baseFixture();
      slotOf(fx, 'A3').supersetSource = 'user';
      assertBlock(run(fx), 'SUPERSET_SOURCE', { session: 'A', slots: ['A3'] });
    });

    // The incline press and the pulldown share no primary muscle and no joint above 1 in both; as a pair session B is
    // shorter than with straight sets.
    test('the rests rule holds for a pair the plan formed only: the user\'s pair keeps its own rests', () => {
      const rests = { firstRest: 60, roundRest: 45 };
      assertPasses(run(userPair(baseFixture(), 'B2', 'B3', rests)));
      const plans = baseFixture();
      plans.mode = 'recalc';
      pairUp(plans, 'B2', 'B3', 0, rests.roundRest, { firstRest: rests.firstRest });
      assertBlock(run(plans), 'SUPERSET_RESTS', { session: 'B', slots: ['B2', 'B3'] });
    });

    test('numbering and adjacency hold for the user\'s pair as well', () => {
      const fx = baseFixture();
      setSets(fx, 'B4', 5);
      assertBlock(run(userPair(fx, 'B2', 'B4')), 'SUPERSET_NOT_ADJACENT', { session: 'B', slots: ['B2', 'B4'] });
    });

    test('a pair the user formed that breaks a safety condition or competes needs each decision, scoped to its slots', () => {
      // The squat and the RDL: database-main barbell lifts (the 6b default excludes barbell) with lower back 2 in both.
      const fx = userPair(baseFixture(), 'A0', 'A1', { roundRest: 120 });
      const scope = { session: 'A', slots: ['A0', 'A1'] };
      assertOpen(run(fx), [['SUPERSET_COMPETING', scope], ['SUPERSET_HEAVY', scope]]);
      accept(fx, 'SUPERSET_HEAVY', scope);
      accept(fx, 'SUPERSET_COMPETING', scope, { choice: 'keep' });
      assertPasses(run(fx));
    });

    // A group of three the user formed in the app (incline press, pulldown, curl): the pulldown and the curl share
    // biceps. Its scope lists every member in session order (section 9 "Finding scope").
    test('a group of three or more the user formed is scoped by all its members', () => {
      const fx = capOverride(baseFixture(), 90);
      fx.mode = 'recalc';
      setSets(fx, 'B4', 5);
      for (const [key, rest] of [['B2', 0], ['B3', 0], ['B4', 90]]) Object.assign(slotOf(fx, key), { supersetGroup: 0, restSeconds: rest, supersetSource: 'user' });
      const scope = { session: 'B', slots: ['B2', 'B3', 'B4'] };
      assertOpen(run(fx), [['SUPERSET_COMPETING', scope]]);
      accept(fx, 'SUPERSET_COMPETING', scope);
      assertPasses(run(fx));
    });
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

    // Section 9 C17 states the safety conditions per member, and they apply to slots outside the database (8.11) and to
    // unmanaged slots: the squat, a database-main barbell lift, fails its own condition whatever its partner is, and a
    // slot outside the database has no fatigue level, so it reads as above superset.maxFatigue (fail closed, §1).
    const squatWith = (fx, key, source) => {
      const a = sessionOf(fx, 'A');
      const other = a.slots.find((s) => s.key === key);
      a.slots = [a.slots[0], other, ...a.slots.slice(1).filter((s) => s !== other)];
      return pairUp(fx, 'A0', key, 0, 120, { source });
    };

    test('the squat paired with a transient slot needs SUPERSET_HEAVY beside SUPERSET_COMPETING; accepting the competition alone does not pass', () => {
      const fx = squatWith(capOverride(pulloverFixture(), 90), 'A4', 'plan');
      const scope = { session: 'A', slots: ['A0', 'A4'] };
      const r = run(fx);
      assertOpen(r, [['SUPERSET_COMPETING', scope], heavy('A', ['A0', 'A4'])]);
      assert.deepEqual(findingOf(r, 'SUPERSET_HEAVY', scope).params.reasons, ['main_class', 'unknown_fatigue']);
      accept(fx, 'SUPERSET_COMPETING', scope);
      assertOpen(run(fx), [heavy('A', ['A0', 'A4'])]);
      accept(fx, ...heavy('A', ['A0', 'A4']));
      assertPasses(run(fx));
    });

    test('a pair the user formed of the squat and the user\'s unmanaged own exercise needs SUPERSET_HEAVY too', () => {
      const fx = withOwnExercise(capOverride(baseFixture(), 90), 'A', 'A5');
      fx.mode = 'recalc';
      squatWith(fx, 'A5', 'user');
      const scope = { session: 'A', slots: ['A0', 'A5'] };
      const r = run(fx);
      assertOpen(r, [['SUPERSET_COMPETING', scope], heavy('A', ['A0', 'A5'])]);
      assert.deepEqual(findingOf(r, 'SUPERSET_HEAVY', scope).params.reasons, ['main_class', 'unknown_fatigue']);
      accept(fx, 'SUPERSET_COMPETING', scope, { choice: 'keep' });
      assertOpen(run(fx), [heavy('A', ['A0', 'A5'])]);
    });

    // With superset.maxFatigue high an unknown fatigue raises nothing, so the beginner rule decides alone: an own
    // exercise with no anatomy override has no movement pattern, so it may be a compound's, and the dumbbell incline
    // press (a push compound, an accessory) may pair with it only as a push and a pull of stable members.
    test('a beginner\'s compound paired with an exercise of unknown pattern outside the database needs it (beginner_compounds)', () => {
      const pair = (level) => {
        const fx = asLevel(withOwnExercise(baseFixture(), 'B', 'B5'), level);
        fx.mode = 'recalc';
        fx.rules = { 'superset.maxFatigue': 'high' };
        const b = sessionOf(fx, 'B');
        b.slots = [b.slots[0], b.slots[1], b.slots[2], b.slots[5], b.slots[3], b.slots[4]];
        return pairUp(fx, 'B2', 'B5', 0, 120, { source: 'user' });
      };
      const scope = { session: 'B', slots: ['B2', 'B5'] };
      // The superset findings alone: the own exercise's sets also count toward a beginner's upper-back band.
      const supersetOpen = (r) => {
        checkResult(r);
        return open(r).filter((f) => f.code.startsWith('SUPERSET_')).map(keyOf).sort();
      };
      const beginner = run(pair('beginner'));
      assert.deepEqual(supersetOpen(beginner), [dkey('SUPERSET_COMPETING', scope), dkey(...heavy('B', ['B2', 'B5']))]);
      assert.deepEqual(findingOf(beginner, 'SUPERSET_HEAVY', scope).params.reasons, ['beginner_compounds']);
      assert.deepEqual(supersetOpen(run(pair('intermediate'))), [dkey('SUPERSET_COMPETING', scope)]);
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

describe('C18 rep schemes (block REP_SCHEME)', () => {
  const repScheme = (trackId) => ['REP_SCHEME', { trackId }];

  test('a compound range ending at 15 passes; at 16 it blocks (a strength main lift on a double track follows the compound limits)', () => {
    const fx = baseFixture();
    setRange(fx, 'A2', 8, 15, 10);
    assertPasses(run(fx));
    setRange(fx, 'A2', 8, 16, 10);
    assertBlock(run(fx), ...repScheme('tr-C0000003-1'));
  });

  test('a small-isolation range may end at 30, not 31', () => {
    const fx = baseFixture();
    setRange(fx, 'B4', 10, 30, 12);
    assertPasses(run(fx));
    setRange(fx, 'B4', 10, 31, 12);
    assertBlock(run(fx), ...repScheme('tr-C000000A-1'));
  });

  test('the limits hold for every type, reps_only included: a pull-up range may end at 15, not 16 (R-06-018, R-06-019)', () => {
    // The pulldown's slot becomes the pull-up (reps_only, no load): lats 10 and upper back 7.5 + 2.5 = 10 sets.
    const pullUp = (hi) => {
      const fx = baseFixture();
      fx.plan = buildPlan(
        [BASE_SESSIONS[0], { key: 'B', kind: 'FB', slots: BASE_SESSIONS[1].slots.map((s) => (s[0] === 'B3' ? ['B3', 'pull_up', 120, anchor('pull')] : s)) }],
        { pull_up: { grid: null, load: null, sets: 5, range: [6, hi], target: 8 } },
      );
      entryOf(fx, 'pull_up').muscles = { primary: ['lats', 'upper_back'], secondary: ['biceps'], emphasis: [] };
      return fx;
    };
    assertPasses(run(pullUp(15)));
    assertBlock(run(pullUp(16)), ...repScheme('tr-C0000017-1'));
  });

  test('a range whose low end is above its high end blocks', () => {
    const fx = baseFixture();
    const t = trackOf(fx, 'A2');
    t.base.repRange = [12, 8];
    t.rx.repRange = [12, 8];
    assertBlock(run(fx), ...repScheme('tr-C0000003-1'));
  });

  test('a range starting at 0 blocks', () => {
    const fx = baseFixture();
    setRange(fx, 'A3', 0, 10, 8);
    assertBlock(run(fx), ...repScheme('tr-C0000004-1'));
  });

  test('a range with a fractional bound blocks', () => {
    const fx = baseFixture();
    setRange(fx, 'A2', 8.5, 12, 10);
    assertBlock(run(fx), ...repScheme('tr-C0000003-1'));
  });

  test('a top set inside loadReps.strengthReps passes; one ending at 8 blocks', () => {
    assertPasses(run(squatTopSet(baseFixture())));
    assertBlock(run(squatTopSet(baseFixture(), [3, 8])), ...repScheme('tr-C0000001-1'));
  });

  test('the back-off sets of a top_backoff track are strength sets too: 5-8 blocks', () => {
    assertBlock(run(squatTopSet(baseFixture(), [3, 5], [5, 8])), ...repScheme('tr-C0000001-1'));
  });

  test('every set of a linear track at rx.linear.repsStrength is a strength set; one at repsOther is not', () => {
    // Under a strength range of 1-4, 5 x 5 at repsStrength (5) leaves it while 5 x 8 at repsOther is not checked against it.
    const narrow = (fx) => Object.assign(fx, { rules: { 'loadReps.strengthReps': [1, 4] } });
    assertBlock(run(narrow(squatLinear(baseFixture(), 5, 180))), ...repScheme('tr-C0000001-1'));
    assertPasses(run(narrow(squatLinear(baseFixture(), 8, 150))));
  });

  describe('timed work and mixed sets (R-04-042)', () => {
    const PLANK = repScheme('tr-C0000021-1');
    const plank = () => withTimed(baseFixture(), 'plank', 60, PLANK_RX);
    const giveReps = (t) => Object.assign(t, { rx: { ...t.rx, repRange: [8, 12], target: 10 } });

    test('a duration exercise carries whole seconds and no reps: a 3 x 30 s plank passes', () => {
      assertPasses(run(plank()));
    });

    test('a duration track prescribing a rep range blocks', () => {
      const fx = plank();
      giveReps(trackOf(fx, 'B4'));
      assertBlock(run(fx), ...PLANK);
    });

    test('a duration track without its seconds blocks', () => {
      const fx = plank();
      delete trackOf(fx, 'B4').rx.durationSec;
      assertBlock(run(fx), ...PLANK);
    });

    test('a carry carries the measure of its type and no reps: seconds for weight_duration, metres for short_distance_weight', () => {
      const HOLD = repScheme('tr-C0000022-1');
      const WALK = repScheme('tr-C0000023-1');
      const hold = () => withTimed(baseFixture(), 'suitcase_hold', 90, HOLD_RX);
      const walk = () => Object.assign(withTimed(baseFixture(), 'farmers_walk', 90, WALK_RX), { rules: { 'time.carrySecPerMetre': 1 } });
      assertPasses(run(hold()));
      assertPasses(run(walk()));
      const holdReps = hold();
      giveReps(trackOf(holdReps, 'B4'));
      assertBlock(run(holdReps), ...HOLD);
      const holdNoSeconds = hold();
      delete trackOf(holdNoSeconds, 'B4').rx.durationSec;
      assertBlock(run(holdNoSeconds), ...HOLD);
      const walkNoMetres = walk();
      delete trackOf(walkNoMetres, 'B4').rx.distanceM;
      assertBlock(run(walkNoMetres), ...WALK);
    });

    test('the method must suit the type: a plank on a double track with reps and a lateral raise on a duration track block', () => {
      const fx = plank();
      const t = giveReps(trackOf(fx, 'B4'));
      Object.assign(t, { method: 'double', base: { ...t.base, repRange: [8, 12] } });
      delete t.rx.durationSec;
      slotOf(fx, 'B4').scheme = 'double';
      assertBlock(run(fx), ...PLANK);
      const raise = baseFixture();
      const r = trackOf(raise, 'A4');
      Object.assign(r, { method: 'duration', base: { ...r.base, repRange: null }, rx: { ...r.rx, repRange: null, target: null, durationSec: 30 } });
      slotOf(raise, 'A4').scheme = 'duration';
      assertBlock(run(raise), ...repScheme('tr-C0000005-1'));
    });

    test('ramp sets on a duration exercise mix rep sets with timed sets and block', () => {
      const fx = plank();
      fx.profile.warmupSets = true;
      slotOf(fx, 'B4').warmups = [{ reps: 5, loadPct: 50 }];
      assertBlock(run(fx), ...PLANK);
    });

    test('a ramp set without a whole rep count of 1 or more cannot be the {n, n} range, so its exercise mixes ranged and unranged sets', () => {
      const ramp = (reps) => {
        const fx = capOverride(baseFixture(), 90);
        fx.profile.warmupSets = true;
        slotOf(fx, 'A0').warmups = [{ reps: 5, loadPct: 50 }, { reps, loadPct: 70 }];
        return fx;
      };
      assertPasses(run(ramp(3)));
      for (const reps of [null, 0, 2.5]) assertBlock(run(ramp(reps)), ...repScheme('tr-C0000001-1'));
    });
  });
});

describe('C19 effort targets and failure (block EFFORT)', () => {
  const effort = (trackId) => ['EFFORT', { trackId }];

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
    assertBlock(run(fx), ...effort('tr-C0000005-1'));
  });

  test('0 RIR for a beginner blocks', () => {
    const fx = asLevel(baseFixture(), 'beginner');
    setEffort(fx, 'B4', 0, 2);
    assertBlock(run(fx), ...effort('tr-C000000A-1'));
  });

  test('a heavy compound (a main entry) below effort.heavyCompoundMinRir blocks', () => {
    const fx = baseFixture();
    setEffort(fx, 'A2', 0, 2);
    assertBlock(run(fx), ...effort('tr-C0000003-1'));
  });

  test('rirMin above rirMax blocks', () => {
    const fx = baseFixture();
    setEffort(fx, 'A3', 2, 1);
    assertBlock(run(fx), ...effort('tr-C0000004-1'));
  });

  test('a base target outside effort.hypertrophyRir blocks (4-4 with no addition)', () => {
    const fx = baseFixture();
    setEffort(fx, 'A3', 4, 4);
    assertBlock(run(fx), ...effort('tr-C0000004-1'));
  });

  test('an effort above effort.rirCap without an overlay blocks', () => {
    const fx = baseFixture();
    setEffort(fx, 'A3', 3, 5);
    assertBlock(run(fx), ...effort('tr-C0000004-1'));
  });

  const painOn = (fx, key) => {
    fx.mode = 'recalc';
    const t = trackOf(fx, key);
    t.state = 'PAIN_HOLD';
    fx.plan.overlays['ov-0001'] = painOverlay(t.trackId);
    return fx;
  };

  test('a pain-reduction overlay lifts effort (+2 RIR) and lowers load on the grid; the plan still passes', () => {
    assertPasses(run(painOn(baseFixture(), 'A2')));
  });

  // [PRO 2.14]: [min(4, 2 + 2), min(4, 3 + 2)] = 4-4, where an uncapped overlay would render 4-5, above Hevy's "4+".
  test('an overlay\'s effort is capped at effort.rirCap at both ends, so a base of 2-3 under a pain reduction renders 4-4 and passes', () => {
    const fx = baseFixture();
    setEffort(fx, 'A2', 2, 3);
    assertPasses(run(painOn(fx, 'A2')));
  });

  test('a carry prescribes no RIR, so C19 does not read the effort its track stores', () => {
    const fx = withTimed(baseFixture(), 'suitcase_hold', 90, { ...HOLD_RX, effort: [0, 2] });
    assertPasses(run(fx));
  });
});

// DESIGN.md 8.12 medicalPrescription (D-052; Stage 6 P6-01): until a professional clears the lifter, a medical
// conservative reason (health_flag, pregnancy, recent_surgery, minor, older_beginner) keeps every slot moderate: no top
// set and no strength-range linear reps (C18), every rep range starting at the low end of rx.doubleCompound.beginner (8)
// or as near it as the cap allows (C18), and at least effort.healthMinRir (2) in reserve on every set with no failure
// target (C3, C19). Every case blocks, whatever the source of the slot (build, recalculation, rollback, a managed
// exercise outside the database), so no path that breaks the rule reaches Hevy.
describe('8.12 the medical prescription (C3, C18 and C19 block what it rules out)', () => {
  const repScheme = (trackId) => ['REP_SCHEME', { trackId }];
  const SQUAT = 'tr-C0000001-1';

  // A returning lifter of 70 whose confirmed level stays intermediate: the reasons returning and older_beginner (8.12),
  // clearance recommended, no health answer flagged, so neither the health flag nor the reason minor applies. Medical
  // all the same: the beginner band with floors x 0.75 (base volume 10 sits on its ceiling) and the medical prescription.
  function asOlderReturning(fx) {
    fx.profile.population = { ageRange: '65_plus', ageYears: 70 };
    fx.profile.experience = { stated: 'returning', confirmed: 'intermediate', returning: true };
    fx.profile.conservative = { value: true, reasons: ['returning', 'older_beginner'] };
    fx.profile.health.clearance = 'recommended';
    for (const s of allSlots(fx)) setEffort(fx, s.key, 2, 3);
    return withMedicalRanges(fx);
  }

  test('without a medical reason the base plan\'s 6-10 compounds pass; with a health flag a range starting at 6 or 7 blocks, at 8 it passes', () => {
    assertPasses(run(baseFixture()));
    const fx = withHealthFlag(baseFixture());
    assertPasses(run(fx));
    setRange(fx, 'A0', 6, 10, 8);
    assertBlock(run(fx), ...repScheme(SQUAT), { problems: ['medical_below_floor'], medicalFloor: 8 });
    setRange(fx, 'A0', 7, 11, 8);
    assertBlock(run(fx), ...repScheme(SQUAT), { problems: ['medical_below_floor'] });
    setRange(fx, 'A0', 8, 11, 8);
    assertPasses(run(fx));
  });

  test('the floor holds for every rep range, an isolation\'s too: a lateral raise at 6-12 passes without a medical reason and blocks with one', () => {
    const plain = baseFixture();
    setRange(plain, 'A4', 6, 12, 8);
    assertPasses(run(plain));
    const fx = withHealthFlag(baseFixture());
    setRange(fx, 'A4', 6, 12, 8);
    assertBlock(run(fx), ...repScheme('tr-C0000005-1'), { problems: ['medical_below_floor'] });
  });

  test('timed work has no reps to check: a plank under a health flag passes', () => {
    assertPasses(run(withHealthFlag(withTimed(baseFixture(), 'plank', 60, PLANK_RX))));
  });

  // structure.mjs medicalRange: below a cap that cannot reach the floor, a double range takes the two highest counts the
  // cap allows and a linear track its fixed reps at the cap. Bench capped at 7 reps: 6-7 passes, 5-7 blocks (top(60 kg)
  // at 2 RIR needs ceil((62.5 x 38 - 60 x 32) / 60) = 8 > 7, so both show their cap, 7); the squat capped at 7 passes on
  // a linear 7 x 7 and blocks at 6 x 6, which is not the strength reps (5).
  test('below a repsCap that cannot reach 8 a range starts as near the floor as the cap allows', () => {
    const fx = withHealthFlag(baseFixture());
    entryOf(fx, 'bench_press').repsCap = 7;
    trackOf(fx, 'A2').repsCap = 7;
    setRange(fx, 'A2', 6, 7, 6);
    assert.deepEqual(trackOf(fx, 'A2').rx.repRange, [6, 7]);
    assertPasses(run(fx));
    setRange(fx, 'A2', 5, 7, 5);
    assertBlock(run(fx), ...repScheme('tr-C0000003-1'), { problems: ['medical_below_floor'] });

    const linear = squatLinear(withHealthFlag(baseFixture()), 7, 150);
    entryOf(linear, 'back_squat').repsCap = 7;
    trackOf(linear, 'A0').repsCap = 7;
    assertPasses(run(linear));
    squatLinear(linear, 6, 150);
    assertBlock(run(linear), ...repScheme(SQUAT), { problems: ['medical_below_floor'] });
  });

  test('no top set: the squat\'s top set and back-off passes without a medical reason and blocks with a health flag or for a minor', () => {
    assertPasses(run(squatTopSet(baseFixture())));
    for (const medical of [withHealthFlag, asMinor]) {
      const fx = squatTopSet(medical(baseFixture()));
      setEffort(fx, 'A0', 2, 3);
      assertBlock(run(fx), ...repScheme(SQUAT), { problems: ['medical_top_set'], medicalFloor: 8 });
    }
  });

  test('no strength-range linear reps: 5 x 5 at rx.linear.repsStrength passes without a medical reason and blocks with one; 5 x 8 at repsOther passes', () => {
    assertPasses(run(squatLinear(baseFixture(), 5, 180)));
    const r = run(squatLinear(withHealthFlag(baseFixture()), 5, 180));
    assertBlock(r, ...repScheme(SQUAT), { problems: ['medical_strength_reps', 'medical_below_floor'] });
    // The plain-language line names the reason once and both of its consequences.
    const line = r.blocking.find((b) => b.startsWith(`REP_SCHEME:${SQUAT}:`));
    assert.ok(line, r.blocking.join(' | '));
    assert.equal(line.split('until a professional clears you').length, 2, line);
    assert.match(line, /no strength-range reps, every rep range starts at 8 reps or more/);
    assertPasses(run(squatLinear(withHealthFlag(baseFixture()), 8, 150)));
  });

  test('the rule holds in every mode: a 6-10 pulldown under a health flag blocks at build, recalculation and rollback alike', () => {
    for (const mode of ['build', 'recalc', 'rollback']) {
      const fx = withHealthFlag(baseFixture());
      fx.mode = mode;
      assertPasses(run(fx));
      setRange(fx, 'B3', 6, 10, 8);
      assertBlock(run(fx), ...repScheme('tr-C0000009-1'), { problems: ['medical_below_floor'] });
    }
  });

  test('the rule follows the reasons derived from the answers, not the stored ones: a forgotten health_flag still blocks a 6-10 range', () => {
    const fx = withHealthFlag(baseFixture());
    fx.profile.conservative = { value: false, reasons: [] };
    setRange(fx, 'A0', 6, 10, 8);
    assertBlocks(run(fx), ['CONSERVATIVE_MISMATCH', {}], ['REP_SCHEME', { trackId: SQUAT }, { problems: ['medical_below_floor'] }]);
  });

  // The cable pullover outside the database (lats, limit 15) under a health flag, at 2-3 RIR: top(20 kg) at 10 or 6 reps
  // needs 21 or 16 reps, so both show 15. A 90-minute override fits session A; lats at 10 + 3 = 13 sets is over the
  // medical band's ceiling of 10, which an accepted decision relaxes. The user's unmanaged band row is not prescribed,
  // so its 5-8 is not checked (its 2 sets take upper back over that ceiling too, relaxed the same way).
  test('a managed exercise outside the database follows the rule; the user\'s unmanaged exercise is not checked', () => {
    const fx = withTransient(withHealthFlag(capOverride(baseFixture(), 90)), PULLOVER, { grid: STACK, load: 2000, range: [10, 15], target: 12, rest: 120 });
    accept(fx, 'VOLUME_ABOVE_CEILING', { muscle: 'lats' });
    const pullover = trackOf(fx, 'A4');
    pullover.base.effort = { rirMin: 2, rirMax: 3 };
    pullover.rx.effort = { rirMin: 2, rirMax: 3 };
    assertPasses(run(fx));
    pullover.base.repRange = [6, 10];
    pullover.rx.repRange = [6, 15];
    pullover.rx.target = 8;
    assertBlock(run(fx), ...repScheme(pullover.trackId), { problems: ['medical_below_floor'] });

    const own = withOwnExercise(withHealthFlag(capOverride(baseFixture(), 90)), 'B', 'B5');
    accept(own, 'VOLUME_ABOVE_CEILING', { muscle: 'upper_back' });
    const band = trackOf(own, 'B5');
    band.base.repRange = [5, 8];
    band.rx.repRange = [5, 8];
    band.rx.target = 5;
    assertPasses(run(own));
  });

  // 8.12: effort.healthMinRir and no failure for every medical reason, an older beginner's too, where C3 and C19 read it
  // from the health flag or the reason minor alone before. Returning alone (not medical) adds only the conservative
  // +1: the pulldown at 1-2 passes, and the failure-low-risk curl at 0-2 leaves only effort.hypertrophyRir + 1.
  test('an older beginner keeps 2 in reserve on every set and never goes to failure (C3 HEALTH_EFFORT, C19 EFFORT)', () => {
    const returning = asReturning(baseFixture());
    setEffort(returning, 'B3', 1, 2);
    assertPasses(run(returning));
    setEffort(returning, 'B4', 0, 2);
    assertBlock(run(returning), 'EFFORT', { trackId: 'tr-C000000A-1' }, { problems: ['base_outside_hypertrophy', 'rx_outside_hypertrophy'] });
    assertNo(run(returning), 'HEALTH_EFFORT', { trackId: 'tr-C000000A-1' });

    const older = asOlderReturning(baseFixture());
    assertPasses(run(older));
    setEffort(older, 'B3', 1, 2);
    const r = run(older);
    assertBlocks(r, ['HEALTH_EFFORT', { trackId: 'tr-C0000009-1' }, { rirMin: 1, minimum: 2 }], ['EFFORT', { trackId: 'tr-C0000009-1' }]);
    assert.ok(r.blocking.some((line) => line.includes('your age') && !line.includes('health answers')), r.blocking.join(' | '));
    setEffort(older, 'B3', 2, 3);
    setEffort(older, 'B4', 0, 2);
    assertBlocks(run(older),
      ['HEALTH_EFFORT', { trackId: 'tr-C000000A-1' }, { rirMin: 0, minimum: 2 }],
      ['EFFORT', { trackId: 'tr-C000000A-1' }, { problems: ['failure_not_allowed', 'base_outside_hypertrophy', 'rx_outside_hypertrophy'] }]);
  });

  test('an older beginner gets the medical ranges too: a 6-10 RDL blocks', () => {
    const fx = asOlderReturning(baseFixture());
    setRange(fx, 'A1', 6, 10, 8);
    assertBlock(run(fx), ...repScheme('tr-C0000002-1'), { problems: ['medical_below_floor'] });
  });
});

describe('C20 free account (block FREE_ACCOUNT_LIMIT)', () => {
  test('two routines plus two others make 4 and pass on a free account', () => {
    const fx = baseFixture();
    Object.assign(fx, { account: { isPro: false }, retiredCount: 2 });
    assertPasses(run(fx));
  });

  test('two routines plus three others make 5 and block on a free account', () => {
    const fx = baseFixture();
    Object.assign(fx, { account: { isPro: false }, retiredCount: 3 });
    assertBlock(run(fx), 'FREE_ACCOUNT_LIMIT', {});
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
    assertBlock(run(fx), ['PAYLOAD_SHAPE', 'ROUTINE_TITLE'], { session: 'A' });
  });

  test('a routine title that is not "<key> - <kind label>" blocks (ROUTINE_TITLE)', () => {
    const fx = baseFixture();
    sessionOf(fx, 'B').title = 'Session B';
    assertBlock(run(fx), 'ROUTINE_TITLE', { session: 'B' });
  });

  test('a title the user set in the app is theirs once it equals the head\'s pushed baseline title: exempt from the form and the markers', () => {
    const renamed = (pushedTitle) => {
      const fx = notesFixture();
      fx.mode = 'recalc';
      sessionOf(fx, 'A').title = 'Monday #1';
      fx.pushed = pushedFor(fx, EXAMPLE_NOTE);
      fx.pushed.A.baseline.title = pushedTitle;
      fx.userOwned = {};
      return fx;
    };
    assertPasses(run(renamed('Monday #1')));
    const other = run(renamed('A - Upper'));
    assertBlock(other, 'ROUTINE_TITLE', { session: 'A' });
    assertBlock(other, 'TITLE_MARKUP', { session: 'A' });
  });

  // [SYN 2.4] E1 in the run that adopts the rename: the head's pushed baseline still holds the plan's title "A - Upper",
  // and the Plan's changelog holds this version's ADOPTED_EDIT item with reason APP_RENAME ([PRO 2.17] item shape).
  test('in the run that adopts an app rename, this version\'s APP_RENAME item names the user\'s title, which is then exempt', () => {
    const RENAME = {
      id: 'c1', kind: 'ADOPTED_EDIT', scope: { session: 'A' }, paths: ['/sessions/A/title'], from: 'A - Upper', to: 'Monday #1',
      reason: { code: 'APP_RENAME', params: {} }, rule: 'sync.adopt', auto: false,
    };
    const adopting = (mode, changelog) => {
      const fx = twoSessionNotes();
      fx.mode = mode;
      fx.pushed = pushedFor(fx, EXAMPLE_NOTE);
      fx.userOwned = {};
      sessionOf(fx, 'A').title = 'Monday #1';
      assert.equal(fx.pushed.A.baseline.title, 'A - Upper');
      return validatePlan({ schema: 'plan/1', prescription: fx.plan, changelog }, ctxOf(fx));
    };
    const blocked = (r) => assertBlocks(r, ['ROUTINE_TITLE', { session: 'A' }], ['TITLE_MARKUP', { session: 'A' }]);
    assertPasses(adopting('recalc', [RENAME]));
    blocked(adopting('recalc', []));
    blocked(adopting('recalc', [{ ...RENAME, scope: { session: 'B' }, paths: ['/sessions/B/title'], from: 'B - Upper' }]));
    blocked(adopting('recalc', [{ ...RENAME, to: 'Monday #2' }]));
    blocked(adopting('build', [RENAME]));
  });

  test('a rest that is not a whole number of seconds blocks', () => {
    const fx = baseFixture();
    slotOf(fx, 'A1').restSeconds = 150.5;
    assertBlock(run(fx), ['PAYLOAD_SHAPE', 'REST_OFF_GRID'], { session: 'A', slot: 'A1' });
  });

  test('a plan name with a Markdown marker fails in build mode', () => {
    const fx = baseFixture();
    fx.profile.planName = 'Full Body #2';
    assertBlock(run(fx), ['PLAN_NAME_MARKUP', 'FOLDER_TITLE'], {});
  });
});

describe('C23 progression invariants (block)', () => {
  const invariant = (trackId) => ['PROGRESSION_INVARIANT', { trackId }];

  test('a double track whose range is not [lo, top(L)] blocks', () => {
    const fx = baseFixture();
    trackOf(fx, 'A2').rx.repRange = [8, 13];
    assertBlock(run(fx), ...invariant('tr-C0000003-1'));
  });

  test('a range top(L) widens must be shown widened: the lateral raise at 10 kg shows 10-21, not 10-20', () => {
    const fx = baseFixture();
    trackOf(fx, 'A4').rx.repRange = [10, 20];
    assertBlock(run(fx), ...invariant('tr-C0000005-1'));
  });

  test('a target outside [lo, top] blocks', () => {
    const fx = baseFixture();
    trackOf(fx, 'A2').rx.target = 13;
    assertBlock(run(fx), ...invariant('tr-C0000003-1'));
  });

  test('a calibrating track shows its base range; a widened one blocks', () => {
    const fx = baseFixture();
    const t = trackOf(fx, 'A4');
    Object.assign(t, { state: 'CALIBRATING', confidence: null });
    t.rx.load = null;
    t.rx.repRange = [10, 21];
    assertBlock(run(fx), ...invariant('tr-C0000005-1'));
  });

  test('a slot whose scheme is not its track\'s method blocks (SCHEME_MISMATCH)', () => {
    const fx = baseFixture();
    slotOf(fx, 'A2').scheme = 'linear';
    assertBlock(run(fx), 'SCHEME_MISMATCH', { session: 'A', slot: 'A2' });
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
    assertBlock(run(fx), 'TRACK_RETIRED', { session: 'B', slot: 'B4' });
  });

  test('a slot whose track does not exist blocks (TRACK_MISSING)', () => {
    const fx = baseFixture();
    slotOf(fx, 'B4').trackId = 'tr-NOTRACK-1';
    failsClosed(() => run(fx), (r) => assertBlock(r, 'TRACK_MISSING', { session: 'B', slot: 'B4' }));
  });
});

describe('C24 order (info, never blocks)', () => {
  test('a muscle focus trained after other non-priority work is ORDER_FOCUS_LATE, an info finding', () => {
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
    for (const [session, slot] of [['A', 'A2'], ['B', 'B2']]) {
      assert.equal(findingOf(late, 'ORDER_FOCUS_LATE', { session, slot })?.severity, 'info', `${slot} is late`);
    }
  });
});

describe('C25 training days (block)', () => {
  test('more active sessions than training days block (SESSIONS_EXCEED_DAYS)', () => {
    const fx = baseFixture();
    fx.profile.schedule.days = 1;
    assertBlock(run(fx), 'SESSIONS_EXCEED_DAYS', {});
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

  test('a custom layout with more sessions than training days blocks (CUSTOM_SESSIONS_EXCEED_DAYS)', () => {
    const fx = baseFixture();
    fx.profile.planType = 'custom';
    fx.profile.customSessions = [{ kind: 'FB' }, { kind: 'FB' }];
    assertPasses(run(fx));
    fx.profile.customSessions.push({ kind: 'FB' });
    assertBlock(run(fx), 'CUSTOM_SESSIONS_EXCEED_DAYS', {});
  });
});

describe('C27 derived profile fields (block CONSERVATIVE_MISMATCH)', () => {
  test('a conservative reason the answers imply must be stored: physical job', () => {
    const fx = baseFixture();
    fx.profile.lifestyle.physicalJob = true;
    assertBlock(run(fx), 'CONSERVATIVE_MISMATCH', {});
    fx.profile.conservative = { value: true, reasons: ['physical_job'] };
    assertPasses(run(fx));
  });

  test('a forgotten minor reason blocks', () => {
    const fx = baseFixture();
    fx.profile.population = { ageRange: 'under_18', ageYears: 16 };
    assertBlock(run(fx), 'CONSERVATIVE_MISMATCH', {});
  });

  test('a stored health flag that no answer implies blocks', () => {
    const fx = baseFixture();
    fx.profile.health = { ...fx.profile.health, flag: true, clearance: 'recommended' };
    fx.profile.conservative = { value: true, reasons: ['health_flag'] };
    for (const s of allSlots(fx)) setEffort(fx, s.key, 2, 3);
    assertBlock(run(fx), 'CONSERVATIVE_MISMATCH', {});
  });
});

describe('slots outside the database (8.11): C1, C2, C4 and what the anatomy override sets', () => {
  const PULLOVER_SLOT = { session: 'A', slot: 'A4' };
  const OWN_SLOT = { session: 'B', slot: 'B5' };

  test('a managed slot whose template the synced catalog lists with a plannable type and a confirmed override passes', () => {
    assertPasses(run(pulloverFixture()));
  });

  test('C1: a template the synced catalog does not list blocks (reason catalog_unknown)', () => {
    const fx = pulloverFixture();
    fx.catalog.templates = [];
    assertBlock(run(fx), 'EXERCISE_UNRESOLVED', PULLOVER_SLOT, { reason: 'catalog_unknown' });
  });

  test('C1: without ctx.catalog and ctx.links such a slot blocks, failing closed', () => {
    const fx = pulloverFixture();
    delete fx.catalog;
    delete fx.links;
    assertBlock(run(fx), 'EXERCISE_UNRESOLVED', PULLOVER_SLOT);
  });

  test('C1: a template whose catalog type plans never use blocks', () => {
    const fx = pulloverFixture();
    fx.catalog.templates[0].type = 'distance_duration';
    assertBlock(run(fx), 'EXERCISE_UNRESOLVED', PULLOVER_SLOT);
  });

  test('C1: a managed slot needs a confirmed anatomy override; the user\'s unmanaged exercise needs none, but its template listed', () => {
    const fx = pulloverFixture();
    fx.links.overrides = {};
    assertBlock(run(fx), 'EXERCISE_UNRESOLVED', PULLOVER_SLOT, { reason: 'no_anatomy_override' });
    const own = withOwnExercise(baseFixture(), 'B', 'B5');
    own.mode = 'recalc';
    assertPasses(run(own));
    own.catalog.templates = [];
    assertBlock(run(own), 'EXERCISE_UNRESOLVED', OWN_SLOT, { reason: 'catalog_unknown' });
  });

  test('C2: while an injury is reported, every reported region must be in the slot\'s clearedRegions', () => {
    const fx = withKneeInjury(pulloverFixture());
    assertBlock(run(fx), 'INJURY_NOT_CLEARED', PULLOVER_SLOT);
    slotOf(fx, 'A4').clearedRegions = ['knee'];
    assertPasses(run(fx));
    withShoulderInjury(fx);
    assertBlock(run(fx), 'INJURY_NOT_CLEARED', PULLOVER_SLOT);
    slotOf(fx, 'A4').clearedRegions = ['knee', 'shoulder'];
    assertPasses(run(fx));
  });

  test('C2 holds for the user\'s unmanaged exercise as well', () => {
    const fx = withOwnExercise(withKneeInjury(baseFixture()), 'B', 'B5');
    fx.mode = 'recalc';
    assertBlock(run(fx), 'INJURY_NOT_CLEARED', OWN_SLOT);
    slotOf(fx, 'B5').clearedRegions = ['knee'];
    assertPasses(run(fx));
  });

  test('C4: it is checked against must-exclude and bans by its template', () => {
    const excluded = pulloverFixture();
    excluded.profile.preferences.mustExclude = [PULLOVER.id];
    assertBlock(run(excluded), 'EXERCISE_EXCLUDED', PULLOVER_SLOT, { reason: 'must_exclude' });
    const banned = pulloverFixture();
    banned.profile.overrides.ban = [PULLOVER.id];
    assertBlock(run(banned), 'EXERCISE_EXCLUDED', PULLOVER_SLOT, { reason: 'banned' });
  });

  test('C4 holds for the user\'s unmanaged exercise too, by its template', () => {
    const fx = withOwnExercise(baseFixture(), 'B', 'B5');
    fx.mode = 'recalc';
    fx.profile.overrides.ban = [BAND_ROW.id];
    assertBlock(run(fx), 'EXERCISE_EXCLUDED', OWN_SLOT, { reason: 'banned' });
  });

  // The curl now loads the elbow at 2 and has an elbow caution; a moderate elbow report allows stress 2.
  test('C2\'s tests 5 and 6 hold for an unmanaged database exercise; its caution and extra reserve are not required', () => {
    const own = (more = {}) => {
      const fx = baseFixture();
      fx.mode = 'recalc';
      const curl = entryOf(fx, 'dumbbell_curl');
      curl.joints.elbow = 2;
      curl.cautions.push(caution(['curl_elbow', 'elbow', 'Keep the elbows soft.']));
      fx.profile.injuries.push(injury('elbow', more));
      Object.assign(slotOf(fx, 'B4'), { managed: false, noteMode: 'user', restSource: 'user' });
      sessionOf(fx, 'B').agreedCount = 4;
      return fx;
    };
    assertPasses(run(own()));
    assertBlock(run(own({ aggravatingTags: ['elbow_flexion_loaded'] })), 'INJURY_EXCLUDED', { session: 'B', slot: 'B4' }, { reason: 'injury_pattern' });
  });

  // The hip thrust kept unmanaged in A (3 sets; 507 s under a 90-minute override) adds 3 glute and 1.5 hamstring sets:
  // 13 and 11.5 against a beginner's ceiling of 10.
  test('an unmanaged database exercise counts toward weekly volume through its track', () => {
    const fx = asLevel(capOverride(baseFixture(), 90), 'beginner');
    fx.mode = 'recalc';
    assertPasses(run(fx));
    Object.assign(addSlot(fx, 'A', 'A5', 'hip_thrust', 150, { slotType: 'adopted' }), { managed: false, noteMode: 'user', restSource: 'user' });
    assertOpen(run(fx), [['VOLUME_ABOVE_CEILING', { muscle: 'glutes' }], ['VOLUME_ABOVE_CEILING', { muscle: 'hamstrings' }]]);
  });

  test('C3\'s skill and fatigue rule holds for an unmanaged database exercise; its effort is not prescribed, so the health minimum does not read it', () => {
    // A hammer curl kept unmanaged in A (biceps excluded, no balance side, 397.5 s under a 90-minute override): at
    // effort 1-2 it passes with a health flag; at fatigue high it blocks.
    const own = () => {
      const fx = withHealthFlag(capOverride(baseFixture(), 90));
      fx.mode = 'recalc';
      Object.assign(addSlot(fx, 'A', 'A5', 'hammer_curl', 90, { slotType: 'adopted' }), { managed: false, noteMode: 'user', restSource: 'user' });
      setEffort(fx, 'A5', 1, 2);
      return fx;
    };
    assertPasses(run(own()));
    const tiring = own();
    entryOf(tiring, 'hammer_curl').fatigue = 'high';
    assertBlock(run(tiring), 'HEALTH_EXCLUDED', { session: 'A', slot: 'A5' });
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

    test('sets the rep class: the range shows 10-21 and may end at 30, not 31 (rest 120 is in either rest range)', () => {
      const fx = raise([10, 20], 120);
      assert.deepEqual(trackOf(fx, 'A4').rx.repRange, [10, 21]);
      assertPasses(run(fx));
      assertPasses(run(raise([10, 30], 120)));
      assertBlock(run(raise([10, 31], 120)), 'REP_SCHEME', { trackId: `tr-${RAISE.id}-1` });
    });

    test('sets the rest class: isolation, 60-120 s', () => {
      assertPasses(run(raise([10, 20], 60)));
      assertOpen(run(raise([10, 20], 150)), [['REST_OUTSIDE_RANGE', { session: 'A', slot: 'A4' }]]);
    });
  });

  test('C15 checks its loads on its track\'s grid', () => {
    const fx = pulloverFixture();
    trackOf(fx, 'A4').rx.load = 2100;
    assertBlock(run(fx), 'LOAD_NOT_ROUND', { trackId: `tr-${PULLOVER.id}-1` });
  });

  test('its SWAP line names pool entries of the override\'s pattern sharing a primary; with none it is SWAP_NONE, an info finding only', () => {
    // The pool's other lats exercises (row, pulldown, dumbbell row) have other patterns.
    const none = run(pulloverFixture());
    const fx = pulloverFixture();
    addEntry(fx, 'straight_arm_pulldown');
    const some = run(fx);
    assertPasses(none);
    assertPasses(some);
    assert.equal(findingOf(none, 'SWAP_NONE', PULLOVER_SLOT)?.severity, 'info');
    assert.equal(findingOf(some, 'SWAP_NONE', PULLOVER_SLOT), undefined);
    fx.profile.overrides.ban = ['straight_arm_pulldown'];
    const banned = run(fx);
    assertPasses(banned);
    assert.equal(findingOf(banned, 'SWAP_NONE', PULLOVER_SLOT)?.severity, 'info');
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

  test('inputsHash is the content hash of {profile, rulesHash, databaseHash, taxonomyVersion, phrasebookHash, isPro}; a missing part hashes as null', () => {
    const fx = baseFixture();
    const ctx = ctxOf(fx);
    const parts = {
      profile: fx.profile, rulesHash: ctx.rules.hash, databaseHash: ctx.db.hash, taxonomyVersion: TAXONOMY.taxonomyVersion,
      phrasebookHash: null, isPro: true,
    };
    assert.equal(inputsHash(ctx), contentHash(parts));
    const { account, ...localOnly } = ctx;
    assert.equal(account.isPro, true);
    assert.equal(inputsHash(localOnly), contentHash({ ...parts, isPro: null }));
  });

  test('inputsHash receives no plan, so the catalog resolution is not part of it', () => {
    const base = inputsHash(ctxOf(baseFixture()));
    const resynced = baseFixture();
    resynced.unavailable = { lat_pulldown: 'not_found', chest_press_machine: 'not_found' };
    assert.equal(inputsHash(ctxOf(resynced)), base);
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

  test('a slot outside the database still resolves as stamped only while ctx.catalog holds its template with the slot\'s type', () => {
    const fx = pulloverFixture();
    const plan = stamped(fx, ctxOf(fx));
    assert.equal(stampMatches(plan, ctxOf(fx)), true);
    const retyped = structuredClone(fx.catalog);
    retyped.templates[0].type = 'reps_only';
    assert.equal(stampMatches(plan, ctxOf({ ...fx, catalog: retyped })), false, 'a changed type');
    assert.equal(stampMatches(plan, ctxOf({ ...fx, catalog: { ...fx.catalog, templates: [] } })), false, 'the template left the catalog');
  });

  test('stampMatches rejects a stamp that did not pass', () => {
    const fx = baseFixture();
    const ctx = ctxOf(fx);
    const plan = stamped(fx, ctx);
    plan.validation.passed = false;
    assert.equal(stampMatches(plan, ctx), false);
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

  // profile.schema.json requires injuries, and 4.18's phrasesNeeded (8.1 change 132) never reads a missing list as no
  // reported region; a missing list would skip C2 the same way, so it is refused as INPUT_INVALID.
  test('a profile without its injuries list fails closed (INPUT_INVALID), in every mode', () => {
    for (const mode of ['build', 'recalc', 'rollback']) {
      const fx = withKneeInjury(baseFixture());
      fx.mode = mode;
      delete fx.profile.injuries;
      assert.throws(() => run(fx), (error) => error?.name === 'EngineError' && error.code === 'INPUT_INVALID');
    }
  });
});
