// Tests for db-validate check V8: note field limits, forbidden characters and Markdown markers from the rules file,
// and the worst-case trial render within notes.exerciseBudgetChars, the top-set DO line of every main weight_reps
// entry included (DESIGN.md 6a, 10.1, 10.2; REQUIREMENTS R-05-051, R-05-080, R-05-091, R-08-005; review finding
// C2-NEW-5). Only the trial render needs S4-12's renderer, which V8 loads lazily: while that module
// is missing the render may be reported pending, but the length and character rules need no render, so they must fail
// on their own whatever the renderer's state (R-05-080: the script names each failing entry and check). Expected
// results come from the design documents, never from the implementation.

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

/** Runs `checks` (V8 by default) on the toy base after `change(e)`. */
async function runNotes(change, { checks = ['V8'], rules } = {}) {
  const entries = baseWith((list, e) => change(e, list));
  return run({ written: writeDb({ entries }), checks, rules });
}

/** V8 fails naming `id`, with or without S4-12's renderer: the character rules (R-08-005) need no render. */
async function expectV8(id, change, opts) {
  expectError(await runNotes(change, opts), 'V8', id);
}

/**
 * V8 fails naming `id` on a change the schema also refuses: a loader may reject it with DB_INVALID naming `id`, and when
 * the database loads, V8 run on its own must name `id`. V1 run on its own fails too (exercise.schema.json).
 */
async function expectV8AndSchema(id, change) {
  expectError(await runNotes(change), 'V8', id, { loadOk: true });
  expectError(await runNotes(change, { checks: ['V1'] }), 'V1', id, { loadOk: true });
}

/** The trial render fails naming `id`; while S4-12's renderer is missing it may be reported pending (DESIGN.md 14.1). */
async function expectV8Render(id, change, opts) {
  expectErrorOrPending(await runNotes(change, opts), 'V8', id, RENDERER_PRESENT);
}

describe('V8 on the toy database', () => {
  test('the toy database has no V8 error', async () => {
    const result = await run({ checks: ['V8'] });
    expectNoError(result, ['V8']);
    if (RENDERER_PRESENT) assert.ok(!reportsPending(result.report, 'V8'), `V8 ran: ${show(result.report)}`);
  });
});

describe('V8: note text has no Markdown marker and no forbidden character (R-08-005)', () => {
  test('"**" in note.setup', async () => {
    await expectV8('crunch', (e) => { e('crunch').note.setup = 'Ribs **down**, chin tucked'; });
  });

  test('"#" in a note cue', async () => {
    await expectV8('dead_bug', (e) => { e('dead_bug').note.cues[1] = 'Exhale #1 priority'; });
  });

  test('a backtick in a caution noteText', async () => {
    await expectV8('bench_press_barbell', (e) => { e('bench_press_barbell').cautions[0].noteText = 'Moderate grip, `slow` lowering.'; });
  });

  test('"__" in note.setup', async () => {
    await expectV8('glute_bridge', (e) => { e('glute_bridge').note.setup = 'Feet __flat__, knees bent'; });
  });

  test('the markers come from the rules file: "~~" is refused when listed, "**" accepted when not', async () => {
    const rules = rulesWith((raw) => { raw.parameters['notes.markupMarkers'].value = ['~~']; });
    await expectV8('crunch', (e) => { e('crunch').note.setup = 'Ribs ~~down~~, chin tucked'; }, { rules });
    expectNoError(await runNotes((e) => { e('crunch').note.setup = 'Ribs **down**, chin tucked'; }, { rules }), ['V8']);
  });

  test('the forbidden characters come from the rules file', async () => {
    const rules = rulesWith((raw) => { raw.parameters['notes.forbiddenChars'].value = ['@', '%']; });
    await expectV8('lateral_raise_band', (e) => { e('lateral_raise_band').note.cues[0] = 'Full effort, 100% range'; }, { rules });
  });

  test('"@" (Hevy drops notes that contain it, notes.forbiddenChars) fails V8 on its own, and V1 through the schema', async () => {
    await expectV8AndSchema('crunch', (e) => { e('crunch').note.cues[0] = 'Ribs @ hips'; });
  });
});

describe('V8: the length limits of note fields (6a)', () => {
  const cases = [
    ['note.setup of 39 characters', 'crunch', (e) => { e.note.setup = 'x'.repeat(39); }],
    ['a note cue of 29 characters', 'dead_bug', (e) => { e.note.cues[0] = 'y'.repeat(29); }],
    ['a caution noteText of 37 characters', 'squat_barbell', (e) => { e.cautions[1].noteText = 'z'.repeat(37); }],
  ];
  for (const [name, id, change] of cases) {
    test(`${name} fails V8 on its own, naming the entry, and V1 through the schema`, async () => {
      await expectV8AndSchema(id, (e) => change(e(id)));
    });
  }

  test('fields at their limits (38, 28 and 36 characters) pass', async () => {
    const result = await runNotes((e) => {
      e('crunch').note.setup = 'Ribs down, lower back pressed to floor';
      e('crunch').note.cues = ['Curl up until shoulders lift', 'Lower under control'];
      e('squat_barbell').cautions[1].noteText = 'Stop where the hips stay comfortable';
    }, { checks: ['V1', 'V8'] });
    assert.equal('Ribs down, lower back pressed to floor'.length, 38);
    assert.equal('Curl up until shoulders lift'.length, 28);
    assert.equal('Stop where the hips stay comfortable'.length, 36);
    expectNoError(result, ['V1', 'V8']);
  });
});

// DESIGN.md 10.1 (D-054; review finding P3-05): a caution names the parts of its entry's note that its advice replaces
// (`noteReplaces`: "setup", or a cue by its position), HOW leaves them out while the caution applies, a replaced cue is
// never put back to make two, and V8 refuses an entry whose replacements could leave fewer than two cues (R-08-011). A
// part the note does not have would make the render throw (C14 then blocks), so V8 refuses it first.
describe('V8: the parts of a note its cautions replace (noteReplaces, 10.1)', () => {
  const THREE_CUES = ['Control the lowering', 'Full range you own', 'Drive up through midfoot'];
  const codesOf = (result, id) => findProblems(result.report.errors, 'V8', id).map((p) => p.code);

  test('a caution replacing the setup and another replacing one of three cues: V1 and V8 pass', async () => {
    const result = await runNotes((e) => {
      e('squat_barbell').note.cues = [...THREE_CUES];
      e('squat_barbell').cautions[1].noteReplaces = ['cue2'];
      e('squat_barbell').cautions[2].noteReplaces = ['setup'];
    }, { checks: ['V1', 'V8'] });
    expectNoError(result, ['V1', 'V8']);
  });

  test('two cautions that each leave two of three cues but together leave one fail V8, naming the entry; V1 passes', async () => {
    const change = (e) => {
      e('squat_barbell').note.cues = [...THREE_CUES];
      e('squat_barbell').cautions[1].noteReplaces = ['cue2'];
      e('squat_barbell').cautions[2].noteReplaces = ['cue3'];
    };
    const result = await runNotes(change);
    expectError(result, 'V8', 'squat_barbell');
    assert.ok(codesOf(result, 'squat_barbell').includes('NOTE_REPLACES_CUES'), show(result.report.errors));
    expectNoError(await runNotes(change, { checks: ['V1'] }), ['V1']);
  });

  test('one caution replacing one cue of two fails V8, naming the entry', async () => {
    const result = await runNotes((e) => { e('squat_barbell').cautions[2].noteReplaces = ['cue1']; });
    expectError(result, 'V8', 'squat_barbell');
    assert.ok(codesOf(result, 'squat_barbell').includes('NOTE_REPLACES_CUES'), show(result.report.errors));
  });

  test('a caution replacing the setup alone leaves every cue and passes V8, also on a note of two cues', async () => {
    expectNoError(await runNotes((e) => { e('squat_barbell').cautions[0].noteReplaces = ['setup']; }), ['V8']);
  });

  test('a cue the entry does not have ("cue3" of two cues) fails V8, naming the entry and the part; V1 passes', async () => {
    const change = (e) => { e('squat_barbell').cautions[1].noteReplaces = ['cue3']; };
    const result = await runNotes(change);
    expectError(result, 'V8', 'squat_barbell');
    const problems = findProblems(result.report.errors, 'V8', 'squat_barbell').filter((p) => p.code === 'NOTE_REPLACES_PART');
    assert.ok(problems.length > 0 && problems.some((p) => p.message.includes('"cue3"')), show(result.report.errors));
    expectNoError(await runNotes(change, { checks: ['V1'] }), ['V1']);
  });
});

// DESIGN.md 10.1 (D-054; review finding P3-12): a caution's noteText gives technique, range or setup and never an
// unconditional load instruction, because the load, the reps and the sets are the prescription's (the set rows in Hevy,
// the DO line) and "Lighter weight, no rocking." beside the unchanged set rows reads as a contradiction. Load wording is
// accepted only as a condition written after it in the same clause, as DESIGN.md 10.1's "No rocking; lighter if it
// aches." does.
describe('V8: a caution noteText gives no unconditional load instruction (10.1, D-054)', () => {
  const loadCodes = (result, id) => findProblems(result.report.errors, 'V8', id).filter((p) => p.code === 'NOTE_LOAD_INSTRUCTION');
  const withText = (text) => (e) => { e('squat_barbell').cautions[0].noteText = text; };
  // The review's examples and the wording the database carried (P3-12): load, added load, a stack, a bell, a sled, a
  // band, the progression ("small jumps", "add weight slowly"), reps and assistance.
  const refused = [
    'Lighter weight, no rocking.',
    'Lighter stack, slow lowering.',
    'Less added load, neutral grip.',
    'Lighter sled, shorter steps.',
    'Light, thumbs up, arms a bit forward',
    'Moderate load, stop above chest.',
    'Brace, neutral back, small jumps.',
    'High handles, add load slowly.',
    'Go lighter, add weight slowly.',
    'Start light, lift slowly.',
    'Neutral grip, fewer reps.',
    'Cut the reps, slow lowering.',
    'More assistance, no deep drop.',
    'Thicker band, controlled hang.',
    'Lighter dumbbells or straps.',
    'If it aches, go lighter.',
    'Heavier on good days.',
  ];
  for (const text of refused) {
    test(`"${text}" fails V8 with NOTE_LOAD_INSTRUCTION, naming the entry; V1 passes`, async () => {
      const result = await runNotes(withText(text));
      expectError(result, 'V8', 'squat_barbell');
      assert.equal(loadCodes(result, 'squat_barbell').length, 1, show(result.report.errors));
      expectNoError(await runNotes(withText(text), { checks: ['V1'] }), ['V1']);
    });
  }

  // A condition after the load wording, technique, range and setup pass; so do "lightly" (a manner, not a load), a
  // small plate under the heel (setup) and the weight's position.
  const accepted = [
    'No rocking; lighter if it aches.',
    'Neutral grip; less load if it aches.',
    'Flat line; lighter if it pinches.',
    'Torso still, no rocking.',
    'Hands resting lightly, look up.',
    'Heel on a small plate or use a box.',
    'Weight on the chest, look up.',
    'Straps if your grip fails.',
    'Slow reps, smooth lockout.',
  ];
  for (const text of accepted) {
    test(`"${text}" passes V8`, async () => {
      const result = await runNotes(withText(text));
      assert.deepEqual(loadCodes(result, 'squat_barbell'), [], show(result.report.errors));
      expectNoError(result, ['V8']);
    });
  }
});

// DESIGN.md 6a V8 (Stage 6 P8-F04; §6 failure only on low-risk work): a low-risk failure rating that rests on a support
// (a hand on, or holding on to, a wall, rail, chair, bench, box or frame; safety stops set before the set), as the
// entry's failure.note or coaching.setup names it, needs that support on the note the lifter reads beside "last set to
// failure": note.setup or one of the first two cues, the parts every compaction level keeps, and not only in a part a
// caution replaces. The review's case is the one-legged dumbbell calf raise on a step whose HOW line dropped the hand on
// the wall; a device that ends every set the same way (a Smith bar's hooks, a seated calf raise's lever) is not one.
describe('V8: the support a low-risk failure rests on is on the note (Stage 6 P8-F04)', () => {
  const supportCodes = (result, id) => findProblems(result.report.errors, 'V8', id).filter((p) => p.code === 'NOTE_FAILURE_SUPPORT');
  const calfRaise = (failureNote, setup, { coachingSetup, cues } = {}) => (e) => {
    const x = e('glute_bridge');
    x.failure = { lowRisk: true, note: failureNote };
    if (coachingSetup !== undefined) x.coaching.setup = coachingSetup;
    x.note.setup = setup;
    if (cues !== undefined) x.note.cues = cues;
  };
  const WALL = 'At failure set the heel down and the dumbbell on the floor; keep a hand on the wall.';

  test('the review\'s case: a hand on the wall in failure.note, "Dumbbell in hand, foot on a step" on the note: V8 fails naming the entry; V1 passes', async () => {
    const change = calfRaise(WALL, 'Dumbbell in hand, foot on a step');
    const result = await runNotes(change);
    expectError(result, 'V8', 'glute_bridge');
    const problems = supportCodes(result, 'glute_bridge');
    assert.equal(problems.length, 1, show(result.report.errors));
    assert.match(problems[0].message, /"wall"/);
    expectNoError(await runNotes(change, { checks: ['V1'] }), ['V1']);
  });

  test('the same failure procedure with the wall on the setup passes, and so does it on the first or second cue', async () => {
    for (const change of [
      calfRaise(WALL, 'Dumbbell in one hand, other on a wall'),
      calfRaise(WALL, 'Dumbbell in hand, foot on a step', { cues: ['Hand on the wall', 'Heel below the step'] }),
      calfRaise(WALL, 'Dumbbell in hand, foot on a step', { cues: ['Heel below the step', 'Free hand on the wall'] }),
    ]) {
      const result = await runNotes(change);
      assert.deepEqual(supportCodes(result, 'glute_bridge'), [], show(result.report.errors));
      expectNoError(result, ['V8']);
    }
  });

  test('a support only on the third cue, which compaction drops from level 1, fails', async () => {
    const result = await runNotes(calfRaise(WALL, 'Dumbbell in hand, foot on a step', { cues: ['Rise onto the big toe', 'Heel below the step', 'Hand on the wall'] }));
    assert.equal(supportCodes(result, 'glute_bridge').length, 1, show(result.report.errors));
  });

  test('a support only in a part a caution replaces fails unless the caution names it too', async () => {
    const replaced = (noteText) => (e) => {
      const x = e('squat_barbell');
      x.failure = { lowRisk: true, note: WALL };
      x.note.setup = 'Hand on a wall, foot on a step';
      x.cautions[0].noteReplaces = ['setup'];
      x.cautions[0].noteText = noteText;
    };
    assert.equal(supportCodes(await runNotes(replaced('Smaller range, slow reps.')), 'squat_barbell').length, 1);
    assert.deepEqual(supportCodes(await runNotes(replaced('Hand on the wall, small range.')), 'squat_barbell'), []);
  });

  test('alternatives: "hold on to a rail or wall" is met by either; the coaching setup\'s "holding the frame" and "hands on a sturdy bench or box" are supports too', async () => {
    const rail = 'At failure the heel just stays down; hold on to a rail or wall throughout.';
    assert.deepEqual(supportCodes(await runNotes(calfRaise(rail, 'One foot on a step, hand on wall')), 'glute_bridge'), []);
    assert.deepEqual(supportCodes(await runNotes(calfRaise(rail, 'One foot on a step, hold the rail')), 'glute_bridge'), []);
    assert.equal(supportCodes(await runNotes(calfRaise(rail, 'One foot on a step, toes forward')), 'glute_bridge').length, 1);
    const frame = calfRaise('The stack returns the leg; a failed rep just releases the tension.', 'Ankle strap, lean in, soft knee', {
      coachingSetup: 'Ankle strap on a low pulley; face the stack holding the frame, lean forward slightly.',
    });
    assert.equal(supportCodes(await runNotes(frame), 'glute_bridge').length, 1);
    const bench = calfRaise('A failed rep ends against the surface; there is nothing to drop.', 'Hands on a knee-high bench or box', {
      coachingSetup: 'Hands on a sturdy bench or box about knee height that cannot slide.',
    });
    assert.deepEqual(supportCodes(await runNotes(bench), 'glute_bridge'), []);
  });

  test('safety stops set before the set must be on the note; "just stops short" is no device, nor are a Smith bar\'s hooks or a seated calf raise\'s lever', async () => {
    const stops = 'With the stops set a failed rep rests on them, and the other leg can help the sled back up.';
    assert.equal(supportCodes(await runNotes(calfRaise(stops, 'One foot mid-platform, hips down')), 'glute_bridge').length, 1);
    assert.deepEqual(supportCodes(await runNotes(calfRaise(stops, 'One foot mid-platform, stops set')), 'glute_bridge'), []);
    for (const failureNote of [
      'A failed rep just stops short of shoulder height; the dumbbells lower safely to the sides.',
      'The bar runs on fixed rails and hooks onto the nearest peg with a turn of the wrists.',
      'At failure flip the safety lever back on and step out; the pad rests on the thighs, not the spine.',
    ]) {
      assert.deepEqual(supportCodes(await runNotes(calfRaise(failureNote, 'Stable base, braced trunk')), 'glute_bridge'), [], failureNote);
    }
  });

  test('an entry whose failure is not low risk is not judged: its DO line never asks for failure', async () => {
    const result = await runNotes((e) => {
      calfRaise(WALL, 'Dumbbell in hand, foot on a step')(e);
      e('glute_bridge').failure.lowRisk = false;
    });
    assert.deepEqual(supportCodes(result, 'glute_bridge'), [], show(result.report.errors));
  });
});

describe('V8: the worst-case trial render fits the budget (R-05-091)', () => {
  test('an entry whose swap names cannot fit 400 characters fails, naming the entry', async () => {
    await expectV8Render('bench_press_barbell', (e) => {
      e('incline_press_dumbbell').hevy.title = `Incline Bench Press (Dumbbell) ${'with a very long title '.repeat(6)}`.trim();
      e('chest_press_machine').hevy.title = `Chest Press (Machine) ${'with another very long title '.repeat(5)}`.trim();
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The top-set DO line belongs to the worst case of every main weight_reps entry, whatever its equipment (C2-NEW-5).
// DESIGN.md 6a: the role row ("top set: a main entry of type weight_reps, whatever its equipment") and V8 ("the top-set
// DO line when it is a main weight_reps entry (barbell, Smith machine, machine or free weight)"); 10.2 says the same.
// [PRO 2.3] gives top_backoff to every main weight_reps lift under a strength goal, and [GEN 2.7] keeps an accessory
// entry and a main entry of another type on straight sets. So an entry and its accessory twin (the same entry with role
// accessory) differ in V8's worst case only by the top-set note. The search lengthens one swap title until V8 fails an
// entry: a main weight_reps entry must fail where its twin still fits, and a main entry the top set does not take must
// fail exactly where its twin does. The SWAP line carries both titles whole at every compaction level (10.2: a swap name
// is never dropped), so the note grows by one character per character of the title and the search is exact.
// ---------------------------------------------------------------------------------------------------------------

const SWAP_TARGETS = ['swap_target_a', 'swap_target_b'];
/** 10.2: the longest built-in Hevy title, which the 6a limits were chosen to fit on each side of the SWAP line. */
const LONGEST_BUILTIN_TITLE = 41;
/** A title longer than the whole budget fails any note that names it. */
const OVER_BUDGET_TITLE = 400;
/** The coaching values of the toy main barbell lift, given to every subject so that only equipment and type differ. */
const MAIN_COACHING = (() => {
  const { defaults, rangeAlternatives } = entryOf(BASE, 'bench_press_barbell').coaching;
  return { defaults: clone(defaults), rangeAlternatives: clone(rangeAlternatives), progression: 'double' };
})();

/** A title of exactly `length` characters. */
function titleOf(label, length) {
  const title = `${label} ${'x'.repeat(Math.max(0, length - label.length - 1))}`;
  assert.equal(title.length, length, `test setup: a ${length}-character title`);
  return title;
}

/** The two swap targets: chest-press machines, the first titled with `lengthA` characters, the second with 41. */
function swapTargets(lengthA) {
  return SWAP_TARGETS.map((id, i) => {
    const target = clone(entryOf(BASE, 'chest_press_machine'));
    target.id = id;
    target.name = `Swap target ${i + 1}`;
    target.hevy.templateId = `TOYSWAP${i + 1}`;
    target.hevy.title = titleOf(`Swap Target ${i + 1}`, i === 0 ? lengthA : LONGEST_BUILTIN_TITLE);
    target.swaps = [{ entryId: SWAP_TARGETS[1 - i], reasons: ['joint_friendlier'] }];
    return target;
  });
}

/**
 * A main entry of each equipment class [TAX 2.3], built from the toy entry of that class with the main barbell lift's
 * coaching (a strength range inside loadReps.strengthReps, as V3 asks of a main lift): `bodyweight_weighted` is the
 * weighted push-up, a main entry of a type the top set does not take.
 */
function mainSubject(kind) {
  const from = {
    barbell: 'bench_press_barbell',
    smith: 'bench_press_barbell',
    machine: 'chest_press_machine',
    cable: 'cable_row_v',
    dumbbell: 'incline_press_dumbbell',
    kettlebell: 'goblet_squat',
    bodyweight_weighted: 'push_up',
  }[kind];
  const e = clone(entryOf(BASE, from));
  // No bracing cue (same length): under the breathing rule a bracing note's DO line takes a phrase on every shape but
  // the top set (10.1, Stage 6 P6F-01), which would lengthen the accessory twin's worst case too; the top-set line is
  // the one difference these tests measure.
  e.note = { ...e.note, setup: e.note.setup.replace('braced trunk', 'steady trunk') };
  e.role = 'main';
  e.coaching = { ...e.coaching, ...clone(MAIN_COACHING) };
  e.swaps = SWAP_TARGETS.map((entryId) => ({ entryId, reasons: ['joint_friendlier'] }));
  const rename = (id, title, templateId) => {
    e.id = id;
    e.name = title;
    e.hevy = { ...e.hevy, title, templateId };
  };
  if (kind === 'smith') {
    rename('bench_press_smith', 'Bench Press (Smith Machine)', 'TOYSMITH1');
    e.equipment = { class: 'smith', requires: [['smith_machine'], ['flat_bench']], loadClass: null };
    e.hevy.snapshot = { ...e.hevy.snapshot, equipment: 'machine' };
  } else if (kind === 'kettlebell') {
    rename('goblet_squat_kettlebell', 'Goblet Squat (Kettlebell)', 'TOYKB1');
    e.equipment = { class: 'kettlebell', requires: [['kettlebells']], loadClass: null };
    e.hevy.snapshot = { ...e.hevy.snapshot, equipment: 'kettlebell' };
    // TAX 2.3: the default kettlebell grids 4, 6, 8, 12, ... kg and 10 to 50 by 5, 53, 62, 70 lb; their smallest gaps.
    e.smallestStep = { kg: 2, lb: 3, basis: 'the next bell minus the current one' };
  } else if (kind === 'bodyweight_weighted') {
    rename('push_up_weighted', 'Push Up (Weighted)', 'TOYWPU1');
    e.hevy.type = 'bodyweight_weighted';
    // A plate on the back is the added load (DESIGN.md 4.16 addedLoadKit); an entry whose requires lists no load
    // item carries body weight alone and has no load step (V3, review finding p7-local-only N3).
    e.equipment = { ...e.equipment, requires: [['floor'], ['weight_plates']] };
    // TAX 2.3: added_load, min 0, step 1.25 kg or 2.5 lb.
    e.smallestStep = { kg: 1.25, lb: 2.5, basis: 'the smallest plate' };
  }
  return e;
}
const accessoryTwin = (entry) => ({ ...clone(entry), role: 'accessory' });

/** V8 on a toy database of `entry` and the two swap targets, the first titled with `lengthA` characters. */
async function v8With(entry, lengthA, rules) {
  const result = await run({ written: writeDb({ entries: [entry, ...swapTargets(lengthA)] }), checks: ['V8'], rules });
  assert.equal(result.loadError, undefined, `loadDatabase threw: ${result.loadError ? errorText(result.loadError) : ''}`);
  return result;
}
const v8Fails = (result, id) => findProblems(result.report.errors, 'V8', id).length > 0;

/**
 * True when S4-12's renderer is missing: V8 must then report its render pending (DESIGN.md 14.1), and the render tests
 * below have nothing more to measure.
 */
async function renderPending(entry) {
  if (RENDERER_PRESENT) return false;
  const result = await v8With(entry, LONGEST_BUILTIN_TITLE);
  assert.ok(reportsPending(result.report, 'V8'), `without the renderer V8's render is pending: ${show(result.report)}`);
  return true;
}

/** The shortest title of the first swap target at which V8 fails `entry`; it fits at 41 characters and fails at 400. */
async function failingTitleLength(entry, rules) {
  let fits = LONGEST_BUILTIN_TITLE;
  let fails = OVER_BUDGET_TITLE;
  const first = await v8With(entry, fits, rules);
  expectNoError(first, ['V8'], entry.id);
  assert.ok(!reportsPending(first.report, 'V8'), `V8 rendered ${entry.id}: ${show(first.report)}`);
  expectError(await v8With(entry, fails, rules), 'V8', entry.id);
  while (fails - fits > 1) {
    const middle = Math.floor((fits + fails) / 2);
    if (v8Fails(await v8With(entry, middle, rules), entry.id)) fails = middle;
    else fits = middle;
  }
  return fails;
}

describe('V8: the top-set DO line is in the worst case of every main weight_reps entry, whatever its equipment (C2-NEW-5)', () => {
  const WEIGHT_REPS_KINDS = ['barbell', 'smith', 'machine', 'cable', 'dumbbell', 'kettlebell'];

  test('every subject is a valid entry as main and as accessory (V1, V3)', async () => {
    for (const kind of [...WEIGHT_REPS_KINDS, 'bodyweight_weighted']) {
      for (const entry of [mainSubject(kind), accessoryTwin(mainSubject(kind))]) {
        const result = await run({ written: writeDb({ entries: [entry, ...swapTargets(LONGEST_BUILTIN_TITLE)] }), checks: ['V1', 'V3'] });
        expectNoError(result, ['V1', 'V3'], entry.id);
      }
    }
  });

  for (const kind of WEIGHT_REPS_KINDS) {
    test(`a main ${kind} entry fails on its top-set note at a swap title its accessory twin still fits`, async () => {
      const main = mainSubject(kind);
      if (await renderPending(main)) return;
      const length = await failingTitleLength(main);
      const twin = await v8With(accessoryTwin(main), length);
      expectNoError(twin, ['V8'], main.id);
      assert.ok(!reportsPending(twin.report, 'V8'), `V8 rendered the twin: ${show(twin.report)}`);
      expectError(await v8With(accessoryTwin(main), OVER_BUDGET_TITLE), 'V8', main.id);
    });
  }

  test('a main bodyweight_weighted entry gets no top-set line: it fails at exactly the title length its accessory twin does', async () => {
    const main = mainSubject('bodyweight_weighted');
    if (await renderPending(main)) return;
    const length = await failingTitleLength(main);
    expectError(await v8With(accessoryTwin(main), length), 'V8', main.id);
    expectNoError(await v8With(accessoryTwin(main), length - 1), ['V8'], main.id);
  });

  // The 6a limits (setup 38, cues 28, caution text 36) with the longest phrases each line can take: three cues, a
  // caution of a region the entry loads, two-digit ranges at the compound cap of 15, a 3 min 15 s rest.
  const LIMIT_SETUP = 'Feet planted, shoulder blades squeezed';
  const LIMIT_CUES = ['Lower under control to chest', 'Press up and a bit backwards', 'Keep both wrists over elbows'];
  const LIMIT_CAUTION = 'Use a moderate grip, lower it slowly';
  function atNoteLimits(entry) {
    assert.deepEqual([LIMIT_SETUP.length, ...LIMIT_CUES.map((c) => c.length), LIMIT_CAUTION.length], [38, 28, 28, 28, 36], 'test setup: 6a limits');
    const e = clone(entry);
    e.note = { setup: LIMIT_SETUP, cues: [...LIMIT_CUES] };
    const caution = clone(e.cautions[0] ?? entryOf(BASE, 'bench_press_barbell').cautions[0]);
    e.cautions = [{ ...caution, region: 'shoulder', noteText: LIMIT_CAUTION }];
    assert.ok(e.joints.shoulder >= 1, 'test setup: the caution is of a region the entry loads');
    e.coaching.defaults = {
      hypertrophy: { repRange: [10, 15], rir: [1, 2], restSec: 195 },
      strength: { repRange: [3, 6], rir: [1, 2], restSec: 195 },
    };
    e.coaching.rangeAlternatives = [[12, 15]];
    return e;
  }

  test('main barbell, Smith machine and machine entries at the 6a limits fit with two 41-character swap titles (10.2: at most 395)', async () => {
    const smithMachineBench = mainSubject('smith');
    const machineBench = mainSubject('barbell');
    Object.assign(machineBench, { id: 'bench_press_machine_toy', name: 'Bench Press (Machine)' });
    machineBench.equipment = { class: 'machine', requires: [['chest_press_machine']], loadClass: null };
    machineBench.smallestStep = { kg: 5, lb: 10, basis: 'one plate of the stack' };
    machineBench.hevy = { ...machineBench.hevy, templateId: 'TOYMBENCH1', title: 'Bench Press (Machine)', snapshot: { ...machineBench.hevy.snapshot, equipment: 'machine' } };
    for (const entry of [mainSubject('barbell'), smithMachineBench, machineBench, mainSubject('machine')].map(atNoteLimits)) {
      if (await renderPending(entry)) return;
      const result = await v8With(entry, LONGEST_BUILTIN_TITLE);
      expectNoError(result, ['V8'], entry.id);
      assert.ok(!reportsPending(result.report, 'V8'), `V8 rendered ${entry.id}: ${show(result.report)}`);
    }
  });

  test('a main dumbbell entry at the 6a limits fails on its top-set note under 10.2\'s conditions (about 408 with "per dumbbell"), its accessory twin fits', async () => {
    // 10.2: computed "with a 3 min 15 s rest and a 1.25 kg step"; the toy rules give the top set that rest and the
    // dumbbells that step.
    const rules = rulesWith((raw) => {
      raw.parameters['rx.topBackoff'].value.restSec = [195, 195];
      raw.parameters['startingLoad.defaultGrids'].value.dumbbell.kg = Array.from({ length: 40 }, (_, i) => (i + 1) * 1.25);
    });
    const main = atNoteLimits(mainSubject('dumbbell'));
    assert.equal(main.implements, 2, 'test setup: loads read "per dumbbell"');
    if (await renderPending(main)) return;
    expectError(await v8With(main, LONGEST_BUILTIN_TITLE, rules), 'V8', main.id);
    const twin = await v8With(accessoryTwin(main), LONGEST_BUILTIN_TITLE, rules);
    expectNoError(twin, ['V8'], main.id);
    assert.ok(!reportsPending(twin.report, 'V8'), `V8 rendered the twin: ${show(twin.report)}`);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The injury reserve of a hold or a carry belongs to the worst case (DESIGN.md 6a V8, 10.1, C2; 8.1 change 133). A
// hold or a carry prescribes no RIR, so at a reported region at stress 2 or more (`effort.injuryExtraRir.atStress`)
// its DO line carries the reserve phrase. A subject at knee stress 2 and its twin at knee stress 1 carry the same knee
// caution (a caution shows from stress 1, 10.1 HOW) and differ only by the reserve, so the subject fails at a shorter
// swap title than the twin; a weight_reps entry, whose DO line states its RIR, gets no phrase and fails where its twin
// does. The search is the one above.
// ---------------------------------------------------------------------------------------------------------------

describe('V8: the reserve phrase of a hold or a carry at stress 2 or more is in the worst case (8.1 change 133)', () => {
  const KNEE_CAUTION = entryOf(BASE, 'squat_barbell').cautions.find((c) => c.region === 'knee');

  function reserveSubject(kind, kneeStress) {
    const e = clone(entryOf(BASE, 'goblet_squat'));
    Object.assign(e, { id: `reserve_${kind}`, name: `Reserve ${kind}` });
    e.hevy = { ...e.hevy, templateId: `TOYRES${kind.toUpperCase()}`, title: `Reserve ${kind}` };
    e.joints = { ...e.joints, knee: kneeStress };
    e.cautions = [clone(KNEE_CAUTION)];
    e.swaps = SWAP_TARGETS.map((entryId) => ({ entryId, reasons: ['joint_friendlier'] }));
    if (kind === 'carry') {
      e.hevy.type = 'short_distance_weight';
      e.movementPattern = 'carry';
      e.liftFamily = null;
      e.distanceCapM = 40;
      e.coaching.progression = 'carry';
    } else if (kind === 'hold') {
      e.hevy.type = 'duration';
      e.durationKind = 'hold';
      e.durationCapSec = 60;
      e.bodyweightFraction = null;
      e.coaching.progression = 'duration';
      e.smallestStep = { kg: null, lb: null, basis: 'no load: a wall sit progresses by time' };
    }
    // A hold or a carry takes no default rep range (DESIGN.md 6a, V3 REP_RANGE_UNUSED).
    if (kind !== 'reps') for (const goal of ['hypertrophy', 'strength']) delete e.coaching.defaults[goal].repRange;
    return e;
  }

  test('the subjects are valid entries (V1, V3)', async () => {
    for (const kind of ['carry', 'hold', 'reps']) {
      for (const stress of [1, 2]) {
        const entry = reserveSubject(kind, stress);
        const result = await run({ written: writeDb({ entries: [entry, ...swapTargets(LONGEST_BUILTIN_TITLE)] }), checks: ['V1', 'V3'] });
        expectNoError(result, ['V1', 'V3'], entry.id);
      }
    }
  });

  for (const kind of ['carry', 'hold']) {
    test(`a ${kind} at knee stress 2 fails at a shorter swap title than its twin at stress 1`, async () => {
      const stressed = reserveSubject(kind, 2);
      if (await renderPending(stressed)) return;
      const length = await failingTitleLength(stressed);
      const twin = reserveSubject(kind, 1);
      expectNoError(await v8With(twin, length), ['V8'], twin.id);
      assert.ok((await failingTitleLength(twin)) > length, `the twin without the reserve fits a longer title than ${length}`);
    });
  }

  test('a weight_reps entry at knee stress 2 gets no reserve phrase: it fails at exactly the title its twin at stress 1 does', async () => {
    const stressed = reserveSubject('reps', 2);
    if (await renderPending(stressed)) return;
    assert.equal(await failingTitleLength(stressed), await failingTitleLength(reserveSubject('reps', 1)));
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The breathing rule's DO phrase belongs to the worst case (DESIGN.md 10.1; Stage 6 P6F-01). Under a medical reason a
// note whose setup, cue or caution coaches bracing says " Breathe out as you lift; never hold your breath." on DO, so
// an accessory whose setup braces the trunk fails at a shorter swap title than its twin with the same-length setup
// that does not; a main lift's top set, which a medical reason never takes (8.12), carries no phrase.
// ---------------------------------------------------------------------------------------------------------------

describe('V8: a bracing note\'s breathing phrase is in the worst case (10.1, Stage 6 P6F-01)', () => {
  function bracingSubject(braced) {
    const e = clone(entryOf(BASE, 'goblet_squat'));
    Object.assign(e, { id: `breathing_${braced ? 'braced' : 'steady'}`, name: `Breathing ${braced ? 'braced' : 'steady'}` });
    e.hevy = { ...e.hevy, templateId: `TOYBR${braced ? 'B' : 'S'}`, title: `Breathing ${braced ? 'braced' : 'steady'}` };
    e.note = { ...e.note, setup: braced ? 'Stable base, braced trunk' : 'Stable base, steady trunk' };
    e.swaps = SWAP_TARGETS.map((entryId) => ({ entryId, reasons: ['joint_friendlier'] }));
    return e;
  }

  test('the subjects are valid entries whose setups are the same length (V1, V3)', async () => {
    assert.equal(bracingSubject(true).note.setup.length, bracingSubject(false).note.setup.length, 'test setup');
    for (const braced of [true, false]) {
      const entry = bracingSubject(braced);
      const result = await run({ written: writeDb({ entries: [entry, ...swapTargets(LONGEST_BUILTIN_TITLE)] }), checks: ['V1', 'V3'] });
      expectNoError(result, ['V1', 'V3'], entry.id);
    }
  });

  test('a setup that braces the trunk fails at a shorter swap title than the same setup without bracing', async () => {
    const braced = bracingSubject(true);
    if (await renderPending(braced)) return;
    const length = await failingTitleLength(braced);
    const steady = bracingSubject(false);
    expectNoError(await v8With(steady, length), ['V8'], steady.id);
    assert.ok((await failingTitleLength(steady)) > length, `the twin without bracing fits a longer title than ${length}`);
  });
});
