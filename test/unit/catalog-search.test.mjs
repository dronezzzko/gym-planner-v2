// Unit tests for searchEntries and searchTemplates of engine/catalog/ (DESIGN.md 4.5 and 5.2 `exercise-search`;
// taxonomy-and-mapping.md 4.4; REQUIREMENTS R-02-017, R-05-076). Expected hits are worked out by hand from the toy
// database below, never from running the implementation.
//
// Readings where the design leaves the behaviour open, chosen to hold under any reasonable token match: matching is
// case-insensitive and splits on anything that is not a letter or digit (the CLI passes `--q` as a slug such as
// `incline-bench`); a multi-word query returns every entry that carries all of its words, ahead of any entry that
// carries only some of them; the Hevy title of an unresolved entry is its `customTitle`; `available` is true for the
// `available` and `available_unverified` statuses (local-only mode, DESIGN.md 5.2) and false for `unavailable`;
// the order of single-word hits is not specified, so hit sets are compared sorted. Every query word below is a whole
// word of its entries and no other entry has a word starting with it, so prefix and whole-word matching agree.
//
// `inDatabase` (DESIGN.md 5.2 `exercise-search --templates`) says whether a template of the user's catalog is one the
// database already covers. DESIGN.md 4.5's three-argument `searchTemplates` has no source for it; the module takes a
// fourth argument `{resolution, db}`. With the resolution it is membership of taxonomy-and-mapping.md T4's
// `templateToEntry`: the templates available entries hold (by id, user link or exact title), their database aliases and
// the user's confirmed aliases (`links.aliases`). With the database alone it is the stored template ids and aliases, so
// custom templates are never in it (H-EX-5). With neither, every hit says false (the module's stated contract).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

const CATALOG_MODULES = ['search', 'resolve', 'sync', 'links'];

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

const searchEntries = await catalogExport('searchEntries', 'search');
const searchTemplates = await catalogExport('searchTemplates', 'search');
const resolveEntries = await catalogExport('resolveEntries', 'resolve');

const ZERO_JOINTS = { shoulder: 0, elbow: 0, wrist: 0, neck: 0, lower_back: 0, hip: 0, knee: 0, ankle: 0 };

function entry(id, name, hevy, pattern, cls, skill, primary, secondary = []) {
  return {
    id,
    name,
    status: 'active',
    hevy,
    muscles: { primary, secondary, emphasis: [] },
    movementPattern: pattern,
    unilateral: false,
    liftFamily: null,
    equipment: { class: cls, requires: [['floor']], loadClass: null },
    skill,
    joints: { ...ZERO_JOINTS },
  };
}

function resolvedHevy(templateId, title, type = 'weight_reps') {
  return {
    status: 'resolved', templateId, title, type, verifiedAt: '2026-11-20',
    snapshot: { equipment: 'none', primary: 'other', secondary: [] }, aliases: [], reviewOk: [],
  };
}

const ENTRIES = [
  entry('bench_press_barbell', 'Bench Press (Barbell)', resolvedHevy('79D0BB3A', 'Bench Press (Barbell)'),
    'push_horizontal', 'barbell', 'moderate', ['chest'], ['triceps', 'front_delts']),
  entry('incline_press_dumbbell', 'Incline Dumbbell Press', resolvedHevy('07B38369', 'Incline Bench Press (Dumbbell)'),
    'push_horizontal', 'dumbbell', 'low', ['chest'], ['triceps', 'front_delts']),
  entry('push_up', 'Push-Up', resolvedHevy('392887AA', 'Push Up', 'reps_only'), 'push_horizontal', 'bodyweight', 'low',
    ['chest'], ['triceps', 'front_delts']),
  entry('lat_pulldown_cable', 'Lat Pulldown (Cable)', resolvedHevy('6A6C31A5', 'Lat Pulldown (Cable)'), 'pull_vertical',
    'cable', 'low', ['lats'], ['upper_back', 'biceps']),
  entry('lateral_raise_dumbbell', 'Lateral Raise (Dumbbell)', resolvedHevy('422B08F1', 'Lateral Raise (Dumbbell)'),
    'shoulder_abduction', 'dumbbell', 'low', ['side_delts']),
  entry('lateral_raise_cable', 'Cable Lateral Raise', resolvedHevy('BE289E45', 'Lateral Raise (Cable)'),
    'shoulder_abduction', 'cable', 'low', ['side_delts']),
  entry('squat_barbell', 'Back Squat', resolvedHevy('D04AC939', 'Squat (Barbell)'), 'squat', 'barbell', 'moderate',
    ['quads', 'glutes'], ['adductors', 'erectors']),
  entry('goblet_squat', 'Goblet Squat', resolvedHevy('3D0C7C75', 'Goblet Squat'), 'squat', 'dumbbell', 'low',
    ['quads', 'glutes'], ['adductors']),
  entry('face_pull', 'Face Pull', resolvedHevy('BE640BA0', 'Face Pull'), 'shoulder_horizontal_abduction', 'cable', 'low',
    ['rear_delts'], ['upper_back']),
  entry('copenhagen_plank', 'Copenhagen Plank',
    { status: 'unresolved', customTitle: 'Adductor Side Plank', type: 'duration', reason: 'no built-in adductor side plank' },
    'hip_abduction_adduction', 'bodyweight', 'moderate', ['adductors']),
];

function makeDb(entries = ENTRIES) {
  const sorted = [...entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    version: '0.9.0-toy',
    hash: 'sha256:toy',
    taxonomyVersion: '1.0.0',
    entries: new Map(sorted.map((e) => [e.id, e])),
    byTemplate: new Map(sorted.filter((e) => e.hevy.status === 'resolved').map((e) => [e.hevy.templateId, e.id])),
    slices: [],
  };
}

const UNAVAILABLE = {
  lateral_raise_cable: { status: 'unavailable', reason: 'type_changed' },
  copenhagen_plank: { status: 'unavailable', reason: 'not_found' },
};

function makeResolution({ localOnly = false } = {}) {
  const entries = {};
  for (const e of ENTRIES) {
    if (localOnly) {
      entries[e.id] = e.hevy.status === 'resolved'
        ? { status: 'available_unverified', via: 'id', templateId: e.hevy.templateId, titleDrift: null }
        : { status: 'unavailable', reason: 'no_catalog' };
    } else {
      entries[e.id] = UNAVAILABLE[e.id] ?? { status: 'available', via: 'id', templateId: e.hevy.templateId, titleDrift: null };
    }
  }
  const templateToEntry = {};
  for (const e of ENTRIES) if (entries[e.id].status !== 'unavailable') templateToEntry[e.hevy.templateId] = e.id;
  return {
    taxonomyVersion: '1.0.0',
    dbVersion: '0.9.0-toy',
    catalogFetchedAt: localOnly ? null : '2026-11-24T09:00:00.000Z',
    entries,
    templateToEntry,
  };
}

const DB = makeDb();
const RESOLUTION = makeResolution();
const BIG_LIMIT = 50;

function ids(hits) {
  assert.ok(Array.isArray(hits), 'searchEntries returns a list');
  return hits.map((h) => h.entryId).sort();
}

function search(q, limit = BIG_LIMIT, resolution = RESOLUTION) {
  return searchEntries(DB, resolution, q, limit);
}

describe('searchEntries: token match over the entry name and the Hevy title (DESIGN.md 4.5)', () => {
  test('one word finds the entries that carry it', () => {
    assert.deepEqual(ids(search({ text: 'goblet' })), ['goblet_squat']);
    assert.deepEqual(ids(search({ text: 'squat' })), ['goblet_squat', 'squat_barbell']);
  });

  test('matching ignores letter case', () => {
    assert.deepEqual(ids(search({ text: 'GOBLET' })), ['goblet_squat']);
    assert.deepEqual(ids(search({ text: 'Face' })), ['face_pull']);
  });

  test('a word found only in the entry name matches ("Back Squat", Hevy title "Squat (Barbell)")', () => {
    assert.deepEqual(ids(search({ text: 'back' })), ['squat_barbell']);
  });

  test('a word found only in the Hevy title matches ("Back Squat" is titled "Squat (Barbell)" in Hevy)', () => {
    assert.deepEqual(ids(search({ text: 'barbell' })), ['bench_press_barbell', 'squat_barbell']);
  });

  test('words split between the name and the Hevy title match ("Incline Dumbbell Press", "Incline Bench Press")', () => {
    const hits = search({ text: 'bench incline' });
    assert.ok(hits.length >= 1, 'at least one hit');
    assert.equal(hits[0].entryId, 'incline_press_dumbbell', 'the entry carrying both words comes first');
  });

  test('the customTitle of an unresolved entry is its Hevy title', () => {
    assert.deepEqual(ids(search({ text: 'adductor' })), ['copenhagen_plank']);
  });

  test('entries with every query word come first, and every other hit carries at least one of the words', () => {
    const hits = search({ text: 'lateral raise cable' });
    assert.ok(hits.length >= 1, 'at least one hit');
    assert.equal(hits[0].entryId, 'lateral_raise_cable');
    const words = ['lateral', 'raise', 'cable'];
    for (const hit of hits.slice(1)) {
      const e = ENTRIES.find((x) => x.id === hit.entryId);
      const text = `${e.name} ${e.hevy.title ?? e.hevy.customTitle}`.toLowerCase();
      assert.ok(words.some((w) => text.split(/[^a-z0-9]+/).some((t) => t.startsWith(w))), `${hit.entryId} carries a query word`);
    }
  });

  test('a slug with hyphens is split into words like the CLI flag value (`--q incline-bench`)', () => {
    const hits = search({ text: 'incline-bench' });
    assert.ok(hits.length >= 1, 'at least one hit');
    assert.equal(hits[0].entryId, 'incline_press_dumbbell');
    const all = ids(search({ text: 'lateral-raise' }));
    assert.deepEqual(all, ['lateral_raise_cable', 'lateral_raise_dumbbell']);
  });

  test('a query nothing matches returns an empty list', () => {
    assert.deepEqual(search({ text: 'zzzqqq' }), []);
  });
});

describe('searchEntries: filters by pattern, muscle and equipment class', () => {
  test('pattern alone lists every entry of the pattern', () => {
    assert.deepEqual(ids(search({ pattern: 'squat' })), ['goblet_squat', 'squat_barbell']);
    assert.deepEqual(ids(search({ pattern: 'push_horizontal' })), ['bench_press_barbell', 'incline_press_dumbbell', 'push_up']);
  });

  test('muscle alone lists the entries that train it as a primary', () => {
    assert.deepEqual(ids(search({ muscle: 'side_delts' })), ['lateral_raise_cable', 'lateral_raise_dumbbell']);
    assert.deepEqual(ids(search({ muscle: 'chest' })), ['bench_press_barbell', 'incline_press_dumbbell', 'push_up']);
  });

  test('equipment class alone lists the entries of that class', () => {
    assert.deepEqual(ids(search({ equipmentClass: 'dumbbell' })), ['goblet_squat', 'incline_press_dumbbell', 'lateral_raise_dumbbell']);
    assert.deepEqual(ids(search({ equipmentClass: 'cable' })), ['face_pull', 'lat_pulldown_cable', 'lateral_raise_cable']);
  });

  test('filters combine with each other and with the text', () => {
    assert.deepEqual(ids(search({ text: 'raise', equipmentClass: 'cable' })), ['lateral_raise_cable']);
    assert.deepEqual(ids(search({ text: 'goblet', pattern: 'squat' })), ['goblet_squat']);
    assert.deepEqual(ids(search({ pattern: 'squat', equipmentClass: 'barbell' })), ['squat_barbell']);
    assert.deepEqual(ids(search({ muscle: 'chest', equipmentClass: 'bodyweight' })), ['push_up']);
    assert.deepEqual(ids(search({ text: 'squat', pattern: 'push_horizontal' })), []);
  });

  test('an unknown pattern, muscle or class gives no hits and no error', () => {
    assert.deepEqual(search({ pattern: 'no_such_pattern' }), []);
    assert.deepEqual(search({ muscle: 'no_such_muscle' }), []);
    assert.deepEqual(search({ equipmentClass: 'no_such_class' }), []);
  });
});

describe('searchEntries: hits, availability and the limit', () => {
  test('a hit has exactly the SearchHit fields {entryId, name, pattern, class, skill, available}', () => {
    assert.deepEqual(search({ text: 'goblet' }), [
      { entryId: 'goblet_squat', name: 'Goblet Squat', pattern: 'squat', class: 'dumbbell', skill: 'low', available: true },
    ]);
  });

  test('unavailable entries are found and flagged available: false (R-05-076: the skill never proposes them as usable)', () => {
    const byId = Object.fromEntries(search({ pattern: 'shoulder_abduction' }).map((h) => [h.entryId, h]));
    assert.equal(byId.lateral_raise_cable.available, false);
    assert.equal(byId.lateral_raise_dumbbell.available, true);
    const [plank] = search({ text: 'copenhagen' });
    assert.deepEqual(plank, {
      entryId: 'copenhagen_plank', name: 'Copenhagen Plank', pattern: 'hip_abduction_adduction', class: 'bodyweight',
      skill: 'moderate', available: false,
    });
  });

  test('local-only mode: available_unverified entries are available, unresolved ones are not', () => {
    const local = makeResolution({ localOnly: true });
    for (const hit of search({ text: 'squat' }, BIG_LIMIT, local)) assert.equal(hit.available, true, hit.entryId);
    assert.equal(search({ text: 'lateral raise cable' }, BIG_LIMIT, local)[0].available, true);
    assert.equal(search({ text: 'copenhagen' }, BIG_LIMIT, local)[0].available, false);
  });

  test('the limit caps the hits; every capped hit is a real match', () => {
    const all = ids(search({ pattern: 'push_horizontal' }));
    const two = search({ pattern: 'push_horizontal' }, 2);
    assert.equal(two.length, 2);
    for (const hit of two) assert.ok(all.includes(hit.entryId), hit.entryId);
    assert.equal(new Set(two.map((h) => h.entryId)).size, 2, 'no entry twice');
    assert.equal(search({ pattern: 'push_horizontal' }, 1).length, 1);
    assert.equal(search({ pattern: 'push_horizontal' }, 3).length, 3);
  });

  test('every entry appears at most once even when several fields match', () => {
    const hits = search({ text: 'face pull' });
    assert.deepEqual(ids(hits).filter((id) => id === 'face_pull'), ['face_pull']);
  });

  test('the same query gives the same hits in the same order, and the inputs are left unchanged', () => {
    const before = structuredClone({ DB, RESOLUTION });
    const one = search({ text: 'raise' });
    const two = search({ text: 'raise' });
    assert.deepEqual(two, one);
    assert.deepEqual({ DB, RESOLUTION }, before);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// searchTemplates: the user's catalog, for templates outside the database (DESIGN.md 4.5; 5.2 `--templates`).

function template(id, title, type, isCustom) {
  return {
    id, title, type, primary_muscle_group: 'other', secondary_muscle_groups: [], equipment: 'none', is_custom: isCustom,
    thumbnail_url: null,
  };
}

const Y_RAISE = 'b58f93c5-e752-4fa3-bb84-89e5dc516822';
const TIBIALIS = 'bfda897f-3734-4a6b-838e-d7128c2388de';
const CATALOG = {
  fetchedAt: '2026-11-24T09:00:00.000Z',
  templates: [
    template('422B08F1', 'Lateral Raise (Dumbbell)', 'weight_reps', false),
    template('729237D1', 'Pull Up (Weighted)', 'bodyweight_weighted', false),
    template('1B2B1E7C', 'Pull Up', 'reps_only', false),
    template(Y_RAISE, 'Incline Cable Y Raise', 'weight_reps', true),
    template(TIBIALIS, 'Wall Tibialis Raise', 'reps_only', true),
    template('D04AC939', 'Squat (Barbell)', 'weight_reps', false),
  ],
};

function templateIds(hits) {
  assert.ok(Array.isArray(hits), 'searchTemplates returns a list');
  return hits.map((h) => h.templateId).sort();
}

describe('searchTemplates: the user\'s built-in and custom templates', () => {
  test('one word finds built-in and custom templates alike', () => {
    assert.deepEqual(templateIds(searchTemplates(CATALOG, { text: 'raise' }, BIG_LIMIT)), ['422B08F1', Y_RAISE, TIBIALIS].sort());
    assert.deepEqual(templateIds(searchTemplates(CATALOG, { text: 'tibialis' }, BIG_LIMIT)), [TIBIALIS]);
  });

  test('matching ignores letter case', () => {
    assert.deepEqual(templateIds(searchTemplates(CATALOG, { text: 'SQUAT' }, BIG_LIMIT)), ['D04AC939']);
  });

  test('a hit has exactly {templateId, title, type, isCustom, inDatabase}', () => {
    assert.deepEqual(searchTemplates(CATALOG, { text: 'tibialis' }, BIG_LIMIT, { resolution: RESOLUTION }), [
      { templateId: TIBIALIS, title: 'Wall Tibialis Raise', type: 'reps_only', isCustom: true, inDatabase: false },
    ]);
    assert.deepEqual(searchTemplates(CATALOG, { text: 'squat' }, BIG_LIMIT, { resolution: RESOLUTION }), [
      { templateId: 'D04AC939', title: 'Squat (Barbell)', type: 'weight_reps', isCustom: false, inDatabase: true },
    ]);
  });

  test('a two-word query finds both pull-up templates with the catalog\'s type and isCustom from is_custom', () => {
    const hits = searchTemplates(CATALOG, { text: 'pull up' }, BIG_LIMIT);
    assert.deepEqual(templateIds(hits), ['1B2B1E7C', '729237D1']);
    const byId = Object.fromEntries(hits.map((h) => [h.templateId, h]));
    assert.equal(byId['729237D1'].type, 'bodyweight_weighted');
    assert.equal(byId['729237D1'].title, 'Pull Up (Weighted)');
    assert.equal(byId['1B2B1E7C'].type, 'reps_only');
    assert.equal(byId['729237D1'].isCustom, false);
    assert.equal(searchTemplates(CATALOG, { text: 'incline' }, BIG_LIMIT)[0].isCustom, true);
  });

  test('the limit caps the hits, and a query nothing matches returns an empty list', () => {
    const one = searchTemplates(CATALOG, { text: 'raise' }, 1);
    assert.equal(one.length, 1);
    assert.ok(['422B08F1', Y_RAISE, TIBIALIS].includes(one[0].templateId));
    assert.deepEqual(searchTemplates(CATALOG, { text: 'zzzqqq' }, BIG_LIMIT), []);
  });

  test('the catalog is left unchanged', () => {
    const before = structuredClone(CATALOG);
    searchTemplates(CATALOG, { text: 'pull up' }, BIG_LIMIT);
    assert.deepEqual(CATALOG, before);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// inDatabase. Every template below has the word "raise", so one query finds all six. SYN00A01 and SYN00A02 are
// synthetic active built-ins (an active built-in may be a database alias: [TAX T3] only warns); MY_RAISE is the user's
// own template, which the user confirmed as an alias of lateral_raise_dumbbell.

const MY_RAISE = 'c0ffee00-5ea7-4000-8000-000000000001';
const SEATED_RAISE = 'SYN00A01';
const FRONT_RAISE = 'SYN00A02';

const MEMBERSHIP_ENTRIES = [
  entry('lateral_raise_dumbbell', 'Lateral Raise (Dumbbell)',
    { ...resolvedHevy('422B08F1', 'Lateral Raise (Dumbbell)'), aliases: [SEATED_RAISE] },
    'shoulder_abduction', 'dumbbell', 'low', ['side_delts']),
  entry('incline_y_raise', 'Incline Cable Y Raise',
    { status: 'unresolved', customTitle: 'Incline Cable Y Raise', type: 'weight_reps', reason: 'no built-in Y raise' },
    'shoulder_abduction', 'cable', 'low', ['side_delts']),
];

const MEMBERSHIP_CATALOG = {
  fetchedAt: '2026-11-24T09:00:00.000Z',
  templates: [
    template('422B08F1', 'Lateral Raise (Dumbbell)', 'weight_reps', false),
    template(SEATED_RAISE, 'Seated Lateral Raise (Dumbbell)', 'weight_reps', false),
    template(FRONT_RAISE, 'Front Raise (Dumbbell)', 'weight_reps', false),
    template(MY_RAISE, 'My Raise', 'weight_reps', true),
    template(Y_RAISE, 'Incline Cable Y Raise', 'weight_reps', true),
    template(TIBIALIS, 'Wall Tibialis Raise', 'reps_only', true),
  ],
};

const MEMBERSHIP_LINKS = { entries: {}, aliases: { [MY_RAISE]: 'lateral_raise_dumbbell' }, overrides: {} };

// [TAX T4] applied by hand: both entries are available, lateral_raise_dumbbell via id and incline_y_raise via its exact
// custom title; templateToEntry takes their templates, then the database alias, then the user's alias.
const MEMBERSHIP_RESOLUTION = {
  taxonomyVersion: '1.0.0',
  dbVersion: '0.9.0-toy',
  catalogFetchedAt: '2026-11-24T09:00:00.000Z',
  entries: {
    incline_y_raise: { status: 'available', via: 'title_custom', templateId: Y_RAISE, titleDrift: null },
    lateral_raise_dumbbell: { status: 'available', via: 'id', templateId: '422B08F1', titleDrift: null },
  },
  templateToEntry: {
    '422B08F1': 'lateral_raise_dumbbell',
    [Y_RAISE]: 'incline_y_raise',
    [SEATED_RAISE]: 'lateral_raise_dumbbell',
    [MY_RAISE]: 'lateral_raise_dumbbell',
  },
};

const IN_DATABASE_BY_RESOLUTION = {
  '422B08F1': true,
  [SEATED_RAISE]: true,
  [MY_RAISE]: true,
  [Y_RAISE]: true,
  [TIBIALIS]: false,
  [FRONT_RAISE]: false,
};

const TOY_TAXONOMY = {
  schemaVersion: 1,
  taxonomyVersion: '1.0.0',
  muscles: [],
  patterns: [],
  equipmentClasses: [],
  items: [],
  hevy: {
    typeAliases: { bodyweight_reps: 'bodyweight_weighted', bodyweight_assisted_reps: 'bodyweight_assisted' },
    plannableTypes: ['weight_reps', 'reps_only', 'bodyweight_weighted', 'bodyweight_assisted', 'duration', 'short_distance_weight', 'weight_duration'],
    nonTrainingTemplates: ['79EF4E4F'],
    archivedBuiltins: ['4377A52A', '50C613D9', '7757171F', 'F2FCE72D'],
    titleMatch: { normalize: 'NFC', trim: true, caseSensitive: true },
  },
};

function membership(hits) {
  assert.ok(Array.isArray(hits), 'searchTemplates returns a list');
  return Object.fromEntries(hits.map((h) => [h.templateId, h.inDatabase]));
}

describe('searchTemplates: inDatabase (DESIGN.md 5.2 `--templates`; taxonomy-and-mapping.md T4 templateToEntry)', () => {
  test('with the resolution: held templates, a database alias and the user\'s alias are in the database; other templates are not', () => {
    const hits = searchTemplates(MEMBERSHIP_CATALOG, { text: 'raise' }, BIG_LIMIT, { resolution: MEMBERSHIP_RESOLUTION });
    assert.deepEqual(membership(hits), IN_DATABASE_BY_RESOLUTION);
  });

  test('the resolution resolveEntries builds from the database, the catalog and the links gives the same answer', () => {
    const resolution = resolveEntries(makeDb(MEMBERSHIP_ENTRIES), MEMBERSHIP_CATALOG, MEMBERSHIP_LINKS, TOY_TAXONOMY);
    const hits = searchTemplates(MEMBERSHIP_CATALOG, { text: 'raise' }, BIG_LIMIT, { resolution });
    assert.deepEqual(membership(hits), IN_DATABASE_BY_RESOLUTION);
  });

  test('with the database alone: its stored template ids and aliases are in it; custom templates and the user\'s alias are not (H-EX-5)', () => {
    const hits = searchTemplates(MEMBERSHIP_CATALOG, { text: 'raise' }, BIG_LIMIT, { db: makeDb(MEMBERSHIP_ENTRIES) });
    assert.deepEqual(membership(hits), {
      '422B08F1': true,
      [SEATED_RAISE]: true,
      [MY_RAISE]: false,
      [Y_RAISE]: false,
      [TIBIALIS]: false,
      [FRONT_RAISE]: false,
    });
  });

  test('the three-argument form of DESIGN.md 4.5 has no source: every hit says false, the database\'s own templates included', () => {
    const hits = searchTemplates(MEMBERSHIP_CATALOG, { text: 'raise' }, BIG_LIMIT);
    assert.deepEqual(membership(hits), Object.fromEntries(Object.keys(IN_DATABASE_BY_RESOLUTION).map((id) => [id, false])));
  });
});
