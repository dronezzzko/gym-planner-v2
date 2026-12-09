// Tests for db-validate check V4, the swap rules of DESIGN.md 6a "Swap reasons" (targets, joint-friendlier with the
// floor exemption, control drills, home-minimal, easier, harder, same stimulus with other equipment, pending targets
// under --checks; 8.1 changes 121, 123, 124, 126). REQUIREMENTS R-05-040 to R-05-042, R-05-058, R-05-082, 16.4 #29.
// Expected results come from the design documents, never from the implementation.

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadDatabase, loadTaxonomy } from '../../engine/db/load.mjs';
import { validateDatabase } from '../../engine/db/validate.mjs';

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

/** Runs V4 alone on the toy base after `change(e)` (e(id) returns an entry of the copy). */
async function runV4(change, { omit } = {}) {
  const entries = baseWith((list, e) => change(e, list));
  return run({ written: writeDb({ entries, omit }), checks: ['V4'] });
}
const expectV4 = async (id, change) => expectError(await runV4(change), 'V4', id);
const expectV4Clean = async (change) => expectNoError(await runV4(change), ['V4']);
const swap = (entryId, ...reasons) => ({ entryId, reasons });

describe('V4 on the toy database', () => {
  test('the toy database has no V4 error', async () => {
    const result = await run({ checks: ['V4'] });
    expectNoError(result, ['V4']);
    assert.deepEqual([...result.report.ran], ['V4']);
  });
});

describe('V4: swap targets', () => {
  test('a dangling swap target fails (R-05-041, R-05-082)', async () => {
    await expectV4('crunch', (e) => { e('crunch').swaps.push(swap('sit_up_missing', 'easier')); });
  });

  test('a retired swap target fails: targets must be active entries', async () => {
    await expectV4('crunch', (e) => { e('dead_bug').status = 'retired'; });
  });

  test('a self-swap fails (R-05-041)', async () => {
    await expectV4('crunch', (e) => { e('crunch').swaps.push(swap('crunch', 'easier')); });
  });

  test('the same target listed twice fails', async () => {
    await expectV4('crunch', (e) => { e('crunch').swaps.push(swap('dead_bug', 'easier')); });
  });

  test('under checks, a target missing while a listed slice is pending is pending, not an error', async () => {
    const change = (e) => { e('crunch').swaps.push(swap('hammer_curl_dumbbell', 'easier')); };
    const pending = await runV4(change, { omit: ['arms'] });
    assert.equal(pending.loadError, undefined);
    assert.deepEqual(findProblems(pending.report.errors, 'V4', 'crunch'), [], show(pending.report.errors));
    assert.ok(reportsPending(pending.report, 'hammer_curl_dumbbell'), `the target is reported pending: ${show(pending.report)}`);
    expectError(await runV4(change), 'V4', 'crunch');
  });
});

/** An error of `check` with the stable `code` names `id` (DESIGN.md 6a V4 names its codes). */
function expectCode(result, check, code, id) {
  assert.equal(result.loadError, undefined, `loadDatabase threw: ${result.loadError ? errorText(result.loadError) : ''}`);
  const hits = findProblems(result.report.errors, check, id).filter((p) => p.code === code);
  assert.ok(hits.length > 0, `expected ${check} ${code} naming ${id}; errors: ${show(result.report.errors)}`);
}
/** No error of `check` with `code` names `id`. */
function expectNoCode(result, check, code, id) {
  assert.equal(result.loadError, undefined, `loadDatabase threw: ${result.loadError ? errorText(result.loadError) : ''}`);
  const hits = findProblems(result.report.errors, check, id).filter((p) => p.code === code);
  assert.deepEqual(hits, [], `no ${check} ${code} naming ${id}`);
}

describe('V4: the joint-friendlier swap (R-05-058; DESIGN.md 6a "Swap reasons", 8.1 change 121)', () => {
  test('an entry that is not a floor entry and has no joint_friendlier swap fails (NO_JOINT_FRIENDLIER)', async () => {
    // incline_press_dumbbell and push_up share chest with the bench, load no region more and have a lower total.
    const result = await runV4((e) => { e('bench_press_barbell').swaps = [swap('push_up', 'home_minimal')]; });
    expectCode(result, 'V4', 'NO_JOINT_FRIENDLIER', 'bench_press_barbell');
  });

  test('a joint_friendlier target with a region above the entry\'s fails (SWAP_JOINT_FRIENDLIER)', async () => {
    const result = await runV4((e) => { e('bench_press_barbell').swaps = [swap('squat_barbell', 'joint_friendlier')]; });
    expectCode(result, 'V4', 'SWAP_JOINT_FRIENDLIER', 'bench_press_barbell');
    expectCode(result, 'V4', 'NO_JOINT_FRIENDLIER', 'bench_press_barbell');
  });

  test('when the entry has a region at 2 or more, a target with the same joints is not friendlier', async () => {
    const result = await runV4((e) => {
      e('chest_press_machine').joints = { ...e('bench_press_barbell').joints };
      e('bench_press_barbell').swaps = [swap('chest_press_machine', 'joint_friendlier', 'easier')];
    });
    expectCode(result, 'V4', 'SWAP_JOINT_FRIENDLIER', 'bench_press_barbell');
  });

  test('a target of a shared primary muscle with no region above and a lower total passes', async () => {
    await expectV4Clean((e) => {
      e('bench_press_barbell').swaps = [swap('incline_press_dumbbell', 'joint_friendlier')];
    });
  });

  test('a target that trains another muscle is never joint_friendlier, however low its stress (a pain swap keeps the muscle trained)', async () => {
    const lateral = entryOf(BASE, 'lateral_raise_dumbbell');
    assert.ok(!lateral.muscles.primary.includes('chest'), 'test setup: the lateral raise trains no chest');
    const result = await runV4((e) => {
      e('bench_press_barbell').swaps = [swap('incline_press_dumbbell', 'joint_friendlier'), swap('lateral_raise_dumbbell', 'joint_friendlier')];
    });
    expectCode(result, 'V4', 'SWAP_JOINT_FRIENDLIER', 'lateral_raise_dumbbell');
    expectNoCode(result, 'V4', 'NO_JOINT_FRIENDLIER', 'bench_press_barbell');
  });

  test('when the entry\'s highest region is at most 1, a target with no region above passes at an equal total', async () => {
    const crunch = entryOf(BASE, 'crunch');
    const deadBug = entryOf(BASE, 'dead_bug');
    assert.deepEqual(crunch.joints, deadBug.joints);
    await expectV4Clean(() => {});
  });

  test('when the entry\'s highest region is at most 1, a target of the same muscle with a region above fails', async () => {
    const result = await runV4((e) => { e('dead_bug').joints.hip = 1; });
    expectCode(result, 'V4', 'SWAP_JOINT_FRIENDLIER', 'crunch');
  });

  test('one valid joint_friendlier swap is enough: the other swaps need no joint_friendlier reason', async () => {
    await expectV4Clean((e) => {
      e('bench_press_barbell').swaps = [swap('push_up', 'home_minimal'), swap('chest_press_machine', 'joint_friendlier', 'easier')];
    });
  });

  test('every joint_friendlier tag is checked, also beside a valid one', async () => {
    const result = await runV4((e) => {
      e('bench_press_barbell').swaps = [swap('squat_barbell', 'joint_friendlier'), swap('chest_press_machine', 'joint_friendlier', 'easier')];
    });
    expectCode(result, 'V4', 'SWAP_JOINT_FRIENDLIER', 'squat_barbell');
    expectNoCode(result, 'V4', 'NO_JOINT_FRIENDLIER', 'bench_press_barbell');
  });
});

describe('V4: a floor entry needs no joint_friendlier swap (DESIGN.md 6a, 16.4 #29; 8.1 change 121)', () => {
  test('an entry no other entry of its muscle undercuts passes without one (the toy crunch: the dead bug ties it)', async () => {
    const result = await runV4((e) => { e('crunch').swaps = [swap('dead_bug', 'easier')]; });
    expectNoError(result, ['V4'], 'crunch');
  });

  test('a tie is no undercut: equal joints and an equal total leave the entry a floor entry', async () => {
    const result = await runV4((e) => {
      e('lateral_raise_dumbbell').swaps = [swap('lateral_raise_band', 'same_stimulus_other_equipment', 'home_minimal')];
    });
    expectNoError(result, ['V4'], 'lateral_raise_dumbbell');
  });

  test('an entry of another muscle never undercuts (the floor is decided per shared primary muscle)', async () => {
    // Nothing that trains lats is lower than the band pulldown (11000000); cable_row_v (upper back only) is not counted.
    const result = await runV4((e) => {
      e('cable_row_v').joints = { ...e('cable_row_v').joints, shoulder: 0 };
      e('lat_pulldown_band').swaps = [swap('lat_pulldown_cable', 'same_stimulus_other_equipment')];
      e('dumbbell_row').joints = { ...e('dumbbell_row').joints, elbow: 1, wrist: 1 };
    });
    expectNoError(result, ['V4'], 'lat_pulldown_band');
  });

  test('one undercutting entry of a shared muscle makes it fail', async () => {
    const result = await runV4((e) => {
      e('lat_pulldown_band').swaps = [swap('lat_pulldown_cable', 'same_stimulus_other_equipment')];
      e('dumbbell_row').joints = { ...e('dumbbell_row').joints, shoulder: 0 };
    });
    expectCode(result, 'V4', 'NO_JOINT_FRIENDLIER', 'lat_pulldown_band');
  });

  test('a retired entry never undercuts: the floor is decided on the active entries', async () => {
    const strip = (e) => { e('lat_pulldown_cable').swaps = [swap('cable_row_v', 'easier')]; };
    expectCode(await runV4(strip), 'V4', 'NO_JOINT_FRIENDLIER', 'lat_pulldown_cable');
    const result = await runV4((e) => {
      strip(e);
      e('lat_pulldown_band').status = 'retired';
      e('dumbbell_row').status = 'retired';
    });
    expectNoCode(result, 'V4', 'NO_JOINT_FRIENDLIER', 'lat_pulldown_cable');
  });

  test('under checks, a floor entry among the loaded entries is pending while a listed slice is pending (JOINT_FRIENDLIER_PENDING)', async () => {
    const result = await runV4((e) => { e('crunch').swaps = [swap('dead_bug', 'easier')]; }, { omit: ['arms'] });
    assert.equal(result.loadError, undefined);
    assert.deepEqual(findProblems(result.report.errors, 'V4', 'crunch'), [], show(result.report.errors));
    const pending = findProblems(result.report.pending, 'V4', 'crunch').filter((p) => p.code === 'JOINT_FRIENDLIER_PENDING');
    assert.ok(pending.length > 0, `crunch is pending: ${show(result.report.pending)}`);
  });

  test('under checks, an entry that the loaded entries already undercut fails, pending slices or not', async () => {
    const result = await runV4((e) => { e('bench_press_barbell').swaps = [swap('push_up', 'home_minimal')]; }, { omit: ['arms'] });
    expectCode(result, 'V4', 'NO_JOINT_FRIENDLIER', 'bench_press_barbell');
  });
});

describe('V4: control drills (hardSets false; DESIGN.md 6a, 8.1 change 126)', () => {
  test('a swap from a hard-set entry to a drill fails whatever its reasons (SWAP_HARD_SETS)', async () => {
    for (const reasons of [['joint_friendlier'], ['easier'], ['home_minimal'], ['harder']]) {
      const result = await runV4((e) => {
        e('dead_bug').hardSets = false;
        e('crunch').swaps = [swap('dead_bug', ...reasons)];
      });
      expectCode(result, 'V4', 'SWAP_HARD_SETS', 'crunch');
    }
  });

  test('a drill is never a joint_friendlier target of a hard-set entry: it shares no primary muscle with it', async () => {
    const result = await runV4((e) => { e('dead_bug').hardSets = false; });
    expectCode(result, 'V4', 'SWAP_JOINT_FRIENDLIER', 'crunch');
  });

  test('a swap out of a drill to a hard-set entry of its muscle is allowed', async () => {
    const result = await runV4((e) => {
      e('dead_bug').hardSets = false;
      e('crunch').swaps = [swap('glute_bridge', 'home_minimal')];
    });
    expectNoError(result, ['V4'], 'dead_bug');
  });

  test('a drill never keeps a hard-set entry from being a floor entry', async () => {
    const setup = (drill) => (e) => {
      e('crunch').joints = { ...e('crunch').joints, hip: 1 };
      e('crunch').swaps = [swap('glute_bridge', 'home_minimal')];
      e('dead_bug').hardSets = drill ? false : true;
    };
    expectCode(await runV4(setup(false)), 'V4', 'NO_JOINT_FRIENDLIER', 'crunch');
    expectNoCode(await runV4(setup(true)), 'V4', 'NO_JOINT_FRIENDLIER', 'crunch');
  });

  // "Shares a primary muscle" is directional: from a drill, a hard-set entry of its muscle shares it, so such an entry
  // can undercut the drill in the floor test, and the drill's joint_friendlier swap may target it.
  const drillAboveCrunch = (crunchKnee) => (e) => {
    e('dead_bug').hardSets = false;
    e('dead_bug').joints = { ...e('dead_bug').joints, hip: 1 };
    e('crunch').joints = { ...e('crunch').joints, knee: crunchKnee };
    e('crunch').swaps = [swap('glute_bridge', 'home_minimal')];
  };

  test('a hard-set entry of its muscle undercuts a drill: the drill then needs a joint_friendlier swap', async () => {
    const setup = drillAboveCrunch(0);
    const result = await runV4((e) => {
      setup(e);
      e('dead_bug').swaps = [swap('glute_bridge', 'home_minimal')];
    });
    expectCode(result, 'V4', 'NO_JOINT_FRIENDLIER', 'dead_bug');
  });

  test('the same drill is a floor entry once the hard-set entry loads a region more', async () => {
    const setup = drillAboveCrunch(1);
    const result = await runV4((e) => {
      setup(e);
      e('dead_bug').swaps = [swap('glute_bridge', 'home_minimal')];
    });
    expectNoCode(result, 'V4', 'NO_JOINT_FRIENDLIER', 'dead_bug');
  });

  test('a drill\'s joint_friendlier swap to the hard-set entry that undercuts it passes', async () => {
    const result = await runV4((e) => {
      drillAboveCrunch(0)(e);
      e('dead_bug').swaps = [swap('crunch', 'joint_friendlier')];
    });
    expectNoError(result, ['V4'], 'dead_bug');
  });

  test('two drills of one muscle share it: a drill may swap to another drill', async () => {
    const result = await runV4((e) => {
      e('dead_bug').hardSets = false;
      e('crunch').hardSets = false;
    });
    expectNoError(result, ['V4']);
  });
});

describe('V4: reason-specific rules', () => {
  test('home_minimal: a target unavailable with the minimal kit fails', async () => {
    await expectV4('crunch', (e) => { e('crunch').swaps.push(swap('squat_barbell', 'home_minimal')); });
  });

  test('home_minimal: implications run one way only (a flat bench is not in the minimal kit)', async () => {
    await expectV4('romanian_deadlift_barbell', (e) => { e('glute_bridge').equipment.requires = [['flat_bench']]; });
  });

  test('home_minimal: a clause met by a household surface passes', async () => {
    await expectV4Clean((e) => { e('crunch').swaps.push(swap('dumbbell_row', 'home_minimal')); });
  });

  test('easier: a target with a higher skill fails', async () => {
    await expectV4('goblet_squat', (e) => { e('goblet_squat').swaps.push(swap('romanian_deadlift_barbell', 'easier')); });
  });

  test('easier: a less stable target fails', async () => {
    await expectV4('cable_row_v', (e) => { e('cable_row_v').swaps = [swap('dumbbell_row', 'same_stimulus_other_equipment', 'joint_friendlier', 'easier')]; });
  });

  test('easier: equal skill and equal stability pass', async () => {
    await expectV4Clean((e) => { e('crunch').swaps = [swap('dead_bug', 'joint_friendlier', 'easier')]; });
  });

  test('easier: a target with a region above the entry\'s fails, however easy to learn (8.1 change 123)', async () => {
    const band = entryOf(BASE, 'lat_pulldown_band');
    const cable = entryOf(BASE, 'lat_pulldown_cable');
    assert.ok(cable.joints.shoulder > band.joints.shoulder, 'test setup: the cable pulldown loads the shoulder more');
    assert.equal(cable.skill, 'low');
    assert.equal(cable.stability, 'high');
    const result = await runV4((e) => {
      e('lat_pulldown_band').swaps = [swap('dumbbell_row', 'joint_friendlier'), swap('lat_pulldown_cable', 'same_stimulus_other_equipment', 'easier')];
    });
    expectCode(result, 'V4', 'SWAP_EASIER', 'lat_pulldown_band');
    expectNoError(await runV4((e) => {
      e('lat_pulldown_band').swaps = [swap('dumbbell_row', 'joint_friendlier', 'easier'), swap('lat_pulldown_cable', 'same_stimulus_other_equipment')];
    }), ['V4'], 'lat_pulldown_band');
  });

  test('harder: a target with a lower skill fails', async () => {
    await expectV4('squat_barbell', (e) => { e('squat_barbell').swaps.push(swap('back_extension_45', 'harder')); });
  });

  test('harder: a more stable target fails', async () => {
    await expectV4('goblet_squat', (e) => {
      e('goblet_squat').swaps = [swap('leg_press', 'same_stimulus_other_equipment', 'joint_friendlier', 'harder'), swap('squat_barbell', 'harder')];
    });
  });

  test('same_stimulus_other_equipment: a target of the same equipment class fails', async () => {
    await expectV4('incline_press_dumbbell', (e) => {
      const target = e('chest_press_machine');
      target.equipment = { class: 'dumbbell', requires: [['dumbbells'], ['flat_bench']], loadClass: null };
      target.smallestStep = { kg: 2.5, lb: 5, basis: 'the next dumbbell up' };
    });
  });

  test('same_stimulus_other_equipment: a target sharing no primary muscle fails', async () => {
    await expectV4('lateral_raise_band', (e) => { e('lateral_raise_band').swaps.push(swap('bicep_curl_dumbbell', 'same_stimulus_other_equipment')); });
  });

  /** The incline press as a machine on its own station, beside the chest-press machine (8.1 change 124). */
  const twoMachines = (cheststation) => (e) => {
    const incline = e('incline_press_dumbbell');
    incline.equipment = { class: 'machine', requires: [['incline_press_machine']], loadClass: null };
    incline.station = 'incline_press_machine';
    e('chest_press_machine').station = cheststation;
  };

  test('same_stimulus_other_equipment: another machine of the same class passes when both stations are set and differ', async () => {
    const result = await runV4(twoMachines('chest_press_machine'));
    expectNoError(result, ['V4'], 'incline_press_dumbbell');
  });

  test('same_stimulus_other_equipment: within one class, a target without a station fails', async () => {
    const result = await runV4(twoMachines(null));
    expectCode(result, 'V4', 'SWAP_SAME_STIMULUS', 'incline_press_dumbbell');
  });

  test('same_stimulus_other_equipment: within one class, the same station fails', async () => {
    const result = await runV4(twoMachines('incline_press_machine'));
    expectCode(result, 'V4', 'SWAP_SAME_STIMULUS', 'incline_press_dumbbell');
  });

  test('same_stimulus_other_equipment: a drill target fails, since it shares no primary muscle with a hard-set entry', async () => {
    const result = await runV4((e) => {
      e('dead_bug').hardSets = false;
      e('crunch').swaps = [swap('dead_bug', 'same_stimulus_other_equipment')];
    });
    expectCode(result, 'V4', 'SWAP_SAME_STIMULUS', 'crunch');
  });
});
