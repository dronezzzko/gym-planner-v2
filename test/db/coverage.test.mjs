// Tests for engine/db/coverage.mjs coverageReport and db-validate check V6: the §5 coverage rule [TAX T11] with the
// worked example E6, one test per condition (section 7 item 16), the scope checks S1 and S2 and monotonicity
// (section 7 item 17). REQUIREMENTS R-05-001 to R-05-004, R-05-083 to R-05-088. Expected results come from the design
// documents, never from the implementation.

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadDatabase, loadTaxonomy } from '../../engine/db/load.mjs';
import { validateDatabase } from '../../engine/db/validate.mjs';
import { coverageReport } from '../../engine/db/coverage.mjs';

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

const E6 = readJsonFile(path.join(FIXTURES, 'coverage-e6.json'));
const E6A = E6.entriesA;
const E6B = [...E6.entriesA, ...E6.addedB];
const MUSCLE_IDS = TAXONOMY_RAW.muscles.map((m) => m.id);
const PATTERN_IDS = TAXONOMY_RAW.patterns.map((p) => p.id);

/** Loads a toy database (complete, nothing pending) and returns {db, taxonomy}. */
async function loadToy(entries) {
  const paths = pathsFor(writeDb({ entries }).root);
  const taxonomy = await loadTaxonomy(paths);
  return { db: await loadDatabase(paths, taxonomy), taxonomy };
}

async function coverageOf(entries) {
  const { db, taxonomy } = await loadToy(entries);
  return coverageReport(db, taxonomy);
}

const unitOf = (report, name) => {
  const unit = report.units.find((u) => u.unit === name);
  assert.ok(unit, `the report has unit ${name}`);
  return unit;
};
/** `options` may be a count or the list of option ids; the design gives neither form (TAX 4.4). */
const optionCount = (unit) => (Array.isArray(unit.options) ? unit.options.length : unit.options);
const conditionOf = (failure) => (typeof failure === 'string' ? failure : failure.condition ?? failure.check ?? failure.code ?? failure.id);
const failuresOf = (unit) => unit.failures.map(conditionOf).sort();
const count = (counts, key) => counts?.[key] ?? 0;

/** Asserts one unit of the [TAX 4.4] coverage report. */
function expectUnit(report, name, { options, ids, classes, c3, c4, noWeights, failures }) {
  const unit = unitOf(report, name);
  if (options !== undefined) assert.equal(optionCount(unit), options, `${name} options`);
  if (ids && Array.isArray(unit.options)) {
    const listed = unit.options.map((o) => (typeof o === 'string' ? o : o.entryId ?? o.id)).sort();
    assert.deepEqual(listed, [...ids].sort(), `${name} option ids`);
  }
  if (classes) assert.deepEqual([...unit.classes].sort(), [...classes].sort(), `${name} classes`);
  if (c3 !== undefined) assert.equal(unit.lowSkillJointFriendly, c3, `${name} C3 witness`);
  if (c4 !== undefined) assert.equal(unit.minimal, c4, `${name} C4 witness`);
  if (noWeights !== undefined) assert.equal(unit.noWeights, noWeights, `${name} advisory no-weights witness`);
  if (failures) {
    assert.deepEqual(failuresOf(unit), [...failures].sort(), `${name} failures`);
    assert.equal(unit.pass, failures.length === 0, `${name} pass`);
  }
}

const withChanges = (entries, changes) => {
  const list = clone(entries);
  for (const [id, change] of Object.entries(changes)) change(entryOf(list, id));
  return list;
};
const without = (entries, ...ids) => entries.filter((e) => !ids.includes(e.id));
/** A copy of an entry under a new id and template (distinct templates, E8). */
function twin(entries, id, newId, change = () => {}) {
  const copy = clone(entryOf(entries, id));
  copy.id = newId;
  copy.name = `${copy.name} ${newId.slice(-1).toUpperCase()}`;
  if (copy.hevy.status === 'resolved') {
    copy.hevy.templateId = `TOY${newId.length}${newId.slice(-2).toUpperCase()}`;
    copy.hevy.title = `${copy.hevy.title} ${newId.slice(-1).toUpperCase()}`;
  }
  change(copy);
  return copy;
}

describe('coverageReport: the report', () => {
  test('lists the 46 units: 19 muscles and 27 patterns', async () => {
    const report = await coverageOf(E6A);
    const names = report.units.map((u) => u.unit).sort();
    const expected = [...MUSCLE_IDS.map((m) => `muscle:${m}`), ...PATTERN_IDS.map((p) => `pattern:${p}`)].sort();
    assert.deepEqual(names, expected);
    assert.equal(report.pass, false);
  });

  test('a unit without any option fails all four conditions', async () => {
    const report = await coverageOf(E6A);
    expectUnit(report, 'muscle:chest', { options: 0, classes: [], c3: null, c4: null, failures: ['C1', 'C2', 'C3', 'C4'] });
    expectUnit(report, 'pattern:neck', { options: 0, failures: ['C1', 'C2', 'C3', 'C4'] });
  });

  test('is deterministic and does not change the database', async () => {
    const { db, taxonomy } = await loadToy(E6B);
    const before = clone([...db.entries.values()]);
    const first = await coverageReport(db, taxonomy);
    const second = await coverageReport(db, taxonomy);
    assert.deepEqual(first, second);
    assert.deepEqual([...db.entries.values()], before);
  });
});

describe('coverageReport: [TAX E6] (a)', () => {
  test('muscle:side_delts: 3 options in 3 classes, C3 by lateral_raise_cable, fails C4', async () => {
    expectUnit(await coverageOf(E6A), 'muscle:side_delts', {
      options: 3,
      ids: ['lateral_raise_cable', 'lateral_raise_machine', 'upright_row'],
      classes: ['barbell', 'cable', 'machine'],
      c3: 'lateral_raise_cable',
      c4: null,
      failures: ['C4'],
    });
  });

  test('pattern:knee_flexion: 2 options in 1 class, fails C1, C2 and C4', async () => {
    expectUnit(await coverageOf(E6A), 'pattern:knee_flexion', {
      options: 2,
      ids: ['lying_leg_curl', 'seated_leg_curl'],
      classes: ['machine'],
      c3: 'lying_leg_curl',
      c4: null,
      failures: ['C1', 'C2', 'C4'],
    });
  });

  test('pattern:squat: the unresolved entry does not count; 3 options, C3 by squat_smith, fails C4', async () => {
    expectUnit(await coverageOf(E6A), 'pattern:squat', {
      options: 3,
      ids: ['front_squat', 'squat_barbell', 'squat_smith'],
      classes: ['barbell', 'smith'],
      c3: 'squat_smith',
      c4: null,
      failures: ['C4'],
    });
  });

  test('the same rule holds at muscle grain: muscle:quads mirrors pattern:squat', async () => {
    expectUnit(await coverageOf(E6A), 'muscle:quads', {
      options: 3, classes: ['barbell', 'smith'], c3: 'squat_smith', c4: null, failures: ['C4'],
    });
  });

  test('scope counts: active resolved entries per class and per skill', async () => {
    const report = await coverageOf(E6A);
    const { classes, skills } = report.scope;
    assert.deepEqual(
      ['barbell', 'cable', 'machine', 'smith', 'dumbbell', 'bodyweight', 'band', 'kettlebell'].map((c) => count(classes, c)),
      [3, 1, 3, 1, 0, 0, 0, 0],
    );
    assert.deepEqual(['low', 'moderate', 'high'].map((s) => count(skills, s)), [5, 2, 1]);
  });
});

describe('coverageReport: [TAX E6] (b)', () => {
  test('muscle:side_delts passes: 4 options, 4 classes, C3 and C4 by lateral_raise_band', async () => {
    expectUnit(await coverageOf(E6B), 'muscle:side_delts', {
      options: 4,
      classes: ['band', 'barbell', 'cable', 'machine'],
      c3: 'lateral_raise_band',
      c4: 'lateral_raise_band',
      noWeights: 'lateral_raise_band',
      failures: [],
    });
  });

  test('pattern:knee_flexion passes: 3 options, bodyweight and machine, C3 lying_leg_curl, C4 nordic_curl', async () => {
    expectUnit(await coverageOf(E6B), 'pattern:knee_flexion', {
      options: 3,
      ids: ['lying_leg_curl', 'nordic_curl', 'seated_leg_curl'],
      classes: ['bodyweight', 'machine'],
      c3: 'lying_leg_curl',
      c4: 'nordic_curl',
      noWeights: 'nordic_curl',
      failures: [],
    });
  });

  test('pattern:squat still fails C4', async () => {
    expectUnit(await coverageOf(E6B), 'pattern:squat', { options: 3, c3: 'squat_smith', c4: null, failures: ['C4'] });
  });

  test('scope counts include the band and bodyweight entries', async () => {
    const { classes, skills } = (await coverageOf(E6B)).scope;
    assert.equal(count(classes, 'band'), 1);
    assert.equal(count(classes, 'bodyweight'), 1);
    assert.deepEqual(['low', 'moderate', 'high'].map((s) => count(skills, s)), [6, 2, 2]);
  });
});

describe('coverageReport: joint-friendly (JF) in C3 [TAX E6]', () => {
  test('three regions at 2 (squat_barbell) or a region at 3 (front_squat) are not joint-friendly', async () => {
    const entries = withChanges(without(E6A, 'squat_smith', 'goblet_squat_custom'), {
      squat_barbell: (e) => { e.skill = 'low'; },
      front_squat: (e) => { e.skill = 'low'; },
    });
    entries.push(twin(entries, 'squat_barbell', 'squat_barbell_b'));
    const unit = unitOf(await coverageOf(entries), 'pattern:squat');
    assert.equal(unit.lowSkillJointFriendly, null);
    assert.ok(failuresOf(unit).includes('C3'));
  });

  test('exactly one region at 2 is joint-friendly (nordic_curl)', async () => {
    const entries = withChanges(E6B, {
      nordic_curl: (e) => { e.skill = 'low'; },
      lying_leg_curl: (e) => { e.skill = 'moderate'; },
      seated_leg_curl: (e) => { e.skill = 'moderate'; },
    });
    expectUnit(await coverageOf(entries), 'pattern:knee_flexion', { options: 3, c3: 'nordic_curl', failures: [] });
  });

  test('a region at 3 is not joint-friendly (upright_row)', async () => {
    const entries = withChanges(E6A, {
      upright_row: (e) => { e.skill = 'low'; },
      lateral_raise_cable: (e) => { e.skill = 'moderate'; },
      lateral_raise_machine: (e) => { e.skill = 'moderate'; },
    });
    const unit = unitOf(await coverageOf(entries), 'muscle:side_delts');
    assert.equal(unit.lowSkillJointFriendly, null);
    assert.deepEqual(failuresOf(unit), ['C3', 'C4']);
  });

  test('the first witness in id order is reported', async () => {
    const entries = withChanges(E6B, { lateral_raise_band: (e) => { e.skill = 'moderate'; } });
    expectUnit(await coverageOf(entries), 'muscle:side_delts', { c3: 'lateral_raise_cable', c4: 'lateral_raise_band', failures: [] });
  });
});

describe('coverageReport: one condition missing at a time (R-05-083 to R-05-088)', () => {
  const sideDelts = (entries) => entries.filter((e) => e.movementPattern === 'shoulder_abduction');

  test('C1 only: two options (R-05-083, R-05-085)', async () => {
    const entries = without(E6B, 'upright_row', 'lateral_raise_cable');
    assert.equal(sideDelts(entries).length, 2);
    const report = await coverageOf(entries);
    expectUnit(report, 'muscle:side_delts', { options: 2, classes: ['band', 'machine'], c3: 'lateral_raise_band', c4: 'lateral_raise_band', failures: ['C1'] });
    expectUnit(report, 'pattern:shoulder_abduction', { options: 2, failures: ['C1'] });
  });

  test('C2 only: three options of one class (R-05-084, R-05-086)', async () => {
    const base = without(E6B, 'upright_row', 'lateral_raise_cable', 'lateral_raise_machine');
    const entries = [...base, twin(base, 'lateral_raise_band', 'lateral_raise_band_b'), twin(base, 'lateral_raise_band', 'lateral_raise_band_c')];
    const report = await coverageOf(entries);
    expectUnit(report, 'muscle:side_delts', { options: 3, classes: ['band'], c3: 'lateral_raise_band', c4: 'lateral_raise_band', failures: ['C2'] });
    expectUnit(report, 'pattern:shoulder_abduction', { options: 3, failures: ['C2'] });
  });

  test('C3 only: no low-skill joint-friendly option (R-05-087)', async () => {
    const entries = withChanges(without(E6B, 'upright_row'), {
      lateral_raise_band: (e) => { e.skill = 'moderate'; },
      lateral_raise_cable: (e) => { e.skill = 'moderate'; },
      lateral_raise_machine: (e) => { e.skill = 'moderate'; },
    });
    const report = await coverageOf(entries);
    expectUnit(report, 'muscle:side_delts', { options: 3, c3: null, c4: 'lateral_raise_band', failures: ['C3'] });
    expectUnit(report, 'pattern:shoulder_abduction', { options: 3, failures: ['C3'] });
  });

  test('C4 only: no minimal-kit option (R-05-088)', async () => {
    const report = await coverageOf(E6A);
    expectUnit(report, 'muscle:side_delts', { c4: null, failures: ['C4'] });
    expectUnit(report, 'pattern:shoulder_abduction', { c4: null, failures: ['C4'] });
  });

  test('C4 uses the closure of the minimal kit: a household surface meets a [flat_bench, household_surface] clause', async () => {
    const entries = withChanges(E6A, {
      lateral_raise_machine: (e) => { e.equipment.requires = [['flat_bench', 'household_surface']]; },
    });
    expectUnit(await coverageOf(entries), 'muscle:side_delts', { c4: 'lateral_raise_machine', failures: [] });
  });

  test('C4 with a flat bench only is not minimal: the kit does not imply a flat bench', async () => {
    const entries = withChanges(E6A, { lateral_raise_machine: (e) => { e.equipment.requires = [['flat_bench']]; } });
    expectUnit(await coverageOf(entries), 'muscle:side_delts', { c4: null, failures: ['C4'] });
  });

  test('the advisory no-weights witness never fails a unit', async () => {
    const entries = withChanges(E6A, { lateral_raise_machine: (e) => { e.equipment.requires = [['dumbbells']]; } });
    expectUnit(await coverageOf(entries), 'muscle:side_delts', { c4: 'lateral_raise_machine', noWeights: null, failures: [] });
  });
});

describe('coverageReport: only active resolved entries count', () => {
  test('a retired option does not count', async () => {
    const entries = withChanges(E6B, { lateral_raise_band: (e) => { e.status = 'retired'; } });
    expectUnit(await coverageOf(entries), 'muscle:side_delts', { options: 3, c4: null, failures: ['C4'] });
  });

  test('an unresolved option does not count', async () => {
    const entries = withChanges(E6B, {
      lateral_raise_band: (e) => {
        e.hevy = { status: 'unresolved', customTitle: 'Lateral Raise (Band, toy)', type: 'weight_reps', reason: 'synthetic' };
      },
    });
    expectUnit(await coverageOf(entries), 'muscle:side_delts', { options: 3, c4: null, failures: ['C4'] });
    const { classes } = (await coverageOf(entries)).scope;
    assert.equal(count(classes, 'band'), 0);
  });

  test('a secondary muscle is not an option for that muscle', async () => {
    const report = await coverageOf(E6B);
    expectUnit(report, 'muscle:traps', { options: 0, failures: ['C1', 'C2', 'C3', 'C4'] });
  });
});

/** mulberry32, a seeded PRNG (fixed seed: the property test is deterministic). */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('coverageReport: monotone in the option set [TAX 7 item 17]', () => {
  test('adding entries never turns a passing unit into a failing one (seeded subsets)', async () => {
    const pool = [
      ...E6B,
      twin(E6B, 'lateral_raise_band', 'lateral_raise_band_b'),
      twin(E6B, 'nordic_curl', 'nordic_curl_b', (e) => { e.skill = 'low'; }),
      twin(E6B, 'squat_smith', 'squat_smith_b', (e) => { e.equipment = { class: 'dumbbell', requires: [['dumbbells']], loadClass: null }; }),
    ];
    const { db, taxonomy } = await loadToy(pool);
    const ids = [...db.entries.keys()].sort(compareIds);
    const subset = (keep) => ({ ...db, entries: new Map([...db.entries].filter(([id]) => keep.has(id))) });
    const random = prng(20261121);
    for (let round = 0; round < 40; round += 1) {
      const small = new Set(ids.filter(() => random() < 0.5));
      const large = new Set([...small, ...ids.filter(() => random() < 0.5)]);
      const a = await coverageReport(subset(small), taxonomy);
      const b = await coverageReport(subset(large), taxonomy);
      for (const unit of a.units) {
        const bigger = unitOf(b, unit.unit);
        assert.ok(optionCount(bigger) >= optionCount(unit), `round ${round}: ${unit.unit} options never shrink`);
        if (unit.pass) assert.ok(bigger.pass, `round ${round}: ${unit.unit} passes with [${[...small]}] but not with [${[...large]}]`);
      }
    }
  });
});

describe('V6 in validateDatabase', () => {
  test('the coverage report of the run is coverageReport\'s, and failing units are errors', async () => {
    const written = writeDb({ entries: E6A });
    const result = await run({ written, checks: ['V6'] });
    assert.equal(result.loadError, undefined);
    const { report, db, taxonomy } = result;
    assert.deepEqual([...report.ran], ['V6']);
    assert.deepEqual(report.coverage, await coverageReport(db, taxonomy));
    assert.equal(report.coverage.pass, false);
    assert.equal(report.pass, false);
    expectError(result, 'V6', 'knee_flexion');
    expectError(result, 'V6', 'side_delts');
  });

  test('passing units are not reported as errors', async () => {
    const result = await run({ written: writeDb({ entries: E6B }), checks: ['V6'] });
    assert.deepEqual(findProblems(result.report.errors, 'V6', 'side_delts'), [], show(result.report.errors));
    assert.deepEqual(findProblems(result.report.errors, 'V6', 'knee_flexion'), [], show(result.report.errors));
  });

  /** E6 (b) plus a dumbbell and a kettlebell entry: every brief class and every skill level is present. */
  function allScopes() {
    const entries = clone(E6B);
    entries.push(twin(E6B, 'lateral_raise_band', 'lateral_raise_dumbbell_toy', (e) => {
      e.equipment = { class: 'dumbbell', requires: [['dumbbells']], loadClass: null };
      e.smallestStep = { kg: 2.5, lb: 5, basis: 'the next dumbbell up' };
    }));
    entries.push(twin(E6B, 'squat_smith', 'goblet_squat_kettlebell', (e) => {
      e.equipment = { class: 'kettlebell', requires: [['kettlebells']], loadClass: null };
      e.smallestStep = { kg: 2, lb: 3, basis: 'the next bell up' };
    }));
    return entries;
  }
  const scopeErrors = (report, scope) => findProblems(report.errors, 'V6').filter((p) => new RegExp(`\\b${scope}\\b`).test(textOf(p)));
  const UNIT = /\b(muscle|pattern):[a-z_]+/;
  /** A V6 error about scope `scope` naming `token`: it says S1/S2 or "scope", or it names no coverage unit. */
  const scopeFailure = (report, scope, token) =>
    findProblems(report.errors, 'V6', token).some((p) => new RegExp(`\\b${scope}\\b|scope`, 'i').test(textOf(p)) || !UNIT.test(textOf(p)));

  test('scope S1 holds when each of the 8 brief classes has an entry, and fails without a Smith entry (R-05-003)', async () => {
    const complete = await run({ written: writeDb({ entries: allScopes() }), checks: ['V6'] });
    assert.deepEqual(scopeErrors(complete.report, 'S1'), [], show(complete.report.errors));
    const noSmith = await run({ written: writeDb({ entries: without(allScopes(), 'squat_smith') }), checks: ['V6'] });
    assert.ok(scopeFailure(noSmith.report, 'S1', 'smith'), `a V6 scope error names smith: ${show(noSmith.report.errors)}`);
  });

  test('scope S2 fails without a high-skill entry (R-05-004)', async () => {
    const complete = await run({ written: writeDb({ entries: allScopes() }), checks: ['V6'] });
    assert.deepEqual(scopeErrors(complete.report, 'S2'), [], show(complete.report.errors));
    const noHigh = withChanges(without(allScopes(), 'front_squat'), { nordic_curl: (e) => { e.skill = 'moderate'; } });
    const result = await run({ written: writeDb({ entries: noHigh }), checks: ['V6'] });
    assert.ok(scopeFailure(result.report, 'S2', 'high'), `a V6 scope error names the high skill level: ${show(result.report.errors)}`);
    const { skills } = result.report.coverage.scope;
    assert.equal(count(skills, 'high'), 0);
  });
});
