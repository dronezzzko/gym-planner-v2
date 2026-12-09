import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contentHash } from '../util/canonical.mjs';
import { EngineError, fail } from '../util/errors.mjs';
import { readJson } from '../util/fsx.mjs';
import { validateJson } from '../util/json-schema.mjs';
import { parseInstant } from '../util/time.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCHEMA_FILE = path.join(REPO_ROOT, 'schemas', 'rules.schema.json');
const RULES_FILE = ['data', 'rules.json'];
const TAXONOMY_FILE = ['data', 'taxonomy.json'];
const TAXONOMY_SHOWN = 'data/taxonomy.json';
const TAXONOMY_LISTS = ['muscles', 'patterns', 'neglectedGroups'];
const FILE_FORMAT = 1;
const HEADER_FIELDS = ['schemaVersion', 'rulesVersion', 'registryVersion', 'generated', 'parameters'];
const OBJECT_LEVEL_KEYWORDS = new Set([
  '$schema',
  '$id',
  '$defs',
  'title',
  'description',
  'type',
  'required',
  'additionalProperties',
  'properties',
]);
const MAX_LISTED_PROBLEMS = 50;
const COACHING_KINDS = new Set(['evidence', 'heuristic', 'brief', 'owner']);
// An owner key's rationale names the docs/DECISIONS.md entry that set its value, for example "D-096 (2)".
const DECISION_ID = /\bD-[0-9]{3}\b/;
const UNVERIFIED_WORD = /\b(?:un|non)-?verif/i;
const VERIFY_WORD = /\bverif/i;
const NEGATION_BEFORE_VERIFY = /\b(?:no|not|none|nor|neither|never|nothing|without|cannot|until|absent|absence|awaiting|(?:yet|remains?) to)\b|n['’]t\b/i;
const NEGATION_AROUND_VERIFY = /\b(?:pending|lack(?:s|ed|ing)?|missing|outstanding)\b/i;
const SENTENCE_END = /[.;:!?](?:\s+|$)/;
const VERIFIED = 'verified';
const SOURCE_CHECK = 'V10';
const REGISTRY_VERSION_FIELD = 'registryVersion';
const ISOLATION_PREFERENCE = 'isolation';
const NOTE_TEXT_KEYS = ['notes.refreshableLabels', 'notes.safetyLabels', 'versions.retirePrefix'];
const NOTE_TEXT_RULES = [
  ['notes.forbiddenChars', 'character'],
  ['notes.markupMarkers', 'marker'],
];
const REPS_CAP_LIMITS = {
  compound: 'loadReps.maxReps',
  isolation: 'loadReps.maxReps',
  smallIsolation: 'loadReps.smallIsolationMaxReps',
};
const UNIT_SLIP_KEY = 'startingLoad.unitSlipRatio';
const SHORT_CAP_KEY = 'warmup.shortCap';
const RAMP_KEY = 'warmup.ramp';
const POUNDS_PER_KG_KEY = 'startingLoad.lbPerKg';
const WORKING_LOAD_PERCENT = 100;
const HUNDREDTHS_PER_UNIT = 100;
const HUNDREDTHS_TOLERANCE = 1e-6;
const SEC_PER_MINUTE = 60;
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const CLAIM_ID = /^(.+)#([1-9][0-9]*)$/;

/**
 * Exactly the 155 rules keys of DESIGN.md 6b, in its order (`warmup.shortCap`, D-074's short-cap ramp, follows
 * `warmup.minLoad`; `progression.painBuildBackShareBp`, D-096 (2)'s pain build-back share, and
 * `progression.volumeDownSetsLess`, the reactive set cut, follow `progression.buildBackSteps`; R-06-001).
 * @type {readonly string[]}
 */
export const RULE_KEYS = Object.freeze([
  'premise.loadManagement',
  'volume.bands',
  'volume.returningBandLevel',
  'volume.bandFloorMultiplier',
  'volume.credit',
  'volume.setWeight',
  'volume.goalAnchor',
  'volume.focusPosition',
  'volume.maintenancePosition',
  'volume.perfPositions',
  'volume.conservative',
  'volume.cardioLowerBodyPosition',
  'volume.sessionDirectCap',
  'volume.trainedMin',
  'volume.neglectedDirectMin',
  'volume.neglectedGroups',
  'volume.upIncrement',
  'frequency.minSessions',
  'split.table',
  'split.maxSessions',
  'split.kinds',
  'fullBody.anchorAccepts',
  'fullBody.coverage',
  'fullBody.minExercises',
  'strength.mainLiftsPerWeek',
  'focus.performanceExposuresPerWeek',
  'sets.min',
  'sets.max',
  'sets.main',
  'sets.perfVolumeStart',
  'loadReps.strengthReps',
  'loadReps.hypertrophyReps',
  'loadReps.maxReps',
  'loadReps.smallIsolationMaxReps',
  'rx.linear',
  'rx.topBackoff',
  'rx.doubleCompound',
  'rx.doubleIsolation',
  'rx.doubleSmall',
  'rx.trunk',
  'effort.rirCap',
  'effort.rpeToRir',
  'effort.hypertrophyRir',
  'effort.heavyCompoundMinRir',
  'effort.conservativeRirAdd',
  'effort.injuryExtraRir',
  'effort.healthMinRir',
  'effort.dropoffHard',
  'rest.grid',
  'rest.ranges',
  'superset.minRoundRestSec',
  'superset.maxFatigue',
  'superset.excludedMainClasses',
  'superset.beginnerCompoundPairs',
  'superset.maxSharedJointStress',
  'order.classes',
  'warmup.ramp',
  'warmup.minLoad',
  'warmup.shortCap',
  'time.generalWarmupSec',
  'time.cooldownSec',
  'time.warmupSetSec',
  'time.transitionSec',
  'time.setOverheadSec',
  'time.secPerRep',
  'time.unilateralSwitchSec',
  'time.changeoverSec',
  'time.carrySecPerMetre',
  'time.alternatingSecPerMetre',
  'time.margin',
  'balance.slack',
  'balance.ratios',
  'balance.waiver',
  'injury.maxStress',
  'injury.defaultSeverity',
  'injury.severityFactor',
  'beginner.maxSkill',
  'beginner.variantsPerSlot',
  'health.exclude',
  'generator.patternCaps',
  'generator.musclePreference',
  'generator.familiarityWeeks',
  'generator.countAutoMax',
  'generator.options',
  'generator.loadStepRank',
  'history.apparent',
  'history.prefill',
  'progression.loadUpSteps',
  'progression.targetAfterLoadUp',
  'progression.belowToReduce',
  'progression.loadDownBp',
  'progression.lighterToFollow',
  'progression.typoBand',
  'progression.minUsableShare',
  'progression.widenRir',
  'progression.repsCap',
  'progression.linear',
  'progression.topSet',
  'progression.durationStepSec',
  'progression.carry',
  'progression.stall',
  'progression.stallRanking',
  'progression.rangeChangeBufferReps',
  'progression.tickedAskAfter',
  'progression.skip',
  'progression.calibrationAskAfterRuns',
  'progression.buildBackSteps',
  'progression.painBuildBackShareBp',
  'progression.volumeDownSetsLess',
  'progression.proposals',
  'signals.window',
  'signals.broadDrop',
  'signals.stalledShareForEasyWeek',
  'signals.adherence',
  'signals.planSessionOverlap',
  'signals.timeCap',
  'signals.volumeUp',
  'easyWeek.effects',
  'easyWeek.expires',
  'easyWeek.plannedEveryWeeks',
  'easyWeek.minGapDays',
  'pain.reduction',
  'reentry.ceilingMaxDays',
  'strengthModel.epleyDivisor',
  'startingLoad.limits',
  'startingLoad.reliableRepsMax',
  'startingLoad.rir',
  'startingLoad.sameLoadToleranceKg',
  'startingLoad.window',
  'startingLoad.typoRatio',
  'startingLoad.unitSlipRatio',
  'startingLoad.typoReference',
  'startingLoad.gapKnots',
  'startingLoad.staleAfterDays',
  'startingLoad.patternActive',
  'startingLoad.olderAdult',
  'startingLoad.maxGapDiscount',
  'startingLoad.returningAfterDays',
  'startingLoad.margins',
  'startingLoad.jumpCap',
  'startingLoad.weekOne',
  'startingLoad.hold',
  'startingLoad.lbPerKg',
  'startingLoad.unitVote',
  'startingLoad.defaultGrids',
  'notes.exerciseBudgetChars',
  'notes.routineBudgetChars',
  'notes.hardCapChars',
  'notes.refreshableLabels',
  'notes.safetyLabels',
  'notes.safetyLinePlacement',
  'notes.forbiddenChars',
  'notes.markupMarkers',
  'sync.maxAdoptedHarderChange',
  'versions.retirePrefix',
]);

const RULE_KEY_INDEX = new Map(RULE_KEYS.map((key, index) => [key, index]));

// The per-key value specs: what schemas/rules.schema.json cannot express ([lo, hi] order, grid and ramp shapes, a
// cool-down in whole minutes).
const VALUE_SPECS = {
  'volume.bands': [ordered(['beginner'], ['intermediate'], ['advanced'])],
  'split.table': [sessionsFitDays],
  'loadReps.strengthReps': [ordered([])],
  'loadReps.hypertrophyReps': [ordered([])],
  'rx.linear': [ordered(['rir']), lowRestNotAboveDefault(['restSec', 'reps5'], ['restSec', 'other'])],
  'rx.topBackoff': [ordered(['top'], ['backoff'], ['topRir'], ['backoffRir']), lowRestNotAboveDefault(['restSec'])],
  'rx.doubleCompound': [
    ordered(['beginner'], ['other'], ['rirBeginner'], ['rirOther']),
    lowRestNotAboveDefault(['restSec'], ['strengthMainRestSec']),
  ],
  'rx.doubleIsolation': [
    ordered(['reps'], ['rirBeginner'], ['rirOther'], ['rirFailureLowRisk']),
    lowRestNotAboveDefault(['restSec']),
  ],
  'rx.doubleSmall': [ordered(['reps']), lowRestNotAboveDefault(['restSec'])],
  'rx.trunk': [ordered(['reps'], ['seconds'], ['rirBeginner'], ['rirOther']), lowRestNotAboveDefault(['restSec'])],
  'effort.hypertrophyRir': [ordered([])],
  'rest.grid': [restGridIsWellFormed],
  'rest.ranges': [ordered(['compound'], ['heavyStrength'], ['isolation'])],
  'warmup.ramp': [rampsRise],
  'time.cooldownSec': [wholeMinutes],
  'startingLoad.gapKnots': [knotsAscend],
  'startingLoad.defaultGrids': [loadGridsAreWellFormed],
};

// Taxonomy ids are checked against data/taxonomy.json (rules.schema.json: "membership is checked in code").
const TAXONOMY_SPECS = {
  'volume.neglectedGroups': [neglectedGroupsKnown],
  'split.kinds': [kindMusclesKnown],
  'fullBody.anchorAccepts': [anchorPatternsKnown],
  'generator.musclePreference': [musclePreferenceKnown],
};

let cachedSchema = null;

/**
 * @typedef {object} RuleParam a parameter record of DESIGN.md 6b
 * @property {any} value
 * @property {string} unit
 * @property {'evidence' | 'heuristic' | 'engineering' | 'platform' | 'brief' | 'owner'} kind `owner`: a coaching
 *   value the project owner decided (a docs/DECISIONS.md entry its rationale names)
 * @property {string} rationale
 * @property {string[]} sources registry source or claim ids
 * @property {'high' | 'moderate' | 'low' | null} confidence
 * @property {string | null} brief the brief clause, for example "§6 Volume"
 * @property {string[]} facts PLATFORM-FACTS row ids
 * @property {{text: string, sources: string[]} | null} dissent
 */

/**
 * @typedef {object} Rules the one immutable view of the rules file every consumer reads (DESIGN.md 4, 4.8)
 * @property {string} version the file's `rulesVersion`
 * @property {string} hash `contentHash` of the whole file
 * @property {(key: string) => any} get the key's value, deeply frozen; throws RangeError for a key outside RULE_KEYS
 * @property {(key: string) => RuleParam} meta the key's parameter record, deeply frozen; throws RangeError likewise
 */

/**
 * @typedef {object} RulesProblem one reason a rules file does not load (RULES_INVALID `details.problems`)
 * @property {string | null} key the rules key or file field it concerns
 * @property {string} path where in the file, for example `parameters["volume.bands"].value.beginner`
 * @property {string} check the failed check, for example `SCHEMA`, `KEY_MISSING`, `RANGE_ORDER`, `REPS_CAP`
 * @property {string} message plain language, naming the path and what failed
 */

/**
 * @typedef {object} SourceProblem one finding of `checkRuleSources`, in the Problem shape of DESIGN.md 4.16
 * @property {'V10'} check
 * @property {string} code `SOURCE_UNKNOWN`, `SOURCE_NOT_VERIFIED`, `EVIDENCE_UNVERIFIED`, `DISSENT_UNSOURCED`,
 *   `REGISTRY_VERSION`, `RULES_FORM` or `REGISTRY_FORM`
 * @property {string} message names the rules key and the cited id, or for `REGISTRY_VERSION` the two versions
 * @property {string} [path]
 * @property {{key: string, id?: any, status?: string, rules?: any, registry?: any}} [details] `rules` and `registry`:
 *   for `REGISTRY_VERSION`, the version the rules file names and the registry's `registry_version` (null when absent)
 */

/**
 * Loads the rules file (DESIGN.md 4.8, 6b) and validates it against `schemas/rules.schema.json`, the per-key value
 * specs, the kind rules of 6b and D-019, the taxonomy ids it names (`data/taxonomy.json` under `paths.root`) and the
 * cross-key checks: each `progression.repsCap` class value is at most its C18 limit, `startingLoad.unitSlipRatio` is
 * below `startingLoad.lbPerKg` (a safety check of the typo guard, STR 2.6 E2), `warmup.shortCap.rampSets` is at most
 * the length of `warmup.ramp.default` (D-074: a short cap shortens the described ramp), and no character of
 * `notes.forbiddenChars` or marker of `notes.markupMarkers` occurs in a rules text that generated notes and titles use
 * (the labels of `notes.refreshableLabels` and `notes.safetyLabels`, and `versions.retirePrefix`). A missing key is
 * never filled in. Every call reads the file again.
 * @param {{root?: string}} paths state paths; `root` locates `data/` (the repository by default)
 * @param {{file?: string}} [opts] `file`: the rules file to load instead of `data/rules.json`; a relative path
 *   resolves against `paths.root`, never the working directory
 * @returns {Readonly<Rules>} `version` is `rulesVersion`, `hash` is `contentHash` of the file's content
 * @throws {EngineError} RULES_INVALID (exit 3): a file that fails a check, with a message naming the first problem's
 *   key and failed check and `details` `{file, key, check, count, problems}` (up to 50 RulesProblem items); or a file
 *   that is missing, unreadable or not JSON, with `details` `{file, check: 'FILE' | 'JSON'}`.
 *   RULES_VERSION_UNSUPPORTED (exit 3): an integer `schemaVersion` other than 1, `details` `{file, schemaVersion,
 *   supported}`. TAXONOMY_INVALID (exit 3): the rules file passes every other check but `data/taxonomy.json`, which
 *   its taxonomy ids are checked against, cannot be read or has no muscles, patterns or neglectedGroups list.
 */
export function loadRules(paths, opts = {}) {
  const root = rootOf(paths);
  const file = rulesFileOf(root, opts);
  const shown = displayPath(root, file);
  const raw = readRulesFile(file, shown);
  checkFormat(raw, shown);
  const structural = schemaProblems(raw, rulesSchema());
  if (structural.length > 0) rulesInvalid(shown, structural);
  const { parameters } = raw;
  const problems = [
    ...headerProblems(raw),
    ...recordProblems(parameters),
    ...specProblems(parameters, VALUE_SPECS, null),
    ...repsCapProblems(parameters),
    ...unitSlipProblems(parameters),
    ...shortCapProblems(parameters),
    ...noteTextProblems(parameters),
  ];
  const ids = taxonomyIds(root, problems.length === 0);
  if (ids !== null) problems.push(...specProblems(parameters, TAXONOMY_SPECS, ids));
  if (problems.length > 0) rulesInvalid(shown, problems);
  return rulesObject(raw);
}

/**
 * The rules file's sources against the evidence registry (DESIGN.md 4.8; db-validate V10): the registry is the
 * version the file names in `registryVersion`, since its sources must exist in that version (DESIGN.md 6b; a rebuilt
 * `{parameters}` without the header names none, so it is not compared); every cited id, in `sources` and in a
 * dissent's `sources`, is a registry source id or claim id; an `evidence` parameter cites at least one verified claim
 * and no claim that is unverified or refuted (a whole-source id may stand beside them); every dissent cites at least
 * one id. Other kinds may cite claims of any status (a heuristic cites unverified ones). Reads its arguments only and
 * never changes them.
 * @param {object} raw the rules file's content, or a rebuilt `{parameters: {<key>: RuleParam}}`
 * @param {object} registry the content of `data/evidence/registry.json`
 * @returns {SourceProblem[]} empty when every source passes; a registry of another version is reported first, and
 *   the sources are still checked against it; every key with a problem is reported
 */
export function checkRuleSources(raw, registry) {
  const parameters = isPlainObject(raw) && isPlainObject(raw.parameters) ? raw.parameters : null;
  if (parameters === null) {
    return [sourceProblem('RULES_FORM', 'The rules file has no parameters object, so its sources cannot be checked.')];
  }
  if (!isPlainObject(registry) || !Array.isArray(registry.sources)) {
    return [
      sourceProblem('REGISTRY_FORM', 'The evidence registry has no sources list, so the sources of the rules file cannot be checked.'),
    ];
  }
  const index = registryIndex(registry);
  const problems = registryVersionProblems(raw, registry);
  for (const key of keysInOrder(parameters)) {
    const record = parameters[key];
    if (isPlainObject(record)) problems.push(...recordSourceProblems(key, record, index));
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------
// Reading the file and the schema

function rootOf(paths) {
  return typeof paths?.root === 'string' && paths.root !== '' ? paths.root : REPO_ROOT;
}

function rulesFileOf(root, opts) {
  const file = opts?.file;
  if (file === undefined || file === null) return path.join(root, ...RULES_FILE);
  if (typeof file !== 'string' || file === '') throw new TypeError('loadRules: opts.file must be a non-empty path');
  return path.resolve(root, file);
}

function displayPath(root, file) {
  const relative = path.relative(root, file);
  const inside =
    relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  return inside ? relative.split(path.sep).join('/') : path.basename(file);
}

function readRulesFile(file, shown) {
  try {
    return readJson(file);
  } catch (error) {
    if (error instanceof EngineError && error.code === 'INPUT_NOT_FOUND') {
      fail('RULES_INVALID', `The rules file ${shown} does not exist or is not a file.`, { file: shown, check: 'FILE' });
    }
    if (error instanceof EngineError && error.code === 'INPUT_INVALID_JSON') {
      const line = Number.isInteger(error.details?.line) ? error.details.line : null;
      const column = Number.isInteger(error.details?.column) ? error.details.column : null;
      const where = line === null ? '' : ` (line ${line}, column ${column})`;
      fail('RULES_INVALID', `The rules file ${shown} is not valid JSON${where}.`, { file: shown, check: 'JSON', line, column });
    }
    if (typeof error?.code === 'string') {
      fail('RULES_INVALID', `The rules file ${shown} cannot be read (${error.code}).`, {
        file: shown,
        check: 'FILE',
        reason: error.code,
      });
    }
    throw error;
  }
}

function checkFormat(raw, shown) {
  if (!isPlainObject(raw)) {
    const message = `it must hold a JSON object with ${HEADER_FIELDS.join(', ')}, not ${describe(raw)}.`;
    rulesInvalid(shown, [problem(null, '$', 'SCHEMA', message)]);
  }
  const format = raw.schemaVersion;
  if (Number.isInteger(format) && format !== FILE_FORMAT) {
    fail(
      'RULES_VERSION_UNSUPPORTED',
      `The rules file ${shown} is written in file format ${format} (schemaVersion), but this engine reads only ` +
        `format ${FILE_FORMAT}; use the rules file that comes with this engine version.`,
      { file: shown, schemaVersion: format, supported: [FILE_FORMAT] },
    );
  }
}

function rulesSchema() {
  if (cachedSchema !== null) return cachedSchema;
  let schema;
  try {
    schema = readJson(SCHEMA_FILE);
  } catch (error) {
    throw new Error(`engine/rules/load.mjs cannot read schemas/rules.schema.json: ${error?.message ?? error}`);
  }
  assertObjectLevel(schema, 'its root');
  assertObjectLevel(schema.properties.parameters, 'properties.parameters');
  const { parameters } = schema.properties;
  if (!sameMembers(Object.keys(parameters.properties), RULE_KEYS) || !sameMembers(parameters.required ?? [], RULE_KEYS)) {
    throw new Error('RULE_KEYS and schemas/rules.schema.json list different rules keys; the engine and its schema disagree.');
  }
  cachedSchema = schema;
  return schema;
}

function assertObjectLevel(schema, where) {
  const unhandled = isPlainObject(schema) ? Object.keys(schema).filter((word) => !OBJECT_LEVEL_KEYWORDS.has(word)) : [];
  if (!isPlainObject(schema) || schema.type !== 'object' || !isPlainObject(schema.properties) || unhandled.length > 0) {
    throw new Error(
      `engine/rules/load.mjs applies ${where} of schemas/rules.schema.json as an object schema with type, required, ` +
        `properties and additionalProperties only${unhandled.length > 0 ? `; it also has ${unhandled.join(', ')}` : ''}.`,
    );
  }
}

function sameMembers(list, expected) {
  const members = new Set(list);
  return members.size === list.length && list.length === expected.length && expected.every((key) => members.has(key));
}

// ---------------------------------------------------------------------------------------------------------------
// The schema: the file's two object levels here, every field and parameter record through validateJson

function schemaProblems(raw, schema) {
  const out = [];
  for (const name of schema.required ?? []) {
    if (!Object.hasOwn(raw, name)) out.push(problem(name, name, 'KEY_MISSING', `${name} is missing; the rules file must have it (DESIGN.md 6b).`));
  }
  const fields = Object.keys(schema.properties).join(', ');
  for (const name of Object.keys(raw)) {
    const sub = ownSchema(schema.properties, name);
    if (sub === undefined) {
      const message = `${name} is not a field of the rules file; it holds only ${fields}.`;
      out.push(...extraProblems(name, name, schema.additionalProperties, raw[name], schema.$defs, message));
    } else if (name === 'parameters') {
      out.push(...parameterProblems(raw.parameters, sub, schema.$defs));
    } else {
      out.push(...fieldProblems(name, name, sub, raw[name], schema.$defs));
    }
  }
  return out;
}

function parameterProblems(parameters, spec, defs) {
  if (!isPlainObject(parameters)) {
    return [problem('parameters', 'parameters', 'SCHEMA', `parameters must be an object keyed by rules key, not ${describe(parameters)}.`)];
  }
  const out = [];
  for (const key of spec.required ?? []) {
    if (Object.hasOwn(parameters, key)) continue;
    const where = paramPath(key);
    const message = `${where} is missing: every rules key of DESIGN.md 6b must be in the file, and the engine never fills in a default.`;
    out.push(problem(key, where, 'KEY_MISSING', message));
  }
  for (const key of Object.keys(parameters)) {
    const where = paramPath(key);
    const sub = ownSchema(spec.properties, key);
    if (sub === undefined) {
      const message = `${where} is not a rules key of DESIGN.md 6b; remove it or correct its name.`;
      out.push(...extraProblems(key, where, spec.additionalProperties, parameters[key], defs, message));
    } else {
      out.push(...fieldProblems(key, where, sub, parameters[key], defs));
    }
  }
  return out;
}

function fieldProblems(key, where, schema, value, defs) {
  return validateJson({ ...schema, $defs: defs }, value, { rootPath: where }).map((error) =>
    problem(key, error.path, 'SCHEMA', `${error.path} ${error.message}.`),
  );
}

function extraProblems(key, where, additional, value, defs, message) {
  if (additional === false) return [problem(key, where, 'KEY_UNKNOWN', message)];
  if (isPlainObject(additional)) return fieldProblems(key, where, additional, value, defs);
  return [];
}

function ownSchema(properties, name) {
  return isPlainObject(properties) && Object.hasOwn(properties, name) ? properties[name] : undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Checks in code, run on a file that passes the schema

function headerProblems(raw) {
  if (!Number.isNaN(parseInstant(raw.generated))) return [];
  return [problem('generated', 'generated', 'DATE', `generated is ${raw.generated}, which is not a calendar date.`)];
}

// The kind rules of DESIGN.md 6b, R-06-002 and D-019 that need no registry; checkRuleSources holds the others. An
// `owner` key is a coaching rule (sources and a confidence) whose rationale also names the owner's decision.
function recordProblems(parameters) {
  const out = [];
  for (const key of RULE_KEYS) {
    const record = parameters[key];
    const report = (segments, check, detail) => {
      const where = paramPath(key, ...segments);
      out.push(problem(key, where, check, `${where} ${detail}`));
    };
    const { kind } = record;
    const coaching = COACHING_KINDS.has(kind);
    if (isBlank(record.unit)) report(['unit'], 'UNIT', 'is blank; every rules key states the unit of its value (DESIGN.md 6b).');
    if (isBlank(record.rationale)) {
      report(['rationale'], 'RATIONALE', `is empty; every rules key says why it has its value, ${kind} keys included (DESIGN.md 6b, R-06-002).`);
    }
    if (coaching && record.sources.length === 0) {
      report(['sources'], 'SOURCES', `is empty, but ${key} is a coaching rule (kind ${kind}), and coaching rules cite registry sources (D-019).`);
    }
    if (coaching && record.confidence === null) {
      report(['confidence'], 'CONFIDENCE', `is null, but ${key} is a coaching rule (kind ${kind}), and coaching rules record a confidence level (D-019, R-03-010).`);
    }
    if (kind === 'heuristic' && record.confidence !== null && record.confidence !== 'low') {
      report(['confidence'], 'CONFIDENCE', `is ${record.confidence}, but ${key} is a heuristic (no verified source yet), so its confidence is low (DESIGN.md 6b).`);
    }
    if (kind === 'heuristic' && !isBlank(record.rationale) && !saysUnverified(record.rationale)) {
      report(
        ['rationale'],
        'UNVERIFIED_LABEL',
        `does not say that the value is unverified; ${key} is a heuristic (no verified source yet), and a heuristic's rationale ` +
          'says so, for example "Unverified: no verified source sets this value." (DESIGN.md 6b, R-02-024).',
      );
    }
    if (kind === 'owner' && !isBlank(record.rationale) && !DECISION_ID.test(record.rationale)) {
      report(
        ['rationale'],
        'OWNER_DECISION',
        `names no decision; ${key} is the owner's decision (kind owner), so its rationale names the ` +
          'docs/DECISIONS.md entry that set the value, for example "D-096 (2)" (BRIEF §2).',
      );
    }
    if (kind === 'brief' && isBlank(record.brief)) {
      report(['brief'], 'BRIEF_CLAUSE', `is blank, but ${key} is fixed by the brief, so brief names the clause, for example "§6 Volume" (DESIGN.md 6b).`);
    }
    if (kind === 'engineering' && isBlank(record.brief) && record.facts.length === 0) {
      report(['brief'], 'REFERENCES', 'names no brief clause and facts lists no PLATFORM-FACTS id; an engineering key gives one or the other (D-019).');
    }
    if (record.dissent !== null && isBlank(record.dissent.text)) {
      report(['dissent', 'text'], 'DISSENT', 'is blank; a dissent states the dissenting view (R-03-020).');
    }
  }
  return out;
}

function specProblems(parameters, specs, ids) {
  const out = [];
  for (const key of RULE_KEYS) {
    if (!Object.hasOwn(specs, key)) continue;
    const report = (segments, check, detail) => {
      const where = paramPath(key, 'value', ...segments);
      out.push(problem(key, where, check, `${where} ${detail}`));
    };
    for (const check of specs[key]) check(parameters[key].value, report, ids);
  }
  return out;
}

function ordered(...pairPaths) {
  return (value, report) => {
    for (const segments of pairPaths) {
      const pair = valueAt(value, segments);
      if (isNumberPair(pair) && pair[0] > pair[1]) {
        report(segments, 'RANGE_ORDER', `is [${pair[0]}, ${pair[1]}]; a range is written [low, high], and ${pair[0]} is above ${pair[1]}.`);
      }
    }
  };
}

function lowRestNotAboveDefault(...pairPaths) {
  return (value, report) => {
    for (const segments of pairPaths) {
      const pair = valueAt(value, segments);
      if (isNumberPair(pair) && pair[1] > pair[0]) {
        report(
          segments,
          'REST_ORDER',
          `is [${pair[0]}, ${pair[1]}]; a rest is written [default, low], and the low-end rest (${pair[1]} s) is above the default (${pair[0]} s).`,
        );
      }
    }
  };
}

function sessionsFitDays(value, report) {
  for (const [planType, schedules] of entriesOf(value)) {
    for (const [schedule, days] of entriesOf(schedules)) {
      for (const [day, sessions] of entriesOf(days)) {
        const dayCount = Number(day);
        if (!Array.isArray(sessions) || !Number.isInteger(dayCount) || sessions.length <= dayCount) continue;
        report(
          [planType, schedule, day],
          'SESSIONS',
          `lists ${sessions.length} sessions for ${dayCount} training day${dayCount === 1 ? '' : 's'}; a plan has at most one session per training day.`,
        );
      }
    }
  }
}

function restGridIsWellFormed(value, report) {
  const segments = listOf(value?.segments);
  let previousEnd = null;
  segments.forEach((segment, i) => {
    if (!Array.isArray(segment) || segment.length !== 3) return;
    const [from, to, step] = segment;
    const shown = `is [${segment.join(', ')}]`;
    if (from > to) report(['segments', i], 'REST_GRID', `${shown}; a segment [from, to, step] starts at or before its end.`);
    else if (from < to && !(step > 0)) report(['segments', i], 'REST_GRID', `${shown}; a segment from ${from} s to ${to} s needs a step above 0.`);
    else if (from < to && (to - from) % step !== 0) {
      report(['segments', i], 'REST_GRID', `${shown}; steps of ${step} s from ${from} s do not reach ${to} s.`);
    }
    if (previousEnd !== null && from <= previousEnd) {
      report(['segments', i], 'REST_GRID', `starts at ${from} s, not after the previous segment's end (${previousEnd} s); segments rise without overlapping.`);
    }
    previousEnd = previousEnd === null ? to : Math.max(previousEnd, to);
  });
  if (typeof value?.max === 'number' && !onRestGrid(value.max, segments)) {
    report(['max'], 'REST_GRID', `is ${value.max} s, which is not a value of the grid's segments.`);
  }
}

function onRestGrid(seconds, segments) {
  return segments.some((segment) => {
    if (!Array.isArray(segment) || segment.length !== 3) return false;
    const [from, to, step] = segment;
    if (seconds < from || seconds > to) return false;
    return seconds === from || (step > 0 && (seconds - from) % step === 0);
  });
}

function rampsRise(value, report) {
  for (const [name, sets] of entriesOf(value)) {
    let previous = null;
    listOf(sets).forEach((set, i) => {
      if (!Array.isArray(set) || set.length !== 2) return;
      const [reps, percent] = set;
      if (!Number.isInteger(reps) || reps < 1) {
        report([name, i], 'RAMP', `has ${reps} reps; a ramp set has a whole number of reps, at least 1.`);
      }
      if (!(percent > 0 && percent < WORKING_LOAD_PERCENT)) {
        report([name, i], 'RAMP', `is at ${percent} %; a ramp set's load lies above 0 % and below 100 % of the working load.`);
        return;
      }
      if (previous !== null && percent <= previous) {
        report([name, i], 'RAMP', `is at ${percent} %, not above the set before it (${previous} %); a ramp rises.`);
      }
      previous = percent;
    });
  }
}

// time.cooldownSec (D-081): the routine note states the cool-down in whole minutes (`routine.cooldown`), so the
// seconds every session estimate counts must be exactly what the note tells the lifter.
function wholeMinutes(value, report) {
  if (typeof value === 'number' && Number.isFinite(value) && value % SEC_PER_MINUTE !== 0) {
    report([], 'WHOLE_MINUTES', `is ${value} s, not a whole number of minutes; the routine note states it in minutes, so it is a multiple of ${SEC_PER_MINUTE} s.`);
  }
}

function knotsAscend(value, report) {
  let previous = null;
  listOf(value).forEach((knot, i) => {
    if (!Array.isArray(knot) || knot.length !== 2) return;
    const [days, fraction] = knot;
    if (previous !== null && days <= previous) {
      report([i], 'KNOTS', `is at ${days} days, not after the knot before it (${previous} days); knots rise in days.`);
    }
    if (fraction > 1) report([i], 'KNOTS', `has the fraction ${fraction}; a discount is a fraction from 0 to 1.`);
    previous = days;
  });
}

function loadGridsAreWellFormed(value, report) {
  for (const [loadClass, units] of entriesOf(value)) {
    for (const [unit, grid] of entriesOf(units)) {
      if (Array.isArray(grid)) {
        grid.forEach((load, i) => {
          if (!inHundredths(load)) report([loadClass, unit, i], 'LOAD_GRID', `is ${load}; grid loads are whole hundredths of a ${unit} (DESIGN.md 4.7).`);
          if (i > 0 && !(load > grid[i - 1])) {
            report([loadClass, unit, i], 'LOAD_GRID', `is ${load}, not above the load before it (${grid[i - 1]}); a list grid rises.`);
          }
        });
        continue;
      }
      if (!isPlainObject(grid)) continue;
      for (const field of ['min', 'step', 'max']) {
        if (typeof grid[field] === 'number' && !inHundredths(grid[field])) {
          report([loadClass, unit, field], 'LOAD_GRID', `is ${grid[field]}; grid loads are whole hundredths of a ${unit} (DESIGN.md 4.7).`);
        }
      }
      if (typeof grid.max === 'number' && typeof grid.min === 'number' && grid.max < grid.min) {
        report([loadClass, unit, 'max'], 'LOAD_GRID', `is ${grid.max}, below the grid's min (${grid.min}).`);
      }
    }
  }
}

function inHundredths(load) {
  if (typeof load !== 'number') return false;
  const hundredths = load * HUNDREDTHS_PER_UNIT;
  return Math.abs(hundredths - Math.round(hundredths)) < HUNDREDTHS_TOLERANCE;
}

function neglectedGroupsKnown(value, report, ids) {
  listOf(value).forEach((id, i) => {
    if (!ids.neglectedGroups.has(id)) report([i], 'TAXONOMY_ID', `is ${JSON.stringify(id)}, which is not a neglected group of ${TAXONOMY_SHOWN}.`);
  });
}

function kindMusclesKnown(value, report, ids) {
  for (const [kind, spec] of entriesOf(value)) {
    listOf(spec?.muscles).forEach((id, i) => {
      if (!ids.muscles.has(id)) report([kind, 'muscles', i], 'TAXONOMY_ID', `is ${JSON.stringify(id)}, which is not a muscle of ${TAXONOMY_SHOWN}.`);
    });
  }
}

function anchorPatternsKnown(value, report, ids) {
  for (const [anchor, groups] of entriesOf(value)) {
    listOf(groups).forEach((group, g) => {
      listOf(group).forEach((id, i) => {
        if (!ids.patterns.has(id)) {
          report([anchor, g, i], 'TAXONOMY_ID', `is ${JSON.stringify(id)}, which is not a movement pattern of ${TAXONOMY_SHOWN}.`);
        }
      });
    });
  }
}

function musclePreferenceKnown(value, report, ids) {
  for (const [muscle, choices] of entriesOf(value)) {
    if (!ids.muscles.has(muscle)) {
      report([muscle], 'TAXONOMY_ID', `names the muscle ${JSON.stringify(muscle)}, which is not a muscle of ${TAXONOMY_SHOWN}.`);
    }
    listOf(choices).forEach((choice, i) => {
      if (typeof choice === 'string') {
        if (choice !== ISOLATION_PREFERENCE && !ids.patterns.has(choice)) {
          report([muscle, i], 'TAXONOMY_ID', `is ${JSON.stringify(choice)}, which is neither "isolation" nor a movement pattern of ${TAXONOMY_SHOWN}.`);
        }
        return;
      }
      listOf(choice).forEach((id, j) => {
        if (!ids.patterns.has(id)) {
          report([muscle, i, j], 'TAXONOMY_ID', `is ${JSON.stringify(id)}, which is not a movement pattern of ${TAXONOMY_SHOWN}.`);
        }
      });
    });
  }
}

// When `required` is false the file already has problems: a taxonomy that does not load is then left to the
// taxonomy's own check, and the rules file's problems are reported.
function taxonomyIds(root, required) {
  let taxonomy;
  try {
    taxonomy = readJson(path.join(root, ...TAXONOMY_FILE));
  } catch (error) {
    if (!required) return null;
    if (!(error instanceof EngineError) && typeof error?.code !== 'string') throw error;
    const reason = error instanceof EngineError ? error.message : `It cannot be read (${error.code}).`;
    return fail('TAXONOMY_INVALID', `The rules file names taxonomy ids, but ${TAXONOMY_SHOWN} does not load to check them. ${reason}`, {
      file: TAXONOMY_SHOWN,
    });
  }
  const ids = {};
  for (const name of TAXONOMY_LISTS) {
    const items = isPlainObject(taxonomy) ? taxonomy[name] : undefined;
    if (!Array.isArray(items)) {
      if (!required) return null;
      fail('TAXONOMY_INVALID', `${TAXONOMY_SHOWN} has no ${name} list, so the taxonomy ids of the rules file cannot be checked.`, {
        file: TAXONOMY_SHOWN,
      });
    }
    ids[name] = new Set(items.filter(isPlainObject).map((item) => item.id).filter((id) => typeof id === 'string'));
  }
  return ids;
}

function repsCapProblems(parameters) {
  const out = [];
  const caps = parameters['progression.repsCap'].value;
  for (const [repClass, limitKey] of Object.entries(REPS_CAP_LIMITS)) {
    const cap = caps?.[repClass];
    const limit = parameters[limitKey].value;
    if (typeof cap !== 'number' || typeof limit !== 'number' || cap <= limit) continue;
    const where = paramPath('progression.repsCap', 'value', repClass);
    out.push(
      problem(
        'progression.repsCap',
        where,
        'REPS_CAP',
        `${where} is ${cap}, above ${limitKey} (${limit}), the C18 rep limit of the ${repClass} rep class (DESIGN.md 4.8).`,
      ),
    );
  }
  return out;
}

function unitSlipProblems(parameters) {
  const ratio = parameters[UNIT_SLIP_KEY].value;
  const poundsPerKg = parameters[POUNDS_PER_KG_KEY].value;
  if (typeof ratio !== 'number' || typeof poundsPerKg !== 'number' || ratio < poundsPerKg) return [];
  const where = paramPath(UNIT_SLIP_KEY, 'value');
  return [
    problem(
      UNIT_SLIP_KEY,
      where,
      'UNIT_SLIP',
      `${where} is ${ratio}, not below ${POUNDS_PER_KG_KEY} (${poundsPerKg}); at or above it the typo guard's upward ` +
        'test lets pounds logged as kilograms through, so it must stay below (DESIGN.md 4.8, STR 2.6 E2).',
    ),
  ];
}

// warmup.shortCap (D-074): at a short cap the routine note describes fewer ramp sets per region than
// warmup.ramp.default holds, never more, so its rampSets is at most that ramp's length.
function shortCapProblems(parameters) {
  const sets = parameters[SHORT_CAP_KEY].value?.rampSets;
  const ramp = parameters[RAMP_KEY].value?.default;
  if (!Number.isInteger(sets) || !Array.isArray(ramp) || sets <= ramp.length) return [];
  const where = paramPath(SHORT_CAP_KEY, 'value', 'rampSets');
  return [
    problem(
      SHORT_CAP_KEY,
      where,
      'SHORT_CAP_RAMP',
      `${where} is ${sets}, more than the ${ramp.length} sets of ${RAMP_KEY}.default; at a short cap the routine note ` +
        'describes a shorter ramp, never a longer one (D-074).',
    ),
  ];
}

function noteTextProblems(parameters) {
  const texts = [];
  for (const key of NOTE_TEXT_KEYS) {
    const { value } = parameters[key];
    if (typeof value === 'string') texts.push({ where: paramPath(key, 'value'), text: value });
    listOf(value).forEach((text, i) => {
      if (typeof text === 'string') texts.push({ where: paramPath(key, 'value', i), text });
    });
  }
  const out = [];
  for (const [key, noun] of NOTE_TEXT_RULES) {
    listOf(parameters[key].value).forEach((banned, i) => {
      if (typeof banned !== 'string' || banned === '') return;
      const where = paramPath(key, 'value', i);
      for (const used of texts.filter((entry) => entry.text.includes(banned))) {
        out.push(
          problem(
            key,
            where,
            'NOTE_TEXT',
            `${where} bans the ${noun} ${JSON.stringify(banned)}, but ${used.where} (${JSON.stringify(used.text)}) contains it, ` +
              'and generated notes and titles use that text (DESIGN.md 4.8).',
          ),
        );
      }
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Results

function rulesInvalid(shown, problems) {
  const sorted = [...problems].sort((a, b) => rankOf(a.key) - rankOf(b.key));
  const [first] = sorted;
  const listed = sorted.slice(0, MAX_LISTED_PROBLEMS);
  const more =
    sorted.length === 1
      ? ''
      : ` It has ${sorted.length} problems in all; the error details list ${listed.length === sorted.length ? 'them' : `the first ${listed.length}`}.`;
  return fail('RULES_INVALID', `The rules file ${shown} is not valid: ${first.message}${more}`, {
    file: shown,
    key: first.key,
    check: first.check,
    count: sorted.length,
    problems: listed,
  });
}

function rankOf(key) {
  const header = HEADER_FIELDS.indexOf(key);
  if (header >= 0) return header - HEADER_FIELDS.length;
  return RULE_KEY_INDEX.get(key) ?? RULE_KEYS.length;
}

function rulesObject(raw) {
  const hash = contentHash(raw);
  deepFreeze(raw);
  const records = new Map(RULE_KEYS.map((key) => [key, raw.parameters[key]]));
  const recordOf = (key) => {
    const record = records.get(key);
    if (record === undefined) {
      throw new RangeError(`${JSON.stringify(String(key))} is not a rules key of DESIGN.md 6b, so the rules file has no value for it.`);
    }
    return record;
  };
  return Object.freeze({
    version: raw.rulesVersion,
    hash,
    get: (key) => recordOf(key).value,
    meta: (key) => recordOf(key),
  });
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  for (const item of Object.values(value)) deepFreeze(item);
  return Object.freeze(value);
}

// ---------------------------------------------------------------------------------------------------------------
// checkRuleSources helpers

function registryIndex(registry) {
  const sources = new Set();
  const claims = new Map();
  for (const source of registry.sources) {
    if (!isPlainObject(source) || typeof source.id !== 'string') continue;
    sources.add(source.id);
    for (const claim of listOf(source.claims)) {
      if (isPlainObject(claim) && typeof claim.id === 'string') claims.set(claim.id, { status: claim.status });
    }
  }
  return { sources, claims };
}

function registryVersionProblems(raw, registry) {
  if (!Object.hasOwn(raw, REGISTRY_VERSION_FIELD)) return [];
  const named = raw[REGISTRY_VERSION_FIELD];
  const actual = registry.registry_version;
  if (named === actual) return [];
  const opening = `The rules file names evidence registry version ${showId(named)} (${REGISTRY_VERSION_FIELD}), but the registry`;
  const message =
    typeof actual === 'string'
      ? `${opening} is version ${actual}; the rules file's sources must exist in the registry version it names ` +
        `(DESIGN.md 6b). Check them against ${actual} and set ${REGISTRY_VERSION_FIELD} to ${actual}.`
      : `${opening} states no version (registry_version), so the rules file's sources cannot be checked against the ` +
        'version it names (DESIGN.md 6b).';
  return [
    sourceProblem('REGISTRY_VERSION', message, {
      path: REGISTRY_VERSION_FIELD,
      details: { key: REGISTRY_VERSION_FIELD, rules: named, registry: actual === undefined ? null : actual },
    }),
  ];
}

function keysInOrder(parameters) {
  const known = RULE_KEYS.filter((key) => Object.hasOwn(parameters, key));
  const others = Object.keys(parameters)
    .filter((key) => !RULE_KEY_INDEX.has(key))
    .sort();
  return [...known, ...others];
}

function recordSourceProblems(key, record, index) {
  const out = [];
  const sources = listOf(record.sources);
  const evidence = record.kind === 'evidence';
  sources.forEach((id, i) => {
    const where = paramPath(key, 'sources', i);
    const unknown = unknownIdReason(id, index);
    if (unknown !== null) {
      out.push(sourceProblem('SOURCE_UNKNOWN', `${key} cites ${showId(id)}, ${unknown}`, { path: where, details: { key, id } }));
      return;
    }
    const claim = index.claims.get(id);
    if (!evidence || claim === undefined || claim.status === VERIFIED) return;
    const status = statusOf(claim);
    out.push(
      sourceProblem(
        'SOURCE_NOT_VERIFIED',
        `${key} is an evidence parameter but cites ${id}, a claim whose status is ${status}; evidence parameters cite only ` +
          'verified claims (a value without a verified source is kind heuristic with confidence low).',
        { path: where, details: { key, id, status } },
      ),
    );
  });
  if (evidence && !sources.some((id) => index.claims.get(id)?.status === VERIFIED)) {
    out.push(
      sourceProblem('EVIDENCE_UNVERIFIED', `${key} is an evidence parameter but cites no verified claim (R-03-002).`, {
        path: paramPath(key, 'sources'),
        details: { key },
      }),
    );
  }
  if (isPlainObject(record.dissent)) {
    const dissentSources = listOf(record.dissent.sources);
    if (dissentSources.length === 0) {
      out.push(
        sourceProblem('DISSENT_UNSOURCED', `${key} keeps a dissent without a source; a dissent cites at least one registry id (R-03-020).`, {
          path: paramPath(key, 'dissent', 'sources'),
          details: { key },
        }),
      );
    }
    dissentSources.forEach((id, i) => {
      const unknown = unknownIdReason(id, index);
      if (unknown === null) return;
      out.push(
        sourceProblem('SOURCE_UNKNOWN', `${key}: its dissent cites ${showId(id)}, ${unknown}`, {
          path: paramPath(key, 'dissent', 'sources', i),
          details: { key, id },
        }),
      );
    });
  }
  return out;
}

function unknownIdReason(id, index) {
  if (typeof id !== 'string') return 'which is not a registry id.';
  if (index.claims.has(id) || index.sources.has(id)) return null;
  const claim = CLAIM_ID.exec(id);
  if (claim !== null && index.sources.has(claim[1])) return `but the registry's source ${claim[1]} has no claim #${claim[2]}.`;
  return 'which is not in the evidence registry.';
}

function statusOf(claim) {
  return typeof claim.status === 'string' ? claim.status : 'missing';
}

function sourceProblem(code, message, extra = {}) {
  const out = { check: SOURCE_CHECK, code, message };
  if (extra.path !== undefined) out.path = extra.path;
  if (extra.details !== undefined) out.details = extra.details;
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Small helpers

function problem(key, where, check, message) {
  return { key, path: where, check, message };
}

function paramPath(key, ...segments) {
  let text = `parameters[${JSON.stringify(key)}]`;
  for (const segment of segments) {
    if (typeof segment === 'number') text += `[${segment}]`;
    else text += IDENTIFIER.test(segment) ? `.${segment}` : `[${JSON.stringify(segment)}]`;
  }
  return text;
}

function valueAt(value, segments) {
  let current = value;
  for (const segment of segments) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, segment)) return undefined;
    current = current[segment];
  }
  return current;
}

function isNumberPair(value) {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'number' && typeof value[1] === 'number';
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isBlank(text) {
  return typeof text !== 'string' || text.trim() === '';
}

// 6b fixes no wording for a heuristic's label, so any sentence that negates "verified" says so.
function saysUnverified(text) {
  if (UNVERIFIED_WORD.test(text)) return true;
  return text.split(SENTENCE_END).some((sentence) => {
    if (!VERIFY_WORD.test(sentence)) return false;
    if (NEGATION_AROUND_VERIFY.test(sentence)) return true;
    const negation = NEGATION_BEFORE_VERIFY.exec(sentence);
    return negation !== null && VERIFY_WORD.test(sentence.slice(negation.index + negation[0].length));
  });
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function entriesOf(value) {
  return isPlainObject(value) ? Object.entries(value) : [];
}

function showId(id) {
  return typeof id === 'string' ? id : (JSON.stringify(id) ?? String(id));
}

function describe(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  if (typeof value === 'string') return 'a string';
  if (typeof value === 'number') return 'a number';
  if (typeof value === 'boolean') return 'true or false';
  return 'an object';
}
