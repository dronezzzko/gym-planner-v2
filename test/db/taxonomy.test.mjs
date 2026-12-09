// The shipped taxonomy, data/taxonomy.json, holds the tables of the taxonomy design: the fine muscles with their Hevy
// group, major or minor role, volume tier and region (docs/design/taxonomy-and-mapping.md 2.1), the movement patterns
// with kind, balance side, full-body slot and allowed primaries (2.2), the equipment classes, items, presets, kits and
// load classes (2.3), the parameters that live in the taxonomy (3), the file layout of 4.1, and the movement tags of
// DESIGN.md 6a ("Taxonomy additions"). Every expected value below is transcribed from those design sections, never read
// from the file (follow-up F-6a), and each table is compared field by field. The self-check T1 (V2) is tested in
// schema.test.mjs; this file checks content that a self-consistent but wrong taxonomy would still pass.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TAXONOMY = JSON.parse(fs.readFileSync(path.join(REPO, 'data', 'taxonomy.json'), 'utf8'));

const sorted = (list) => [...list].sort();
/** `list` keyed by id, after checking that no id repeats. */
function byId(list, what) {
  assert.ok(Array.isArray(list), `${what} is a list`);
  const map = new Map(list.map((item) => [item.id, item]));
  assert.equal(map.size, list.length, `${what}: ids are unique`);
  return map;
}
/** `list` keyed by id, each item projected onto `fields` (list fields sorted where `sets` names them). */
function project(list, what, fields, sets = []) {
  const out = {};
  for (const [id, item] of byId(list, what)) {
    out[id] = Object.fromEntries(fields.map((f) => [f, sets.includes(f) && Array.isArray(item[f]) ? sorted(item[f]) : item[f]]));
  }
  return out;
}
/** A table of id -> {field: value} with the list fields named in `sets` sorted, for comparison with `project`. */
function table(rows, sets = []) {
  return Object.fromEntries(
    Object.entries(rows).map(([id, row]) => [id, Object.fromEntries(Object.entries(row).map(([f, v]) => [f, sets.includes(f) ? sorted(v) : v]))]),
  );
}
const mapOfSets = (object) => Object.fromEntries(Object.entries(object).map(([k, v]) => [k, sorted(v)]));

// ---------------------------------------------------------------------------------------------------------------
// TAX 2.1: fine muscles (Id, Label, Covers, Hevy group, Role, Volume tier, Region)
// ---------------------------------------------------------------------------------------------------------------
const MUSCLES = {
  chest: ['Chest', 'pectoralis major (clavicular and sternal heads), pectoralis minor', 'chest', 'major', 'large', 'chest'],
  front_delts: ['Front delts', 'anterior deltoid', 'shoulders', 'minor', 'small', 'shoulders'],
  side_delts: ['Side delts', 'lateral deltoid', 'shoulders', 'major', 'small', 'shoulders'],
  rear_delts: ['Rear delts', 'posterior deltoid', 'shoulders', 'major', 'small', 'shoulders'],
  lats: ['Lats', 'latissimus dorsi, teres major', 'lats', 'major', 'large', 'back'],
  upper_back: ['Upper back', 'middle and lower trapezius, rhomboids', 'upper_back', 'major', 'large', 'back'],
  traps: ['Upper traps', 'upper trapezius, levator scapulae', 'traps', 'minor', 'small', 'back'],
  biceps: ['Biceps (elbow flexors)', 'biceps brachii, brachialis', 'biceps', 'major', 'small', 'arms'],
  triceps: ['Triceps', 'triceps brachii, all heads', 'triceps', 'major', 'small', 'arms'],
  forearms: ['Forearms and grip', 'wrist and finger flexors and extensors, brachioradialis', 'forearms', 'minor', 'small', 'arms'],
  abs: ['Abs (abdominal wall)', 'rectus abdominis, obliques, transversus abdominis', 'abdominals', 'major', 'small', 'trunk'],
  erectors: ['Spinal erectors', 'erector spinae, multifidus, quadratus lumborum', 'lower_back', 'minor', 'small', 'trunk'],
  glutes: ['Glutes', 'gluteus maximus', 'glutes', 'major', 'large', 'hips'],
  abductors: ['Hip abductors', 'gluteus medius and minimus, tensor fasciae latae', 'abductors', 'minor', 'small', 'hips'],
  adductors: ['Hip adductors', 'adductor magnus, longus and brevis, gracilis, pectineus', 'adductors', 'minor', 'small', 'hips'],
  quads: ['Quadriceps', 'vasti, rectus femoris', 'quadriceps', 'major', 'large', 'thighs'],
  hamstrings: ['Hamstrings', 'semitendinosus, semimembranosus, biceps femoris', 'hamstrings', 'major', 'large', 'thighs'],
  calves: ['Calves', 'gastrocnemius, soleus', 'calves', 'major', 'small', 'calves'],
  neck: ['Neck', 'neck flexors, extensors and lateral flexors', 'neck', 'minor', 'small', 'neck'],
};
const muscleColumns = (indexes) =>
  Object.fromEntries(Object.entries(MUSCLES).map(([id, row]) => [id, Object.fromEntries(indexes.map(([field, i]) => [field, row[i]]))]));

/** TAX 2.1 "Emphasis tags": each tag and the one fine muscle it belongs to. */
const EMPHASIS_TAGS = { chest_upper: 'chest', triceps_long_head: 'triceps', brachialis: 'biceps', obliques: 'abs', rectus_femoris: 'quads', soleus: 'calves' };
/** TAX 2.1 "Regions (display roll-up)", with the bucket the shoulders region holds. */
const REGIONS = {
  chest: { muscles: ['chest'], buckets: [] },
  shoulders: { muscles: ['front_delts', 'side_delts', 'rear_delts'], buckets: ['delts_unspecified'] },
  back: { muscles: ['lats', 'upper_back', 'traps'], buckets: [] },
  arms: { muscles: ['biceps', 'triceps', 'forearms'], buckets: [] },
  trunk: { muscles: ['abs', 'erectors'], buckets: [] },
  hips: { muscles: ['glutes', 'abductors', 'adductors'], buckets: [] },
  thighs: { muscles: ['quads', 'hamstrings'], buckets: [] },
  calves: { muscles: ['calves'], buckets: [] },
  neck: { muscles: ['neck'], buckets: [] },
};
/** TAX 2.1 "Full-body rotation groups". */
const ROTATION = { shoulders: ['side_delts', 'rear_delts'], arms: ['biceps', 'triceps'], calves: ['calves'], trunk: ['abs'] };
/** TAX 2.1 "Neglected groups (§6 Balance)". */
const NEGLECTED = { rear_delts: ['rear_delts'], upper_back: ['upper_back'], hamstrings: ['hamstrings'], calves: ['calves'], trunk: ['abs'] };
/** TAX 2.1 "Focus aliases": each interview word, the muscles it names and the emphasis it prefers. */
const FOCUS_WORDS = {
  chest: [['chest']],
  'upper chest': [['chest'], ['chest_upper']],
  shoulders: [['side_delts', 'rear_delts']],
  delts: [['side_delts', 'rear_delts']],
  back: [['lats', 'upper_back']],
  lats: [['lats']],
  'upper back': [['upper_back']],
  traps: [['traps']],
  arms: [['biceps', 'triceps']],
  biceps: [['biceps']],
  triceps: [['triceps']],
  forearms: [['forearms']],
  grip: [['forearms']],
  legs: [['quads', 'hamstrings', 'glutes', 'calves']],
  quads: [['quads']],
  hamstrings: [['hamstrings']],
  calves: [['calves']],
  glutes: [['glutes', 'abductors']],
  'inner thighs': [['adductors']],
  abs: [['abs']],
  core: [['abs']],
  obliques: [['abs'], ['obliques']],
  'lower back': [['erectors']],
  neck: [['neck']],
};

// ---------------------------------------------------------------------------------------------------------------
// TAX 2.2: movement patterns (Id, Label, Kind, Side, Full-body slot, Allowed primary); "none" in the slot column is null
// ---------------------------------------------------------------------------------------------------------------
const PATTERNS = {
  push_horizontal: ['Horizontal push', 'compound', 'push', 'upper_push', ['chest', 'triceps', 'front_delts']],
  push_vertical: ['Vertical push', 'compound', 'push', 'upper_push', ['front_delts', 'side_delts', 'triceps']],
  pull_horizontal: ['Horizontal pull', 'compound', 'pull', 'upper_pull', ['upper_back', 'lats', 'rear_delts']],
  pull_vertical: ['Vertical pull', 'compound', 'pull', 'upper_pull', ['lats', 'upper_back', 'biceps']],
  squat: ['Squat (bilateral, knee-dominant)', 'compound', 'knee', 'knee_dominant', ['quads', 'glutes', 'adductors']],
  single_leg: ['Single-leg (unilateral, knee-dominant)', 'compound', 'knee', 'knee_dominant', ['quads', 'glutes', 'adductors']],
  hinge: ['Hip hinge and back extension', 'compound', 'hip', 'hip_dominant', ['hamstrings', 'glutes', 'erectors', 'adductors']],
  bridge: ['Bridge and hip thrust', 'compound', 'hip', 'hip_dominant', ['glutes', 'hamstrings']],
  carry: ['Loaded carry and sled', 'carry', 'none', null, ['forearms', 'traps', 'abs', 'quads', 'glutes', 'hamstrings', 'calves']],
  trunk_flexion: ['Trunk flexion', 'trunk', 'none', null, ['abs']],
  trunk_rotation: ['Trunk rotation and side bend', 'trunk', 'none', null, ['abs']],
  trunk_bracing: ['Trunk bracing (anti-movement)', 'trunk', 'none', null, ['abs']],
  elbow_flexion: ['Curl', 'isolation', 'none', null, ['biceps', 'forearms']],
  elbow_extension: ['Triceps extension', 'isolation', 'none', null, ['triceps']],
  shoulder_abduction: ['Lateral raise', 'isolation', 'none', null, ['side_delts']],
  shoulder_flexion: ['Front raise', 'isolation', 'push', null, ['front_delts']],
  shoulder_horizontal_abduction: ['Rear-delt fly and face pull', 'isolation', 'pull', null, ['rear_delts', 'upper_back']],
  shoulder_horizontal_adduction: ['Chest fly', 'isolation', 'push', null, ['chest']],
  shoulder_extension: ['Straight-arm pull', 'isolation', 'pull', null, ['lats']],
  scapular_elevation: ['Shrug', 'isolation', 'none', null, ['traps']],
  knee_extension: ['Knee extension', 'isolation', 'knee', null, ['quads']],
  knee_flexion: ['Leg curl', 'isolation', 'hip', null, ['hamstrings']],
  hip_extension_isolation: ['Hip-extension isolation', 'isolation', 'hip', null, ['glutes', 'hamstrings']],
  hip_abduction_adduction: ['Hip abduction and adduction', 'isolation', 'none', null, ['abductors', 'adductors']],
  plantar_flexion: ['Calf raise', 'isolation', 'none', null, ['calves']],
  wrist_and_grip: ['Wrist and grip', 'isolation', 'none', null, ['forearms']],
  neck: ['Neck', 'isolation', 'none', null, ['neck']],
};
/** TAX 2.2 "Full-body slots". */
const FULL_BODY_SLOTS = {
  knee_dominant: ['squat', 'single_leg'],
  hip_dominant: ['hinge', 'bridge'],
  upper_push: ['push_horizontal', 'push_vertical'],
  upper_pull: ['pull_horizontal', 'pull_vertical'],
};
/** TAX 2.2 "Lift families". */
const LIFT_FAMILIES = {
  squat: 'squat',
  bench_press: 'push_horizontal',
  deadlift: 'hinge',
  overhead_press: 'push_vertical',
  pull_up: 'pull_vertical',
  row: 'pull_horizontal',
  hip_thrust: 'bridge',
};

// ---------------------------------------------------------------------------------------------------------------
// TAX 2.3: equipment classes (Class, Covers, Hevy values accepted by the cross-check, Hevy default, Default load class);
// "required per entry" (other) is null, as T1 item 5 says
// ---------------------------------------------------------------------------------------------------------------
const EQUIPMENT_CLASSES = {
  barbell: ['straight bar, EZ bar, trap bar, landmine', ['barbell'], 'barbell', 'barbell'],
  dumbbell: ['dumbbells', ['dumbbell'], 'dumbbell', 'dumbbell'],
  kettlebell: ['kettlebells', ['kettlebell'], 'kettlebell', 'kettlebell'],
  cable: ['pulley with a weight stack: crossover, functional trainer, pulldown or low-row station', ['machine'], 'machine', 'machine'],
  machine: ['selectorised, plate-loaded and lever machines, assisted machines', ['machine'], 'machine', 'machine'],
  smith: ['Smith machine', ['machine'], 'machine', 'plate_loaded'],
  bodyweight: [
    'body weight on the floor, a bar, a bench, a box or a dip station, including weighted and band-assisted versions',
    ['none', 'machine', 'other'],
    'none',
    'added_load',
  ],
  band: ['elastic resistance', ['resistance_band', 'machine'], 'resistance_band', 'none'],
  suspension: ['suspension straps, gymnastic rings', ['suspension', 'other', 'none'], 'suspension', 'none'],
  plate: ['a single held plate is the whole load', ['plate'], 'plate', 'plate_held'],
  other: ["ab wheel, sled, sandbag, medicine ball, wrist roller, farmer's handles", ['other', 'none', 'machine'], 'other', null],
};

/**
 * TAX 2.3 "Items": [group as the design names it, status, implies]. The group ids the design pins: 4.1 writes the bench
 * and station group as `bench_station`; the single-word groups are their word; "free weight" is not pinned.
 */
const ITEMS = {
  floor: ['always', 'always', []],
  wall: ['always', 'always', []],
  household_surface: ['household', 'household', []],
  foot_anchor: ['household', 'household', []],
  resistance_bands: ['band', 'varies', []],
  dumbbells: ['free weight', 'standard', []],
  kettlebells: ['free weight', 'standard', []],
  barbell: ['free weight', 'standard', ['weight_plates']],
  weight_plates: ['free weight', 'standard', []],
  ez_bar: ['free weight', 'standard', []],
  trap_bar: ['free weight', 'varies', []],
  landmine: ['free weight', 'varies', []],
  dip_belt: ['free weight', 'varies', []],
  farmers_handles: ['free weight', 'varies', []],
  flat_bench: ['bench and station', 'standard', ['household_surface']],
  adjustable_bench: ['bench and station', 'standard', ['flat_bench']],
  rack: ['bench and station', 'standard', []],
  pull_up_bar: ['bench and station', 'standard', []],
  dip_station: ['bench and station', 'standard', []],
  back_extension_bench: ['bench and station', 'standard', []],
  preacher_bench: ['bench and station', 'standard', []],
  plyo_box: ['bench and station', 'standard', ['household_surface']],
  ghd: ['bench and station', 'varies', []],
  leg_ext_curl_attachment: ['bench and station', 'varies', []],
  suspension_trainer: ['suspension', 'varies', []],
  cable_station: ['cable', 'standard', []],
  pulldown_row_station: ['cable', 'standard', []],
  smith_machine: ['smith', 'standard', []],
  ...Object.fromEntries(
    [
      'leg_press',
      'leg_extension_machine',
      'leg_curl_lying',
      'leg_curl_seated',
      'hip_abduction_machine',
      'hip_adduction_machine',
      'calf_raise_standing_machine',
      'calf_raise_seated_machine',
      'chest_press_machine',
      'pec_deck',
      'shoulder_press_machine',
      'row_machine',
      'assisted_pull_up_machine',
    ].map((id) => [id, ['machine', 'standard', []]]),
  ),
  ...Object.fromEntries(
    [
      'leg_press_horizontal',
      'hack_squat_machine',
      'belt_squat_machine',
      'leg_curl_standing',
      'hip_thrust_machine',
      'incline_press_machine',
      'lateral_raise_machine',
      't_bar_row',
      'pulldown_machine',
      'ab_crunch_machine',
      'back_extension_machine',
      'glute_kickback_machine',
      'biceps_curl_machine',
      'triceps_machine',
      'torso_rotation_machine',
      'reverse_hyper_machine',
    ].map((id) => [id, ['machine', 'varies', []]]),
  ),
  ...Object.fromEntries(['ab_wheel', 'wrist_roller', 'medicine_ball', 'sandbag', 'sled'].map((id) => [id, ['other', 'varies', []]])),
};
const PINNED_GROUP_IDS = {
  always: 'always',
  household: 'household',
  band: 'band',
  'bench and station': 'bench_station',
  suspension: 'suspension',
  cable: 'cable',
  smith: 'smith',
  machine: 'machine',
  other: 'other',
};

/** TAX 2.3 "Location presets" in the form of 4.1. */
const PRESETS = {
  commercial_gym: { statuses: ['always', 'household', 'standard'], plus: 'confirmed' },
  home_gym: { statuses: ['always', 'household'], plus: 'items' },
  limited_equipment: {
    statuses: ['always', 'household'],
    plus: 'items',
    menu: ['resistance_bands', 'dumbbells', 'kettlebells', 'pull_up_bar', 'suspension_trainer', 'flat_bench'],
  },
};
/** TAX 2.3 "Kits" and section 3 ("minimal kit", "no-weights kit"). */
const MINIMAL_KIT = ['floor', 'wall', 'household_surface', 'foot_anchor', 'resistance_bands', 'dumbbells'];
const NO_WEIGHTS_KIT = MINIMAL_KIT.filter((item) => item !== 'dumbbells');

/** TAX 2.3 "Load classes and the smallest load step": each load class and what it applies to. */
const LOAD_CLASSES = {
  barbell: 'straight and trap bars',
  ez_bar: 'EZ-bar entries',
  plate_loaded: 'Smith machine, plate-loaded machines, landmine, sled',
  dumbbell: 'each dumbbell',
  kettlebell: 'each bell',
  machine: 'selectorised machines and cable stacks',
  added_load: 'weighted bodyweight (belt, vest, held weight)',
  assistance: 'assisted bodyweight (machine or band labels); a step removes assistance',
  plate_held: 'a single held plate',
  none: 'unloaded bodyweight, bands, suspension',
};

// ---------------------------------------------------------------------------------------------------------------
// TAX 2.4, 3 and 4.1: joints, coverage and the Hevy section; DESIGN.md 6a: movement tags
// ---------------------------------------------------------------------------------------------------------------
/** The 8 §5 regions in the order of 4.1 (10.2's level 3 breaks ties by region order). */
const JOINT_REGIONS = ['shoulder', 'elbow', 'wrist', 'neck', 'lower_back', 'hip', 'knee', 'ankle'];
/** TAX 2.4: "each 0 none, 1 low, 2 moderate, 3 high". */
const JOINT_STRESS_LEVELS = { 0: 'none', 1: 'low', 2: 'moderate', 3: 'high' };
/** TAX 3 (coverage.minOptions and minClasses, the low-skill and joint-friendly tests, the kits) and 4.1. */
const COVERAGE = {
  minOptions: 3,
  minClasses: 2,
  lowSkill: 'low',
  jointFriendly: { maxLevel: 2, maxRegionsAtMax: 1 },
  kit: 'minimal',
  advisoryKit: 'noWeights',
  briefClasses: ['barbell', 'dumbbell', 'cable', 'machine', 'smith', 'bodyweight', 'band', 'kettlebell'],
  skillLevels: ['low', 'moderate', 'high'],
};
const HEVY_MUSCLE_GROUPS = [
  'abdominals',
  'shoulders',
  'biceps',
  'triceps',
  'forearms',
  'quadriceps',
  'hamstrings',
  'calves',
  'glutes',
  'abductors',
  'adductors',
  'lats',
  'upper_back',
  'traps',
  'lower_back',
  'chest',
  'cardio',
  'neck',
  'full_body',
  'other',
];
const HEVY_EQUIPMENT = ['none', 'barbell', 'dumbbell', 'kettlebell', 'machine', 'plate', 'resistance_band', 'suspension', 'other'];
const HEVY_PLANNABLE_TYPES = ['weight_reps', 'reps_only', 'bodyweight_weighted', 'bodyweight_assisted', 'duration', 'short_distance_weight', 'weight_duration'];
/** TAX 4.1: "The fallback object lists the non-identity rows; every other anatomical group maps to the fine muscle of the same name." */
const FALLBACK_NON_IDENTITY = {
  shoulders: '@delts_unspecified',
  lower_back: 'erectors',
  abdominals: 'abs',
  quadriceps: 'quads',
  cardio: '@excluded',
  full_body: '@unattributed',
  other: '@unattributed',
};
const EQUIPMENT_TO_ITEM = {
  barbell: 'barbell',
  dumbbell: 'dumbbells',
  kettlebell: 'kettlebells',
  resistance_band: 'resistance_bands',
  suspension: 'suspension_trainer',
  plate: 'weight_plates',
  machine: '@machine',
  none: null,
  other: null,
};
/** DESIGN.md 6a "Taxonomy additions": the initial movement-tag list, by region. */
const MOVEMENT_TAGS = {
  shoulder: ['overhead_press', 'overhead_reach', 'horizontal_press', 'deep_shoulder_extension', 'hanging', 'fly', 'lateral_raise', 'upright_row', 'behind_neck'],
  elbow: ['elbow_flexion_loaded', 'elbow_extension_loaded', 'close_grip'],
  wrist: ['wrist_extension_loaded', 'grip_intensive'],
  neck: ['bar_on_back', 'neck_loaded'],
  lower_back: ['axial_load', 'spinal_flexion_loaded', 'hinge', 'spinal_extension_loaded', 'trunk_rotation_loaded'],
  hip: ['deep_hip_flexion', 'hip_thrust', 'hip_abduction', 'hip_adduction'],
  knee: ['deep_knee_flexion', 'knee_extension_open_chain', 'lunge', 'knee_flexion_loaded'],
  ankle: ['calf_raise', 'ankle_dorsiflexion_loaded', 'impact'],
};

describe('data/taxonomy.json: versions (TAX 4.1, DESIGN.md 6a)', () => {
  test('schemaVersion is 1, and taxonomyVersion is a 1.x minor version at or above 1.2.0 (the movement tags were added as one, then leg_press_horizontal, 8.1 change 128)', () => {
    assert.equal(TAXONOMY.schemaVersion, 1);
    const match = /^1\.(\d+)\.(\d+)$/.exec(TAXONOMY.taxonomyVersion);
    assert.ok(match, `taxonomyVersion ${TAXONOMY.taxonomyVersion} is 1.minor.patch`);
    assert.ok(Number(match[1]) >= 2, `taxonomyVersion ${TAXONOMY.taxonomyVersion} is at least 1.2.0`);
  });
});

describe('data/taxonomy.json: fine muscles (TAX 2.1)', () => {
  test('the 19 fine muscles with their Hevy group, major or minor role, volume tier and region', () => {
    const fields = ['hevyGroup', 'role', 'volumeTier', 'region'];
    assert.deepEqual(project(TAXONOMY.muscles, 'muscles', fields), muscleColumns([['hevyGroup', 2], ['role', 3], ['volumeTier', 4], ['region', 5]]));
  });

  test('12 major muscles, the ones a §6 rule names, and 6 large ones, the prime movers of the compound patterns (TAX 1, 2.1)', () => {
    const muscles = byId(TAXONOMY.muscles, 'muscles');
    const withValue = (field, value) => sorted([...muscles.values()].filter((m) => m[field] === value).map((m) => m.id));
    assert.deepEqual(withValue('role', 'major'), sorted(['chest', 'side_delts', 'rear_delts', 'lats', 'upper_back', 'biceps', 'triceps', 'abs', 'glutes', 'quads', 'hamstrings', 'calves']));
    assert.deepEqual(withValue('role', 'minor'), sorted(['front_delts', 'traps', 'forearms', 'erectors', 'abductors', 'adductors', 'neck']));
    assert.deepEqual(withValue('volumeTier', 'large'), sorted(['chest', 'lats', 'upper_back', 'quads', 'glutes', 'hamstrings']));
  });

  test('labels and what each muscle covers, as in the table', () => {
    assert.deepEqual(project(TAXONOMY.muscles, 'muscles', ['label', 'covers']), muscleColumns([['label', 0], ['covers', 1]]));
  });

  test('the 6 emphasis tags, each on its muscle; chest_upper is labelled as in 4.1', () => {
    assert.deepEqual(
      Object.fromEntries([...byId(TAXONOMY.emphasisTags, 'emphasisTags')].map(([id, tag]) => [id, tag.muscle])),
      EMPHASIS_TAGS,
    );
    assert.equal(byId(TAXONOMY.emphasisTags, 'emphasisTags').get('chest_upper').label, 'Upper chest (clavicular head)');
  });

  test('one bucket, delts_unspecified, under Hevy shoulders (2.1 regions, 4.1)', () => {
    assert.deepEqual(TAXONOMY.buckets, [{ id: 'delts_unspecified', hevyGroup: 'shoulders' }]);
  });

  test('the 9 regions partition the muscles, the shoulders holding the bucket', () => {
    const shipped = Object.fromEntries(
      Object.entries(TAXONOMY.regions).map(([id, r]) => [id, { muscles: sorted(r.muscles ?? []), buckets: sorted(r.buckets ?? []) }]),
    );
    const expected = Object.fromEntries(Object.entries(REGIONS).map(([id, r]) => [id, { muscles: sorted(r.muscles), buckets: sorted(r.buckets) }]));
    assert.deepEqual(shipped, expected);
  });

  test('the full-body rotation groups and the neglected groups', () => {
    assert.deepEqual(mapOfSets(TAXONOMY.fullBodyRotation), mapOfSets(ROTATION));
    assert.deepEqual(
      Object.fromEntries([...byId(TAXONOMY.neglectedGroups, 'neglectedGroups')].map(([id, g]) => [id, sorted(g.muscles)])),
      mapOfSets(NEGLECTED),
    );
  });

  test('every focus alias word names its muscles and preferred emphasis, and no word repeats', () => {
    const shipped = {};
    for (const alias of TAXONOMY.focusAliases) {
      for (const word of alias.words) {
        assert.ok(!Object.hasOwn(shipped, word), `the alias word "${word}" appears once`);
        shipped[word] = { muscles: sorted(alias.muscles), preferEmphasis: sorted(alias.preferEmphasis ?? []) };
      }
    }
    const expected = Object.fromEntries(
      Object.entries(FOCUS_WORDS).map(([word, [muscles, prefer = []]]) => [word, { muscles: sorted(muscles), preferEmphasis: sorted(prefer) }]),
    );
    assert.deepEqual(shipped, expected);
  });
});

describe('data/taxonomy.json: movement patterns (TAX 2.2)', () => {
  test('the 27 patterns with kind, balance side, full-body slot and allowed primaries', () => {
    const expected = table(
      Object.fromEntries(Object.entries(PATTERNS).map(([id, [, kind, side, slot, allowedPrimary]]) => [id, { kind, side, slot, allowedPrimary }])),
      ['allowedPrimary'],
    );
    assert.deepEqual(project(TAXONOMY.patterns, 'patterns', ['kind', 'side', 'slot', 'allowedPrimary'], ['allowedPrimary']), expected);
  });

  test('8 compound patterns, 1 carry, 3 trunk and 15 isolation patterns (TAX 1 item 3)', () => {
    const counts = {};
    for (const p of TAXONOMY.patterns) counts[p.kind] = (counts[p.kind] ?? 0) + 1;
    assert.deepEqual(counts, { compound: 8, carry: 1, trunk: 3, isolation: 15 });
  });

  test('balance sides follow the shoulder and the knee, every other pattern is neutral', () => {
    const bySide = {};
    for (const p of TAXONOMY.patterns) (bySide[p.side] ??= []).push(p.id);
    assert.deepEqual(mapOfSets(bySide), {
      push: sorted(['push_horizontal', 'push_vertical', 'shoulder_flexion', 'shoulder_horizontal_adduction']),
      pull: sorted(['pull_horizontal', 'pull_vertical', 'shoulder_horizontal_abduction', 'shoulder_extension']),
      knee: sorted(['squat', 'single_leg', 'knee_extension']),
      hip: sorted(['hinge', 'bridge', 'knee_flexion', 'hip_extension_isolation']),
      none: sorted(['carry', 'trunk_flexion', 'trunk_rotation', 'trunk_bracing', 'elbow_flexion', 'elbow_extension', 'shoulder_abduction', 'scapular_elevation', 'hip_abduction_adduction', 'plantar_flexion', 'wrist_and_grip', 'neck']),
    });
  });

  test('pattern labels, as in the table', () => {
    const expected = Object.fromEntries(Object.entries(PATTERNS).map(([id, [label]]) => [id, { label }]));
    assert.deepEqual(project(TAXONOMY.patterns, 'patterns', ['label']), expected);
  });

  test('the full-body slots and the lift families', () => {
    assert.deepEqual(mapOfSets(TAXONOMY.fullBodySlots), mapOfSets(FULL_BODY_SLOTS));
    assert.deepEqual(TAXONOMY.liftFamilies, LIFT_FAMILIES);
  });
});

describe('data/taxonomy.json: equipment (TAX 2.3)', () => {
  test('the 11 equipment classes with the Hevy values the cross-check accepts, the Hevy default and the default load class', () => {
    const expected = table(
      Object.fromEntries(
        Object.entries(EQUIPMENT_CLASSES).map(([id, [, hevyAccepted, hevyDefault, defaultLoadClass]]) => [id, { hevyAccepted, hevyDefault, defaultLoadClass }]),
      ),
      ['hevyAccepted'],
    );
    assert.deepEqual(project(TAXONOMY.equipmentClasses, 'equipmentClasses', ['hevyAccepted', 'hevyDefault', 'defaultLoadClass'], ['hevyAccepted']), expected);
  });

  test('what each equipment class covers, as in the table', () => {
    const expected = Object.fromEntries(Object.entries(EQUIPMENT_CLASSES).map(([id, [covers]]) => [id, { covers }]));
    assert.deepEqual(project(TAXONOMY.equipmentClasses, 'equipmentClasses', ['covers']), expected);
  });

  test('the 62 items with their status and the items each implies (leg_press_horizontal since taxonomy 1.2.0, DESIGN.md 8.1 change 128)', () => {
    const expected = table(
      Object.fromEntries(Object.entries(ITEMS).map(([id, [, status, implies]]) => [id, { status, implies }])),
      ['implies'],
    );
    assert.equal(Object.keys(ITEMS).length, 62, 'test setup: the design lists 62 items');
    assert.deepEqual(project(TAXONOMY.items, 'items', ['status', 'implies'], ['implies']), expected);
    assert.equal(byId(TAXONOMY.items, 'items').get('adjustable_bench').label, 'Adjustable bench', '4.1 labels the adjustable bench');
  });

  test('the items fall in the groups of the table: one group id per design group, with the ids the design pins', () => {
    const items = byId(TAXONOMY.items, 'items');
    const groupIdOf = {};
    for (const [id, [group]] of Object.entries(ITEMS)) {
      const shipped = items.get(id)?.group;
      if (Object.hasOwn(groupIdOf, group)) assert.equal(shipped, groupIdOf[group], `${id} is in the group of the other ${group} items`);
      else groupIdOf[group] = shipped;
    }
    assert.equal(new Set(Object.values(groupIdOf)).size, Object.keys(groupIdOf).length, `the design groups have distinct ids: ${JSON.stringify(groupIdOf)}`);
    for (const [group, id] of Object.entries(PINNED_GROUP_IDS)) assert.equal(groupIdOf[group], id, `the ${group} group is ${id}`);
  });

  test('the location presets and the minimal and no-weights kits', () => {
    const normalise = (presets) =>
      Object.fromEntries(Object.entries(presets).map(([id, p]) => [id, { ...p, statuses: sorted(p.statuses), ...(p.menu ? { menu: sorted(p.menu) } : {}) }]));
    assert.deepEqual(normalise(TAXONOMY.presets), normalise(PRESETS));
    assert.deepEqual(mapOfSets(TAXONOMY.kits), mapOfSets({ minimal: MINIMAL_KIT, noWeights: NO_WEIGHTS_KIT }));
  });

  test('the 10 load classes and what each applies to (the grids live in the rules file, DESIGN.md 8.1 change 11)', () => {
    assert.deepEqual(project(TAXONOMY.loadClasses, 'loadClasses', ['appliesTo']), Object.fromEntries(Object.entries(LOAD_CLASSES).map(([id, appliesTo]) => [id, { appliesTo }])));
  });
});

describe('data/taxonomy.json: joints, coverage and the Hevy section (TAX 2.4, 3, 4.1)', () => {
  test('the 8 joint regions of §5 in order, and the stress levels 0 to 3', () => {
    assert.deepEqual(TAXONOMY.jointRegions, JOINT_REGIONS);
    assert.deepEqual(TAXONOMY.jointStressLevels, JOINT_STRESS_LEVELS);
  });

  test('the coverage parameters: 3 options in 2 classes, low skill, joint-friendly at most one region at 2, the minimal kit, the 8 brief classes and the 3 skill levels', () => {
    assert.deepEqual({ ...TAXONOMY.coverage, briefClasses: sorted(TAXONOMY.coverage.briefClasses) }, { ...COVERAGE, briefClasses: sorted(COVERAGE.briefClasses) });
  });

  test("Hevy's muscle groups, equipment values, type aliases and plannable types", () => {
    assert.deepEqual(sorted(TAXONOMY.hevy.muscleGroups), sorted(HEVY_MUSCLE_GROUPS));
    assert.deepEqual(sorted(TAXONOMY.hevy.equipment), sorted(HEVY_EQUIPMENT));
    assert.deepEqual(TAXONOMY.hevy.typeAliases, { bodyweight_reps: 'bodyweight_weighted', bodyweight_assisted_reps: 'bodyweight_assisted' });
    assert.deepEqual(sorted(TAXONOMY.hevy.plannableTypes), sorted(HEVY_PLANNABLE_TYPES));
  });

  test('the history fallback maps all 20 muscle groups: the non-identity rows as listed, every other group to its own muscle', () => {
    const fallback = TAXONOMY.hevy.fallback;
    for (const key of Object.keys(fallback)) assert.ok(HEVY_MUSCLE_GROUPS.includes(key), `${key} is a Hevy muscle group`);
    const effective = Object.fromEntries(HEVY_MUSCLE_GROUPS.map((g) => [g, Object.hasOwn(fallback, g) ? fallback[g] : g]));
    const expected = Object.fromEntries(HEVY_MUSCLE_GROUPS.map((g) => [g, FALLBACK_NON_IDENTITY[g] ?? g]));
    assert.deepEqual(effective, expected);
    for (const [group, target] of Object.entries(expected)) {
      if (!target.startsWith('@')) assert.ok(Object.hasOwn(MUSCLES, target), `${group} falls back to the fine muscle ${target}`);
    }
  });

  test('the equipment-to-item map, the non-training and archived templates, and title matching', () => {
    assert.deepEqual(TAXONOMY.hevy.equipmentToItem, EQUIPMENT_TO_ITEM);
    assert.deepEqual(TAXONOMY.hevy.nonTrainingTemplates, ['79EF4E4F']);
    assert.deepEqual(sorted(TAXONOMY.hevy.archivedBuiltins), sorted(['4377A52A', '50C613D9', '7757171F', 'F2FCE72D']));
    assert.deepEqual(TAXONOMY.hevy.titleMatch, { normalize: 'NFC', trim: true, caseSensitive: true });
  });
});

describe('data/taxonomy.json: movement tags (DESIGN.md 6a)', () => {
  test('the reviewed list of movement tags, each in its region, each with a label', () => {
    const tags = byId(TAXONOMY.movementTags, 'movementTags');
    const byRegion = {};
    for (const [id, tag] of tags) {
      (byRegion[tag.region] ??= []).push(id);
      assert.ok(typeof tag.label === 'string' && tag.label.trim() !== '', `${id} has a label`);
    }
    assert.deepEqual(mapOfSets(byRegion), mapOfSets(MOVEMENT_TAGS));
  });
});
