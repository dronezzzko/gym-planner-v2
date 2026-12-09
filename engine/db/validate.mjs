import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contentHash } from '../util/canonical.mjs';
import { EngineError, fail } from '../util/errors.mjs';
import { readJson } from '../util/fsx.mjs';
import { validateJson } from '../util/json-schema.mjs';
import { coverageReport } from './coverage.mjs';
import {
  REPOSITORY_ROOT,
  addedLoadKit,
  checkTaxonomy,
  entryList,
  indexTaxonomy,
  isAvailable,
  itemClosure,
  loadClassFor,
  loadDatabase,
  loadSchema,
  loadTaxonomy,
  makeProblem,
  normTitle,
  repClassOf,
} from './load.mjs';
import { mappingCheck } from './mapping-check.mjs';

/** The checks of DESIGN.md 6a, in order. */
export const DB_CHECKS = Object.freeze(['V1', 'V2', 'V3', 'V4', 'V5', 'V6', 'V7', 'V8', 'V9', 'V10', 'V11', 'V12']);

const SIZE_MIN = 150;
const SIZE_MAX = 250;
const NOTE_SETUP_MAX = 38;
const NOTE_CUE_MAX = 28;
const CAUTION_NOTE_MAX = 36;
// DESIGN.md 10.1 (D-054; review finding P3-05): the parts of a note a caution may replace, and the fewest cues a HOW
// line ever shows (R-08-011: "HOW: <setup>. <2-3 cues>.").
const NOTE_REPLACES_SETUP = 'setup';
const NOTE_REPLACES_CUE = /^cue([1-9][0-9]*)$/;
const HOW_MIN_CUES = 2;
// DESIGN.md 10.1 (D-054; review finding P3-12): wording in a caution's noteText that sets the load, the reps or the
// sets, which are the prescription's (the set rows in Hevy, the DO line, an overlay's " Lighter this week.").
const LOAD_WORDING = [
  /\b(?:light|lighter|lightest|heavy|heavier|heaviest)\b/i,
  /\b(?:less|more|reduce|cut|drop|moderate|half|halve)\s+(?:the\s+)?(?:added\s+)?(?:load|weight|stack|plates?|resistance)\b/i,
  /\badd\s+(?:the\s+)?(?:load|weight|plates?)\b/i,
  /\bsmall(?:er)?\s+jumps\b/i,
  /\b(?:fewer|more|less|cut(?:\s+the)?)\s+(?:reps|sets)\b/i,
  /\b(?:more|less)\s+assistance\b/i,
  /\b(?:thicker|thinner|stronger|weaker)\s+band\b/i,
];
// The clause marks of a noteText, and the condition that makes load wording advice the set rows never contradict.
const CLAUSE_MARKS = /[,;:.!?]/;
const CONDITION = /\bif\b/i;
// DESIGN.md 6a V8 (Stage 6 P8-F04): a support that a low-risk failure rating rests on, as failure.note or
// coaching.setup names it: a hand on, braced on or holding on to a wall, rail, chair, bench, box or frame ("keep a hand
// on the wall", "hold on to a rail or wall", "holding the frame"), with "or" naming alternatives; and safety stops,
// safeties or pins that are set before the set ("with the stops set"). The note the lifter reads beside "last set to
// failure" must name one of the alternatives in a part every compaction level keeps. A device that ends every set the
// same way (a Smith bar's hooks, a seated calf raise's safety lever) is not one: it is how each set on that machine ends,
// failed or not.
const SUPPORT_NOUN = '(wall|rail|chair|bench|box|frame)';
const SUPPORT_PHRASE = new RegExp(
  `\\b(?:hands?\\s+(?:braced\\s+)?on|hold(?:ing)?\\s+on\\s+to|hold(?:ing)?)\\s+(?:a|an|the)\\s+(?:[a-z-]+\\s+)?${SUPPORT_NOUN}(?:\\s+or\\s+(?:a\\s+|an\\s+|the\\s+)?(?:[a-z-]+\\s+)?${SUPPORT_NOUN})?\\b`,
  'gi',
);
const SAFETY_STOPS = /\b(?:safeties|(?:the|safety)\s+(?:stops|pins))\b[^.;]*?\bset\b|\bset\s+the\s+(?:safeties|(?:safety\s+)?(?:stops|pins))\b/i;
const SAFETY_STOPS_WORDS = ['safeties', 'stops', 'pins'];
const WORST_CASE_SETS = 5;
const NOTE_LABELS = ['DO', 'HOW', 'PROGRESS', 'SWAP'];
const SAFETY_LABEL = 'STOP';
const SKILL_RANK = { low: 0, moderate: 1, high: 2 };
const STABILITY_RANK = { low: 0, medium: 1, high: 2 };
const GOALS = ['hypertrophy', 'strength'];
const UNITS = ['kg', 'lb'];
const TYPE_LOAD_CLASS = { reps_only: 'none', duration: 'none', bodyweight_weighted: 'added_load', bodyweight_assisted: 'assistance' };
const BODYWEIGHT_FRACTION_TYPES = new Set(['bodyweight_weighted', 'bodyweight_assisted', 'reps_only']);
const WEIGHT_TYPES = new Set(['weight_reps', 'weight_duration', 'short_distance_weight']);
const DURATION_CAP_TYPES = new Set(['duration', 'weight_duration']);
const NO_LOAD_CLASSES = new Set(['band', 'suspension']);
const REVIEW_CHECKS = ['muscles', 'equipment'];
const SLICE_KEYS = ['schemaVersion', 'slice', 'patterns', 'entries'];
const STATUSES = ['active', 'retired'];
const SKILLS = Object.keys(SKILL_RANK);
const EXPERTS = ['Eric Helms', 'Layne Norton', 'Jeff Nippard', 'Jeff Cavaliere'];
const CLAIM_STATUSES = ['verified', 'unverified', 'refuted'];
const CONFIDENCES = ['high', 'moderate', 'low'];
// data/evidence/README.md, "Source types" and "access".
const REGISTRY_TYPES = [
  'meta-analysis',
  'systematic-review',
  'scoping-review',
  'position-stand',
  'guideline',
  'consensus',
  'rct',
  'controlled-trial',
  'cohort',
  'cross-sectional',
  'acute-study',
  'emg-study',
  'mechanistic',
  'qualitative-study',
  'narrative-review',
  'expert-article',
  'expert-video',
  'expert-podcast',
  'other',
];
const REGISTRY_ACCESS = ['full-text', 'abstract-only', 'page-text', 'video-description'];
const MAX_QUOTE_WORDS = 25;
const SOURCE_ID = /^SRC-[a-z][a-z0-9]*(-[a-z0-9]+)*-[0-9]{4}(-[a-z0-9]+)*$/;
const CLAIM_NUMBER = /^#[1-9][0-9]*$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const WEB_URL = /^https?:\/\/\S+$/;
const STEP_TOLERANCE = 1e-9;
const V3_RULE_KEYS = [
  'progression.repsCap',
  'loadReps.maxReps',
  'loadReps.smallIsolationMaxReps',
  'loadReps.strengthReps',
  'effort.rirCap',
  'rest.grid',
  'startingLoad.defaultGrids',
];
const V8_TEXT_RULE_KEYS = ['notes.forbiddenChars', 'notes.markupMarkers'];
const V8_RENDER_RULE_KEYS = [
  'notes.exerciseBudgetChars',
  'startingLoad.defaultGrids',
  'rx.topBackoff',
  'progression.durationStepSec',
  'progression.carry',
  'effort.injuryExtraRir',
];
const CARRY_TYPES = new Set(['short_distance_weight', 'weight_duration']);
const REP_METHODS = new Set(['linear', 'double', 'top_backoff']);
// DESIGN.md 6a `coaching.defaults` (scan finding "unfinished"): the Hevy types prescribed without reps, a hold or a
// carry, whose default prescription takes no rep range; the generator and recalculation never read one for them.
const NO_REP_TYPES = new Set(['duration', 'weight_duration', 'short_distance_weight']);
// DESIGN.md 6a `proxies` (D-028, D-087): where a proxy's ratio comes from, and the default when it is not stated.
const PROVENANCE_DEFAULT = { variant: 'definition', related: 'sourced' };
const PROVENANCE_BY_KIND = { variant: ['definition'], related: ['sourced', 'estimate'] };
// D-087: the equipment classes whose numbers are stack or lever numbers, comparable only on one station.
const STATION_CLASSES = new Set(['machine', 'cable']);
const RATIO_PRODUCT_TOLERANCE = 1e-9;
// BRIEF §3 "use each expert for what they are strongest at" (R-03-013, R-03-018; DESIGN.md 6a V5): Nippard is the
// source for tier rankings and technique standards, so a caution attributed to him cites a technique claim (one the
// registry applies to db.cues_rom); Cavaliere's lens is the physical therapist's (joint-friendly variations, form cues,
// shoulder and hip accessory work), so a tier attributed to him rates a shoulder or hip accessory, an isolation
// pattern that moves the shoulder or the hip.
const NIPPARD = 'Jeff Nippard';
const CAVALIERE = 'Jeff Cavaliere';
const NIPPARD_CAUTION_TAG = 'db.cues_rom';
const CAVALIERE_TIER_PATTERNS = new Set([
  'shoulder_abduction',
  'shoulder_flexion',
  'shoulder_horizontal_abduction',
  'shoulder_horizontal_adduction',
  'shoulder_extension',
  'hip_abduction_adduction',
  'hip_extension_isolation',
]);
const RULES_FILE = ['data', 'rules.json'];
const REGISTRY_FILE = ['data', 'evidence', 'registry.json'];
const NOTES_FILE = ['data', 'notes', 'en.json'];

// V8 and V10 need modules of later packages (S4-12, S4-08). They are imported here, guarded, so this module loads
// before they land; while one is absent its check reports `pending`, which fails a full run.
const NOTES_MODULE = await optionalModule('../notes/render.mjs', 'engine/notes/render.mjs', 'S4-12', ['renderExerciseNote']);
const RULES_MODULE = await optionalModule('../rules/load.mjs', 'engine/rules/load.mjs', 'S4-08', ['loadRules', 'checkRuleSources']);

/**
 * @typedef {import('./load.mjs').Problem} Problem
 * @typedef {object} DbReport
 * @property {boolean} pass a full run: every check ran, nothing failed and nothing is pending; a `checks` run: nothing
 *   failed (pending items are allowed, so a slice author can work before other slices exist)
 * @property {boolean} release true only for a full run that passes; a `checks` run never passes a release
 * @property {Problem[]} errors
 * @property {Problem[]} warnings
 * @property {Problem[]} pending what could not be decided yet: a slice not written, a swap target that may lie in one,
 *   a later package's module, the rules file or the English phrasebook not there yet
 * @property {import('./coverage.mjs').CoverageReport | null} coverage V6's report (null when V6 did not run)
 * @property {import('./mapping-check.mjs').MappingReport | null} mapping V7's report (null when V7 did not run)
 * @property {object} counts entry and slice counts
 * @property {string[]} ran the checks run, in order
 * @property {Record<string, 'pass' | 'fail' | 'pending'>} status per check run
 */

/**
 * The §5 validation script's checks V1 to V12 (DESIGN.md 6a) on loaded inputs.
 * @param {object} x
 * @param {object} x.db the Database of `loadDatabase` (a hand-built one with `entries` as a Map or array also works,
 *   but without the slice data and file list of `loadDatabase` V1 cannot check the slices and fails)
 * @param {object} [x.manifest] the manifest (default `db.manifest`)
 * @param {object} x.taxonomy the taxonomy (loaded or raw)
 * @param {object | null} x.rules the Rules object of `loadRules`, or null while the rules file does not exist (the
 *   checks that need it are then pending); the rules file's content also gives V3 and V8 their values, but V10 then
 *   fails while `engine/rules/load.mjs` exists, since the loader's cross-key checks did not run on it
 * @param {object} [x.rulesRaw] the rules file's content beside a Rules object: V10's `checkRuleSources` needs it to
 *   compare the registry version the file names, which a Rules object does not carry, so V10 fails without it (a
 *   Rules object whose own fields are the file's content serves as its own)
 * @param {Error} [x.rulesError] the error `loadRules` threw, reported by V10; V3 and V8 then fail their rules-file
 *   parts instead of reading values from a file that does not load
 * @param {object} x.registry the evidence registry
 * @param {object | null} x.notesEn the English phrasebook `data/notes/en.json`, or null while it does not exist
 * @param {object} [x.catalog] the synced catalog: V7 runs in catalog mode
 * @param {object[] | object} [x.library] the web-library snapshot for catalog mode
 * @param {string[] | string} [x.checks] the checks to run (`['V1', 'V3']` or `'V1:V3'`); absent for a full run
 * @returns {DbReport}
 * @throws {EngineError} USAGE for an unknown check name
 */
export function validateDatabase(x) {
  if (x === null || typeof x !== 'object') throw new TypeError('validateDatabase needs {db, manifest, taxonomy, rules, registry, notesEn}');
  const requested = parseChecks(x.checks);
  const fullRun = requested === null;
  const ran = fullRun ? [...DB_CHECKS] : requested;
  const s = prepare(x);
  const report = { errors: [], warnings: [], pending: [] };
  const status = {};
  let coverage = null;
  let mapping = null;
  for (const check of ran) {
    const sink = sinkFor(check, s);
    try {
      const result = RUNNERS[check](s, sink);
      if (check === 'V6') coverage = result ?? null;
      if (check === 'V7') mapping = result ?? null;
    } catch (error) {
      sink.error('CHECK_CRASHED', `${check} could not run to the end: ${messageOf(error)}`);
    }
    report.errors.push(...sink.errors);
    report.warnings.push(...sink.warnings);
    report.pending.push(...sink.pending);
    status[check] = sink.errors.length > 0 ? 'fail' : sink.pending.length > 0 ? 'pending' : 'pass';
  }
  const pass = report.errors.length === 0 && (!fullRun || report.pending.length === 0);
  return {
    pass,
    release: fullRun && pass,
    errors: report.errors,
    warnings: report.warnings,
    pending: report.pending,
    coverage,
    mapping,
    counts: countsOf(s, mapping),
    ran,
    status,
  };
}

/**
 * The §5 validation script (`db-validate`) from the files: loads the taxonomy, the database (without the runtime load
 * check, whose problems V1 and V12 report; `allowPending` when `checks` is given), the rules file (through `engine/rules/load.mjs` once it exists), the evidence registry and the
 * English phrasebook, then runs `validateDatabase`. A file that cannot be loaded is reported as a failure of its check
 * (taxonomy V2, database V1, registry V11, rules V10) instead of being thrown.
 * @param {{root?: string}} paths state paths; `root` locates `data/` (the repository by default)
 * @param {{checks?: string[] | string, catalogFile?: string, libraryFile?: string, catalog?: object,
 *   library?: object[] | object}} [opts] `catalogFile` and `libraryFile` are absolute paths (the command resolves
 *   `--catalog` and `--library` with `resolveInput(..., {allowCache: true})`)
 * @returns {DbReport}
 * @throws {EngineError} USAGE for an unknown check name; INPUT_NOT_FOUND or INPUT_INVALID_JSON for a catalog or
 *   library file that cannot be read
 */
export function runDbValidate(paths, opts = {}) {
  const checks = parseChecks(opts?.checks);
  const root = typeof paths?.root === 'string' && paths.root !== '' ? paths.root : REPOSITORY_ROOT;
  const loadProblems = [];
  const taxonomy = loadTaxonomyForReport(paths, root, loadProblems);
  const db = taxonomy === null ? null : loadDatabaseForReport(paths, taxonomy, checks !== null, loadProblems);
  const registry = readOptional(path.join(root, ...REGISTRY_FILE), 'V11', loadProblems, true);
  const notesEn = readOptional(path.join(root, ...NOTES_FILE), 'V8', loadProblems, false);
  const { rules, rulesRaw, rulesError } = loadRulesForReport(paths, root);
  const catalog = opts?.catalog ?? (typeof opts?.catalogFile === 'string' ? readJson(opts.catalogFile) : undefined);
  const library = opts?.library ?? (typeof opts?.libraryFile === 'string' ? readJson(opts.libraryFile) : undefined);
  const report = validateDatabase({ db, taxonomy, rules, rulesRaw, rulesError, registry, notesEn, catalog, library, checks: checks ?? undefined });
  if (loadProblems.length === 0) return report;
  for (const problem of loadProblems) {
    report.status[problem.check] = 'fail';
    if (!report.ran.includes(problem.check)) report.ran = DB_CHECKS.filter((c) => c === problem.check || report.ran.includes(c));
  }
  return { ...report, pass: false, release: false, errors: [...loadProblems, ...report.errors] };
}

const RUNNERS = {
  V1: runV1,
  V2: runV2,
  V3: runV3,
  V4: runV4,
  V5: runV5,
  V6: runV6,
  V7: runV7,
  V8: runV8,
  V9: runV9,
  V10: runV10,
  V11: runV11,
  V12: runV12,
};

function prepare(x) {
  const taxonomy = isObject(x.taxonomy) ? x.taxonomy : null;
  const db = isObject(x.db) ? x.db : null;
  const entries = db === null ? [] : entryList(db);
  return {
    taxonomy,
    ix: taxonomy === null ? null : indexTaxonomy(taxonomy),
    taxonomyProblems: taxonomy === null ? null : checkTaxonomy(taxonomy),
    db,
    entries,
    byId: new Map(entries.map((entry) => [entry.id, entry])),
    sliceOf: db?.sliceOf instanceof Map ? db.sliceOf : new Map(),
    pendingSlices: Array.isArray(db?.pending) ? db.pending : [],
    manifest: isObject(x.manifest) ? x.manifest : isObject(db?.manifest) ? db.manifest : null,
    rules: rulesInput(x),
    registry: isObject(x.registry) ? x.registry : null,
    notesEn: isObject(x.notesEn) ? x.notesEn : null,
    catalog: x.catalog ?? null,
    library: x.library ?? null,
  };
}

function sinkFor(check, s) {
  const sink = { errors: [], warnings: [], pending: [] };
  const withSlice = (extra) => {
    const out = { ...extra };
    if (out.entryId !== undefined && out.slice === undefined && s.sliceOf.has(out.entryId)) out.slice = s.sliceOf.get(out.entryId);
    return out;
  };
  sink.error = (code, message, extra = {}) => sink.errors.push(makeProblem(check, code, message, withSlice(extra)));
  sink.warn = (code, message, extra = {}) => sink.warnings.push(makeProblem(check, code, message, withSlice(extra)));
  sink.pend = (code, message, extra = {}) => sink.pending.push(makeProblem(check, code, message, withSlice(extra)));
  sink.take = (problem, list) => {
    const slice = problem.slice ?? (problem.entryId === undefined ? undefined : s.sliceOf.get(problem.entryId));
    list.push(slice === undefined ? problem : { ...problem, slice });
  };
  return sink;
}

function needTaxonomy(s, sink) {
  if (s.taxonomy === null) {
    sink.error('INPUT_MISSING', 'No taxonomy was given, so this check cannot run.');
    return false;
  }
  if (s.taxonomyProblems.length > 0) {
    sink.error('TAXONOMY_UNUSABLE', 'The taxonomy fails its self-check (V2), so this check cannot run on it.');
    return false;
  }
  return true;
}

function needDb(s, sink) {
  if (s.db !== null) return true;
  sink.error('INPUT_MISSING', 'No database was given, or it did not load (see V1), so this check cannot run.');
  return false;
}

// ---------------------------------------------------------------------------------------------------------------
// V1: manifest and entry schemas, slice and pattern consistency, stray files, pending slices

function runV1(s, sink) {
  if (!needTaxonomy(s, sink) || !needDb(s, sink)) return;
  if (s.manifest === null) {
    sink.error('INPUT_MISSING', 'No manifest was given, so V1 cannot check it.');
  } else {
    for (const error of validateJson(loadSchema('manifest'), s.manifest, { rootPath: 'manifest' })) {
      sink.error('MANIFEST_SCHEMA', `data/exercises/manifest.json: ${error.path} ${error.message}.`, { file: 'data/exercises/manifest.json', path: error.path });
    }
    if (typeof s.manifest.taxonomyVersion === 'string' && s.manifest.taxonomyVersion !== s.taxonomy.taxonomyVersion) {
      sink.warn('TAXONOMY_VERSION', `The manifest was written against taxonomy ${s.manifest.taxonomyVersion}, but data/taxonomy.json is ${s.taxonomy.taxonomyVersion}.`);
    }
    if (s.registry !== null && typeof s.manifest.registryVersion === 'string' && s.manifest.registryVersion !== s.registry.registry_version) {
      sink.warn('REGISTRY_VERSION', `The manifest cites registry ${s.manifest.registryVersion}, but the registry is ${s.registry.registry_version}.`);
    }
  }
  for (const slice of s.pendingSlices) {
    sink.pend('SLICE_PENDING', `The slice ${slice} is listed in the manifest, but data/exercises/${slice}.json does not exist yet.`, { slice });
  }
  checkSliceFiles(s, sink);
  const schema = loadSchema('exercise');
  for (const entry of s.entries) {
    for (const error of validateJson(schema, entry, { rootPath: entry.id })) {
      sink.error('ENTRY_SCHEMA', `${error.path} ${error.message}.`, { entryId: entry.id, path: error.path });
    }
  }
}

function checkSliceFiles(s, sink) {
  const data = isObject(s.db.sliceData) ? s.db.sliceData : null;
  if (data === null) {
    sink.error('SLICE_DATA_MISSING', 'The database carries no slice data, so V1 cannot check the slice files, their patterns or stray files; give it the Database of loadDatabase.');
    return;
  }
  const listed = Array.isArray(s.db.slices) ? s.db.slices : [];
  const claimedBy = new Map();
  for (const slice of listed) {
    const info = data[slice];
    if (info === undefined) continue;
    const file = `data/exercises/${slice}.json`;
    const where = { slice, file };
    const extra = info.keys.filter((key) => !SLICE_KEYS.includes(key));
    const missing = SLICE_KEYS.filter((key) => !info.keys.includes(key));
    if (extra.length > 0) sink.error('SLICE_SHAPE', `${file} has fields a slice does not allow: ${extra.join(', ')}.`, where);
    if (missing.length > 0) sink.error('SLICE_SHAPE', `${file} lacks the slice fields ${missing.join(', ')}.`, where);
    if (info.schemaVersion !== 1) sink.error('SLICE_SHAPE', `${file} must have schemaVersion 1.`, where);
    if (info.slice !== slice) sink.error('SLICE_NAME', `${file} names itself ${JSON.stringify(info.slice)}; its "slice" must be ${slice}.`, where);
    const patterns = Array.isArray(info.patterns) ? info.patterns : [];
    if (!Array.isArray(info.patterns) || patterns.length === 0) sink.error('SLICE_PATTERNS', `${file} must list the patterns it holds.`, where);
    for (const id of new Set(patterns)) {
      if (!s.ix.patterns.has(id)) sink.error('SLICE_PATTERNS', `${file} lists ${String(id)}, which is not a pattern of the taxonomy.`, where);
      else claimedBy.set(id, [...(claimedBy.get(id) ?? []), slice]);
    }
    if (patterns.length !== new Set(patterns).size) sink.error('SLICE_PATTERNS', `${file} lists a pattern more than once.`, where);
    const unsorted = info.entryIds.findIndex((id, i) => i > 0 && !(info.entryIds[i - 1] < id));
    if (unsorted > 0) sink.error('SLICE_UNSORTED', `${file} must list its entries sorted by id; ${info.entryIds[unsorted]} comes after ${info.entryIds[unsorted - 1]}.`, where);
    for (const id of info.entryIds) {
      const pattern = s.byId.get(id)?.movementPattern;
      if (s.ix.patterns.has(pattern) && !patterns.includes(pattern)) {
        sink.error('ENTRY_WRONG_SLICE', `${id} has the pattern ${pattern}, which the slice ${slice} does not hold.`, { entryId: id, slice, file });
      }
    }
  }
  const unclaimed = [];
  for (const id of s.ix.patterns.keys()) {
    const slices = claimedBy.get(id) ?? [];
    if (slices.length > 1) sink.error('PATTERN_IN_TWO_SLICES', `The pattern ${id} is held by the slices ${slices.join(' and ')}; each pattern belongs to exactly one slice.`);
    if (slices.length === 0) unclaimed.push(id);
  }
  if (unclaimed.length > 0) {
    const message = `No slice holds the patterns ${unclaimed.join(', ')}`;
    if (s.pendingSlices.length > 0) sink.pend('PATTERNS_UNASSIGNED', `${message} yet; they may belong to the pending slices.`, { details: { patterns: unclaimed } });
    else sink.error('PATTERNS_UNASSIGNED', `${message}; each pattern belongs to exactly one slice.`, { details: { patterns: unclaimed } });
  }
  if (!Array.isArray(s.db.files)) {
    sink.error('FILE_LIST_MISSING', 'The database carries no list of the files in data/exercises/, so V1 cannot check for stray files; give it the Database of loadDatabase.');
    return;
  }
  const expected = new Set(['manifest.json', ...listed.map((slice) => `${slice}.json`)]);
  for (const name of s.db.files) {
    if (expected.has(name)) continue;
    if (name.startsWith('.')) sink.warn('HIDDEN_FILE', `data/exercises/${name} is a hidden file the database does not use.`, { file: `data/exercises/${name}` });
    else sink.error('STRAY_FILE', `data/exercises/${name} is not the manifest or a slice the manifest lists.`, { file: `data/exercises/${name}` });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// V2: taxonomy self-check [TAX T1]

function runV2(s, sink) {
  if (s.taxonomy === null) {
    sink.error('INPUT_MISSING', 'No taxonomy was given, so V2 cannot run.');
    return;
  }
  for (const problem of s.taxonomyProblems) sink.take(problem, sink.errors);
}

// ---------------------------------------------------------------------------------------------------------------
// V3: entry checks [TAX T2 E1 to E8] plus the rules-file limits

function runV3(s, sink) {
  if (!needTaxonomy(s, sink) || !needDb(s, sink)) return;
  let limits = ruleValues(s, V3_RULE_KEYS, sink, 'the rules-file limits of V3 (repsCap, rep ranges, RIR, rest grid, smallest step)');
  const badLimit = limits === null ? null : malformedLimit(limits);
  if (badLimit !== null) {
    sink.error('RULES_VALUE', `The rules value ${badLimit} does not have the shape V3 needs, so the rules-file limits were not checked.`, { file: 'data/rules.json' });
    limits = null;
  }
  const templateUsers = new Map();
  const customTitles = new Map();
  for (const entry of s.entries) {
    const error = (code, message, extra = {}) => sink.error(code, `${entry.id}: ${message}`, { entryId: entry.id, ...extra });
    try {
      checkEntryShape(entry, s, error);
      checkEntryEquipment(entry, s, error);
      checkEntryHevy(entry, s, error, templateUsers, customTitles);
      checkEntryTypeFields(entry, error);
      checkSmallestStepStacks(entry, s, error);
      checkEntryJoints(entry, s, error);
      checkEntryTopTiers(entry, error);
      checkEntryProxies(entry, s, sink, error);
      checkEntryRepRanges(entry, error);
      checkEntryRangesWithinCap(entry, error);
      if (limits !== null) checkEntryLimits(entry, s, limits, error);
    } catch (thrown) {
      error('ENTRY_UNCHECKABLE', `could not be checked (${messageOf(thrown)}).`);
    }
  }
}

function checkEntryShape(entry, s, error) {
  const { ix } = s;
  const primary = listOf(entry.muscles?.primary);
  const secondary = listOf(entry.muscles?.secondary);
  if (primary.length < 1 || primary.length > 3) error('PRIMARY_COUNT', `has ${primary.length} primary muscles; 1 to 3 are allowed.`);
  for (const [field, list] of [['primary', primary], ['secondary', secondary], ['assistance', listOf(entry.assistance)]]) {
    for (const id of list) if (!ix.muscles.has(id)) error('UNKNOWN_MUSCLE', `${field} muscle ${String(id)} is not a fine muscle of the taxonomy.`);
  }
  for (const id of primary) if (secondary.includes(id)) error('PRIMARY_AND_SECONDARY', `${id} is both a primary and a secondary muscle.`);
  const pattern = ix.patterns.get(entry.movementPattern);
  if (pattern === undefined) {
    error('UNKNOWN_PATTERN', `the movement pattern ${String(entry.movementPattern)} is not in the taxonomy.`);
  } else {
    for (const id of primary) {
      if (ix.muscles.has(id) && !pattern.allowedPrimary.includes(id)) error('PRIMARY_NOT_ALLOWED', `primary ${id} is not allowed for ${pattern.id}.`);
    }
    if (pattern.kind === 'isolation' && primary.length !== 1) {
      error('ISOLATION_PRIMARIES', `the isolation pattern ${pattern.id} needs exactly 1 primary muscle, not ${primary.length}.`);
    }
    if (entry.role === 'main' && pattern.kind !== 'compound') error('MAIN_NOT_COMPOUND', `role main is allowed only on compound patterns; ${pattern.id} is ${pattern.kind}.`);
  }
  for (const id of listOf(entry.muscles?.emphasis)) {
    const tag = ix.emphasisTags.get(id);
    if (tag === undefined) error('UNKNOWN_EMPHASIS', `the emphasis tag ${String(id)} is not in the taxonomy.`);
    else if (!primary.includes(tag.muscle)) error('EMPHASIS_NOT_PRIMARY', `emphasis ${id} needs primary ${tag.muscle}.`);
  }
  if (typeof entry.unilateral !== 'boolean') error('UNILATERAL', 'unilateral must be true or false.');
  if (entry.liftFamily !== null) {
    const familyPattern = Object.hasOwn(ix.liftFamilies, entry.liftFamily) ? ix.liftFamilies[entry.liftFamily] : undefined;
    if (familyPattern === undefined) error('LIFT_FAMILY', `the lift family ${String(entry.liftFamily)} is not in the taxonomy.`);
    else if (familyPattern !== entry.movementPattern) error('LIFT_FAMILY', `the lift family ${entry.liftFamily} belongs to ${familyPattern}, not ${String(entry.movementPattern)}.`);
  }
  if (!SKILLS.includes(entry.skill)) error('SKILL', `skill must be low, moderate or high, not ${String(entry.skill)}.`);
  if (!STATUSES.includes(entry.status)) error('STATUS', `status must be active or retired, not ${String(entry.status)}.`);
  for (const tag of listOf(entry.tags)) if (!ix.movementTags.has(tag)) error('UNKNOWN_TAG', `the movement tag ${String(tag)} is not in the taxonomy.`);
  if (entry.station !== null && !ix.items.has(entry.station)) error('STATION', `the station ${String(entry.station)} is not an item of the taxonomy.`);
}

function checkEntryEquipment(entry, s, error) {
  const { ix } = s;
  const equipment = entry.equipment;
  const cls = ix.classes.get(equipment?.class);
  if (cls === undefined) error('UNKNOWN_CLASS', `the equipment class ${String(equipment?.class)} is not in the taxonomy.`);
  const clauses = equipment?.requires;
  if (!Array.isArray(clauses) || clauses.length === 0) {
    error('REQUIRES', 'equipment.requires needs at least one clause.');
  } else {
    clauses.forEach((clause, i) => {
      if (!Array.isArray(clause) || clause.length === 0) error('REQUIRES', `requires clause ${i} is empty.`);
      else for (const item of clause) if (!ix.items.has(item)) error('UNKNOWN_ITEM', `requires clause ${i} names ${String(item)}, which is not an item.`);
    });
  }
  const type = entry.hevy?.type;
  const loadClass = loadClassFor(entry, ix);
  const stated = equipment?.loadClass ?? null;
  if (loadClass === null) error('LOAD_CLASS', `has no load class: the class ${String(equipment?.class)} has no default, so equipment.loadClass must name one.`);
  else if (!ix.loadClasses.has(loadClass)) error('LOAD_CLASS', `the load class ${loadClass} is not in the taxonomy.`);
  if (Object.hasOwn(TYPE_LOAD_CLASS, type) && stated !== null && stated !== TYPE_LOAD_CLASS[type]) {
    error('LOAD_CLASS', `the type ${type} needs the load class ${TYPE_LOAD_CLASS[type]}, but equipment.loadClass is ${stated}.`);
  }
  if (WEIGHT_TYPES.has(type)) {
    if (loadClass === 'assistance') error('LOAD_CLASS', `the weight type ${type} cannot use the assistance load class.`);
    if (loadClass === 'none' && !NO_LOAD_CLASSES.has(equipment?.class)) {
      error('LOAD_CLASS', `the weight type ${type} has the load class none, which only the band and suspension classes may use.`);
    }
  }
}

function checkEntryHevy(entry, s, error, templateUsers, customTitles) {
  const hevy = entry.hevy;
  if (!isObject(hevy)) {
    error('HEVY_FORM', 'has no hevy block; it must be resolved to a built-in or flagged unresolved with a reason.');
    return;
  }
  if (!s.ix.plannableTypes.has(hevy.type)) error('HEVY_TYPE', `the Hevy type ${String(hevy.type)} is not a plannable read-side type.`);
  if (hevy.status === 'resolved') {
    if (!nonEmptyString(hevy.templateId)) error('HEVY_FORM', 'a resolved entry needs a non-empty templateId.');
    if (!nonEmptyString(hevy.title)) error('HEVY_FORM', 'a resolved entry needs its exact Hevy title.');
    if (!isIsoDate(hevy.verifiedAt)) error('HEVY_FORM', 'a resolved entry needs verifiedAt as a date (YYYY-MM-DD).');
    const snapshot = hevy.snapshot;
    const snapshotOk =
      isObject(snapshot) &&
      typeof snapshot.equipment === 'string' &&
      typeof snapshot.primary === 'string' &&
      Array.isArray(snapshot.secondary) &&
      snapshot.secondary.every((x) => typeof x === 'string');
    if (!snapshotOk) error('HEVY_FORM', 'a resolved entry needs the snapshot {equipment, primary, secondary[]} of Hevy\'s metadata.');
    if (!Array.isArray(hevy.aliases) || !hevy.aliases.every(nonEmptyString)) error('HEVY_FORM', 'aliases must be a list of template ids.');
    const reviewOk = Array.isArray(hevy.reviewOk) && hevy.reviewOk.every((r) => isObject(r) && REVIEW_CHECKS.includes(r.check) && nonEmptyString(r.reason));
    if (!reviewOk) error('HEVY_FORM', 'reviewOk must be a list of {check: muscles or equipment, reason}.');
    if (nonEmptyString(hevy.templateId)) {
      const first = templateUsers.get(hevy.templateId);
      if (first !== undefined) error('TEMPLATE_SHARED', `maps to the template ${hevy.templateId}, which ${first} already maps to; one entry per template.`, { details: { templateId: hevy.templateId, first } });
      else templateUsers.set(hevy.templateId, entry.id);
    }
    return;
  }
  if (hevy.status === 'unresolved') {
    if (Object.hasOwn(hevy, 'templateId')) error('HEVY_FORM', 'an unresolved entry has no templateId.');
    if (!nonEmptyString(hevy.customTitle) || hevy.customTitle.length > 250) error('HEVY_FORM', 'an unresolved entry needs a customTitle of 1 to 250 characters.');
    if (!nonEmptyString(hevy.reason)) error('HEVY_FORM', 'an unresolved entry needs the reason no built-in fits.');
    const title = normTitle(hevy.customTitle);
    if (title !== null && title !== '') {
      const first = customTitles.get(title);
      if (first !== undefined) error('CUSTOM_TITLE_SHARED', `is unresolved with the custom title "${hevy.customTitle}", which ${first} already uses.`);
      else customTitles.set(title, entry.id);
    }
    return;
  }
  error('HEVY_FORM', `the hevy status ${String(hevy.status)} is neither resolved nor unresolved.`);
}

function checkEntryTypeFields(entry, error) {
  const type = entry.hevy?.type;
  if (!WEIGHT_TYPES.has(type) && !Object.hasOwn(TYPE_LOAD_CLASS, type)) return;
  if (BODYWEIGHT_FRACTION_TYPES.has(type) !== (entry.bodyweightFraction !== null)) {
    error('TYPE_FIELDS', BODYWEIGHT_FRACTION_TYPES.has(type)
      ? `the type ${type} needs a bodyweightFraction.`
      : `bodyweightFraction must be null for the type ${type}.`);
  }
  if ((type === 'duration') !== (entry.durationKind !== null)) {
    error('TYPE_FIELDS', type === 'duration' ? 'the type duration needs a durationKind.' : `durationKind must be null for the type ${type}.`);
  }
  if (DURATION_CAP_TYPES.has(type) !== (entry.durationCapSec !== null)) {
    error('TYPE_FIELDS', DURATION_CAP_TYPES.has(type) ? `the type ${type} needs a durationCapSec.` : `durationCapSec must be null for the type ${type}.`);
  }
  if ((type === 'short_distance_weight') !== (entry.distanceCapM !== null)) {
    error('TYPE_FIELDS', type === 'short_distance_weight' ? 'the type short_distance_weight needs a distanceCapM.' : `distanceCapM must be null for the type ${type}.`);
  }
}

/**
 * `smallestStep.stacks` (exercise.schema.json; Stage 6 finding p1-beginner N-7): an entry prescribed per stack on
 * several weight stacks loaded alike moves its load on every stack at once, so a swap's finer-step comparison counts
 * the step once per stack. It belongs to a weight-stack entry (load class machine) with a step, prescribed for one
 * implement and both sides together: `implements` 2 already counts a pair of dumbbells, and a one-sided exercise
 * already counts each side, so either with `stacks` would count the same load twice.
 */
function checkSmallestStepStacks(entry, s, error) {
  const step = entry.smallestStep;
  if (!isObject(step) || !Object.hasOwn(step, 'stacks')) return;
  const stacks = step.stacks;
  if (!Number.isInteger(stacks) || stacks < 2) {
    error('SMALLEST_STEP_STACKS', `smallestStep.stacks ${String(stacks)} must be a whole number of at least 2; leave it out for one stack.`);
    return;
  }
  const loadClass = loadClassFor(entry, s.ix);
  if (loadClass !== 'machine') {
    error('SMALLEST_STEP_STACKS', `smallestStep.stacks is ${stacks}, but the load class ${String(loadClass)} has no weight stacks; only a machine-class entry prescribed per stack declares them.`);
  }
  if (!UNITS.every((unit) => typeof step[unit] === 'number')) {
    error('SMALLEST_STEP_STACKS', `smallestStep.stacks is ${stacks}, but the entry has no load step to count on each stack.`);
  }
  if (entry.implements !== 1) {
    error('SMALLEST_STEP_STACKS', `smallestStep.stacks is ${stacks} with implements ${String(entry.implements)}; a per-stack load is prescribed for one implement, and implements 2 would count the stacks twice.`);
  }
  if (entry.unilateral === true) {
    error('SMALLEST_STEP_STACKS', `smallestStep.stacks is ${stacks} on a one-sided exercise, whose step already counts each side.`);
  }
}

function checkEntryJoints(entry, s, error) {
  const regions = s.ix.jointRegions;
  const maxLevel = maxStressLevel(s.taxonomy);
  const joints = isObject(entry.joints) ? entry.joints : {};
  for (const key of Object.keys(joints)) if (!regions.includes(key)) error('JOINTS', `joints has ${key}, which is not a joint region.`);
  const cautions = listOf(entry.cautions);
  for (const region of regions) {
    const level = joints[region];
    if (!Number.isInteger(level) || level < 0 || level > maxLevel) {
      error('JOINTS', `joints.${region} must be an integer 0 to ${maxLevel}.`);
      continue;
    }
    if (level >= 2 && !cautions.some((c) => c?.region === region)) {
      error('CAUTION_MISSING', `has stress ${level} at the ${region} but no caution for the ${region}; every region at stress 2 or more needs one.`);
    }
  }
  const ids = new Set();
  for (const caution of cautions) {
    if (!regions.includes(caution?.region)) error('CAUTION_REGION', `the caution ${String(caution?.id)} names the region ${String(caution?.region)}, which is not a joint region.`);
    if (ids.has(caution?.id)) error('CAUTION_ID_REPEATED', `the caution id ${String(caution?.id)} is used more than once.`);
    ids.add(caution?.id);
  }
}

/**
 * BRIEF §3, Nippard's tier criteria (R-03-016; DESIGN.md 6a 'Tier rule' and V3): a top tier, for either goal, needs
 * an exercise that is simple to progress in small, repeatable load steps, so an entry with no load step (`smallestStep`
 * null) or a nominal load (band labels, eccentric loads) is rated at most upper.
 */
function checkEntryTopTiers(entry, error) {
  const step = entry.smallestStep;
  const hasLoadStep = !isNominal(entry) && isPositive(step?.kg) && isPositive(step?.lb);
  if (hasLoadStep) return;
  for (const goal of GOALS) {
    if (entry.tiers?.[goal]?.tier !== 'top') continue;
    error(
      'TIER_TOP_NO_LOAD_STEP',
      `the ${goal} tier is top, but the entry has no load step (${isNominal(entry) ? 'a nominal load' : 'smallestStep null'}); a top tier needs an exercise that is simple to progress in small, repeatable load steps, so rate it at most upper.`,
    );
  }
}

/**
 * DESIGN.md 6a `coaching.defaults` (scan finding "unfinished"): an entry prescribed in reps has a default rep range for
 * each goal, and a hold or carry (duration, weight_duration, short_distance_weight) has none, since neither the
 * generator nor recalculation reads one there and a value would be filler a reader could take for a rep target.
 */
function checkEntryRepRanges(entry, error) {
  const noReps = NO_REP_TYPES.has(entry.hevy?.type);
  for (const goal of GOALS) {
    const defaults = entry.coaching?.defaults?.[goal];
    if (!isObject(defaults)) continue;
    const has = Object.hasOwn(defaults, 'repRange');
    if (noReps && has) {
      error('REP_RANGE_UNUSED', `coaching.defaults.${goal}.repRange is set, but a ${String(entry.hevy?.type)} entry is prescribed without reps; leave it out.`);
    } else if (!noReps && !has) {
      error('REP_RANGE_MISSING', `coaching.defaults.${goal}.repRange is missing; an entry prescribed in reps needs a default rep range for each goal.`);
    }
  }
}

/**
 * DESIGN.md 6a `proxies` and V3 (8.1 change 127; D-028, D-087): a proxy never involves a nominal entry, whose number
 * follows no load relation [STR 2.13], and joins an assisted-machine entry only with an entry of the same station, in
 * either direction, since a counterweight's number is not the kilograms of support it gives [STR 2.9]. A proxy stays
 * within the entry's movement pattern and shares a primary muscle with it, and its `provenance` fits its kind. An
 * estimate (D-087) is between closely related lifts only: the same primary muscles, Hevy type and side, one station
 * when either entry's numbers are a machine's or a cable's, confidence low and a note giving its basis. When two
 * entries name each other, the two ratios multiply to at most 1, so the pair is conservative in at least one direction
 * and never generous in both.
 */
function checkEntryProxies(entry, s, sink, error) {
  for (const proxy of listOf(entry.proxies)) {
    const targetId = proxy?.entryId;
    if (targetId === entry.id) {
      error('PROXY_SELF', 'lists itself as a proxy.');
      continue;
    }
    if (isNominal(entry)) error('PROXY_NOMINAL', `is a nominal entry (loadModel nominal) and lists the proxy ${String(targetId)}; a nominal number follows no load relation, so no proxy sits on it.`);
    checkProxyProvenance(proxy, targetId, error);
    const target = s.byId.get(targetId);
    if (target === undefined) {
      if (s.pendingSlices.length > 0) sink.pend('PROXY_PENDING', `${entry.id}: the proxy ${String(targetId)} is not among the loaded entries; it may lie in a pending slice.`, { entryId: entry.id });
      else error('PROXY_TARGET', `the proxy ${String(targetId)} is not an entry of the database.`);
      continue;
    }
    if (isNominal(target)) error('PROXY_NOMINAL', `the proxy ${targetId} is a nominal entry (loadModel nominal); a nominal number follows no load relation, so a proxy never names one.`);
    const sameStation = typeof entry.station === 'string' && entry.station === target.station;
    if ((isAssistedMachine(entry) || isAssistedMachine(target)) && !sameStation) {
      error(
        'PROXY_ASSISTED_STATION',
        `the proxy ${targetId} joins an assisted machine (bodyweight_assisted, class machine) with an entry of another station (${String(entry.station)} and ${String(target.station)}); a counterweight's number converts to the system load only against its own machine.`,
      );
    }
    if (entry.movementPattern !== target.movementPattern) {
      error('PROXY_PATTERN', `the proxy ${targetId} has the pattern ${String(target.movementPattern)}, not ${String(entry.movementPattern)}; a proxy never crosses movement patterns.`);
    }
    const own = listOf(entry.muscles?.primary);
    const theirs = listOf(target.muscles?.primary);
    if (!own.some((m) => theirs.includes(m))) {
      error('PROXY_MUSCLES', `the proxy ${targetId} shares no primary muscle with the entry; a proxy is a closely related lift.`);
    }
    if (provenanceOf(proxy) === 'estimate') checkEstimateProxy(entry, target, proxy, own, theirs, error);
    const back = listOf(target.proxies).find((p) => p?.entryId === entry.id);
    if (back !== undefined && entry.id < target.id && isPositive(proxy.ratio) && isPositive(back.ratio) && proxy.ratio * back.ratio > 1 + RATIO_PRODUCT_TOLERANCE) {
      error(
        'PROXY_RATIOS_GENEROUS',
        `the proxy ${targetId} (ratio ${proxy.ratio}) and ${targetId}'s proxy back to it (ratio ${back.ratio}) multiply to ${round4(proxy.ratio * back.ratio)}, above 1; a pair of proxies is conservative in at least one direction, so their ratios multiply to at most 1.`,
      );
    }
  }
}

function checkProxyProvenance(proxy, targetId, error) {
  const allowed = PROVENANCE_BY_KIND[proxy?.kind];
  if (allowed === undefined || proxy.provenance === undefined || allowed.includes(proxy.provenance)) return;
  error('PROXY_PROVENANCE', `the proxy ${String(targetId)} is a ${proxy.kind} proxy with provenance ${String(proxy.provenance)}; a ${proxy.kind} proxy's ratio is ${allowed.join(' or ')}.`);
}

function checkEstimateProxy(entry, target, proxy, own, theirs, error) {
  const targetId = target.id;
  const why = 'an estimate joins closely related lifts only (D-087)';
  if (proxy.confidence !== 'low') error('PROXY_ESTIMATE', `the proxy ${targetId} is an estimate with confidence ${String(proxy.confidence)}; an unverified ratio starts at low confidence (D-087).`);
  if (typeof proxy.note !== 'string' || proxy.note.trim() === '') error('PROXY_ESTIMATE', `the proxy ${targetId} is an estimate without a note; an estimate says what its ratio is based on (D-087).`);
  if (own.length !== theirs.length || !own.every((m) => theirs.includes(m))) {
    error('PROXY_ESTIMATE', `the proxy ${targetId} has the primary muscles ${theirs.join(', ')}, not ${own.join(', ')}; ${why}.`);
  }
  if (entry.hevy?.type !== target.hevy?.type) error('PROXY_ESTIMATE', `the proxy ${targetId} has the Hevy type ${String(target.hevy?.type)}, not ${String(entry.hevy?.type)}; ${why}.`);
  if ((entry.unilateral === true) !== (target.unilateral === true)) error('PROXY_ESTIMATE', `the proxy ${targetId} works ${target.unilateral === true ? 'one side' : 'both sides'} at a time and the entry does not; ${why}.`);
  const stationBound = STATION_CLASSES.has(entry.equipment?.class) || STATION_CLASSES.has(target.equipment?.class);
  if (stationBound && !(typeof entry.station === 'string' && entry.station === target.station)) {
    error('PROXY_ESTIMATE', `the proxy ${targetId} joins a machine or cable entry with an entry of another station (${String(entry.station)} and ${String(target.station)}); a stack's number compares only on its own station.`);
  }
}

function provenanceOf(proxy) {
  return proxy?.provenance ?? PROVENANCE_DEFAULT[proxy?.kind] ?? null;
}

function round4(value) {
  return Math.round(value * 1e4) / 1e4;
}

/** [GEN 2.7], DESIGN.md V3 (8.1 change 134): every default range and range alternative ends at most at `repsCap`. */
function checkEntryRangesWithinCap(entry, error) {
  const cap = entry.repsCap;
  if (!Number.isInteger(cap)) return;
  for (const [where, range] of entryRanges(entry)) {
    if (isRange(range) && range[1] > cap) {
      error('REP_RANGE_ABOVE_CAP', `${where} ${JSON.stringify(range)} ends above the entry's repsCap ${cap}; every default range and range alternative ends at most at repsCap.`);
    }
  }
}

function entryRanges(entry) {
  // A hold or carry has no default rep range (checkEntryRepRanges reports one that is set).
  const defaults = NO_REP_TYPES.has(entry.hevy?.type) ? [] : GOALS.map((goal) => [`coaching.defaults.${goal}.repRange`, entry.coaching?.defaults?.[goal]?.repRange]);
  return [...defaults, ...listOf(entry.coaching?.rangeAlternatives).map((range, i) => [`coaching.rangeAlternatives[${i}]`, range])];
}

function isNominal(entry) {
  return entry?.loadModel === 'nominal';
}

function isAssistedMachine(entry) {
  return entry?.hevy?.type === 'bodyweight_assisted' && entry?.equipment?.class === 'machine';
}

function malformedLimit(limits) {
  const repsCap = limits['progression.repsCap'];
  if (!isObject(repsCap) || !['compound', 'isolation', 'smallIsolation'].every((c) => Number.isInteger(repsCap[c]))) return 'progression.repsCap';
  for (const key of ['loadReps.maxReps', 'loadReps.smallIsolationMaxReps', 'effort.rirCap']) if (!Number.isInteger(limits[key])) return key;
  if (!isRange(limits['loadReps.strengthReps'])) return 'loadReps.strengthReps';
  if (!isObject(limits['rest.grid']) || !Array.isArray(limits['rest.grid'].segments)) return 'rest.grid';
  if (!isObject(limits['startingLoad.defaultGrids'])) return 'startingLoad.defaultGrids';
  return null;
}

function checkEntryLimits(entry, s, limits, error) {
  const repClass = repClassOf(entry, s.ix);
  if (repClass !== null) {
    const cap = limits['progression.repsCap'][repClass];
    if (!(entry.repsCap <= cap)) error('REPS_CAP', `repsCap ${String(entry.repsCap)} is above ${cap}, the progression.repsCap of its rep class ${repClass}.`);
    const maxReps = repClass === 'smallIsolation' ? limits['loadReps.smallIsolationMaxReps'] : limits['loadReps.maxReps'];
    for (const [where, range] of entryRanges(entry)) {
      if (!isRange(range) || range[0] < 1 || range[1] > maxReps) {
        error('REP_RANGE', `${where} ${JSON.stringify(range)} must be [lo, hi] with 1 <= lo <= hi <= ${maxReps} (the ${repClass} limit).`);
      }
    }
  }
  if (entry.role === 'main') {
    const range = entry.coaching?.defaults?.strength?.repRange;
    const [lo, hi] = limits['loadReps.strengthReps'];
    if (!isRange(range) || range[0] < lo || range[1] > hi) {
      error('STRENGTH_RANGE', `a main lift's strength range ${JSON.stringify(range)} must lie inside loadReps.strengthReps [${lo}, ${hi}].`);
    }
  }
  for (const goal of GOALS) {
    const defaults = entry.coaching?.defaults?.[goal];
    const rir = defaults?.rir;
    if (!isRange(rir, 0) || rir[1] > limits['effort.rirCap']) {
      error('RIR', `coaching.defaults.${goal}.rir ${JSON.stringify(rir)} must be [min, max] with 0 <= min <= max <= ${limits['effort.rirCap']}.`);
    }
    if (!onRestGrid(defaults?.restSec, limits['rest.grid'])) {
      error('REST_GRID', `coaching.defaults.${goal}.restSec ${String(defaults?.restSec)} is not on Hevy's rest grid.`);
    }
  }
  checkSmallestStep(entry, s, limits['startingLoad.defaultGrids'], error);
}

function checkSmallestStep(entry, s, grids, error) {
  const loadClass = loadClassFor(entry, s.ix);
  if (loadClass === null || !s.ix.loadClasses.has(loadClass)) return;
  const step = entry.smallestStep;
  const bodyweightOnly = isBodyweightOnly(entry, loadClass, s.ix);
  for (const unit of UNITS) {
    const actual = step?.[unit];
    if (loadClass === 'none') {
      if (actual !== null) error('SMALLEST_STEP', `smallestStep.${unit} must be null for the load class none.`);
      continue;
    }
    if (bodyweightOnly) {
      if (actual !== null) {
        error('SMALLEST_STEP', `smallestStep.${unit} must be null: no requires clause lists weight plates, dumbbells, kettlebells or a dip belt, so its added load is body weight alone for every user and it has no load step (it progresses by reps).`);
      }
      continue;
    }
    const expected = defaultStep(grids?.[loadClass]?.[unit]);
    if (expected === null) {
      error('SMALLEST_STEP', `the rules file has no default ${unit} grid for the load class ${loadClass}.`);
    } else if (typeof actual !== 'number' || Math.abs(actual - expected) > STEP_TOLERANCE) {
      error('SMALLEST_STEP', `smallestStep.${unit} is ${String(actual)}, but the default step of the load class ${loadClass} is ${expected} ${unit}.`);
    }
  }
}

/**
 * Whether an `added_load` entry can carry nothing but body weight (DESIGN.md 4.16 `addedLoadKit`; review finding
 * p7-local-only N3): its kit is `bodyweight` even for an inventory holding every item of the taxonomy, because no
 * `requires` clause lists weight plates, dumbbells, kettlebells or a dip belt. Its added load is 0 for every user (the
 * grid `[0]` of 4.7 `gridFor`), so it has no load step and progresses by reps up to its `repsCap`.
 */
function isBodyweightOnly(entry, loadClass, ix) {
  return loadClass === 'added_load' && addedLoadKit(entry, new Set(ix.items.keys()), ix) === 'bodyweight';
}

// ---------------------------------------------------------------------------------------------------------------
// V4: swaps

/**
 * V4 (DESIGN.md 6a "Swap reasons", 8.1 changes 121, 123, 124 and 126). For a swap from `e` to `t`, `t` shares a
 * primary muscle with `e` when one of `t`'s primaries is one of `e`'s and, should `e`'s sets be hard sets, `t`'s are
 * too; `t` is no harsher when it shares a primary muscle and has no region above `e`'s. A floor entry, which no other
 * active entry sharing a primary muscle undercuts (no region above and a lower total), needs no joint_friendlier swap.
 */
function runV4(s, sink) {
  if (!needTaxonomy(s, sink) || !needDb(s, sink)) return;
  const kit = itemClosure(s.ix.kits.minimal ?? [], s.ix);
  const regions = s.ix.jointRegions;
  const active = s.entries.filter((entry) => entry.status === 'active');
  const stress = new Map(active.map((entry) => [entry.id, stressOf(entry, regions)]));
  for (const entry of active) {
    const error = (code, message, extra = {}) => sink.error(code, `${entry.id}: ${message}`, { entryId: entry.id, ...extra });
    if (!Array.isArray(entry.swaps) || entry.swaps.length === 0) {
      error('SWAPS_MISSING', 'has no swaps; every entry needs at least one.');
      continue;
    }
    const seen = new Set();
    let friendlier = false;
    let friendlierPending = false;
    const own = stress.get(entry.id);
    for (const swap of entry.swaps) {
      const targetId = swap?.entryId;
      const reasons = listOf(swap?.reasons);
      if (targetId === entry.id) {
        error('SWAP_SELF', 'lists itself as a swap.');
        continue;
      }
      if (seen.has(targetId)) {
        error('SWAP_REPEATED', `lists the swap ${String(targetId)} more than once.`);
        continue;
      }
      seen.add(targetId);
      const target = s.byId.get(targetId);
      if (target === undefined) {
        if (s.pendingSlices.length > 0) {
          sink.pend('SWAP_PENDING', `${entry.id}: the swap ${String(targetId)} is not among the loaded entries; it may lie in a pending slice.`, { entryId: entry.id });
          if (reasons.includes('joint_friendlier')) friendlierPending = true;
        } else {
          error('SWAP_TARGET_MISSING', `the swap ${String(targetId)} is not an entry of the database.`);
        }
        continue;
      }
      if (target.status !== 'active') {
        error('SWAP_TARGET_RETIRED', `the swap ${targetId} is retired; swaps must be active entries.`);
        continue;
      }
      const theirs = stress.get(targetId);
      const shares = sharesPrimary(entry, target);
      const noneAbove = noRegionAbove(theirs, own);
      if (hasHardSets(entry) && !hasHardSets(target)) {
        error('SWAP_HARD_SETS', `the swap ${targetId} is a control drill (hardSets false); no swap from an entry whose sets are hard sets targets one, whatever its reasons.`);
      }
      if (reasons.includes('joint_friendlier')) {
        const why = !shares
          ? `trains none of this entry's primary muscles${hasHardSets(entry) && !hasHardSets(target) ? ' as hard sets' : ''}`
          : !noneAbove
            ? 'loads a region more than this entry does'
            : !(theirs.total < own.total || own.max <= 1)
              ? `has no lower total stress (${theirs.total} against ${own.total}) while this entry has a region at ${own.max}`
              : null;
        if (why === null) friendlier = true;
        else error('SWAP_JOINT_FRIENDLIER', `the joint_friendlier swap ${targetId} ${why}; a joint_friendlier target shares a primary muscle, has no region above this entry's and a lower total (any total when this entry's highest region is at most 1).`);
      }
      if (reasons.includes('home_minimal') && !isAvailable(target, kit)) {
        error('SWAP_HOME_MINIMAL', `the home_minimal swap ${targetId} is not available with the minimal kit.`);
      }
      if (reasons.includes('easier') && !(rank(SKILL_RANK, target.skill) <= rank(SKILL_RANK, entry.skill) && rank(STABILITY_RANK, target.stability) >= rank(STABILITY_RANK, entry.stability) && noneAbove)) {
        error('SWAP_EASIER', `the easier swap ${targetId} must need no more skill, be no less stable and have no region above this entry's.`);
      }
      if (reasons.includes('harder') && !(rank(SKILL_RANK, target.skill) >= rank(SKILL_RANK, entry.skill) && rank(STABILITY_RANK, target.stability) <= rank(STABILITY_RANK, entry.stability))) {
        error('SWAP_HARDER', `the harder swap ${targetId} must need no less skill and be no more stable.`);
      }
      if (reasons.includes('same_stimulus_other_equipment') && !(shares && otherEquipment(entry, target))) {
        error('SWAP_SAME_STIMULUS', `the same_stimulus_other_equipment swap ${targetId} must share a primary muscle and use another equipment class, or the same class at another station (both stations set and different).`);
      }
    }
    if (friendlier) continue;
    if (friendlierPending) {
      sink.pend('JOINT_FRIENDLIER_PENDING', `${entry.id}: its joint_friendlier swaps lie in pending slices, so the joint-friendlier rule cannot be decided yet.`, { entryId: entry.id });
      continue;
    }
    const undercutBy = active.filter((other) => other !== entry && sharesPrimary(entry, other) && undercuts(stress.get(other.id), own)).map((other) => other.id);
    if (undercutBy.length > 0) {
      error('NO_JOINT_FRIENDLIER', `needs a joint_friendlier swap: it is not a floor entry, since ${undercutBy.slice(0, 3).join(', ')}${undercutBy.length > 3 ? ` and ${undercutBy.length - 3} more` : ''} share a primary muscle with it, load no region more and have a lower total.`, { details: { undercutBy } });
    } else if (s.pendingSlices.length > 0) {
      sink.pend('JOINT_FRIENDLIER_PENDING', `${entry.id}: it has no joint_friendlier swap and is a floor entry among the loaded entries; an entry in a pending slice may still undercut it.`, { entryId: entry.id });
    }
  }
}

function stressOf(entry, regions) {
  const levels = regions.map((region) => Number(entry.joints?.[region]) || 0);
  return { levels, max: Math.max(0, ...levels), total: levels.reduce((a, b) => a + b, 0) };
}

function noRegionAbove(theirs, own) {
  return theirs.levels.every((level, i) => level <= own.levels[i]);
}

function undercuts(theirs, own) {
  return noRegionAbove(theirs, own) && theirs.total < own.total;
}

/** DESIGN.md 6a `hardSets`: absent means true. */
function hasHardSets(entry) {
  return entry?.hardSets !== false;
}

function sharesPrimary(entry, target) {
  const primary = listOf(entry.muscles?.primary);
  return listOf(target.muscles?.primary).some((id) => primary.includes(id)) && (!hasHardSets(entry) || hasHardSets(target));
}

function otherEquipment(entry, target) {
  if (target.equipment?.class !== entry.equipment?.class) return true;
  return typeof entry.station === 'string' && typeof target.station === 'string' && entry.station !== target.station;
}

// ---------------------------------------------------------------------------------------------------------------
// V5: sources against the registry

function runV5(s, sink) {
  if (!needDb(s, sink)) return;
  if (s.registry === null) {
    sink.error('INPUT_MISSING', 'No evidence registry was given, so V5 cannot run.');
    return;
  }
  const registry = registryIndex(s.registry);
  for (const entry of s.entries) {
    const error = (code, message) => sink.error(code, `${entry.id}: ${message}`, { entryId: entry.id });
    const cite = (ids, where, support) => {
      for (const id of listOf(ids)) {
        const claim = registry.claims.get(id);
        if (claim === undefined && !registry.sources.has(id)) error('SOURCE_UNKNOWN', `${where} cites ${String(id)}, which is not in the registry.`);
        else if (support && claim !== undefined && claim.status !== 'verified') error('CLAIM_BACKS_NOTHING', `${where} cites ${id}, a ${claim.status} claim; unverified and refuted claims back nothing.`);
      }
    };
    const verified = (ids) => listOf(ids).some((id) => registry.claims.get(id)?.status === 'verified');
    const recommendation = (rec, where) => {
      for (const attribution of listOf(rec?.attributions)) {
        const claim = registry.claims.get(attribution?.claim);
        if (claim === undefined) error('ATTRIBUTION_UNKNOWN', `${where} attributes ${String(attribution?.claim)} to ${String(attribution?.expert)}, but that claim is not in the registry.`);
        else if (claim.status !== 'verified') error('ATTRIBUTION_UNVERIFIED', `${where} attributes ${attribution.claim} to ${String(attribution.expert)}, but the claim is ${claim.status}.`);
        else if (claim.expert !== attribution.expert) error('ATTRIBUTION_EXPERT', `${where} attributes ${attribution.claim} to ${String(attribution.expert)}, but its source records ${claim.expert === null ? 'no named expert' : claim.expert}.`);
      }
      if ((rec?.basis === 'named_expert') !== (listOf(rec?.attributions).length > 0)) {
        error('BASIS', `${where} must have basis named_expert exactly when it has attributions, else general_practice.`);
      }
      if (rec?.dissent !== null && rec?.dissent !== undefined) {
        if (listOf(rec.dissent.sources).length === 0) error('DISSENT_NO_SOURCE', `${where} has a dissent without a source.`);
        cite(rec.dissent.sources, `${where} dissent`, false);
      }
    };
    cite(entry.longLength?.sources, 'longLength', true);
    for (const goal of GOALS) {
      const tier = entry.tiers?.[goal];
      const where = `the ${goal} tier`;
      if (listOf(tier?.sources).length === 0) error('TIER_NO_SOURCE', `${where} cites no source.`);
      cite(tier?.sources, where, true);
      if ((tier?.tier === 'top' || tier?.tier === 'upper') && !verified(tier.sources)) {
        error('TIER_NEEDS_VERIFIED', `${where} is ${tier.tier} but cites no verified claim.`);
      }
      recommendation(tier, where);
      if (tier?.tier === 'top') checkTopTierStress(entry, goal, tier, s, registry, error);
      for (const attribution of listOf(tier?.attributions)) {
        if (attribution?.expert === CAVALIERE && !CAVALIERE_TIER_PATTERNS.has(entry.movementPattern)) {
          error(
            'ATTRIBUTION_LENS',
            `${where} attributes ${String(attribution.claim)} to ${CAVALIERE}, but the entry's pattern ${String(entry.movementPattern)} is not shoulder or hip accessory work; BRIEF §3 uses Cavaliere for the physical therapist's lens (joint-friendly variations, form cues, shoulder and hip accessories) and Nippard for tier rankings.`,
          );
        }
      }
    }
    for (const caution of listOf(entry.cautions)) {
      const where = `the caution ${String(caution?.id)}`;
      cite(caution?.sources, where, true);
      if (!verified(caution?.sources)) error('CAUTION_NEEDS_VERIFIED', `${where} cites no verified claim.`);
      recommendation(caution, where);
      for (const attribution of listOf(caution?.attributions)) {
        const tags = registry.claims.get(attribution?.claim)?.appliesTo ?? [];
        if (attribution?.expert === NIPPARD && !tags.includes(NIPPARD_CAUTION_TAG)) {
          error(
            'ATTRIBUTION_LENS',
            `${where} attributes ${String(attribution.claim)} to ${NIPPARD}, a claim the registry does not apply to technique (${NIPPARD_CAUTION_TAG}); BRIEF §3 uses Nippard for tier rankings and technique standards, so a caution cites him only for technique.`,
          );
        }
      }
    }
    listOf(entry.proxies).forEach((proxy, i) => {
      const where = `proxy ${i} (${String(proxy?.entryId)})`;
      cite(proxy?.sources, where, true);
      if (proxy?.kind === 'related' && provenanceOf(proxy) === 'sourced' && !verified(proxy.sources)) {
        error('PROXY_UNSOURCED', `${where} is a related proxy whose ratio cites no verified claim; cite one (D-028) or label it provenance "estimate" with a conservative ratio, low confidence and a note (D-087).`);
      }
    });
  }
}

/**
 * BRIEF §3, Nippard's tier criteria "feels good and pain-free" (R-03-015; DESIGN.md 6a 'Tier rule' and V5): a top tier
 * on an entry with a region at the highest stress level addresses that stress, naming the region in its rationale and
 * citing a verified claim that one of the region's cautions also cites, or the tier drops to upper.
 */
function checkTopTierStress(entry, goal, tier, s, registry, error) {
  const top = maxStressLevel(s.taxonomy);
  const joints = isObject(entry.joints) ? entry.joints : {};
  const rationale = typeof tier.rationale === 'string' ? tier.rationale : '';
  for (const region of Object.keys(joints).sort()) {
    if (joints[region] !== top) continue;
    const words = region.split('_');
    const named = new RegExp(`\\b${words.join('[ -]')}\\b`, 'i').test(rationale);
    const regionSources = new Set(listOf(entry.cautions).filter((c) => c?.region === region).flatMap((c) => listOf(c.sources)));
    const backed = listOf(tier.sources).some((id) => regionSources.has(id) && registry.claims.get(id)?.status === 'verified');
    if (named && backed) continue;
    error(
      'TIER_TOP_HIGH_STRESS',
      `the ${goal} tier is top, but the entry's ${region} stress is ${top} and the tier ${named ? `cites no verified claim of a ${words.join(' ')} caution` : `rationale does not name the ${words.join(' ')}`}; a top tier addresses a high-stress region with a source (name it and cite a verified claim of its caution), or drops to upper.`,
    );
  }
}

function registryIndex(registry) {
  const sources = new Map();
  const claims = new Map();
  for (const source of listOf(registry.sources)) {
    if (typeof source?.id !== 'string') continue;
    sources.set(source.id, source);
    for (const claim of listOf(source.claims)) {
      if (typeof claim?.id === 'string') claims.set(claim.id, { status: claim.status, expert: source.expert ?? null, appliesTo: listOf(claim.applies_to) });
    }
  }
  return { sources, claims };
}

// ---------------------------------------------------------------------------------------------------------------
// V6: coverage [TAX T11]

function runV6(s, sink) {
  if (!needTaxonomy(s, sink) || !needDb(s, sink)) return null;
  const report = coverageReport({ entries: s.entries }, s.taxonomy);
  const record = s.pendingSlices.length > 0 ? sink.pend : sink.error;
  const suffix = s.pendingSlices.length > 0 ? ' (slices are pending, so this may change)' : '';
  for (const unit of report.units.filter((u) => !u.pass)) {
    const missing = unit.failures.map((f) => CONDITION_TEXT[f]).join('; ');
    record('COVERAGE_UNIT', `${unit.unit} fails ${unit.failures.join(', ')}: ${missing}. Options: ${unit.options.join(', ') || 'none'}; classes: ${unit.classes.join(', ') || 'none'}${suffix}.`, {
      details: { unit: unit.unit, options: unit.options, classes: unit.classes, failures: unit.failures },
    });
  }
  for (const failure of report.scope.failures) {
    const [rule, value] = failure.split(':');
    const text = rule === 'S1' ? `no active resolved entry uses the class ${value}` : `no active resolved entry has skill ${value}`;
    record('COVERAGE_SCOPE', `Scope ${rule} fails: ${text}${suffix}.`, { details: { failure } });
  }
  return report;
}

const CONDITION_TEXT = {
  C1: 'fewer than the minimum number of options',
  C2: 'fewer than the minimum number of equipment classes',
  C3: 'no low-skill joint-friendly option',
  C4: 'no option available with the minimal kit',
};

// ---------------------------------------------------------------------------------------------------------------
// V7: mapping [TAX T3]

function runV7(s, sink) {
  if (!needTaxonomy(s, sink) || !needDb(s, sink)) return null;
  const report = mappingCheck({ entries: s.entries }, s.taxonomy, { catalog: s.catalog, library: s.library });
  for (const problem of report.errors) sink.take(problem, sink.errors);
  for (const problem of report.warnings) sink.take(problem, sink.warnings);
  return report;
}

// ---------------------------------------------------------------------------------------------------------------
// V8: note texts, the parts of a note its cautions replace (section 10.1) and the worst-case trial render (10.2)

function runV8(s, sink) {
  if (!needTaxonomy(s, sink) || !needDb(s, sink)) return;
  for (const entry of s.entries) checkNoteLengths(entry, sink);
  for (const entry of s.entries) checkNoteReplaces(entry, sink);
  for (const entry of s.entries) checkCautionLoadWording(entry, sink);
  for (const entry of s.entries) checkFailureSupport(entry, sink);
  const textRules = ruleValues(s, V8_TEXT_RULE_KEYS, sink, 'the note character rules of V8');
  if (textRules !== null) for (const entry of s.entries) checkNoteCharacters(entry, textRules, sink);
  const renderer = rendererFor(s, sink);
  if (renderer === null) return;
  for (const entry of s.entries) {
    if (entry.status !== 'active') continue;
    trialRender(entry, s, renderer, textRules, sink);
  }
}

function checkNoteLengths(entry, sink) {
  const error = (code, message) => sink.error(code, `${entry.id}: ${message}`, { entryId: entry.id });
  const setup = entry.note?.setup;
  if (typeof setup !== 'string' || noteLength(setup) > NOTE_SETUP_MAX) error('NOTE_LENGTH', `note.setup must be at most ${NOTE_SETUP_MAX} characters.`);
  listOf(entry.note?.cues).forEach((cue, i) => {
    if (typeof cue !== 'string' || noteLength(cue) > NOTE_CUE_MAX) error('NOTE_LENGTH', `note.cues[${i}] must be at most ${NOTE_CUE_MAX} characters.`);
  });
  for (const caution of listOf(entry.cautions)) {
    if (typeof caution?.noteText !== 'string' || noteLength(caution.noteText) > CAUTION_NOTE_MAX) {
      error('NOTE_LENGTH', `the noteText of the caution ${String(caution?.id)} must be at most ${CAUTION_NOTE_MAX} characters.`);
    }
  }
}

/**
 * DESIGN.md 10.1 (D-054; review finding P3-05): a caution's `noteReplaces` names parts of its entry's note, "setup" or
 * one of the entry's cues by position ("cue1" to "cueN"), and the cues that no caution of the entry replaces are at
 * least two. The renderer leaves a replaced part out while its caution is in the slot's caution set and never puts a
 * replaced cue back to make two; any of an entry's cautions can share a slot's caution set (one per reported region it
 * loads), so the bound counts the replacements of all of them. A part the note does not have would make the render
 * throw, which C14 then blocks, so it is refused here first.
 */
function checkNoteReplaces(entry, sink) {
  const error = (code, message) => sink.error(code, `${entry.id}: ${message}`, { entryId: entry.id });
  const cueCount = listOf(entry.note?.cues).length;
  const replacedCues = new Set();
  for (const caution of listOf(entry.cautions)) {
    const parts = caution?.noteReplaces;
    if (parts === undefined) continue;
    if (!Array.isArray(parts)) {
      error('NOTE_REPLACES_PART', `the noteReplaces of the caution ${String(caution?.id)} is not a list of note parts.`);
      continue;
    }
    for (const part of parts) {
      if (part === NOTE_REPLACES_SETUP) continue;
      const cue = typeof part === 'string' ? NOTE_REPLACES_CUE.exec(part) : null;
      if (cue !== null && Number(cue[1]) <= cueCount) {
        replacedCues.add(Number(cue[1]));
      } else {
        error('NOTE_REPLACES_PART', `the caution ${String(caution?.id)} replaces ${JSON.stringify(part)}, which is not "setup" or one of its ${cueCount} cues ("cue1" to "cue${cueCount}"), so its note cannot be rendered.`);
      }
    }
  }
  const left = cueCount - replacedCues.size;
  if (replacedCues.size > 0 && left < HOW_MIN_CUES) {
    error('NOTE_REPLACES_CUES', `its cautions together replace ${[...replacedCues].sort((a, b) => a - b).map((i) => `cue${i}`).join(', ')}, which could leave ${left} of its ${cueCount} cues on the HOW line; at least ${HOW_MIN_CUES} must stay (DESIGN.md 10.1, R-08-011).`);
  }
}

/**
 * DESIGN.md 10.1 (D-054; review finding P3-12): a caution's noteText gives technique, range or setup and never an
 * unconditional load instruction. The load, the reps and the sets are the prescription's: the set rows in Hevy, the DO
 * line's range and effort target, an overlay's " Lighter this week.", and the engine already lowers them for an
 * injury (the injury reserve, C2; the PAIN proposals). So "Lighter weight, no rocking." beside the unchanged set rows
 * reads as a contradiction. Wording about the load, reps or sets ("lighter", "light", "less added load", "small jumps",
 * "add weight slowly", "fewer reps", "more assistance", "thicker band") is accepted only as a condition written after
 * it in the same clause ("No rocking; lighter if it aches."), which the set rows never contradict. Clauses end at a
 * comma, semicolon, colon or full stop, so "Lighter dumbbells or straps." and "If it aches, go lighter." are refused.
 */
function checkCautionLoadWording(entry, sink) {
  for (const caution of listOf(entry.cautions)) {
    const found = unconditionalLoadWording(caution?.noteText);
    if (found.length === 0) continue;
    sink.error(
      'NOTE_LOAD_INSTRUCTION',
      `${entry.id}: the noteText of the caution ${String(caution?.id)} gives a load instruction without a condition after it (${found.map((w) => JSON.stringify(w)).join(', ')}); a caution gives technique, range or setup, and advice about the load reads as a condition, such as "lighter if it aches" (DESIGN.md 10.1, D-054).`,
      { entryId: entry.id },
    );
  }
}

/** The load, rep or set wording of `text` that no "if" after it in the same clause makes conditional. */
function unconditionalLoadWording(text) {
  if (typeof text !== 'string') return [];
  const found = [];
  for (const clause of text.split(CLAUSE_MARKS)) {
    for (const pattern of LOAD_WORDING) {
      const match = pattern.exec(clause);
      if (match !== null && !CONDITION.test(clause.slice(match.index + match[0].length))) found.push(match[0]);
    }
  }
  return found;
}

/**
 * DESIGN.md 6a V8 (Stage 6 P8-F04; §6 failure only on low-risk work): an entry whose `failure.lowRisk` is true rests
 * that rating on its failure procedure, so a support the procedure or the setup names (`failureSupports`) must be on the
 * note the lifter reads beside "last set to failure": in `note.setup` or the first two cues, the parts every compaction
 * level keeps (10.2), and not in a part a caution of the entry replaces unless that caution's own text names it too
 * (10.1 `noteReplaces`). "Dumbbell in hand, foot on a step" beside a one-legged calf raise to failure whose rating
 * needs a hand on the wall is refused.
 */
function checkFailureSupport(entry, sink) {
  if (entry.failure?.lowRisk !== true) return;
  const supports = failureSupports(entry);
  if (supports.length === 0) return;
  const kept = keptNoteParts(entry);
  for (const alternatives of supports) {
    const names = (text) => alternatives.some((word) => new RegExp(`\\b${word}\\b`, 'i').test(text));
    if (kept.some((variants) => variants.every(names))) continue;
    sink.error(
      'NOTE_FAILURE_SUPPORT',
      `${entry.id}: its low-risk failure rests on ${alternatives.map((w) => JSON.stringify(w)).join(' or ')} (failure.note or coaching.setup), which neither note.setup nor its first two cues name, so the note beside "last set to failure" drops the support (DESIGN.md 6a V8, Stage 6 P8-F04).`,
      { entryId: entry.id },
    );
  }
}

/** The supports a low-risk failure rests on, each a list of alternative words (see SUPPORT_PHRASE, SAFETY_STOPS). */
function failureSupports(entry) {
  const out = [];
  const seen = new Set();
  const add = (words) => {
    const key = [...words].sort().join('|');
    if (!seen.has(key)) {
      seen.add(key);
      out.push(words);
    }
  };
  for (const text of [entry.failure?.note, entry.coaching?.setup]) {
    if (typeof text !== 'string') continue;
    for (const match of text.matchAll(SUPPORT_PHRASE)) add([match[1], match[2]].filter(Boolean).map((w) => w.toLowerCase()));
  }
  if (typeof entry.failure?.note === 'string' && SAFETY_STOPS.test(entry.failure.note)) add(SAFETY_STOPS_WORDS);
  return out;
}

/**
 * note.setup and the first two cues, each as the texts the lifter may read in its place: the part itself, and the
 * text of each caution that replaces it, which stands there while that caution applies. A part carries a support only
 * when every one of its texts names it.
 */
function keptNoteParts(entry) {
  const replacers = (part) => listOf(entry.cautions).filter((c) => listOf(c?.noteReplaces).includes(part)).map((c) => String(c?.noteText ?? ''));
  const parts = [['setup', entry.note?.setup], ...listOf(entry.note?.cues).slice(0, HOW_MIN_CUES).map((cue, i) => [`cue${i + 1}`, cue])];
  return parts.filter(([, text]) => typeof text === 'string').map(([part, text]) => [text, ...replacers(part)]);
}

function checkNoteCharacters(entry, textRules, sink) {
  const texts = [
    ['note.setup', entry.note?.setup],
    ...listOf(entry.note?.cues).map((cue, i) => [`note.cues[${i}]`, cue]),
    ...listOf(entry.cautions).map((caution) => [`the noteText of the caution ${String(caution?.id)}`, caution?.noteText]),
  ];
  for (const [where, text] of texts) {
    for (const finding of textFindings(text, textRules)) sink.error(finding.code, `${entry.id}: ${where} ${finding.message}`, { entryId: entry.id });
  }
}

function textFindings(text, textRules) {
  if (typeof text !== 'string') return [];
  const out = [];
  for (const ch of listOf(textRules['notes.forbiddenChars'])) {
    if (typeof ch === 'string' && ch !== '' && text.includes(ch)) out.push({ code: 'NOTE_FORBIDDEN_CHAR', message: `contains ${JSON.stringify(ch)}, which notes never contain.` });
  }
  for (const marker of listOf(textRules['notes.markupMarkers'])) {
    if (typeof marker === 'string' && marker !== '' && text.includes(marker)) out.push({ code: 'NOTE_MARKUP', message: `contains the Markdown marker ${JSON.stringify(marker)}.` });
  }
  return out;
}

function rendererFor(s, sink) {
  if (NOTES_MODULE.module === null) {
    if (NOTES_MODULE.missing) sink.pend('NOTES_RENDERER_PENDING', `The worst-case note render waits for ${NOTES_MODULE.file} (${NOTES_MODULE.owner}), which has not landed.`);
    else sink.error('NOTES_RENDERER_BROKEN', `${NOTES_MODULE.file} could not be loaded: ${NOTES_MODULE.message}`);
    return null;
  }
  const values = ruleValues(s, V8_RENDER_RULE_KEYS, sink, 'the worst-case note render of V8');
  if (s.notesEn === null) {
    sink.pend('NOTES_PHRASEBOOK_PENDING', 'The worst-case note render waits for the English phrasebook data/notes/en.json (S4-12).');
    return null;
  }
  if (values === null) return null;
  const reserve = values['effort.injuryExtraRir'];
  if (!isObject(reserve) || !Number.isInteger(reserve.atStress) || !Number.isInteger(reserve.add)) {
    sink.error('RULES_VALUE', 'The rules value effort.injuryExtraRir is not {atStress, add} with whole numbers, so the worst-case note render of V8 did not run.', { file: 'data/rules.json' });
    return null;
  }
  return { render: NOTES_MODULE.module.renderExerciseNote, values, R: s.rules.rulesObject };
}

function trialRender(entry, s, renderer, textRules, sink) {
  const swapTitles = worstSwapTitles(entry, s);
  if (swapTitles === null) {
    sink.pend('NOTE_SWAPS_PENDING', `${entry.id}: a swap target lies in a pending slice, so the worst-case note cannot be rendered yet.`, { entryId: entry.id });
    return;
  }
  const budget = renderer.values['notes.exerciseBudgetChars'];
  const variants = worstCaseVariants(entry, s, renderer.values);
  if (variants.length === 0) {
    sink.error('NOTE_RENDER_INPUTS', `${entry.id}: no worst-case note could be built; it needs ${worstCaseNeeds(entry)}.`, { entryId: entry.id });
    return;
  }
  let worst = null;
  let worstWithStop = null;
  let layoutReported = false;
  let textReported = false;
  for (const variant of variants) {
    for (const safetyLine of [false, true]) {
      let result;
      // The STOP-room warning measures the plain STOP line: the breathing rule's longer one (10.1) more often goes on
      // another exercise or outside the budget, as 10.1's placement provides, which is no fault of the entry.
      const breathing = safetyLine ? false : variant.ctx.breathing;
      try {
        result = renderer.render(variant.slot, { ...variant.ctx, breathing, swaps: swapTitles, safetyLine, phrasebook: s.notesEn, R: renderer.R });
      } catch (thrown) {
        sink.error('NOTE_RENDER_FAILED', `${entry.id}: the trial render failed (${messageOf(thrown)}).`, { entryId: entry.id, details: variant.describe });
        return;
      }
      if (!isObject(result) || typeof result.text !== 'string') {
        sink.error('NOTE_RENDER_FAILED', `${entry.id}: the trial render returned no note text.`, { entryId: entry.id });
        return;
      }
      const length = typeof result.length === 'number' ? result.length : noteLength(result.text);
      const over = result.overBudget === true || length > budget;
      if (!layoutReported && !hasNoteLayout(result, safetyLine)) {
        layoutReported = true;
        sink.error('NOTE_LAYOUT', `${entry.id}: the rendered note does not have the lines ${[...NOTE_LABELS, ...(safetyLine ? [SAFETY_LABEL] : [])].join(', ')} in that order.`, { entryId: entry.id, details: variant.describe });
      }
      if (!textReported && textRules !== null) {
        const findings = textFindings(result.text, textRules);
        if (findings.length > 0) {
          textReported = true;
          sink.error(findings[0].code, `${entry.id}: the rendered note ${findings[0].message}`, { entryId: entry.id, details: variant.describe });
        }
      }
      const measured = { length, level: result.level, over, ...variant.describe, breathing };
      if (safetyLine) {
        if (over && (worstWithStop === null || length > worstWithStop.length)) worstWithStop = measured;
      } else if (worst === null || (over && !worst.over) || (over === worst.over && length > worst.length)) {
        worst = measured;
      }
    }
  }
  if (worst?.over) {
    sink.error('NOTE_OVER_BUDGET', `${entry.id}: its worst-case note is ${worst.length} characters at the deepest compaction level (${worst.unit}), over the ${budget}-character budget.`, { entryId: entry.id, details: worst });
  } else if (worstWithStop !== null) {
    sink.warn('NOTE_NO_ROOM_FOR_STOP', `${entry.id}: its worst-case note leaves no room for the STOP line (${worstWithStop.length} characters with it, ${worstWithStop.unit}); the STOP line then goes on another exercise.`, { entryId: entry.id, details: worstWithStop });
  }
}

/**
 * The inputs of the worst-case render of DESIGN.md 6a V8 and 10.2: every caution the entry can carry (its region
 * under stress), the find-your-working-weight and the calibration instruction (none for the load class none), 5 sets,
 * in kg and in lb, and every prescription of `prescriptionShapes`; "per side" and "per dumbbell" follow from the entry.
 * A hold or a carry with a region at `effort.injuryExtraRir.atStress` or more carries the injury reserve in every
 * variant (its slot's `extraRir`, which 10.1's reserve phrase states on the DO line; 8.1 change 133), since the phrase
 * only lengthens the note. The longest result is the worst case.
 */
function worstCaseVariants(entry, s, values) {
  const loadClass = loadClassFor(entry, s.ix);
  const shapes = prescriptionShapes(entry, values);
  const cautions = listOf(entry.cautions).filter((c) => (Number(entry.joints?.[c?.region]) || 0) >= 1);
  const cautionChoices = cautions.length > 0 ? cautions : [null];
  const extraRir = reserveOf(entry, s.ix.jointRegions, values['effort.injuryExtraRir']);
  const variants = [];
  for (const unit of UNITS) {
    const grid = cGrid(values['startingLoad.defaultGrids']?.[loadClass]?.[unit], unit);
    const steps = loadClass === 'none' || grid === null ? [null] : stepChoices(grid);
    const instructions = loadClass === 'none' ? [null] : ['find_working_weight', 'calibrate'];
    for (const shape of shapes) {
      for (const step of steps) {
        for (const instruction of instructions) {
          for (const caution of cautionChoices) variants.push(variantFor(entry, { unit, grid, step, instruction, caution, shape, extraRir }));
        }
      }
    }
  }
  return variants;
}

/** The injury reserve a hold or a carry shows in words (10.1, C2): `add` when a region is at `atStress` or more. */
function reserveOf(entry, regions, injuryExtraRir) {
  const type = entry.hevy?.type;
  if (type !== 'duration' && !CARRY_TYPES.has(type)) return 0;
  const stressed = regions.some((region) => (Number(entry.joints?.[region]) || 0) >= injuryExtraRir.atStress);
  return stressed ? Math.max(0, injuryExtraRir.add) : 0;
}

/**
 * The prescriptions an entry's note can show, by the method its type gets (progression design 2.3, generator 2.7). A
 * hold (`duration`) shows seconds up to `durationCapSec`; a carry shows a distance (`short_distance_weight`) or a
 * duration (`weight_duration`) up to its cap, with no reps and no RIR, and its base, half the cap rounded down to
 * `progression.carry`'s step (2.23); both are measured at the cap and one step below it. Any other type shows each of
 * its ranges with each goal's effort and rest under its coached method (`double` when that method belongs to another
 * type), and a `main` `weight_reps` entry, whatever its equipment, also the top-set DO line, since `top_backoff` takes
 * every such lift (progression design 2.3, generator 2.7; DESIGN.md 6a `role` and V8, 10.2). An entry coached with
 * `top_backoff` shows the top-set DO line only.
 */
function prescriptionShapes(entry, values) {
  const defaults = GOALS.map((goal) => entry.coaching?.defaults?.[goal]).filter(isObject);
  const type = entry.hevy?.type;
  if (type === 'duration') return holdShapes(entry.durationCapSec, values['progression.durationStepSec'], defaults);
  if (CARRY_TYPES.has(type)) return carryShapes(entry, values['progression.carry'], defaults);
  const method = REP_METHODS.has(entry.coaching?.progression) ? entry.coaching.progression : 'double';
  const ranges = uniqueRanges([...defaults.map((d) => d.repRange), ...listOf(entry.coaching?.rangeAlternatives)]);
  const efforts = defaults.filter((d) => isRange(d.rir, 0));
  const shapes = method === 'top_backoff' ? [] : straightShapes(method, ranges, efforts);
  if (method === 'top_backoff' || (entry.role === 'main' && type === 'weight_reps')) shapes.push(topBackoffShape(values['rx.topBackoff']));
  return shapes;
}

const NO_PRESCRIPTION = Object.freeze({ repRange: null, rir: null, topSet: null, backoff: null, durationSec: null, distanceM: null, base: null });

function straightShapes(scheme, ranges, efforts) {
  const shapes = [];
  for (const range of ranges) {
    for (const effort of efforts) shapes.push({ ...NO_PRESCRIPTION, scheme, repRange: range, rir: effort.rir, restSec: effort.restSec });
  }
  return shapes;
}

function topBackoffShape(topBackoff) {
  return {
    ...NO_PRESCRIPTION,
    scheme: 'top_backoff',
    repRange: topBackoff?.top,
    rir: topBackoff?.topRir,
    restSec: listOf(topBackoff?.restSec)[0],
    topSet: { repRange: topBackoff?.top, target: listOf(topBackoff?.top)[0] },
    backoff: { sets: WORST_CASE_SETS - 1, repRange: topBackoff?.backoff, rir: topBackoff?.backoffRir },
  };
}

function holdShapes(cap, stepSec, defaults) {
  if (!isPositive(cap) || !isPositive(stepSec)) return [];
  const shapes = [];
  for (const durationSec of capAndStepBelow(cap, stepSec)) {
    for (const d of defaults) shapes.push({ ...NO_PRESCRIPTION, scheme: 'duration', rir: isRange(d.rir, 0) ? d.rir : null, restSec: d.restSec, durationSec });
  }
  return shapes;
}

function carryShapes(entry, carry, defaults) {
  const byDistance = entry.hevy?.type === 'short_distance_weight';
  const cap = byDistance ? entry.distanceCapM : entry.durationCapSec;
  const step = byDistance ? carry?.distanceStepM : carry?.durationStepSec;
  if (!isPositive(cap) || !isPositive(step)) return [];
  const field = byDistance ? 'distanceM' : 'durationSec';
  const base = { sets: WORST_CASE_SETS, [field]: Math.floor(cap / 2 / step) * step };
  const shapes = [];
  for (const amount of capAndStepBelow(cap, step)) {
    for (const restSec of new Set(defaults.map((d) => d.restSec))) shapes.push({ ...NO_PRESCRIPTION, scheme: 'carry', restSec, [field]: amount, base });
  }
  return shapes;
}

function capAndStepBelow(cap, step) {
  return cap - step > 0 ? [cap, cap - step] : [cap];
}

function worstCaseNeeds(entry) {
  const type = entry.hevy?.type;
  if (type === 'duration') return 'a durationCapSec above 0, coaching.defaults and the rules value progression.durationStepSec';
  if (CARRY_TYPES.has(type)) return `a ${type === 'short_distance_weight' ? 'distanceCapM' : 'durationCapSec'} above 0, coaching.defaults and the rules value progression.carry`;
  return 'valid coaching.defaults rep ranges and RIR';
}

function variantFor(entry, v) {
  const { shape } = v;
  const reps = shape.scheme !== 'duration' && shape.scheme !== 'carry';
  const [lo, hi] = isRange(shape.repRange) ? shape.repRange : [1, 1];
  const effort = isRange(shape.rir, 0) ? { rirMin: shape.rir[0], rirMax: shape.rir[1] } : reps ? { rirMin: 0, rirMax: 0 } : null;
  const load = v.instruction === 'calibrate' && v.step !== null ? v.step.fromC : null;
  const nextLoad = v.step === null ? null : v.step.fromC + v.step.stepC;
  const rx = {
    load,
    sets: WORST_CASE_SETS,
    repRange: reps ? [lo, hi] : null,
    target: reps ? lo : null,
    effort,
    topSet: shape.topSet,
    backoff: shape.backoff === null ? null : { ...shape.backoff, load },
    durationSec: shape.durationSec,
    distanceM: shape.distanceM,
    ...(shape.base === null ? {} : { base: shape.base }),
    next: nextLoad === null ? null : reps ? { allSetsAt: hi, load: nextLoad, restartAt: lo } : { allSetsAt: null, load: nextLoad, restartAt: null },
    grid: v.grid,
    restSeconds: shape.restSec,
  };
  const rir = reps ? effort.rirMax : null;
  const instruction =
    v.instruction === 'find_working_weight'
      ? { kind: 'find_working_weight', reps: reps ? Math.floor((lo + hi) / 2) : null, rir }
      : v.instruction === 'calibrate'
        ? { kind: 'calibrate', upIfRepsAbove: reps ? hi : null, downIfRepsBelow: reps ? lo : null, rir, step: v.step === null ? null : v.step.display }
        : null;
  const cautionIds = v.caution === null ? [] : [v.caution.id];
  const slot = {
    key: 'A0',
    entryId: entry.id,
    templateId: entry.hevy?.templateId ?? null,
    templateType: entry.hevy?.type ?? null,
    trackId: 'tr-trial-1',
    managed: true,
    noteMode: 'generated',
    origin: { slotType: 'anchor' },
    scheme: shape.scheme,
    warmups: [],
    restSeconds: shape.restSec,
    supersetGroup: null,
    cautionIds,
    extraRir: v.extraRir,
    alternatives: [],
    because: 'tier',
    clearedRegions: [],
  };
  // The breathing rule (10.1, Stage 6 P6F-01) only lengthens a note (a braced lift's DO line, the STOP line), so the
  // worst case carries it wherever it can apply: under a medical reason, which never takes a top set (8.12, D-052).
  const breathing = shape.scheme !== 'top_backoff';
  return {
    slot,
    ctx: {
      entry,
      rx,
      unit: v.unit,
      instruction,
      cautionIds,
      stressByRegion: v.caution === null ? {} : { [v.caution.region]: entry.joints[v.caution.region] },
      breathing,
      carried: {},
    },
    describe: {
      unit: v.unit,
      scheme: shape.scheme,
      repRange: rx.repRange,
      durationSec: shape.durationSec,
      distanceM: shape.distanceM,
      instruction: v.instruction,
      caution: v.caution?.id ?? null,
      step: v.step?.display ?? null,
      reserve: v.extraRir > 0,
      breathing,
    },
  };
}

function worstSwapTitles(entry, s) {
  const titles = [];
  for (const swap of listOf(entry.swaps)) {
    const target = s.byId.get(swap?.entryId);
    if (target === undefined) {
      if (s.pendingSlices.length > 0) return null;
      continue;
    }
    const title = target.hevy?.status === 'resolved' ? target.hevy.title : target.hevy?.customTitle;
    if (typeof title === 'string' && !titles.includes(title)) titles.push(title);
  }
  return titles.sort((a, b) => noteLength(b) - noteLength(a) || (a < b ? -1 : a > b ? 1 : 0)).slice(0, 2);
}

function hasNoteLayout(result, safetyLine) {
  const labels = [...NOTE_LABELS, ...(safetyLine ? [SAFETY_LABEL] : [])];
  if (!isObject(result.lines)) return false;
  const keys = Object.keys(result.lines);
  if (keys.length !== labels.length || !labels.every((label, i) => keys[i] === label)) return false;
  const lines = labels.map((label) => result.lines[label]);
  return lines.every((line) => typeof line === 'string' && line !== '') && result.text === lines.join('\n');
}

function cGrid(grid, unit) {
  if (Array.isArray(grid)) {
    const loads = [...new Set(grid.filter((v) => typeof v === 'number').map(toC))].sort((a, b) => a - b);
    return loads.length > 1 ? { kind: 'list', unit, loads } : null;
  }
  if (isObject(grid) && typeof grid.step === 'number' && grid.step > 0) {
    return { kind: 'linear', unit, base: toC(typeof grid.min === 'number' ? grid.min : 0), step: toC(grid.step), max: typeof grid.max === 'number' ? toC(grid.max) : null };
  }
  return null;
}

function stepChoices(grid) {
  if (grid.kind === 'linear') return [{ fromC: grid.base + grid.step, stepC: grid.step, display: grid.step / 100 }];
  const byStep = new Map();
  for (let i = 0; i + 1 < grid.loads.length; i += 1) {
    const stepC = grid.loads[i + 1] - grid.loads[i];
    if (!byStep.has(stepC)) byStep.set(stepC, { fromC: grid.loads[i], stepC, display: stepC / 100 });
  }
  return [...byStep.values()];
}

function defaultStep(grid) {
  if (Array.isArray(grid)) {
    const loads = [...new Set(grid.filter((v) => typeof v === 'number').map(toC))].sort((a, b) => a - b);
    if (loads.length < 2) return null;
    return Math.min(...loads.slice(1).map((load, i) => load - loads[i])) / 100;
  }
  return isObject(grid) && typeof grid.step === 'number' ? grid.step : null;
}

function toC(value) {
  return Math.round(value * 100);
}

function uniqueRanges(ranges) {
  const seen = new Set();
  const out = [];
  for (const range of ranges) {
    if (!isRange(range)) continue;
    const key = `${range[0]}-${range[1]}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push([range[0], range[1]]);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// V9: size

function runV9(s, sink) {
  if (!needDb(s, sink)) return;
  const active = s.entries.filter((entry) => entry.status === 'active').length;
  if (s.pendingSlices.length > 0) {
    sink.pend('SIZE_INCOMPLETE', `${active} active entries are loaded so far; the count is final once the pending slices exist.`, { details: { active } });
  } else if (active < SIZE_MIN || active > SIZE_MAX) {
    sink.warn('SIZE_OUTSIDE_RANGE', `The database has ${active} active entries; BRIEF §5 asks for roughly ${SIZE_MIN} to ${SIZE_MAX}.`, { details: { active } });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// V10: the rules file loads (4.8) and its sources pass checkRuleSources

function runV10(s, sink) {
  if (RULES_MODULE.module === null) {
    if (RULES_MODULE.missing) sink.pend('RULES_LOADER_PENDING', `V10 waits for ${RULES_MODULE.file} (${RULES_MODULE.owner}), which has not landed.`);
    else sink.error('RULES_LOADER_BROKEN', `${RULES_MODULE.file} could not be loaded: ${RULES_MODULE.message}`);
    return;
  }
  const { rules } = s;
  if (rules.error !== null) {
    sink.error(typeof rules.error.code === 'string' ? rules.error.code : 'RULES_INVALID', `The rules file does not load: ${messageOf(rules.error)}`, {
      file: 'data/rules.json',
      details: isObject(rules.error.details) ? rules.error.details : undefined,
    });
    return;
  }
  if (rules.view === null) {
    sink.pend('RULES_FILE_PENDING', 'V10 waits for the rules file data/rules.json, which does not exist yet.');
    return;
  }
  if (!rules.loaded) {
    for (const error of validateJson(loadSchema('rules'), rules.raw, { rootPath: 'rules' })) {
      sink.error('RULES_SCHEMA', `${error.path} ${error.message}.`, { file: 'data/rules.json', path: error.path });
    }
    sink.error(
      'RULES_NOT_FROM_LOADER',
      'The rules were given as the file\'s content, not as the Rules object of engine/rules/load.mjs, so V10 cannot tell that the file loads with its cross-key checks (DESIGN.md 4.8); give the Rules object of loadRules, with the content as rulesRaw (db-validate does).',
      { file: 'data/rules.json' },
    );
  }
  if (s.registry === null) {
    sink.error('INPUT_MISSING', 'No evidence registry was given, so the rule sources cannot be checked.');
    return;
  }
  if (rules.raw === null) {
    sink.error(
      'RULES_RAW_MISSING',
      'The rules file\'s content was not given beside the Rules object (rulesRaw), so checkRuleSources cannot compare the registry version the file names (registryVersion), which a Rules object does not carry; give the content as rulesRaw (db-validate does).',
      { file: 'data/rules.json' },
    );
    return;
  }
  for (const found of listOf(RULES_MODULE.module.checkRuleSources(rules.raw, s.registry))) {
    const problem = isObject(found) ? found : {};
    const message = typeof found === 'string' ? found : typeof problem.message === 'string' ? problem.message : JSON.stringify(found);
    sink.error(nonEmptyString(problem.code) ? problem.code : 'RULE_SOURCE', `data/rules.json: ${message}`, {
      file: 'data/rules.json',
      path: typeof problem.path === 'string' ? problem.path : undefined,
      details: isObject(problem.details) ? problem.details : undefined,
    });
  }
}

function rulesInput(x) {
  const error = x.rulesError instanceof Error ? x.rulesError : null;
  const given = isObject(x.rules) ? x.rules : null;
  const rawGiven = isObject(x.rulesRaw) ? x.rulesRaw : null;
  if (given !== null && typeof given.get === 'function') {
    const raw = rawGiven ?? (isObject(given.parameters) ? given : null);
    return { view: (key) => given.get(key), raw, loaded: true, error, rulesObject: given };
  }
  const raw = given !== null && isObject(given.parameters) ? given : rawGiven !== null && isObject(rawGiven.parameters) ? rawGiven : null;
  if (raw === null) return { view: null, raw: null, loaded: false, error, rulesObject: null };
  const valueOf = (key) => {
    if (!Object.hasOwn(raw.parameters, key) || !isObject(raw.parameters[key])) throw new Error(`the rules file has no key ${key}`);
    return raw.parameters[key].value;
  };
  const rulesObject = {
    version: raw.rulesVersion,
    hash: contentHash(raw),
    get: valueOf,
    meta: (key) => {
      valueOf(key);
      return raw.parameters[key];
    },
  };
  return { view: valueOf, raw, loaded: false, error, rulesObject };
}

function ruleValues(s, keys, sink, purpose) {
  if (s.rules.error !== null) {
    const code = typeof s.rules.error.code === 'string' ? s.rules.error.code : null;
    sink.error('RULES_UNREADABLE', `${purpose} need the rules file, which does not load${code === null ? '' : ` (${code})`}: ${messageOf(s.rules.error)}`, {
      file: 'data/rules.json',
      details: code === null ? undefined : { loaderCode: code },
    });
    return null;
  }
  if (s.rules.view === null) {
    sink.pend('RULES_FILE_PENDING', `${purpose} wait for the rules file data/rules.json.`);
    return null;
  }
  const values = {};
  for (const key of keys) {
    try {
      values[key] = s.rules.view(key);
    } catch (thrown) {
      sink.error('RULES_KEY_MISSING', `${purpose} need the rules key ${key}: ${messageOf(thrown)}`);
      return null;
    }
    if (values[key] === undefined) {
      sink.error('RULES_KEY_MISSING', `${purpose} need the rules key ${key}, which has no value.`);
      return null;
    }
  }
  return values;
}

// ---------------------------------------------------------------------------------------------------------------
// V11: the evidence registry's own rules (data/evidence/README.md, "Before committing")

function runV11(s, sink) {
  const registry = s.registry;
  if (registry === null) {
    sink.error('INPUT_MISSING', 'No evidence registry was given, so V11 cannot run.');
    return;
  }
  const file = { file: 'data/evidence/registry.json' };
  const error = (code, message) => sink.error(code, message, file);
  const vocabulary = new Set(listOf(registry.applies_to_vocabulary));
  if (!Array.isArray(registry.applies_to_vocabulary)) error('REGISTRY_FORM', 'The registry has no applies_to_vocabulary list.');
  if (!Array.isArray(registry.sources)) {
    error('REGISTRY_FORM', 'The registry has no sources list.');
    return;
  }
  const sourceIds = new Set();
  const claimIds = new Set();
  for (const source of registry.sources) {
    const id = typeof source?.id === 'string' ? source.id : '(no id)';
    const where = `The source ${id}`;
    if (!SOURCE_ID.test(id)) error('SOURCE_ID', `${where} does not have the form SRC-<author>-<year>[-<suffix>].`);
    if (sourceIds.has(id)) error('SOURCE_ID_REPEATED', `${where} appears more than once.`);
    sourceIds.add(id);
    if (!REGISTRY_TYPES.includes(source?.type)) error('SOURCE_TYPE', `${where} has the type ${JSON.stringify(source?.type)}, which is not in the README's list.`);
    if (!REGISTRY_ACCESS.includes(source?.access)) error('SOURCE_ACCESS', `${where} has the access ${JSON.stringify(source?.access)}, which is not in the README's list.`);
    if (!(Number.isInteger(source?.evidence_level) && source.evidence_level >= 1 && source.evidence_level <= 4)) error('SOURCE_LEVEL', `${where} needs an evidence_level of 1 to 4.`);
    if (typeof source?.preprint !== 'boolean') error('SOURCE_PREPRINT', `${where} needs preprint true or false.`);
    if (typeof source?.url !== 'string' || !WEB_URL.test(source.url)) error('SOURCE_URL', `${where} needs a URL where it can be opened.`);
    if (source?.expert !== null && !EXPERTS.includes(source?.expert)) error('SOURCE_EXPERT', `${where} names the expert ${JSON.stringify(source?.expert)}; expert is null or one of ${EXPERTS.join(', ')}.`);
    const claims = listOf(source?.claims);
    const verification = isObject(source?.verification) ? source.verification : {};
    const recorded = listOf(verification.checked_by).length > 0 && isIsoDate(verification.checked_on) && listOf(verification.opened).length > 0;
    if (claims.some((claim) => claim?.status === 'verified') && !recorded) {
      error('SOURCE_VERIFICATION', `${where} has verified claims but does not record who verified it, when and what was opened (verification.checked_by, checked_on, opened).`);
    }
    for (const claim of claims) checkClaim(claim, id, vocabulary, claimIds, error);
  }
}

function checkClaim(claim, sourceId, vocabulary, claimIds, error) {
  const id = typeof claim?.id === 'string' ? claim.id : '(no id)';
  const where = `The claim ${id}`;
  if (!id.startsWith(`${sourceId}#`) || !CLAIM_NUMBER.test(id.slice(sourceId.length))) error('CLAIM_ID', `${where} of ${sourceId} must have the form ${sourceId}#<n>.`);
  if (claimIds.has(id)) error('CLAIM_ID_REPEATED', `${where} appears more than once.`);
  claimIds.add(id);
  if (!CLAIM_STATUSES.includes(claim?.status)) error('CLAIM_STATUS', `${where} has the status ${JSON.stringify(claim?.status)}; it must be verified, unverified or refuted.`);
  if (!CONFIDENCES.includes(claim?.confidence)) error('CLAIM_CONFIDENCE', `${where} has the confidence ${JSON.stringify(claim?.confidence)}; it must be high, moderate or low.`);
  if (!Array.isArray(claim?.applies_to)) error('CLAIM_APPLIES_TO', `${where} needs an applies_to list.`);
  for (const tag of listOf(claim?.applies_to)) {
    if (!vocabulary.has(tag)) error('CLAIM_APPLIES_TO', `${where} applies to ${JSON.stringify(tag)}, which is not in applies_to_vocabulary.`);
  }
  if (claim?.quote !== null && claim?.quote !== undefined) {
    const words = typeof claim.quote === 'string' ? claim.quote.trim().split(/\s+/).filter(Boolean).length : Infinity;
    if (words > MAX_QUOTE_WORDS) error('CLAIM_QUOTE', `${where} quotes more than ${MAX_QUOTE_WORDS} words.`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// V12: release record and stable ids

function runV12(s, sink) {
  if (!needDb(s, sink)) return;
  if (s.manifest === null) {
    sink.error('INPUT_MISSING', 'No manifest was given, so V12 cannot check the release record.');
    return;
  }
  if (s.pendingSlices.length > 0) {
    sink.pend('RELEASE_PENDING', 'V12 needs the whole database; slices are still pending.');
    return;
  }
  const manifest = s.manifest;
  const where = { file: 'data/exercises/manifest.json' };
  const hash = contentHash(s.entries);
  if (manifest.contentHash !== hash) {
    sink.error('RELEASE_HASH', `The manifest's contentHash ${String(manifest.contentHash)} is not the hash of the loaded entries (${hash}); changed content needs a new databaseVersion and release.`, { ...where, details: { manifest: manifest.contentHash ?? null, loaded: hash } });
  }
  const releases = listOf(manifest.releases);
  const last = releases.at(-1);
  if (!isObject(last) || last.databaseVersion !== manifest.databaseVersion || last.contentHash !== manifest.contentHash) {
    sink.error('RELEASE_RECORD', `The last item of releases must be {databaseVersion: ${String(manifest.databaseVersion)}, contentHash: ${String(manifest.contentHash)}}.`, where);
  }
  const versions = releases.map((release) => release?.databaseVersion);
  const repeated = [...new Set(versions.filter((v, i) => versions.indexOf(v) !== i))];
  if (repeated.length > 0) sink.error('RELEASE_VERSION_REPEATED', `The releases repeat the version ${repeated.join(', ')}; every release version is unique.`, where);
  const released = new Set(listOf(manifest.releasedIds));
  for (const id of released) {
    if (!s.byId.has(id)) sink.error('RELEASED_ID_MISSING', `The released id ${String(id)} is no longer an entry; a released id may be retired but never removed or renamed.`, { ...where, entryId: typeof id === 'string' ? id : undefined });
  }
  for (const entry of s.entries) {
    if (!released.has(entry.id)) sink.error('ENTRY_NOT_RELEASED', `${entry.id} is not in the manifest's releasedIds.`, { entryId: entry.id });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Loading for runDbValidate

/**
 * The three report loaders below turn any error of loading their file into a failure of its check, never a throw
 * (runDbValidate's contract; DESIGN.md 6a: a check that cannot run is a failure), as loadRulesForReport does for V10.
 */
function loadTaxonomyForReport(paths, root, loadProblems) {
  try {
    return loadTaxonomy(paths);
  } catch (error) {
    if (error instanceof EngineError && error.code === 'TAXONOMY_INVALID' && Array.isArray(error.details?.problems)) {
      try {
        return readJson(path.join(root, 'data', 'taxonomy.json'));
      } catch {
        // falls through to the load problem below
      }
    }
    loadProblems.push(makeProblem('V2', 'TAXONOMY_UNREADABLE', unreadableMessage('data/taxonomy.json', error), { file: 'data/taxonomy.json' }));
    return null;
  }
}

function loadDatabaseForReport(paths, taxonomy, allowPending, loadProblems) {
  try {
    return loadDatabase(paths, taxonomy, { allowPending, verify: false });
  } catch (error) {
    const details = error instanceof EngineError && isObject(error.details) ? error.details : {};
    const message = unreadableMessage(typeof details.file === 'string' ? details.file : 'data/exercises/', error);
    loadProblems.push(makeProblem('V1', 'DB_UNREADABLE', message, { file: details.file, slice: details.slice, entryId: details.entryId }));
    return null;
  }
}

function readOptional(file, check, loadProblems, required) {
  if (!fs.existsSync(file)) {
    if (required) loadProblems.push(makeProblem(check, 'FILE_MISSING', `${relative(file)} does not exist.`, { file: relative(file) }));
    return null;
  }
  try {
    return readJson(file);
  } catch (error) {
    loadProblems.push(makeProblem(check, 'FILE_UNREADABLE', unreadableMessage(relative(file), error), { file: relative(file) }));
    return null;
  }
}

/** An EngineError's own message; a system error names the file and its code; any other error its message. */
function unreadableMessage(file, error) {
  if (error instanceof EngineError) return error.message;
  if (typeof error?.code === 'string') return `The file ${file} cannot be read (${error.code}).`;
  return `${file} does not load: ${messageOf(error)}`;
}

/**
 * Any error of reading or loading the rules file becomes V10's failure, never a throw (runDbValidate's contract;
 * DESIGN.md 6a: a check that cannot run is a failure). An error that is not an EngineError (an unreadable file, or a
 * loader whose engine and schema disagree) is reported as RULES_INVALID with its message.
 */
function loadRulesForReport(paths, root) {
  const file = path.join(root, ...RULES_FILE);
  if (!fs.existsSync(file)) return { rules: null, rulesRaw: null, rulesError: null };
  let rulesRaw = null;
  try {
    rulesRaw = readJson(file);
  } catch (error) {
    return { rules: null, rulesRaw: null, rulesError: asRulesError(error, 'data/rules.json cannot be read') };
  }
  if (RULES_MODULE.module === null) return { rules: rulesRaw, rulesRaw, rulesError: null };
  try {
    return { rules: RULES_MODULE.module.loadRules(paths), rulesRaw, rulesError: null };
  } catch (error) {
    return { rules: rulesRaw, rulesRaw, rulesError: asRulesError(error, `${RULES_MODULE.file} could not load data/rules.json`) };
  }
}

function asRulesError(error, context) {
  if (error instanceof EngineError) return error;
  return new EngineError('RULES_INVALID', `${context}: ${messageOf(error)}`, { file: 'data/rules.json' });
}

// ---------------------------------------------------------------------------------------------------------------
// Helpers

/**
 * Parses a check list: `['V1', 'V3']`, `'V1:V3'` or `'V1,V3'` (any case). Absent means a full run (null).
 * @param {string[] | string | undefined | null} checks
 * @returns {string[] | null}
 * @throws {EngineError} USAGE
 */
function parseChecks(checks) {
  if (checks === undefined || checks === null) return null;
  const names = (Array.isArray(checks) ? checks : String(checks).split(/[:,]/)).map((c) => String(c).trim().toUpperCase()).filter((c) => c !== '');
  const unknown = names.filter((name) => !DB_CHECKS.includes(name));
  if (names.length === 0 || unknown.length > 0) {
    fail('USAGE', `--checks takes a colon-separated list of ${DB_CHECKS[0]} to ${DB_CHECKS.at(-1)}${unknown.length > 0 ? `; unknown: ${unknown.join(', ')}` : ''}.`, { checks: DB_CHECKS });
  }
  return DB_CHECKS.filter((check) => names.includes(check));
}

// `mapping` is V7's report when V7 ran: its counts are the mapping report of BRIEF §5 (R-05-067), which db-validate
// prints with the other counts.
function countsOf(s, mapping) {
  const entries = s.entries;
  const bySlice = {};
  for (const entry of entries) {
    const slice = s.sliceOf.get(entry.id);
    if (slice !== undefined) bySlice[slice] = (bySlice[slice] ?? 0) + 1;
  }
  const listed = Array.isArray(s.db?.slices) ? s.db.slices.length : 0;
  return {
    entries: entries.length,
    active: entries.filter((e) => e.status === 'active').length,
    retired: entries.filter((e) => e.status === 'retired').length,
    resolved: entries.filter((e) => e.hevy?.status === 'resolved').length,
    unresolved: entries.filter((e) => e.hevy?.status === 'unresolved').length,
    slices: { listed, loaded: listed - s.pendingSlices.length, pending: s.pendingSlices.length },
    bySlice,
    mapping: isObject(mapping?.counts) ? { ...mapping.counts } : null,
  };
}

async function optionalModule(specifier, file, owner, exportsNeeded) {
  const url = new URL(specifier, import.meta.url);
  if (!fs.existsSync(fileURLToPath(url))) return { module: null, missing: true, file, owner, message: null };
  try {
    const module = await import(url.href);
    const missingExports = exportsNeeded.filter((name) => typeof module[name] !== 'function');
    if (missingExports.length > 0) {
      return { module: null, missing: false, file, owner, message: `it does not export ${missingExports.join(', ')}` };
    }
    return { module, missing: false, file, owner, message: null };
  } catch (error) {
    return { module: null, missing: false, file, owner, message: messageOf(error) };
  }
}

function onRestGrid(seconds, grid) {
  if (!Number.isInteger(seconds) || !isObject(grid)) return false;
  if (typeof grid.max === 'number' && seconds > grid.max) return false;
  return listOf(grid.segments).some((segment) => {
    const [from, to, step] = Array.isArray(segment) ? segment : [];
    if (!(seconds >= from && seconds <= to)) return false;
    return step === 0 ? seconds === from : Number.isInteger(step) && step > 0 && (seconds - from) % step === 0;
  });
}

function isRange(range, min = 1) {
  return Array.isArray(range) && range.length === 2 && Number.isInteger(range[0]) && Number.isInteger(range[1]) && range[0] >= min && range[0] <= range[1];
}

function isPositive(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function maxStressLevel(taxonomy) {
  const levels = Object.keys(isObject(taxonomy?.jointStressLevels) ? taxonomy.jointStressLevels : {}).map(Number).filter(Number.isInteger);
  return levels.length > 0 ? Math.max(...levels) : 3;
}

function rank(table, value) {
  return Object.hasOwn(table, value) ? table[value] : Number.NaN;
}

function noteLength(text) {
  return typeof text === 'string' ? text.normalize('NFC').length : 0;
}

function isIsoDate(value) {
  return typeof value === 'string' && ISO_DATE.test(value) && validateJson({ format: 'date' }, value).length === 0;
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

function relative(file) {
  const rel = path.relative(REPOSITORY_ROOT, file);
  return rel.startsWith('..') || path.isAbsolute(rel) ? path.basename(file) : rel.split(path.sep).join('/');
}
