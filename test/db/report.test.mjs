// Tests for engine/db/validate.mjs validateDatabase as a whole: the DbReport of DESIGN.md 4.16 (ran, pass, errors,
// warnings, counts, coverage, mapping), full runs and --checks runs, a complete toy database on which a full run
// passes and the same run through copies of the validator that lack a lazily loaded module (follow-up F-6b),
// determinism, V9 (size, a warning only), and one
// seeded invalid database per failing check from test/fixtures/db/failures.json, run through validateDatabase and
// through the db-validate script itself (DESIGN.md 13.1, REQUIREMENTS R-05-005, R-05-080). Expected results come from
// the design documents, never from the implementation.

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { loadDatabase, loadTaxonomy } from '../../engine/db/load.mjs';
import { validateDatabase } from '../../engine/db/validate.mjs';
import * as validateModule from '../../engine/db/validate.mjs';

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

const checkNumber = (check) => Number(check.slice(1));
const byCheck = (a, b) => checkNumber(a) - checkNumber(b);
const ranOf = (report) => [...report.ran].sort(byCheck);
/** Checks whose module may still be missing: they may be absent from `ran` and reported pending instead. */
const LAZY = [...(RENDERER_PRESENT ? [] : ['V8']), ...(RULES_LOADER_PRESENT ? [] : ['V10'])];

async function captureError(fn) {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

function containsNumber(value, n) {
  if (value === n) return true;
  if (value && typeof value === 'object') return Object.values(value).some((v) => containsNumber(v, n));
  return false;
}

describe('validateDatabase: the report', () => {
  test('a run with checks reports exactly the checks it ran', async () => {
    const result = await run({ checks: ['V3', 'V1'] });
    assert.deepEqual(ranOf(result.report), ['V1', 'V3']);
    assert.ok(Array.isArray(result.report.errors));
    assert.ok(Array.isArray(result.report.warnings));
  });

  test('a full run on the toy base runs every check and fails on coverage only', async () => {
    const { report } = await run();
    const ran = ranOf(report);
    for (const check of ALL_CHECKS) {
      if (!LAZY.includes(check)) assert.ok(ran.includes(check), `${check} ran: ${ran}`);
    }
    assert.equal(report.pass, false, 'coverage (V6) fails on a toy database');
    assert.ok(findProblems(report.errors, 'V6').length > 0, show(report.errors));
    for (const check of ['V1', 'V2', 'V3', 'V4', 'V5', 'V7', 'V9', 'V11', 'V12', ...['V8', 'V10'].filter((c) => !LAZY.includes(c))]) {
      assert.deepEqual(findProblems(report.errors, check), [], `no ${check} error on the toy base`);
    }
    assert.equal(report.coverage.pass, false);
    assert.equal(typeof report.mapping, 'object');
  });

  test('counts give the number of entries (R-05-005)', async () => {
    const { report } = await run({ checks: ['V9'] });
    assert.equal(typeof report.counts, 'object');
    assert.ok(containsNumber(report.counts, BASE.length), `counts hold ${BASE.length}: ${show(report.counts)}`);
  });

  test('the same input gives the same report', async () => {
    const written = writeDb();
    const first = await run({ written });
    const second = await run({ written });
    assert.deepEqual(first.report, second.report);
  });

  test('validateDatabase changes none of its inputs', async () => {
    const written = writeDb();
    const paths = pathsFor(written.root);
    const taxonomy = await loadTaxonomy(paths);
    const db = await loadDatabase(paths, taxonomy);
    const manifest = clone(written.manifest);
    const registry = clone(REGISTRY);
    const entriesBefore = clone([...db.entries.values()]);
    await validateDatabase({ db, manifest, taxonomy, rules: RULES, registry, notesEn: NOTES_EN });
    assert.deepEqual([...db.entries.values()], entriesBefore);
    assert.deepEqual(manifest, written.manifest);
    assert.deepEqual(registry, REGISTRY);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// A full run needs every lazily loaded module (follow-up F-6b). DESIGN.md 4.16 "Never: ... report a pass when a check
// could not run (a check whose dependency has not landed is reported pending, which fails a full run)"; 14.1 (S3-02):
// V8 and V10 load S4-12's renderer and S4-08's rules loader lazily and report pending until they land. So that this
// holds whatever the repository holds, the tests build temporary copies of the validator's module graph, one without
// each lazily loaded module, and run one full run through each and through the validator itself, on a complete toy
// database: one on which a full run passes, so a copy's failure can only come from the module it lacks.
// ---------------------------------------------------------------------------------------------------------------

/** DESIGN.md 3 and 14.1: the modules V8 and V10 load lazily. */
const LAZY_MODULES = { V8: 'engine/notes/render.mjs', V10: 'engine/rules/load.mjs' };
const VALIDATOR_FILE = 'engine/db/validate.mjs';
const RELATIVE_SPECIFIERS = [/\bfrom\s*['"](\.{1,2}\/[^'"]+)['"]/g, /\bimport\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g, /\brequire\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g];

/** The repository files that the validator and its lazily loaded modules reach through relative imports and requires. */
function validatorGraph() {
  const seen = new Set();
  const todo = [VALIDATOR_FILE, ...Object.values(LAZY_MODULES)];
  while (todo.length > 0) {
    const rel = todo.pop();
    if (seen.has(rel) || !fs.existsSync(path.join(REPO, rel))) continue;
    seen.add(rel);
    if (!rel.endsWith('.mjs')) continue;
    const text = fs.readFileSync(path.join(REPO, rel), 'utf8');
    for (const re of RELATIVE_SPECIFIERS) {
      for (const [, spec] of text.matchAll(re)) todo.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)));
    }
  }
  return [...seen].sort(compareIds);
}

/**
 * A temporary copy of the validator's module graph and the schemas it reads, without the files `without`, imported
 * from its own folder (so it is a module instance of its own). Returns the copy's engine/db/validate.mjs.
 */
async function validatorCopy(without = [], edit = () => {}) {
  const root = fs.mkdtempSync(path.join(TMP, 'validator-'));
  for (const rel of validatorGraph()) {
    if (without.includes(rel)) continue;
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.copyFileSync(path.join(REPO, rel), path.join(root, rel));
  }
  fs.cpSync(path.join(REPO, 'schemas'), path.join(root, 'schemas'), { recursive: true });
  for (const rel of without) assert.equal(fs.existsSync(path.join(root, rel)), false, `the copy lacks ${rel}`);
  edit(root);
  return import(pathToFileURL(path.join(root, VALIDATOR_FILE)).href);
}

/**
 * A toy database that meets every coverage condition [TAX T11], so a full run on it passes: the toy base, three
 * entries per pattern and primary set (an isolation pattern takes one primary at a time; another pattern its first
 * three allowed primaries), of classes dumbbell, cable and machine, the dumbbell one low-skill, joint-friendly (no
 * stress at all) and available with the minimal kit, each swapping to the next of its three; and a Smith machine and
 * a kettlebell entry, the first at skill high, for scope S1 and S2.
 */
function completeEntries() {
  const templates = { dumbbell: 'bicep_curl_dumbbell', cable: 'bicep_curl_cable', machine: 'chest_press_machine' };
  const hevyGroup = new Map(TAXONOMY_RAW.muscles.map((m) => [m.id, m.hevyGroup]));
  const hevyDefault = new Map(TAXONOMY_RAW.equipmentClasses.map((c) => [c.id, c.hevyDefault]));
  const noStress = Object.fromEntries(TAXONOMY_RAW.jointRegions.map((region) => [region, 0]));
  const units = TAXONOMY_RAW.patterns.flatMap((p) =>
    p.kind === 'isolation' ? p.allowedPrimary.map((m) => ({ pattern: p.id, primary: [m] })) : [{ pattern: p.id, primary: p.allowedPrimary.slice(0, 3) }],
  );
  const generated = units.flatMap((unit, u) => {
    const tag = String(u).padStart(2, '0');
    const ids = Object.keys(templates).map((cls) => `cov_${tag}_${cls}`);
    return Object.entries(templates).map(([cls, from], k) => {
      const e = clone(entryOf(BASE, from));
      const title = `Toy ${unit.pattern.replaceAll('_', ' ')} ${tag} ${cls}`;
      Object.assign(e, {
        id: ids[k],
        name: title,
        movementPattern: unit.pattern,
        unilateral: false,
        liftFamily: null,
        role: 'accessory',
        assistance: [],
        muscles: { primary: [...unit.primary], secondary: [], emphasis: [] },
        joints: { ...noStress },
        tags: [],
        cautions: [],
        proxies: [],
        repsCap: 15,
        swaps: [{ entryId: ids[(k + 1) % ids.length], reasons: ['joint_friendlier'] }],
      });
      e.hevy = {
        status: 'resolved',
        templateId: `TOYCOV${tag}${k}`,
        title,
        type: 'weight_reps',
        verifiedAt: '2026-11-20',
        snapshot: { equipment: hevyDefault.get(cls), primary: hevyGroup.get(unit.primary[0]), secondary: [] },
        aliases: [],
        reviewOk: [],
      };
      e.coaching.defaults = { hypertrophy: { repRange: [8, 12], rir: [1, 2], restSec: 90 }, strength: { repRange: [5, 8], rir: [1, 2], restSec: 120 } };
      e.coaching.rangeAlternatives = [];
      return e;
    });
  });
  const smith = clone(entryOf(BASE, 'bench_press_barbell'));
  Object.assign(smith, { id: 'bench_press_smith', name: 'Bench Press (Smith Machine)', skill: 'high' });
  smith.equipment = { class: 'smith', requires: [['smith_machine'], ['flat_bench']], loadClass: null };
  smith.hevy = { ...smith.hevy, templateId: 'TOYSMITH1', title: 'Bench Press (Smith Machine)', snapshot: { ...smith.hevy.snapshot, equipment: 'machine' } };
  const kettlebell = clone(entryOf(BASE, 'goblet_squat'));
  Object.assign(kettlebell, { id: 'goblet_squat_kettlebell', name: 'Goblet Squat (Kettlebell)' });
  kettlebell.equipment = { class: 'kettlebell', requires: [['kettlebells']], loadClass: null };
  // TAX 2.3: the default kettlebell grids 4, 6, 8, 12, ... kg and 10 to 50 by 5, 53, 62, 70 lb; their smallest gaps.
  kettlebell.smallestStep = { kg: 2, lb: 3, basis: 'the next bell minus the current one' };
  kettlebell.hevy = { ...kettlebell.hevy, templateId: 'TOYKB1', title: 'Goblet Squat (Kettlebell)', snapshot: { ...kettlebell.hevy.snapshot, equipment: 'kettlebell' } };
  return [...clone(BASE), ...generated, smith, kettlebell];
}

/** The complete toy database as a repository root, with the toy registry, the 6b defaults and the phrasebook. */
function writeCompleteDb() {
  const written = writeDb({ entries: completeEntries() });
  writeRootFile(written.root, ['data', 'evidence', 'registry.json'], REGISTRY);
  writeRootFile(written.root, ['data', 'rules.json'], RULES_RAW);
  writeRootFile(written.root, ['data', 'notes', 'en.json'], NOTES_EN);
  return written;
}

/** A full run of `validator` (a module like engine/db/validate.mjs) through both entry points: the loaded files and db-validate. */
async function fullRuns(validator, written) {
  const paths = pathsFor(written.root);
  const taxonomy = await loadTaxonomy(paths);
  const db = await loadDatabase(paths, taxonomy);
  return {
    validateDatabase: await validator.validateDatabase({ db, manifest: clone(written.manifest), taxonomy, rules: RULES, registry: clone(REGISTRY), notesEn: NOTES_EN }),
    'db-validate': await validator.runDbValidate(pathsFor(written.root)),
  };
}

describe('a full run while a lazily loaded module is missing never passes (DESIGN.md 4.16, 14.1; F-6b)', () => {
  /** A full run can pass only once the renderer, the rules loader and the English phrasebook are all there. */
  const READY = RENDERER_PRESENT && RULES_LOADER_PRESENT && NOTES_EN !== null;
  let written = null;
  let reference = null;
  before(async () => {
    written = writeCompleteDb();
    reference = await fullRuns(validateModule, written);
  });

  test('the module graph copied holds the validator and both lazily loaded modules', () => {
    const graph = validatorGraph();
    for (const rel of [VALIDATOR_FILE, ...Object.values(LAZY_MODULES).filter((rel) => fs.existsSync(path.join(REPO, rel)))]) {
      assert.ok(graph.includes(rel), `${rel} is in the copied graph: ${graph}`);
    }
  });

  test('a full run on the complete toy database passes and is a release, by both entry points, once every module is there', () => {
    for (const [entry, report] of Object.entries(reference)) {
      assert.deepEqual(ranOf(report), ALL_CHECKS, `${entry} ran every check`);
      assert.deepEqual(report.errors, [], `${entry}: no error on the complete toy database: ${show(report.errors)}`);
      if (READY) {
        assert.deepEqual(report.pending, [], `${entry}: nothing pending`);
        assert.equal(report.pass, true, `${entry} passes`);
        assert.equal(report.release, true, `${entry} is a release`);
        assert.equal(report.coverage.pass, true, `${entry}: coverage passes`);
      } else {
        assert.equal(report.pass, false, `${entry}: a full run with a module or the phrasebook missing does not pass`);
        assert.ok(report.pending.length > 0, `${entry}: what is missing is reported pending`);
      }
    }
  });

  test('a temporary copy of the module graph reports exactly what the validator reports', async () => {
    assert.deepEqual(await fullRuns(await validatorCopy(), written), reference);
  });

  const variants = [
    ['the note renderer', ['V8']],
    ['the rules loader', ['V10']],
    ['both modules', ['V8', 'V10']],
  ];
  for (const [label, checks] of variants) {
    const files = checks.map((check) => LAZY_MODULES[check]);
    test(`without ${label} (${files.join(', ')}): ${checks.join(' and ')} pending, nothing else changed, no pass and no release`, async () => {
      const runs = await fullRuns(await validatorCopy(files), written);
      for (const [entry, report] of Object.entries(runs)) {
        const expected = reference[entry];
        assert.deepEqual(ranOf(report), ALL_CHECKS, `${entry} ran every check`);
        for (const check of checks) {
          assert.equal(report.status[check], 'pending', `${entry}: ${check} is pending: ${show(report.status)}`);
          assert.ok(findProblems(report.pending, check).length > 0, `${entry}: a pending item of ${check}: ${show(report.pending)}`);
          assert.deepEqual(findProblems(report.errors, check), [], `${entry}: ${check} is pending, not failing`);
        }
        const others = ALL_CHECKS.filter((check) => !checks.includes(check));
        assert.deepEqual(
          Object.fromEntries(others.map((check) => [check, report.status[check]])),
          Object.fromEntries(others.map((check) => [check, expected.status[check]])),
          `${entry}: every other check as the validator reports it`,
        );
        assert.deepEqual(report.errors, expected.errors, `${entry}: the same errors`);
        assert.equal(report.pass, false, `${entry}: a full run with ${checks.join(' and ')} pending never passes`);
        assert.equal(report.release, false, `${entry}: and is never a release`);
      }
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// db-validate reports a rules file that cannot be read or loaded as a failure of V10, whatever the error (B3-PH7-17,
// B1-PH7-01). runDbValidate's contract (DESIGN.md 4.16: "a file that cannot be loaded is reported as a failure of its
// check ... rules V10 instead of being thrown"; 6a: "a check that cannot run is a failure") covers an error that is
// not an EngineError too: the rules loader's own drift check (its RULE_KEYS against its schema) and an unreadable file.
// V3 and V8 then report their rules-file parts as not checked (validateDatabase's rulesError).
// ---------------------------------------------------------------------------------------------------------------

describe('db-validate never throws on a rules file that cannot be read or loaded (B3-PH7-17)', () => {
  /** A toy repository with the toy registry, the 6b defaults at data/rules.json and the phrasebook. */
  function toyRepository() {
    const written = writeDb();
    writeRootFile(written.root, ['data', 'evidence', 'registry.json'], REGISTRY);
    writeRootFile(written.root, ['data', 'rules.json'], RULES_RAW);
    writeRootFile(written.root, ['data', 'notes', 'en.json'], NOTES_EN);
    return written;
  }
  /** The copy's rules schema lists one key the engine's RULE_KEYS lack: its loader throws a plain Error. */
  const schemaDrift = (root) => {
    const file = path.join(root, 'schemas', 'rules.schema.json');
    const schema = JSON.parse(fs.readFileSync(file, 'utf8'));
    schema.properties.parameters.properties['toy.extraKey'] = { type: 'object' };
    schema.properties.parameters.required = [...(schema.properties.parameters.required ?? []), 'toy.extraKey'];
    fs.writeFileSync(file, JSON.stringify(schema), 'utf8');
  };
  const codesOf = (report, check) => findProblems(report.errors, check).map((p) => p.code);

  test('a rules loader whose engine and schema disagree: V10 fails with RULES_INVALID, V3 reports its limits unchecked', async () => {
    const copy = await validatorCopy([], schemaDrift);
    const written = toyRepository();
    let report;
    await assert.doesNotReject(async () => { report = await copy.runDbValidate(pathsFor(written.root), { checks: ['V3', 'V10'] }); });
    if (!RULES_LOADER_PRESENT) {
      assert.ok(reportsPending(report, 'V10'), `without the rules loader V10 is pending: ${show(report)}`);
      return;
    }
    assert.equal(report.status.V10, 'fail', show(report.status));
    assert.ok(codesOf(report, 'V10').includes('RULES_INVALID'), show(report.errors));
    assert.ok(findProblems(report.errors, 'V10').some((p) => /different rules keys/.test(p.message)), `the loader's message is reported: ${show(report.errors)}`);
    assert.equal(report.status.V3, 'fail', show(report.status));
    assert.ok(codesOf(report, 'V3').includes('RULES_UNREADABLE'), show(report.errors));
    assert.equal(report.pass, false);
  });

  test('the same drift on a full run: a report with V10 failed, no pass and no release', async () => {
    if (!RULES_LOADER_PRESENT) return;
    const copy = await validatorCopy([], schemaDrift);
    const report = await copy.runDbValidate(pathsFor(toyRepository().root));
    assert.deepEqual(ranOf(report), ALL_CHECKS);
    assert.equal(report.status.V10, 'fail', show(report.status));
    assert.equal(report.pass, false);
    assert.equal(report.release, false);
  });

  test('an unreadable data/rules.json: V10 fails with RULES_INVALID naming the file, V3 reports its limits unchecked', async (t) => {
    const written = toyRepository();
    const file = path.join(written.root, 'data', 'rules.json');
    fs.chmodSync(file, 0o000);
    try {
      let readable = true;
      try {
        fs.readFileSync(file);
      } catch {
        readable = false;
      }
      if (readable) {
        t.skip('this process reads a file without read permission (it runs as root), so the case cannot be made');
        return;
      }
      let report;
      await assert.doesNotReject(async () => { report = await validateModule.runDbValidate(pathsFor(written.root), { checks: ['V3', 'V10'] }); });
      assert.equal(report.status.V10, 'fail', show(report.status));
      const v10 = findProblems(report.errors, 'V10');
      assert.ok(v10.some((p) => p.code === 'RULES_INVALID' && /rules\.json/.test(textOf(p))), show(report.errors));
      assert.ok(codesOf(report, 'V3').includes('RULES_UNREADABLE'), show(report.errors));
    } finally {
      fs.chmodSync(file, 0o644);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The same contract for the other data files db-validate reads (B3-PH7-17): a file that exists but cannot be read is
// a failure of its check (taxonomy V2, database V1, registry V11, English phrasebook V8), never a throw. A missing
// file keeps its own codes (TAXONOMY_UNREADABLE, DB_UNREADABLE, FILE_MISSING). Each case skips when the process still
// reads a file without read permission (it runs as root).
// ---------------------------------------------------------------------------------------------------------------

describe('db-validate never throws on another data file that cannot be read (B3-PH7-17)', () => {
  const UNREADABLE_CASES = [
    { rel: ['data', 'taxonomy.json'], check: 'V2', code: 'TAXONOMY_UNREADABLE', names: /data\/taxonomy\.json/ },
    { rel: ['data', 'exercises', 'manifest.json'], check: 'V1', code: 'DB_UNREADABLE', names: /manifest\.json/ },
    { rel: ['data', 'exercises', 'arms.json'], check: 'V1', code: 'DB_UNREADABLE', names: /arms\.json/ },
    { rel: ['data', 'evidence', 'registry.json'], check: 'V11', code: 'FILE_UNREADABLE', names: /registry\.json/ },
    { rel: ['data', 'notes', 'en.json'], check: 'V8', code: 'FILE_UNREADABLE', names: /en\.json/ },
  ];

  for (const { rel, check, code, names } of UNREADABLE_CASES) {
    test(`an unreadable ${rel.join('/')}: ${check} fails with ${code} naming the file, in a full run and a ${check} run`, async (t) => {
      const { root } = writeDb();
      writeRootFile(root, ['data', 'evidence', 'registry.json'], REGISTRY);
      writeRootFile(root, ['data', 'rules.json'], RULES_RAW);
      writeRootFile(root, ['data', 'notes', 'en.json'], NOTES_EN ?? {});
      const file = path.join(root, ...rel);
      fs.chmodSync(file, 0o000);
      try {
        let readable = true;
        try {
          fs.readFileSync(file);
        } catch {
          readable = false;
        }
        if (readable) {
          t.skip('this process reads a file without read permission (it runs as root), so the case cannot be made');
          return;
        }
        for (const checks of [undefined, [check]]) {
          const label = checks === undefined ? 'full run' : `${check} run`;
          let report;
          await assert.doesNotReject(async () => {
            report = await validateModule.runDbValidate(pathsFor(root), checks === undefined ? {} : { checks });
          }, `${label}: db-validate reports instead of throwing`);
          assert.equal(report.status[check], 'fail', `${label}: ${show(report.status)}`);
          const hits = findProblems(report.errors, check).filter((p) => p.code === code);
          assert.ok(hits.some((p) => names.test(textOf(p))), `${label}: a ${check} ${code} naming the file: ${show(report.errors)}`);
          assert.ok(report.ran.includes(check), `${label}: ${check} is among the checks run: ${show(report.ran)}`);
          assert.equal(report.pass, false, label);
          assert.equal(report.release, false, label);
        }
      } finally {
        fs.chmodSync(file, 0o644);
      }
    });
  }
});

describe('V9: the size of the database (a warning, never an error)', () => {
  /** n copies of crunch under new ids and templates, in the trunk slice. */
  function crunchCopies(n, { retired = 0 } = {}) {
    const crunch = entryOf(BASE, 'crunch');
    return Array.from({ length: n }, (_, i) => {
      const copy = clone(crunch);
      const tag = String(i).padStart(3, '0');
      copy.id = `crunch_copy_${tag}`;
      copy.name = `Crunch copy ${tag}`;
      copy.hevy.templateId = `TOYC${tag}`;
      copy.hevy.title = `Crunch copy ${tag}`;
      copy.swaps = [{ entryId: 'dead_bug', reasons: ['joint_friendlier'] }];
      if (i < retired) copy.status = 'retired';
      return copy;
    });
  }
  const runV9 = (entries) => run({ written: writeDb({ entries }), checks: ['V9'] });

  test('20 active entries: a V9 warning and no V9 error', async () => {
    const { report } = await runV9(BASE);
    assert.ok(findProblems(report.warnings, 'V9').length > 0, show(report.warnings));
    assert.deepEqual(findProblems(report.errors, 'V9'), []);
    assert.deepEqual(ranOf(report), ['V9']);
  });

  for (const [label, extra, retired, warns] of [
    ['150 active entries: no warning', 130, 0, false],
    ['149 active and 1 retired entry: a warning (retired entries do not count)', 130, 1, true],
    ['250 active entries: no warning', 230, 0, false],
    ['251 active entries: a warning', 231, 0, true],
  ]) {
    test(label, async () => {
      const { report } = await runV9([...BASE, ...crunchCopies(extra, { retired })]);
      assert.equal(findProblems(report.warnings, 'V9').length > 0, warns, show(report.warnings));
      assert.deepEqual(findProblems(report.errors, 'V9'), []);
    });
  }
});

describe('seeded invalid databases: one per failing check (test/fixtures/db/failures.json, R-05-080)', () => {
  const { cases } = readJsonFile(path.join(FIXTURES, 'failures.json'));

  const setAt = (target, keys, value) => {
    const last = keys.at(-1);
    const parent = keys.slice(0, -1).reduce((node, key) => node[key], target);
    parent[last] = value;
  };
  const deleteAt = (target, keys) => {
    const parent = keys.slice(0, -1).reduce((node, key) => node[key], target);
    delete parent[keys.at(-1)];
  };

  /** The case's toy repository: the toy base, taxonomy, registry and rules with its ops applied. */
  function seed(c) {
    const entries = clone(BASE);
    const taxonomy = clone(TAXONOMY_RAW);
    const registry = clone(REGISTRY);
    const rawRules = clone(RULES_RAW);
    const releasedIds = [];
    for (const op of c.ops) {
      if (op.op === 'set') setAt(entryOf(entries, op.entry), op.path, op.value);
      else if (op.op === 'delete') deleteAt(entryOf(entries, op.entry), op.path);
      else if (op.op === 'registry') setAt(entryOf(registry.sources, op.source), op.path, op.value);
      else if (op.op === 'rules') setAt(rawRules.parameters[op.key], op.path, op.value);
      else if (op.op === 'released-id') releasedIds.push(op.value);
      else if (op.op === 'taxonomy-push') op.path.reduce((node, key) => node[key], taxonomy).push(op.value);
      else throw new Error(`unknown op ${op.op}`);
    }
    const written = writeDb({
      entries,
      taxonomy,
      manifest: (m) => ({ ...m, releasedIds: [...m.releasedIds, ...releasedIds].sort(compareIds) }),
    });
    return { written, registry, rawRules };
  }

  const LAZY_MODULES = { renderer: RENDERER_PRESENT, rulesLoader: RULES_LOADER_PRESENT };
  /** The case fails with its named check, naming its entry or token; a `needs` case may instead report pending. */
  function expectCase(result, c, { loadOk = false } = {}) {
    const id = c.entry ?? c.token;
    if (c.needs === undefined) return expectError(result, c.check, id, { loadOk });
    assert.ok(Object.hasOwn(LAZY_MODULES, c.needs), `failures.json: unknown needs ${c.needs}`);
    return expectErrorOrPending(result, c.check, id, LAZY_MODULES[c.needs]);
  }

  test('there is a case for every check that can fail: V1 to V8 and V10 to V12', () => {
    assert.deepEqual(cases.map((c) => c.check).sort(byCheck), ALL_CHECKS.filter((c) => c !== 'V9'));
  });

  for (const c of cases) {
    test(`${c.check}: ${c.name}`, async () => {
      const { written, registry, rawRules } = seed(c);
      if (c.loaderThrows !== undefined) {
        const error = await captureError(() => run({ written, checks: [c.check] }));
        assert.ok(error, 'the runtime loader refuses the case');
        assert.equal(error.code, c.loaderThrows);
        assert.equal(error.exit, 3);
        assert.ok(namesId(errorText(error), c.entry ?? c.token), errorText(error));
        return;
      }
      expectCase(await run({ written, checks: [c.check], registry, rules: makeRules(rawRules) }), c, { loadOk: c.loadOk === true });
    });

    test(`${c.check} through db-validate (runDbValidate on the files): ${c.name}`, async () => {
      const { written, registry, rawRules } = seed(c);
      const result = await runScript({ written, checks: [c.check], registry, rules: rawRules });
      expectReported(result);
      expectCase(result, c);
    });
  }
});
