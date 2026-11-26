import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contentHash } from '../util/canonical.mjs';
import { EngineError, fail } from '../util/errors.mjs';
import { readJson } from '../util/fsx.mjs';
import { validateJson } from '../util/json-schema.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCHEMA_DIR = path.join(REPO_ROOT, 'schemas');
const TAXONOMY_FILE = ['data', 'taxonomy.json'];
const EXERCISES_DIR = ['data', 'exercises'];
const MANIFEST_NAME = 'manifest.json';
const SLICE_NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
// Hevy's MuscleGroup and EquipmentCategory enums, PLATFORM-FACTS H-EX-3 and H-EX-4; T1 pins the taxonomy's copies to them.
const HEVY_MUSCLE_GROUPS = [
  'abdominals',
  'shoulders',
  'biceps',
  'triceps',
  'forearms',
  'quadriceps',
  'hamstrings',
  'calves',
  'glutes',
  'abductors',
  'adductors',
  'lats',
  'upper_back',
  'traps',
  'lower_back',
  'chest',
  'cardio',
  'neck',
  'full_body',
  'other',
];
const HEVY_EQUIPMENT = ['none', 'barbell', 'dumbbell', 'kettlebell', 'machine', 'plate', 'resistance_band', 'suspension', 'other'];
const NON_ANATOMICAL_GROUPS = ['cardio', 'full_body', 'other'];
const HEVY_ANATOMICAL_GROUPS = HEVY_MUSCLE_GROUPS.filter((group) => !NON_ANATOMICAL_GROUPS.includes(group));
const FALLBACK_MARKERS = ['@unattributed', '@excluded'];
const SLOT_SIDES = { upper_push: 'push', upper_pull: 'pull', knee_dominant: 'knee', hip_dominant: 'hip' };
const ID_LISTS = [
  'muscles',
  'emphasisTags',
  'buckets',
  'patterns',
  'equipmentClasses',
  'items',
  'loadClasses',
  'movementTags',
  'neglectedGroups',
];
const UNLOADED_TYPES = new Set(['reps_only', 'duration']);
const ISOLATION_KINDS = new Set(['isolation', 'trunk']);
const MAX_DETAIL_PROBLEMS = 50;
const COMMERCIAL_GYM = 'commercial_gym';
const DIP_BELT = 'dip_belt';
/** DESIGN.md 4.16 `addedLoadKit`: the items an added load can be made of, in the order they are preferred. */
const ADDED_LOAD_KITS = [['weight_plates', 'plates'], ['dumbbells', 'dumbbells'], ['kettlebells', 'kettlebells']];

const schemaCache = new Map();
const EMPTY_INDEX = indexTaxonomy({});

/**
 * @typedef {object} Problem one finding of the §5 validation script
 * @property {string} check `V1` to `V12`
 * @property {string} code stable code of the finding
 * @property {string} message plain-language message naming the entry, slice or file
 * @property {string} [entryId]
 * @property {string} [slice]
 * @property {string} [file] repository-relative file
 * @property {string} [path] JSON path of the failing value
 * @property {object} [details]
 */

/**
 * @typedef {object} Database
 * @property {string | null} version the manifest's `databaseVersion`
 * @property {string} hash `contentHash` of the loaded entries sorted by id (DESIGN.md 6a)
 * @property {string | null} taxonomyVersion the manifest's `taxonomyVersion`
 * @property {Map<string, object>} entries entry id -> entry, in id order
 * @property {Map<string, string>} byTemplate Hevy template id -> entry id, over resolved entries (the smaller id keeps
 *   a template two entries share; V3 and V7 report the clash)
 * @property {string[]} slices the manifest's slice list, in load order
 * @property {string[]} pending listed slices whose file does not exist yet (only with `allowPending`)
 * @property {object} manifest the manifest as read
 * @property {Map<string, string>} sliceOf entry id -> the slice file it was read from
 * @property {Record<string, {keys: string[], schemaVersion: any, slice: any, patterns: any, entryIds: string[]}>}
 *   sliceData the slice-level fields of every slice read, for V1
 * @property {string[]} files the names in `data/exercises/`, for V1's stray-file check
 */

/**
 * Loads `data/taxonomy.json` and runs the taxonomy self-check [TAX T1], schema included.
 * @param {{root?: string}} paths state paths; `root` locates the data folder (the repository by default)
 * @returns {object} the taxonomy's fields plus `muscle(id)`, `pattern(id)` and `item(id)` lookups (null when unknown)
 * @throws {EngineError} TAXONOMY_INVALID (unreadable, not JSON, or failing T1; `details.problems` lists the findings)
 */
export function loadTaxonomy(paths) {
  const file = path.join(rootOf(paths), ...TAXONOMY_FILE);
  const raw = readDataJson(file, 'TAXONOMY_INVALID', { file: 'data/taxonomy.json' });
  const problems = checkTaxonomy(raw);
  if (problems.length > 0) {
    fail('TAXONOMY_INVALID', `data/taxonomy.json fails its self-check: ${problems[0].message}${andMore(problems)}`, {
      file: 'data/taxonomy.json',
      count: problems.length,
      problems: problems.slice(0, MAX_DETAIL_PROBLEMS),
    });
  }
  return indexedTaxonomy(raw);
}

/**
 * The taxonomy self-check [TAX T1] (db-validate V2): `schemas/taxonomy.schema.json`, then the rules between lists,
 * including the copies of Hevy's MuscleGroup and EquipmentCategory enums (PLATFORM-FACTS H-EX-3, H-EX-4), which must
 * hold exactly Hevy's 20 and 9 values. The list rules run only on a taxonomy whose structure passes the schema.
 * @param {any} taxonomy the taxonomy file's content (or a loaded taxonomy)
 * @returns {Problem[]} empty when the taxonomy passes
 */
export function checkTaxonomy(taxonomy) {
  const out = [];
  const add = (code, message) => out.push(makeProblem('V2', code, message, { file: 'data/taxonomy.json' }));
  for (const error of validateJson(loadSchema('taxonomy'), plainTaxonomy(taxonomy), { rootPath: 'taxonomy' })) {
    out.push(makeProblem('V2', 'TAXONOMY_SCHEMA', `${error.path} ${error.message}.`, { file: 'data/taxonomy.json', path: error.path }));
  }
  if (out.length > 0) return out;
  checkIds(taxonomy, add);
  checkHevyGroups(taxonomy, add);
  checkRegions(taxonomy, add);
  checkMuscleReferences(taxonomy, add);
  checkPatterns(taxonomy, add);
  checkEquipment(taxonomy, add);
  return out;
}

/**
 * Loads the manifest and every listed slice of `data/exercises/` and indexes the entries. A runtime load also verifies
 * the database (DESIGN.md 4.16 "Throws"): the manifest passes `manifest.schema.json`, every entry passes
 * `exercise.schema.json`, and the manifest's `contentHash` is the hash of the loaded entries, so the content is the
 * release that db-validate passed (V12). db-validate loads with `verify: false` and reports these problems as V1 and
 * V12 instead; the other content checks (references, coverage, notes, sources) are `validateDatabase`'s alone.
 * @param {{root?: string}} paths state paths; `root` locates the data folder (the repository by default)
 * @param {object} taxonomy the loaded taxonomy (kept in the signature of DESIGN.md 4.16; loading reads no taxonomy field)
 * @param {{allowPending?: boolean, verify?: boolean}} [opts] `allowPending` (db-validate `--checks`): a listed slice
 *   whose file does not exist yet goes to `pending` instead of failing the load; `verify` (default: true unless
 *   `allowPending`): run the schema and content-hash checks above and throw when they fail
 * @returns {Database}
 * @throws {EngineError} DB_INVALID: an unreadable or non-JSON manifest or slice, a manifest without a valid `slices`
 *   list, a slice without an `entries` list, an entry without an id, an id used twice, or a missing slice without
 *   `allowPending`; with `verify`, a manifest or entry that fails its schema or a `contentHash` that is not the hash
 *   of the entries (`details.problems` lists the findings as V1 and V12 problems)
 */
export function loadDatabase(paths, taxonomy, opts = {}) {
  const allowPending = opts?.allowPending === true;
  const verify = typeof opts?.verify === 'boolean' ? opts.verify : !allowPending;
  const dir = path.join(rootOf(paths), ...EXERCISES_DIR);
  const manifest = readDataJson(path.join(dir, MANIFEST_NAME), 'DB_INVALID', { file: `data/exercises/${MANIFEST_NAME}` });
  if (!isObject(manifest) || !Array.isArray(manifest.slices) || !manifest.slices.every((s) => typeof s === 'string' && SLICE_NAME.test(s))) {
    fail('DB_INVALID', 'data/exercises/manifest.json has no valid "slices" list of lowercase kebab-case slice names.', {
      file: 'data/exercises/manifest.json',
    });
  }
  const slices = [...new Set(manifest.slices)];
  const pending = [];
  const sliceData = {};
  const sliceOf = new Map();
  const loaded = [];
  for (const slice of slices) {
    const rel = `data/exercises/${slice}.json`;
    const file = path.join(dir, `${slice}.json`);
    if (!fs.existsSync(file)) {
      if (allowPending) {
        pending.push(slice);
        continue;
      }
      fail('DB_INVALID', `The manifest lists the slice ${slice}, but ${rel} does not exist.`, { file: rel, slice });
    }
    const data = readDataJson(file, 'DB_INVALID', { file: rel, slice });
    if (!isObject(data) || !Array.isArray(data.entries)) {
      fail('DB_INVALID', `${rel} must be an object with an "entries" list.`, { file: rel, slice });
    }
    data.entries.forEach((entry, index) => {
      if (!isObject(entry) || typeof entry.id !== 'string' || entry.id === '') {
        fail('DB_INVALID', `Entry ${index} of ${rel} has no id.`, { file: rel, slice, index });
      }
      if (sliceOf.has(entry.id)) {
        const first = sliceOf.get(entry.id);
        const where = first === slice ? `twice in ${rel}` : `in data/exercises/${first}.json and ${rel}`;
        fail('DB_INVALID', `The entry id ${entry.id} is used ${where}; every entry id must be unique.`, {
          entryId: entry.id,
          slices: [first, slice],
        });
      }
      sliceOf.set(entry.id, slice);
      loaded.push(entry);
    });
    sliceData[slice] = {
      keys: Object.keys(data),
      schemaVersion: data.schemaVersion,
      slice: data.slice,
      patterns: data.patterns,
      entryIds: data.entries.map((entry) => entry.id),
    };
  }
  const sorted = loaded.sort(byId);
  const hash = contentHash(sorted);
  if (verify) {
    const problems = integrityProblems(manifest, sorted, hash);
    if (problems.length > 0) {
      fail('DB_INVALID', `The exercise database in data/exercises/ fails its load check: ${problems[0].message}${andMore(problems)}`, {
        count: problems.length,
        problems: problems.slice(0, MAX_DETAIL_PROBLEMS),
      });
    }
  }
  const byTemplate = new Map();
  for (const entry of sorted) {
    const templateId = resolvedTemplateId(entry);
    if (templateId !== null && !byTemplate.has(templateId)) byTemplate.set(templateId, entry.id);
  }
  return {
    version: typeof manifest.databaseVersion === 'string' ? manifest.databaseVersion : null,
    hash,
    taxonomyVersion: typeof manifest.taxonomyVersion === 'string' ? manifest.taxonomyVersion : null,
    entries: new Map(sorted.map((entry) => [entry.id, entry])),
    byTemplate,
    slices,
    pending,
    manifest,
    sliceOf,
    sliceData,
    files: listNames(dir),
  };
}

/**
 * Reads one of the repository's JSON schemas (`schemas/<name>.schema.json`), found from this file, never from the
 * working directory.
 * @param {string} name for example `exercise`
 * @returns {object}
 */
export function loadSchema(name) {
  if (!schemaCache.has(name)) schemaCache.set(name, readJson(path.join(SCHEMA_DIR, `${name}.schema.json`)));
  return schemaCache.get(name);
}

/**
 * Lookup tables over a taxonomy (loaded or raw), built afresh on every call so a changed taxonomy is never read
 * through a stale index.
 * @param {any} taxonomy
 */
export function indexTaxonomy(taxonomy) {
  const t = isObject(taxonomy) ? taxonomy : {};
  const hevy = isObject(t.hevy) ? t.hevy : {};
  return {
    taxonomy: t,
    muscles: byIdMap(t.muscles),
    patterns: byIdMap(t.patterns),
    items: byIdMap(t.items),
    classes: byIdMap(t.equipmentClasses),
    loadClasses: byIdMap(t.loadClasses),
    movementTags: byIdMap(t.movementTags),
    emphasisTags: byIdMap(t.emphasisTags),
    jointRegions: Array.isArray(t.jointRegions) ? t.jointRegions : [],
    liftFamilies: isObject(t.liftFamilies) ? t.liftFamilies : {},
    plannableTypes: new Set(Array.isArray(hevy.plannableTypes) ? hevy.plannableTypes : []),
    typeAliases: isObject(hevy.typeAliases) ? hevy.typeAliases : {},
    muscleGroups: new Set(Array.isArray(hevy.muscleGroups) ? hevy.muscleGroups : []),
    hevyEquipment: new Set(Array.isArray(hevy.equipment) ? hevy.equipment : []),
    archivedBuiltins: new Set(Array.isArray(hevy.archivedBuiltins) ? hevy.archivedBuiltins : []),
    kits: isObject(t.kits) ? t.kits : {},
    coverage: isObject(t.coverage) ? t.coverage : {},
  };
}

/**
 * The entries of a database (a loaded `Database`, or a hand-built one whose `entries` is a Map or an array), sorted
 * by id.
 * @param {any} db
 * @returns {object[]}
 */
export function entryList(db) {
  const source = db?.entries instanceof Map ? [...db.entries.values()] : Array.isArray(db?.entries) ? [...db.entries] : [];
  return source.filter((entry) => isObject(entry) && typeof entry.id === 'string').sort(byId);
}

/**
 * [TAX T6] `loadClassFor`: the read-side type first, then the stated load class, then the class default.
 * @param {object} entry
 * @param {ReturnType<typeof indexTaxonomy>} ix
 * @returns {string | null} null when nothing decides it (an `other` entry without a stated load class)
 */
export function loadClassFor(entry, ix) {
  const type = entry?.hevy?.type;
  if (UNLOADED_TYPES.has(type)) return 'none';
  if (type === 'bodyweight_weighted') return 'added_load';
  if (type === 'bodyweight_assisted') return 'assistance';
  const stated = entry?.equipment?.loadClass;
  if (typeof stated === 'string') return stated;
  return ix.classes.get(entry?.equipment?.class)?.defaultLoadClass ?? null;
}

/**
 * The rep class of DESIGN.md 6a: `smallIsolation` (isolation or trunk pattern, every primary of volume tier small),
 * `isolation` (any other isolation or trunk entry) or `compound` (compound and carry patterns).
 * @param {object} entry
 * @param {ReturnType<typeof indexTaxonomy>} ix
 * @returns {'compound' | 'isolation' | 'smallIsolation' | null} null when the pattern is unknown
 */
export function repClassOf(entry, ix) {
  const pattern = ix.patterns.get(entry?.movementPattern);
  if (pattern === undefined) return null;
  if (!ISOLATION_KINDS.has(pattern.kind)) return 'compound';
  const primary = Array.isArray(entry?.muscles?.primary) ? entry.muscles.primary : [];
  const allSmall = primary.length > 0 && primary.every((id) => ix.muscles.get(id)?.volumeTier === 'small');
  return allSmall ? 'smallIsolation' : 'isolation';
}

/**
 * A create-side template type name in its read-side form (D-015), through the taxonomy's `hevy.typeAliases`.
 * @param {string} type
 * @param {ReturnType<typeof indexTaxonomy>} ix
 * @returns {string}
 */
export function normType(type, ix) {
  return typeof type === 'string' && Object.hasOwn(ix.typeAliases, type) ? ix.typeAliases[type] : type;
}

/**
 * Title normalisation for exact-title matching [TAX T3, T4]: NFC, outer whitespace trimmed, case kept.
 * @param {any} title
 * @returns {string | null}
 */
export function normTitle(title) {
  return typeof title === 'string' ? title.normalize('NFC').trim() : null;
}

/**
 * Closes a set of item ids under `implies` [TAX 2.3].
 * @param {Iterable<string>} items
 * @param {ReturnType<typeof indexTaxonomy>} ix
 * @returns {Set<string>}
 */
export function itemClosure(items, ix) {
  const out = new Set();
  const queue = [...(items ?? [])];
  while (queue.length > 0) {
    const id = queue.shift();
    if (out.has(id)) continue;
    out.add(id);
    for (const next of ix.items.get(id)?.implies ?? []) queue.push(next);
  }
  return out;
}

/**
 * [TAX T5] `available(e, inv)`: every clause of `equipment.requires` has an item in the inventory.
 * @param {object} entry
 * @param {Set<string>} inventory
 * @returns {boolean}
 */
export function isAvailable(entry, inventory) {
  const clauses = entry?.equipment?.requires;
  return (
    Array.isArray(clauses) &&
    clauses.length > 0 &&
    clauses.every((clause) => Array.isArray(clause) && clause.some((item) => inventory.has(item)))
  );
}

/**
 * [TAX T5] the user's inventory, the one definition the generator's pool, the strength input, assembly and
 * recalculation share (DESIGN.md 4.16): the always and household items, with the standard items and the confirmed
 * ones at a commercial gym or the listed items elsewhere, closed under `implies`, less the excluded items, which are
 * removed after the closure.
 * @param {object} profile the profile (its `equipment` block)
 * @param {ReturnType<typeof indexTaxonomy>} ix
 * @returns {Set<string>}
 * @throws {EngineError} INPUT_INVALID for an item id in `items`, `confirmed` or `exclude` that the taxonomy lacks (an
 *   unknown id would silently widen or narrow availability)
 */
export function inventoryOf(profile, ix) {
  const eq = isObject(profile?.equipment) ? profile.equipment : {};
  for (const list of ['items', 'confirmed', 'exclude']) {
    for (const id of listOf(eq[list])) {
      if (typeof id !== 'string' || !ix.items.has(id)) {
        fail('INPUT_INVALID', `The equipment ${list} name ${JSON.stringify(id)}, which is not an item of the taxonomy.`, { field: `equipment.${list}`, item: id ?? null });
      }
    }
  }
  const items = [...ix.items.values()];
  const start = items.filter((i) => i.status === 'always' || i.status === 'household').map((i) => i.id);
  const extra = eq.location === COMMERCIAL_GYM ? [...items.filter((i) => i.status === 'standard').map((i) => i.id), ...listOf(eq.confirmed)] : listOf(eq.items);
  const out = itemClosure([...start, ...extra].sort(byCodeUnits), ix);
  for (const id of listOf(eq.exclude)) out.delete(id);
  return out;
}

/**
 * What an added load is made of for this user (DESIGN.md 4.16, 4.7 `gridFor`, 8.1 change 125): the first of weight
 * plates, dumbbells and kettlebells that the inventory holds and the entry can carry, that is an item one of its
 * `equipment.requires` clauses lists, or any of the three when a clause lists a dip belt the inventory holds (a belt
 * carries a plate or a held bell); `bodyweight` when none is left.
 * @param {object} entry a database entry
 * @param {Set<string>} inventory the closed inventory of `inventoryOf`
 * @param {ReturnType<typeof indexTaxonomy>} [ix] gives the equipment class's default load class [TAX T6]; without it
 *   an entry that states no load class has `added_load` only through its read-side type (`bodyweight_weighted`)
 * @returns {'plates' | 'dumbbells' | 'kettlebells' | 'bodyweight' | null} null for an entry whose load class is not
 *   `added_load`
 */
export function addedLoadKit(entry, inventory, ix) {
  if (!(inventory instanceof Set)) throw new TypeError('addedLoadKit needs the inventory as a Set of item ids (inventoryOf).');
  if (loadClassFor(entry, ix ?? EMPTY_INDEX) !== 'added_load') return null;
  const listed = new Set(listOf(entry?.equipment?.requires).flatMap((clause) => listOf(clause)));
  const belt = listed.has(DIP_BELT) && inventory.has(DIP_BELT);
  const found = ADDED_LOAD_KITS.find(([item]) => inventory.has(item) && (belt || listed.has(item)));
  return found === undefined ? 'bodyweight' : found[1];
}

/**
 * Builds a Problem, leaving out fields that are not set.
 * @param {string} check
 * @param {string} code
 * @param {string} message
 * @param {{entryId?: string, slice?: string, file?: string, path?: string, details?: object}} [extra]
 * @returns {Problem}
 */
export function makeProblem(check, code, message, extra = {}) {
  const out = { check, code, message };
  for (const key of ['entryId', 'slice', 'file', 'path', 'details']) {
    if (extra[key] !== undefined && extra[key] !== null) out[key] = extra[key];
  }
  return out;
}

/**
 * The repository root, found from this file (the folder holding `data/` and `schemas/`).
 * @type {string}
 */
export const REPOSITORY_ROOT = REPO_ROOT;

function rootOf(paths) {
  return typeof paths?.root === 'string' && paths.root !== '' ? paths.root : REPO_ROOT;
}

function readDataJson(file, code, details) {
  try {
    return readJson(file);
  } catch (error) {
    if (error instanceof EngineError && (error.code === 'INPUT_NOT_FOUND' || error.code === 'INPUT_INVALID_JSON')) {
      fail(code, error.message, error.details);
    }
    if (!(error instanceof EngineError)) {
      fail(code, `The file ${details.file} cannot be read${typeof error?.code === 'string' ? ` (${error.code})` : ''}.`, details);
    }
    throw error;
  }
}

function listNames(dir) {
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
}

function indexedTaxonomy(raw) {
  const muscles = byIdMap(raw.muscles);
  const patterns = byIdMap(raw.patterns);
  const items = byIdMap(raw.items);
  return {
    ...raw,
    muscle: (id) => muscles.get(id) ?? null,
    pattern: (id) => patterns.get(id) ?? null,
    item: (id) => items.get(id) ?? null,
  };
}

function plainTaxonomy(taxonomy) {
  if (!isObject(taxonomy)) return taxonomy;
  return Object.fromEntries(Object.entries(taxonomy).filter(([, value]) => typeof value !== 'function'));
}

function checkIds(t, add) {
  for (const list of ID_LISTS) {
    const seen = new Set();
    for (const record of t[list]) {
      if (seen.has(record.id)) add('DUPLICATE_ID', `The taxonomy list ${list} has the id ${record.id} more than once.`);
      seen.add(record.id);
    }
  }
}

function checkHevyList(list, documented, field, enumName, fact, code, add) {
  for (const value of documented) {
    if (!list.includes(value)) add(code, `${field} lacks ${value}, one of Hevy's ${documented.length} ${enumName} values (PLATFORM-FACTS ${fact}).`);
  }
  for (const value of list) {
    if (!documented.includes(value)) add(code, `${field} lists ${value}, which is not one of Hevy's ${documented.length} ${enumName} values (PLATFORM-FACTS ${fact}).`);
  }
}

function checkHevyGroups(t, add) {
  checkHevyList(t.hevy.muscleGroups, HEVY_MUSCLE_GROUPS, 'hevy.muscleGroups', 'MuscleGroup', 'H-EX-3', 'HEVY_MUSCLE_GROUP_LIST', add);
  const groups = HEVY_MUSCLE_GROUPS;
  const anatomical = HEVY_ANATOMICAL_GROUPS;
  const muscleIds = new Set(t.muscles.map((m) => m.id));
  const bucketIds = new Set(t.buckets.map((b) => b.id));
  for (const muscle of t.muscles) {
    if (!anatomical.includes(muscle.hevyGroup)) {
      add('MUSCLE_HEVY_GROUP', `The muscle ${muscle.id} names the Hevy group ${muscle.hevyGroup}, which is not one of Hevy's ${anatomical.length} anatomical muscle groups.`);
    }
  }
  for (const group of anatomical) {
    if (!t.muscles.some((muscle) => muscle.hevyGroup === group)) {
      add('HEVY_GROUP_WITHOUT_MUSCLE', `Hevy's muscle group ${group} is the parent of no fine muscle.`);
    }
  }
  for (const bucket of t.buckets) {
    if (!anatomical.includes(bucket.hevyGroup)) {
      add('BUCKET_HEVY_GROUP', `The bucket ${bucket.id} names ${bucket.hevyGroup}, which is not one of Hevy's anatomical muscle groups.`);
    }
  }
  const fallback = t.hevy.fallback;
  for (const key of Object.keys(fallback)) {
    if (!groups.includes(key)) add('FALLBACK_UNKNOWN_GROUP', `The Hevy fallback map has a row for ${key}, which is not a Hevy muscle group.`);
  }
  for (const group of groups) {
    const listed = Object.hasOwn(fallback, group);
    const target = listed ? fallback[group] : group;
    const valid =
      FALLBACK_MARKERS.includes(target) ||
      (target.startsWith('@') && bucketIds.has(target.slice(1))) ||
      (muscleIds.has(target) && (listed || anatomical.includes(group)));
    if (valid) continue;
    if (listed) add('FALLBACK_TARGET', `The Hevy fallback row ${group} -> ${target} names no fine muscle, bucket, @unattributed or @excluded.`);
    else add('FALLBACK_MISSING', `The Hevy fallback map has no row for ${group}, and no fine muscle has that id.`);
  }
}

function checkRegions(t, add) {
  const muscleIds = new Set(t.muscles.map((m) => m.id));
  const bucketIds = new Set(t.buckets.map((b) => b.id));
  const listedIn = new Map();
  for (const [region, def] of Object.entries(t.regions)) {
    for (const id of def.muscles) {
      if (!muscleIds.has(id)) add('REGION_UNKNOWN_MUSCLE', `The region ${region} lists ${id}, which is not a fine muscle.`);
      else listedIn.set(id, [...(listedIn.get(id) ?? []), region]);
    }
    for (const id of def.buckets) {
      if (!bucketIds.has(id)) add('REGION_UNKNOWN_BUCKET', `The region ${region} lists the bucket ${id}, which does not exist.`);
    }
  }
  for (const muscle of t.muscles) {
    const regions = listedIn.get(muscle.id) ?? [];
    if (!Object.hasOwn(t.regions, muscle.region)) {
      add('MUSCLE_REGION', `The muscle ${muscle.id} names the region ${muscle.region}, which does not exist.`);
    }
    if (regions.length === 0) add('REGION_PARTITION', `No region lists the muscle ${muscle.id}; the regions must partition the muscles.`);
    else if (regions.length > 1) add('REGION_PARTITION', `The regions ${regions.join(' and ')} both list the muscle ${muscle.id}; the regions must partition the muscles.`);
    else if (regions[0] !== muscle.region) add('MUSCLE_REGION', `The muscle ${muscle.id} names the region ${muscle.region}, but the region ${regions[0]} lists it.`);
  }
}

function checkMuscleReferences(t, add) {
  const muscleIds = new Set(t.muscles.map((m) => m.id));
  const tagIds = new Set(t.emphasisTags.map((x) => x.id));
  const unknown = (where, id) => add('UNKNOWN_MUSCLE', `${where} names ${id}, which is not a fine muscle.`);
  for (const tag of t.emphasisTags) if (!muscleIds.has(tag.muscle)) unknown(`The emphasis tag ${tag.id}`, tag.muscle);
  for (const group of t.neglectedGroups) for (const id of group.muscles) if (!muscleIds.has(id)) unknown(`The neglected group ${group.id}`, id);
  for (const [name, list] of Object.entries(t.fullBodyRotation)) for (const id of list) if (!muscleIds.has(id)) unknown(`The rotation group ${name}`, id);
  const words = new Map();
  for (const alias of t.focusAliases) {
    const label = `The focus alias "${alias.words.join('", "')}"`;
    for (const id of alias.muscles) if (!muscleIds.has(id)) unknown(label, id);
    for (const id of alias.preferEmphasis) {
      if (!tagIds.has(id)) add('UNKNOWN_EMPHASIS_TAG', `${label} prefers ${id}, which is not an emphasis tag.`);
    }
    for (const word of alias.words) {
      if (words.has(word)) add('FOCUS_WORD_REPEATED', `The focus word "${word}" belongs to more than one focus alias.`);
      words.set(word, true);
    }
  }
}

function checkPatterns(t, add) {
  const muscleIds = new Set(t.muscles.map((m) => m.id));
  const patterns = byIdMap(t.patterns);
  for (const pattern of t.patterns) {
    if (pattern.slot !== null) {
      if (!Object.hasOwn(t.fullBodySlots, pattern.slot)) add('PATTERN_SLOT', `The pattern ${pattern.id} names the slot ${pattern.slot}, which does not exist.`);
      if (pattern.kind !== 'compound') add('PATTERN_SLOT', `The pattern ${pattern.id} is ${pattern.kind}; only compound patterns may fill a full-body slot.`);
    }
    for (const id of pattern.allowedPrimary) {
      if (!muscleIds.has(id)) add('UNKNOWN_MUSCLE', `The pattern ${pattern.id} allows ${id} as a primary, which is not a fine muscle.`);
    }
  }
  for (const [slot, list] of Object.entries(t.fullBodySlots)) {
    for (const id of list) {
      const pattern = patterns.get(id);
      if (pattern === undefined) {
        add('SLOT_UNKNOWN_PATTERN', `The full-body slot ${slot} lists ${id}, which is not a pattern.`);
        continue;
      }
      if (pattern.slot !== slot) add('SLOT_LIST', `The full-body slot ${slot} lists ${id}, whose slot is ${pattern.slot}.`);
      if (pattern.side !== SLOT_SIDES[slot]) add('SLOT_SIDE', `The full-body slot ${slot} lists ${id}, whose side is ${pattern.side}, not ${SLOT_SIDES[slot]}.`);
    }
    for (const pattern of t.patterns) {
      if (pattern.slot === slot && !list.includes(pattern.id)) add('SLOT_LIST', `The pattern ${pattern.id} names the slot ${slot}, which does not list it.`);
    }
  }
  for (const muscle of t.muscles) {
    if (!t.patterns.some((pattern) => pattern.allowedPrimary.includes(muscle.id))) {
      add('MUSCLE_NEVER_PRIMARY', `No pattern allows the muscle ${muscle.id} as a primary.`);
    }
  }
  for (const [family, id] of Object.entries(t.liftFamilies)) {
    if (!patterns.has(id)) add('FAMILY_PATTERN', `The lift family ${family} names ${id}, which is not a pattern.`);
  }
}

function checkEquipment(t, add) {
  checkHevyList(t.hevy.equipment, HEVY_EQUIPMENT, 'hevy.equipment', 'EquipmentCategory', 'H-EX-4', 'HEVY_EQUIPMENT_LIST', add);
  const equipment = HEVY_EQUIPMENT;
  const loadClassIds = new Set(t.loadClasses.map((c) => c.id));
  const items = byIdMap(t.items);
  for (const cls of t.equipmentClasses) {
    if (!equipment.includes(cls.hevyDefault)) add('CLASS_HEVY_EQUIPMENT', `The class ${cls.id} has the Hevy default ${cls.hevyDefault}, which is not a Hevy equipment value.`);
    for (const value of cls.hevyAccepted) {
      if (!equipment.includes(value)) add('CLASS_HEVY_EQUIPMENT', `The class ${cls.id} accepts ${value}, which is not a Hevy equipment value.`);
    }
    if (cls.defaultLoadClass === null && cls.id !== 'other') {
      add('CLASS_LOAD_CLASS', `The class ${cls.id} has no default load class; only the other class may leave it null.`);
    }
    if (cls.defaultLoadClass !== null && !loadClassIds.has(cls.defaultLoadClass)) {
      add('CLASS_LOAD_CLASS', `The class ${cls.id} has the default load class ${cls.defaultLoadClass}, which does not exist.`);
    }
  }
  for (const item of t.items) {
    for (const id of item.implies) if (!items.has(id)) add('UNKNOWN_ITEM', `The item ${item.id} implies ${id}, which is not an item.`);
  }
  for (const cycle of impliesCycles(t.items, items)) add('IMPLIES_CYCLE', `The items imply each other in a cycle: ${cycle.join(' -> ')}.`);
  for (const [kit, list] of Object.entries(t.kits)) {
    for (const id of list) if (!items.has(id)) add('UNKNOWN_ITEM', `The kit ${kit} names ${id}, which is not an item.`);
  }
  for (const [preset, def] of Object.entries(t.presets)) {
    for (const id of def.menu ?? []) if (!items.has(id)) add('UNKNOWN_ITEM', `The preset ${preset} offers ${id}, which is not an item.`);
  }
  for (const [value, item] of Object.entries(t.hevy.equipmentToItem)) {
    if (!equipment.includes(value)) add('EQUIPMENT_MAP', `The equipment pre-fill maps ${value}, which is not a Hevy equipment value.`);
    if (item !== null && item !== '@machine' && !items.has(item)) add('EQUIPMENT_MAP', `The equipment pre-fill maps ${value} to ${item}, which is not an item.`);
  }
  const classIds = new Set(t.equipmentClasses.map((c) => c.id));
  for (const id of t.coverage.briefClasses) {
    if (!classIds.has(id)) add('COVERAGE_CLASS', `The coverage rule names the class ${id}, which does not exist.`);
  }
}

function impliesCycles(list, items) {
  const state = new Map();
  const cycles = [];
  const visit = (id, trail) => {
    state.set(id, 'open');
    for (const next of items.get(id)?.implies ?? []) {
      if (!items.has(next)) continue;
      if (state.get(next) === 'open') cycles.push([...trail.slice(trail.indexOf(next)), next]);
      else if (!state.has(next)) visit(next, [...trail, next]);
    }
    state.set(id, 'done');
  };
  for (const item of list) if (!state.has(item.id)) visit(item.id, [item.id]);
  return cycles;
}

function integrityProblems(manifest, entries, hash) {
  const out = [];
  const manifestFile = 'data/exercises/manifest.json';
  for (const error of validateJson(loadSchema('manifest'), manifest, { rootPath: 'manifest' })) {
    out.push(makeProblem('V1', 'MANIFEST_SCHEMA', `${manifestFile}: ${error.path} ${error.message}.`, { file: manifestFile, path: error.path }));
  }
  const schema = loadSchema('exercise');
  for (const entry of entries) {
    for (const error of validateJson(schema, entry, { rootPath: entry.id })) {
      out.push(makeProblem('V1', 'ENTRY_SCHEMA', `${error.path} ${error.message}.`, { entryId: entry.id, path: error.path }));
    }
  }
  if (manifest.contentHash !== hash) {
    out.push(
      makeProblem(
        'V12',
        'RELEASE_HASH',
        `The manifest's contentHash ${String(manifest.contentHash)} is not the hash of the loaded entries (${hash}); the entries changed after the release was recorded.`,
        { file: manifestFile, details: { manifest: manifest.contentHash ?? null, loaded: hash } },
      ),
    );
  }
  return out;
}

function resolvedTemplateId(entry) {
  const hevy = entry?.hevy;
  return isObject(hevy) && hevy.status === 'resolved' && typeof hevy.templateId === 'string' && hevy.templateId !== ''
    ? hevy.templateId
    : null;
}

function byIdMap(list) {
  return new Map((Array.isArray(list) ? list : []).filter((x) => isObject(x) && typeof x.id === 'string').map((x) => [x.id, x]));
}

function byId(a, b) {
  return byCodeUnits(a.id, b.id);
}

function byCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function andMore(problems) {
  return problems.length > 1 ? ` (and ${problems.length - 1} more)` : '';
}
