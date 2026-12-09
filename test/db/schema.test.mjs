// Tests for engine/db/load.mjs (loadTaxonomy, loadDatabase, including the runtime load's refusal of an invalid
// database) and the db-validate checks V1 (manifest, entry schema, slices, stray files) and V2 (taxonomy self-check
// [TAX T1]), on loaded files and through the db-validate script, which reports a taxonomy or database that does not
// load under V2 or V1 instead of throwing: DESIGN.md 4.16, 6a and 14.1, docs/design/taxonomy-and-mapping.md T1 and
// section 7 item 1, REQUIREMENTS R-05-006, R-05-008, R-05-010, R-05-080, R-05-081, R-05-092. Expected results come from
// the design documents, never from the implementation.

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadDatabase, loadTaxonomy } from '../../engine/db/load.mjs';
import { validateDatabase } from '../../engine/db/validate.mjs';
import * as validateModule from '../../engine/db/validate.mjs';
import { EngineError } from '../../engine/util/errors.mjs';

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

// ---------------------------------------------------------------------------------------------------------------
// The §5 validation script on a toy repository (shared by schema, sources and report tests). DESIGN.md 4.16 gives
// engine/db/ the script itself (db-validate) but lists no export for it; engine/db/validate.mjs exports it as
// runDbValidate(paths, opts?: {checks}), which the CLI's db-validate wraps. The script reports a file that does not
// load as a failure of its check and exits 1 (4.16 "db-validate reports and exits 1"; [TAX T1] "exits 1 on any
// violation"; R-05-080); it never throws DB_INVALID or TAXONOMY_INVALID, which would exit 3 (section 5.1).
// ---------------------------------------------------------------------------------------------------------------

/** Writes `value` at `rel` under `root`: an object as JSON, a string as it is (a file that is not JSON), null not at all. */
function writeRootFile(root, rel, value) {
  if (value === null) return;
  const file = path.join(root, ...rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/**
 * Runs db-validate on a toy repository: `written` (writeDb() by default) plus the toy registry at
 * data/evidence/registry.json, the 6b defaults at data/rules.json and the English phrasebook when it exists. A file
 * given as null is left out; one given as a string is written as it is. Returns {report} or {thrown}.
 */
async function runScript({ written, checks, registry = REGISTRY, rules = RULES_RAW, notesEn = NOTES_EN } = {}) {
  assert.equal(typeof validateModule.runDbValidate, 'function', 'engine/db/validate.mjs exports runDbValidate, the db-validate script');
  const { root } = written ?? writeDb();
  writeRootFile(root, ['data', 'evidence', 'registry.json'], registry);
  writeRootFile(root, ['data', 'rules.json'], rules);
  writeRootFile(root, ['data', 'notes', 'en.json'], notesEn);
  try {
    return { report: await validateModule.runDbValidate(pathsFor(root), checks === undefined ? {} : { checks: [...checks] }) };
  } catch (error) {
    return { thrown: error };
  }
}

/** db-validate gave a report instead of throwing. */
function expectReported(result) {
  const { thrown } = result;
  assert.equal(thrown, undefined, `db-validate reports, never throws: ${thrown ? `${thrown.code} ${errorText(thrown)}` : ''}`);
  assert.equal(typeof result.report, 'object');
}
// ---------------------------------------------------------------------------------------------------------------

/** A copy of the shipped taxonomy with `change(t)` applied. */
function taxonomyWith(change) {
  const taxonomy = clone(TAXONOMY_RAW);
  change(taxonomy);
  return taxonomy;
}

/** A toy database whose file `rel` (under the root) holds `text` instead of its JSON. */
function writeDbWithText(rel, text) {
  const written = writeDb();
  fs.writeFileSync(path.join(written.root, ...rel), text, 'utf8');
  return written;
}

async function captureError(fn) {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

async function expectTaxonomyInvalid(taxonomy, anyOf) {
  const { root } = writeDb({ taxonomy });
  const error = await captureError(() => loadTaxonomy(pathsFor(root)));
  assert.ok(error, 'loadTaxonomy throws');
  assert.equal(error.code, 'TAXONOMY_INVALID', `code (message: ${error.message})`);
  assert.equal(error.exit, 3);
  const text = errorText(error);
  assert.ok(anyOf.some((token) => namesId(text, token)), `the error names one of ${anyOf.join(', ')}: ${text}`);
}

/**
 * [TAX 7] item 1 and DESIGN.md 6a V2: taxonomies failing T1, each with the tokens one of which the failure must name.
 * The runtime loader refuses each (TAXONOMY_INVALID, exit 3); db-validate reports each under V2 and exits 1.
 */
const T1_CASES = [
  ['a duplicate muscle id', (t) => t.muscles.push(clone(t.muscles.find((m) => m.id === 'chest'))), ['chest']],
  ['a duplicate movement-tag id (V2 covers the tag list)', (t) => t.movementTags.push(clone(t.movementTags.find((m) => m.id === 'hanging'))), ['hanging']],
  ['a muscle with an unknown Hevy group', (t) => { t.muscles.find((m) => m.id === 'neck').hevyGroup = 'nape'; }, ['nape', 'neck']],
  ['a Hevy anatomical group with no fine muscle', (t) => { t.muscles.find((m) => m.id === 'neck').hevyGroup = 'traps'; }, ['neck']],
  ['a slot listing a pattern of the wrong side', (t) => { t.patterns.find((p) => p.id === 'push_vertical').side = 'pull'; }, ['push_vertical', 'upper_push']],
  ['an implication cycle', (t) => { t.items.find((i) => i.id === 'household_surface').implies = ['flat_bench']; }, ['household_surface', 'flat_bench']],
  ['a region overlap', (t) => { t.regions.shoulders.muscles.push('chest'); }, ['chest']],
  ['a fallback map missing one of the 20 Hevy values', (t) => { delete t.hevy.fallback.cardio; }, ['cardio']],
  ['a fallback target that is no muscle, bucket or marker', (t) => { t.hevy.fallback.lower_back = 'lower_back_muscles'; }, ['lower_back', 'lower_back_muscles']],
  ['an allowed primary that is not a fine muscle', (t) => { t.patterns.find((p) => p.id === 'hinge').allowedPrimary.push('lower_back'); }, ['lower_back', 'hinge']],
  ['a muscle in no pattern\'s allowed primaries', (t) => { t.patterns.find((p) => p.id === 'neck').allowedPrimary = ['traps']; }, ['neck']],
  ['an emphasis tag of an unknown muscle', (t) => { t.emphasisTags.find((x) => x.id === 'soleus').muscle = 'soleus_muscle'; }, ['soleus', 'soleus_muscle']],
  ['a focus alias word used twice', (t) => { t.focusAliases.find((a) => a.words.includes('lats')).words.push('chest'); }, ['chest']],
  ['a class whose Hevy default is not one of the 9 equipment values', (t) => { t.equipmentClasses.find((c) => c.id === 'smith').hevyDefault = 'smith_machine'; }, ['smith', 'smith_machine']],
  ['a brief class missing from the classes', (t) => { t.equipmentClasses = t.equipmentClasses.filter((c) => c.id !== 'kettlebell'); }, ['kettlebell']],
  ['an implied item that does not exist', (t) => { t.items.find((i) => i.id === 'plyo_box').implies = ['jump_box']; }, ['jump_box', 'plyo_box']],
  ['a kit naming an unknown item', (t) => { t.kits.minimal.push('yoga_mat'); }, ['yoga_mat']],
  ['a schema violation (muscle role "primary")', (t) => { t.muscles.find((m) => m.id === 'chest').role = 'primary'; }, ['role', 'muscles', 'chest']],
  ['a full-body slot on a pattern that is not compound', (t) => {
    t.patterns.find((p) => p.id === 'knee_extension').slot = 'knee_dominant';
    t.fullBodySlots.knee_dominant.push('knee_extension');
  }, ['knee_extension']],
  ['a class whose default load class is unknown', (t) => { t.equipmentClasses.find((c) => c.id === 'smith').defaultLoadClass = 'plates'; }, ['plates', 'smith']],
  ['a class other than "other" without a default load class', (t) => { t.equipmentClasses.find((c) => c.id === 'barbell').defaultLoadClass = null; }, ['barbell']],
  ['a muscle whose region does not exist', (t) => { t.muscles.find((m) => m.id === 'abs').region = 'torso'; }, ['torso', 'abs']],
  ['a neglected group naming an unknown muscle', (t) => { t.neglectedGroups.find((g) => g.id === 'trunk').muscles = ['core']; }, ['core', 'trunk']],
  ['a rotation group naming an emphasis tag instead of a muscle', (t) => { t.fullBodyRotation.arms = ['biceps', 'triceps', 'brachialis']; }, ['brachialis', 'arms']],
  ['a lift family naming an unknown pattern', (t) => { t.liftFamilies.row = 'rowing'; }, ['rowing', 'row']],
  ['a focus alias preferring an unknown emphasis tag', (t) => {
    t.focusAliases.find((a) => a.words.includes('upper chest')).preferEmphasis = ['upper_pecs'];
  }, ['upper_pecs']],
];

describe('loadTaxonomy', () => {
  test('loads the shipped taxonomy and indexes muscles, patterns and items', async () => {
    const { root } = writeDb();
    const taxonomy = await loadTaxonomy(pathsFor(root));
    assert.equal(taxonomy.taxonomyVersion, TAXONOMY_RAW.taxonomyVersion);
    assert.equal(taxonomy.muscles.length, 19);
    assert.equal(taxonomy.patterns.length, 27);
    assert.equal(taxonomy.movementTags.length, TAXONOMY_RAW.movementTags.length);
    assert.equal(taxonomy.muscle('side_delts').hevyGroup, 'shoulders');
    assert.equal(taxonomy.muscle('hamstrings').volumeTier, 'large');
    assert.equal(taxonomy.pattern('hinge').slot, 'hip_dominant');
    assert.equal(taxonomy.pattern('knee_flexion').side, 'hip');
    assert.ok(taxonomy.item('adjustable_bench').implies.includes('flat_bench'));
    assert.equal(taxonomy.muscle('no_such_muscle') ?? null, null);
    assert.equal(taxonomy.pattern('no_such_pattern') ?? null, null);
    assert.equal(taxonomy.item('no_such_item') ?? null, null);
  });

  test('reads data/taxonomy.json under paths.root, not the working directory', async () => {
    const taxonomy = taxonomyWith((t) => {
      t.taxonomyVersion = '1.9.0';
      t.muscles.find((m) => m.id === 'neck').label = 'Neck (toy label)';
    });
    const { root } = writeDb({ taxonomy });
    const loaded = await loadTaxonomy(pathsFor(root));
    assert.equal(loaded.taxonomyVersion, '1.9.0');
    assert.equal(loaded.muscle('neck').label, 'Neck (toy label)');
  });

  // [TAX 7] item 1 and DESIGN.md 6a V2: T1 fails, naming what is wrong, and the loader refuses the file.
  for (const [name, change, anyOf] of T1_CASES) {
    test(`throws TAXONOMY_INVALID (exit 3) on ${name}`, async () => {
      await expectTaxonomyInvalid(taxonomyWith(change), anyOf);
    });
  }
});

describe('loadDatabase', () => {
  test('loads the toy database: version, hash, taxonomy version, entries, templates and slices', async () => {
    const written = writeDb();
    const paths = pathsFor(written.root);
    const taxonomy = await loadTaxonomy(paths);
    const db = await loadDatabase(paths, taxonomy);
    assert.equal(db.version, '1.0.0');
    assert.equal(db.hash, databaseHash(BASE));
    assert.equal(db.hash, written.manifest.contentHash);
    assert.equal(db.taxonomyVersion, TAXONOMY_RAW.taxonomyVersion);
    assert.ok(db.entries instanceof Map, 'entries is a Map');
    assert.equal(db.entries.size, BASE.length);
    for (const entry of BASE) assert.deepEqual(db.entries.get(entry.id), entry);
    assert.ok(db.byTemplate instanceof Map, 'byTemplate is a Map');
    for (const entry of BASE) assert.equal(db.byTemplate.get(entry.hevy.templateId), entry.id);
    assert.deepEqual([...db.slices].sort(), Object.keys(SLICES).sort());
  });

  test('an unresolved entry is loaded but holds no template', async () => {
    const entries = baseWith((list) => {
      const extra = clone(entryOf(list, 'dead_bug'));
      extra.id = 'dead_bug_custom';
      extra.hevy = { status: 'unresolved', customTitle: 'Dead Bug (custom)', type: 'reps_only', reason: 'synthetic' };
      list.push(extra);
    });
    const paths = pathsFor(writeDb({ entries }).root);
    const db = await loadDatabase(paths, await loadTaxonomy(paths));
    assert.equal(db.entries.get('dead_bug_custom').hevy.status, 'unresolved');
    assert.ok(![...db.byTemplate.values()].includes('dead_bug_custom'));
    assert.equal(db.byTemplate.get('D8911FC4'), 'dead_bug');
  });

  test('the hash covers the entries sorted by id: slice order, entry order and key order do not change it', async () => {
    const reverseKeys = (value) => {
      if (Array.isArray(value)) return value.map(reverseKeys);
      if (value === null || typeof value !== 'object') return value;
      return Object.fromEntries(Object.keys(value).reverse().map((k) => [k, reverseKeys(value[k])]));
    };
    const written = writeDb({
      editSlice: (name, slice) => ({ ...slice, entries: slice.entries.map(reverseKeys).reverse() }),
      manifest: (m) => ({ ...m, slices: [...m.slices].reverse() }),
    });
    const paths = pathsFor(written.root);
    const db = await loadDatabase(paths, await loadTaxonomy(paths));
    assert.equal(db.hash, databaseHash(BASE));
  });

  test('any change to an entry changes the hash; retired entries are loaded and hashed', async () => {
    const entries = baseWith((list, e) => {
      e('crunch').coaching.cues[0] = 'Curl the ribs towards the hips';
      e('dead_bug').status = 'retired';
    });
    const paths = pathsFor(writeDb({ entries }).root);
    const db = await loadDatabase(paths, await loadTaxonomy(paths));
    assert.notEqual(db.hash, databaseHash(BASE));
    assert.equal(db.hash, databaseHash(entries));
    assert.equal(db.entries.get('dead_bug').status, 'retired');
  });

  test('a listed slice whose file is missing fails the load with DB_INVALID', async () => {
    const paths = pathsFor(writeDb({ omit: ['arms'] }).root);
    const taxonomy = await loadTaxonomy(paths);
    const error = await captureError(() => loadDatabase(paths, taxonomy));
    assert.ok(error, 'loadDatabase throws');
    assert.equal(error.code, 'DB_INVALID');
    assert.equal(error.exit, 3);
    assert.ok(namesId(errorText(error), 'arms'), `the error names the slice: ${errorText(error)}`);
  });

  test('with allowPending a missing slice goes to db.pending and the other slices load', async () => {
    const paths = pathsFor(writeDb({ omit: ['arms'] }).root);
    const db = await loadDatabase(paths, await loadTaxonomy(paths), { allowPending: true });
    assert.deepEqual([...db.pending], ['arms']);
    assert.equal(db.entries.size, BASE.length - 2);
    assert.ok(!db.entries.has('bicep_curl_dumbbell'));
    assert.ok(db.entries.has('crunch'));
  });

  test('with allowPending and every slice present nothing is pending', async () => {
    const paths = pathsFor(writeDb().root);
    const db = await loadDatabase(paths, await loadTaxonomy(paths), { allowPending: true });
    assert.deepEqual([...(db.pending ?? [])], []);
    assert.equal(db.entries.size, BASE.length);
  });

  test('a slice file that is not JSON fails the load with DB_INVALID naming the file', async () => {
    const written = writeDb();
    fs.writeFileSync(path.join(written.root, 'data', 'exercises', 'knee.json'), '{"schemaVersion": 1, "slice": "knee",', 'utf8');
    const paths = pathsFor(written.root);
    const error = await captureError(async () => loadDatabase(paths, await loadTaxonomy(paths)));
    assert.ok(error, 'loadDatabase throws');
    assert.equal(error.code, 'DB_INVALID');
    assert.equal(error.exit, 3);
    assert.ok(errorText(error).includes('knee'), errorText(error));
  });

  test('a missing manifest fails the load with DB_INVALID', async () => {
    const written = writeDb();
    fs.rmSync(path.join(written.root, 'data', 'exercises', 'manifest.json'));
    const paths = pathsFor(written.root);
    const error = await captureError(async () => loadDatabase(paths, await loadTaxonomy(paths)));
    assert.ok(error, 'loadDatabase throws');
    assert.equal(error.code, 'DB_INVALID');
    assert.equal(error.exit, 3);
  });

  test('loading does not depend on the working directory', async () => {
    const written = writeDb();
    const before = process.cwd();
    try {
      process.chdir(os.tmpdir());
      const paths = pathsFor(written.root);
      const db = await loadDatabase(paths, await loadTaxonomy(paths));
      assert.equal(db.hash, databaseHash(BASE));
    } finally {
      process.chdir(before);
    }
  });
});

// DESIGN.md 4.16 "Throws: DB_INVALID (exit 3 when the runtime loader meets an invalid database; db-validate reports and
// exits 1)". The design does not list the runtime load's checks; these tests read "invalid" as files failing their
// schemas (V1: manifest.schema.json, and exercise.schema.json per entry) or entries that are not the release the
// manifest records (V12's contentHash, R-05-008), since S3-12 records a release only after a full db-validate passes
// (14.1). The --checks loop (allowPending) must still load entries whose release is not recorded yet, because slice
// authors work against S3-01's placeholder release and never run V12 (14.1), and a schema-invalid entry, so V1 can name
// each failing entry while the loop's other checks run (6a, R-05-080); nothing in the design says that loop must load a
// manifest failing its schema. `verify: false` is the load db-validate uses (engine/db/load.mjs; not in 4.16's
// signature).
const BASE_HASH = databaseHash(BASE);
const PLACEHOLDER_HASH = `sha256:${'0'.repeat(64)}`;
const recordedRelease = (hash) => (m) => ({ ...m, contentHash: hash, releases: [{ databaseVersion: m.databaseVersion, contentHash: hash }] });
const RUNTIME_LOAD_CASES = [
  {
    name: 'an entry missing a required field (V1, R-05-006)',
    check: 'V1',
    entries: () => baseWith((list, e) => { delete e('push_up').fatigue; }),
    loaderNames: ['push_up'],
    reportNames: ['push_up'],
  },
  {
    name: 'a wrongly typed entry field (V1)',
    check: 'V1',
    entries: () => baseWith((list, e) => { e('crunch').unilateral = 'no'; }),
    loaderNames: ['crunch'],
    reportNames: ['crunch'],
  },
  {
    name: 'an entry whose Hevy block is neither resolved nor flagged unresolved (V1, R-05-092)',
    check: 'V1',
    entries: () => baseWith((list, e) => { e('dead_bug').hevy = { status: 'pending' }; }),
    loaderNames: ['dead_bug'],
    reportNames: ['dead_bug'],
  },
  {
    name: 'a manifest whose registryVersion is not MAJOR.MINOR.PATCH (V1)',
    check: 'V1',
    manifest: (m) => ({ ...m, registryVersion: '1.0' }),
    loaderNames: ['manifest', 'registryVersion'],
    reportNames: ['manifest', 'registryVersion'],
    checksLoopMayRefuse: true,
  },
  {
    name: 'a manifest with a property its schema does not declare (V1)',
    check: 'V1',
    manifest: (m) => ({ ...m, builtBy: 'S3-12' }),
    loaderNames: ['manifest', 'builtBy'],
    reportNames: ['manifest', 'builtBy'],
    checksLoopMayRefuse: true,
  },
  {
    name: 'entries changed after their release was recorded (V12, R-05-008)',
    check: 'V12',
    entries: () => baseWith((list, e) => { e('crunch').coaching.cues[1] = 'Exhale as you curl up'; }),
    manifest: recordedRelease(BASE_HASH),
    loaderNames: ['manifest'],
    reportNames: ['contentHash'],
  },
  {
    name: 'the placeholder release S3-01 records before the first release (V12)',
    check: 'V12',
    manifest: recordedRelease(PLACEHOLDER_HASH),
    loaderNames: ['manifest'],
    reportNames: ['contentHash'],
  },
];

/** Writes the case's toy database: {written, entries}. */
function writeCase(c) {
  const entries = c.entries ? c.entries() : clone(BASE);
  return { written: writeDb({ entries, manifest: c.manifest }), entries };
}

/** DESIGN.md 4 and 5.1: an EngineError with code DB_INVALID and exit 3, whose message or details name every token. */
function expectDbInvalid(error, tokens, label) {
  assert.ok(error, `${label}: loadDatabase throws`);
  assert.ok(error instanceof EngineError, `${label}: an EngineError, not ${error?.name}: ${error?.message}`);
  assert.equal(error.code, 'DB_INVALID', `${label}: ${errorText(error)}`);
  assert.equal(error.exit, 3, `${label}: DB_INVALID is exit 3`);
  for (const token of tokens) assert.ok(namesId(errorText(error), token), `${label}: the error names ${token}: ${errorText(error)}`);
}

/** The entries loaded as they are, with the hash of DESIGN.md 6a whatever the manifest records. */
function expectLoaded(db, entries) {
  assert.equal(db.hash, databaseHash(entries));
  assert.equal(db.entries.size, entries.length);
  for (const entry of entries) assert.deepEqual(db.entries.get(entry.id), entry);
}

describe('loadDatabase: the runtime load refuses an invalid database (DESIGN.md 4.16 "Throws")', () => {
  for (const c of RUNTIME_LOAD_CASES) {
    test(`throws DB_INVALID (exit 3) on ${c.name}, naming ${c.loaderNames.join(' and ')}`, async () => {
      const { written, entries } = writeCase(c);
      assert.equal(written.manifest.contentHash === databaseHash(entries), c.check === 'V1', 'test setup: only a V12 case records another hash');
      const paths = pathsFor(written.root);
      const taxonomy = await loadTaxonomy(paths);
      expectDbInvalid(await captureError(() => loadDatabase(paths, taxonomy)), c.loaderNames, 'without options');
      expectDbInvalid(await captureError(() => loadDatabase(paths, taxonomy, { allowPending: false })), c.loaderNames, 'allowPending false');
    });

    test(`db-validate reports ${c.name} as a ${c.check} error and does not pass, instead of throwing`, async () => {
      const result = await runScript({ written: writeCase(c).written });
      expectReported(result);
      assert.equal(result.report.pass, false);
      const hits = findProblems(result.report.errors, c.check).filter((p) => c.reportNames.every((token) => namesId(p, token)));
      assert.ok(hits.length > 0, `a ${c.check} error naming ${c.reportNames.join(' and ')}: ${show(result.report.errors)}`);
      const holds = c.check === 'V1' ? 'V12' : 'V1';
      assert.deepEqual(
        findProblems(result.report.errors, holds),
        [],
        `${holds} holds on these files, so the report loads them and ${holds} does not fail: ${show(result.report.errors)}`,
      );
    });

    test(`verify false (db-validate's load) loads ${c.name} and hashes the entries as they are`, async () => {
      const { written, entries } = writeCase(c);
      const paths = pathsFor(written.root);
      expectLoaded(await loadDatabase(paths, await loadTaxonomy(paths), { verify: false }), entries);
    });

    if (!c.checksLoopMayRefuse) {
      test(`the --checks loop (allowPending) loads ${c.name}`, async () => {
        const { written, entries } = writeCase(c);
        const paths = pathsFor(written.root);
        const db = await loadDatabase(paths, await loadTaxonomy(paths), { allowPending: true });
        expectLoaded(db, entries);
        assert.deepEqual([...(db.pending ?? [])], []);
      });
    }
  }

  test('two entries failing exercise.schema.json: the runtime load refuses them, and db-validate names each (R-05-080)', async () => {
    const entries = baseWith((list, e) => {
      delete e('push_up').fatigue;
      e('crunch').unilateral = 'no';
    });
    const written = writeDb({ entries });
    const paths = pathsFor(written.root);
    const error = await captureError(async () => loadDatabase(paths, await loadTaxonomy(paths)));
    expectDbInvalid(error, [], 'without options');
    assert.ok(['push_up', 'crunch'].some((id) => namesId(errorText(error), id)), `the error names a failing entry: ${errorText(error)}`);
    const result = await runScript({ written });
    expectReported(result);
    for (const id of ['push_up', 'crunch']) expectError(result, 'V1', id);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// A data file that exists but cannot be read (B3-PH7-17): loadTaxonomy "throws TAXONOMY_INVALID" for an unreadable
// file and loadDatabase throws DB_INVALID for "an unreadable or non-JSON manifest or slice" (DESIGN.md 4.16), never the
// file system's own error. Each case skips when the process still reads a file without read permission (root).
// ---------------------------------------------------------------------------------------------------------------

describe('the loaders on a data file the process cannot read (B3-PH7-17)', () => {
  /** Runs `fn` while `rel` under `root` has no permissions; false (and nothing run) when it stays readable. */
  async function whileUnreadable(t, root, rel, fn) {
    const file = path.join(root, ...rel);
    fs.chmodSync(file, 0o000);
    try {
      try {
        fs.readFileSync(file);
        t.skip('this process reads a file without read permission (it runs as root), so the case cannot be made');
        return;
      } catch {
        // the case can be made
      }
      await fn();
    } finally {
      fs.chmodSync(file, 0o644);
    }
  }

  test('loadTaxonomy throws TAXONOMY_INVALID (exit 3) naming data/taxonomy.json', async (t) => {
    const { root } = writeDb();
    await whileUnreadable(t, root, ['data', 'taxonomy.json'], async () => {
      const error = await captureError(() => loadTaxonomy(pathsFor(root)));
      assert.ok(error instanceof EngineError, `an EngineError, not ${error?.name}: ${error?.message}`);
      assert.equal(error.code, 'TAXONOMY_INVALID', errorText(error));
      assert.equal(error.exit, 3);
      assert.ok(/data\/taxonomy\.json/.test(errorText(error)), `the error names the file: ${errorText(error)}`);
    });
  });

  for (const [rel, tokens] of [
    [['data', 'exercises', 'manifest.json'], ['manifest.json']],
    [['data', 'exercises', 'arms.json'], ['arms']],
  ]) {
    test(`loadDatabase throws DB_INVALID (exit 3) on an unreadable ${rel.at(-1)}, with and without its options`, async (t) => {
      const { root } = writeDb();
      const paths = pathsFor(root);
      const taxonomy = await loadTaxonomy(paths);
      await whileUnreadable(t, root, rel, async () => {
        for (const [label, opts] of [['without options', undefined], ['allowPending', { allowPending: true }], ['verify false', { verify: false }]]) {
          expectDbInvalid(await captureError(() => loadDatabase(paths, taxonomy, opts)), tokens, label);
        }
      });
    });
  }
});

describe('V1: manifest, entry schema, slices and stray files', () => {
  test('the toy database has no V1 error', async () => {
    const result = await run({ checks: ['V1'] });
    expectNoError(result, ['V1']);
    assert.deepEqual([...result.report.ran], ['V1']);
  });

  const entryCases = [
    ['an entry missing a required field (R-05-006, R-05-081)', 'push_up', (e) => { delete e.fatigue; }],
    ['a wrongly typed field', 'crunch', (e) => { e.unilateral = 'no'; }],
    ['a Hevy block that is neither resolved nor flagged unresolved (R-05-092)', 'dead_bug', (e) => { e.hevy = { status: 'pending' }; }],
    ['a resolved Hevy block without verifiedAt', 'glute_bridge', (e) => { delete e.hevy.verifiedAt; }],
    ['a name of two characters', 'leg_press', (e) => { e.name = 'LP'; }],
    ['joint stress 4', 'goblet_squat', (e) => { e.joints.knee = 4; }],
    ['an unknown property', 'cable_row_v', (e) => { e.rating = 'great'; }],
    ['an empty cue list', 'dumbbell_row', (e) => { e.coaching.cues = []; }],
    ['no swap at all (R-05-040)', 'lat_pulldown_band', (e) => { e.swaps = []; }],
    ['a swap reason outside the five (R-05-042)', 'bicep_curl_cable', (e) => { e.swaps[0].reasons = ['similar']; }],
    ['a tier outside the scale (R-05-029)', 'squat_barbell', (e) => { e.tiers.hypertrophy.tier = 'S'; }],
    ['a caution without "why" (R-05-039)', 'bench_press_barbell', (e) => { delete e.cautions[0].why; }],
    // DESIGN.md 10.1 (D-054): a caution's noteReplaces is a non-empty list of distinct note parts, "setup" or "cue1" to "cue3".
    ['a caution replacing a fourth cue', 'squat_barbell', (e) => { e.cautions[1].noteReplaces = ['cue4']; }],
    ['a caution replacing a part a note never has', 'squat_barbell', (e) => { e.cautions[1].noteReplaces = ['foot']; }],
    ['a caution naming a cue in another case', 'squat_barbell', (e) => { e.cautions[1].noteReplaces = ['Cue2']; }],
    ['a caution naming a cue by number', 'squat_barbell', (e) => { e.cautions[1].noteReplaces = [2]; }],
    ['a caution replacing a part twice', 'squat_barbell', (e) => { e.cautions[1].noteReplaces = ['cue2', 'cue2']; }],
    ['an empty noteReplaces', 'squat_barbell', (e) => { e.cautions[1].noteReplaces = []; }],
    ['a noteReplaces that is not a list', 'squat_barbell', (e) => { e.cautions[1].noteReplaces = 'cue2'; }],
    // Stage 6 finding p1-beginner N-7 / P1F-05: smallestStep.stacks counts the weight stacks of a per-stack entry, two
    // or more; one stack is the default and is left out.
    ['smallestStep.stacks of 1', 'chest_press_machine', (e) => { e.smallestStep.stacks = 1; }],
    ['smallestStep.stacks that is not a whole number', 'chest_press_machine', (e) => { e.smallestStep.stacks = 2.5; }],
    ['smallestStep.stacks given as text', 'chest_press_machine', (e) => { e.smallestStep.stacks = '2'; }],
    ['an unknown smallestStep property', 'chest_press_machine', (e) => { e.smallestStep.plates = 2; }],
  ];
  for (const [name, id, change] of entryCases) {
    test(`fails on ${name}, naming the entry`, async () => {
      const entries = baseWith((list, e) => change(e(id)));
      const result = await run({ written: writeDb({ entries }), checks: ['V1'] });
      expectError(result, 'V1', id, { loadOk: true });
    });
  }

  test('accepts a caution that replaces the setup and a cue (noteReplaces, DESIGN.md 10.1)', async () => {
    const entries = baseWith((list, e) => {
      e('squat_barbell').cautions[1].noteReplaces = ['setup', 'cue2'];
      e('squat_barbell').cautions[2].noteReplaces = ['cue3'];
    });
    expectNoError(await run({ written: writeDb({ entries }), checks: ['V1'] }), ['V1']);
  });

  test('accepts smallestStep.stacks 2 on an entry prescribed per stack (Stage 6 finding p1-beginner P1F-05)', async () => {
    const entries = baseWith((list, e) => { e('chest_press_machine').smallestStep.stacks = 2; });
    expectNoError(await run({ written: writeDb({ entries }), checks: ['V1'] }), ['V1']);
  });

  test('fails when the manifest breaks manifest.schema.json', async () => {
    const result = await run({ written: writeDb({ manifest: (m) => ({ ...m, databaseVersion: '1.0' }) }), checks: ['V1'] });
    expectError(result, 'V1', undefined, { loadOk: true });
    if (result.report) assert.ok(findProblems(result.report.errors, 'V1').some((p) => textOf(p).includes('databaseVersion')));
  });

  test('fails when an entry sits in the slice of another pattern', async () => {
    const result = await run({ written: writeDb({ place: { push_up: 'knee' } }), checks: ['V1'] });
    expectError(result, 'V1', 'push_up', { loadOk: true });
  });

  test('fails when a slice file names another slice', async () => {
    const written = writeDb({ editSlice: (name, slice) => (name === 'knee' ? { ...slice, slice: 'knees' } : slice) });
    const result = await run({ written, checks: ['V1'] });
    expectError(result, 'V1', undefined, { loadOk: true });
    const text = result.loadError ? errorText(result.loadError) : textOf(findProblems(result.report.errors, 'V1'));
    assert.ok(namesId(text, 'knees') || namesId(text, 'knee'), `the error names the slice file or the name it gives: ${text}`);
  });

  test('fails when a pattern is listed by two slices', async () => {
    const written = writeDb({ editSlice: (name, slice) => (name === 'arms' ? { ...slice, patterns: [...slice.patterns, 'carry'] } : slice) });
    expectError(await run({ written, checks: ['V1'] }), 'V1', 'carry', { loadOk: true });
  });

  test('fails when a taxonomy pattern belongs to no slice', async () => {
    const written = writeDb({
      editSlice: (name, slice) => (name === 'trunk-calves-neck' ? { ...slice, patterns: slice.patterns.filter((p) => p !== 'neck') } : slice),
    });
    expectError(await run({ written, checks: ['V1'] }), 'V1', 'neck', { loadOk: true });
  });

  test('fails on a stray file in data/exercises/', async () => {
    const written = writeDb({ files: { 'data/exercises/legacy.json': '{"entries": []}\n' } });
    expectError(await run({ written, checks: ['V1'] }), 'V1', 'legacy', { loadOk: true });
  });

  test('fails when two entries share an id (R-05-010)', async () => {
    const entries = baseWith((list) => {
      const twin = clone(entryOf(list, 'glute_bridge'));
      twin.id = 'crunch';
      twin.hevy.templateId = 'TOY00001';
      list.push(twin);
    });
    const result = await run({ written: writeDb({ entries }), checks: ['V1', 'V3'] });
    expectError(result, 'V1', 'crunch', { loadOk: true, anyCheck: ['V1', 'V3'] });
  });

  test('under checks, a listed slice whose file does not exist is pending, not an error', async () => {
    const result = await run({ written: writeDb({ omit: ['arms'] }), checks: ['V1'] });
    assert.equal(result.loadError, undefined);
    assert.deepEqual(findProblems(result.report.errors, 'V1', 'arms'), [], show(result.report.errors));
    assert.ok(reportsPending(result.report, 'arms'), `the report lists arms as pending: ${show(result.report)}`);
  });

  test('a full run with a pending slice does not pass', async () => {
    const result = await run({ written: writeDb({ omit: ['arms'] }), allowPending: true });
    assert.equal(result.loadError, undefined);
    assert.equal(result.report.pass, false);
    assert.ok(reportsPending(result.report, 'arms'), `the report lists arms as pending: ${show(result.report)}`);
  });
});

describe('V2: the taxonomy self-check', () => {
  test('the shipped taxonomy passes V2', async () => {
    const result = await run({ checks: ['V2'] });
    expectNoError(result, ['V2']);
    assert.deepEqual([...result.report.ran], ['V2']);
  });

  test('db-validate on the shipped taxonomy: V2 runs and passes', async () => {
    const result = await runScript({ checks: ['V2'] });
    expectReported(result);
    expectNoError(result, ['V2']);
    assert.equal(result.report.pass, true, show(result.report));
    assert.deepEqual([...result.report.ran], ['V2']);
  });

  // [TAX T1] is "part of the §5 validation script; exits 1 on any violation": the loader's TAXONOMY_INVALID (exit 3)
  // must reach the report as a V2 failure naming what is wrong.
  for (const [name, change, anyOf] of T1_CASES) {
    test(`db-validate reports ${name} as a V2 error and does not pass`, async () => {
      const result = await runScript({ written: writeDb({ taxonomy: taxonomyWith(change) }), checks: ['V2'] });
      expectReported(result);
      assert.equal(result.report.pass, false, 'a run with a V2 error does not pass');
      const hits = findProblems(result.report.errors, 'V2');
      assert.ok(hits.length > 0, `a V2 error: ${show(result.report.errors)}`);
      assert.ok(anyOf.some((token) => hits.some((p) => namesId(p, token))), `a V2 error names one of ${anyOf.join(', ')}: ${show(hits)}`);
    });
  }

  test('a full db-validate run on a taxonomy failing T1 reports V2, naming the problem, instead of throwing', async () => {
    const taxonomy = taxonomyWith((t) => t.movementTags.push(clone(t.movementTags.find((m) => m.id === 'hanging'))));
    const result = await runScript({ written: writeDb({ taxonomy }) });
    expectReported(result);
    expectError(result, 'V2', 'hanging');
  });

  test('db-validate reports a taxonomy file that is not JSON as a V2 error naming the taxonomy', async () => {
    const result = await runScript({ written: writeDbWithText(['data', 'taxonomy.json'], '{"taxonomyVersion": "1.0.0",'), checks: ['V2'] });
    expectReported(result);
    expectError(result, 'V2', 'taxonomy');
  });
});

describe('V1 under db-validate: a database that does not load is reported, not thrown (DESIGN.md 4.16)', () => {
  test('the toy database: V1 runs and passes', async () => {
    const result = await runScript({ checks: ['V1'] });
    expectReported(result);
    expectNoError(result, ['V1']);
    assert.equal(result.report.pass, true, show(result.report));
    assert.deepEqual([...result.report.ran], ['V1']);
  });

  test('a slice file that is not JSON fails V1, naming the file, in a checks run and in a full run', async () => {
    const written = writeDbWithText(['data', 'exercises', 'knee.json'], '{"schemaVersion": 1, "slice": "knee",');
    for (const checks of [['V1'], undefined]) {
      const result = await runScript({ written, checks });
      expectReported(result);
      expectError(result, 'V1', 'knee');
    }
  });

  test('two entries sharing an id fail, naming the id (R-05-010)', async () => {
    const entries = baseWith((list) => {
      const twin = clone(entryOf(list, 'glute_bridge'));
      twin.id = 'crunch';
      twin.hevy.templateId = 'TOY00001';
      list.push(twin);
    });
    const result = await runScript({ written: writeDb({ entries }), checks: ['V1', 'V3'] });
    expectReported(result);
    expectError(result, 'V1', 'crunch', { anyCheck: ['V1', 'V3'] });
  });

  test('a missing manifest fails V1, naming the manifest', async () => {
    const written = writeDb();
    fs.rmSync(path.join(written.root, 'data', 'exercises', 'manifest.json'));
    const result = await runScript({ written, checks: ['V1'] });
    expectReported(result);
    expectError(result, 'V1', 'manifest');
  });

  test('a manifest that is not JSON fails V1, naming the manifest', async () => {
    const result = await runScript({ written: writeDbWithText(['data', 'exercises', 'manifest.json'], 'not json\n'), checks: ['V1'] });
    expectReported(result);
    expectError(result, 'V1', 'manifest');
  });

  test('a listed slice whose file is missing fails V1 in a full run, naming it, and is pending under checks', async () => {
    const written = writeDb({ omit: ['arms'] });
    const full = await runScript({ written });
    expectReported(full);
    expectError(full, 'V1', 'arms');
    const checksRun = await runScript({ written, checks: ['V1'] });
    expectReported(checksRun);
    assert.deepEqual(findProblems(checksRun.report.errors, 'V1', 'arms'), [], show(checksRun.report.errors));
    assert.ok(reportsPending(checksRun.report, 'arms'), `the report lists arms as pending: ${show(checksRun.report)}`);
  });
});
