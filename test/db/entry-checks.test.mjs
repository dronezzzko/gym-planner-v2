// Tests for db-validate check V3, the entry checks: [TAX T2] E1 to E8 with the worked example E11 and section 7 item 2,
// plus the DESIGN.md 6a additions (role, type and load-class consistency, smallest step, rep class and rules limits,
// rest grid, tags and cautions). REQUIREMENTS R-05-012, R-05-015 to R-05-020, R-05-036, R-05-047 to R-05-049,
// R-05-080. Expected results come from the design documents, never from the implementation.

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

/** Runs V3 alone on the toy base after `change(entry, e, list)` on entry `id`. */
async function runV3(id, change, { rules, place } = {}) {
  const entries = baseWith((list, e) => change(e(id), e, list));
  return run({ written: writeDb({ entries, place }), checks: ['V3'], rules });
}

/** V3 fails naming `id`; `mention` tokens must appear in one of those errors (R-05-080). */
async function expectV3(id, change, { mention = [], loadOk = false, anyCheck, rules, place } = {}) {
  const result = await runV3(id, change, { rules, place });
  expectError(result, 'V3', id, { loadOk, anyCheck });
  if (result.report && mention.length > 0) {
    const hits = (anyCheck ?? ['V3']).flatMap((c) => findProblems(result.report.errors, c, id));
    assert.ok(hits.some((p) => mention.every((m) => textOf(p).includes(m))), `an error names ${mention.join(', ')}: ${show(hits)}`);
  }
}

/** V3 reports nothing after the change. */
async function expectV3Clean(id, change, { rules } = {}) {
  expectNoError(await runV3(id, change, { rules }), ['V3']);
}

// A hold or a carry takes no default rep range (DESIGN.md 6a, V3 REP_RANGE_UNUSED).
const withoutRepRanges = (e) => {
  for (const goal of ['hypertrophy', 'strength']) delete e.coaching.defaults[goal].repRange;
};
const asDuration = (e) => {
  e.hevy.type = 'duration';
  e.durationKind = 'hold';
  e.durationCapSec = 45;
  e.bodyweightFraction = null;
  e.coaching.progression = 'duration';
  withoutRepRanges(e);
};
const asCarry = (e) => {
  e.hevy.type = 'short_distance_weight';
  e.movementPattern = 'carry';
  e.liftFamily = null;
  e.distanceCapM = 40;
  e.coaching.progression = 'carry';
  withoutRepRanges(e);
};

describe('V3 on the toy database', () => {
  test('the toy database has no V3 error', async () => {
    const result = await run({ checks: ['V3'] });
    expectNoError(result, ['V3']);
    assert.deepEqual([...result.report.ran], ['V3']);
  });
});

describe('V3: entry anatomy [TAX E11]', () => {
  test('a lateral raise with primary chest: chest is not allowed for shoulder_abduction', async () => {
    await expectV3('lateral_raise_dumbbell', (e) => { e.muscles.primary = ['chest']; }, { mention: ['chest'] });
  });

  test('a curl with primaries biceps and forearms: an isolation pattern needs exactly one primary', async () => {
    await expectV3('bicep_curl_dumbbell', (e) => {
      e.muscles.primary = ['biceps', 'forearms'];
      e.muscles.secondary = [];
    });
  });

  test('a row with four primaries: count outside 1..3 and biceps not allowed for pull_horizontal', async () => {
    await expectV3('dumbbell_row', (e) => {
      e.muscles.primary = ['upper_back', 'lats', 'rear_delts', 'biceps'];
      e.muscles.secondary = [];
    }, { mention: ['biceps'], loadOk: true });
  });

  test('an incline press with primary front_delts and tag chest_upper: the tag needs primary chest', async () => {
    await expectV3('incline_press_dumbbell', (e) => {
      e.muscles.primary = ['front_delts'];
      e.muscles.secondary = ['triceps'];
    }, { mention: ['chest_upper'] });
  });

  test('a squat listing quads as primary and secondary', async () => {
    await expectV3('squat_barbell', (e) => { e.muscles.secondary = ['quads', 'adductors', 'erectors']; }, { mention: ['quads'] });
  });

  test('a hanging leg raise (trunk_flexion, primary abs, secondary forearms) passes', async () => {
    await expectV3Clean('crunch', (e) => { e.muscles.secondary = ['forearms']; });
  });

  test('an incline press, primary chest, secondary front_delts and triceps, tag chest_upper passes', async () => {
    const e = entryOf(BASE, 'incline_press_dumbbell');
    assert.deepEqual(e.muscles, { primary: ['chest'], secondary: ['triceps', 'front_delts'], emphasis: ['chest_upper'] });
    await expectV3Clean('incline_press_dumbbell', () => {});
  });
});

describe('V3: the T2 entry checks E1 to E8 [TAX 7 item 2]', () => {
  test('E1: a primary that is not a fine muscle', async () => {
    await expectV3('crunch', (e) => { e.muscles.primary = ['pecs']; }, { mention: ['pecs'] });
  });

  test('E1: a secondary that is not a fine muscle (an emphasis tag)', async () => {
    await expectV3('crunch', (e) => { e.muscles.secondary = ['obliques']; }, { mention: ['obliques'] });
  });

  test('E2: an unknown movement pattern', async () => {
    await expectV3('crunch', (e) => { e.movementPattern = 'sit_up'; }, { mention: ['sit_up'], place: { crunch: 'trunk-calves-neck' } });
  });

  test('E3: an unknown emphasis tag', async () => {
    await expectV3('bench_press_barbell', (e) => { e.muscles.emphasis = ['lower_chest']; }, { mention: ['lower_chest'] });
  });

  test('E4: a lift family of another pattern', async () => {
    await expectV3('incline_press_dumbbell', (e) => { e.liftFamily = 'overhead_press'; }, { mention: ['overhead_press'] });
  });

  test('E4: an unknown lift family', async () => {
    await expectV3('incline_press_dumbbell', (e) => { e.liftFamily = 'bench'; }, { mention: ['bench'] });
  });

  test('E5: an unknown equipment class', async () => {
    await expectV3('bicep_curl_cable', (e) => { e.equipment.class = 'cables'; }, { mention: ['cables'] });
  });

  test('E5: an unknown item in requires', async () => {
    await expectV3('goblet_squat', (e) => { e.equipment.requires = [['dumbbells', 'kettlebells', 'sandbags']]; }, { mention: ['sandbags'] });
  });

  test('E5: an empty clause in requires', async () => {
    await expectV3('goblet_squat', (e) => { e.equipment.requires = [['dumbbells'], []]; }, { loadOk: true, anyCheck: ['V1', 'V3'] });
  });

  test('E5: load class none on a weight_reps dumbbell entry', async () => {
    await expectV3('bicep_curl_dumbbell', (e) => {
      e.equipment.loadClass = 'none';
      e.smallestStep = { kg: null, lb: null, basis: 'no load' };
    });
  });

  test('E5: reps_only with added_load', async () => {
    await expectV3('push_up', (e) => { e.equipment.loadClass = 'added_load'; });
  });

  test('E5: bodyweight_weighted with a stated load class other than added_load', async () => {
    await expectV3('push_up', (e) => {
      e.hevy.type = 'bodyweight_weighted';
      e.equipment.loadClass = 'assistance';
      e.smallestStep = { kg: 5, lb: 10, basis: 'stack' };
    });
  });

  test('E5: a weight type with the assistance load class', async () => {
    await expectV3('goblet_squat', (e) => {
      e.equipment.loadClass = 'assistance';
      e.smallestStep = { kg: 5, lb: 10, basis: 'stack' };
    });
  });

  test('E5: an entry of class other without a stated load class', async () => {
    await expectV3('goblet_squat', (e) => {
      e.equipment = { class: 'other', requires: [['sandbag']], loadClass: null };
    });
  });

  test('E5: an entry of class other with a stated load class passes', async () => {
    await expectV3Clean('goblet_squat', (e) => {
      e.equipment = { class: 'other', requires: [['sandbag']], loadClass: 'plate_loaded' };
      e.smallestStep = { kg: 2.5, lb: 5, basis: 'two of the smallest plates' };
    });
  });

  test('E7: a resolved entry without a snapshot', async () => {
    await expectV3('glute_bridge', (e) => { delete e.hevy.snapshot; }, { loadOk: true, anyCheck: ['V1', 'V3'] });
  });

  test('E7: an unresolved entry carrying a template id', async () => {
    await expectV3('dead_bug', (e) => {
      e.hevy = { status: 'unresolved', customTitle: 'Dead Bug', type: 'reps_only', reason: 'synthetic', templateId: 'D8911FC4' };
    }, { loadOk: true, anyCheck: ['V1', 'V3'] });
  });

  test('E8: two entries sharing a template id (R-05-012)', async () => {
    const result = await runV3('lateral_raise_band', (e) => { e.hevy.templateId = '422B08F1'; });
    assert.equal(result.loadError, undefined, result.loadError && errorText(result.loadError));
    const hits = findProblems(result.report.errors, 'V3').filter((p) =>
      ['422B08F1', 'lateral_raise_band', 'lateral_raise_dumbbell'].some((t) => namesId(p, t)));
    assert.ok(hits.length > 0, show(result.report.errors));
    assert.equal(result.report.pass, false);
  });

  const unresolved = (id, customTitle) => (list) => {
    const extra = clone(entryOf(list, 'dead_bug'));
    extra.id = id;
    extra.name = `Toy ${id}`;
    extra.hevy = { status: 'unresolved', customTitle, type: 'reps_only', reason: 'synthetic unresolved entry' };
    list.push(extra);
  };

  test('E8: two unresolved entries whose custom titles are equal after NFC and trimming', async () => {
    const entries = baseWith((list) => {
      unresolved('toy_curl_one', 'Café Curl')(list);
      unresolved('toy_curl_two', ' Café Curl ')(list);
    });
    const result = await run({ written: writeDb({ entries }), checks: ['V3'] });
    assert.equal(result.loadError, undefined);
    const hits = findProblems(result.report.errors, 'V3').filter((p) => namesId(p, 'toy_curl_one') || namesId(p, 'toy_curl_two'));
    assert.ok(hits.length > 0, show(result.report.errors));
  });

  test('E8: custom titles that differ only in case are different titles', async () => {
    const entries = baseWith((list) => {
      unresolved('toy_curl_one', 'Band Pull Apart')(list);
      unresolved('toy_curl_two', 'band pull apart')(list);
    });
    expectNoError(await run({ written: writeDb({ entries }), checks: ['V3'] }), ['V3']);
  });
});

describe('V3: type, load class and smallest step (DESIGN.md 6a)', () => {
  test('main only on compound patterns', async () => {
    await expectV3('lateral_raise_dumbbell', (e) => { e.role = 'main'; });
  });

  test('bodyweightFraction is required for reps_only', async () => {
    await expectV3('push_up', (e) => { e.bodyweightFraction = null; });
  });

  test('bodyweightFraction is null for a weight_reps entry', async () => {
    await expectV3('goblet_squat', (e) => { e.bodyweightFraction = 0.5; });
  });

  // A weighted push-up: a plate on the back is its added load, so its requires lists weight plates (DESIGN.md 4.16
  // addedLoadKit). Without a load item the entry could carry nothing but body weight; the tests below that one cover it.
  const asWeightedPushUp = (e) => {
    e.hevy.type = 'bodyweight_weighted';
    e.equipment = { ...e.equipment, requires: [['floor'], ['weight_plates']] };
  };

  test('a bodyweight_weighted entry: added_load steps and a body-weight fraction pass', async () => {
    await expectV3Clean('push_up', (e) => {
      asWeightedPushUp(e);
      e.smallestStep = { kg: 1.25, lb: 2.5, basis: 'the smallest plate' };
    });
  });

  test('a bodyweight_weighted entry with no load step fails', async () => {
    await expectV3('push_up', asWeightedPushUp, { mention: ['SMALLEST_STEP', 'added_load'] });
  });

  // Review finding p7-local-only N3: an added-load entry whose requires lists no weight plates, dumbbells,
  // kettlebells or dip belt carries body weight alone for every user (its kit is `bodyweight` whatever the inventory),
  // so it has no load step and progresses by reps, as the Negative Pull Up does.
  test('a bodyweight_weighted entry that can carry nothing but body weight has no load step: null passes', async () => {
    await expectV3Clean('push_up', (e) => {
      e.hevy.type = 'bodyweight_weighted';
      e.smallestStep = { kg: null, lb: null, basis: 'no load step: body weight alone, progress by reps' };
    });
  });

  test('a bodyweight_weighted entry that can carry nothing but body weight fails with a plate step', async () => {
    await expectV3('push_up', (e) => {
      e.hevy.type = 'bodyweight_weighted';
      e.smallestStep = { kg: 1.25, lb: 2.5, basis: 'the smallest plate' };
    }, { mention: ['SMALLEST_STEP', 'body weight alone'] });
  });

  test('a listed dip belt, dumbbells or kettlebells can carry load, so the added_load step is required', async () => {
    for (const item of ['dip_belt', 'dumbbells', 'kettlebells']) {
      const change = (e) => {
        e.hevy.type = 'bodyweight_weighted';
        e.equipment = { ...e.equipment, requires: [['floor'], [item]] };
      };
      await expectV3('push_up', change, { mention: ['SMALLEST_STEP'] });
      await expectV3Clean('push_up', (e) => {
        change(e);
        e.smallestStep = { kg: 1.25, lb: 2.5, basis: 'the smallest plate' };
      });
    }
  });

  test('a bodyweight_assisted entry: assistance steps pass', async () => {
    await expectV3Clean('lat_pulldown_band', (e) => {
      e.hevy.type = 'bodyweight_assisted';
      e.equipment = { class: 'bodyweight', requires: [['pull_up_bar'], ['resistance_bands']], loadClass: null };
      e.bodyweightFraction = 1;
      e.smallestStep = { kg: 5, lb: 10, basis: 'one step of assistance' };
    });
  });

  test('a duration entry with durationKind and durationCapSec passes', async () => {
    await expectV3Clean('dead_bug', asDuration);
  });

  test('durationKind is required for a duration entry', async () => {
    await expectV3('dead_bug', (e) => {
      asDuration(e);
      e.durationKind = null;
    });
  });

  test('durationCapSec is required for a duration entry', async () => {
    await expectV3('dead_bug', (e) => {
      asDuration(e);
      e.durationCapSec = null;
    });
  });

  test('durationKind is null for a weight_reps entry', async () => {
    await expectV3('lateral_raise_dumbbell', (e) => { e.durationKind = 'hold'; });
  });

  test('durationCapSec is null for a weight_reps entry', async () => {
    await expectV3('lateral_raise_dumbbell', (e) => { e.durationCapSec = 60; });
  });

  test('a weight_duration entry: durationCapSec set, durationKind null, held-plate steps pass', async () => {
    await expectV3Clean('dead_bug', (e) => {
      e.hevy.type = 'weight_duration';
      e.equipment = { class: 'plate', requires: [['weight_plates']], loadClass: null };
      e.bodyweightFraction = null;
      e.durationCapSec = 45;
      e.smallestStep = { kg: 1.25, lb: 2.5, basis: 'the next plate up' };
      e.coaching.progression = 'duration';
      withoutRepRanges(e);
    });
  });

  test('a carry with distanceCapM passes', async () => {
    await expectV3Clean('goblet_squat', asCarry);
  });

  test('distanceCapM is required for short_distance_weight', async () => {
    await expectV3('goblet_squat', (e) => {
      asCarry(e);
      e.distanceCapM = null;
    });
  });

  test('distanceCapM is null for a weight_reps entry', async () => {
    await expectV3('goblet_squat', (e) => { e.distanceCapM = 40; });
  });

  const stepCases = [
    ['a barbell entry with a 1.25 kg step', 'bench_press_barbell', (e) => { e.smallestStep.kg = 1.25; }],
    ['a machine entry with a 5 lb step', 'chest_press_machine', (e) => { e.smallestStep.lb = 5; }],
    ['an unloaded entry with a load step', 'push_up', (e) => { e.smallestStep = { kg: 2.5, lb: 5, basis: 'plates' }; }],
    ['a dumbbell entry with a 2 kg step', 'goblet_squat', (e) => { e.smallestStep.kg = 2; }],
    ['a plate-loaded machine stepped like a stack', 'leg_press', (e) => { e.smallestStep = { kg: 5, lb: 10, basis: 'stack' }; }],
  ];
  for (const [name, id, change] of stepCases) {
    test(`smallestStep must match the load class grid: ${name}`, async () => {
      await expectV3(id, change);
    });
  }

  test('a kettlebell entry steps by the smallest gap of the bell list (2 kg, 3 lb)', async () => {
    await expectV3Clean('goblet_squat', (e) => {
      e.equipment = { class: 'kettlebell', requires: [['kettlebells']], loadClass: null };
      e.smallestStep = { kg: 2, lb: 3, basis: 'the next bell up' };
    });
  });

  test('a held-plate entry steps by the smallest gap of the plate list (1.25 kg, 2.5 lb)', async () => {
    await expectV3Clean('crunch', (e) => {
      e.hevy.type = 'weight_reps';
      e.bodyweightFraction = null;
      e.equipment = { class: 'plate', requires: [['weight_plates']], loadClass: null };
      e.smallestStep = { kg: 1.25, lb: 2.5, basis: 'the next plate up' };
    });
  });

  // Stage 6 finding p1-beginner N-7 / P1F-05: smallestStep.stacks marks an entry prescribed per stack on several weight
  // stacks loaded alike (the cable lateral raise, reverse fly and crossover fly), so a swap's finer-step comparison
  // counts the step on every stack. It belongs to a machine-class entry with a step, one implement and both sides
  // together; with implements 2 or a one-sided exercise the same load would be counted twice.
  test('a cable entry prescribed per stack on two stacks (smallestStep.stacks 2) passes', async () => {
    await expectV3Clean('bicep_curl_cable', (e) => { e.smallestStep.stacks = 2; });
  });

  const stacksCases = [
    ['on a barbell entry, which has no weight stack', 'bench_press_barbell', (e) => { e.smallestStep.stacks = 2; }],
    ['on a dumbbell entry', 'goblet_squat', (e) => { e.smallestStep.stacks = 2; }],
    ['with implements 2, which already counts a pair', 'chest_press_machine', (e) => { e.implements = 2; e.smallestStep.stacks = 2; }],
    ['on a one-sided exercise, whose step already counts each side', 'bicep_curl_cable', (e) => { e.unilateral = true; e.smallestStep.stacks = 2; }],
    ['of 1, which is the default left out', 'chest_press_machine', (e) => { e.smallestStep.stacks = 1; }],
    ['that is not a whole number', 'chest_press_machine', (e) => { e.smallestStep.stacks = 1.5; }],
  ];
  for (const [name, id, change] of stacksCases) {
    test(`smallestStep.stacks is refused ${name}`, async () => {
      await expectV3(id, change, { mention: ['smallestStep.stacks'] });
    });
  }
});

describe('V3: reps, effort and rest against the rules file', () => {
  test('repsCap above the compound cap of progression.repsCap', async () => {
    await expectV3('bench_press_barbell', (e) => { e.repsCap = 20; });
  });

  const legExtension = (e) => {
    e.movementPattern = 'knee_extension';
    e.muscles = { primary: ['quads'], secondary: [], emphasis: [] };
    e.coaching.defaults.hypertrophy.repRange = [10, 15];
    e.coaching.defaults.strength.repRange = [8, 12];
  };

  test('an isolation entry of a large muscle is capped at 15 reps: within it passes', async () => {
    await expectV3Clean('leg_press', legExtension);
  });

  test('an isolation entry of a large muscle is capped at 15 reps: repsCap 20 fails', async () => {
    await expectV3('leg_press', (e) => {
      legExtension(e);
      e.repsCap = 20;
    });
  });

  test('an isolation entry of a large muscle is capped at 15 reps: a 12-20 range fails', async () => {
    await expectV3('leg_press', (e) => {
      legExtension(e);
      e.coaching.defaults.hypertrophy.repRange = [12, 20];
    });
  });

  const asVerticalPress = (e) => {
    e.movementPattern = 'push_vertical';
    e.repsCap = 15;
    e.coaching.defaults.hypertrophy.repRange = [8, 12];
    e.coaching.defaults.strength.repRange = [6, 10];
    e.coaching.rangeAlternatives = [];
  };

  test('a compound entry whose primaries are all small is still capped at 15', async () => {
    await expectV3Clean('lateral_raise_dumbbell', asVerticalPress);
    await expectV3('lateral_raise_dumbbell', (e) => {
      asVerticalPress(e);
      e.coaching.defaults.hypertrophy.repRange = [12, 20];
    });
  });

  test('a small-isolation entry may range up to 30 (a trunk entry of abs)', async () => {
    await expectV3Clean('crunch', (e) => {
      e.coaching.defaults.hypertrophy.repRange = [15, 30];
      e.coaching.rangeAlternatives = [[20, 30]];
    });
  });

  test('a compound hypertrophy range above loadReps.maxReps', async () => {
    await expectV3('push_up', (e) => { e.coaching.defaults.hypertrophy.repRange = [10, 16]; });
  });

  test('a range whose low end is above its high end', async () => {
    await expectV3('bench_press_barbell', (e) => { e.coaching.defaults.hypertrophy.repRange = [12, 8]; });
  });

  test('a range alternative above the cap', async () => {
    await expectV3('bench_press_barbell', (e) => { e.coaching.rangeAlternatives = [[8, 12], [8, 18]]; });
  });

  test('a main entry whose strength range leaves loadReps.strengthReps', async () => {
    await expectV3('bench_press_barbell', (e) => { e.coaching.defaults.strength.repRange = [5, 8]; });
  });

  test('an accessory entry may use a strength range above 6', async () => {
    await expectV3Clean('incline_press_dumbbell', (e) => { e.coaching.defaults.strength.repRange = [6, 10]; });
  });

  test('an RIR range whose minimum is above its maximum', async () => {
    await expectV3('squat_barbell', (e) => { e.coaching.defaults.hypertrophy.rir = [2, 1]; });
  });

  for (const rest of [125, 140, 290]) {
    test(`rest ${rest} s is off Hevy's rest grid`, async () => {
      await expectV3('cable_row_v', (e) => { e.coaching.defaults.strength.restSec = rest; });
    });
  }

  test('rests of 0, 115, 135 and 300 s are on the grid', async () => {
    await expectV3Clean('cable_row_v', (e) => {
      e.coaching.defaults.hypertrophy.restSec = 0;
      e.coaching.defaults.strength.restSec = 135;
    });
    await expectV3Clean('cable_row_v', (e) => {
      e.coaching.defaults.hypertrophy.restSec = 115;
      e.coaching.defaults.strength.restSec = 300;
    });
  });

  test('the rep limits come from the rules file: a looser file accepts what the defaults reject', async () => {
    const longer = (e) => {
      e.repsCap = 18;
      e.coaching.defaults.hypertrophy.repRange = [12, 18];
    };
    await expectV3('push_up', longer);
    const looser = rulesWith((raw) => {
      raw.parameters['loadReps.maxReps'].value = 20;
      raw.parameters['progression.repsCap'].value = { compound: 20, isolation: 20, smallIsolation: 30 };
    });
    await expectV3Clean('push_up', longer, { rules: looser });
  });

  test('the strength range of a main entry comes from loadReps.strengthReps', async () => {
    const heavier = (e) => { e.coaching.defaults.strength.repRange = [5, 8]; };
    await expectV3('bench_press_barbell', heavier);
    await expectV3Clean('bench_press_barbell', heavier, {
      rules: rulesWith((raw) => { raw.parameters['loadReps.strengthReps'].value = [1, 8]; }),
    });
  });
});

describe('V3: every default range and range alternative ends at most at repsCap ([GEN 2.7]; DESIGN.md V3, 8.1 change 134)', () => {
  /** The Nordic curl's case: reps_only, base [5, 8], repsCap 8. */
  const nordicLike = (alternatives) => (e) => {
    e.repsCap = 8;
    e.coaching.defaults.hypertrophy.repRange = [5, 8];
    e.coaching.defaults.strength.repRange = [3, 5];
    e.coaching.rangeAlternatives = alternatives;
  };

  test('ranges that end at repsCap pass', async () => {
    await expectV3Clean('push_up', nordicLike([[6, 8]]));
  });

  test('a range alternative above repsCap fails, naming the entry and the alternative (the Nordic curl\'s [6, 10] at repsCap 8)', async () => {
    await expectV3('push_up', nordicLike([[6, 10]]), { mention: ['rangeAlternatives', 'repsCap'] });
  });

  test('a default range above repsCap fails, naming the goal', async () => {
    await expectV3('bench_press_barbell', (e) => { e.repsCap = 9; }, { mention: ['hypertrophy', 'repsCap'] });
  });

  test('the check needs only the entry: it runs while the rules file is missing', async () => {
    const result = await runV3('push_up', nordicLike([[6, 10]]), { rules: null });
    const hits = findProblems(result.report.errors, 'V3', 'push_up').filter((p) => p.code === 'REP_RANGE_ABOVE_CAP');
    assert.ok(hits.length > 0, `REP_RANGE_ABOVE_CAP without a rules file: ${show(result.report.errors)}`);
  });
});

describe('V3: proxies never involve a nominal entry and join an assisted machine only on its own station (DESIGN.md 6a, V3; 8.1 change 127)', () => {
  const proxy = (entryId, kind = 'variant') => ({ entryId, kind, ratio: 1, confidence: 'low', sources: [] });
  /** An assisted machine (bodyweight_assisted, class machine) on the assisted pull-up machine's station. */
  const asAssistedMachine = (e) => {
    e.hevy.type = 'bodyweight_assisted';
    e.equipment = { class: 'machine', requires: [['assisted_pull_up_machine']], loadClass: null };
    e.station = 'assisted_pull_up_machine';
    e.bodyweightFraction = 1;
    e.loadModel = 'standard';
    e.smallestStep = { kg: 5, lb: 10, basis: 'one step of assistance' };
  };

  test('the toy nominal band lateral raise is nominal (test setup)', () => {
    assert.equal(entryOf(BASE, 'lateral_raise_band').loadModel, 'nominal');
    assert.equal(entryOf(BASE, 'lateral_raise_dumbbell').loadModel, 'standard');
  });

  test('a proxy to a nominal entry fails (PROXY_NOMINAL)', async () => {
    await expectV3('lateral_raise_dumbbell', (e) => { e.proxies = [proxy('lateral_raise_band', 'related')]; }, { mention: ['lateral_raise_band', 'nominal'] });
  });

  test('a nominal entry carrying a proxy fails (PROXY_NOMINAL)', async () => {
    await expectV3('lateral_raise_band', (e) => { e.proxies = [proxy('lateral_raise_dumbbell', 'related')]; }, { mention: ['nominal'] });
  });

  test('the same proxy between standard entries passes', async () => {
    await expectV3Clean('lateral_raise_dumbbell', (e, byId) => {
      byId('lateral_raise_band').loadModel = 'standard';
      e.proxies = [proxy('lateral_raise_band', 'related')];
    });
  });

  test('an assisted machine with a proxy to an entry of another station fails (PROXY_ASSISTED_STATION)', async () => {
    await expectV3('lat_pulldown_cable', (e) => {
      asAssistedMachine(e);
      e.proxies = [proxy('push_up')];
    }, { mention: ['push_up', 'station'] });
  });

  test('a proxy to an assisted machine from an entry of another station fails, in that direction too', async () => {
    await expectV3('push_up', (e, byId) => {
      asAssistedMachine(byId('lat_pulldown_cable'));
      e.proxies = [proxy('lat_pulldown_cable')];
    }, { mention: ['lat_pulldown_cable', 'station'] });
  });

  // The partners below share the entry's pattern and primary muscle, so only the station rule is under test (a proxy
  // never crosses patterns, PROXY_PATTERN).
  test('two entries on the assisted machine\'s own station may be proxies of each other', async () => {
    await expectV3Clean('lat_pulldown_cable', (e, byId) => {
      asAssistedMachine(e);
      asAssistedMachine(byId('lat_pulldown_band'));
      e.proxies = [proxy('lat_pulldown_band')];
      byId('lat_pulldown_band').proxies = [proxy('lat_pulldown_cable')];
    });
  });

  test('a band-assisted entry of class bodyweight is not an assisted machine: its proxies need no shared station', async () => {
    await expectV3Clean('lat_pulldown_band', (e) => {
      e.hevy.type = 'bodyweight_assisted';
      e.equipment = { class: 'bodyweight', requires: [['pull_up_bar'], ['resistance_bands']], loadClass: null };
      e.bodyweightFraction = 1;
      e.loadModel = 'standard';
      e.smallestStep = { kg: 5, lb: 10, basis: 'one step of assistance' };
      e.proxies = [proxy('lat_pulldown_cable')];
    });
  });
});

describe('V3: movement tags and cautions', () => {
  test('an unknown movement tag', async () => {
    await expectV3('bench_press_barbell', (e) => { e.tags = ['horizontal_press', 'bench_pressing']; }, { mention: ['bench_pressing'] });
  });

  test('a region at stress 2 without a caution (R-05-036)', async () => {
    await expectV3('chest_press_machine', (e) => { e.joints.shoulder = 2; }, { mention: ['shoulder'] });
  });

  test('a caution for another region does not cover a stressed region', async () => {
    await expectV3('bench_press_barbell', (e) => { e.joints.knee = 2; }, { mention: ['knee'] });
  });

  test('a region at stress 3 with its caution passes', async () => {
    await expectV3Clean('bench_press_barbell', (e) => { e.joints.shoulder = 3; });
  });

  test('caution ids are unique within the entry', async () => {
    await expectV3('squat_barbell', (e) => { e.cautions[2].id = e.cautions[0].id; }, { mention: [entryOf(BASE, 'squat_barbell').cautions[0].id] });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// BRIEF §3, Nippard's tier criteria (R-03-016; DESIGN.md 6a 'Tier rule', V3 TIER_TOP_NO_LOAD_STEP): a top tier, for
// either goal, needs an exercise that is simple to progress in small, repeatable load steps.
// ---------------------------------------------------------------------------------------------------------------

describe('V3: a top tier needs a load step (R-03-016)', () => {
  test('a top hypertrophy tier on a nominal band entry fails (TIER_TOP_NO_LOAD_STEP)', async () => {
    await expectV3('lateral_raise_band', (e) => { e.tiers.hypertrophy.tier = 'top'; }, { mention: ['TIER_TOP_NO_LOAD_STEP', 'hypertrophy'] });
  });

  test('a top strength tier on a standard entry with no load step fails', async () => {
    await expectV3('push_up', (e) => {
      assert.equal(e.smallestStep.kg, null, 'test setup: the push-up has no load step');
      e.tiers.strength.tier = 'top';
    }, { mention: ['TIER_TOP_NO_LOAD_STEP', 'strength'] });
  });

  test('the same band entry rated upper passes', async () => {
    await expectV3Clean('lateral_raise_band', (e) => { e.tiers.hypertrophy.tier = 'upper'; });
  });

  test('a top tier on an entry with a load step passes', async () => {
    await expectV3Clean('lateral_raise_dumbbell', (e) => { e.tiers.hypertrophy.tier = 'top'; });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// DESIGN.md 6a `coaching.defaults` (scan finding "unfinished"): a rep range for every entry prescribed in reps, none
// for a hold or a carry, which no module reads one for.
// ---------------------------------------------------------------------------------------------------------------

describe('V3: default rep ranges follow the prescription type', () => {
  test('a duration entry with a default rep range fails (REP_RANGE_UNUSED)', async () => {
    await expectV3('dead_bug', (e) => {
      asDuration(e);
      e.coaching.defaults.hypertrophy.repRange = [1, 1];
    }, { mention: ['REP_RANGE_UNUSED', 'hypertrophy'] });
  });

  test('a carry with a default rep range fails (REP_RANGE_UNUSED)', async () => {
    await expectV3('goblet_squat', (e) => {
      asCarry(e);
      e.coaching.defaults.strength.repRange = [6, 10];
    }, { mention: ['REP_RANGE_UNUSED', 'strength'] });
  });

  test('a weight_reps entry without a default rep range fails (REP_RANGE_MISSING)', async () => {
    await expectV3('lateral_raise_dumbbell', (e) => { delete e.coaching.defaults.hypertrophy.repRange; }, { mention: ['REP_RANGE_MISSING', 'hypertrophy'] });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// DESIGN.md 6a `proxies` (D-028, D-087; R-07-110): a proxy stays within the movement pattern and shares a primary
// muscle; an estimate joins only closely related lifts, at low confidence with a note; a pair in both directions
// multiplies to at most 1.
// ---------------------------------------------------------------------------------------------------------------

describe('V3: proxies join closely related lifts (D-028, D-087)', () => {
  const related = (entryId, ratio, extra = {}) => ({ entryId, kind: 'related', ratio, confidence: 'low', sources: [], ...extra });
  const estimate = (entryId, ratio, extra = {}) =>
    related(entryId, ratio, { provenance: 'estimate', note: 'Unverified estimate for the test, set at the low end.', ...extra });

  test('a proxy across movement patterns fails (PROXY_PATTERN)', async () => {
    await expectV3('bench_press_barbell', (e) => {
      e.proxies = [{ entryId: 'dumbbell_row', kind: 'variant', ratio: 1, confidence: 'low', sources: [] }];
    }, { mention: ['PROXY_PATTERN', 'dumbbell_row'] });
  });

  test('a proxy sharing no primary muscle fails (PROXY_MUSCLES)', async () => {
    await expectV3('squat_barbell', (e, byId) => {
      byId('leg_press').muscles = { primary: ['adductors'], secondary: ['quads', 'glutes'], emphasis: [] };
      e.proxies = [related('leg_press', 1)];
    }, { mention: ['PROXY_MUSCLES', 'leg_press'] });
  });

  test('a variant labelled an estimate fails (PROXY_PROVENANCE)', async () => {
    await expectV3('goblet_squat', (e) => {
      e.proxies = [{ entryId: 'squat_barbell', kind: 'variant', ratio: 1, confidence: 'low', sources: [], provenance: 'estimate' }];
    }, { mention: ['PROXY_PROVENANCE', 'squat_barbell'] });
  });

  test('an estimate between closely related lifts passes (implement change, same muscles, type and side)', async () => {
    await expectV3Clean('bench_press_barbell', (e) => { e.proxies = [estimate('incline_press_dumbbell', 1.6)]; });
  });

  test('an estimate above low confidence fails', async () => {
    await expectV3('bench_press_barbell', (e) => { e.proxies = [estimate('incline_press_dumbbell', 1.6, { confidence: 'moderate' })]; }, { mention: ['PROXY_ESTIMATE', 'low confidence'] });
  });

  test('an estimate without a note fails', async () => {
    await expectV3('bench_press_barbell', (e) => {
      const p = estimate('incline_press_dumbbell', 1.6);
      delete p.note;
      e.proxies = [p];
    }, { mention: ['PROXY_ESTIMATE', 'note'] });
  });

  test('an estimate across Hevy types fails', async () => {
    await expectV3('bench_press_barbell', (e) => { e.proxies = [estimate('push_up', 1)]; }, { mention: ['PROXY_ESTIMATE', 'reps_only'] });
  });

  test('an estimate between a one-sided and a two-sided entry fails', async () => {
    await expectV3('bench_press_barbell', (e, byId) => {
      byId('incline_press_dumbbell').unilateral = true;
      e.proxies = [estimate('incline_press_dumbbell', 1.6)];
    }, { mention: ['PROXY_ESTIMATE', 'one side'] });
  });

  test('an estimate between primary muscles that differ fails', async () => {
    await expectV3('squat_barbell', (e) => { e.proxies = [estimate('leg_press', 1)]; }, { mention: ['PROXY_ESTIMATE', 'primary muscles'] });
  });

  test('an estimate with a machine of another station fails', async () => {
    await expectV3('bench_press_barbell', (e) => { e.proxies = [estimate('chest_press_machine', 1)]; }, { mention: ['PROXY_ESTIMATE', 'station'] });
  });

  test('a sourced related proxy is not held to the estimate rules in V3', async () => {
    await expectV3Clean('bench_press_barbell', (e) => { e.proxies = [related('chest_press_machine', 1, { provenance: 'sourced', confidence: 'moderate' })]; });
  });

  test('two proxies whose ratios multiply above 1 fail (PROXY_RATIOS_GENEROUS)', async () => {
    await expectV3('bench_press_barbell', (e, byId) => {
      e.proxies = [estimate('incline_press_dumbbell', 2.5)];
      byId('incline_press_dumbbell').proxies = [estimate('bench_press_barbell', 0.5)];
    }, { mention: ['PROXY_RATIOS_GENEROUS', '1.25'] });
  });

  test('two proxies whose ratios multiply to exactly 1 pass', async () => {
    await expectV3Clean('bench_press_barbell', (e, byId) => {
      e.proxies = [estimate('incline_press_dumbbell', 2)];
      byId('incline_press_dumbbell').proxies = [estimate('bench_press_barbell', 0.5)];
    });
  });
});
