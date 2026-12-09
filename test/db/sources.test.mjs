// Tests for db-validate checks V5 (sources of ratings, cautions, attributions and dissent), V10 (the rules file loads,
// and its sources pass S4-08's checkRuleSources) and V11 (the evidence registry's own rules, data/evidence/README.md),
// on loaded files and through the db-validate script, which reports a rules file or registry that does not load under
// V10 or V11 instead of throwing: DESIGN.md 4.8, 4.16, 6a, D-017, REQUIREMENTS R-03-008, R-03-020, R-03-024,
// R-03-029, R-05-033, R-05-034, R-05-080, R-05-089, R-05-090. Expected results come from the design documents, never
// from the implementation.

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

/** Runs `checks` on the toy base after `change(e)`, with optional rules and registry. */
async function runOn(checks, change = () => {}, { rules, registry } = {}) {
  const entries = baseWith((list, e) => change(e, list));
  return run({ written: writeDb({ entries }), checks, rules, registry });
}
const expectV5 = async (id, change) => expectError(await runOn(['V5'], change), 'V5', id);
const expectV5Clean = async (change) => expectNoError(await runOn(['V5'], change), ['V5']);

/** A copy of the toy registry with `change(registry, source)` applied; source(id) finds a source. */
function registryWith(change) {
  const registry = clone(REGISTRY);
  change(registry, (id) => registry.sources.find((s) => s.id === id));
  return registry;
}

describe('V5: sources of ratings, cautions and attributions', () => {
  test('the toy database has no V5 error', async () => {
    const result = await runOn(['V5']);
    expectNoError(result, ['V5']);
    assert.deepEqual([...result.report.ran], ['V5']);
  });

  test('a tier citing a source id that is not in the registry (R-05-033)', async () => {
    await expectV5('crunch', (e) => { e('crunch').tiers.hypertrophy.sources = ['SRC-missing-2026']; });
  });

  test('a tier citing a claim id that is not in the registry', async () => {
    await expectV5('crunch', (e) => { e('crunch').tiers.strength.sources = ['SRC-toy-2026#99']; });
  });

  test('a caution citing an unknown id', async () => {
    await expectV5('bench_press_barbell', (e) => { e('bench_press_barbell').cautions[0].sources = ['SRC-missing-2026#1']; });
  });

  test('a long-length rating citing an unknown id', async () => {
    await expectV5('glute_bridge', (e) => { e('glute_bridge').longLength.sources = ['SRC-missing-2026#2']; });
  });

  test('a proxy citing an unknown id', async () => {
    await expectV5('crunch', (e) => {
      e('crunch').proxies = [{ entryId: 'dead_bug', kind: 'related', ratio: 1, confidence: 'low', sources: ['SRC-missing-2026#3'] }];
    });
  });

  test('a top tier whose only source is an unverified claim (R-03-008)', async () => {
    await expectV5('squat_barbell', (e) => { e('squat_barbell').tiers.strength.sources = ['SRC-toy-2026#4']; });
  });

  test('an upper tier whose only source is a refuted claim', async () => {
    await expectV5('bench_press_barbell', (e) => { e('bench_press_barbell').tiers.hypertrophy.sources = ['SRC-toy-2026#5']; });
  });

  test('a top tier citing a source but no verified claim', async () => {
    await expectV5('squat_barbell', (e) => { e('squat_barbell').tiers.hypertrophy.sources = ['SRC-toy-2026']; });
  });

  test('a middle or lower tier may cite a whole source', async () => {
    await expectV5Clean((e) => {
      e('crunch').tiers.hypertrophy.sources = ['SRC-toy-2026'];
      e('crunch').tiers.strength.sources = ['SRC-dissent-2026'];
    });
  });

  test('a caution whose only source is an unverified claim (R-05-090)', async () => {
    await expectV5('romanian_deadlift_barbell', (e) => { e('romanian_deadlift_barbell').cautions[0].sources = ['SRC-toy-2026#4']; });
  });

  test('a caution citing a source but no verified claim', async () => {
    await expectV5('lat_pulldown_cable', (e) => { e('lat_pulldown_cable').cautions[0].sources = ['SRC-toy-2026']; });
  });

  const helms = (claim) => ({ expert: 'Eric Helms', claim });

  test('an attribution to a verified claim of the expert\'s own source, labelled named_expert, passes', async () => {
    await expectV5Clean((e) => {
      Object.assign(e('bench_press_barbell').tiers.strength, {
        sources: ['SRC-helms-2026#1'],
        attributions: [helms('SRC-helms-2026#1')],
        basis: 'named_expert',
      });
      Object.assign(e('bench_press_barbell').cautions[0], {
        sources: ['SRC-helms-2026#1'],
        attributions: [helms('SRC-helms-2026#1')],
        basis: 'named_expert',
      });
    });
  });

  test('an attribution to an unverified claim (R-05-034, D-017)', async () => {
    await expectV5('bench_press_barbell', (e) => {
      Object.assign(e('bench_press_barbell').tiers.strength, {
        sources: ['SRC-toy-2026#1', 'SRC-helms-2026#2'],
        attributions: [helms('SRC-helms-2026#2')],
        basis: 'named_expert',
      });
    });
  });

  test('an attribution to another expert\'s verified claim', async () => {
    await expectV5('bench_press_barbell', (e) => {
      Object.assign(e('bench_press_barbell').tiers.strength, {
        sources: ['SRC-nippard-2026#1'],
        attributions: [helms('SRC-nippard-2026#1')],
        basis: 'named_expert',
      });
    });
  });

  test('an attribution to a verified claim of a source with no expert', async () => {
    await expectV5('bench_press_barbell', (e) => {
      Object.assign(e('bench_press_barbell').tiers.strength, { attributions: [helms('SRC-toy-2026#1')], basis: 'named_expert' });
    });
  });

  test('an attribution to a claim that does not exist', async () => {
    await expectV5('bench_press_barbell', (e) => {
      Object.assign(e('bench_press_barbell').tiers.strength, { attributions: [helms('SRC-helms-2026#9')], basis: 'named_expert' });
    });
  });

  test('an attribution on a caution names a verified claim of that expert', async () => {
    await expectV5('squat_barbell', (e) => {
      Object.assign(e('squat_barbell').cautions[1], {
        sources: ['SRC-toy-2026#2', 'SRC-nippard-2026#1'],
        attributions: [helms('SRC-nippard-2026#1')],
        basis: 'named_expert',
      });
    });
  });

  test('basis named_expert without an attribution (R-03-024)', async () => {
    await expectV5('crunch', (e) => { e('crunch').tiers.hypertrophy.basis = 'named_expert'; });
  });

  test('basis general_practice with an attribution (R-03-024)', async () => {
    await expectV5('bench_press_barbell', (e) => {
      Object.assign(e('bench_press_barbell').tiers.strength, { sources: ['SRC-helms-2026#1'], attributions: [helms('SRC-helms-2026#1')] });
    });
  });

  test('a dissent citing an id that is not in the registry (R-03-020)', async () => {
    await expectV5('crunch', (e) => {
      e('crunch').tiers.hypertrophy.dissent = { text: 'Some coaches rate it lower.', sources: ['SRC-missing-2026#1'] };
    });
  });

  test('a dissent citing a registry claim passes', async () => {
    await expectV5Clean((e) => {
      e('crunch').tiers.hypertrophy.dissent = { text: 'Some coaches rate it lower.', sources: ['SRC-dissent-2026#1'] };
      e('squat_barbell').cautions[0].dissent = { text: 'Some allow a slight rounding.', sources: ['SRC-dissent-2026'] };
    });
  });
});

describe('V10: the rules file and its sources', () => {
  test('the defaults fixture with the toy registry has no V10 error', async () => {
    const result = await runOn(['V10']);
    expectNoError(result, ['V10']);
    if (RULES_LOADER_PRESENT) assert.ok(!reportsPending(result.report, 'V10'), `V10 ran: ${show(result.report)}`);
  });

  test('an evidence parameter citing an id missing from the registry', async () => {
    const rules = rulesWith((raw) => { raw.parameters['volume.bands'].sources = ['SRC-missing-2026#1']; });
    expectErrorOrPending(await runOn(['V10'], undefined, { rules }), 'V10', 'volume.bands', RULES_LOADER_PRESENT);
  });

  test('an evidence parameter citing an unverified claim', async () => {
    const rules = rulesWith((raw) => { raw.parameters['sets.min'].sources = ['SRC-fixture-2026#2']; });
    expectErrorOrPending(await runOn(['V10'], undefined, { rules }), 'V10', 'sets.min', RULES_LOADER_PRESENT);
  });

  test('a parameter dissent citing an id missing from the registry', async () => {
    const rules = rulesWith((raw) => {
      raw.parameters['rest.ranges'].dissent = { text: 'Longer rests suit heavy compounds.', sources: ['SRC-missing-2026#4'] };
    });
    expectErrorOrPending(await runOn(['V10'], undefined, { rules }), 'V10', 'rest.ranges', RULES_LOADER_PRESENT);
  });

  test('a registry without the rules file\'s sources fails V10', async () => {
    const registry = registryWith((r) => { r.sources = r.sources.filter((s) => s.id !== 'SRC-fixture-2026'); });
    expectErrorOrPending(await runOn(['V10'], undefined, { registry }), 'V10', undefined, RULES_LOADER_PRESENT);
  });
});

describe('V11: the evidence registry rules (data/evidence/README.md)', () => {
  test('the toy registry has no V11 error', async () => {
    const result = await runOn(['V11']);
    expectNoError(result, ['V11']);
    assert.deepEqual([...result.report.ran], ['V11']);
  });

  const cases = [
    ['a duplicate source id', 'SRC-toy-2026', (r, s) => { r.sources.push(clone(s('SRC-toy-2026'))); }],
    ['a duplicate claim id', 'SRC-toy-2026#1', (r, s) => { s('SRC-toy-2026').claims.push(clone(s('SRC-toy-2026').claims[0])); }],
    ['a claim id that is not <source id>#<n>', 'SRC-other-2026#1', (r, s) => { s('SRC-dissent-2026').claims[0].id = 'SRC-other-2026#1'; }],
    ['a claim id with a non-numeric suffix', 'SRC-dissent-2026#a', (r, s) => { s('SRC-dissent-2026').claims[0].id = 'SRC-dissent-2026#a'; }],
    ['a claim status outside verified, unverified and refuted', 'SRC-toy-2026#3', (r, s) => { s('SRC-toy-2026').claims[2].status = 'confirmed'; }],
    ['a claim confidence outside high, moderate and low', 'SRC-toy-2026#2', (r, s) => { s('SRC-toy-2026').claims[1].confidence = 'certain'; }],
    ['an evidence level of 5', 'SRC-toy-2026', (r, s) => { s('SRC-toy-2026').evidence_level = 5; }],
    ['an evidence level of 0', 'SRC-nippard-2026', (r, s) => { s('SRC-nippard-2026').evidence_level = 0; }],
    ['a preprint flag that is not a boolean', 'SRC-helms-2026', (r, s) => { s('SRC-helms-2026').preprint = 'no'; }],
    ['a type outside the list', 'SRC-dissent-2026', (r, s) => { s('SRC-dissent-2026').type = 'blog'; }],
    ['an access value outside the list', 'SRC-dissent-2026', (r, s) => { s('SRC-dissent-2026').access = 'web'; }],
    ['an applies_to tag outside the vocabulary', 'SRC-toy-2026#3', (r, s) => { s('SRC-toy-2026').claims[2].applies_to = ['db.tiers']; }],
    ['a source without a URL', 'SRC-nippard-2026', (r, s) => { s('SRC-nippard-2026').url = ''; }],
    ['an expert who is not one of the four', 'SRC-nippard-2026', (r, s) => { s('SRC-nippard-2026').expert = 'Mike Israetel'; }],
    ['a verified claim whose source names no verifier', 'SRC-dissent-2026', (r, s) => { s('SRC-dissent-2026').verification.checked_by = []; }],
    ['a verified claim whose source has no check date', 'SRC-dissent-2026', (r, s) => { s('SRC-dissent-2026').verification.checked_on = null; }],
    ['a verified claim whose source lists nothing opened', 'SRC-dissent-2026', (r, s) => { s('SRC-dissent-2026').verification.opened = []; }],
    ['a quote of 26 words (R-03-029)', 'SRC-toy-2026#1', (r, s) => { s('SRC-toy-2026').claims[0].quote += ' twenty-six'; }],
  ];
  for (const [name, id, change] of cases) {
    test(`fails on ${name}, naming ${id}`, async () => {
      expectError(await runOn(['V11'], undefined, { registry: registryWith(change) }), 'V11', id);
    });
  }

  test('a quote of exactly 25 words passes', () => {
    const quote = entryOf(REGISTRY.sources, 'SRC-toy-2026').claims[0].quote;
    assert.equal(quote.trim().split(/\s+/).length, 25);
  });

  test('a source whose claims are all unverified needs no verification record yet', async () => {
    const registry = registryWith((r) => {
      r.sources.push({
        ...clone(entryOf(r.sources, 'SRC-dissent-2026')),
        id: 'SRC-pending-2026',
        url: 'https://example.org/SRC-pending-2026',
        verification: { checked_by: [], checked_on: null, opened: [], notes: '' },
        claims: [{ ...clone(entryOf(r.sources, 'SRC-dissent-2026').claims[0]), id: 'SRC-pending-2026#1', status: 'unverified', status_note: 'Not yet verified.' }],
      });
      r.sources.sort((a, b) => compareIds(a.id, b.id));
    });
    expectNoError(await runOn(['V11'], undefined, { registry }), ['V11']);
  });
});

describe('V10 and V11 under db-validate: the rules file and the registry under paths.root (DESIGN.md 4.16, 6a)', () => {
  test('the defaults fixture and the toy registry: V10 and V11 run and pass', async () => {
    const result = await runScript({ checks: ['V10', 'V11'] });
    expectReported(result);
    expectNoError(result, ['V10', 'V11']);
    assert.deepEqual([...result.report.ran], ['V10', 'V11']);
    if (RULES_LOADER_PRESENT) {
      assert.ok(!reportsPending(result.report, 'V10'), `V10 ran: ${show(result.report)}`);
      assert.equal(result.report.pass, true, show(result.report));
    }
  });

  test('a missing registry fails V11, naming the registry', async () => {
    const result = await runScript({ checks: ['V11'], registry: null });
    expectReported(result);
    expectError(result, 'V11', 'registry');
  });

  test('a registry that is not JSON fails V11 ("it parses"), naming the registry', async () => {
    const result = await runScript({ checks: ['V11'], registry: '{"registry_version": "1.0.0", "sources": [' });
    expectReported(result);
    expectError(result, 'V11', 'registry');
  });

  test('the registry checked is the one under paths.root', async () => {
    const registry = registryWith((r, s) => { s('SRC-nippard-2026').expert = 'Mike Israetel'; });
    const result = await runScript({ checks: ['V11'], registry });
    expectReported(result);
    expectError(result, 'V11', 'SRC-nippard-2026');
  });

  test('a rules file that fails loadRules fails V10, naming the key (4.8: RULES_INVALID names the key)', async () => {
    const rules = clone(RULES_RAW);
    delete rules.parameters['volume.bands'];
    const result = await runScript({ checks: ['V10'], rules });
    expectReported(result);
    expectErrorOrPending(result, 'V10', 'volume.bands', RULES_LOADER_PRESENT);
  });

  test('a rules file that passes its schema but fails a cross-key check of 4.8 fails V10, naming the key', async () => {
    const rules = clone(RULES_RAW);
    rules.parameters['progression.repsCap'].value.compound = rules.parameters['loadReps.maxReps'].value + 1;
    const result = await runScript({ checks: ['V10'], rules });
    expectReported(result);
    expectErrorOrPending(result, 'V10', undefined, RULES_LOADER_PRESENT);
    if (RULES_LOADER_PRESENT) {
      const named = ['progression.repsCap', 'loadReps.maxReps'].some((key) => findProblems(result.report.errors, 'V10', key).length > 0);
      assert.ok(named, `the V10 error names progression.repsCap or loadReps.maxReps: ${show(result.report.errors)}`);
    }
  });

  test('a rules file that is not JSON fails V10, naming the rules file', async () => {
    const result = await runScript({ checks: ['V10'], rules: '{"schemaVersion": 1, "parameters": ' });
    expectReported(result);
    expectErrorOrPending(result, 'V10', 'rules', RULES_LOADER_PRESENT);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// BRIEF §3, Nippard's tier criteria "feels good and pain-free" (R-03-015; DESIGN.md 6a 'Tier rule', V5
// TIER_TOP_HIGH_STRESS): a top tier on an entry with a region at stress 3 names the region in its rationale and cites a
// verified claim that one of the region's cautions cites, or it drops to upper.
// ---------------------------------------------------------------------------------------------------------------

describe('V5: a top tier addresses a region at the highest stress (R-03-015)', () => {
  const lowerBackAt3 = (e) => { e('squat_barbell').joints.lower_back = 3; };

  test('the toy squat is top for both goals, its lower back is at 2 and its lower-back caution cites SRC-toy-2026#2 (test setup)', () => {
    const squat = entryOf(BASE, 'squat_barbell');
    assert.equal(squat.tiers.hypertrophy.tier, 'top');
    assert.equal(squat.tiers.strength.tier, 'top');
    assert.equal(squat.joints.lower_back, 2);
    assert.ok(squat.cautions.some((c) => c.region === 'lower_back' && c.sources.includes('SRC-toy-2026#2')));
  });

  test('a top tier whose rationale does not address a region at stress 3 fails (TIER_TOP_HIGH_STRESS)', async () => {
    const result = await runOn(['V5'], lowerBackAt3);
    expectError(result, 'V5', 'squat_barbell');
    const hits = findProblems(result.report.errors, 'V5', 'squat_barbell').filter((p) => textOf(p).includes('TIER_TOP_HIGH_STRESS'));
    assert.equal(hits.length, 2, `one error per top tier: ${show(hits)}`);
    assert.ok(hits.every((p) => textOf(p).includes('lower_back')), show(hits));
  });

  test('naming the region without citing a source of its caution still fails', async () => {
    await expectV5('squat_barbell', (e) => {
      lowerBackAt3(e);
      for (const goal of ['hypertrophy', 'strength']) e('squat_barbell').tiers[goal].rationale = 'Synthetic top rating; its high lower-back load is dosed gradually.';
    });
  });

  test('citing a source of its caution without naming the region still fails', async () => {
    await expectV5('squat_barbell', (e) => {
      lowerBackAt3(e);
      for (const goal of ['hypertrophy', 'strength']) e('squat_barbell').tiers[goal].sources = ['SRC-toy-2026#1', 'SRC-toy-2026#2'];
    });
  });

  test('naming the region and citing a verified claim of its caution passes', async () => {
    await expectV5Clean((e) => {
      lowerBackAt3(e);
      for (const goal of ['hypertrophy', 'strength']) {
        Object.assign(e('squat_barbell').tiers[goal], {
          rationale: 'Synthetic top rating; its high lower-back load is dosed gradually.',
          sources: ['SRC-toy-2026#1', 'SRC-toy-2026#2'],
        });
      }
    });
  });

  test('an upper tier on a region at stress 3 needs nothing more', async () => {
    await expectV5Clean((e) => {
      lowerBackAt3(e);
      for (const goal of ['hypertrophy', 'strength']) e('squat_barbell').tiers[goal].tier = 'upper';
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// BRIEF §3 "use each expert for what they are strongest at" (R-03-013, R-03-018; DESIGN.md 6a V5 ATTRIBUTION_LENS):
// a caution cites Nippard only for technique (a claim the registry applies to db.cues_rom); a tier cites Cavaliere
// only on shoulder or hip accessory work.
// ---------------------------------------------------------------------------------------------------------------

describe('V5: each expert is cited for their own lens (R-03-013, R-03-018)', () => {
  const withExperts = registryWith((registry, source) => {
    source('SRC-nippard-2026').claims.push({ ...clone(source('SRC-nippard-2026').claims[0]), id: 'SRC-nippard-2026#2', applies_to: ['db.cues_rom', 'db.cautions'] });
    registry.sources.push({
      ...clone(source('SRC-nippard-2026')),
      id: 'SRC-cavaliere-2026',
      expert: 'Jeff Cavaliere',
      claims: [{ ...clone(source('SRC-nippard-2026').claims[0]), id: 'SRC-cavaliere-2026#1', applies_to: ['db.tier_hypertrophy', 'db.cautions'] }],
    });
  });
  const run5 = (change) => runOn(['V5'], change, { registry: withExperts });
  const lens = (result, id) => findProblems(result.report.errors, 'V5', id).filter((p) => textOf(p).includes('ATTRIBUTION_LENS'));
  const cautionBy = (expert, claim) => (e) => {
    Object.assign(e('bench_press_barbell').cautions[0], { sources: ['SRC-toy-2026#2', claim], attributions: [{ expert, claim }], basis: 'named_expert' });
  };
  const tierBy = (id, expert, claim) => (e) => {
    Object.assign(e(id).tiers.hypertrophy, { sources: ['SRC-toy-2026#1', claim], attributions: [{ expert, claim }], basis: 'named_expert' });
  };

  test('a caution attributed to Nippard for a claim that is not about technique fails', async () => {
    const result = await run5(cautionBy('Jeff Nippard', 'SRC-nippard-2026#1'));
    expectError(result, 'V5', 'bench_press_barbell');
    assert.equal(lens(result, 'bench_press_barbell').length, 1, show(result.report.errors));
  });

  test('a caution attributed to Nippard for a technique claim passes', async () => {
    expectNoError(await run5(cautionBy('Jeff Nippard', 'SRC-nippard-2026#2')), ['V5']);
  });

  test('a tier attributed to Nippard passes, whatever the pattern', async () => {
    expectNoError(await run5(tierBy('squat_barbell', 'Jeff Nippard', 'SRC-nippard-2026#1')), ['V5']);
  });

  test('a tier attributed to Cavaliere on a compound pattern fails', async () => {
    const result = await run5(tierBy('squat_barbell', 'Jeff Cavaliere', 'SRC-cavaliere-2026#1'));
    expectError(result, 'V5', 'squat_barbell');
    assert.equal(lens(result, 'squat_barbell').length, 1, show(result.report.errors));
  });

  test('a tier attributed to Cavaliere on shoulder accessory work passes', async () => {
    expectNoError(await run5(tierBy('lateral_raise_dumbbell', 'Jeff Cavaliere', 'SRC-cavaliere-2026#1')), ['V5']);
  });

  test('a caution attributed to Cavaliere passes on any pattern', async () => {
    expectNoError(await run5(cautionBy('Jeff Cavaliere', 'SRC-cavaliere-2026#1')), ['V5']);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// D-028 and D-087 (R-07-110; DESIGN.md 6a `proxies`, V5 PROXY_UNSOURCED): a related proxy's ratio cites a verified
// claim unless the proxy is labelled an estimate.
// ---------------------------------------------------------------------------------------------------------------

describe('V5: a related proxy is sourced or labelled an estimate (D-028, D-087)', () => {
  const withProxy = (proxy) => (e) => {
    e('bench_press_barbell').proxies = [{ entryId: 'incline_press_dumbbell', ratio: 1.6, confidence: 'low', ...proxy }];
  };

  test('a related proxy citing no source fails (PROXY_UNSOURCED)', async () => {
    await expectV5('bench_press_barbell', withProxy({ kind: 'related', sources: [] }));
  });

  test('a related proxy labelled sourced that cites only a whole source fails', async () => {
    await expectV5('bench_press_barbell', withProxy({ kind: 'related', sources: ['SRC-toy-2026'], provenance: 'sourced' }));
  });

  test('a related proxy citing a verified claim passes', async () => {
    await expectV5Clean(withProxy({ kind: 'related', sources: ['SRC-toy-2026#1'] }));
  });

  test('a related proxy labelled an estimate needs no source', async () => {
    await expectV5Clean(withProxy({ kind: 'related', sources: [], provenance: 'estimate', note: 'Unverified estimate for the test.' }));
  });

  test('a variant needs no source', async () => {
    await expectV5Clean(withProxy({ kind: 'variant', ratio: 1, sources: [] }));
  });
});
