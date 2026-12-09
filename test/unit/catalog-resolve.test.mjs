// Unit tests for normType and resolveEntries of engine/catalog/ (DESIGN.md 4.5; taxonomy-and-mapping.md T4, 4.3, 4.4,
// section 5 edge cases, worked example E9, test list items 5, 6 and 20; DECISIONS D-015; PLATFORM-FACTS H-EX-2, H-EX-5;
// REQUIREMENTS R-05-068, R-05-069, R-05-071, R-05-072, R-05-076, R-05-077, R-04-037). Every expected value comes from
// the design's worked examples or from applying T4 by hand, never from running the implementation.
//
// Readings where the design leaves the shape open: DESIGN.md 4.5 names the four files but not which file exports
// which function, so each export is looked up across them; `candidates` is read as the pool's template ids (a string,
// or an object carrying `templateId` or `id`); an unset `titleDrift` may be null or absent; `entries` and
// `templateToEntry` are compared by content (one test checks that they survive the JSON round trip of
// resolution.json). Ids, titles and types of built-ins are Hevy's public catalog (D-010); custom ids are synthetic.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

const CATALOG_MODULES = ['resolve', 'sync', 'links', 'search'];

async function catalogExport(name, first) {
  const problems = [];
  for (const file of [first, ...CATALOG_MODULES.filter((m) => m !== first)]) {
    try {
      const mod = await import(`../../engine/catalog/${file}.mjs`);
      if (typeof mod[name] === 'function') return mod[name];
      problems.push(`${file}.mjs does not export ${name}`);
    } catch (error) {
      problems.push(`${file}.mjs: ${error.message}`);
    }
  }
  throw new Error(`no engine/catalog module exports ${name}: ${problems.join('; ')}`);
}

const resolveEntries = await catalogExport('resolveEntries', 'resolve');
const normType = await catalogExport('normType', 'resolve');

// ---------------------------------------------------------------------------------------------------------------
// Toy taxonomy, written from taxonomy-and-mapping.md 2.1, 2.2, 2.3 and 4.1 (the hevy block is 4.1's, verbatim).

const READ_SIDE_TYPES = [
  'weight_reps', 'reps_only', 'bodyweight_weighted', 'bodyweight_assisted', 'duration', 'distance_duration',
  'short_distance_weight', 'floors_duration', 'steps_duration',
];
const PLANNABLE = ['weight_reps', 'reps_only', 'bodyweight_weighted', 'bodyweight_assisted', 'duration', 'short_distance_weight', 'weight_duration'];

const MUSCLE_ROWS = [
  ['chest', 'chest', 'major'], ['front_delts', 'shoulders', 'minor'], ['side_delts', 'shoulders', 'major'],
  ['rear_delts', 'shoulders', 'major'], ['lats', 'lats', 'major'], ['upper_back', 'upper_back', 'major'],
  ['traps', 'traps', 'minor'], ['biceps', 'biceps', 'major'], ['triceps', 'triceps', 'major'],
  ['forearms', 'forearms', 'minor'], ['abs', 'abdominals', 'major'], ['erectors', 'lower_back', 'minor'],
  ['glutes', 'glutes', 'major'], ['abductors', 'abductors', 'minor'], ['adductors', 'adductors', 'minor'],
  ['quads', 'quadriceps', 'major'], ['hamstrings', 'hamstrings', 'major'], ['calves', 'calves', 'major'],
  ['neck', 'neck', 'minor'],
];
const PATTERN_ROWS = [
  ['push_horizontal', 'compound', 'push', 'upper_push'], ['push_vertical', 'compound', 'push', 'upper_push'],
  ['pull_horizontal', 'compound', 'pull', 'upper_pull'], ['pull_vertical', 'compound', 'pull', 'upper_pull'],
  ['squat', 'compound', 'knee', 'knee_dominant'], ['single_leg', 'compound', 'knee', 'knee_dominant'],
  ['hinge', 'compound', 'hip', 'hip_dominant'], ['bridge', 'compound', 'hip', 'hip_dominant'],
  ['carry', 'carry', 'none', null], ['trunk_flexion', 'trunk', 'none', null], ['trunk_rotation', 'trunk', 'none', null],
  ['trunk_bracing', 'trunk', 'none', null], ['elbow_flexion', 'isolation', 'none', null],
  ['elbow_extension', 'isolation', 'none', null], ['shoulder_abduction', 'isolation', 'none', null],
  ['shoulder_flexion', 'isolation', 'push', null], ['shoulder_horizontal_abduction', 'isolation', 'pull', null],
  ['shoulder_horizontal_adduction', 'isolation', 'push', null], ['shoulder_extension', 'isolation', 'pull', null],
  ['scapular_elevation', 'isolation', 'none', null], ['knee_extension', 'isolation', 'knee', null],
  ['knee_flexion', 'isolation', 'hip', null], ['hip_extension_isolation', 'isolation', 'hip', null],
  ['hip_abduction_adduction', 'isolation', 'none', null], ['plantar_flexion', 'isolation', 'none', null],
  ['wrist_and_grip', 'isolation', 'none', null], ['neck', 'isolation', 'none', null],
];
const CLASS_ROWS = [
  ['barbell', 'barbell', ['barbell'], 'barbell'], ['dumbbell', 'dumbbell', ['dumbbell'], 'dumbbell'],
  ['kettlebell', 'kettlebell', ['kettlebell'], 'kettlebell'], ['cable', 'machine', ['machine'], 'machine'],
  ['machine', 'machine', ['machine'], 'machine'], ['smith', 'machine', ['machine'], 'plate_loaded'],
  ['bodyweight', 'none', ['none', 'machine', 'other'], 'added_load'], ['band', 'resistance_band', ['resistance_band', 'machine'], 'none'],
  ['suspension', 'suspension', ['suspension', 'other', 'none'], 'none'], ['plate', 'plate', ['plate'], 'plate_held'],
  ['other', 'other', ['other', 'none', 'machine'], null],
];

function makeTaxonomy() {
  const raw = {
    schemaVersion: 1,
    taxonomyVersion: '1.0.0',
    muscles: MUSCLE_ROWS.map(([id, hevyGroup, role]) => ({ id, label: id, hevyGroup, role })),
    patterns: PATTERN_ROWS.map(([id, kind, side, slot]) => ({ id, label: id, kind, side, slot })),
    equipmentClasses: CLASS_ROWS.map(([id, hevyDefault, hevyAccepted, defaultLoadClass]) => ({
      id, label: id, hevyDefault, hevyAccepted, defaultLoadClass,
    })),
    items: [],
    hevy: {
      muscleGroups: [
        'abdominals', 'shoulders', 'biceps', 'triceps', 'forearms', 'quadriceps', 'hamstrings', 'calves', 'glutes',
        'abductors', 'adductors', 'lats', 'upper_back', 'traps', 'lower_back', 'chest', 'cardio', 'neck', 'full_body', 'other',
      ],
      equipment: ['none', 'barbell', 'dumbbell', 'kettlebell', 'machine', 'plate', 'resistance_band', 'suspension', 'other'],
      typeAliases: { bodyweight_reps: 'bodyweight_weighted', bodyweight_assisted_reps: 'bodyweight_assisted' },
      plannableTypes: [...PLANNABLE],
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
  const index = (list) => new Map(list.map((x) => [x.id, x]));
  const muscles = index(raw.muscles);
  const patterns = index(raw.patterns);
  const items = index(raw.items);
  return {
    ...raw,
    muscle: (id) => muscles.get(id) ?? null,
    pattern: (id) => patterns.get(id) ?? null,
    item: (id) => items.get(id) ?? null,
  };
}

const TAXONOMY = makeTaxonomy();
const DB_VERSION = '0.9.0-toy';
const FETCHED_AT = '2026-11-24T09:00:00.000Z';
const ZERO_JOINTS = { shoulder: 0, elbow: 0, wrist: 0, neck: 0, lower_back: 0, hip: 0, knee: 0, ankle: 0 };

// ---------------------------------------------------------------------------------------------------------------
// Builders: toy entries (only the fields T4 reads matter; the others keep the 6a shape), catalogs, databases.

function baseEntry(id, hevy, extra = {}) {
  return {
    id,
    name: extra.name ?? id,
    status: 'active',
    hevy,
    muscles: { primary: extra.primary ?? ['chest'], secondary: [], emphasis: [] },
    movementPattern: extra.pattern ?? 'push_horizontal',
    unilateral: false,
    liftFamily: null,
    equipment: { class: extra.class ?? 'machine', requires: [['floor']], loadClass: null },
    skill: 'low',
    joints: { ...ZERO_JOINTS },
  };
}

function resolvedEntry(id, templateId, title, type, extra = {}) {
  return baseEntry(id, {
    status: 'resolved',
    templateId,
    title,
    type,
    verifiedAt: '2026-11-20',
    snapshot: { equipment: 'none', primary: 'other', secondary: [] },
    aliases: extra.aliases ?? [],
    reviewOk: [],
  }, extra);
}

function unresolvedEntry(id, customTitle, type, extra = {}) {
  return baseEntry(id, { status: 'unresolved', customTitle, type, reason: 'no built-in for this exercise' }, extra);
}

function template(id, title, type, isCustom, extra = {}) {
  return {
    id,
    title,
    type,
    primary_muscle_group: extra.primary ?? 'other',
    secondary_muscle_groups: extra.secondary ?? [],
    equipment: extra.equipment ?? 'none',
    is_custom: isCustom,
    thumbnail_url: null,
  };
}
const builtin = (id, title, type, extra) => template(id, title, type, false, extra);
const custom = (id, title, type, extra) => template(id, title, type, true, extra);
const catalogOf = (templates, fetchedAt = FETCHED_AT) => ({ fetchedAt, templates });
const emptyLinks = () => ({ entries: {}, aliases: {}, overrides: {} });

function byIdOrder(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function makeDb(entries, { order = 'sorted' } = {}) {
  const sorted = [...entries].sort(byIdOrder);
  const listed = order === 'reversed' ? [...sorted].reverse() : sorted;
  const byTemplate = new Map();
  for (const entry of sorted) {
    if (entry.hevy.status === 'resolved' && !byTemplate.has(entry.hevy.templateId)) byTemplate.set(entry.hevy.templateId, entry.id);
  }
  return {
    version: DB_VERSION,
    hash: 'sha256:toy',
    taxonomyVersion: '1.0.0',
    entries: new Map(listed.map((entry) => [entry.id, entry])),
    byTemplate,
    slices: [],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Readers for the Resolution of taxonomy-and-mapping.md 4.4.

function record(value) {
  return value instanceof Map ? Object.fromEntries(value) : value;
}

function resultOf(res, entryId) {
  const entries = record(res?.entries);
  assert.ok(entries !== null && typeof entries === 'object', 'the resolution has an entries record');
  assert.ok(Object.hasOwn(entries, entryId), `the resolution has no record for ${entryId}`);
  return entries[entryId];
}

function candidateIds(list) {
  assert.ok(Array.isArray(list), 'candidates is a list');
  return list.map((c) => (typeof c === 'string' ? c : c?.templateId ?? c?.id)).sort();
}

function expectEntry(res, entryId, expected) {
  const r = resultOf(res, entryId);
  for (const [key, value] of Object.entries(expected)) {
    if (key === 'candidates') assert.deepEqual(candidateIds(r.candidates), [...value].sort(), `${entryId}.candidates`);
    else if (key === 'titleDrift' && value === null) assert.equal(r.titleDrift ?? null, null, `${entryId}.titleDrift`);
    else assert.deepEqual(r[key], value, `${entryId}.${key}`);
  }
}

function templateToEntry(res) {
  const map = record(res?.templateToEntry);
  assert.ok(map !== null && typeof map === 'object', 'the resolution has a templateToEntry record');
  return { ...map };
}

function sortKeys(obj) {
  return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, obj[k]]));
}

function normalized(res) {
  const entries = record(res.entries);
  const out = {};
  for (const id of Object.keys(entries).sort()) {
    const r = entries[id];
    const unavailable = r.status === 'unavailable';
    out[id] = {
      status: r.status,
      via: unavailable ? null : r.via ?? null,
      templateId: unavailable ? null : r.templateId ?? null,
      reason: unavailable ? r.reason ?? null : null,
      titleDrift: r.titleDrift ?? null,
      candidates: Array.isArray(r.candidates) ? candidateIds(r.candidates) : [],
      keptBy: r.keptBy ?? null,
    };
  }
  return {
    taxonomyVersion: res.taxonomyVersion,
    dbVersion: res.dbVersion,
    catalogFetchedAt: res.catalogFetchedAt ?? null,
    entries: out,
    templateToEntry: sortKeys(templateToEntry(res)),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// E9: run-time resolution against a synthetic user catalog (taxonomy-and-mapping.md section 6).

const ID = Object.freeze({
  EXT_ROT: 'c0ffee00-e9e9-4000-8000-000000000001',
  PLANK_A: 'c0ffee00-e9e9-4000-8000-000000000002',
  PLANK_B: 'c0ffee00-e9e9-4000-8000-000000000003',
  REV_NORDIC: 'c0ffee00-e9e9-4000-8000-000000000004',
  CUSTOM_SQUAT: 'c0ffee00-e9e9-4000-8000-000000000005',
  MY_RAISE: 'c0ffee00-e9e9-4000-8000-000000000006',
});

function e9Entries() {
  return [
    resolvedEntry('lateral_raise_dumbbell', '422B08F1', 'Lateral Raise (Dumbbell)', 'weight_reps'),
    resolvedEntry('pallof_press_cable', 'CC55119B', 'Cable Core Palloff Press', 'weight_reps'),
    resolvedEntry('bulgarian_split_squat_db', '0000AAAA', 'Bulgarian Split Squat (Dumbbell)', 'weight_reps'),
    resolvedEntry('split_squat_lowercase', '0000BBBB', 'bulgarian split squat (dumbbell)', 'weight_reps'),
    resolvedEntry('pull_up_weighted', '729237D1', 'Pull Up (Weighted)', 'bodyweight_weighted'),
    resolvedEntry('sissy_squat', 'F5DEF1EB', 'Sissy Squat (Weighted)', 'bodyweight_weighted'),
    unresolvedEntry('external_rotation_cable', 'Cable External Rotation', 'weight_reps'),
    unresolvedEntry('adductor_side_plank', 'Adductor Side Plank', 'duration'),
    unresolvedEntry('reverse_nordic', 'Reverse Nordic', 'reps_only'),
    resolvedEntry('back_squat', 'D04AC939', 'Squat (Barbell)', 'weight_reps'),
    resolvedEntry('box_squat_barbell', '38FC1AB9', 'Box Squat (Barbell)', 'weight_reps', { aliases: ['F2FCE72D'] }),
  ];
}

function e9Catalog() {
  return catalogOf([
    builtin('422B08F1', 'Lateral Raise (Dumbbell)', 'weight_reps', { primary: 'shoulders', equipment: 'dumbbell' }),
    builtin('CC55119B', 'Cable Core Pallof Press', 'weight_reps', {
      primary: 'abdominals', secondary: ['chest', 'shoulders', 'triceps'], equipment: 'machine',
    }),
    builtin('B5D3A742', 'Bulgarian Split Squat (Dumbbell)', 'weight_reps', {
      primary: 'quadriceps', secondary: ['glutes', 'hamstrings'], equipment: 'dumbbell',
    }),
    builtin('729237D1', 'Pull Up (Weighted)', 'bodyweight_reps', {
      primary: 'lats', secondary: ['upper_back', 'biceps', 'forearms'], equipment: 'machine',
    }),
    builtin('F5DEF1EB', 'Sissy Squat (Weighted)', 'weight_reps', { primary: 'quadriceps' }),
    builtin('38FC1AB9', 'Box Squat (Barbell)', 'weight_reps', {
      primary: 'quadriceps', secondary: ['hamstrings', 'glutes'], equipment: 'barbell',
    }),
    custom(ID.EXT_ROT, 'Cable External Rotation', 'weight_reps', { primary: 'shoulders', equipment: 'machine' }),
    custom(ID.PLANK_A, 'Adductor Side Plank', 'duration', { primary: 'adductors' }),
    custom(ID.PLANK_B, 'Adductor Side Plank', 'duration', { primary: 'adductors' }),
    custom(ID.REV_NORDIC, 'Rev Nordic (my version)', 'reps_only', { primary: 'quadriceps' }),
    custom(ID.CUSTOM_SQUAT, 'Squat (Barbell)', 'weight_reps', { primary: 'quadriceps', equipment: 'barbell' }),
  ]);
}

function e9Links() {
  return {
    entries: { reverse_nordic: ID.REV_NORDIC },
    aliases: { [ID.EXT_ROT]: 'lateral_raise_dumbbell', [ID.MY_RAISE]: 'lateral_raise_dumbbell' },
    overrides: {},
  };
}

let e9Memo = null;
function e9() {
  e9Memo ??= resolveEntries(makeDb(e9Entries()), e9Catalog(), e9Links(), TAXONOMY);
  return e9Memo;
}

const E9_ROWS = [
  ['lateral_raise_dumbbell 422B08F1, same title: available via id, no drift', 'lateral_raise_dumbbell',
    { status: 'available', via: 'id', templateId: '422B08F1', titleDrift: null }],
  ['pallof_press_cable CC55119B, stored "Cable Core Palloff Press": available via id with titleDrift', 'pallof_press_cable',
    { status: 'available', via: 'id', templateId: 'CC55119B',
      titleDrift: { stored: 'Cable Core Palloff Press', live: 'Cable Core Pallof Press' } }],
  ['bulgarian_split_squat_db, stale id 0000AAAA: available via title_builtin to B5D3A742', 'bulgarian_split_squat_db',
    { status: 'available', via: 'title_builtin', templateId: 'B5D3A742' }],
  ['split_squat_lowercase, stale id, lower-case title: unavailable not_found (case-sensitive)', 'split_squat_lowercase',
    { status: 'unavailable', reason: 'not_found' }],
  ['pull_up_weighted 729237D1, catalog typed bodyweight_reps: available via id (normalised)', 'pull_up_weighted',
    { status: 'available', via: 'id', templateId: '729237D1' }],
  ['sissy_squat F5DEF1EB stored bodyweight_weighted, live weight_reps: unavailable type_changed', 'sissy_squat',
    { status: 'unavailable', reason: 'type_changed' }],
  ['external_rotation_cable, unresolved "Cable External Rotation": available via title_custom', 'external_rotation_cable',
    { status: 'available', via: 'title_custom', templateId: ID.EXT_ROT }],
  ['adductor_side_plank, unresolved, two custom templates share the title: unavailable ambiguous_title', 'adductor_side_plank',
    { status: 'unavailable', reason: 'ambiguous_title', candidates: [ID.PLANK_A, ID.PLANK_B] }],
  ['reverse_nordic, unresolved "Reverse Nordic" with a user link: available via user_link', 'reverse_nordic',
    { status: 'available', via: 'user_link', templateId: ID.REV_NORDIC }],
  ['back_squat D04AC939 absent, "Squat (Barbell)": available via title_custom (no built-in has the title)', 'back_squat',
    { status: 'available', via: 'title_custom', templateId: ID.CUSTOM_SQUAT }],
  ['box_squat_barbell 38FC1AB9 with alias F2FCE72D: available via id', 'box_squat_barbell',
    { status: 'available', via: 'id', templateId: '38FC1AB9' }],
];

describe('normType: create-side template types to read-side names (D-015, PLATFORM-FACTS H-EX-2)', () => {
  test('bodyweight_reps reads as bodyweight_weighted and bodyweight_assisted_reps as bodyweight_assisted', () => {
    assert.equal(normType('bodyweight_reps'), 'bodyweight_weighted');
    assert.equal(normType('bodyweight_assisted_reps'), 'bodyweight_assisted');
  });

  test('every read-side name, and weight_duration, is returned unchanged', () => {
    for (const type of [...READ_SIDE_TYPES, 'weight_duration']) assert.equal(normType(type), type, type);
  });

  test('an unknown name is not an error and never becomes a plannable type', () => {
    for (const type of ['mystery_type', 'rowing_meters', '']) {
      let out;
      assert.doesNotThrow(() => {
        out = normType(type);
      }, type);
      assert.equal(typeof out, 'string', type);
      assert.ok(!PLANNABLE.includes(out), `${type} must stay unsupported, got ${out}`);
    }
  });
});

describe('resolveEntries: taxonomy-and-mapping.md E9, one test per row', () => {
  for (const [name, entryId, expected] of E9_ROWS) {
    test(name, () => expectEntry(e9(), entryId, expected));
  }

  test('the resolution holds one record for every database entry, and nothing else', () => {
    assert.deepEqual(Object.keys(record(e9().entries)).sort(), e9Entries().map((e) => e.id).sort());
  });

  test('templateToEntry: entry templates, the database alias F2FCE72D, and only the user alias on a free template', () => {
    assert.deepEqual(sortKeys(templateToEntry(e9())), sortKeys({
      '422B08F1': 'lateral_raise_dumbbell',
      CC55119B: 'pallof_press_cable',
      B5D3A742: 'bulgarian_split_squat_db',
      '729237D1': 'pull_up_weighted',
      [ID.EXT_ROT]: 'external_rotation_cable',
      [ID.REV_NORDIC]: 'reverse_nordic',
      [ID.CUSTOM_SQUAT]: 'back_squat',
      '38FC1AB9': 'box_squat_barbell',
      F2FCE72D: 'box_squat_barbell',
      [ID.MY_RAISE]: 'lateral_raise_dumbbell',
    }));
  });

  test('the user alias on the "Cable External Rotation" template is ignored: external_rotation_cable holds it', () => {
    assert.equal(templateToEntry(e9())[ID.EXT_ROT], 'external_rotation_cable');
  });

  test('unavailable entries hold no template: the stored ids of sissy_squat and the stale entries are not mapped', () => {
    const map = templateToEntry(e9());
    for (const id of ['F5DEF1EB', '0000AAAA', '0000BBBB', 'D04AC939', ID.PLANK_A, ID.PLANK_B]) {
      assert.ok(!Object.hasOwn(map, id), `${id} must not be in templateToEntry`);
    }
  });

  test('the header carries the taxonomy version, the database version and the catalog fetch time (4.4, 6d)', () => {
    const res = e9();
    assert.equal(res.taxonomyVersion, '1.0.0');
    assert.equal(res.dbVersion, DB_VERSION);
    assert.equal(res.catalogFetchedAt, FETCHED_AT);
  });

  test('duplicates: bss_db_current stored as B5D3A742 keeps it; the title-matched entry becomes duplicate_template', () => {
    const entries = [...e9Entries(), resolvedEntry('bss_db_current', 'B5D3A742', 'Bulgarian Split Squat (Dumbbell)', 'weight_reps')];
    const res = resolveEntries(makeDb(entries), e9Catalog(), e9Links(), TAXONOMY);
    expectEntry(res, 'bss_db_current', { status: 'available', via: 'id', templateId: 'B5D3A742' });
    expectEntry(res, 'bulgarian_split_squat_db', { status: 'unavailable', reason: 'duplicate_template', keptBy: 'bss_db_current' });
    assert.equal(templateToEntry(res).B5D3A742, 'bss_db_current');
  });
});

describe('resolveEntries: local-only mode, catalog null (T4; DESIGN.md 4.5 and 5.2)', () => {
  const localOnly = () => resolveEntries(makeDb(e9Entries()), null, e9Links(), TAXONOMY);

  test('E9: lateral_raise_dumbbell is available_unverified and external_rotation_cable is unavailable no_catalog', () => {
    const res = localOnly();
    expectEntry(res, 'lateral_raise_dumbbell', { status: 'available_unverified', templateId: '422B08F1' });
    expectEntry(res, 'external_rotation_cable', { status: 'unavailable', reason: 'no_catalog' });
  });

  test('every resolved entry is available_unverified on its stored id; every unresolved one is unavailable no_catalog', () => {
    const res = localOnly();
    for (const entry of e9Entries()) {
      if (entry.hevy.status === 'resolved') {
        expectEntry(res, entry.id, { status: 'available_unverified', templateId: entry.hevy.templateId });
      } else {
        expectEntry(res, entry.id, { status: 'unavailable', reason: 'no_catalog' });
      }
    }
  });

  test('a user link does not make an unresolved entry available without a catalog', () => {
    expectEntry(localOnly(), 'reverse_nordic', { status: 'unavailable', reason: 'no_catalog' });
  });

  test('the header has no catalog fetch time', () => {
    const res = localOnly();
    assert.equal(res.catalogFetchedAt ?? null, null);
    assert.equal(res.dbVersion, DB_VERSION);
    assert.equal(res.taxonomyVersion, '1.0.0');
  });
});

describe('resolveEntries: the order of T4 (id, then user link, then exact title)', () => {
  test('an id hit wins even when the live title differs and another template has the stored title (R-05-068, R-05-071)', () => {
    const db = makeDb([resolvedEntry('face_pull', 'BE640BA0', 'Face Pull', 'weight_reps')]);
    const catalog = catalogOf([
      builtin('BE640BA0', 'Face Pull (Rope)', 'weight_reps'),
      builtin('FACE0002', 'Face Pull', 'weight_reps'),
    ]);
    const res = resolveEntries(db, catalog, emptyLinks(), TAXONOMY);
    expectEntry(res, 'face_pull', {
      status: 'available', via: 'id', templateId: 'BE640BA0', titleDrift: { stored: 'Face Pull', live: 'Face Pull (Rope)' },
    });
  });

  test('an id hit ignores a user link for the same entry', () => {
    const db = makeDb([resolvedEntry('face_pull', 'BE640BA0', 'Face Pull', 'weight_reps')]);
    const catalog = catalogOf([
      builtin('BE640BA0', 'Face Pull', 'weight_reps'),
      custom('c0ffee00-0001-4000-8000-000000000001', 'My Face Pull', 'weight_reps'),
    ]);
    const links = { ...emptyLinks(), entries: { face_pull: 'c0ffee00-0001-4000-8000-000000000001' } };
    expectEntry(resolveEntries(db, catalog, links, TAXONOMY), 'face_pull', { status: 'available', via: 'id', templateId: 'BE640BA0' });
  });

  test('a type change on the id never falls through to a user link or a title match (load maths depend on the type)', () => {
    const linked = 'c0ffee00-0002-4000-8000-000000000001';
    const sameTitle = 'c0ffee00-0002-4000-8000-000000000002';
    const db = makeDb([resolvedEntry('row_machine', 'ROW00001', 'Row Machine', 'weight_reps')]);
    const catalog = catalogOf([
      builtin('ROW00001', 'Row Machine', 'reps_only'),
      custom(linked, 'My Row', 'weight_reps'),
      custom(sameTitle, 'Row Machine', 'weight_reps'),
    ]);
    const links = { ...emptyLinks(), entries: { row_machine: linked } };
    expectEntry(resolveEntries(db, catalog, links, TAXONOMY), 'row_machine', { status: 'unavailable', reason: 'type_changed' });
  });

  test('a user link comes before an exact-title match when the stored id is missing', () => {
    const linked = 'c0ffee00-0003-4000-8000-000000000001';
    const db = makeDb([resolvedEntry('goblet_squat', 'DEAD0001', 'Goblet Squat', 'weight_reps')]);
    const catalog = catalogOf([builtin('3D0C7C75', 'Goblet Squat', 'weight_reps'), custom(linked, 'Goblet Squat (KB)', 'weight_reps')]);
    const links = { ...emptyLinks(), entries: { goblet_squat: linked } };
    expectEntry(resolveEntries(db, catalog, links, TAXONOMY), 'goblet_squat', { status: 'available', via: 'user_link', templateId: linked });
  });

  test('a link to a template missing from the catalog falls through to the exact title', () => {
    const titled = 'c0ffee00-0004-4000-8000-000000000001';
    const db = makeDb([unresolvedEntry('band_pull_apart', 'Band Pull Apart', 'weight_reps')]);
    const catalog = catalogOf([custom(titled, 'Band Pull Apart', 'weight_reps')]);
    const links = { ...emptyLinks(), entries: { band_pull_apart: 'c0ffee00-0004-4000-8000-00000000dead' } };
    expectEntry(resolveEntries(db, catalog, links, TAXONOMY), 'band_pull_apart', { status: 'available', via: 'title_custom', templateId: titled });
  });

  test('a link whose template has another type falls through; with no title match the entry is not_found', () => {
    const linked = 'c0ffee00-0005-4000-8000-000000000001';
    const db = makeDb([unresolvedEntry('band_pull_apart', 'Band Pull Apart', 'weight_reps')]);
    const catalog = catalogOf([custom(linked, 'Pull Apart (band)', 'reps_only')]);
    const links = { ...emptyLinks(), entries: { band_pull_apart: linked } };
    expectEntry(resolveEntries(db, catalog, links, TAXONOMY), 'band_pull_apart', { status: 'unavailable', reason: 'not_found' });
  });
});

describe('resolveEntries: exact-title matching (T4 step 3; section 5 edge cases)', () => {
  test('a built-in wins the title over custom templates, even two of them (R-04-037)', () => {
    const db = makeDb([unresolvedEntry('goblet_squat', 'Goblet Squat', 'weight_reps')]);
    const catalog = catalogOf([
      custom('c0ffee00-0006-4000-8000-000000000001', 'Goblet Squat', 'weight_reps'),
      builtin('3D0C7C75', 'Goblet Squat', 'weight_reps'),
      custom('c0ffee00-0006-4000-8000-000000000002', 'Goblet Squat', 'weight_reps'),
    ]);
    expectEntry(resolveEntries(db, catalog, emptyLinks(), TAXONOMY), 'goblet_squat', { status: 'available', via: 'title_builtin', templateId: '3D0C7C75' });
  });

  test('two built-ins with the exact title are ambiguous; custom templates with that title are not candidates', () => {
    const db = makeDb([resolvedEntry('twin_lift', 'DEAD0002', 'Twin Lift', 'weight_reps')]);
    const catalog = catalogOf([
      builtin('TWIN0001', 'Twin Lift', 'weight_reps'),
      builtin('TWIN0002', 'Twin Lift', 'weight_reps'),
      custom('c0ffee00-0007-4000-8000-000000000001', 'Twin Lift', 'weight_reps'),
    ]);
    expectEntry(resolveEntries(db, catalog, emptyLinks(), TAXONOMY), 'twin_lift', {
      status: 'unavailable', reason: 'ambiguous_title', candidates: ['TWIN0001', 'TWIN0002'],
    });
  });

  test('ambiguity is decided before the type: two custom templates, only one of the entry type, stay ambiguous', () => {
    const a = 'c0ffee00-0008-4000-8000-000000000001';
    const b = 'c0ffee00-0008-4000-8000-000000000002';
    const db = makeDb([unresolvedEntry('wall_slide', 'Wall Slide', 'reps_only')]);
    const catalog = catalogOf([custom(a, 'Wall Slide', 'reps_only'), custom(b, 'Wall Slide', 'duration')]);
    expectEntry(resolveEntries(db, catalog, emptyLinks(), TAXONOMY), 'wall_slide', { status: 'unavailable', reason: 'ambiguous_title', candidates: [a, b] });
  });

  test('a single title hit of another type is type_mismatch (the Sled Push case: the old id misses, the type decides)', () => {
    const db = makeDb([resolvedEntry('sled_push', '7757171F', 'Sled Push', 'duration')]);
    const catalog = catalogOf([builtin('AC0A1BF3', 'Sled Push', 'short_distance_weight', { primary: 'full_body', equipment: 'other' })]);
    expectEntry(resolveEntries(db, catalog, emptyLinks(), TAXONOMY), 'sled_push', { status: 'unavailable', reason: 'type_mismatch' });
  });

  test('titles are compared after NFC and outer trimming, case-sensitive and never fuzzy (R-05-069)', () => {
    const nfd = 'c0ffee00-0009-4000-8000-000000000001';
    const padded = 'c0ffee00-0009-4000-8000-000000000002';
    const airplane = 'c0ffee00-0009-4000-8000-000000000003';
    const db = makeDb([
      unresolvedEntry('nfc_entry', 'Café Squat', 'weight_reps'),
      unresolvedEntry('trim_entry', 'Wall Sit Hold', 'duration'),
      unresolvedEntry('padded_entry', '  Hip Airplane  ', 'reps_only'),
      unresolvedEntry('inner_space_entry', 'Hip  Airplane', 'reps_only'),
      unresolvedEntry('case_entry', 'hip airplane', 'reps_only'),
      unresolvedEntry('near_miss_entry', 'Hip Airplanes', 'reps_only'),
      resolvedEntry('stored_nfd_entry', 'DEAD0003', 'Café Row', 'weight_reps'),
    ]);
    const catalog = catalogOf([
      custom(nfd, 'Café Squat', 'weight_reps'),
      custom(padded, '  Wall Sit Hold\t', 'duration'),
      custom(airplane, 'Hip Airplane', 'reps_only'),
      builtin('ROW00002', 'Café Row', 'weight_reps'),
    ]);
    const res = resolveEntries(db, catalog, emptyLinks(), TAXONOMY);
    expectEntry(res, 'nfc_entry', { status: 'available', via: 'title_custom', templateId: nfd });
    expectEntry(res, 'trim_entry', { status: 'available', via: 'title_custom', templateId: padded });
    expectEntry(res, 'padded_entry', { status: 'available', via: 'title_custom', templateId: airplane });
    expectEntry(res, 'inner_space_entry', { status: 'unavailable', reason: 'not_found' });
    expectEntry(res, 'case_entry', { status: 'unavailable', reason: 'not_found' });
    expectEntry(res, 'near_miss_entry', { status: 'unavailable', reason: 'not_found' });
    expectEntry(res, 'stored_nfd_entry', { status: 'available', via: 'title_builtin', templateId: 'ROW00002' });
  });

  test('titleDrift ignores outer whitespace and NFC differences but reports a change of case', () => {
    const db = makeDb([
      resolvedEntry('drift_ws', 'DRFT0001', 'Café Press', 'weight_reps'),
      resolvedEntry('drift_case', 'DRFT0002', 'Cable Fly', 'weight_reps'),
    ]);
    const catalog = catalogOf([builtin('DRFT0001', ' Café Press ', 'weight_reps'), builtin('DRFT0002', 'Cable fly', 'weight_reps')]);
    const res = resolveEntries(db, catalog, emptyLinks(), TAXONOMY);
    expectEntry(res, 'drift_ws', { status: 'available', via: 'id', templateId: 'DRFT0001', titleDrift: null });
    expectEntry(res, 'drift_case', { status: 'available', via: 'id', templateId: 'DRFT0002', titleDrift: { stored: 'Cable Fly', live: 'Cable fly' } });
  });
});

describe('resolveEntries: template types (T4 typeOk; D-015; R-05-077)', () => {
  test('floors, steps, unknown and missing types make the entry unavailable without an error; weight_duration plans', () => {
    const db = makeDb([
      resolvedEntry('floors_by_id', 'TYPE0001', 'Stepper A', 'weight_reps'),
      resolvedEntry('steps_by_id', 'TYPE0002', 'Stepper B', 'duration'),
      resolvedEntry('unknown_by_id', 'TYPE0003', 'Odd Machine', 'weight_reps'),
      resolvedEntry('null_type_by_id', 'TYPE0004', 'Blank Machine', 'reps_only'),
      resolvedEntry('weight_duration_ok', 'TYPE0005', 'Loaded Hold', 'weight_duration'),
      resolvedEntry('floors_stored', 'TYPE0006', 'Stair Machine (Floors)', 'floors_duration'),
      unresolvedEntry('stairs_by_title', 'Stair Sprint', 'duration'),
    ]);
    const catalog = catalogOf([
      builtin('TYPE0001', 'Stepper A', 'floors_duration', { primary: 'cardio', equipment: 'machine' }),
      builtin('TYPE0002', 'Stepper B', 'steps_duration', { primary: 'cardio', equipment: 'machine' }),
      builtin('TYPE0003', 'Odd Machine', 'mystery_type'),
      builtin('TYPE0004', 'Blank Machine', null),
      builtin('TYPE0005', 'Loaded Hold', 'weight_duration'),
      builtin('TYPE0006', 'Stair Machine (Floors)', 'floors_duration', { primary: 'cardio', equipment: 'machine' }),
      custom('c0ffee00-0010-4000-8000-000000000001', 'Stair Sprint', 'floors_duration', { primary: 'cardio' }),
    ]);
    let res;
    assert.doesNotThrow(() => {
      res = resolveEntries(db, catalog, emptyLinks(), TAXONOMY);
    });
    expectEntry(res, 'floors_by_id', { status: 'unavailable', reason: 'type_changed' });
    expectEntry(res, 'steps_by_id', { status: 'unavailable', reason: 'type_changed' });
    expectEntry(res, 'unknown_by_id', { status: 'unavailable', reason: 'type_changed' });
    expectEntry(res, 'null_type_by_id', { status: 'unavailable', reason: 'type_changed' });
    expectEntry(res, 'weight_duration_ok', { status: 'available', via: 'id', templateId: 'TYPE0005' });
    expectEntry(res, 'floors_stored', { status: 'unavailable', reason: 'type_changed' });
    expectEntry(res, 'stairs_by_title', { status: 'unavailable', reason: 'type_mismatch' });
  });

  test('create-side spellings are normalised on the id path and on the title path', () => {
    const db = makeDb([
      resolvedEntry('band_pull_up', '56808FD2', 'Pull Up (Band)', 'bodyweight_assisted'),
      resolvedEntry('negative_pull_up', 'F60BDDF8', 'Negative Pull Up', 'bodyweight_weighted'),
      resolvedEntry('weighted_dip_mislabelled', '29472BE1', 'Chest Dip (Weighted)', 'bodyweight_weighted'),
      unresolvedEntry('weighted_step_up', 'Weighted Step Up', 'bodyweight_weighted'),
    ]);
    const catalog = catalogOf([
      builtin('56808FD2', 'Pull Up (Band)', 'bodyweight_assisted_reps', { primary: 'lats', equipment: 'resistance_band' }),
      builtin('F60BDDF8', 'Negative Pull Up', 'bodyweight_reps', { primary: 'lats' }),
      builtin('29472BE1', 'Chest Dip (Weighted)', 'bodyweight_assisted_reps', { primary: 'chest', equipment: 'machine' }),
      custom('c0ffee00-0011-4000-8000-000000000001', 'Weighted Step Up', 'bodyweight_reps', { primary: 'quadriceps' }),
    ]);
    const res = resolveEntries(db, catalog, emptyLinks(), TAXONOMY);
    expectEntry(res, 'band_pull_up', { status: 'available', via: 'id', templateId: '56808FD2' });
    expectEntry(res, 'negative_pull_up', { status: 'available', via: 'id', templateId: 'F60BDDF8' });
    expectEntry(res, 'weighted_dip_mislabelled', { status: 'unavailable', reason: 'type_changed' });
    expectEntry(res, 'weighted_step_up', { status: 'available', via: 'title_custom', templateId: 'c0ffee00-0011-4000-8000-000000000001' });
  });

  test('unknown muscle and equipment values in the catalog never fail resolution', () => {
    const db = makeDb([resolvedEntry('odd_meta', 'ODD00001', 'Odd Meta Lift', 'weight_reps')]);
    const catalog = catalogOf([builtin('ODD00001', 'Odd Meta Lift', 'weight_reps', { primary: 'tentacles', secondary: ['wings'], equipment: 'hoverboard' })]);
    expectEntry(resolveEntries(db, catalog, emptyLinks(), TAXONOMY), 'odd_meta', { status: 'available', via: 'id', templateId: 'ODD00001' });
  });
});

describe('resolveEntries: ids are opaque strings, never format-checked (test list item 6; H-EX-5; R-05-072)', () => {
  test('the non-hex built-in 32HKJ34K Walking Lunge resolves by id', () => {
    const db = makeDb([resolvedEntry('walking_lunge', '32HKJ34K', 'Walking Lunge', 'reps_only')]);
    const catalog = catalogOf([builtin('32HKJ34K', 'Walking Lunge', 'reps_only', { primary: 'quadriceps' })]);
    expectEntry(resolveEntries(db, catalog, emptyLinks(), TAXONOMY), 'walking_lunge', { status: 'available', via: 'id', templateId: '32HKJ34K' });
  });

  test('36-character custom ids resolve by exact title and by user link', () => {
    const tibialis = 'bfda897f-3734-4a6b-838e-d7128c2388de';
    const yRaise = 'b58f93c5-e752-4fa3-bb84-89e5dc516822';
    const db = makeDb([
      unresolvedEntry('wall_tibialis_raise', 'Wall Tibialis Raise', 'reps_only'),
      unresolvedEntry('incline_y_raise', 'Incline Y Raise', 'weight_reps'),
    ]);
    const catalog = catalogOf([custom(tibialis, 'Wall Tibialis Raise', 'reps_only'), custom(yRaise, 'Incline Cable Y Raise', 'weight_reps')]);
    const links = { ...emptyLinks(), entries: { incline_y_raise: yRaise } };
    const res = resolveEntries(db, catalog, links, TAXONOMY);
    expectEntry(res, 'wall_tibialis_raise', { status: 'available', via: 'title_custom', templateId: tibialis });
    expectEntry(res, 'incline_y_raise', { status: 'available', via: 'user_link', templateId: yRaise });
  });

  test('a one-character id and a long lower-case id resolve by id like any other', () => {
    const long = 'x'.repeat(48);
    const db = makeDb([resolvedEntry('short_id_entry', 'Z', 'Short Id Lift', 'weight_reps'), resolvedEntry('long_id_entry', long, 'Long Id Lift', 'reps_only')]);
    const catalog = catalogOf([builtin('Z', 'Short Id Lift', 'weight_reps'), builtin(long, 'Long Id Lift', 'reps_only')]);
    const res = resolveEntries(db, catalog, emptyLinks(), TAXONOMY);
    expectEntry(res, 'short_id_entry', { status: 'available', via: 'id', templateId: 'Z' });
    expectEntry(res, 'long_id_entry', { status: 'available', via: 'id', templateId: long });
  });
});

describe('resolveEntries: two available entries on one template (T4 duplicates)', () => {
  test('the entry resolved via id keeps the template although its entry id is larger', () => {
    const db = makeDb([
      unresolvedEntry('aaa_title_entry', 'Lateral Raise (Dumbbell)', 'weight_reps'),
      resolvedEntry('zzz_id_entry', '422B08F1', 'Lateral Raise (Dumbbell)', 'weight_reps'),
    ]);
    const catalog = catalogOf([builtin('422B08F1', 'Lateral Raise (Dumbbell)', 'weight_reps')]);
    const res = resolveEntries(db, catalog, emptyLinks(), TAXONOMY);
    expectEntry(res, 'zzz_id_entry', { status: 'available', via: 'id', templateId: '422B08F1' });
    expectEntry(res, 'aaa_title_entry', { status: 'unavailable', reason: 'duplicate_template', keptBy: 'zzz_id_entry' });
    assert.equal(templateToEntry(res)['422B08F1'], 'zzz_id_entry');
  });

  test('between two title matches the smaller entry id keeps the template', () => {
    const db = makeDb([
      unresolvedEntry('beta_title', 'Goblet Squat', 'weight_reps'),
      resolvedEntry('alpha_title', 'DEAD0004', 'Goblet Squat', 'weight_reps'),
    ]);
    const catalog = catalogOf([builtin('3D0C7C75', 'Goblet Squat', 'weight_reps')]);
    const res = resolveEntries(db, catalog, emptyLinks(), TAXONOMY);
    expectEntry(res, 'alpha_title', { status: 'available', via: 'title_builtin', templateId: '3D0C7C75' });
    expectEntry(res, 'beta_title', { status: 'unavailable', reason: 'duplicate_template', keptBy: 'alpha_title' });
  });

  test('a user link has no priority over a title match: the smaller entry id keeps the template', () => {
    const shared = 'c0ffee00-0012-4000-8000-000000000001';
    const db = makeDb([
      unresolvedEntry('m_link_entry', 'Band Pull Apart Mine', 'weight_reps'),
      unresolvedEntry('b_title_entry', 'My Band Pull Apart', 'weight_reps'),
    ]);
    const catalog = catalogOf([custom(shared, 'My Band Pull Apart', 'weight_reps')]);
    const links = { ...emptyLinks(), entries: { m_link_entry: shared } };
    const res = resolveEntries(db, catalog, links, TAXONOMY);
    expectEntry(res, 'b_title_entry', { status: 'available', via: 'title_custom', templateId: shared });
    expectEntry(res, 'm_link_entry', { status: 'unavailable', reason: 'duplicate_template', keptBy: 'b_title_entry' });
  });

  test('two entries stored with one id: the smaller id keeps it, and only the keeper contributes its aliases', () => {
    const db = makeDb([
      resolvedEntry('dup_b', '422B08F1', 'Lateral Raise (Dumbbell)', 'weight_reps', { aliases: ['ALIAS0B1'] }),
      resolvedEntry('dup_a', '422B08F1', 'Lateral Raise (Dumbbell)', 'weight_reps', { aliases: ['ALIAS0A1'] }),
    ]);
    const catalog = catalogOf([builtin('422B08F1', 'Lateral Raise (Dumbbell)', 'weight_reps')]);
    const res = resolveEntries(db, catalog, emptyLinks(), TAXONOMY);
    expectEntry(res, 'dup_a', { status: 'available', via: 'id', templateId: '422B08F1' });
    expectEntry(res, 'dup_b', { status: 'unavailable', reason: 'duplicate_template', keptBy: 'dup_a' });
    assert.deepEqual(sortKeys(templateToEntry(res)), sortKeys({ '422B08F1': 'dup_a', ALIAS0A1: 'dup_a' }));
  });

  test('three entries on one template all name the one keeper', () => {
    const db = makeDb([
      unresolvedEntry('tri_a', 'Triple Lift', 'weight_reps'),
      unresolvedEntry('tri_b', 'Triple Lift', 'weight_reps'),
      resolvedEntry('tri_c', 'TRIP0001', 'Triple Lift', 'weight_reps'),
    ]);
    const catalog = catalogOf([builtin('TRIP0001', 'Triple Lift', 'weight_reps')]);
    const res = resolveEntries(db, catalog, emptyLinks(), TAXONOMY);
    expectEntry(res, 'tri_c', { status: 'available', via: 'id', templateId: 'TRIP0001' });
    expectEntry(res, 'tri_a', { status: 'unavailable', reason: 'duplicate_template', keptBy: 'tri_c' });
    expectEntry(res, 'tri_b', { status: 'unavailable', reason: 'duplicate_template', keptBy: 'tri_c' });
  });
});

describe('resolveEntries: templateToEntry sources and their order (T4; test list item 20)', () => {
  test('a held template beats a database alias, a database alias beats a user alias, a free user alias applies', () => {
    const db = makeDb([
      resolvedEntry('holder_entry', 'AAAA0001', 'Holder Lift', 'weight_reps'),
      resolvedEntry('alias_entry', 'AAAA0002', 'Alias Lift', 'weight_reps', { aliases: ['AAAA0001', 'OLD00003'] }),
      resolvedEntry('other_entry', 'AAAA0004', 'Other Lift', 'weight_reps'),
    ]);
    const catalog = catalogOf([
      builtin('AAAA0001', 'Holder Lift', 'weight_reps'),
      builtin('AAAA0002', 'Alias Lift', 'weight_reps'),
      builtin('AAAA0004', 'Other Lift', 'weight_reps'),
    ]);
    const links = { ...emptyLinks(), aliases: { OLD00003: 'other_entry', FREE0005: 'other_entry', AAAA0002: 'other_entry' } };
    const res = resolveEntries(db, catalog, links, TAXONOMY);
    assert.deepEqual(sortKeys(templateToEntry(res)), sortKeys({
      AAAA0001: 'holder_entry',
      AAAA0002: 'alias_entry',
      AAAA0004: 'other_entry',
      OLD00003: 'alias_entry',
      FREE0005: 'other_entry',
    }));
  });

  test('a retired entry still resolves, so history under its template and aliases keeps its attribution (6a)', () => {
    const retired = { ...resolvedEntry('old_curl', 'CURL0001', 'Old Curl', 'weight_reps', { aliases: ['CURL0OLD'] }), status: 'retired' };
    const db = makeDb([retired]);
    const catalog = catalogOf([builtin('CURL0001', 'Old Curl', 'weight_reps', { primary: 'biceps' })]);
    const res = resolveEntries(db, catalog, emptyLinks(), TAXONOMY);
    expectEntry(res, 'old_curl', { status: 'available', via: 'id', templateId: 'CURL0001' });
    assert.deepEqual(sortKeys(templateToEntry(res)), { CURL0001: 'old_curl', CURL0OLD: 'old_curl' });
  });

  test('an unavailable entry contributes neither its template nor its database aliases', () => {
    const db = makeDb([resolvedEntry('changed_entry', 'BBBB0001', 'Changed Lift', 'weight_reps', { aliases: ['OLDB0002'] })]);
    const catalog = catalogOf([builtin('BBBB0001', 'Changed Lift', 'reps_only')]);
    const res = resolveEntries(db, catalog, emptyLinks(), TAXONOMY);
    expectEntry(res, 'changed_entry', { status: 'unavailable', reason: 'type_changed' });
    assert.deepEqual(templateToEntry(res), {});
  });
});

describe('resolveEntries: a pure, deterministic function', () => {
  test('its inputs are left unchanged', () => {
    const db = makeDb(e9Entries());
    const catalog = e9Catalog();
    const links = e9Links();
    const before = structuredClone({ db, catalog, links });
    resolveEntries(db, catalog, links, TAXONOMY);
    assert.deepEqual({ db, catalog, links }, before);
  });

  test('shuffled database and catalog order give the same resolution (ties go to the smaller id)', () => {
    const entries = [
      ...e9Entries(),
      resolvedEntry('bss_db_current', 'B5D3A742', 'Bulgarian Split Squat (Dumbbell)', 'weight_reps'),
      unresolvedEntry('aaa_title_entry', 'Box Squat (Barbell)', 'weight_reps'),
    ];
    const forward = resolveEntries(makeDb(entries), e9Catalog(), e9Links(), TAXONOMY);
    const shuffled = catalogOf([...e9Catalog().templates].reverse());
    const backward = resolveEntries(makeDb(entries, { order: 'reversed' }), shuffled, e9Links(), TAXONOMY);
    assert.deepEqual(normalized(backward), normalized(forward));
    expectEntry(forward, 'aaa_title_entry', { status: 'unavailable', reason: 'duplicate_template', keptBy: 'box_squat_barbell' });
  });

  test('a repeated call gives the same resolution', () => {
    const one = resolveEntries(makeDb(e9Entries()), e9Catalog(), e9Links(), TAXONOMY);
    const two = resolveEntries(makeDb(e9Entries()), e9Catalog(), e9Links(), TAXONOMY);
    assert.deepEqual(normalized(two), normalized(one));
  });

  test('the resolution survives the JSON round trip of resolution.json (6d)', () => {
    const res = e9();
    assert.deepEqual(normalized(JSON.parse(JSON.stringify(res))), normalized(res));
  });
});
