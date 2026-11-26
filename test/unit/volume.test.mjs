// Unit tests for engine/plan/volume.mjs (DESIGN.md 4.9, 8.2, 8.8, 8.9; taxonomy-and-mapping.md T4, T7 to T10, E1 to
// E5, test list items 9 to 15 and 20; generator.md 2.0, 6.10, test list items 12 and 23). Every expected value comes
// from the design's worked examples or from hand calculation with the design's formulas, never from running the
// implementation.
//
// The shapes are DESIGN.md 4.9's. Vector: {source, entryId?, pattern?, w, direct (a sorted list), bucket, side ("none"
// when neutral), slot?, reason?}. VolumeReport: taxonomy 4.4's report without its fullBody block, plus weeks (T8's
// window W, ctx.weeks in history mode, 1 in plan mode) and sessions [{id, timesPerWeek (reduced), k, exercises (the
// excluded ones left out), slots, muscles (one occurrence)}] in input order. fullBodyCheck takes the checked muscles as
// ctx.checked, ctx.checkedMuscles, or the profile and pool, and reports slotsWaived (T10's waiver: the missing slots
// whose every pattern the injury handling emptied) beside slotsMissing. PoolInfo is read as buildPool's output
// (generator.md 2.2, DESIGN.md 4.11), and the Taxonomy object as taxonomy.json [TAX 4.1] with the muscle, pattern and
// item index functions of DESIGN.md section 4. Input that cannot be counted throws an EngineError INPUT_INVALID.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  vectorFor,
  countWeek,
  halfSets,
  balanceCheck,
  fullBodyCheck,
  checkedMuscles,
} from '../../engine/plan/volume.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RULES_FIXTURE = path.join(HERE, '..', 'fixtures', 'engine', 'rules-defaults.json');
const RULE_PARAMETERS = JSON.parse(readFileSync(RULES_FIXTURE, 'utf8')).parameters;

function makeRules(overrides = {}) {
  const values = new Map(Object.entries(RULE_PARAMETERS).map(([key, record]) => [key, record.value]));
  for (const [key, value] of Object.entries(overrides)) {
    if (!values.has(key)) throw new Error(`test override names an unknown rules key: ${key}`);
    values.set(key, value);
  }
  return Object.freeze({
    version: 'test-defaults',
    hash: 'sha256:test-defaults',
    get(key) {
      if (!values.has(key)) throw new Error(`rules key not defined: ${key}`);
      return structuredClone(values.get(key));
    },
    meta(key) {
      if (!values.has(key)) throw new Error(`rules key not defined: ${key}`);
      const { value: _value, ...record } = RULE_PARAMETERS[key];
      return structuredClone(record);
    },
  });
}

const RULES = makeRules();
const INPUT_INVALID = { name: 'EngineError', code: 'INPUT_INVALID' };

// ---------------------------------------------------------------------------------------------------------------
// Taxonomy fixture, written from taxonomy-and-mapping.md 2.1, 2.2 and 4.1.

const MUSCLE_ROWS = [
  ['chest', 'Chest', 'chest', 'major', 'large', 'chest'],
  ['front_delts', 'Front delts', 'shoulders', 'minor', 'small', 'shoulders'],
  ['side_delts', 'Side delts', 'shoulders', 'major', 'small', 'shoulders'],
  ['rear_delts', 'Rear delts', 'shoulders', 'major', 'small', 'shoulders'],
  ['lats', 'Lats', 'lats', 'major', 'large', 'back'],
  ['upper_back', 'Upper back', 'upper_back', 'major', 'large', 'back'],
  ['traps', 'Upper traps', 'traps', 'minor', 'small', 'back'],
  ['biceps', 'Biceps (elbow flexors)', 'biceps', 'major', 'small', 'arms'],
  ['triceps', 'Triceps', 'triceps', 'major', 'small', 'arms'],
  ['forearms', 'Forearms and grip', 'forearms', 'minor', 'small', 'arms'],
  ['abs', 'Abs (abdominal wall)', 'abdominals', 'major', 'small', 'trunk'],
  ['erectors', 'Spinal erectors', 'lower_back', 'minor', 'small', 'trunk'],
  ['glutes', 'Glutes', 'glutes', 'major', 'large', 'hips'],
  ['abductors', 'Hip abductors', 'abductors', 'minor', 'small', 'hips'],
  ['adductors', 'Hip adductors', 'adductors', 'minor', 'small', 'hips'],
  ['quads', 'Quadriceps', 'quadriceps', 'major', 'large', 'thighs'],
  ['hamstrings', 'Hamstrings', 'hamstrings', 'major', 'large', 'thighs'],
  ['calves', 'Calves', 'calves', 'major', 'small', 'calves'],
  ['neck', 'Neck', 'neck', 'minor', 'small', 'neck'],
];

const PATTERN_ROWS = [
  ['push_horizontal', 'compound', 'push', 'upper_push', ['chest', 'triceps', 'front_delts']],
  ['push_vertical', 'compound', 'push', 'upper_push', ['front_delts', 'side_delts', 'triceps']],
  ['pull_horizontal', 'compound', 'pull', 'upper_pull', ['upper_back', 'lats', 'rear_delts']],
  ['pull_vertical', 'compound', 'pull', 'upper_pull', ['lats', 'upper_back', 'biceps']],
  ['squat', 'compound', 'knee', 'knee_dominant', ['quads', 'glutes', 'adductors']],
  ['single_leg', 'compound', 'knee', 'knee_dominant', ['quads', 'glutes', 'adductors']],
  ['hinge', 'compound', 'hip', 'hip_dominant', ['hamstrings', 'glutes', 'erectors', 'adductors']],
  ['bridge', 'compound', 'hip', 'hip_dominant', ['glutes', 'hamstrings']],
  ['carry', 'carry', 'none', null, ['forearms', 'traps', 'abs', 'quads', 'glutes', 'hamstrings', 'calves']],
  ['trunk_flexion', 'trunk', 'none', null, ['abs']],
  ['trunk_rotation', 'trunk', 'none', null, ['abs']],
  ['trunk_bracing', 'trunk', 'none', null, ['abs']],
  ['elbow_flexion', 'isolation', 'none', null, ['biceps', 'forearms']],
  ['elbow_extension', 'isolation', 'none', null, ['triceps']],
  ['shoulder_abduction', 'isolation', 'none', null, ['side_delts']],
  ['shoulder_flexion', 'isolation', 'push', null, ['front_delts']],
  ['shoulder_horizontal_abduction', 'isolation', 'pull', null, ['rear_delts', 'upper_back']],
  ['shoulder_horizontal_adduction', 'isolation', 'push', null, ['chest']],
  ['shoulder_extension', 'isolation', 'pull', null, ['lats']],
  ['scapular_elevation', 'isolation', 'none', null, ['traps']],
  ['knee_extension', 'isolation', 'knee', null, ['quads']],
  ['knee_flexion', 'isolation', 'hip', null, ['hamstrings']],
  ['hip_extension_isolation', 'isolation', 'hip', null, ['glutes', 'hamstrings']],
  ['hip_abduction_adduction', 'isolation', 'none', null, ['abductors', 'adductors']],
  ['plantar_flexion', 'isolation', 'none', null, ['calves']],
  ['wrist_and_grip', 'isolation', 'none', null, ['forearms']],
  ['neck', 'isolation', 'none', null, ['neck']],
];

const HEVY_MUSCLE_GROUPS = [
  'abdominals', 'shoulders', 'biceps', 'triceps', 'forearms', 'quadriceps', 'hamstrings', 'calves', 'glutes',
  'abductors', 'adductors', 'lats', 'upper_back', 'traps', 'lower_back', 'chest', 'cardio', 'neck', 'full_body', 'other',
];

function makeTaxonomy() {
  const raw = {
    schemaVersion: 1,
    taxonomyVersion: '1.0.0',
    muscles: MUSCLE_ROWS.map(([id, label, hevyGroup, role, volumeTier, region]) => ({
      id, label, covers: label, hevyGroup, role, volumeTier, region,
    })),
    emphasisTags: [
      { id: 'chest_upper', label: 'Upper chest', muscle: 'chest' },
      { id: 'triceps_long_head', label: 'Triceps long head', muscle: 'triceps' },
      { id: 'brachialis', label: 'Brachialis', muscle: 'biceps' },
      { id: 'obliques', label: 'Obliques', muscle: 'abs' },
      { id: 'rectus_femoris', label: 'Rectus femoris', muscle: 'quads' },
      { id: 'soleus', label: 'Soleus', muscle: 'calves' },
    ],
    buckets: [{ id: 'delts_unspecified', hevyGroup: 'shoulders' }],
    patterns: PATTERN_ROWS.map(([id, kind, side, slot, allowedPrimary]) => ({
      id, label: id, kind, side, slot, allowedPrimary,
    })),
    fullBodySlots: {
      knee_dominant: ['squat', 'single_leg'],
      hip_dominant: ['hinge', 'bridge'],
      upper_push: ['push_horizontal', 'push_vertical'],
      upper_pull: ['pull_horizontal', 'pull_vertical'],
    },
    fullBodyRotation: {
      shoulders: ['side_delts', 'rear_delts'], arms: ['biceps', 'triceps'], calves: ['calves'], trunk: ['abs'],
    },
    neglectedGroups: [
      { id: 'rear_delts', muscles: ['rear_delts'] },
      { id: 'upper_back', muscles: ['upper_back'] },
      { id: 'hamstrings', muscles: ['hamstrings'] },
      { id: 'calves', muscles: ['calves'] },
      { id: 'trunk', muscles: ['abs'] },
    ],
    regions: {
      chest: { muscles: ['chest'], buckets: [] },
      shoulders: { muscles: ['front_delts', 'side_delts', 'rear_delts'], buckets: ['delts_unspecified'] },
      back: { muscles: ['lats', 'upper_back', 'traps'], buckets: [] },
      arms: { muscles: ['biceps', 'triceps', 'forearms'], buckets: [] },
      trunk: { muscles: ['abs', 'erectors'], buckets: [] },
      hips: { muscles: ['glutes', 'abductors', 'adductors'], buckets: [] },
      thighs: { muscles: ['quads', 'hamstrings'], buckets: [] },
      calves: { muscles: ['calves'], buckets: [] },
      neck: { muscles: ['neck'], buckets: [] },
    },
    focusAliases: [{ words: ['upper chest'], muscles: ['chest'], preferEmphasis: ['chest_upper'] }],
    liftFamilies: {
      squat: 'squat', bench_press: 'push_horizontal', deadlift: 'hinge', overhead_press: 'push_vertical',
      pull_up: 'pull_vertical', row: 'pull_horizontal', hip_thrust: 'bridge',
    },
    equipmentClasses: [],
    items: [
      { id: 'floor', label: 'Floor', group: 'always', status: 'always', implies: [] },
      { id: 'barbell', label: 'Barbell', group: 'free_weight', status: 'standard', implies: [] },
    ],
    presets: {},
    kits: {},
    loadClasses: [],
    jointRegions: ['shoulder', 'elbow', 'wrist', 'neck', 'lower_back', 'hip', 'knee', 'ankle'],
    jointStressLevels: { 0: 'none', 1: 'low', 2: 'moderate', 3: 'high' },
    movementTags: [],
    coverage: { minOptions: 3, minClasses: 2 },
    hevy: {
      muscleGroups: HEVY_MUSCLE_GROUPS,
      equipment: ['none', 'barbell', 'dumbbell', 'kettlebell', 'machine', 'plate', 'resistance_band', 'suspension', 'other'],
      typeAliases: { bodyweight_reps: 'bodyweight_weighted', bodyweight_assisted_reps: 'bodyweight_assisted' },
      plannableTypes: [
        'weight_reps', 'reps_only', 'bodyweight_weighted', 'bodyweight_assisted', 'duration', 'short_distance_weight',
        'weight_duration',
      ],
      fallback: {
        shoulders: '@delts_unspecified', lower_back: 'erectors', abdominals: 'abs', quadriceps: 'quads',
        cardio: '@excluded', full_body: '@unattributed', other: '@unattributed',
      },
      equipmentToItem: {
        barbell: 'barbell', dumbbell: 'dumbbells', kettlebell: 'kettlebells', resistance_band: 'resistance_bands',
        suspension: 'suspension_trainer', plate: 'weight_plates', machine: '@machine', none: null, other: null,
      },
      nonTrainingTemplates: ['79EF4E4F'],
      archivedBuiltins: ['4377A52A', '50C613D9', '7757171F', 'F2FCE72D'],
      titleMatch: { normalize: 'NFC', trim: true, caseSensitive: true },
    },
  };
  const muscles = new Map(raw.muscles.map((m) => [m.id, m]));
  const patterns = new Map(raw.patterns.map((p) => [p.id, p]));
  const items = new Map(raw.items.map((i) => [i.id, i]));
  return {
    ...raw,
    muscle: (id) => muscles.get(id) ?? null,
    pattern: (id) => patterns.get(id) ?? null,
    item: (id) => items.get(id) ?? null,
  };
}

const TAXONOMY = makeTaxonomy();
const MUSCLE_IDS = MUSCLE_ROWS.map(([id]) => id);
const MAJORS = MUSCLE_ROWS.filter((row) => row[3] === 'major').map(([id]) => id).sort();
const REGION_IDS = ['chest', 'shoulders', 'back', 'arms', 'trunk', 'hips', 'thighs', 'calves', 'neck'];
const SIDE_IDS = ['push', 'pull', 'knee', 'hip'];

// ---------------------------------------------------------------------------------------------------------------
// Toy database: the entries of taxonomy-and-mapping.md section 6 (muscle lists are test inputs), plus three
// synthetic entries for alias, link and focus cases.

function entry(id, templateId, title, type, movementPattern, primary, secondary, opts = {}) {
  return {
    id,
    name: title,
    status: 'active',
    hevy: templateId
      ? {
        status: 'resolved', templateId, title, type, verifiedAt: '2026-11-20',
        snapshot: { equipment: 'other', primary: 'other', secondary: [] },
        aliases: opts.aliases ?? [], reviewOk: [],
      }
      : { status: 'unresolved', customTitle: title, type, reason: 'synthetic test entry' },
    muscles: { primary, secondary, emphasis: [] },
    movementPattern,
    unilateral: opts.unilateral ?? false,
    liftFamily: null,
    role: 'accessory',
    assistance: [],
    equipment: { class: 'other', requires: [['floor']], loadClass: null },
    setup: 'low',
    skill: 'low',
    stability: 'high',
    fatigue: 'low',
    joints: { shoulder: 0, elbow: 0, wrist: 0, neck: 0, lower_back: 0, hip: 0, knee: 0, ankle: 0 },
  };
}

const ENTRIES = [
  entry('back_squat', 'D04AC939', 'Squat (Barbell)', 'weight_reps', 'squat', ['quads', 'glutes'], ['adductors', 'erectors']),
  entry('bench_press_barbell', '79D0BB3A', 'Bench Press (Barbell)', 'weight_reps', 'push_horizontal', ['chest'], ['triceps', 'front_delts']),
  entry('cable_row_bar', 'F1D60854', 'Seated Cable Row - Bar Grip', 'weight_reps', 'pull_horizontal', ['upper_back', 'lats'], ['biceps', 'rear_delts']),
  entry('lat_pulldown_cable', '6A6C31A5', 'Lat Pulldown (Cable)', 'weight_reps', 'pull_vertical', ['lats'], ['upper_back', 'biceps']),
  entry('rdl_barbell', '2B4B7310', 'Romanian Deadlift (Barbell)', 'weight_reps', 'hinge', ['hamstrings', 'glutes'], ['erectors', 'adductors']),
  entry('lateral_raise_dumbbell', '422B08F1', 'Lateral Raise (Dumbbell)', 'weight_reps', 'shoulder_abduction', ['side_delts'], []),
  entry('seated_leg_curl', '11A123F3', 'Seated Leg Curl (Machine)', 'weight_reps', 'knee_flexion', ['hamstrings'], []),
  entry('standing_calf_raise_machine', 'E05C2C38', 'Standing Calf Raise (Machine)', 'weight_reps', 'plantar_flexion', ['calves'], []),
  entry('overhead_press_dumbbell', '6AC96645', 'Overhead Press (Dumbbell)', 'weight_reps', 'push_vertical', ['front_delts'], ['side_delts', 'triceps']),
  entry('cable_crunch', '23A48484', 'Cable Crunch', 'weight_reps', 'trunk_flexion', ['abs'], []),
  entry('rear_delt_fly_cable', 'C315DC2A', 'Rear Delt Reverse Fly (Cable)', 'weight_reps', 'shoulder_horizontal_abduction', ['rear_delts'], ['upper_back']),
  entry('triceps_rope_pushdown', '94B7239B', 'Triceps Rope Pushdown', 'weight_reps', 'elbow_extension', ['triceps'], []),
  entry('biceps_curl_dumbbell', '37FCC2BB', 'Bicep Curl (Dumbbell)', 'weight_reps', 'elbow_flexion', ['biceps'], ['forearms']),
  entry('leg_press', 'C7973E0E', 'Leg Press (Machine)', 'weight_reps', 'squat', ['quads'], ['glutes', 'adductors']),
  entry('hip_thrust_barbell', 'D57C2EC7', 'Hip Thrust (Barbell)', 'weight_reps', 'bridge', ['glutes'], ['hamstrings']),
  entry('cable_row_v', '0393F233', 'Seated Cable Row - V Grip (Cable)', 'weight_reps', 'pull_horizontal', ['upper_back'], ['lats', 'rear_delts', 'biceps']),
  entry('goblet_squat', '3D0C7C75', 'Goblet Squat', 'weight_reps', 'squat', ['quads', 'glutes'], ['adductors']),
  entry('back_extension_45', '4F5866F8', 'Back Extension (Hyperextension)', 'weight_reps', 'hinge', ['glutes', 'erectors'], ['hamstrings']),
  entry('push_up', '392887AA', 'Push Up', 'reps_only', 'push_horizontal', ['chest'], ['triceps', 'front_delts']),
  entry('chest_supported_row_db', '914F3A96', 'Chest Supported Incline Row (Dumbbell)', 'weight_reps', 'pull_horizontal', ['upper_back'], ['lats', 'rear_delts', 'biceps']),
  entry('plank', 'C6C9B8A0', 'Plank', 'duration', 'trunk_bracing', ['abs'], []),
  entry('face_pull', 'BE640BA0', 'Face Pull', 'weight_reps', 'shoulder_horizontal_abduction', ['rear_delts'], ['upper_back']),
  entry('rdl_dumbbell', '72CFFAD5', 'Romanian Deadlift (Dumbbell)', 'weight_reps', 'hinge', ['hamstrings', 'glutes'], ['erectors']),
  entry('crunch', 'DCF3B31B', 'Crunch', 'reps_only', 'trunk_flexion', ['abs'], []),
  entry('single_leg_calf_raise', '238BA231', 'Single Leg Standing Calf Raise', 'weight_reps', 'plantar_flexion', ['calves'], [], { unilateral: true }),
  entry('box_squat_barbell', '38FC1AB9', 'Box Squat (Barbell)', 'weight_reps', 'squat', ['quads', 'glutes'], ['adductors'], { aliases: ['F2FCE72D'] }),
  entry('shrug_dumbbell', 'A0000001', 'Shrug (Dumbbell)', 'weight_reps', 'scapular_elevation', ['traps'], []),
  entry('reverse_nordic', null, 'Reverse Nordic', 'reps_only', 'knee_extension', ['quads'], []),
];

function makeDb(entries) {
  const byTemplate = new Map();
  for (const e of entries) if (e.hevy.status === 'resolved') byTemplate.set(e.hevy.templateId, e.id);
  return {
    version: '0.0.0-test',
    hash: 'sha256:toy-database',
    taxonomyVersion: '1.0.0',
    entries: new Map(entries.map((e) => [e.id, e])),
    byTemplate,
    slices: [],
  };
}

const DB = makeDb(ENTRIES);

// Synthetic custom template ids (D-010); the built-in ids and metadata are the ones taxonomy-and-mapping.md E5 uses.
const MY_LATERAL_RAISE = 'a1c0ffee-0000-4000-8000-000000000001';
const BENCH_GYM_2 = 'a1c0ffee-0000-4000-8000-000000000002';
const UNKNOWN_TEMPLATE = 'a1c0ffee-0000-4000-8000-00000000dead';
const REV_NORDIC_CUSTOM = 'a1c0ffee-0000-4000-8000-000000000003';
const LEG_THING = 'a1c0ffee-0000-4000-8000-000000000004';
const CHEST_THING = 'a1c0ffee-0000-4000-8000-000000000005';
const SHOULDER_THING = 'a1c0ffee-0000-4000-8000-000000000006';
const ODD_SECONDARIES = 'a1c0ffee-0000-4000-8000-000000000007';
const UNKNOWN_PRIMARY = 'a1c0ffee-0000-4000-8000-000000000008';
const MY_ROW = 'a1c0ffee-0000-4000-8000-000000000009';
const SLED_DRAG = 'a1c0ffee-0000-4000-8000-00000000000a';
const BARBELL_ROW = 'a1c0ffee-0000-4000-8000-00000000000b';

function template(id, title, type, primary, secondary, equipment, isCustom = false) {
  return {
    id, title, type, primary_muscle_group: primary, secondary_muscle_groups: secondary, equipment,
    is_custom: isCustom, thumbnail_url: null,
  };
}

const CATALOG = {
  fetchedAt: '2026-11-20T10:00:00.000Z',
  templates: [
    template('BE89C631', 'Hex Press (Dumbbell)', 'weight_reps', 'chest', ['shoulders', 'triceps'], 'dumbbell'),
    template('A69FF221', 'Arnold Press (Dumbbell)', 'weight_reps', 'shoulders', ['triceps'], 'dumbbell'),
    template('EC02979E', 'Lateral Band Walks', 'reps_only', 'glutes', ['abductors'], 'resistance_band'),
    template('F8A0FCCA', 'Kettlebell Swing', 'weight_reps', 'full_body', [], 'kettlebell'),
    template('9B13BA4B', 'Kettlebell High Pull', 'weight_reps', 'full_body', ['traps'], 'kettlebell'),
    template('243710DE', 'Treadmill', 'distance_duration', 'cardio', [], 'machine'),
    template('79EF4E4F', 'Warm Up', 'duration', 'other', [], 'none'),
    template('C6272009', 'Deadlift (Barbell)', 'weight_reps', 'glutes', ['hamstrings', 'quadriceps', 'lower_back', 'upper_back', 'lats', 'traps'], 'barbell'),
    template('23A48484', 'Cable Crunch', 'weight_reps', 'abdominals', [], 'machine'),
    template('79D0BB3A', 'Bench Press (Barbell)', 'weight_reps', 'chest', ['triceps', 'shoulders'], 'barbell'),
    template(MY_LATERAL_RAISE, 'My Lateral Raise', 'weight_reps', 'shoulders', [], 'dumbbell', true),
    template(BENCH_GYM_2, 'Bench (gym 2)', 'weight_reps', 'chest', [], 'barbell', true),
    template(REV_NORDIC_CUSTOM, 'Rev Nordic (my version)', 'reps_only', 'quadriceps', [], 'none', true),
    template(LEG_THING, 'Leg Thing', 'weight_reps', 'quadriceps', ['lower_back', 'abdominals'], 'machine', true),
    template(CHEST_THING, 'Chest Thing', 'weight_reps', 'chest', ['chest', 'triceps', 'triceps'], 'machine', true),
    template(SHOULDER_THING, 'Shoulder Thing', 'weight_reps', 'shoulders', ['shoulders'], 'machine', true),
    template(ODD_SECONDARIES, 'Odd Secondaries', 'weight_reps', 'biceps', ['cardio', 'full_body', 'other', 'hip_flexors'], 'machine', true),
    template(UNKNOWN_PRIMARY, 'Unknown Primary', 'weight_reps', 'hip_flexors', ['glutes'], 'machine', true),
    template(MY_ROW, 'My Row', 'weight_reps', 'upper_back', [], 'machine', true),
    template(SLED_DRAG, 'Sled Drag (custom)', 'short_distance_weight', 'quadriceps', [], 'other', true),
    template(BARBELL_ROW, 'Bent Over Row (custom)', 'weight_reps', 'upper_back', ['lats', 'biceps'], 'barbell', true),
  ],
};

const NO_LINKS = Object.freeze({ entries: {}, aliases: {}, overrides: {} });

function makeCtx({ links = NO_LINKS, catalog = CATALOG, rules = RULES, db = DB, ...more } = {}) {
  return { db, taxonomy: TAXONOMY, links, catalog, rules, ...more };
}

// ---------------------------------------------------------------------------------------------------------------
// Session builders. Plan sets carry only a type (a prescribed set has no logged reps); history sets carry Hevy's
// logged fields (DESIGN.md 4.9 CountSession).

function planExercise(entryId, sets, warmups = 0, type = 'normal') {
  const e = DB.entries.get(entryId);
  if (!e) throw new Error(`no toy entry ${entryId}`);
  return {
    entryId,
    templateId: e.hevy.templateId,
    sets: [
      ...Array.from({ length: warmups }, () => ({ type: 'warmup' })),
      ...Array.from({ length: sets }, () => ({ type })),
    ],
  };
}

function planSession(id, rows, timesPerWeek) {
  const s = { id, exercises: rows.map(([entryId, sets, warmups]) => planExercise(entryId, sets, warmups ?? 0)) };
  if (timesPerWeek) s.timesPerWeek = timesPerWeek;
  return s;
}

const logSet = (reps, type = 'normal') => ({ type, reps, duration_seconds: null, distance_meters: null });
const logSets = (n, reps = 10, type = 'normal') => Array.from({ length: n }, () => logSet(reps, type));

function logged(templateId, sets, title = null) {
  return { entryId: null, templateId, title, sets };
}

// ---------------------------------------------------------------------------------------------------------------
// Readers for the report (taxonomy-and-mapping.md 4.4) and the Vector (T7/T8 pseudo-code names).

function muscleTable(report, key) {
  return Object.fromEntries(MUSCLE_IDS.map((m) => [m, report.muscles[m]?.[key]]));
}

function scaledTable(values, factor) {
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v * factor]));
}

function groupTable(groups, keys) {
  return Object.fromEntries(keys.map((k) => [k, groups?.[k] ?? 0]));
}

function sidesOf(report) {
  return Object.fromEntries(SIDE_IDS.map((s) => [s, report.sides[s]]));
}

function sumBy(list, key) {
  const out = {};
  for (const item of list ?? []) out[item[key]] = (out[item[key]] ?? 0) + item.sets;
  return out;
}

function nonZero(record) {
  const source = record instanceof Map ? Object.fromEntries(record) : (record ?? {});
  return Object.fromEntries(
    Object.entries(source).filter(([, v]) => v !== 0).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

function directList(v) {
  assert.ok(Array.isArray(v.direct), 'Vector.direct is a list (DESIGN.md 4.9)');
  assert.deepEqual(v.direct, [...v.direct].sort(), 'Vector.direct is sorted (DESIGN.md 4.9)');
  return v.direct;
}

function normPairs(failures) {
  return failures
    .map((f) => ({ pair: [...f.pair].sort(), missing: [...f.missing].sort() }))
    .sort((a, b) => (a.pair.join() < b.pair.join() ? -1 : a.pair.join() > b.pair.join() ? 1 : 0));
}

function missingSlots(result, sessionId) {
  return [...(result.slotsMissing?.[sessionId] ?? [])].sort();
}

function waivedSlots(result, sessionId) {
  assert.ok(result.slotsWaived !== null && typeof result.slotsWaived === 'object', 'fullBodyCheck reports slotsWaived');
  return [...(result.slotsWaived[sessionId] ?? [])].sort();
}

// ---------------------------------------------------------------------------------------------------------------
// Profiles and pools for checkedMuscles and fullBodyCheck.

function baseProfile(overrides = {}) {
  return {
    schema: 'profile/1',
    planName: 'Full Body 3x',
    language: 'en',
    confirmedAt: '2026-11-21',
    experience: { stated: 'beginner', confirmed: 'beginner', returning: false },
    goals: ['mass'],
    schedule: { days: 3, reliable: true },
    sessionCapMin: 45,
    exercisesPerSession: 'auto',
    focus: null,
    injuries: [],
    health: {
      screen: { heartCondition: false, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false },
      flag: false,
      clearance: 'not_needed',
    },
    population: { ageRange: '18_39', ageYears: null },
    conservative: { value: false, reasons: [] },
    planType: 'full_body',
    customSessions: null,
    equipment: {
      location: 'commercial_gym', items: [], confirmed: [], exclude: [], grids: {}, dumbbellConvention: 'per_dumbbell',
      gymChanged: false,
    },
    units: { weight: 'kg', perEntry: {} },
    bodyweight: { kg: null, source: null, date: null },
    preferences: { loved: [], disliked: [], mustInclude: [], mustExclude: [], notes: '' },
    warmupSets: false,
    supersets: 'if_needed',
    optOuts: [],
    excludedMuscles: [],
    knownLifts: [],
    lifestyle: { sleepStress: null, physicalJob: null, cardio: null },
    anythingElse: '',
    acceptedDecisions: [],
    overrides: { ban: [], pin: [], setsDelta: [], forcePair: [], forbidPair: [] },
    consents: { customExercises: [] },
    ...overrides,
  };
}

function basePool(excused = []) {
  return {
    pool: ENTRIES.filter((e) => e.hevy.status === 'resolved' && !e.muscles.primary.some((m) => excused.includes(m))),
    removed: [],
    restrictedSides: [],
    emptySides: [],
    excused,
  };
}

function poolAfter(removals, restrictedSides = []) {
  const removedIds = Object.keys(removals).sort();
  return {
    pool: ENTRIES.filter((e) => e.hevy.status === 'resolved' && !removedIds.includes(e.id)),
    removed: removedIds.map((entryId) => ({ entryId, reason: removals[entryId] })),
    restrictedSides,
    emptySides: [],
    excused: [],
  };
}

function fullBodyCtx({ checked = MAJORS, profile = baseProfile(), pool = basePool(), links = NO_LINKS } = {}) {
  return { ...makeCtx({ links }), checked, checkedMuscles: checked, profile, pool };
}

// ---------------------------------------------------------------------------------------------------------------
// The worked examples' sessions.

const E1_A = [['back_squat', 3, 1], ['bench_press_barbell', 3], ['cable_row_bar', 3], ['lateral_raise_dumbbell', 3], ['seated_leg_curl', 2], ['cable_crunch', 2]];
const E1_B = [['rdl_barbell', 3], ['overhead_press_dumbbell', 3], ['lat_pulldown_cable', 3], ['leg_press', 3], ['rear_delt_fly_cable', 3], ['standing_calf_raise_machine', 3], ['biceps_curl_dumbbell', 2], ['triceps_rope_pushdown', 2]];

const E4_A = [['back_squat', 3], ['rdl_barbell', 3], ['bench_press_barbell', 3], ['lat_pulldown_cable', 3], ['lateral_raise_dumbbell', 2]];
const E4_B = [['leg_press', 3], ['hip_thrust_barbell', 3], ['overhead_press_dumbbell', 3], ['cable_row_v', 3], ['standing_calf_raise_machine', 3]];
const E4_C = [['goblet_squat', 3], ['back_extension_45', 3], ['push_up', 3], ['chest_supported_row_db', 3], ['plank', 2], ['face_pull', 2]];
const E4_FIX_A = [...E4_A, ['crunch', 2]];
const E4_FIX_B = [...E4_B, ['plank', 2]];
const E4_FIX_C = [['goblet_squat', 3], ['back_extension_45', 3], ['push_up', 3], ['chest_supported_row_db', 3], ['single_leg_calf_raise', 2], ['face_pull', 2]];

const e1Sessions = () => [planSession('A', E1_A), planSession('B', E1_B)];
const e4Sessions = () => [planSession('A', E4_A), planSession('B', E4_B), planSession('C', E4_C)];
const e4FixSessions = () => [planSession('A', E4_FIX_A), planSession('B', E4_FIX_B), planSession('C', E4_FIX_C)];

const E1_WEEKLY = {
  chest: 3, front_delts: 4.5, side_delts: 4.5, rear_delts: 4.5, lats: 6, upper_back: 6, traps: 0, biceps: 5,
  triceps: 5, forearms: 1, abs: 2, erectors: 3, glutes: 7.5, abductors: 0, adductors: 4.5, quads: 6, hamstrings: 5,
  calves: 3, neck: 0,
};
const E1_DIRECT = {
  chest: 3, front_delts: 3, side_delts: 3, rear_delts: 3, lats: 6, upper_back: 3, traps: 0, biceps: 2, triceps: 2,
  forearms: 0, abs: 2, erectors: 0, glutes: 6, abductors: 0, adductors: 0, quads: 6, hamstrings: 5, calves: 3, neck: 0,
};
const E1_TRAINED = {
  chest: 1, front_delts: 2, side_delts: 2, rear_delts: 2, lats: 2, upper_back: 2, traps: 0, biceps: 2, triceps: 2,
  forearms: 1, abs: 1, erectors: 2, glutes: 2, abductors: 0, adductors: 2, quads: 2, hamstrings: 2, calves: 1, neck: 0,
};
const E1_PER_SESSION = {
  A: {
    chest: 3, front_delts: 1.5, side_delts: 3, rear_delts: 1.5, lats: 3, upper_back: 3, traps: 0, biceps: 1.5,
    triceps: 1.5, forearms: 0, abs: 2, erectors: 1.5, glutes: 3, abductors: 0, adductors: 1.5, quads: 3, hamstrings: 2,
    calves: 0, neck: 0,
  },
  B: {
    chest: 0, front_delts: 3, side_delts: 1.5, rear_delts: 3, lats: 3, upper_back: 3, traps: 0, biceps: 3.5,
    triceps: 3.5, forearms: 1, abs: 0, erectors: 1.5, glutes: 4.5, abductors: 0, adductors: 3, quads: 3, hamstrings: 3,
    calves: 3, neck: 0,
  },
};
const E4_FIX_WEEKLY = {
  chest: 6, front_delts: 6, side_delts: 3.5, rear_delts: 5, lats: 6, upper_back: 8.5, traps: 0, biceps: 4.5,
  triceps: 4.5, forearms: 0, abs: 4, erectors: 6, glutes: 16.5, abductors: 0, adductors: 6, quads: 9, hamstrings: 6,
  calves: 5, neck: 0,
};
const E4_FIX_TRAINED = {
  chest: 2, front_delts: 3, side_delts: 2, rear_delts: 2, lats: 3, upper_back: 3, traps: 0, biceps: 3, triceps: 3,
  forearms: 0, abs: 2, erectors: 2, glutes: 3, abductors: 0, adductors: 3, quads: 3, hamstrings: 3, calves: 2, neck: 0,
};

// ---------------------------------------------------------------------------------------------------------------

test('the rules fixture holds the section 6b defaults these expectations rest on', () => {
  assert.deepEqual(RULES.get('volume.credit'), { direct: 1, indirect: 0.5 });
  assert.deepEqual(RULES.get('volume.setWeight'), { warmup: 0, normal: 1, failure: 1, dropset: 1 });
  assert.equal(RULES.get('volume.trainedMin'), 1);
  assert.equal(RULES.get('volume.neglectedDirectMin'), 2);
  assert.equal(RULES.get('frequency.minSessions'), 2);
  assert.equal(RULES.get('balance.slack'), 2);
  assert.deepEqual(RULES.get('balance.ratios'), {
    pushOverPull: [5, 4], pullOverPush: [2, 1], kneeOverHip: [5, 4], hipOverKnee: [2, 1],
  });
  assert.equal(RULES.get('balance.waiver'), true);
  assert.equal(RULES.get('fullBody.minExercises'), 4);
});

describe('vectorFor: contribution vectors (taxonomy T7)', () => {
  test('a database entry credits its primaries at 1 (direct) and its secondaries at 0.5, side and slot from its pattern', () => {
    const v = vectorFor({ entryId: 'bench_press_barbell', templateId: '79D0BB3A' }, makeCtx());
    assert.deepEqual(nonZero(v.w), { chest: 1, front_delts: 0.5, triceps: 0.5 });
    assert.deepEqual(directList(v), ['chest']);
    assert.equal(v.side, 'push');
    assert.equal(v.slot, 'upper_push');
    assert.equal(v.source, 'database');
    assert.equal(v.entryId, 'bench_press_barbell');
    assert.equal(v.pattern, 'push_horizontal');
    assert.deepEqual(nonZero(v.bucket), {});
  });

  test('direct lists every primary, sorted: back_squat (quads, glutes) gives [glutes, quads]', () => {
    const v = vectorFor({ templateId: 'D04AC939' }, makeCtx());
    assert.deepEqual(directList(v), ['glutes', 'quads']);
    assert.equal(v.entryId, 'back_squat');
    assert.equal(v.pattern, 'squat');
  });

  test('the Warm Up carrier and a cardio template are excluded with their reason; a template nothing knows is unattributed', () => {
    const ctx = makeCtx();
    const warmUp = vectorFor({ templateId: '79EF4E4F' }, ctx);
    assert.equal(warmUp.source, 'excluded');
    assert.match(warmUp.reason, /non[-_ ]?training/);
    const treadmill = vectorFor({ templateId: '243710DE' }, ctx);
    assert.equal(treadmill.source, 'excluded');
    assert.match(treadmill.reason, /cardio/);
    const unknown = vectorFor({ templateId: UNKNOWN_TEMPLATE }, ctx);
    assert.equal(unknown.source, 'unattributed');
    for (const v of [warmUp, treadmill, unknown]) {
      assert.deepEqual(nonZero(v.w), {});
      assert.deepEqual(directList(v), []);
      assert.equal(v.side, 'none');
      assert.equal(v.slot ?? null, null);
    }
  });

  test('without a catalog there is no Hevy metadata: a template outside the database and the links is unattributed', () => {
    const { catalog: _catalog, ...noCatalog } = makeCtx();
    const hexPress = vectorFor({ templateId: 'BE89C631' }, noCatalog);
    assert.equal(hexPress.source, 'unattributed');
    assert.deepEqual(nonZero(hexPress.w), {});
    assert.equal(vectorFor({ templateId: '79EF4E4F' }, noCatalog).source, 'excluded');
    assert.deepEqual(nonZero(vectorFor({ templateId: '79D0BB3A' }, noCatalog).w), { chest: 1, front_delts: 0.5, triceps: 0.5 });
  });

  test('without a resolution the stored data are read in T4 order: an entry\'s own template before links.entries', () => {
    const links = { entries: { reverse_nordic: '79D0BB3A' }, aliases: {}, overrides: {} };
    const v = vectorFor({ templateId: '79D0BB3A' }, makeCtx({ links }));
    assert.equal(v.entryId, 'bench_press_barbell');
    assert.deepEqual(nonZero(v.w), { chest: 1, front_delts: 0.5, triceps: 0.5 });
  });

  test('links.entries before an entry\'s archived hevy.aliases, and those before the user\'s links.aliases', () => {
    const userLink = { entries: { reverse_nordic: 'F2FCE72D' }, aliases: {}, overrides: {} };
    const linked = vectorFor({ templateId: 'F2FCE72D' }, makeCtx({ links: userLink }));
    assert.equal(linked.entryId, 'reverse_nordic');
    assert.deepEqual(nonZero(linked.w), { quads: 1 });
    const userAlias = { entries: {}, aliases: { F2FCE72D: 'leg_press' }, overrides: {} };
    const aliased = vectorFor({ templateId: 'F2FCE72D' }, makeCtx({ links: userAlias }));
    assert.equal(aliased.entryId, 'box_squat_barbell');
    assert.deepEqual(nonZero(aliased.w), { adductors: 0.5, glutes: 1, quads: 1 });
  });

  test('a user alias never takes a template a user link holds', () => {
    const links = { entries: { reverse_nordic: REV_NORDIC_CUSTOM }, aliases: { [REV_NORDIC_CUSTOM]: 'leg_press' }, overrides: {} };
    const v = vectorFor({ templateId: REV_NORDIC_CUSTOM }, makeCtx({ links }));
    assert.equal(v.entryId, 'reverse_nordic');
    assert.deepEqual(nonZero(v.w), { quads: 1 });
  });

  test('a template id resolves to its database entry when entryId is absent or null', () => {
    const ctx = makeCtx();
    const byEntry = vectorFor({ entryId: 'rdl_barbell', templateId: '2B4B7310' }, ctx);
    assert.deepEqual(vectorFor({ templateId: '2B4B7310' }, ctx), byEntry);
    assert.deepEqual(vectorFor({ entryId: null, templateId: '2B4B7310' }, ctx), byEntry);
    assert.deepEqual(nonZero(byEntry.w), { adductors: 0.5, erectors: 0.5, glutes: 1, hamstrings: 1 });
    assert.equal(byEntry.side, 'hip');
    assert.equal(byEntry.slot, 'hip_dominant');
  });

  test('entryId wins over the template id', () => {
    const v = vectorFor({ entryId: 'lat_pulldown_cable', templateId: '79D0BB3A' }, makeCtx());
    assert.deepEqual(nonZero(v.w), { biceps: 0.5, lats: 1, upper_back: 0.5 });
    assert.equal(v.side, 'pull');
    assert.equal(v.slot, 'upper_pull');
  });

  test('the database entry wins over the Hevy metadata of the same template', () => {
    const v = vectorFor({ entryId: null, templateId: '79D0BB3A' }, makeCtx());
    assert.deepEqual(nonZero(v.w), { chest: 1, front_delts: 0.5, triceps: 0.5 });
    assert.deepEqual(nonZero(v.bucket), {});
    assert.equal(v.source, 'database');
  });

  test('a muscle in both lists of an entry counts once, as primary [GEN 2.0; DESIGN 8.2]', () => {
    const overlap = entry('overlap_row', 'A0000002', 'Overlap Row', 'weight_reps', 'pull_horizontal', ['upper_back'], ['upper_back', 'biceps']);
    const ctx = makeCtx({ db: makeDb([...ENTRIES, overlap]) });
    const v = vectorFor({ entryId: 'overlap_row', templateId: 'A0000002' }, ctx);
    assert.deepEqual(nonZero(v.w), { biceps: 0.5, upper_back: 1 });
    assert.deepEqual(directList(v), ['upper_back']);
    const r = countWeek([{
      id: 'A',
      exercises: [{ entryId: 'overlap_row', templateId: 'A0000002', sets: [{ type: 'normal' }, { type: 'normal' }, { type: 'normal' }] }],
    }], 'plan', ctx);
    assert.equal(r.muscles.upper_back.scaled, 3);
    assert.equal(r.muscles.biceps.scaled, 1.5);
  });

  test('an isolation pattern keeps its balance side and fills no slot (leg curl: hip side)', () => {
    const v = vectorFor({ entryId: 'seated_leg_curl', templateId: '11A123F3' }, makeCtx());
    assert.deepEqual(nonZero(v.w), { hamstrings: 1 });
    assert.equal(v.side, 'hip');
    assert.equal(v.slot ?? null, null);
  });

  test('a neutral pattern has no balance side (lateral raise): side "none"', () => {
    const v = vectorFor({ entryId: 'lateral_raise_dumbbell', templateId: '422B08F1' }, makeCtx());
    assert.deepEqual(nonZero(v.w), { side_delts: 1 });
    assert.equal(v.side, 'none');
    assert.equal(v.slot ?? null, null);
  });

  test('a user alias makes a custom template count as the entry', () => {
    const links = { entries: {}, aliases: { [BENCH_GYM_2]: 'bench_press_barbell' }, overrides: {} };
    const v = vectorFor({ templateId: BENCH_GYM_2 }, makeCtx({ links }));
    assert.deepEqual(nonZero(v.w), { chest: 1, front_delts: 0.5, triceps: 0.5 });
    assert.equal(v.side, 'push');
    assert.equal(v.slot, 'upper_push');
    assert.equal(v.source, 'database');
  });

  test('a user alias never takes a template a database entry holds', () => {
    const links = { entries: {}, aliases: { '79D0BB3A': 'lat_pulldown_cable' }, overrides: {} };
    const v = vectorFor({ templateId: '79D0BB3A' }, makeCtx({ links }));
    assert.deepEqual(nonZero(v.w), { chest: 1, front_delts: 0.5, triceps: 0.5 });
  });

  test('a database alias (an archived built-in) counts as the entry that lists it', () => {
    const v = vectorFor({ templateId: 'F2FCE72D' }, makeCtx());
    assert.deepEqual(nonZero(v.w), { adductors: 0.5, glutes: 1, quads: 1 });
    assert.equal(v.side, 'knee');
    assert.equal(v.slot, 'knee_dominant');
  });

  test('a custom template linked to an unresolved entry counts as that entry', () => {
    const links = { entries: { reverse_nordic: REV_NORDIC_CUSTOM }, aliases: {}, overrides: {} };
    const v = vectorFor({ templateId: REV_NORDIC_CUSTOM }, makeCtx({ links }));
    assert.deepEqual(nonZero(v.w), { quads: 1 });
    assert.equal(v.side, 'knee');
    assert.equal(v.source, 'database');
  });

  test('a confirmed override gives the credits, side and slot of its anatomy and pattern', () => {
    const links = {
      entries: {}, aliases: {},
      overrides: { [MY_ROW]: { primary: ['upper_back'], secondary: ['rear_delts', 'biceps'], pattern: 'pull_horizontal', confirmedAt: '2026-11-21' } },
    };
    const v = vectorFor({ templateId: MY_ROW }, makeCtx({ links }));
    assert.deepEqual(nonZero(v.w), { biceps: 0.5, rear_delts: 0.5, upper_back: 1 });
    assert.deepEqual(directList(v), ['upper_back']);
    assert.equal(v.side, 'pull');
    assert.equal(v.slot, 'upper_pull');
    assert.equal(v.source, 'override');
    assert.equal(v.pattern, 'pull_horizontal');
    assert.equal(v.entryId ?? null, null);
  });

  test('an override does not replace a database entry (it replaces only the fallback)', () => {
    const links = {
      entries: {}, aliases: {},
      overrides: { '79D0BB3A': { primary: ['side_delts'], secondary: [], pattern: 'shoulder_abduction', confirmedAt: '2026-11-21' } },
    };
    const v = vectorFor({ templateId: '79D0BB3A' }, makeCtx({ links }));
    assert.deepEqual(nonZero(v.w), { chest: 1, front_delts: 0.5, triceps: 0.5 });
    assert.equal(v.source, 'database');
  });

  test('Hevy fallback: primary group at 1 (direct), secondaries at 0.5, shoulders to delts_unspecified, no side or slot', () => {
    const v = vectorFor({ templateId: 'BE89C631' }, makeCtx());
    assert.deepEqual(nonZero(v.w), { chest: 1, triceps: 0.5 });
    assert.deepEqual(nonZero(v.bucket), { delts_unspecified: 0.5 });
    assert.deepEqual(directList(v), ['chest']);
    assert.equal(v.side, 'none');
    assert.equal(v.slot ?? null, null);
    assert.equal(v.pattern ?? null, null);
    assert.equal(v.source, 'hevy_fallback');
  });

  test('Hevy fallback: a shoulders primary goes to delts_unspecified at 1 and never to a delt head', () => {
    const v = vectorFor({ templateId: 'A69FF221' }, makeCtx());
    assert.deepEqual(nonZero(v.w), { triceps: 0.5 });
    assert.deepEqual(nonZero(v.bucket), { delts_unspecified: 1 });
    assert.deepEqual(directList(v), []);
  });

  test('Hevy fallback maps lower_back to erectors, abdominals to abs and quadriceps to quads', () => {
    const v = vectorFor({ templateId: LEG_THING }, makeCtx());
    assert.deepEqual(nonZero(v.w), { abs: 0.5, erectors: 0.5, quads: 1 });
    assert.deepEqual(directList(v), ['quads']);
  });

  test('Hevy fallback: a group listed twice keeps the larger credit, never the sum', () => {
    const ctx = makeCtx();
    assert.deepEqual(nonZero(vectorFor({ templateId: CHEST_THING }, ctx).w), { chest: 1, triceps: 0.5 });
    const shoulders = vectorFor({ templateId: SHOULDER_THING }, ctx);
    assert.deepEqual(nonZero(shoulders.w), {});
    assert.deepEqual(nonZero(shoulders.bucket), { delts_unspecified: 1 });
  });

  test('Hevy fallback ignores cardio, full_body, other and unknown secondaries', () => {
    const v = vectorFor({ templateId: ODD_SECONDARIES }, makeCtx());
    assert.deepEqual(nonZero(v.w), { biceps: 1 });
    assert.deepEqual(nonZero(v.bucket), {});
  });

  test('Hevy fallback: a full_body or unknown primary puts the whole set count in unattributed; secondaries still credit', () => {
    const ctx = makeCtx();
    const highPull = vectorFor({ templateId: '9B13BA4B' }, ctx);
    assert.deepEqual(nonZero(highPull.w), { traps: 0.5 });
    assert.deepEqual(nonZero(highPull.bucket), { unattributed: 1 });
    assert.deepEqual(directList(highPull), []);
    const unknownPrimary = vectorFor({ templateId: UNKNOWN_PRIMARY }, ctx);
    assert.deepEqual(nonZero(unknownPrimary.w), { glutes: 0.5 });
    assert.deepEqual(nonZero(unknownPrimary.bucket), { unattributed: 1 });
  });

  test('vectorFor is deterministic and leaves its inputs unchanged', () => {
    const ctx = makeCtx();
    const x = { entryId: null, templateId: 'C6272009' };
    const before = structuredClone(x);
    const catalogBefore = structuredClone(CATALOG);
    assert.deepEqual(vectorFor(x, ctx), vectorFor(x, ctx));
    assert.deepEqual(x, before);
    assert.deepEqual(CATALOG, catalogBefore);
  });
});

describe("vectorFor and countWeek with the run's resolution: its templateToEntry alone maps a template (T4, T7)", () => {
  // A live built-in id that T4 step 3 found by exact title for back_squat, whose stored id the catalog lost.
  const TITLE_RESOLVED = 'B5D2F1A0';
  const resolutionCtx = (templateToEntry, opts = {}) => makeCtx({
    ...opts,
    resolution: { taxonomyVersion: '1.0.0', dbVersion: DB.version, catalogFetchedAt: CATALOG.fetchedAt, entries: {}, templateToEntry },
  });
  const MY_ROW_OVERRIDE = { primary: ['upper_back'], secondary: ['rear_delts', 'biceps'], pattern: 'pull_horizontal', confirmedAt: '2026-11-21' };

  test('a title-resolved template counts as its entry; without the resolution nothing knows it', () => {
    const v = vectorFor({ templateId: TITLE_RESOLVED }, resolutionCtx({ [TITLE_RESOLVED]: 'back_squat' }));
    assert.equal(v.source, 'database');
    assert.equal(v.entryId, 'back_squat');
    assert.deepEqual(nonZero(v.w), { adductors: 0.5, erectors: 0.5, glutes: 1, quads: 1 });
    assert.equal(v.side, 'knee');
    assert.equal(v.slot, 'knee_dominant');
    assert.equal(vectorFor({ templateId: TITLE_RESOLVED }, makeCtx()).source, 'unattributed');
  });

  test('no stored mapping is read beside it: an entry\'s own template, an archived alias or a user alias it lacks maps to no entry', () => {
    const bench = vectorFor({ templateId: '79D0BB3A' }, resolutionCtx({}));
    assert.equal(bench.source, 'hevy_fallback');
    assert.deepEqual(nonZero(bench.w), { chest: 1, triceps: 0.5 });
    assert.deepEqual(nonZero(bench.bucket), { delts_unspecified: 0.5 });
    assert.equal(vectorFor({ templateId: 'F2FCE72D' }, resolutionCtx({})).source, 'unattributed');
    const links = { entries: {}, aliases: { [BENCH_GYM_2]: 'bench_press_barbell' }, overrides: {} };
    const aliasDropped = vectorFor({ templateId: BENCH_GYM_2 }, resolutionCtx({}, { links }));
    assert.equal(aliasDropped.source, 'hevy_fallback');
    assert.deepEqual(nonZero(aliasDropped.w), { chest: 1 });
    const aliasCarried = vectorFor({ templateId: BENCH_GYM_2 }, resolutionCtx({ [BENCH_GYM_2]: 'bench_press_barbell' }, { links }));
    assert.equal(aliasCarried.entryId, 'bench_press_barbell');
    assert.deepEqual(nonZero(aliasCarried.w), { chest: 1, front_delts: 0.5, triceps: 0.5 });
  });

  test('an entryId still wins over the template, and a confirmed override still counts a template it does not map', () => {
    const links = { entries: {}, aliases: {}, overrides: { [MY_ROW]: MY_ROW_OVERRIDE } };
    const ctx = resolutionCtx({ [TITLE_RESOLVED]: 'back_squat' }, { links });
    const named = vectorFor({ entryId: 'lat_pulldown_cable', templateId: TITLE_RESOLVED }, ctx);
    assert.equal(named.entryId, 'lat_pulldown_cable');
    assert.deepEqual(nonZero(named.w), { biceps: 0.5, lats: 1, upper_back: 0.5 });
    const override = vectorFor({ templateId: MY_ROW }, ctx);
    assert.equal(override.source, 'override');
    assert.deepEqual(nonZero(override.w), { biceps: 0.5, rear_delts: 0.5, upper_back: 1 });
  });

  test('countWeek counts through it: history under the title-resolved id is back_squat, not unattributed', () => {
    const workouts = [{ id: 'w1', exercises: [logged(TITLE_RESOLVED, logSets(3, 5))] }];
    const r = countWeek(workouts, 'history', resolutionCtx({ [TITLE_RESOLVED]: 'back_squat' }));
    assert.deepEqual(nonZero(muscleTable(r, 'scaled')), { adductors: 1.5, erectors: 1.5, glutes: 3, quads: 3 });
    assert.deepEqual(nonZero(muscleTable(r, 'direct')), { glutes: 3, quads: 3 });
    assert.deepEqual(sidesOf(r), { push: 0, pull: 0, knee: 3, hip: 0 });
    assert.deepEqual(r.unattributed, []);
    assert.equal(r.buckets.unattributed ?? 0, 0);
    const without = countWeek(workouts, 'history', makeCtx());
    assert.deepEqual(nonZero(muscleTable(without, 'scaled')), {});
    assert.equal(without.buckets.unattributed, 3);
  });

  test('INPUT_INVALID: a resolution mapping a template to an entry the database lacks, or one without templateToEntry', () => {
    const lacking = resolutionCtx({ [TITLE_RESOLVED]: 'front_squat_barbell' });
    assert.throws(() => vectorFor({ templateId: TITLE_RESOLVED }, lacking), INPUT_INVALID);
    assert.throws(() => countWeek([{ id: 'w1', exercises: [logged(TITLE_RESOLVED, logSets(3))] }], 'history', lacking), INPUT_INVALID);
    for (const resolution of [{}, { entries: {} }, { templateToEntry: null }]) {
      const ctx = makeCtx({ resolution });
      const label = JSON.stringify(resolution);
      assert.throws(() => vectorFor({ templateId: '79D0BB3A' }, ctx), INPUT_INVALID, label);
      assert.throws(() => countWeek([{ id: 'w1', exercises: [logged('79D0BB3A', logSets(3))] }], 'history', ctx), INPUT_INVALID, label);
    }
  });
});

// Control drills (DESIGN.md 6a hardSets, 8.2, 4.9 vectorFor; 8.1 change 126; 16.4 #31): an entry with hardSets false
// credits no muscle, so the hard sets, "trained", the balance sides and the neglected-area minimum never count it,
// while its sets still count for time and the exercise count. The bird dog and dead bug copy the shipped entries'
// muscles, pattern, side and Hevy template; the push drill is synthetic, on a sided pattern.
describe('control drills: an entry with hardSets false credits no muscle (DESIGN.md 4.9, 8.2)', () => {
  const drill = (e) => ({ ...e, hardSets: false });
  const BIRD_DOG = drill(entry('bird_dog', 'BD0AD077', 'Bird Dog', 'reps_only', 'trunk_bracing', ['abs'], ['glutes'], { unilateral: true }));
  const DEAD_BUG = drill(entry('dead_bug', 'D8911FC4', 'Dead Bug', 'reps_only', 'trunk_bracing', ['abs'], [], { unilateral: true }));
  const PUSH_DRILL = drill(entry('push_drill', null, 'Push Drill', 'reps_only', 'push_horizontal', ['chest'], ['triceps', 'front_delts']));
  const PUSH_DRILL_TEMPLATE = 'a1c0ffee-0000-4000-8000-0000000000d1';
  const MY_BIRD_DOG = 'a1c0ffee-0000-4000-8000-0000000000d2';
  const DRILL_DB = makeDb([...ENTRIES, BIRD_DOG, DEAD_BUG, PUSH_DRILL]);
  const drillCtx = (more = {}) => makeCtx({ db: DRILL_DB, ...more });
  const sets = (n) => Array.from({ length: n }, () => ({ type: 'normal' }));
  const row = (entryId, n) => ({
    entryId,
    templateId: DRILL_DB.entries.get(entryId).hevy.templateId ?? PUSH_DRILL_TEMPLATE,
    sets: sets(n),
  });

  test('vectorFor: the bird dog gives every muscle credit 0 and no direct muscle; it stays its database entry and pattern', () => {
    const before = structuredClone(BIRD_DOG);
    const v = vectorFor({ entryId: 'bird_dog', templateId: 'BD0AD077' }, drillCtx());
    assert.deepEqual(nonZero(v.w), {});
    assert.deepEqual(directList(v), []);
    assert.deepEqual(nonZero(v.bucket), {});
    assert.equal(v.source, 'database');
    assert.equal(v.entryId, 'bird_dog');
    assert.equal(v.pattern, 'trunk_bracing');
    assert.equal(v.side, 'none');
    assert.deepEqual(vectorFor({ templateId: 'BD0AD077' }, drillCtx()), v, 'its template alone resolves to the same vector');
    assert.deepEqual(BIRD_DOG, before);
  });

  test('a drill on a sided pattern counts on no balance side (8.2: the balance sides never count it)', () => {
    const v = vectorFor({ entryId: 'push_drill', templateId: PUSH_DRILL_TEMPLATE }, drillCtx());
    assert.deepEqual(nonZero(v.w), {});
    assert.deepEqual(directList(v), []);
    assert.equal(v.side, 'none');
    assert.equal(v.pattern, 'push_horizontal');
  });

  test('hardSets true, written out, is the default: the cable crunch gives the same vector with or without the field', () => {
    const flagged = makeDb(ENTRIES.map((e) => (e.id === 'cable_crunch' ? { ...e, hardSets: true } : e)));
    const withField = vectorFor({ entryId: 'cable_crunch', templateId: '23A48484' }, makeCtx({ db: flagged }));
    const without = vectorFor({ entryId: 'cable_crunch', templateId: '23A48484' }, makeCtx());
    assert.deepEqual(withField, without);
    assert.deepEqual(nonZero(without.w), { abs: 1 });
    assert.deepEqual(directList(without), ['abs']);
  });

  test('plan: cable crunch 2 + bird dog 3 + dead bug 2 -> abs 2 (direct 2, trunk direct 2), glutes 0, 3 exercises', () => {
    const r = countWeek([{ id: 'A', exercises: [row('cable_crunch', 2), row('bird_dog', 3), row('dead_bug', 2)] }], 'plan', drillCtx());
    assert.deepEqual(nonZero(muscleTable(r, 'scaled')), { abs: 2 });
    assert.deepEqual(nonZero(muscleTable(r, 'direct')), { abs: 2 });
    assert.deepEqual(r.muscles.abs.source, { database: 2, override: 0, hevy_fallback: 0 });
    assert.equal(halfSets(r, 'abs'), 4);
    assert.equal(halfSets(r, 'abs', 'A'), 4);
    assert.deepEqual(nonZero(r.directByGroup), { trunk: 2 });
    assert.deepEqual(nonZero(r.byRegion), { trunk: 2 });
    assert.deepEqual(nonZero(r.byHevyGroup), { abdominals: 2 });
    assert.deepEqual(nonZero(r.buckets), {});
    assert.equal(r.sessions[0].exercises, 3);
    assert.equal(r.muscles.abs.sessionsTrained, 1);
  });

  test('"trained" (D-018): a session holding only drills trains no muscle and still counts its exercises', () => {
    const r = countWeek([{ id: 'A', exercises: [row('bird_dog', 3), row('dead_bug', 3)] }], 'plan', drillCtx());
    assert.deepEqual(nonZero(muscleTable(r, 'scaled')), {});
    assert.deepEqual(nonZero(muscleTable(r, 'sessionsTrained')), {});
    assert.deepEqual(nonZero(r.sessions[0].muscles), {});
    assert.deepEqual(nonZero(r.directByGroup), {});
    assert.equal(r.sessions[0].exercises, 2);
  });

  test('history: a logged bird dog credits nothing, by its template or through the run\'s resolution, and is not unattributed', () => {
    const workout = (templateId) => ({ id: 'w1', exercises: [logged(templateId, logSets(3, 10)), logged('422B08F1', logSets(2, 12))] });
    const stored = countWeek([workout('BD0AD077')], 'history', drillCtx());
    const resolved = countWeek([workout(MY_BIRD_DOG)], 'history', drillCtx({
      resolution: { templateToEntry: { [MY_BIRD_DOG]: 'bird_dog', '422B08F1': 'lateral_raise_dumbbell' } },
    }));
    for (const [label, r] of [['stored', stored], ['resolved', resolved]]) {
      assert.deepEqual(nonZero(muscleTable(r, 'scaled')), { side_delts: 2 }, label);
      assert.deepEqual(nonZero(r.directByGroup), {}, label);
      assert.deepEqual(r.unattributed, [], label);
      assert.equal(r.buckets.unattributed, 0, label);
      assert.equal(r.sessions[0].exercises, 2, label);
    }
  });

  test('balance: bench 2 + push drill 4 against no pulling is push 2, pull 0, which passes (counted, push 6 would fail)', () => {
    const r = countWeek([{ id: 'A', exercises: [row('bench_press_barbell', 2), row('push_drill', 4)] }], 'plan', drillCtx());
    assert.deepEqual(sidesOf(r), { push: 2, pull: 0, knee: 0, hip: 0 });
    assert.equal(r.balance.pushPull, 'pass');
    assert.equal(balanceCheck({ push: 6, pull: 0 }, 'pushPull', { rules: RULES, D: 1, restrictedSides: [] }), 'fail');
  });

  test('the exercise count still counts a drill: three lifts and a bird dog make four, so countBelowFour is false', () => {
    const lifts = [row('back_squat', 3), row('bench_press_barbell', 3), row('cable_row_bar', 3)];
    const withDrill = [{ id: 'A', exercises: [...lifts, row('bird_dog', 3)] }];
    const withoutDrill = [{ id: 'A', exercises: lifts }];
    const ctx = { rules: RULES, taxonomy: TAXONOMY, db: DRILL_DB, checked: [] };
    assert.equal(fullBodyCheck(countWeek(withDrill, 'plan', drillCtx()), null, ctx).countBelowFour, false);
    assert.equal(fullBodyCheck(countWeek(withoutDrill, 'plan', drillCtx()), null, ctx).countBelowFour, true);
  });

  test('INPUT_INVALID: a drill naming a muscle the taxonomy lacks is still rejected', () => {
    const bad = drill(entry('bad_drill', 'A0000003', 'Bad Drill', 'reps_only', 'trunk_bracing', ['abs', 'hip_flexors'], []));
    const ctx = makeCtx({ db: makeDb([...ENTRIES, bad]) });
    assert.throws(() => vectorFor({ entryId: 'bad_drill', templateId: 'A0000003' }, ctx), INPUT_INVALID);
  });
});

describe('countWeek: E1, a two-session plan week (taxonomy T8)', () => {
  const report = () => countWeek(e1Sessions(), 'plan', makeCtx());

  test('basis, D and taxonomy version', () => {
    const r = report();
    assert.equal(r.basis, 'plan');
    assert.equal(r.D, 1);
    assert.equal(r.taxonomyVersion, '1.0.0');
  });

  test('weekly fractional sets for all 19 fine muscles (scaled equals weekly with D = 1)', () => {
    const r = report();
    assert.deepEqual(muscleTable(r, 'weekly'), E1_WEEKLY);
    assert.deepEqual(muscleTable(r, 'scaled'), E1_WEEKLY);
  });

  test('direct sets per muscle', () => {
    assert.deepEqual(muscleTable(report(), 'direct'), E1_DIRECT);
  });

  test('sessions trained per muscle (1.0 fractional set or more in a session, indirect included; D-018)', () => {
    assert.deepEqual(muscleTable(report(), 'sessionsTrained'), E1_TRAINED);
  });

  test('every muscle carries its taxonomy role', () => {
    const r = report();
    for (const [id, , , role] of MUSCLE_ROWS) assert.equal(r.muscles[id].role, role, id);
  });

  test('region roll-ups take the largest credit per set: shoulders 12, back 7.5, never the sum of heads', () => {
    assert.deepEqual(groupTable(report().byRegion, REGION_IDS), {
      chest: 3, shoulders: 12, back: 7.5, arms: 10, trunk: 5, hips: 7.5, thighs: 11, calves: 3, neck: 0,
    });
  });

  test('Hevy-group roll-ups: shoulders 12; one-muscle groups equal their muscle', () => {
    assert.deepEqual(groupTable(report().byHevyGroup, [
      'shoulders', 'chest', 'lats', 'upper_back', 'traps', 'biceps', 'triceps', 'forearms', 'abdominals', 'lower_back',
      'glutes', 'abductors', 'adductors', 'quadriceps', 'hamstrings', 'calves', 'neck',
    ]), {
      shoulders: 12, chest: 3, lats: 6, upper_back: 6, traps: 0, biceps: 5, triceps: 5, forearms: 1, abdominals: 2,
      lower_back: 3, glutes: 7.5, abductors: 0, adductors: 4.5, quadriceps: 6, hamstrings: 5, calves: 3, neck: 0,
    });
  });

  test('balance sides count working sets by pattern side; both checks pass', () => {
    const r = report();
    assert.deepEqual(sidesOf(r), { push: 6, pull: 9, knee: 6, hip: 5 });
    assert.equal(r.balance.pushPull, 'pass');
    assert.equal(r.balance.kneeHip, 'pass');
  });

  test('direct sets per neglected group', () => {
    assert.deepEqual(groupTable(report().directByGroup, ['rear_delts', 'upper_back', 'hamstrings', 'calves', 'trunk']), {
      rear_delts: 3, upper_back: 3, hamstrings: 5, calves: 3, trunk: 2,
    });
  });

  test('frequency: abs, calves and chest are the majors trained in fewer than 2 sessions; no major is at zero', () => {
    const r = report();
    const minSessions = RULES.get('frequency.minSessions');
    const warned = MAJORS.filter((m) => r.muscles[m].sessionsTrained < minSessions * r.D);
    assert.deepEqual(warned, ['abs', 'calves', 'chest']);
    assert.deepEqual(MAJORS.filter((m) => r.muscles[m].scaled === 0), []);
  });

  test('warm-up invariance: removing the squat warm-up set leaves every count identical (R-06-038)', () => {
    const withWarmup = report();
    const withoutWarmup = countWeek(
      [planSession('A', E1_A.map(([id, n]) => [id, n])), planSession('B', E1_B)], 'plan', makeCtx(),
    );
    assert.deepEqual(withoutWarmup, withWarmup);
  });

  test('adding warm-up sets everywhere changes nothing either', () => {
    const many = countWeek(
      [planSession('A', E1_A.map(([id, n]) => [id, n, 3])), planSession('B', E1_B.map(([id, n]) => [id, n, 2]))],
      'plan',
      makeCtx(),
    );
    assert.deepEqual(muscleTable(many, 'scaled'), E1_WEEKLY);
    assert.deepEqual(muscleTable(many, 'direct'), E1_DIRECT);
    assert.deepEqual(muscleTable(many, 'sessionsTrained'), E1_TRAINED);
    assert.deepEqual(sidesOf(many), { push: 6, pull: 9, knee: 6, hip: 5 });
  });

  test('halfSets: integer half-sets per week and per session [GEN 2.0]', () => {
    const r = report();
    for (const m of MUSCLE_IDS) {
      assert.equal(halfSets(r, m), 2 * E1_WEEKLY[m], m);
      assert.equal(halfSets(r, m, 'A'), 2 * E1_PER_SESSION.A[m], `${m} in A`);
      assert.equal(halfSets(r, m, 'B'), 2 * E1_PER_SESSION.B[m], `${m} in B`);
      assert.ok(Number.isInteger(halfSets(r, m)), m);
    }
  });

  test('"trained" in a session is at least 2 half-sets [GEN 2.0], consistent with sessionsTrained', () => {
    const r = report();
    for (const m of MUSCLE_IDS) {
      const trained = ['A', 'B'].filter((s) => halfSets(r, m, s) >= 2).length;
      assert.equal(trained, E1_TRAINED[m], m);
    }
  });

  test('totals do not depend on session or exercise order', () => {
    const reversed = [
      planSession('B', [...E1_B].reverse()),
      planSession('A', [...E1_A].reverse()),
    ];
    const r = countWeek(reversed, 'plan', makeCtx());
    assert.deepEqual(muscleTable(r, 'scaled'), E1_WEEKLY);
    assert.deepEqual(muscleTable(r, 'direct'), E1_DIRECT);
    assert.deepEqual(muscleTable(r, 'sessionsTrained'), E1_TRAINED);
    assert.deepEqual(sidesOf(r), { push: 6, pull: 9, knee: 6, hip: 5 });
    assert.deepEqual(groupTable(r.byRegion, REGION_IDS), groupTable(report().byRegion, REGION_IDS));
  });

  test('countWeek leaves its input sessions unchanged and is repeatable', () => {
    const sessions = e1Sessions();
    const before = structuredClone(sessions);
    const ctx = makeCtx();
    const first = countWeek(sessions, 'plan', ctx);
    assert.deepEqual(sessions, before);
    assert.deepEqual(countWeek(sessions, 'plan', ctx), first);
  });
});

describe('countWeek: E2, rotations stay exact (scaled by D)', () => {
  test('(a) E1 alternated over three days a week, each session [3, 2]: D = 2, chest scaled 9 (4.5 a week)', () => {
    const r = countWeek([planSession('A', E1_A, [3, 2]), planSession('B', E1_B, [3, 2])], 'plan', makeCtx());
    assert.equal(r.D, 2);
    assert.equal(r.muscles.chest.scaled, 9);
    assert.equal(r.muscles.chest.weekly, 4.5);
    assert.equal(r.muscles.calves.scaled, 9);
    assert.equal(r.muscles.calves.weekly, 4.5);
    assert.deepEqual(muscleTable(r, 'scaled'), scaledTable(E1_WEEKLY, 3));
    assert.deepEqual(muscleTable(r, 'weekly'), scaledTable(E1_WEEKLY, 1.5));
  });

  test('(a) sessions trained are scaled too: chest 3 (1.5 a week, a frequency warning), hamstrings 6 (3 a week)', () => {
    const r = countWeek([planSession('A', E1_A, [3, 2]), planSession('B', E1_B, [3, 2])], 'plan', makeCtx());
    assert.equal(r.muscles.chest.sessionsTrained, 3);
    assert.equal(r.muscles.hamstrings.sessionsTrained, 6);
    assert.deepEqual(muscleTable(r, 'sessionsTrained'), scaledTable(E1_TRAINED, 3));
    assert.deepEqual(muscleTable(r, 'direct'), scaledTable(E1_DIRECT, 3));
    const minSessions = RULES.get('frequency.minSessions');
    assert.deepEqual(MAJORS.filter((m) => r.muscles[m].sessionsTrained < minSessions * r.D), ['abs', 'calves', 'chest']);
  });

  test('(a) sides are scaled: push 18, pull 27, knee 18, hip 15; both checks pass', () => {
    const r = countWeek([planSession('A', E1_A, [3, 2]), planSession('B', E1_B, [3, 2])], 'plan', makeCtx());
    assert.deepEqual(sidesOf(r), { push: 18, pull: 27, knee: 18, hip: 15 });
    assert.equal(r.balance.pushPull, 'pass');
    assert.equal(r.balance.kneeHip, 'pass');
    assert.deepEqual(groupTable(r.byRegion, REGION_IDS), {
      chest: 9, shoulders: 36, back: 22.5, arms: 30, trunk: 15, hips: 22.5, thighs: 33, calves: 9, neck: 0,
    });
  });

  test('(b) E4 (with its fix) over five days a week, each [5, 3]: D = 3, quads 45 and calves 25 exactly', () => {
    const r = countWeek(
      [planSession('A', E4_FIX_A, [5, 3]), planSession('B', E4_FIX_B, [5, 3]), planSession('C', E4_FIX_C, [5, 3])],
      'plan',
      makeCtx(),
    );
    assert.equal(r.D, 3);
    assert.equal(r.muscles.quads.scaled, 45);
    assert.equal(r.muscles.calves.scaled, 25);
    assert.deepEqual(muscleTable(r, 'scaled'), scaledTable(E4_FIX_WEEKLY, 5));
    assert.deepEqual(muscleTable(r, 'sessionsTrained'), scaledTable(E4_FIX_TRAINED, 5));
    assert.equal(r.muscles.quads.weekly, 15);
    for (const m of MUSCLE_IDS) {
      assert.ok(Math.abs(r.muscles[m].weekly - r.muscles[m].scaled / 3) < 1e-9, `${m} weekly is scaled / D`);
    }
  });

  test('(b) scaled sides 45, 55, 45, 45 pass with D = 3 (E3 row "D = 3: push 45, pull 55")', () => {
    const r = countWeek(
      [planSession('A', E4_FIX_A, [5, 3]), planSession('B', E4_FIX_B, [5, 3]), planSession('C', E4_FIX_C, [5, 3])],
      'plan',
      makeCtx(),
    );
    assert.deepEqual(sidesOf(r), { push: 45, pull: 55, knee: 45, hip: 45 });
    assert.equal(r.balance.pushPull, 'pass');
    assert.equal(r.balance.kneeHip, 'pass');
  });

  test('a session without timesPerWeek counts [1, 1] beside a rotating one: D = 2, chest 9 and calves 6 scaled', () => {
    const r = countWeek([planSession('A', E1_A, [3, 2]), planSession('B', E1_B)], 'plan', makeCtx());
    assert.equal(r.D, 2);
    assert.equal(r.muscles.chest.scaled, 9);
    assert.equal(r.muscles.calves.scaled, 6);
    assert.equal(r.muscles.chest.sessionsTrained, 3);
    assert.equal(r.muscles.calves.sessionsTrained, 2);
    assert.deepEqual(sidesOf(r), { push: 15, pull: 21, knee: 15, hip: 12 });
  });

  test('an unreduced rational ([6, 4]) gives the same weekly values as [3, 2]', () => {
    const reduced = countWeek([planSession('A', E1_A, [3, 2]), planSession('B', E1_B, [3, 2])], 'plan', makeCtx());
    const unreduced = countWeek([planSession('A', E1_A, [6, 4]), planSession('B', E1_B, [6, 4])], 'plan', makeCtx());
    for (const m of MUSCLE_IDS) assert.equal(unreduced.muscles[m].weekly, reduced.muscles[m].weekly, m);
    for (const s of SIDE_IDS) assert.equal(unreduced.sides[s] / unreduced.D, reduced.sides[s] / reduced.D, s);
  });

  test('explicit [1, 1] equals an absent timesPerWeek', () => {
    const absent = countWeek(e1Sessions(), 'plan', makeCtx());
    const explicit = countWeek([planSession('A', E1_A, [1, 1]), planSession('B', E1_B, [1, 1])], 'plan', makeCtx());
    assert.equal(explicit.D, 1);
    assert.deepEqual(muscleTable(explicit, 'scaled'), muscleTable(absent, 'scaled'));
    assert.deepEqual(muscleTable(explicit, 'sessionsTrained'), muscleTable(absent, 'sessionsTrained'));
  });

  test('D is the lcm of the reduced denominators: [6, 4] is [3, 2], so D = 2, not 4', () => {
    const r = countWeek([planSession('A', E1_A, [6, 4]), planSession('B', E1_B, [6, 4])], 'plan', makeCtx());
    assert.equal(r.D, 2);
    assert.equal(r.muscles.chest.scaled, 9);
  });

  test('[2, 4] and [1, 3] reduce to a half and a third: D = 6, chest 9 scaled (1.5 a week), calves 6 (1 a week)', () => {
    const r = countWeek([planSession('A', E1_A, [2, 4]), planSession('B', E1_B, [1, 3])], 'plan', makeCtx());
    assert.equal(r.D, 6);
    assert.equal(r.muscles.chest.scaled, 9);
    assert.equal(r.muscles.chest.weekly, 1.5);
    assert.equal(r.muscles.calves.scaled, 6);
    assert.equal(r.muscles.calves.weekly, 1);
    assert.equal(r.muscles.chest.sessionsTrained, 3);
    assert.equal(r.muscles.calves.sessionsTrained, 2);
  });
});

describe('countWeek: the report\'s weeks and sessions, and what is scaled (DESIGN.md 4.9)', () => {
  const sessionRows = (r) => r.sessions.map((s) => ({
    id: s.id, timesPerWeek: s.timesPerWeek, k: s.k, exercises: s.exercises, slots: [...s.slots].sort(), muscles: nonZero(s.muscles),
  }));

  test('E1: the sessions in input order with rate, k, exercise count, slots and one occurrence of credits; weeks 1', () => {
    const r = countWeek(e1Sessions(), 'plan', makeCtx());
    assert.equal(r.weeks, 1);
    const allSlots = ['hip_dominant', 'knee_dominant', 'upper_pull', 'upper_push'];
    assert.deepEqual(sessionRows(r), [
      { id: 'A', timesPerWeek: [1, 1], k: 1, exercises: 6, slots: allSlots.slice(1), muscles: nonZero(E1_PER_SESSION.A) },
      { id: 'B', timesPerWeek: [1, 1], k: 1, exercises: 8, slots: allSlots, muscles: nonZero(E1_PER_SESSION.B) },
    ]);
    const reversed = countWeek([planSession('B', E1_B), planSession('A', E1_A)], 'plan', makeCtx());
    assert.deepEqual(reversed.sessions.map((s) => s.id), ['B', 'A']);
  });

  test('E2 (a): each [3, 2] session runs k = 3 times at D = 2, and its muscles stay one occurrence (A chest 3, scaled 9)', () => {
    const r = countWeek([planSession('A', E1_A, [3, 2]), planSession('B', E1_B, [3, 2])], 'plan', makeCtx());
    assert.deepEqual(r.sessions.map((s) => [s.id, s.timesPerWeek, s.k]), [['A', [3, 2], 3], ['B', [3, 2], 3]]);
    assert.deepEqual(nonZero(r.sessions[0].muscles), nonZero(E1_PER_SESSION.A));
    assert.deepEqual(nonZero(r.sessions[1].muscles), nonZero(E1_PER_SESSION.B));
    assert.equal(r.muscles.chest.scaled, 9);
  });

  test('the rates are reported reduced: [6, 4] as [3, 2]; [2, 4] and [1, 3] as [1, 2] (k 3) and [1, 3] (k 2) at D = 6', () => {
    const unreduced = countWeek([planSession('A', E1_A, [6, 4]), planSession('B', E1_B, [6, 4])], 'plan', makeCtx());
    assert.deepEqual(unreduced.sessions.map((s) => [s.timesPerWeek, s.k]), [[[3, 2], 3], [[3, 2], 3]]);
    const mixed = countWeek([planSession('A', E1_A, [2, 4]), planSession('B', E1_B, [1, 3])], 'plan', makeCtx());
    assert.deepEqual(mixed.sessions.map((s) => [s.timesPerWeek, s.k]), [[[1, 2], 3], [[1, 3], 2]]);
    const beside = countWeek([planSession('A', E1_A, [3, 2]), planSession('B', E1_B)], 'plan', makeCtx());
    assert.deepEqual(beside.sessions.map((s) => [s.timesPerWeek, s.k]), [[[3, 2], 3], [[1, 1], 2]]);
  });

  test('plan mode reports weeks 1 whatever ctx.weeks holds, so weekly stays scaled / D', () => {
    const r = countWeek(e1Sessions(), 'plan', makeCtx({ weeks: 4 }));
    assert.equal(r.weeks, 1);
    assert.deepEqual(muscleTable(r, 'weekly'), E1_WEEKLY);
  });

  test('history mode ignores timesPerWeek: every workout counts once (D 1, k 1)', () => {
    const workouts = [
      { id: 'w1', timesPerWeek: [3, 2], exercises: [logged('422B08F1', logSets(3))] },
      { id: 'w2', timesPerWeek: [5, 3], exercises: [logged('422B08F1', logSets(2))] },
    ];
    const r = countWeek(workouts, 'history', makeCtx());
    assert.equal(r.D, 1);
    assert.equal(r.weeks, 1);
    assert.deepEqual(r.sessions.map((s) => [s.id, s.k]), [['w1', 1], ['w2', 1]]);
    assert.equal(r.muscles.side_delts.scaled, 5);
    assert.equal(r.muscles.side_delts.sessionsTrained, 2);
  });

  test('excluded and unattributed aggregate by template id with sets scaled by D; unknownSetTypes counts raw set rows', () => {
    const carrier = { entryId: null, templateId: '79EF4E4F', sets: [{ type: 'normal' }] };
    const swing = (n) => ({ entryId: null, templateId: 'F8A0FCCA', sets: Array.from({ length: n }, () => ({ type: 'normal' })) });
    const raise = { entryId: 'lateral_raise_dumbbell', templateId: '422B08F1', sets: [{ type: 'normal' }, { type: 'rest_pause' }] };
    const sessions = [
      { id: 'A', timesPerWeek: [3, 2], exercises: [planExercise('bench_press_barbell', 3), carrier, swing(2), raise] },
      { id: 'B', timesPerWeek: [3, 2], exercises: [planExercise('cable_row_bar', 3), carrier, swing(1)] },
    ];
    const r = countWeek(sessions, 'plan', makeCtx());
    assert.equal(r.D, 2);
    assert.deepEqual(r.excluded.map(({ templateId, sets }) => [templateId, sets]), [['79EF4E4F', 6]]);
    assert.deepEqual(r.unattributed.map(({ templateId, sets }) => [templateId, sets]), [['F8A0FCCA', 9]]);
    assert.equal(r.buckets.unattributed, 9);
    assert.equal(r.unknownSetTypes, 1);
    assert.equal(r.muscles.side_delts.scaled, 3);
    assert.deepEqual(r.sessions.map((s) => [s.id, s.exercises]), [['A', 3], ['B', 2]]);
  });

  test('history sets in NWorkout form count too: durationSeconds or distanceMeters above 0', () => {
    const r = countWeek([{
      id: 'w1',
      exercises: [
        logged('C6C9B8A0', [
          { type: 'normal', reps: null, durationSeconds: 45, distanceMeters: null },
          { type: 'normal', reps: null, durationSeconds: 0, distanceMeters: null },
        ]),
        logged(SLED_DRAG, [
          { type: 'normal', reps: null, durationSeconds: null, distanceMeters: 20 },
          { type: 'normal', reps: 0, durationSeconds: 0, distanceMeters: 0 },
        ]),
      ],
    }], 'history', makeCtx());
    assert.equal(r.muscles.abs.scaled, 1);
    assert.equal(r.muscles.quads.scaled, 1);
  });
});

describe('countWeek: balance reads ctx.restrictedSides, else ctx.pool.restrictedSides (DESIGN.md 4.9; taxonomy T9)', () => {
  const pressOnly = () => [planSession('A', [['bench_press_barbell', 3], ['overhead_press_dumbbell', 3]])];

  test('push 6 against pull 0 fails with nothing restricted; knee and hip are n/a', () => {
    const r = countWeek(pressOnly(), 'plan', makeCtx());
    assert.deepEqual(sidesOf(r), { push: 6, pull: 0, knee: 0, hip: 0 });
    assert.equal(r.balance.pushPull, 'fail');
    assert.equal(r.balance.kneeHip, 'n/a');
  });

  test('waived when ctx.restrictedSides holds the deficient side (pull)', () => {
    assert.equal(countWeek(pressOnly(), 'plan', makeCtx({ restrictedSides: ['pull'] })).balance.pushPull, 'waived');
  });

  test('without ctx.restrictedSides the pool\'s restrictedSides are read', () => {
    assert.equal(countWeek(pressOnly(), 'plan', makeCtx({ pool: poolAfter({}, ['pull']) })).balance.pushPull, 'waived');
  });

  test('ctx.restrictedSides comes first: an empty list beside a pool restricting pull still fails', () => {
    const r = countWeek(pressOnly(), 'plan', makeCtx({ restrictedSides: [], pool: poolAfter({}, ['pull']) }));
    assert.equal(r.balance.pushPull, 'fail');
  });

  test('a restriction on the surplus side (push) does not waive it', () => {
    assert.equal(countWeek(pressOnly(), 'plan', makeCtx({ restrictedSides: ['push'] })).balance.pushPull, 'fail');
    assert.equal(countWeek(pressOnly(), 'plan', makeCtx({ pool: poolAfter({}, ['push']) })).balance.pushPull, 'fail');
  });
});

describe('countWeek: E4, a three-session full-body week', () => {
  const E4_HALF = {
    A: { abs: 0, biceps: 3, calves: 0, chest: 6, glutes: 12, hamstrings: 6, lats: 6, quads: 6, rear_delts: 0, side_delts: 4, triceps: 3, upper_back: 3 },
    B: { abs: 0, biceps: 3, calves: 6, chest: 0, glutes: 9, hamstrings: 3, lats: 3, quads: 6, rear_delts: 3, side_delts: 3, triceps: 3, upper_back: 6 },
    C: { abs: 4, biceps: 3, calves: 0, chest: 6, glutes: 12, hamstrings: 3, lats: 3, quads: 6, rear_delts: 7, side_delts: 0, triceps: 3, upper_back: 8 },
  };

  test('per-session major half-sets match the E4 table', () => {
    const r = countWeek(e4Sessions(), 'plan', makeCtx());
    for (const s of ['A', 'B', 'C']) {
      const got = Object.fromEntries(MAJORS.map((m) => [m, halfSets(r, m, s)]));
      assert.deepEqual(got, E4_HALF[s], `session ${s}`);
    }
  });

  test('sides push 9, pull 11, knee 9, hip 9; both checks pass', () => {
    const r = countWeek(e4Sessions(), 'plan', makeCtx());
    assert.deepEqual(sidesOf(r), { push: 9, pull: 11, knee: 9, hip: 9 });
    assert.equal(r.balance.pushPull, 'pass');
    assert.equal(r.balance.kneeHip, 'pass');
  });

  test('the fix: weekly majors, direct sets and sessions trained as E4 lists; sides unchanged', () => {
    const r = countWeek(e4FixSessions(), 'plan', makeCtx());
    const pick = (table) => Object.fromEntries(MAJORS.map((m) => [m, table[m]]));
    assert.deepEqual(pick(muscleTable(r, 'weekly')), {
      abs: 4, biceps: 4.5, calves: 5, chest: 6, glutes: 16.5, hamstrings: 6, lats: 6, quads: 9, rear_delts: 5,
      side_delts: 3.5, triceps: 4.5, upper_back: 8.5,
    });
    assert.deepEqual(pick(muscleTable(r, 'direct')), {
      abs: 4, biceps: 0, calves: 5, chest: 6, glutes: 15, hamstrings: 3, lats: 3, quads: 9, rear_delts: 2,
      side_delts: 2, triceps: 0, upper_back: 6,
    });
    assert.deepEqual(pick(muscleTable(r, 'sessionsTrained')), {
      abs: 2, biceps: 3, calves: 2, chest: 2, glutes: 3, hamstrings: 3, lats: 3, quads: 3, rear_delts: 2,
      side_delts: 2, triceps: 3, upper_back: 3,
    });
    assert.deepEqual(muscleTable(r, 'weekly'), E4_FIX_WEEKLY);
    assert.deepEqual(sidesOf(r), { push: 9, pull: 11, knee: 9, hip: 9 });
  });

  test('a unilateral exercise counts one set per prescribed row (single-leg calf raise 2 sets = calves 2)', () => {
    const r = countWeek([planSession('A', [['single_leg_calf_raise', 2]])], 'plan', makeCtx());
    assert.equal(r.muscles.calves.scaled, 2);
    assert.equal(r.muscles.calves.direct, 2);
  });
});

describe('countWeek: E5, history fallback over a 4-week window', () => {
  const E5_LINKS = {
    entries: {},
    aliases: { [BENCH_GYM_2]: 'bench_press_barbell' },
    overrides: {
      [MY_LATERAL_RAISE]: { primary: ['side_delts'], secondary: [], pattern: 'shoulder_abduction', confirmedAt: '2026-11-21' },
    },
  };
  const durationSet = (seconds) => ({ type: 'normal', reps: null, duration_seconds: seconds, distance_meters: null });
  const cardioSet = () => ({ type: 'normal', reps: null, duration_seconds: 600, distance_meters: 1000 });
  const workouts = () => [
    {
      id: 'w-e5-1',
      exercises: [
        logged('BE89C631', [...logSets(2, 10, 'warmup'), ...logSets(6, 10)]),
        logged('EC02979E', logSets(3, 15)),
        logged('9B13BA4B', logSets(4, 10)),
        logged('23A48484', logSets(3, 15)),
        logged('79EF4E4F', Array.from({ length: 4 }, () => durationSet(120))),
      ],
    },
    {
      id: 'w-e5-2',
      exercises: [
        logged('A69FF221', logSets(4, 10)),
        logged('F8A0FCCA', logSets(10, 15)),
        logged('C6272009', logSets(4, 5)),
        logged(MY_LATERAL_RAISE, logSets(5, 15)),
        logged('243710DE', Array.from({ length: 4 }, cardioSet)),
      ],
    },
    {
      id: 'w-e5-3',
      exercises: [
        logged('BE89C631', logSets(6, 10)),
        logged('EC02979E', logSets(3, 15)),
        logged('23A48484', [...logSets(3, 15), logSet(0)]),
        logged(BENCH_GYM_2, logSets(5, 8)),
      ],
    },
    {
      id: 'w-e5-4',
      exercises: [
        logged('A69FF221', logSets(4, 10)),
        logged('C6272009', logSets(4, 5)),
        logged(MY_LATERAL_RAISE, logSets(4, 15)),
        logged(UNKNOWN_TEMPLATE, logSets(2, 10), 'Old exercise (deleted)'),
      ],
    },
  ];
  const report = () => countWeek(workouts(), 'history', makeCtx({ links: E5_LINKS }));
  const overFourWeeks = () => countWeek(workouts(), 'history', { ...makeCtx({ links: E5_LINKS }), weeks: 4 });
  const E5_TOTALS = {
    chest: 17, front_delts: 2.5, side_delts: 9, rear_delts: 0, lats: 4, upper_back: 4, traps: 6, biceps: 0,
    triceps: 12.5, forearms: 0, abs: 6, erectors: 4, glutes: 14, abductors: 3, adductors: 0, quads: 4,
    hamstrings: 4, calves: 0, neck: 0,
  };
  const E5_WEEKLY = {
    chest: 4.25, front_delts: 0.625, side_delts: 2.25, rear_delts: 0, lats: 1, upper_back: 1, traps: 1.5, biceps: 0,
    triceps: 3.125, forearms: 0, abs: 1.5, erectors: 1, glutes: 3.5, abductors: 0.75, adductors: 0, quads: 1,
    hamstrings: 1, calves: 0, neck: 0,
  };

  test('basis history, every workout once (D = 1), no unknown set types, a window of 1 week unless ctx.weeks says', () => {
    const r = report();
    assert.equal(r.basis, 'history');
    assert.equal(r.D, 1);
    assert.equal(r.weeks, 1);
    assert.equal(r.unknownSetTypes, 0);
  });

  test('one excluded row per template, Treadmill for cardio and Warm Up as non-training; one unattributed row per template', () => {
    const byTemplate = (a, b) => (a.templateId < b.templateId ? -1 : a.templateId > b.templateId ? 1 : 0);
    const r = report();
    const excluded = [...r.excluded].sort(byTemplate);
    assert.deepEqual(excluded.map((x) => [x.templateId, x.sets]), [['243710DE', 4], ['79EF4E4F', 4]]);
    assert.match(excluded[0].reason, /cardio/);
    assert.match(excluded[1].reason, /non[-_ ]?training/);
    const unattributed = [...r.unattributed].sort(byTemplate);
    assert.deepEqual(unattributed.map((x) => [x.templateId, x.sets]), [['9B13BA4B', 4], ['F8A0FCCA', 10], [UNKNOWN_TEMPLATE, 2]]);
  });

  test('each workout\'s exercise count leaves out the excluded Warm Up and Treadmill, and keeps the unattributed ones', () => {
    assert.deepEqual(report().sessions.map((s) => [s.id, s.exercises]), [['w-e5-1', 4], ['w-e5-2', 4], ['w-e5-3', 4], ['w-e5-4', 4]]);
  });

  test('balance compares per week (slack x D x weeks): push 5 against pull 0 fails over 1 or 2 weeks, passes over 3 or 4', () => {
    const over = (weeks) => countWeek(workouts(), 'history', { ...makeCtx({ links: E5_LINKS }), weeks });
    assert.equal(over(1).balance.pushPull, 'fail');
    assert.equal(over(2).balance.pushPull, 'fail');
    assert.equal(over(3).balance.pushPull, 'pass');
    assert.equal(over(4).balance.pushPull, 'pass');
    assert.equal(over(4).balance.kneeHip, 'n/a');
  });

  test('4-week totals per fine muscle', () => {
    assert.deepEqual(muscleTable(report(), 'scaled'), E5_TOTALS);
  });

  test('weekly averages over the window W = 4 (taxonomy T8): every total / 4, for all 19 fine muscles', () => {
    const r = overFourWeeks();
    assert.equal(r.weeks, 4);
    assert.equal(r.D, 1);
    assert.deepEqual(muscleTable(r, 'weekly'), E5_WEEKLY);
  });

  test('over W = 4 the buckets average 3.5 (delts_unspecified 14) and 4 (unattributed 16) a week', () => {
    const r = overFourWeeks();
    assert.equal(r.buckets.delts_unspecified, 14);
    assert.equal(r.buckets.unattributed, 16);
    assert.equal(r.buckets.delts_unspecified / (r.D * r.weeks), 3.5);
    assert.equal(r.buckets.unattributed / (r.D * r.weeks), 4);
  });

  test('the window divides only the weekly values: totals, direct sets, sides and roll-ups stay as counted', () => {
    const r = overFourWeeks();
    assert.deepEqual(muscleTable(r, 'scaled'), E5_TOTALS);
    assert.deepEqual(nonZero(muscleTable(r, 'direct')), { abs: 6, chest: 17, glutes: 14, side_delts: 9 });
    assert.deepEqual(sidesOf(r), { push: 5, pull: 0, knee: 0, hip: 0 });
    assert.equal(r.byHevyGroup.shoulders, 25.5);
  });

  test('buckets: delts_unspecified 14 (Hex Press 12 x 0.5 + Arnold Press 8 x 1), unattributed 16', () => {
    const r = report();
    assert.equal(r.buckets.delts_unspecified, 14);
    assert.equal(r.buckets.unattributed, 16);
  });

  test('the delt heads get nothing from Hex Press or Arnold Press', () => {
    const r = report();
    assert.equal(r.muscles.front_delts.scaled, 2.5);
    assert.equal(r.muscles.side_delts.scaled, 9);
    assert.equal(r.muscles.rear_delts.scaled, 0);
  });

  test('excluded: Treadmill 4 (cardio) and Warm Up 4 (non-training), each with a reason', () => {
    const r = report();
    assert.deepEqual(sumBy(r.excluded, 'templateId'), { '243710DE': 4, '79EF4E4F': 4 });
    for (const item of r.excluded) assert.ok(typeof item.reason === 'string' && item.reason.length > 0);
  });

  test('unattributed: Kettlebell Swing 10, Kettlebell High Pull 4 and the unknown id 2 with its title kept', () => {
    const r = report();
    assert.deepEqual(sumBy(r.unattributed, 'templateId'), { F8A0FCCA: 10, '9B13BA4B': 4, [UNKNOWN_TEMPLATE]: 2 });
    const unknown = r.unattributed.find((u) => u.templateId === UNKNOWN_TEMPLATE);
    assert.equal(unknown.title, 'Old exercise (deleted)');
  });

  test('direct sets: chest 17, glutes 14, side_delts 9, abs 6 and nothing else', () => {
    const direct = muscleTable(report(), 'direct');
    assert.deepEqual(nonZero(direct), { abs: 6, chest: 17, glutes: 14, side_delts: 9 });
    assert.deepEqual(groupTable(report().directByGroup, ['rear_delts', 'upper_back', 'hamstrings', 'calves', 'trunk']), {
      rear_delts: 0, upper_back: 0, hamstrings: 0, calves: 0, trunk: 6,
    });
  });

  test('sides: push 5 from the aliased bench only; fallback exercises have no side', () => {
    assert.deepEqual(sidesOf(report()), { push: 5, pull: 0, knee: 0, hip: 0 });
  });

  test('balance on the history sides: push 5 against pull 0 fails; knee and hip are n/a', () => {
    const r = report();
    assert.equal(r.balance.pushPull, 'fail');
    assert.equal(r.balance.kneeHip, 'n/a');
  });

  test('byHevyGroup.shoulders 25.5 (Hex Press 6 + Arnold Press 8 + override 9 + aliased bench 2.5)', () => {
    const r = report();
    assert.equal(r.byHevyGroup.shoulders, 25.5);
    assert.deepEqual(groupTable(r.byHevyGroup, ['chest', 'abdominals', 'lower_back', 'quadriceps', 'traps', 'glutes']), {
      chest: 17, abdominals: 6, lower_back: 4, quadriceps: 4, traps: 6, glutes: 14,
    });
  });

  test('region roll-ups include the delts_unspecified bucket in shoulders and never sum one set twice', () => {
    assert.deepEqual(groupTable(report().byRegion, REGION_IDS), {
      chest: 17, shoulders: 25.5, back: 6, arms: 12.5, trunk: 10, hips: 14, thighs: 4, calves: 0, neck: 0,
    });
  });
});

describe('countWeek: set weights, blank history sets and unknown types (taxonomy T8)', () => {
  test('direct 1, indirect 0.5, warm-ups 0 [GEN test 23]: 3 bench sets with 2 warm-ups', () => {
    const r = countWeek([planSession('A', [['bench_press_barbell', 3, 2]])], 'plan', makeCtx());
    assert.deepEqual(nonZero(muscleTable(r, 'scaled')), { chest: 3, front_delts: 1.5, triceps: 1.5 });
    assert.equal(halfSets(r, 'chest'), 6);
    assert.equal(halfSets(r, 'triceps'), 3);
  });

  test('plan mode counts prescribed sets that carry no reps', () => {
    const r = countWeek([planSession('A', [['lateral_raise_dumbbell', 4]])], 'plan', makeCtx());
    assert.equal(r.muscles.side_delts.scaled, 4);
  });

  test('history mode: a set with no reps, duration or distance above 0 weighs 0', () => {
    const sets = [
      logSet(12),
      logSet(0),
      logSet(null),
      { type: 'normal', reps: 0, duration_seconds: 0, distance_meters: 0 },
      { type: 'normal' },
    ];
    const r = countWeek([{ id: 'w1', exercises: [logged('422B08F1', sets)] }], 'history', makeCtx());
    assert.equal(r.muscles.side_delts.scaled, 1);
  });

  test('history mode: duration-only and distance-only sets count as sets', () => {
    const r = countWeek([{
      id: 'w1',
      exercises: [
        logged('C6C9B8A0', [{ type: 'normal', reps: null, duration_seconds: 45, distance_meters: null }]),
        logged(SLED_DRAG, [{ type: 'normal', reps: null, duration_seconds: null, distance_meters: 20 }]),
      ],
    }], 'history', makeCtx());
    assert.equal(r.muscles.abs.scaled, 1);
    assert.equal(r.muscles.quads.scaled, 1);
  });

  test('history mode: warm-up sets weigh 0, failure sets 1, each drop row volume.setWeight.dropset (1)', () => {
    const sets = [logSet(10, 'warmup'), logSet(12), logSet(10, 'failure'), logSet(8, 'dropset'), logSet(6, 'dropset')];
    const r = countWeek([{ id: 'w1', exercises: [logged('422B08F1', sets)] }], 'history', makeCtx());
    assert.equal(r.muscles.side_delts.scaled, 4);
    assert.equal(r.muscles.side_delts.direct, 4);
  });

  test('plan mode: failure sets count 1', () => {
    const r = countWeek([{
      id: 'A',
      exercises: [{ entryId: 'biceps_curl_dumbbell', templateId: '37FCC2BB', sets: [{ type: 'normal' }, { type: 'failure' }] }],
    }], 'plan', makeCtx());
    assert.equal(r.muscles.biceps.scaled, 2);
    assert.equal(r.muscles.forearms.scaled, 1);
  });

  test('an unknown set type weighs 0 and is reported', () => {
    const sets = [logSet(12), logSet(12, 'superset_marker'), logSet(12, 'rest_pause')];
    const r = countWeek([{ id: 'w1', exercises: [logged('422B08F1', sets)] }], 'history', makeCtx());
    assert.equal(r.muscles.side_delts.scaled, 1);
    assert.equal(r.unknownSetTypes, 2);
  });

  test('a drop row weighs what the rules file says (volume.setWeight.dropset 0.5)', () => {
    const rules = makeRules({ 'volume.setWeight': { warmup: 0, normal: 1, failure: 1, dropset: 0.5 } });
    const sets = [logSet(12), logSet(8, 'dropset'), logSet(6, 'dropset')];
    const r = countWeek([{ id: 'w1', exercises: [logged('422B08F1', sets)] }], 'history', makeCtx({ rules }));
    assert.equal(r.muscles.side_delts.scaled, 2);
  });

  test('credits come from the rules file (volume.credit indirect 0.25)', () => {
    const rules = makeRules({ 'volume.credit': { direct: 1, indirect: 0.25 } });
    const r = countWeek([planSession('A', [['bench_press_barbell', 3]])], 'plan', makeCtx({ rules }));
    assert.deepEqual(nonZero(muscleTable(r, 'scaled')), { chest: 3, front_delts: 0.75, triceps: 0.75 });
  });

  test('"trained" is exactly 1.0 fractional set, indirect sets included (D-018)', () => {
    const one = countWeek([planSession('A', [['bench_press_barbell', 1]])], 'plan', makeCtx());
    assert.equal(one.muscles.triceps.scaled, 0.5);
    assert.equal(one.muscles.triceps.sessionsTrained, 0);
    assert.equal(one.muscles.chest.sessionsTrained, 1);
    const two = countWeek([planSession('A', [['bench_press_barbell', 2]])], 'plan', makeCtx());
    assert.equal(two.muscles.triceps.scaled, 1);
    assert.equal(two.muscles.triceps.sessionsTrained, 1);
  });

  test('the trained threshold comes from the rules file (volume.trainedMin 2)', () => {
    const rules = makeRules({ 'volume.trainedMin': 2 });
    const r = countWeek(e1Sessions(), 'plan', makeCtx({ rules }));
    assert.deepEqual(muscleTable(r, 'sessionsTrained'), {
      chest: 1, front_delts: 1, side_delts: 1, rear_delts: 1, lats: 2, upper_back: 2, traps: 0, biceps: 1, triceps: 1,
      forearms: 0, abs: 1, erectors: 0, glutes: 2, abductors: 0, adductors: 1, quads: 2, hamstrings: 2, calves: 1,
      neck: 0,
    });
  });

  test('no sessions: every muscle at 0, D = 1, balance n/a', () => {
    const r = countWeek([], 'plan', makeCtx());
    assert.equal(r.D, 1);
    assert.deepEqual(muscleTable(r, 'scaled'), Object.fromEntries(MUSCLE_IDS.map((m) => [m, 0])));
    assert.deepEqual(sidesOf(r), { push: 0, pull: 0, knee: 0, hip: 0 });
    assert.equal(r.balance.pushPull, 'n/a');
    assert.equal(r.balance.kneeHip, 'n/a');
  });

  test('zero check input: a plan with no hamstring work leaves hamstrings at scaled 0 (taxonomy test 14)', () => {
    const r = countWeek([
      planSession('A', [['back_squat', 3], ['bench_press_barbell', 3], ['cable_row_bar', 3], ['lateral_raise_dumbbell', 3], ['cable_crunch', 2]]),
      planSession('B', [['leg_press', 3], ['overhead_press_dumbbell', 3], ['lat_pulldown_cable', 3], ['standing_calf_raise_machine', 3]]),
    ], 'plan', makeCtx());
    assert.deepEqual(MAJORS.filter((m) => r.muscles[m].scaled === 0), ['hamstrings']);
  });

  test('neglected input: E4 without face pulls has no direct rear-delt work (taxonomy test 13)', () => {
    const noFacePull = [planSession('A', E4_A), planSession('B', E4_B), planSession('C', E4_C.filter(([id]) => id !== 'face_pull'))];
    const r = countWeek(noFacePull, 'plan', makeCtx());
    assert.equal(r.directByGroup.rear_delts ?? 0, 0);
    assert.equal(r.muscles.rear_delts.direct, 0);
    assert.equal(r.muscles.rear_delts.scaled, 3);
    assert.ok((r.directByGroup.rear_delts ?? 0) < RULES.get('volume.neglectedDirectMin') * r.D);
  });
});

describe('balanceCheck: asymmetric tolerance in integers (taxonomy T9, E3; generator 6.10)', () => {
  const ctx = (D = 1, restrictedSides = [], rules = RULES) => ({ rules, D, restrictedSides });
  const pushPull = (push, pull, c = ctx()) => balanceCheck({ push, pull, knee: 0, hip: 0 }, 'pushPull', c);
  const kneeHip = (knee, hip, c = ctx()) => balanceCheck({ push: 0, pull: 0, knee, hip }, 'kneeHip', c);

  const E3_PUSH_PULL = [
    [18, 24, 'pass'], [12, 24, 'pass'], [12, 25, 'fail'], [16, 12, 'fail'], [15, 12, 'pass'], [25, 20, 'pass'],
    [26, 20, 'fail'], [8, 6, 'pass'], [9, 6, 'fail'], [2, 0, 'pass'], [3, 0, 'fail'], [0, 0, 'n/a'],
  ];
  for (const [push, pull, expected] of E3_PUSH_PULL) {
    test(`E3: push ${push}, pull ${pull} -> ${expected}`, () => {
      assert.equal(pushPull(push, pull), expected);
    });
  }

  for (const [knee, hip, expected] of [[6, 12, 'pass'], [6, 13, 'fail'], [6, 15, 'fail'], [0, 0, 'n/a']]) {
    test(`E3: knee ${knee}, hip ${hip} -> ${expected}`, () => {
      assert.equal(kneeHip(knee, hip), expected);
    });
  }

  for (const [push, pull, expected] of [[45, 55, 'pass'], [56, 45, 'pass'], [57, 45, 'fail'], [61, 45, 'fail']]) {
    test(`E3 with D = 3: push ${push}, pull ${pull} -> ${expected}`, () => {
      assert.equal(pushPull(push, pull, ctx(3)), expected);
    });
  }

  const GEN_6_10_PUSH_PULL = [[11, 14, 'pass'], [14, 25, 'pass'], [12, 8, 'fail'], [0, 4, 'fail'], [13, 13, 'pass']];
  for (const [push, pull, expected] of GEN_6_10_PUSH_PULL) {
    test(`generator 6.10: push ${push}, pull ${pull} -> ${expected}`, () => {
      assert.equal(pushPull(push, pull), expected);
    });
  }

  const GEN_6_10_KNEE_HIP = [[7, 8, 'pass'], [14, 18, 'pass'], [12, 8, 'fail'], [6, 9, 'pass'], [13, 13, 'pass']];
  for (const [knee, hip, expected] of GEN_6_10_KNEE_HIP) {
    test(`generator 6.10: knee ${knee}, hip ${hip} -> ${expected}`, () => {
      assert.equal(kneeHip(knee, hip), expected);
    });
  }

  test('the two checks read their own sides only', () => {
    const sides = { push: 26, pull: 20, knee: 6, hip: 12 };
    assert.equal(balanceCheck(sides, 'pushPull', ctx()), 'fail');
    assert.equal(balanceCheck(sides, 'kneeHip', ctx()), 'pass');
    assert.equal(balanceCheck({ push: 9, pull: 11, knee: 6, hip: 13 }, 'pushPull', ctx()), 'pass');
    assert.equal(balanceCheck({ push: 9, pull: 11, knee: 6, hip: 13 }, 'kneeHip', ctx()), 'fail');
  });

  test('waived when the deficient side is restricted: knee 6, hip 13 and 15 with a restricted knee pattern', () => {
    assert.equal(kneeHip(6, 13, ctx(1, ['knee'])), 'waived');
    assert.equal(kneeHip(6, 15, ctx(1, ['knee'])), 'waived');
  });

  test('a restriction on the surplus side does not waive a failure', () => {
    assert.equal(kneeHip(6, 13, ctx(1, ['hip'])), 'fail');
    assert.equal(pushPull(12, 25, ctx(1, ['pull'])), 'fail');
    assert.equal(pushPull(16, 12, ctx(1, ['push'])), 'fail');
  });

  test('push-deficient and pull-deficient failures are waived by their own side', () => {
    assert.equal(pushPull(12, 25, ctx(1, ['push'])), 'waived');
    assert.equal(pushPull(16, 12, ctx(1, ['pull'])), 'waived');
    assert.equal(pushPull(0, 4, ctx(1, ['push'])), 'waived');
  });

  test('a passing check stays pass and an empty one n/a whatever is restricted', () => {
    assert.equal(pushPull(15, 12, ctx(1, ['push', 'pull'])), 'pass');
    assert.equal(kneeHip(0, 0, ctx(1, ['knee', 'hip'])), 'n/a');
  });

  test('with balance.waiver false a restricted deficient side still fails', () => {
    const rules = makeRules({ 'balance.waiver': false });
    assert.equal(kneeHip(6, 13, ctx(1, ['knee'], rules)), 'fail');
  });

  test('slack and ratios come from the rules file', () => {
    const noSlack = makeRules({ 'balance.slack': 0 });
    assert.equal(pushPull(8, 6), 'pass');
    assert.equal(pushPull(8, 6, ctx(1, [], noSlack)), 'fail');
    const strict = makeRules({
      'balance.ratios': { pushOverPull: [1, 1], pullOverPush: [1, 1], kneeOverHip: [1, 1], hipOverKnee: [1, 1] },
      'balance.slack': 0,
    });
    assert.equal(pushPull(12, 12, ctx(1, [], strict)), 'pass');
    assert.equal(pushPull(12, 13, ctx(1, [], strict)), 'fail');
    assert.equal(kneeHip(13, 12, ctx(1, [], strict)), 'fail');
  });

  test('integer cross-multiplication: 0.2 x 24 traps never matter (push 30, pull 24 at 5/4)', () => {
    assert.equal(pushPull(30, 24), 'pass');
    assert.equal(pushPull(31, 24), 'fail');
  });
});

describe('fullBodyCheck: slots, every-pair coverage and the count (taxonomy T10)', () => {
  test('E1: session A misses hip_dominant (the leg curl fills no slot); B has all four; the pair {A, B} passes', () => {
    const sessions = e1Sessions();
    const r = fullBodyCheck(countWeek(sessions, 'plan', makeCtx()), sessions, fullBodyCtx());
    assert.deepEqual(missingSlots(r, 'A'), ['hip_dominant']);
    assert.deepEqual(missingSlots(r, 'B'), []);
    assert.deepEqual(r.pairFailures, []);
    assert.equal(r.countBelowFour, false);
  });

  test('E4: every session has all four slots (the back extension fills C hip slot)', () => {
    const sessions = e4Sessions();
    const r = fullBodyCheck(countWeek(sessions, 'plan', makeCtx()), sessions, fullBodyCtx());
    for (const s of ['A', 'B', 'C']) assert.deepEqual(missingSlots(r, s), [], s);
    assert.equal(r.countBelowFour, false);
  });

  test('E4: the pair failures are exactly {A, B} missing abs and {A, C} missing calves', () => {
    const sessions = e4Sessions();
    const r = fullBodyCheck(countWeek(sessions, 'plan', makeCtx()), sessions, fullBodyCtx());
    assert.deepEqual(normPairs(r.pairFailures), [
      { pair: ['A', 'B'], missing: ['abs'] },
      { pair: ['A', 'C'], missing: ['calves'] },
    ]);
  });

  test('E4 fix: no pair failures', () => {
    const sessions = e4FixSessions();
    const r = fullBodyCheck(countWeek(sessions, 'plan', makeCtx()), sessions, fullBodyCtx());
    assert.deepEqual(r.pairFailures, []);
    for (const s of ['A', 'B', 'C']) assert.deepEqual(missingSlots(r, s), [], s);
  });

  test('only checked majors are paired: with calves excluded, only {A, B} abs remains', () => {
    const sessions = e4Sessions();
    const checked = MAJORS.filter((m) => m !== 'calves');
    const ctx = fullBodyCtx({ checked, profile: baseProfile({ excludedMuscles: ['calves'] }) });
    const r = fullBodyCheck(countWeek(sessions, 'plan', makeCtx()), sessions, ctx);
    assert.deepEqual(normPairs(r.pairFailures), [{ pair: ['A', 'B'], missing: ['abs'] }]);
  });

  test('order independence over four sessions: every unordered pair is checked, including non-adjacent ones', () => {
    const sessions = [
      planSession('S1', [['back_squat', 3], ['rdl_barbell', 3], ['bench_press_barbell', 3], ['lat_pulldown_cable', 3], ['standing_calf_raise_machine', 2]]),
      planSession('S2', [['leg_press', 3], ['hip_thrust_barbell', 3], ['push_up', 3], ['cable_row_v', 3], ['crunch', 2]]),
      planSession('S3', [['goblet_squat', 3], ['rdl_dumbbell', 3], ['overhead_press_dumbbell', 3], ['chest_supported_row_db', 3], ['plank', 2]]),
      planSession('S4', [['back_squat', 3], ['hip_thrust_barbell', 3], ['bench_press_barbell', 3], ['lat_pulldown_cable', 3], ['standing_calf_raise_machine', 2]]),
    ];
    const r = fullBodyCheck(countWeek(sessions, 'plan', makeCtx()), sessions, fullBodyCtx());
    assert.deepEqual(normPairs(r.pairFailures), [
      { pair: ['S1', 'S2'], missing: ['side_delts'] },
      { pair: ['S1', 'S4'], missing: ['abs', 'rear_delts', 'side_delts'] },
      { pair: ['S2', 'S3'], missing: ['calves'] },
      { pair: ['S2', 'S4'], missing: ['side_delts'] },
    ]);
  });

  test('one session: it must train every checked major alone (a plan missing calves fails on calves only)', () => {
    const sessions = [planSession('A', [
      ['back_squat', 3], ['rdl_barbell', 3], ['bench_press_barbell', 3], ['lat_pulldown_cable', 3],
      ['lateral_raise_dumbbell', 2], ['rear_delt_fly_cable', 2], ['biceps_curl_dumbbell', 2],
      ['triceps_rope_pushdown', 2], ['crunch', 2],
    ])];
    const r = fullBodyCheck(countWeek(sessions, 'plan', makeCtx()), sessions, fullBodyCtx());
    assert.equal(r.pairFailures.length, 1);
    assert.deepEqual([...r.pairFailures[0].missing].sort(), ['calves']);
    assert.deepEqual(r.pairFailures[0].pair, ['A']);
    assert.deepEqual(missingSlots(r, 'A'), []);
  });

  test('one session that trains every major has no failure', () => {
    const sessions = [planSession('A', [
      ['back_squat', 3], ['rdl_barbell', 3], ['bench_press_barbell', 3], ['lat_pulldown_cable', 3],
      ['lateral_raise_dumbbell', 2], ['rear_delt_fly_cable', 2], ['biceps_curl_dumbbell', 2],
      ['triceps_rope_pushdown', 2], ['crunch', 2], ['standing_calf_raise_machine', 2],
    ])];
    const r = fullBodyCheck(countWeek(sessions, 'plan', makeCtx()), sessions, fullBodyCtx());
    assert.deepEqual(r.pairFailures, []);
  });

  test('fewer than four exercises in a session sets countBelowFour (R-06-097)', () => {
    const sessions = [
      planSession('A', [['back_squat', 3], ['bench_press_barbell', 3], ['lat_pulldown_cable', 3]]),
      planSession('B', [['rdl_barbell', 3], ['overhead_press_dumbbell', 3], ['cable_row_bar', 3], ['leg_press', 3]]),
    ];
    const r = fullBodyCheck(countWeek(sessions, 'plan', makeCtx()), sessions, fullBodyCtx());
    assert.equal(r.countBelowFour, true);
    assert.deepEqual(missingSlots(r, 'A'), ['hip_dominant']);
    assert.deepEqual(missingSlots(r, 'B'), []);
  });

  test('exactly four exercises per session is not below four', () => {
    const sessions = [
      planSession('A', [['back_squat', 3], ['rdl_barbell', 3], ['bench_press_barbell', 3], ['lat_pulldown_cable', 3]]),
      planSession('B', [['leg_press', 3], ['hip_thrust_barbell', 3], ['overhead_press_dumbbell', 3], ['cable_row_v', 3]]),
    ];
    const r = fullBodyCheck(countWeek(sessions, 'plan', makeCtx()), sessions, fullBodyCtx());
    assert.equal(r.countBelowFour, false);
  });

  test('isolation patterns never fill a slot, even on a balance side (leg curl, rear-delt fly)', () => {
    const sessions = [planSession('A', [
      ['seated_leg_curl', 3], ['rear_delt_fly_cable', 3], ['lateral_raise_dumbbell', 3], ['biceps_curl_dumbbell', 3],
      ['triceps_rope_pushdown', 3],
    ])];
    const r = fullBodyCheck(countWeek(sessions, 'plan', makeCtx()), sessions, fullBodyCtx());
    assert.deepEqual(missingSlots(r, 'A'), ['hip_dominant', 'knee_dominant', 'upper_pull', 'upper_push']);
  });

  test('a confirmed override with a compound pattern fills its slot; a fallback exercise fills none', () => {
    const links = {
      entries: {}, aliases: {},
      overrides: { [MY_ROW]: { primary: ['upper_back'], secondary: ['lats', 'biceps'], pattern: 'pull_horizontal', confirmedAt: '2026-11-21' } },
    };
    const withOverride = [{
      id: 'A',
      exercises: [
        planExercise('back_squat', 3), planExercise('rdl_barbell', 3), planExercise('bench_press_barbell', 3),
        { entryId: null, templateId: MY_ROW, sets: [{ type: 'normal' }, { type: 'normal' }, { type: 'normal' }] },
      ],
    }];
    const ctxO = fullBodyCtx({ links });
    const r1 = fullBodyCheck(countWeek(withOverride, 'plan', makeCtx({ links })), withOverride, ctxO);
    assert.deepEqual(missingSlots(r1, 'A'), []);

    const withFallback = [{
      id: 'A',
      exercises: [
        planExercise('back_squat', 3), planExercise('rdl_barbell', 3), planExercise('bench_press_barbell', 3),
        { entryId: null, templateId: BARBELL_ROW, sets: [{ type: 'normal' }, { type: 'normal' }, { type: 'normal' }] },
      ],
    }];
    const r2 = fullBodyCheck(countWeek(withFallback, 'plan', makeCtx()), withFallback, fullBodyCtx());
    assert.deepEqual(missingSlots(r2, 'A'), ['upper_pull']);
  });

  test('sessions null checks every session of the report, as the full list does (E4)', () => {
    const sessions = e4Sessions();
    const report = countWeek(sessions, 'plan', makeCtx());
    const all = fullBodyCheck(report, null, fullBodyCtx());
    assert.deepEqual(all, fullBodyCheck(report, sessions, fullBodyCtx()));
    assert.deepEqual(normPairs(all.pairFailures), [
      { pair: ['A', 'B'], missing: ['abs'] },
      { pair: ['A', 'C'], missing: ['calves'] },
    ]);
    for (const s of ['A', 'B', 'C']) assert.deepEqual(missingSlots(all, s), [], s);
  });

  test('a list of one session checks that session alone, a pair of one id: E1\'s A misses calves, B abs and chest', () => {
    const sessions = e1Sessions();
    const report = countWeek(sessions, 'plan', makeCtx());
    const onlyA = fullBodyCheck(report, [sessions[0]], fullBodyCtx());
    assert.deepEqual(normPairs(onlyA.pairFailures), [{ pair: ['A'], missing: ['calves'] }]);
    assert.deepEqual(missingSlots(onlyA, 'A'), ['hip_dominant']);
    const onlyB = fullBodyCheck(report, [sessions[1]], fullBodyCtx());
    assert.deepEqual(normPairs(onlyB.pairFailures), [{ pair: ['B'], missing: ['abs', 'chest'] }]);
    assert.deepEqual(missingSlots(onlyB, 'B'), []);
  });

  test('the checked muscles come from ctx.checked, ctx.checkedMuscles, or the profile and the pool alone', () => {
    const sessions = e4Sessions();
    const report = countWeek(sessions, 'plan', makeCtx());
    const base = { rules: RULES, taxonomy: TAXONOMY, db: DB };
    const noCalves = MAJORS.filter((m) => m !== 'calves');
    const expected = [{ pair: ['A', 'B'], missing: ['abs'] }];
    assert.deepEqual(normPairs(fullBodyCheck(report, sessions, { ...base, checked: noCalves }).pairFailures), expected);
    assert.deepEqual(normPairs(fullBodyCheck(report, sessions, { ...base, checkedMuscles: noCalves }).pairFailures), expected);
    const derived = { ...base, profile: baseProfile({ excludedMuscles: ['calves'] }), pool: basePool() };
    assert.deepEqual(normPairs(fullBodyCheck(report, sessions, derived).pairFailures), expected);
  });

  test('a minor muscle that a focus promotes is checked in every pair (traps, which E4 never trains)', () => {
    const sessions = e4Sessions();
    const report = countWeek(sessions, 'plan', makeCtx());
    const profile = baseProfile({ focus: { kind: 'muscle', muscles: ['traps'], preferEmphasis: [] } });
    const r = fullBodyCheck(report, sessions, { rules: RULES, taxonomy: TAXONOMY, db: DB, profile, pool: basePool() });
    assert.deepEqual(normPairs(r.pairFailures), [
      { pair: ['A', 'B'], missing: ['abs', 'traps'] },
      { pair: ['A', 'C'], missing: ['calves', 'traps'] },
      { pair: ['B', 'C'], missing: ['traps'] },
    ]);
  });

  test('trained reads one occurrence of a session, whatever its rate: 1 bench set at [3, 2] leaves triceps (0.5) untrained', () => {
    const sessions = [planSession('A', [['bench_press_barbell', 1]], [3, 2])];
    const report = countWeek(sessions, 'plan', makeCtx());
    assert.equal(report.muscles.triceps.scaled, 1.5);
    assert.equal(report.muscles.triceps.sessionsTrained, 0);
    const r = fullBodyCheck(report, sessions, fullBodyCtx({ checked: ['chest', 'triceps'] }));
    assert.deepEqual(normPairs(r.pairFailures), [{ pair: ['A'], missing: ['triceps'] }]);
  });

  test('the Warm Up carrier is no exercise of the count: a session of 3 exercises and the carrier is below four', () => {
    const carrier = { entryId: null, templateId: '79EF4E4F', sets: [{ type: 'normal' }] };
    const four = planSession('A', [['back_squat', 3], ['rdl_barbell', 3], ['bench_press_barbell', 3], ['lat_pulldown_cable', 3]]);
    const three = planSession('B', [['leg_press', 3], ['hip_thrust_barbell', 3], ['overhead_press_dumbbell', 3]]);
    const sessions = [{ ...four, exercises: [...four.exercises, carrier] }, { ...three, exercises: [...three.exercises, carrier] }];
    const report = countWeek(sessions, 'plan', makeCtx());
    assert.deepEqual(report.sessions.map((s) => [s.id, s.exercises]), [['A', 4], ['B', 3]]);
    assert.equal(fullBodyCheck(report, sessions, fullBodyCtx()).countBelowFour, true);
    assert.equal(fullBodyCheck(report, [sessions[0]], fullBodyCtx()).countBelowFour, false);
    assert.equal(fullBodyCheck(report, [sessions[1]], fullBodyCtx()).countBelowFour, true);
  });
});

describe('fullBodyCheck: the slot waiver (taxonomy T10, E1; DESIGN.md 8.8, C12; generator 2.2, 2.4 step 5)', () => {
  const HINGE_AND_BRIDGE_INJURED = {
    back_extension_45: 'injury_stress',
    hip_thrust_barbell: 'injury_pattern',
    rdl_barbell: 'injury_pattern',
    rdl_dumbbell: 'injury_pattern',
  };
  const e1Check = (pool) => {
    const sessions = e1Sessions();
    return fullBodyCheck(countWeek(sessions, 'plan', makeCtx()), sessions, fullBodyCtx({ pool }));
  };

  test('E1 with nothing restricted: A misses hip_dominant and nothing is waived', () => {
    const r = e1Check(basePool());
    assert.deepEqual(missingSlots(r, 'A'), ['hip_dominant']);
    assert.deepEqual(waivedSlots(r, 'A'), []);
    assert.deepEqual(waivedSlots(r, 'B'), []);
  });

  test('E1 with every hinge and bridge entry removed by the injury handling: A reports hip_dominant waived', () => {
    const r = e1Check(poolAfter(HINGE_AND_BRIDGE_INJURED, ['hip']));
    assert.deepEqual(missingSlots(r, 'A'), ['hip_dominant']);
    assert.deepEqual(waivedSlots(r, 'A'), ['hip_dominant']);
    assert.deepEqual(missingSlots(r, 'B'), []);
    assert.deepEqual(waivedSlots(r, 'B'), []);
    assert.deepEqual(r.pairFailures, []);
    assert.equal(r.countBelowFour, false);
  });

  test('only the emptied slot is waived: isolation work alone misses all four slots, hip_dominant waived', () => {
    const sessions = [planSession('A', [
      ['seated_leg_curl', 3], ['rear_delt_fly_cable', 3], ['lateral_raise_dumbbell', 3], ['biceps_curl_dumbbell', 3],
      ['triceps_rope_pushdown', 3],
    ])];
    const ctx = fullBodyCtx({ pool: poolAfter(HINGE_AND_BRIDGE_INJURED, ['hip']) });
    const r = fullBodyCheck(countWeek(sessions, 'plan', makeCtx()), sessions, ctx);
    assert.deepEqual(missingSlots(r, 'A'), ['hip_dominant', 'knee_dominant', 'upper_pull', 'upper_push']);
    assert.deepEqual(waivedSlots(r, 'A'), ['hip_dominant']);
  });

  test('the same entries removed for equipment or a must-exclude: a decision, not waived', () => {
    for (const reason of ['equipment', 'must_exclude']) {
      const removals = Object.fromEntries(Object.keys(HINGE_AND_BRIDGE_INJURED).map((id) => [id, reason]));
      const r = e1Check(poolAfter(removals));
      assert.deepEqual(missingSlots(r, 'A'), ['hip_dominant'], reason);
      assert.deepEqual(waivedSlots(r, 'A'), [], reason);
    }
  });

  test('a kept entry of either pattern means the slot had a candidate: not waived', () => {
    const { hip_thrust_barbell: _bridge, ...hingesOnly } = HINGE_AND_BRIDGE_INJURED;
    const bridgeKept = e1Check(poolAfter(hingesOnly, ['hip']));
    assert.deepEqual(missingSlots(bridgeKept, 'A'), ['hip_dominant']);
    assert.deepEqual(waivedSlots(bridgeKept, 'A'), []);
    const { back_extension_45: _hinge, ...oneHingeKept } = HINGE_AND_BRIDGE_INJURED;
    assert.deepEqual(waivedSlots(e1Check(poolAfter(oneHingeKept, ['hip'])), 'A'), []);
  });

  test('hinge removed by the injury handling but bridge emptied by equipment: not every pattern is restricted', () => {
    const r = e1Check(poolAfter({ ...HINGE_AND_BRIDGE_INJURED, hip_thrust_barbell: 'equipment' }, ['hip']));
    assert.deepEqual(missingSlots(r, 'A'), ['hip_dominant']);
    assert.deepEqual(waivedSlots(r, 'A'), []);
  });

  test('without the database the removed entry ids cannot be read as patterns: INPUT_INVALID, never a silent no-waiver', () => {
    const sessions = e1Sessions();
    const report = countWeek(sessions, 'plan', makeCtx());
    const { db: _db, ...withoutDb } = fullBodyCtx({ pool: poolAfter(HINGE_AND_BRIDGE_INJURED, ['hip']) });
    assert.throws(() => fullBodyCheck(report, sessions, withoutDb), INPUT_INVALID);
  });
});

describe('checkedMuscles: checked(m) of taxonomy T10', () => {
  const sorted = (list) => [...list].sort();

  test('a default profile checks exactly the 12 majors', () => {
    const got = checkedMuscles(baseProfile(), basePool(), TAXONOMY);
    assert.deepEqual(sorted(got), MAJORS);
    assert.equal(new Set(got).size, got.length);
  });

  test('a muscle focus on a minor muscle promotes it (traps)', () => {
    const profile = baseProfile({ focus: { kind: 'muscle', muscles: ['traps'], preferEmphasis: [] } });
    assert.deepEqual(sorted(checkedMuscles(profile, basePool(), TAXONOMY)), sorted([...MAJORS, 'traps']));
  });

  test('two minor focus muscles are both promoted (forearms, neck)', () => {
    const profile = baseProfile({ focus: { kind: 'muscle', muscles: ['forearms', 'neck'], preferEmphasis: [] } });
    assert.deepEqual(sorted(checkedMuscles(profile, basePool(), TAXONOMY)), sorted([...MAJORS, 'forearms', 'neck']));
  });

  test('a focus on majors adds nothing and never duplicates', () => {
    const profile = baseProfile({ focus: { kind: 'muscle', muscles: ['chest', 'side_delts'], preferEmphasis: ['chest_upper'] } });
    const got = checkedMuscles(profile, basePool(), TAXONOMY);
    assert.deepEqual(sorted(got), MAJORS);
    assert.equal(new Set(got).size, got.length);
  });

  test('a performance focus names a lift, not muscles: the 12 majors', () => {
    const profile = baseProfile({ focus: { kind: 'performance', entryId: 'bench_press_barbell' } });
    assert.deepEqual(sorted(checkedMuscles(profile, basePool(), TAXONOMY)), MAJORS);
  });

  test('a muscle the user excluded is not checked', () => {
    const profile = baseProfile({ excludedMuscles: ['calves'] });
    assert.deepEqual(sorted(checkedMuscles(profile, basePool(), TAXONOMY)), MAJORS.filter((m) => m !== 'calves'));
  });

  test('an opted-out neglected group removes its muscles (trunk is abs)', () => {
    const profile = baseProfile({ optOuts: ['trunk', 'rear_delts'] });
    assert.deepEqual(
      sorted(checkedMuscles(profile, basePool(), TAXONOMY)),
      MAJORS.filter((m) => m !== 'abs' && m !== 'rear_delts'),
    );
  });

  test('a muscle the injury handling excused is not checked', () => {
    assert.deepEqual(sorted(checkedMuscles(baseProfile(), basePool(['quads']), TAXONOMY)), MAJORS.filter((m) => m !== 'quads'));
  });

  test('an excluded focus muscle is not checked', () => {
    const profile = baseProfile({ focus: { kind: 'muscle', muscles: ['traps'], preferEmphasis: [] }, excludedMuscles: ['traps'] });
    assert.deepEqual(sorted(checkedMuscles(profile, basePool(), TAXONOMY)), MAJORS);
  });

  test('checkedMuscles does not change the profile or the pool', () => {
    const profile = baseProfile({ optOuts: ['calves'], excludedMuscles: ['biceps'] });
    const pool = basePool(['quads']);
    const before = structuredClone({ profile, excused: pool.excused, restrictedSides: pool.restrictedSides });
    checkedMuscles(profile, pool, TAXONOMY);
    assert.deepEqual({ profile, excused: pool.excused, restrictedSides: pool.restrictedSides }, before);
  });
});

describe('failures: EngineError INPUT_INVALID for input that cannot be counted (DESIGN.md section 4, 4.11)', () => {
  const SIDES = { push: 6, pull: 9, knee: 6, hip: 5 };
  const balanceCtx = (D = 1) => ({ rules: RULES, D, restrictedSides: [] });
  const oneWorkout = () => [{ id: 'w1', exercises: [logged('422B08F1', logSets(3))] }];

  test('countWeek: an unknown mode', () => {
    for (const mode of ['week', 'Plan', '', undefined, null]) {
      assert.throws(() => countWeek(e1Sessions(), mode, makeCtx()), INPUT_INVALID, String(mode));
    }
  });

  test('countWeek: sessions that are not a list', () => {
    for (const sessions of [null, undefined, planSession('A', E1_A), 'A']) {
      assert.throws(() => countWeek(sessions, 'plan', makeCtx()), INPUT_INVALID, String(sessions));
    }
  });

  test('countWeek: a session without an id, with an empty id, or with an id another session uses', () => {
    const { id: _id, ...noId } = planSession('A', E1_A);
    assert.throws(() => countWeek([noId], 'plan', makeCtx()), INPUT_INVALID);
    assert.throws(() => countWeek([{ ...planSession('A', E1_A), id: '' }], 'plan', makeCtx()), INPUT_INVALID);
    assert.throws(() => countWeek([planSession('A', E1_A), planSession('A', E1_B)], 'plan', makeCtx()), INPUT_INVALID);
    assert.throws(() => countWeek([...oneWorkout(), ...oneWorkout()], 'history', makeCtx()), INPUT_INVALID);
  });

  test('countWeek: a session without a list of exercises', () => {
    assert.throws(() => countWeek([{ id: 'A' }], 'plan', makeCtx()), INPUT_INVALID);
    assert.throws(() => countWeek([{ id: 'A', exercises: {} }], 'plan', makeCtx()), INPUT_INVALID);
    assert.throws(() => countWeek([{ id: 'w1', exercises: null }], 'history', makeCtx()), INPUT_INVALID);
  });

  test('countWeek: a timesPerWeek that is not a rational [num, den] of whole numbers 0 or more, den 1 or more', () => {
    const noBalanceSide = [['lateral_raise_dumbbell', 3], ['standing_calf_raise_machine', 3]];
    for (const rate of [[3, 0], [3, -2], [3, 1.5], [1.5, 2], [-1, 1], [3], [3, 2, 1], ['3', '2'], '3/2', 1.5]) {
      for (const rows of [E1_A, noBalanceSide]) {
        assert.throws(() => countWeek([planSession('A', rows, rate)], 'plan', makeCtx()), INPUT_INVALID, JSON.stringify(rate));
      }
    }
  });

  test('countWeek: a history window that is not a positive finite number of weeks', () => {
    for (const weeks of [0, -4, Number.NaN, Number.POSITIVE_INFINITY, '4']) {
      assert.throws(() => countWeek(oneWorkout(), 'history', { ...makeCtx(), weeks }), INPUT_INVALID, String(weeks));
    }
  });

  test('vectorFor and countWeek: an entryId the database does not hold', () => {
    assert.throws(() => vectorFor({ entryId: 'no_such_entry', templateId: '79D0BB3A' }, makeCtx()), INPUT_INVALID);
    const session = { id: 'A', exercises: [{ entryId: 'no_such_entry', templateId: '79D0BB3A', sets: [{ type: 'normal' }] }] };
    assert.throws(() => countWeek([session], 'plan', makeCtx()), INPUT_INVALID);
  });

  test('vectorFor and countWeek: an override naming an unknown muscle or pattern', () => {
    const overrides = [
      { primary: ['delts'], secondary: [], pattern: 'pull_horizontal' },
      { primary: ['upper_back'], secondary: ['lower_back'], pattern: 'pull_horizontal' },
      { primary: ['upper_back'], secondary: [], pattern: 'row' },
    ];
    for (const override of overrides) {
      const links = { entries: {}, aliases: {}, overrides: { [MY_ROW]: { ...override, confirmedAt: '2026-11-21' } } };
      const label = JSON.stringify(override);
      assert.throws(() => vectorFor({ templateId: MY_ROW }, makeCtx({ links })), INPUT_INVALID, label);
      const workout = { id: 'w1', exercises: [logged(MY_ROW, logSets(3))] };
      assert.throws(() => countWeek([workout], 'history', makeCtx({ links })), INPUT_INVALID, label);
    }
  });

  test('vectorFor and countWeek: a database entry naming an unknown muscle or pattern', () => {
    const badMuscle = entry('bad_muscle_row', 'A0000003', 'Bad Muscle Row', 'weight_reps', 'pull_horizontal', ['upper_back'], ['delts']);
    const badPattern = entry('bad_pattern_row', 'A0000004', 'Bad Pattern Row', 'weight_reps', 'row', ['upper_back'], []);
    const ctx = makeCtx({ db: makeDb([...ENTRIES, badMuscle, badPattern]) });
    for (const e of [badMuscle, badPattern]) {
      assert.throws(() => vectorFor({ entryId: e.id, templateId: e.hevy.templateId }, ctx), INPUT_INVALID, e.id);
      const session = { id: 'A', exercises: [{ entryId: e.id, templateId: e.hevy.templateId, sets: [{ type: 'normal' }] }] };
      assert.throws(() => countWeek([session], 'plan', ctx), INPUT_INVALID, e.id);
    }
  });

  test('fullBodyCheck: a pool injury removal naming an entry the database lacks', () => {
    const sessions = e1Sessions();
    const report = countWeek(sessions, 'plan', makeCtx());
    const pool = { ...basePool(), removed: [{ entryId: 'no_such_entry', reason: 'injury_pattern' }], restrictedSides: ['hip'] };
    assert.throws(() => fullBodyCheck(report, sessions, fullBodyCtx({ pool })), INPUT_INVALID);
  });

  test('balanceCheck: an unknown check', () => {
    for (const which of ['pushpull', 'upperLower', '', undefined]) {
      assert.throws(() => balanceCheck(SIDES, which, balanceCtx()), INPUT_INVALID, String(which));
    }
  });

  test('balanceCheck: a scale factor D that is not a whole number, 1 or more', () => {
    for (const D of [0, -1, 1.5, Number.NaN, '2']) {
      assert.throws(() => balanceCheck(SIDES, 'pushPull', balanceCtx(D)), INPUT_INVALID, String(D));
    }
  });

  test('balanceCheck: a side that is negative or not a finite number', () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, '6']) {
      assert.throws(() => balanceCheck({ ...SIDES, push: bad }, 'pushPull', balanceCtx()), INPUT_INVALID, String(bad));
      assert.throws(() => balanceCheck({ ...SIDES, hip: bad }, 'kneeHip', balanceCtx()), INPUT_INVALID, String(bad));
    }
  });

  test('halfSets: a muscle or a session the report does not hold', () => {
    const r = countWeek(e1Sessions(), 'plan', makeCtx());
    assert.throws(() => halfSets(r, 'delts'), INPUT_INVALID);
    assert.throws(() => halfSets(r, 'delts', 'A'), INPUT_INVALID);
    assert.throws(() => halfSets(r, 'chest', 'C'), INPUT_INVALID);
  });

  test('fullBodyCheck: a session the report does not hold', () => {
    const r = countWeek(e1Sessions(), 'plan', makeCtx());
    assert.throws(() => fullBodyCheck(r, [...e1Sessions(), planSession('C', E1_A)], fullBodyCtx()), INPUT_INVALID);
  });

  test('checkedMuscles: an unknown muscle in the focus, the exclusions or the excused list, or an unknown opt-out', () => {
    const muscleFocus = (muscles) => ({ focus: { kind: 'muscle', muscles, preferEmphasis: [] } });
    assert.throws(() => checkedMuscles(baseProfile({ excludedMuscles: ['delts'] }), basePool(), TAXONOMY), INPUT_INVALID);
    assert.throws(() => checkedMuscles(baseProfile(muscleFocus(['upper_chest'])), basePool(), TAXONOMY), INPUT_INVALID);
    assert.throws(() => checkedMuscles(baseProfile(), basePool(['delts']), TAXONOMY), INPUT_INVALID);
    assert.throws(() => checkedMuscles(baseProfile({ optOuts: ['glutes'] }), basePool(), TAXONOMY), INPUT_INVALID);
  });
});
