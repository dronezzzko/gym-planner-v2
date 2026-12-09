// Tests for engine/db/mapping-check.mjs mappingCheck and db-validate check V7: the build-time mapping check [TAX T3]
// in consistency mode and catalog mode, with every row and variant of the worked example E10 (section 7 items 3 and
// 4). REQUIREMENTS R-05-013, R-05-014, R-05-070 to R-05-072, R-05-093. Template ids, titles and metadata are Hevy's
// public built-ins (D-010). Expected results come from the design documents, never from the implementation.

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadDatabase, loadTaxonomy } from '../../engine/db/load.mjs';
import { validateDatabase } from '../../engine/db/validate.mjs';
import { mappingCheck } from '../../engine/db/mapping-check.mjs';

// ---------------------------------------------------------------------------------------------------------------
// Toy-database harness. S3-03 owns these test files and test/fixtures/db/ but no helper module, so every test/db file
// carries the same copy of this block. A toy database is a temporary repository root holding data/taxonomy.json (the
// shipped taxonomy unless a test changes it), schemas/ and data/exercises/ (the manifest and the eight slices of
// DESIGN.md section 3).
// ---------------------------------------------------------------------------------------------------------------
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURES = path.join(REPO, 'test', 'fixtures', 'db');
const readJsonFile = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const BASE = readJsonFile(path.join(FIXTURES, 'toy-base.json')).entries;
const REGISTRY = readJsonFile(path.join(FIXTURES, 'toy-registry.json'));
const RULES_RAW = readJsonFile(path.join(REPO, 'test', 'fixtures', 'engine', 'rules-defaults.json'));
const TAXONOMY_RAW = readJsonFile(path.join(REPO, 'data', 'taxonomy.json'));
const NOTES_EN_FILE = path.join(REPO, 'data', 'notes', 'en.json');
const NOTES_EN = fs.existsSync(NOTES_EN_FILE) ? readJsonFile(NOTES_EN_FILE) : null;
/** V8 and V10 load S4-12's renderer and S4-08's loader lazily and report `pending` until they exist (DESIGN.md 14.1). */
const RENDERER_PRESENT = fs.existsSync(path.join(REPO, 'engine', 'notes', 'render.mjs'));
const RULES_LOADER_PRESENT = fs.existsSync(path.join(REPO, 'engine', 'rules', 'load.mjs'));
const ALL_CHECKS = Array.from({ length: 12 }, (_, i) => `V${i + 1}`);
/** DESIGN.md section 3: the slice files and the taxonomy patterns each holds. */
const SLICES = {
  'push-horizontal': ['push_horizontal', 'shoulder_horizontal_adduction'],
  'push-vertical': ['push_vertical', 'shoulder_flexion', 'shoulder_abduction'],
  'pull-horizontal': ['pull_horizontal', 'shoulder_horizontal_abduction', 'scapular_elevation'],
  'pull-vertical': ['pull_vertical', 'shoulder_extension'],
  knee: ['squat', 'single_leg', 'knee_extension'],
  hip: ['hinge', 'bridge', 'knee_flexion', 'hip_extension_isolation', 'hip_abduction_adduction'],
  arms: ['elbow_flexion', 'elbow_extension', 'wrist_and_grip'],
  'trunk-calves-neck': ['trunk_flexion', 'trunk_rotation', 'trunk_bracing', 'carry', 'plantar_flexion', 'neck'],
};

let TMP = '';
before(() => {
  TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-planner-db-'));
});
after(() => {
  if (TMP) fs.rmSync(TMP, { recursive: true, force: true });
});

const clone = (value) => structuredClone(value);
const compareIds = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const entryOf = (entries, id) => {
  const found = entries.find((e) => e.id === id);
  if (!found) throw new Error(`test setup: no entry ${id}`);
  return found;
};
/** A copy of the toy base with `change(entries, byId)` applied. */
function baseWith(change) {
  const entries = clone(BASE);
  change?.(entries, (id) => entryOf(entries, id));
  return entries;
}

/** DESIGN.md 4.1 canonicalJson: keys sorted by code units, no whitespace, undefined dropped. */
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort(compareIds);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}
/** DESIGN.md 4.1 contentHash. */
const contentHashOf = (value) => `sha256:${createHash('sha256').update(canonical(value), 'utf8').digest('hex')}`;
/** DESIGN.md 6a: the database hash is contentHash of every entry, sorted by id. */
const databaseHash = (entries) => contentHashOf([...entries].sort((a, b) => compareIds(a.id, b.id)));

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

/**
 * The `Rules` object of DESIGN.md 4 (shared types): version, hash, get(key) and meta(key). They are not enumerable
 * and sit on a copy of the file's own fields, so code that reads the raw records (checkRuleSources does) also works.
 */
function makeRules(raw = RULES_RAW) {
  const rules = clone(raw);
  const known = (key) => {
    if (!Object.hasOwn(rules.parameters, key)) throw new Error(`unknown rules key ${key}`);
  };
  Object.defineProperties(rules, {
    version: { value: raw.rulesVersion },
    hash: { value: contentHashOf(raw) },
    get: { value: (key) => (known(key), rules.parameters[key].value) },
    meta: { value: (key) => (known(key), rules.parameters[key]) },
  });
  return deepFreeze(rules);
}
const RULES = makeRules();
/** A Rules object over the defaults with `change(raw)` applied. */
function rulesWith(change) {
  const raw = clone(RULES_RAW);
  change(raw);
  return makeRules(raw);
}

/** The statePaths shape (DESIGN.md 4.1): the toy root as repository root, state folders inside it. */
function pathsFor(root) {
  const state = path.join(root, 'state');
  return {
    root,
    plans: path.join(state, 'plans'),
    inbox: path.join(state, 'plans', '_inbox'),
    cache: path.join(state, '.cache'),
    secrets: path.join(state, '.secrets'),
    tmp: path.join(state, '.tmp'),
  };
}

const sliceFor = (pattern) => Object.keys(SLICES).find((name) => SLICES[name].includes(pattern));
const writeJsonFile = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');

/**
 * Writes a toy database and returns {root, manifest}. Entries go to the slice of their pattern (or `place[id]`),
 * sorted by id; the manifest records their real hash, one release and every id, so V12 holds unless `manifest`
 * (a function of the default manifest) changes it. `omit` leaves slice files out; `editSlice(name, slice)` may
 * replace a slice's content; `files` adds raw files (paths relative to the root).
 */
function writeDb({ entries = BASE, taxonomy = TAXONOMY_RAW, manifest, omit = [], place = {}, editSlice, files = {} } = {}) {
  const root = fs.mkdtempSync(path.join(TMP, 'db-'));
  const exercises = path.join(root, 'data', 'exercises');
  fs.mkdirSync(exercises, { recursive: true });
  fs.mkdirSync(path.join(root, 'schemas'));
  for (const name of fs.readdirSync(path.join(REPO, 'schemas'))) {
    fs.copyFileSync(path.join(REPO, 'schemas', name), path.join(root, 'schemas', name));
  }
  writeJsonFile(path.join(root, 'data', 'taxonomy.json'), taxonomy);
  const sorted = [...entries].sort((a, b) => compareIds(a.id, b.id));
  for (const e of sorted) {
    if (!(place[e.id] ?? sliceFor(e.movementPattern))) throw new Error(`test setup: no slice for ${e.id}`);
  }
  const hash = contentHashOf(sorted);
  let man = {
    schemaVersion: 1,
    databaseVersion: '1.0.0',
    contentHash: hash,
    taxonomyVersion: taxonomy.taxonomyVersion,
    registryVersion: REGISTRY.registry_version,
    slices: Object.keys(SLICES),
    releases: [{ databaseVersion: '1.0.0', contentHash: hash }],
    releasedIds: [...new Set(sorted.map((e) => e.id))].sort(compareIds),
  };
  if (manifest) man = manifest(man) ?? man;
  writeJsonFile(path.join(exercises, 'manifest.json'), man);
  for (const [name, patterns] of Object.entries(SLICES)) {
    if (omit.includes(name)) continue;
    let slice = {
      schemaVersion: 1,
      slice: name,
      patterns: [...patterns],
      entries: sorted.filter((e) => (place[e.id] ?? sliceFor(e.movementPattern)) === name),
    };
    if (editSlice) slice = editSlice(name, slice) ?? slice;
    writeJsonFile(path.join(exercises, `${name}.json`), slice);
  }
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), text, 'utf8');
  return { root, manifest: man };
}

/**
 * Loads a toy database the way db-validate does and validates it. With `checks` the load allows pending slices (the
 * `--checks` loop). Returns {report, db, taxonomy}, or {loadError} when loadDatabase throws DB_INVALID.
 */
async function run({ written, checks, catalog, library, rules = RULES, registry = REGISTRY, notesEn = NOTES_EN, allowPending } = {}) {
  const { root, manifest } = written ?? writeDb();
  const paths = pathsFor(root);
  const taxonomy = await loadTaxonomy(paths);
  const pending = allowPending ?? checks !== undefined;
  let db;
  try {
    db = await (pending ? loadDatabase(paths, taxonomy, { allowPending: true }) : loadDatabase(paths, taxonomy));
  } catch (error) {
    if (error?.code === 'DB_INVALID') return { loadError: error };
    throw error;
  }
  const input = { db, manifest: clone(manifest), taxonomy, rules, registry: clone(registry), notesEn };
  if (catalog !== undefined) input.catalog = clone(catalog);
  if (library !== undefined) input.library = clone(library);
  if (checks !== undefined) input.checks = [...checks];
  const report = await validateDatabase(input);
  return { report, db, taxonomy };
}

function textOf(value) {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
const errorText = (err) => `${err?.message ?? ''} ${textOf(err?.details)}`;
const show = (value) => textOf(value).slice(0, 3000);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function stringsIn(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringsIn(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) stringsIn(v, out);
  return out;
}
/** A problem names check V4 when one of its strings holds "V4" as a word (so V1 never matches V10 to V12). */
const namesCheck = (problem, check) => stringsIn(problem).some((s) => new RegExp(`\\b${check}\\b`).test(s));
/** A text or problem names an id when it holds it whole (push_up does not match push_up_weighted). */
const namesId = (value, id) =>
  new RegExp(`(^|[^A-Za-z0-9_])${escapeRe(id)}($|[^A-Za-z0-9_])`).test(typeof value === 'string' ? value : textOf(value));
const findProblems = (list, check, id) =>
  (list ?? []).filter((p) => namesCheck(p, check) && (id === undefined || namesId(p, id)));

/**
 * The run fails with an error of `check` (or of one of `anyCheck`) that names `id` (R-05-080: "names each failing
 * entry and check"). `loadOk` also accepts DB_INVALID from the loader, naming `id`, for problems a loader may refuse.
 */
function expectError(result, check, id, { loadOk = false, anyCheck } = {}) {
  const checks = anyCheck ?? [check];
  if (result.loadError) {
    assert.ok(loadOk, `loadDatabase threw ${result.loadError.code}: ${errorText(result.loadError)}; ${checks.join('/')} belongs to the report`);
    assert.equal(result.loadError.exit, 3, 'DB_INVALID is exit 3');
    if (id !== undefined) assert.ok(namesId(errorText(result.loadError), id), `DB_INVALID names ${id}: ${errorText(result.loadError)}`);
    return;
  }
  const { report } = result;
  assert.equal(report.pass, false, 'a run with an error does not pass');
  const hits = checks.flatMap((c) => findProblems(report.errors, c, id));
  assert.ok(hits.length > 0, `expected a ${checks.join(' or ')} error naming ${id ?? '(any)'}; errors: ${show(report.errors)}`);
}

/** The run loaded and reported no error of any of `checks` (naming `id`, when given). */
function expectNoError(result, checks, id) {
  assert.equal(result.loadError, undefined, `loadDatabase threw: ${result.loadError ? errorText(result.loadError) : ''}`);
  for (const check of checks) {
    const hits = findProblems(result.report.errors, check, id);
    assert.deepEqual(hits, [], `no ${check} error${id ? ` naming ${id}` : ''}`);
  }
}

/**
 * True when the report says `token` (a check, slice or id) is pending: the token sits in a list under a key that
 * says pending, in an object marked pending (a `pending: true` flag or a "pending" value), in a string that also says
 * pending, or is itself a key whose value says pending. The report's shape for this is not fixed by the design.
 */
function reportsPending(report, token) {
  let found = false;
  const visit = (node, key) => {
    if (found) return;
    if (typeof node === 'string') {
      found = /pending/i.test(node) && namesId(node, token);
      return;
    }
    if (Array.isArray(node)) {
      if (/pending/i.test(key) && node.some((item) => namesId(item, token))) found = true;
      else for (const item of node) visit(item, key);
      return;
    }
    if (node && typeof node === 'object') {
      const marked = Object.entries(node).some(([k, v]) => (/pending/i.test(k) && v === true) || (typeof v === 'string' && /^pending$/i.test(v)));
      if ((marked && namesId(node, token)) || (Object.hasOwn(node, token) && /pending/i.test(textOf(node[token])))) {
        found = true;
        return;
      }
      for (const [k, v] of Object.entries(node)) visit(v, k);
    }
  };
  visit(report, '');
  return found;
}

/**
 * For V8 and V10: with the module present the check must fail; without it the check may instead be reported
 * pending (DESIGN.md 14.1), and then it never passes a full run.
 */
function expectErrorOrPending(result, check, id, modulePresent) {
  if (modulePresent || result.loadError) return expectError(result, check, id);
  if (findProblems(result.report.errors, check, id).length > 0) return undefined;
  assert.ok(reportsPending(result.report, check), `${check} is either an error naming ${id} or reported pending: ${show(result.report)}`);
  return undefined;
}
// ---------------------------------------------------------------------------------------------------------------

const E10 = readJsonFile(path.join(FIXTURES, 'mapping-e10.json'));
const CATALOG = E10.catalog;
const LIBRARY = E10.library;

/** E10's entries with `change(e, list)` applied; e(id) finds an entry of the copy. */
function e10With(change = () => {}) {
  const list = clone(E10.entries);
  change((id) => entryOf(list, id), list);
  return list;
}

/** Runs V7 alone: consistency mode, or catalog mode with the fixture catalog and library. */
async function runV7(entries, mode, { catalog = CATALOG, library = LIBRARY } = {}) {
  const extra = mode === 'catalog' ? { catalog, library } : {};
  return run({ written: writeDb({ entries }), checks: ['V7'], ...extra });
}

const v7Errors = (result, id) => findProblems(result.report.errors, 'V7', id);
const v7Warnings = (result, id) => findProblems(result.report.warnings, 'V7', id);

function expectClean(result, id) {
  assert.equal(result.loadError, undefined, result.loadError && errorText(result.loadError));
  assert.deepEqual(v7Errors(result, id), [], `no V7 error for ${id}: ${show(result.report.errors)}`);
  assert.deepEqual(v7Warnings(result, id), [], `no V7 warning for ${id}: ${show(result.report.warnings)}`);
}
function expectV7Error(result, id) {
  expectError(result, 'V7', id);
}
function expectV7WarningOnly(result, id) {
  assert.equal(result.loadError, undefined, result.loadError && errorText(result.loadError));
  assert.deepEqual(v7Errors(result, id), [], `no V7 error for ${id}: ${show(result.report.errors)}`);
  assert.ok(v7Warnings(result, id).length > 0, `a V7 warning names ${id}: ${show(result.report.warnings)}`);
}

/** The treadmill row of E10, whose type the exercise schema also rejects, built on the farmers_walk entry. */
function treadmill(list) {
  const entry = clone(entryOf(list, 'farmers_walk'));
  Object.assign(entry, { id: 'treadmill_walk', name: 'Treadmill Walk', distanceCapM: null });
  entry.hevy = {
    status: 'resolved', templateId: '243710DE', title: 'Treadmill', type: 'distance_duration', verifiedAt: '2026-11-20',
    snapshot: { equipment: 'machine', primary: 'cardio', secondary: [] }, aliases: [], reviewOk: [],
  };
  entry.muscles = { primary: ['calves'], secondary: [], emphasis: [] };
  entry.equipment = { class: 'machine', requires: [['leg_press']], loadClass: null };
  return entry;
}

const dumbbellRaise = (id) => ({
  ...clone(entryOf(E10.entries, 'lateral_raise_typo')),
  id,
  name: `Lateral Raise ${id}`,
  hevy: {
    status: 'resolved', templateId: '422B08F1', title: 'Lateral Raise (Dumbbell)', type: 'weight_reps', verifiedAt: '2026-11-20',
    snapshot: { equipment: 'dumbbell', primary: 'shoulders', secondary: [] }, aliases: [], reviewOk: [],
  },
  equipment: { class: 'dumbbell', requires: [['dumbbells']], loadClass: null },
  smallestStep: { kg: 2.5, lb: 5, basis: 'the next dumbbell up' },
});

const boxSquat = (aliases) => (e, list) => {
  const entry = clone(entryOf(list, 'box_squat_old'));
  entry.id = 'box_squat_barbell';
  entry.hevy = { ...entry.hevy, templateId: '38FC1AB9', title: 'Box Squat (Barbell)', aliases };
  list.splice(list.findIndex((x) => x.id === 'box_squat_old'), 1, entry);
};

describe('V7 consistency mode (no catalog) on [TAX E10]', () => {
  let result;
  before(async () => {
    result = await runV7(e10With(), 'consistency');
  });

  test('runs V7 alone and fails on the errors', () => {
    assert.equal(result.loadError, undefined, result.loadError && errorText(result.loadError));
    assert.deepEqual([...result.report.ran], ['V7']);
    assert.equal(result.report.pass, false);
  });

  for (const id of ['face_pull', 'pallof_press_cable', 'pull_up_weighted', 'face_pull_stale', 'adductor_side_plank', 'glute_bridge_flagged']) {
    test(`${id} is clean`, () => expectClean(result, id));
  }

  test('box_squat_old: ERROR, it maps to an archived template (R-05-070)', () => expectV7Error(result, 'box_squat_old'));

  test('lateral_raise_typo: ERROR, no overlap between {shoulders} and {quadriceps}', () => expectV7Error(result, 'lateral_raise_typo'));

  test('farmers_walk: no error; a WARN for class dumbbell against Hevy equipment other', () => expectV7WarningOnly(result, 'farmers_walk'));

  test('dumbbell_row_upper_back: no error; a WARN, Hevy primary lats is not among the entry\'s muscles', () =>
    expectV7WarningOnly(result, 'dumbbell_row_upper_back'));

  test('the INFO line for farmers_walk (overlap skipped for full_body) is in the mapping report, not an error', () => {
    assert.ok(namesId(textOf(result.report.mapping), 'farmers_walk'), show(result.report.mapping));
  });
});

describe('V7 catalog mode (catalog and library) on [TAX E10]', () => {
  let result;
  before(async () => {
    result = await runV7(e10With(), 'catalog');
  });

  test('runs V7 alone and fails on the errors', () => {
    assert.equal(result.loadError, undefined, result.loadError && errorText(result.loadError));
    assert.deepEqual([...result.report.ran], ['V7']);
    assert.equal(result.report.pass, false);
  });

  for (const id of ['face_pull', 'pull_up_weighted', 'adductor_side_plank']) {
    test(`${id} is clean`, () => expectClean(result, id));
  }

  test('pull_up_weighted is clean although the library spells its type bodyweight_reps (R-05-093)', () => {
    assert.equal(LIBRARY.find((t) => t.id === '729237D1').exercise_type, 'bodyweight_reps');
    expectClean(result, 'pull_up_weighted');
  });

  test('pallof_press_cable: ERROR, title drift (keep the id, update the stored title; R-05-071)', () => expectV7Error(result, 'pallof_press_cable'));

  test('box_squat_old: ERROR, archived template', () => expectV7Error(result, 'box_squat_old'));

  test('lateral_raise_typo: ERROR, no overlap', () => expectV7Error(result, 'lateral_raise_typo'));

  test('face_pull_stale: ERROR, stale id; the exact title matches BE640BA0', () => {
    expectV7Error(result, 'face_pull_stale');
    assert.ok(v7Errors(result, 'face_pull_stale').some((p) => textOf(p).includes('BE640BA0')), show(v7Errors(result, 'face_pull_stale')));
  });

  test('glute_bridge_flagged: ERROR, flagged unresolved although built-in CDA23948 has this exact title', () => {
    expectV7Error(result, 'glute_bridge_flagged');
    assert.ok(v7Errors(result, 'glute_bridge_flagged').some((p) => textOf(p).includes('CDA23948')), show(v7Errors(result, 'glute_bridge_flagged')));
  });

  test('farmers_walk: WARN only', () => expectV7WarningOnly(result, 'farmers_walk'));

  test('dumbbell_row_upper_back: WARN only', () => expectV7WarningOnly(result, 'dumbbell_row_upper_back'));
});

describe('V7: the treadmill row (a type that is not plannable)', () => {
  for (const mode of ['consistency', 'catalog']) {
    test(`${mode} mode: ERROR, type not plannable`, async () => {
      const result = await runV7(e10With((e, list) => list.push(treadmill(list))), mode);
      expectError(result, 'V7', 'treadmill_walk', { loadOk: true });
    });
  }
});

describe('V7: the E10 variants', () => {
  for (const mode of ['consistency', 'catalog']) {
    test(`${mode} mode: dumbbell_row_upper_back acknowledged with reviewOk muscles prints nothing`, async () => {
      const result = await runV7(e10With((e) => {
        e('dumbbell_row_upper_back').hevy.reviewOk = [{ check: 'muscles', reason: 'the entry targets the upper back; Hevy files this row under lats' }];
      }), mode);
      expectClean(result, 'dumbbell_row_upper_back');
    });

    test(`${mode} mode: farmers_walk acknowledged with reviewOk equipment loses its WARN and keeps no error`, async () => {
      const plain = await runV7(e10With(), mode);
      const acknowledged = await runV7(e10With((e) => {
        e('farmers_walk').hevy.reviewOk = [{ check: 'equipment', reason: 'dumbbells are the usual implement; Hevy files it as other' }];
      }), mode);
      assert.deepEqual(v7Errors(acknowledged, 'farmers_walk'), []);
      assert.equal(v7Warnings(acknowledged, 'farmers_walk').length, v7Warnings(plain, 'farmers_walk').length - 1, show(acknowledged.report.warnings));
      assert.ok(namesId(textOf(acknowledged.report.mapping), 'farmers_walk'), 'the INFO line stays in the mapping report');
    });

    test(`${mode} mode: two entries on 422B08F1 give an ERROR on the second, naming the first`, async () => {
      const result = await runV7(e10With((e, list) => list.push(dumbbellRaise('raise_one'), dumbbellRaise('raise_two'))), mode);
      expectV7Error(result, 'raise_two');
      assert.ok(v7Errors(result, 'raise_two').some((p) => namesId(p, 'raise_one')), show(v7Errors(result, 'raise_two')));
    });

    test(`${mode} mode: box_squat_barbell 38FC1AB9 with the archived alias F2FCE72D is clean`, async () => {
      expectClean(await runV7(e10With(boxSquat(['F2FCE72D'])), mode), 'box_squat_barbell');
    });

    test(`${mode} mode: an alias that is another entry's template id is an ERROR`, async () => {
      const result = await runV7(e10With(boxSquat(['BE640BA0'])), mode);
      expectError(result, 'V7', 'box_squat_barbell');
    });

    test(`${mode} mode: an alias listed by two entries is an ERROR`, async () => {
      const result = await runV7(e10With((e, list) => {
        boxSquat(['F2FCE72D'])(e, list);
        e('face_pull').hevy.aliases = ['F2FCE72D'];
      }), mode);
      const hits = [...v7Errors(result, 'box_squat_barbell'), ...v7Errors(result, 'face_pull')];
      assert.ok(hits.length > 0, show(result.report.errors));
    });
  }

  test('consistency mode: face_pull with a stored snapshot without secondaries is clean', async () => {
    expectClean(await runV7(e10With((e) => { e('face_pull').hevy.snapshot.secondary = []; }), 'consistency'), 'face_pull');
  });

  test('catalog mode: face_pull with a stored snapshot without secondaries gets a WARN (re-verify the snapshot)', async () => {
    expectV7WarningOnly(await runV7(e10With((e) => { e('face_pull').hevy.snapshot.secondary = []; }), 'catalog'), 'face_pull');
  });

  test('catalog mode: an active built-in as alias (D04AC939 Squat (Barbell)) gets a WARN', async () => {
    expectV7WarningOnly(await runV7(e10With(boxSquat(['D04AC939'])), 'catalog'), 'box_squat_barbell');
  });

  test('catalog mode: an alias that is not a built-in of the library is an ERROR; consistency mode cannot tell', async () => {
    expectError(await runV7(e10With(boxSquat(['ZZZZ0000'])), 'catalog'), 'V7', 'box_squat_barbell');
    expectClean(await runV7(e10With(boxSquat(['ZZZZ0000'])), 'consistency'), 'box_squat_barbell');
  });

  test('catalog mode: an entry mapped to a custom template is an ERROR (R-05-072)', async () => {
    const result = await runV7(e10With((e) => {
      Object.assign(e('face_pull_stale').hevy, {
        templateId: 'b58f93c5-e752-4fa3-bb84-89e5dc516822',
        title: 'Incline Cable Y Raise',
        snapshot: { equipment: 'machine', primary: 'shoulders', secondary: ['upper_back', 'traps'] },
      });
    }), 'catalog');
    expectV7Error(result, 'face_pull_stale');
  });

  test('catalog mode: a stored type that differs from the catalog type is an ERROR (R-05-014)', async () => {
    const entries = e10With((e) => {
      const p = e('pull_up_weighted');
      p.hevy.type = 'reps_only';
      p.equipment.requires = [['pull_up_bar']];
      p.smallestStep = { kg: null, lb: null, basis: 'no load' };
    });
    expectV7Error(await runV7(entries, 'catalog'), 'pull_up_weighted');
    expectClean(await runV7(entries, 'consistency'), 'pull_up_weighted');
  });

  test('catalog mode: a catalog that spells the type create-side (bodyweight_reps) still matches (D-015)', async () => {
    const catalog = clone(CATALOG);
    catalog.templates.find((t) => t.id === '729237D1').type = 'bodyweight_reps';
    expectClean(await runV7(e10With(), 'catalog', { catalog }), 'pull_up_weighted');
  });

  test('catalog mode: a template the library marks archived is an ERROR', async () => {
    const library = clone(LIBRARY);
    library.find((t) => t.id === 'BE640BA0').is_archived = true;
    expectV7Error(await runV7(e10With(), 'catalog', { library }), 'face_pull');
  });

  test('catalog mode: a stale id whose title matches no built-in is an ERROR (no unique exact-title match)', async () => {
    const entries = e10With((e) => { e('face_pull_stale').hevy.title = 'Face Pull (Old)'; });
    expectV7Error(await runV7(entries, 'catalog'), 'face_pull_stale');
  });

  test('catalog mode: an unknown Hevy value in the catalog metadata is a WARN, never an error', async () => {
    const secondary = ['biceps', 'rotator_cuff'];
    const entries = e10With((e) => { e('face_pull').hevy.snapshot.secondary = [...secondary]; });
    const catalog = clone(CATALOG);
    catalog.templates.find((t) => t.id === 'BE640BA0').secondary_muscle_groups = [...secondary];
    expectV7WarningOnly(await runV7(entries, 'catalog', { catalog }), 'face_pull');
    expectClean(await runV7(entries, 'consistency'), 'face_pull');
  });

  test('the ids are opaque: a non-hex built-in id and a 36-character id are never format errors (H-EX-5)', async () => {
    for (const templateId of ['32HKJ34K', '0f1e2d3c-4b5a-4697-8899-aabbccddeeff']) {
      const entries = e10With((e) => { e('face_pull_stale').hevy.templateId = templateId; });
      expectClean(await runV7(entries, 'consistency'), 'face_pull_stale');
    }
  });
});

describe('V7 on the toy base', () => {
  test('consistency mode: no V7 error or warning', async () => {
    const result = await run({ checks: ['V7'] });
    expectNoError(result, ['V7']);
    assert.deepEqual(findProblems(result.report.warnings, 'V7'), []);
  });

  test('catalog mode: no V7 error or warning (every entry matches its built-in)', async () => {
    const result = await run({ checks: ['V7'], catalog: CATALOG, library: LIBRARY });
    expectNoError(result, ['V7']);
    assert.deepEqual(findProblems(result.report.warnings, 'V7'), []);
  });
});

describe('mappingCheck', () => {
  async function loadE10(entries = e10With()) {
    const paths = pathsFor(writeDb({ entries }).root);
    const taxonomy = await loadTaxonomy(paths);
    return { db: await loadDatabase(paths, taxonomy), taxonomy };
  }

  test('consistency mode needs no catalog and no cache folder (fresh clone, §12.1)', async () => {
    const { db, taxonomy } = await loadE10();
    const report = await mappingCheck(db, taxonomy, {});
    assert.equal(typeof report, 'object');
    assert.ok(report !== null);
    assert.ok(namesId(textOf(report), 'box_squat_old'), 'the archived mapping is reported');
  });

  test('is the report validateDatabase returns, in both modes', async () => {
    const written = writeDb({ entries: e10With() });
    const consistency = await run({ written, checks: ['V7'] });
    assert.deepEqual(consistency.report.mapping, await mappingCheck(consistency.db, consistency.taxonomy, {}));
    const catalogMode = await run({ written, checks: ['V7'], catalog: CATALOG, library: LIBRARY });
    assert.deepEqual(catalogMode.report.mapping, await mappingCheck(catalogMode.db, catalogMode.taxonomy, { catalog: clone(CATALOG), library: clone(LIBRARY) }));
  });

  test('catalog mode reports what consistency mode cannot see', async () => {
    const { db, taxonomy } = await loadE10();
    const consistency = await mappingCheck(db, taxonomy, {});
    const catalogMode = await mappingCheck(db, taxonomy, { catalog: clone(CATALOG), library: clone(LIBRARY) });
    assert.notDeepEqual(catalogMode, consistency);
    assert.ok(namesId(textOf(catalogMode), 'face_pull_stale'), show(catalogMode));
    assert.ok(namesId(textOf(catalogMode), 'glute_bridge_flagged'), show(catalogMode));
  });

  test('is deterministic and changes neither the database nor the catalog', async () => {
    const { db, taxonomy } = await loadE10();
    const entriesBefore = clone([...db.entries.values()]);
    const catalog = clone(CATALOG);
    const library = clone(LIBRARY);
    const first = await mappingCheck(db, taxonomy, { catalog, library });
    const second = await mappingCheck(db, taxonomy, { catalog, library });
    assert.deepEqual(first, second);
    assert.deepEqual([...db.entries.values()], entriesBefore);
    assert.deepEqual(catalog, CATALOG);
    assert.deepEqual(library, LIBRARY);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The mapping report (BRIEF §5 "fetch all templates ... and match by id, then by exact title"; R-05-067): the counts
// V7 gives, which db-validate prints under counts.mapping: the catalog's fetch date and template count, and the
// entries matched by id, by exact title and not at all.
// ---------------------------------------------------------------------------------------------------------------

describe('V7: the mapping report counts (R-05-067)', () => {
  // E10 in catalog mode, read from the cases above: by id, the clean face_pull and pull_up_weighted, the drifted
  // pallof_press_cable, the overlap-less lateral_raise_typo and the warned farmers_walk and dumbbell_row_upper_back;
  // by exact title, the stale face_pull_stale (BE640BA0) and the flagged glute_bridge_flagged (CDA23948); neither, the
  // archived box_squat_old and the flagged adductor_side_plank, which no built-in title matches.
  const BY_ID = ['face_pull', 'pallof_press_cable', 'lateral_raise_typo', 'farmers_walk', 'dumbbell_row_upper_back', 'pull_up_weighted'];
  const BY_TITLE = ['face_pull_stale', 'glute_bridge_flagged'];
  const NEITHER = ['box_squat_old', 'adductor_side_plank'];

  test('the three groups cover the E10 entries (test setup)', () => {
    assert.deepEqual([...BY_ID, ...BY_TITLE, ...NEITHER].sort(), E10.entries.map((e) => e.id).sort());
  });

  test('catalog mode: fetch date, templates read, and matched by id, by title and not at all', async () => {
    const result = await runV7(e10With(), 'catalog');
    const counts = result.report.mapping.counts;
    assert.deepEqual(counts, {
      mode: 'catalog',
      catalogFetchedAt: CATALOG.fetchedAt,
      catalogTemplates: CATALOG.templates.length,
      catalogBuiltins: CATALOG.templates.filter((t) => t.is_custom !== true).length,
      resolved: E10.entries.filter((e) => e.hevy.status === 'resolved').length,
      flaggedUnresolved: E10.entries.filter((e) => e.hevy.status === 'unresolved').length,
      matchedById: BY_ID.length,
      matchedByTitle: BY_TITLE.length,
      unresolved: NEITHER.length,
    });
    assert.deepEqual(result.report.counts.mapping, counts, 'validateDatabase prints the mapping counts with its counts');
  });

  test('a template array as the catalog has no fetch date but the same matches', async () => {
    const result = await runV7(e10With(), 'catalog', { catalog: clone(CATALOG.templates) });
    const counts = result.report.mapping.counts;
    assert.equal(counts.catalogFetchedAt, null);
    assert.equal(counts.catalogTemplates, CATALOG.templates.length);
    assert.deepEqual([counts.matchedById, counts.matchedByTitle, counts.unresolved], [BY_ID.length, BY_TITLE.length, NEITHER.length]);
  });

  test('consistency mode: no catalog numbers, the flagged entries as unresolved', async () => {
    const result = await runV7(e10With(), 'consistency');
    assert.deepEqual(result.report.mapping.counts, {
      mode: 'consistency',
      catalogFetchedAt: null,
      catalogTemplates: null,
      catalogBuiltins: null,
      resolved: 8,
      flaggedUnresolved: 2,
      matchedById: null,
      matchedByTitle: null,
      unresolved: 2,
    });
  });

  test('a run without V7 prints no mapping counts', async () => {
    const result = await run({ written: writeDb({ entries: e10With() }), checks: ['V1'] });
    assert.equal(result.report.counts.mapping, null);
  });
});
