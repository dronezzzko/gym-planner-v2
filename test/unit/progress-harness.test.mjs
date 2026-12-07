// Shared harness of the progression tests (package S4-14T; DESIGN.md 4.15 and 14.2). It holds no tests of its own:
// the other test/unit/progress-*.test.mjs files import it. Every expected value in those files comes from
// docs/design/progression-and-versions.md ([PRO]) and DESIGN.md, or from hand calculation with their formulas, never
// from running the implementation.
//
// DESIGN.md 4.15 names the twelve exports but not which of the five modules of engine/progress/ holds each, so api()
// looks each export up across all five. DESIGN.md 4.13 fixes Rebased and 4.15 the recalculate input (taxonomy always
// passed, answered, answers); DecideContext, RenderedRx's extra fields, Signals and Candidate's inner shapes stay open,
// and the builders below are the only places that shape those inputs, so a reading of them changes here only.
//
// Heads are validated plans. recalculate takes every option's validatorOk and 2.22 step 5's trial from validatePlan
// (DESIGN.md 4.15, S4-11) and gates the re-fit on the head's stamp (4.12 inputsHash and stampMatches), so makePlan
// stamps each head as the validator stamps it and settles it as a confirmed build would: a checked major the plan does
// not train is one the user excluded (excludedMuscles), and each remaining decision-class finding is one the user
// accepted (acceptedDecisions, the finding's scope copied whole). validatePlan is used here only to build and check
// inputs; no expected value is read from it.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

import { loadTaxonomy } from '../../engine/db/load.mjs';
import { validatePlan } from '../../engine/plan/validate.mjs';
import { contentHash } from '../../engine/util/canonical.mjs';
import { validateJson } from '../../engine/util/json-schema.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '..', '..');

export const MODULE_FILES = ['decide', 'overlays', 'signals', 'proposals', 'recalculate'];
export const EXPORT_NAMES = [
  'methodFor', 'createTrack', 'topOfRange', 'decide', 'renderTrack', 'planSignals', 'proposalId', 'recalculate',
  'reentryDue', 'dueState', 'refitPlan', 'asPrescriptionVersion',
];

export const loadedModules = {};
export const importErrors = {};
for (const file of MODULE_FILES) {
  const href = pathToFileURL(path.join(REPO, 'engine', 'progress', `${file}.mjs`)).href;
  try {
    loadedModules[file] = await import(href);
  } catch (error) {
    importErrors[file] = error;
  }
}

/** The modules of engine/progress/ that export `name`, with the export itself. */
export function providersOf(name) {
  return MODULE_FILES.filter((file) => loadedModules[file] && Object.hasOwn(loadedModules[file], name))
    .map((file) => ({ file, value: loadedModules[file][name] }));
}

/** The export `name` of the progression package, whichever of its five modules holds it. */
export function api(name) {
  const found = providersOf(name);
  if (found.length === 0) {
    const problems = Object.entries(importErrors).map(([file, error]) => `${file}.mjs: ${error.message}`);
    throw new Error(`engine/progress/ exports no ${name}${problems.length ? ` (import errors: ${problems.join('; ')})` : ''}`);
  }
  return found[0].value;
}

// ---------------------------------------------------------------------------------------------------------------
// Rules: the 6b defaults of test/fixtures/engine/rules-defaults.json behind the Rules interface of DESIGN.md 4.8.

const RULES_FILE = path.join(REPO, 'test', 'fixtures', 'engine', 'rules-defaults.json');
const RULES_RAW = JSON.parse(readFileSync(RULES_FILE, 'utf8'));

export function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export const clone = (value) => structuredClone(value);

/**
 * A Rules object as loadRules returns it (version, hash, get, meta; values deep-frozen; an unknown key throws), with
 * whole-value overrides for the named keys.
 */
export function makeRules(overrides = {}) {
  const raw = clone(RULES_RAW);
  for (const [key, value] of Object.entries(overrides)) {
    if (!Object.hasOwn(raw.parameters, key)) throw new Error(`test override names an unknown rules key: ${key}`);
    raw.parameters[key].value = clone(value);
  }
  const hash = contentHash(raw);
  deepFreeze(raw);
  const record = (key) => {
    if (!Object.hasOwn(raw.parameters, key)) throw new RangeError(`${JSON.stringify(String(key))} is not a rules key`);
    return raw.parameters[key];
  };
  return Object.freeze({
    version: raw.rulesVersion,
    hash,
    get: (key) => record(key).value,
    meta: (key) => record(key),
  });
}

export const R = makeRules();
export const RULE = (key) => R.get(key);

// ---------------------------------------------------------------------------------------------------------------
// The grids of [PRO 6], in C (hundredths of the unit).

const listOf = (first, step, last) =>
  Array.from({ length: Math.round((last - first) / step) + 1 }, (_, i) => first + i * step);

export const GRID = deepFreeze({
  /** BAR: linear from 20 kg in 2.5 kg steps. */
  BAR: { kind: 'linear', unit: 'kg', base: 2000, step: 250, max: null },
  /** STACK: linear 5 to 100 kg in 5 kg steps. */
  STACK: { kind: 'linear', unit: 'kg', base: 500, step: 500, max: 10000 },
  /** DB: list 2, 4, ..., 30 kg per dumbbell. */
  DB: { kind: 'list', unit: 'kg', loads: listOf(200, 200, 3000) },
  /** A 2.5 kg dumbbell list, 2.5 to 50 kg ([PRO E4]'s 7.5 kg press; the default dumbbell grid of 6b). */
  DB25: { kind: 'list', unit: 'kg', loads: listOf(250, 250, 5000) },
  /** LBDB: list 5, 10, ..., 100 lb per dumbbell. */
  LBDB: { kind: 'list', unit: 'lb', loads: listOf(500, 500, 10000) },
  /** ASSIST: linear 0 to 50 kg in 5 kg steps. */
  ASSIST: { kind: 'linear', unit: 'kg', base: 0, step: 500, max: 5000 },
  /** BELT: linear 0 to 40 kg in 2.5 kg steps. */
  BELT: { kind: 'linear', unit: 'kg', base: 0, step: 250, max: 4000 },
});

// ---------------------------------------------------------------------------------------------------------------
// Schema checks against schemas/plan.schema.json ($defs track, exposure, proposal, question, overlay, ...).

const PLAN_SCHEMA = JSON.parse(readFileSync(path.join(REPO, 'schemas', 'plan.schema.json'), 'utf8'));

export function schemaProblems(def, value) {
  return validateJson({ $defs: PLAN_SCHEMA.$defs, $ref: `#/$defs/${def}` }, value);
}

export function assertSchema(def, value, label = def) {
  const problems = schemaProblems(def, value);
  assert.deepEqual(problems, [], `${label} does not match plan.schema.json $defs/${def}`);
}

// ---------------------------------------------------------------------------------------------------------------
// Tracks ([PRO 4.1], plan.schema.json $defs/track).

export const ZERO_COUNTERS = deepFreeze({
  belowStreak: 0, lighterStreak: 0, failStreak: 0, resets: 0, noProgress: 0, noProgressSince: null,
  placeholderStreak: 0, skipStreak: 0, calibrationRuns: 0, loadDowns: [],
});

/**
 * A complete track. `range` is the base range [lo, hi]; `shownTop` is top(load) worked out by hand (the shown range is
 * [lo, shownTop]); `load` is in C or null.
 */
export function makeTrack(spec = {}) {
  const templateId = spec.templateId ?? '79D0BB3A';
  const method = spec.method ?? 'double';
  const range = spec.range === undefined ? [8, 12] : spec.range;
  const effort = spec.effort ?? [1, 2];
  const sets = spec.sets ?? 3;
  const load = spec.load === undefined ? null : spec.load;
  const shown = range === null ? null : [range[0], spec.shownTop ?? range[1]];
  const track = {
    trackId: spec.trackId ?? `tr-${templateId}-1`,
    slots: spec.slots ?? ['A0'],
    entryId: spec.entryId ?? null,
    templateId,
    templateType: spec.templateType ?? 'weight_reps',
    unit: spec.unit ?? 'kg',
    method,
    role: spec.role ?? 'main',
    unilateral: spec.unilateral ?? false,
    confidence: spec.confidence === undefined ? (load === null ? null : 'high') : spec.confidence,
    state: spec.state ?? (load === null && spec.templateType !== 'reps_only' && spec.grid !== null ? 'CALIBRATING' : 'PROGRESSING'),
    stateSince: spec.stateSince ?? 1,
    base: { sets: spec.baseSets ?? sets, repRange: range, effort: { rirMin: effort[0], rirMax: effort[1] } },
    rx: {
      load,
      sets,
      repRange: shown,
      target: spec.target === undefined ? (range === null ? null : range[0]) : spec.target,
      effort: { rirMin: effort[0], rirMax: effort[1] },
      topSet: spec.topSet ?? null,
      backoff: spec.backoff ?? null,
    },
    grid: spec.grid === undefined ? GRID.BAR : spec.grid,
    repsCap: spec.repsCap ?? 15,
    ceiling: spec.ceiling ?? null,
    reentryAt: spec.reentryAt ?? null,
    counters: { ...clone(ZERO_COUNTERS), ...(spec.counters ?? {}) },
    blockBest: spec.blockBest ?? null,
    e1rmRecent: spec.e1rmRecent ?? [],
    lastAnchor: spec.lastAnchor === undefined ? load : spec.lastAnchor,
    lastExposureAt: spec.lastExposureAt ?? null,
    pending: spec.pending ?? null,
    snooze: spec.snooze ?? null,
    remediesTried: spec.remediesTried ?? [],
  };
  if (spec.durationSec !== undefined) track.rx.durationSec = spec.durationSec;
  if (spec.distanceM !== undefined) track.rx.distanceM = spec.distanceM;
  if (spec.linearSteps !== undefined) track.linearSteps = spec.linearSteps;
  else if (method === 'linear') track.linearSteps = 1;
  if (spec.bodyweight !== undefined) track.bodyweight = spec.bodyweight;
  return track;
}

// ---------------------------------------------------------------------------------------------------------------
// Exposures ([SYN 2.3.3], plan.schema.json $defs/exposure). Weights are logged kilograms, as Hevy stores them.

/** One working set: s(60, 12), s(60, 12, {rpe: 8}), s(60, 12, {type: 'failure'}), s(null, 10). */
export function s(weightKg, reps, opts = {}) {
  const set = { type: opts.type ?? 'normal', weightKg, reps, rpe: opts.rpe ?? null };
  if (opts.durationSeconds !== undefined) set.durationSeconds = opts.durationSeconds;
  if (opts.distanceMeters !== undefined) set.distanceMeters = opts.distanceMeters;
  return set;
}

/** Sets at one load: at(60, 12, 12, 12). */
export const at = (weightKg, ...reps) => reps.map((r) => s(weightKg, r));

/** Sets at one load with an RPE each: rpeAt(60, [12, 8], [12, 8.5]). */
export const rpeAt = (weightKg, ...pairs) => pairs.map(([reps, rpe]) => s(weightKg, reps, { rpe }));

/** A timed set (duration types and weight_duration carries). */
export const timed = (seconds, weightKg = null) => s(weightKg, null, { durationSeconds: seconds });

/** A carried distance (short_distance_weight). */
export const carried = (weightKg, metres) => s(weightKg, null, { distanceMeters: metres });

export function makeExposure(spec) {
  return {
    workoutId: spec.id,
    slotKey: spec.slot ?? 'A0',
    trackId: spec.trackId ?? 'tr-79D0BB3A-1',
    matchedBy: spec.matchedBy ?? 'routine',
    startTime: spec.at,
    sets: spec.sets,
    extras: spec.extras ?? [],
    droppedSets: spec.droppedSets ?? 0,
    possiblePlaceholder: spec.placeholder ?? false,
    decisionId: null,
  };
}

/** Exposures of one track, one per entry of `list`, a week apart from `start` unless an entry gives `at`. */
export function series(trackId, list, start = '2026-11-02T17:00:00Z', stepDays = 7) {
  const t0 = Date.parse(start);
  return list.map((item, i) => makeExposure({
    id: item.id ?? `w-${String(i + 1).padStart(3, '0')}`,
    trackId,
    slot: item.slot,
    at: item.at ?? new Date(t0 + i * stepDays * 86400000).toISOString(),
    sets: item.sets,
    extras: item.extras,
    placeholder: item.placeholder,
    droppedSets: item.droppedSets,
  }));
}

// ---------------------------------------------------------------------------------------------------------------
// The decide() context. DESIGN.md 4.15 leaves DecideContext open (plan.schema.json: "DecideContext's fields are not
// fixed by the designs"); these are the inputs [PRO 2.4 to 2.15] say a decision reads: the run, the check-in of
// [PRO 4.5], the goals (the lean stall count), the body weight in C and the entry's rep class (top(L), 6a).

export const CHECKIN_NEUTRAL = deepFreeze({ pain: [], recovery: 'ok', sessionsFelt: 'about_right', bodyWeightTrend: 'skipped' });

export function decideContext(overrides = {}) {
  const { checkin, ...rest } = overrides;
  return {
    runId: 'run-0007',
    runAt: '2026-11-24T09:00:00Z',
    version: 7,
    goals: ['mass'],
    level: 'intermediate',
    repClass: 'compound',
    bodyweightC: null,
    checkin: { ...clone(CHECKIN_NEUTRAL), ...(checkin ?? {}) },
    ...rest,
  };
}

/**
 * decide() with deep-frozen inputs, so any mutation of an input throws (pure function, DESIGN.md 4.15). The inputs
 * are checked against plan.schema.json first, so a malformed test input fails as such and not as a package failure.
 */
export function runDecide(track, exposures, ctx = decideContext(), rules = R) {
  assertSchema('track', track, 'stateBefore');
  for (const e of exposures) assertSchema('exposure', e, `exposure ${e.workoutId}`);
  const decide = api('decide');
  return decide(deepFreeze(clone(track)), deepFreeze(clone(exposures)), deepFreeze(clone(ctx)), rules);
}

/** Runs decide once per group of exposures, feeding each stateAfter into the next run. */
export function runChain(track, groups, ctxFor = () => decideContext(), rules = R) {
  const results = [];
  let state = track;
  groups.forEach((group, i) => {
    const result = runDecide(state, group, ctxFor(i), rules);
    assertDecisionShape(result, rules);
    results.push(result);
    state = result.stateAfter;
  });
  return results;
}

// ---------------------------------------------------------------------------------------------------------------
// Assertions shared by the decision tests.

export const PROPOSAL_ID = /^pr-[0-9a-f]{12}$/;
export const QUESTION_ID = /^q-[0-9a-f]{8,}$/;

export function sameInstant(actual, expected, message) {
  assert.equal(typeof actual, 'string', message ?? `expected an ISO instant, got ${actual}`);
  assert.equal(Date.parse(actual), Date.parse(expected), message ?? `${actual} is not the instant ${expected}`);
}

/** The DecisionResult envelope of [PRO 4.2]. */
export function assertDecisionShape(result, rules = R) {
  assert.equal(typeof result, 'object');
  assert.notEqual(result, null);
  assert.equal(typeof result.outcome?.kind, 'string', 'outcome.kind');
  assert.equal(typeof result.reason?.code, 'string', 'reason.code');
  assert.equal(typeof result.rule, 'string', 'rule');
  assert.ok(result.rule.length > 0, 'rule is not empty');
  assert.ok(Array.isArray(result.proposals), 'proposals is an array');
  assert.ok(Array.isArray(result.questions), 'questions is an array');
  assert.ok(Array.isArray(result.observations), 'observations is an array');
  assert.equal(result.rulesVersion, rules.version, 'rulesVersion records the rules in use');
  assert.match(String(result.engineVersion), /^\d+\.\d+\.\d+/, 'engineVersion');
  assertSchema('track', result.stateAfter, 'stateAfter');
  // A proposal opened by a decision carries at least its identity ([PRO 2.12] "Ids"); the full [PRO 4.4] shape is
  // checked on the candidate that recalculate() returns (runRecalc), since ranking may need plan-level inputs.
  for (const p of result.proposals) {
    assert.match(String(p.proposalId), PROPOSAL_ID, `proposal ${p.kind} id`);
    assert.match(String(p.kind), /^[A-Z][A-Z0-9_]*$/, 'proposal kind');
    assert.equal(typeof p.scope, 'object', `proposal ${p.kind} scope`);
    assert.equal(typeof p.trigger, 'object', `proposal ${p.kind} trigger`);
  }
  for (const q of result.questions) assertSchema('question', q, `question ${q.kind}`);
}

/** Outcome kind, reason code and the prescription after the decision. */
export function assertDecision(result, expected, rules = R) {
  assertDecisionShape(result, rules);
  if (expected.kind !== undefined) assert.equal(result.outcome.kind, expected.kind, 'outcome.kind');
  if (expected.reason !== undefined) assert.equal(result.reason.code, expected.reason, 'reason.code');
  const rx = result.stateAfter.rx;
  if (expected.load !== undefined) assert.equal(rx.load, expected.load, 'stateAfter.rx.load');
  if (expected.target !== undefined) assert.equal(rx.target, expected.target, 'stateAfter.rx.target');
  if (expected.repRange !== undefined) assert.deepEqual(rx.repRange, expected.repRange, 'stateAfter.rx.repRange');
  if (expected.sets !== undefined) assert.equal(rx.sets, expected.sets, 'stateAfter.rx.sets');
  if (expected.state !== undefined) assert.equal(result.stateAfter.state, expected.state, 'stateAfter.state');
  if (expected.counters !== undefined) {
    for (const [key, value] of Object.entries(expected.counters)) {
      assert.deepEqual(result.stateAfter.counters[key], value, `stateAfter.counters.${key}`);
    }
  }
  if (expected.blockBest !== undefined) assert.deepEqual(result.stateAfter.blockBest, expected.blockBest, 'blockBest');
  if (expected.proposals !== undefined) {
    assert.deepEqual(result.proposals.map((p) => p.kind).sort(), [...expected.proposals].sort(), 'proposal kinds');
  }
  if (expected.questions !== undefined) {
    assert.deepEqual(result.questions.map((q) => q.kind).sort(), [...expected.questions].sort(), 'question kinds');
  }
}

/** The one proposal of `kind`, checked against its own id rule ([PRO 2.12] "Ids"). */
export function proposalOf(result, kind) {
  const found = result.proposals.filter((p) => p.kind === kind);
  assert.equal(found.length, 1, `exactly one ${kind} proposal (got ${result.proposals.map((p) => p.kind).join(', ') || 'none'})`);
  const p = found[0];
  assert.match(p.proposalId, PROPOSAL_ID);
  assert.equal(p.proposalId, api('proposalId')(p.kind, p.scope, p.trigger), 'proposalId derives from {kind, scope, trigger}');
  return p;
}

export function questionOf(result, kind) {
  const found = result.questions.filter((q) => q.kind === kind);
  assert.equal(found.length, 1, `exactly one ${kind} question (got ${result.questions.map((q) => q.kind).join(', ') || 'none'})`);
  assert.match(found[0].questionId, QUESTION_ID);
  return found[0];
}

// ---------------------------------------------------------------------------------------------------------------
// Plans (DESIGN.md 6c, plan.schema.json; profile.schema.json). Synthetic; schema-valid by construction (checked in
// progress-exports.test.mjs).

const PROFILE_SCHEMA = JSON.parse(readFileSync(path.join(REPO, 'schemas', 'profile.schema.json'), 'utf8'));
export const profileProblems = (value) => validateJson(PROFILE_SCHEMA, value);
export const planProblems = (value) => validateJson(PLAN_SCHEMA, value);

export const HASH = (digit) => `sha256:${String(digit).repeat(64)}`;

/**
 * The harness lifter's answers to the equipment grid questions ([STR 3.1], profile equipment.grids), in display units:
 * dumbbells 2 to 30 kg in 2 kg steps, selectorised stacks 5 to 100 kg, assistance 0 to 50 kg in 5 kg steps and a belt
 * 0 to 40 kg in 2.5 kg steps, so the current grid of a track ([PRO 2.22] step 4's grid sub-step) is GRID.DB,
 * GRID.STACK, GRID.ASSIST or GRID.BELT; barbells use the default grid, GRID.BAR.
 */
export const GRID_ANSWERS = deepFreeze({
  dumbbell: { unit: 'kg', values: Array.from({ length: 15 }, (_, i) => 2 * (i + 1)) },
  machine: { unit: 'kg', min: 5, step: 5, max: 100 },
  assistance: { unit: 'kg', min: 0, step: 5, max: 50 },
  added_load: { unit: 'kg', min: 0, step: 2.5, max: 40 },
});

export function makeProfile(overrides = {}) {
  return {
    schema: 'profile/1',
    planName: 'Full Body 3x',
    language: 'en',
    confirmedAt: '2026-09-01',
    experience: { stated: 'intermediate', confirmed: 'intermediate', returning: false },
    goals: ['mass'],
    schedule: { days: 3, reliable: true },
    sessionCapMin: 60,
    exercisesPerSession: 'auto',
    focus: null,
    injuries: [],
    health: {
      screen: { heartCondition: false, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false },
      flag: false,
      clearance: 'not_needed',
    },
    population: { ageRange: '18_39', ageYears: null },
    conservative: { value: false, reasons: [] },
    planType: 'full_body',
    customSessions: null,
    equipment: {
      location: 'commercial_gym', items: [], confirmed: [], exclude: [], grids: clone(GRID_ANSWERS), dumbbellConvention: 'per_dumbbell',
      gymChanged: false,
    },
    units: { weight: 'kg', perEntry: {} },
    bodyweight: { kg: 80, source: 'interview', date: '2026-09-01' },
    preferences: { loved: [], disliked: [], mustInclude: [], mustExclude: [], notes: '' },
    warmupSets: false,
    supersets: 'if_needed',
    optOuts: [],
    excludedMuscles: [],
    knownLifts: [],
    lifestyle: { sleepStress: null, physicalJob: null, cardio: null },
    anythingElse: '',
    acceptedDecisions: [],
    overrides: { ban: [], pin: [], setsDelta: [], forcePair: [], forbidPair: [] },
    consents: { customExercises: [] },
    ...overrides,
  };
}

/**
 * A managed slot of a session, referencing one track. `restSource` and `supersetSource` (DESIGN.md 6c) default to
 * `plan`: the generator set the rest, and the slot is outside a pair (`supersetGroup` null) or in a pair the plan
 * formed.
 */
export function makeSlot(spec) {
  return {
    key: spec.key,
    entryId: spec.entryId ?? null,
    templateId: spec.templateId,
    templateType: spec.templateType ?? 'weight_reps',
    trackId: spec.trackId ?? `tr-${spec.templateId}-1`,
    managed: spec.managed ?? true,
    noteMode: spec.noteMode ?? 'generated',
    origin: { slotType: spec.slotType ?? 'count', ...(typeof spec.anchor === 'string' ? { anchor: spec.anchor } : {}) },
    scheme: spec.scheme ?? 'double',
    warmups: [],
    restSeconds: spec.restSeconds ?? 120,
    restSource: spec.restSource ?? 'plan',
    supersetGroup: spec.supersetGroup ?? null,
    supersetSource: spec.supersetSource ?? 'plan',
    cautionIds: spec.cautionIds ?? [],
    extraRir: spec.extraRir ?? 0,
    alternatives: spec.alternatives ?? [],
    because: 'tier',
    clearedRegions: [],
  };
}

export function makeSession(key, slots, spec = {}) {
  return {
    key,
    title: `${key} - Full Body`,
    kind: spec.kind ?? 'FB',
    status: spec.status ?? 'active',
    agreedCount: spec.agreedCount ?? slots.length,
    userRoutineLines: [],
    slots,
  };
}

/** DESIGN.md 4.12 `inputsHash`: contentHash of {profile, rulesHash, databaseHash, taxonomyVersion, phrasebookHash, isPro}. */
export function inputsHashOf({ profile, rules = R, db, taxonomy = TAXONOMY, phrasebook = null, isPro = null }) {
  return contentHash({
    profile, rulesHash: rules.hash, databaseHash: db.hash, taxonomyVersion: taxonomy.taxonomyVersion,
    phrasebookHash: phrasebook === null ? null : (phrasebook.hash ?? contentHash(phrasebook)), isPro,
  });
}

/**
 * The validator's context for a head in a recalculation (DESIGN.md 4.12, mode recalc), an English plan, no account;
 * `catalog` (the synced catalog, `{templates}`) when a slot outside the database needs it (C1, DESIGN.md 8.11).
 */
export const validatorContext = (plan, { db, rules = R, catalog }) => ({
  profile: plan.profile, db, rules, taxonomy: TAXONOMY, resolution: makeResolution(db), phrasebook: null, mode: 'recalc',
  ...(catalog === undefined ? {} : { catalog }),
});

/** validatePlan (S4-11) on a plan, for building and checking test inputs only. */
export const headValidation = (plan, opts) => validatePlan(plan, validatorContext(plan, opts));

/** The stamp DESIGN.md 4.12 gives a plan validated under `db` and `rules` (section 9 "Stamp"; plan.schema validation). */
export function stampOf(plan, { db, rules = R, passed = true }) {
  return {
    planSha256: contentHash(plan.prescription), inputsSha256: inputsHashOf({ profile: plan.profile, rules, db }),
    validatorVersion: '1.0.0', rulesVersion: rules.version, databaseVersion: db.version, passed, at: plan.header.createdAt,
  };
}

/**
 * Settles a head as a confirmed build leaves it: every checked major it does not train is excluded, and every other
 * decision-class finding is accepted with its scope (the profile's acceptedDecisions). Returns the validation result.
 */
function settleHead(plan, opts) {
  let result = headValidation(plan, opts);
  const zero = result.findings.filter((f) => f.code === 'MUSCLE_ZERO' && !f.accepted).map((f) => f.scope.muscle);
  if (zero.length > 0) {
    plan.profile.excludedMuscles = [...new Set([...plan.profile.excludedMuscles, ...zero])].sort();
    result = headValidation(plan, opts);
  }
  const open = result.findings.filter((f) => f.severity === 'decision' && !f.accepted);
  if (open.length > 0) {
    plan.profile.acceptedDecisions = [
      ...plan.profile.acceptedDecisions,
      ...open.map((f) => ({ code: f.code, scope: clone(f.scope), choice: 'accept', at: plan.profile.confirmedAt })),
    ];
    result = headValidation(plan, opts);
  }
  return result;
}

/**
 * The committed head of a later run: the candidate's plan as `apply` commits it, validated and stamped under the
 * run's inputs (DESIGN.md 4.14, 4.19), so the next run sees unchanged inputs unless it changes them.
 */
export function commit(candidate, { db = makeDatabase(), rules = R, catalog } = {}) {
  const plan = clone(candidate.plan);
  const result = headValidation(plan, { db, rules, catalog });
  plan.validation = stampOf(plan, { db, rules, passed: result.passed });
  return plan;
}

/**
 * A plan holding `tracks` (Track[]) and `sessions` (Session[]); each session is bound to the routine r-<key>.
 * `runtime`, `header`, `planState` and `profile` override their defaults field by field. The head is settled and
 * stamped as validated under the database `db` (default the toy database) and the rules `R` (`stampRules`), so a run
 * given the same database, rules and profile sees unchanged inputs ([PRO 2.22] step 4, DESIGN.md 4.12 stampMatches);
 * `settle: false` leaves the profile as given (the stamp still says passed). `versions` overrides the versions record
 * and `validation` the stamp, field by field; `catalog` is the synced catalog the head was validated with.
 */
export function makePlan(spec) {
  const plan = buildPlan(spec);
  const opts = { db: spec.db ?? makeDatabase(), rules: spec.stampRules ?? R, catalog: spec.catalog };
  const passed = spec.settle === false ? true : settleHead(plan, opts).passed;
  plan.validation = { ...stampOf(plan, { ...opts, passed }), ...(spec.validation ?? {}) };
  return plan;
}

/** Why a head does not pass the validator, for the precondition of runRecalc. */
export function headProblems(plan, opts) {
  return headValidation(plan, opts).blocking;
}

function buildPlan(spec) {
  const tracks = Object.fromEntries(spec.tracks.map((t) => [t.trackId, t]));
  const bindings = Object.fromEntries(spec.sessions.map((s) => [s.key, {
    routineId: `r-${s.key.toLowerCase()}`, routineIdHistory: [], status: s.status === 'retired' ? 'retired' : 'active',
  }]));
  const stampDb = spec.db ?? TOY_DB_STAMP;
  const version = spec.header?.version ?? 7;
  return {
    schema: 'plan/1',
    planId: 'full-body-3x',
    name: 'Full Body 3x',
    header: {
      version,
      parentVersion: version > 1 ? version - 1 : null,
      kind: 'prescription',
      source: 'recalc',
      rollbackOf: null,
      createdAt: '2026-11-17T09:00:00Z',
      appliedAt: '2026-11-17T09:02:00Z',
      contentHash: HASH(1),
      parentHash: version > 1 ? HASH(2) : null,
      engineVersion: '1.0.0',
      noteVersion: version,
      verification: 'verified',
      ...(spec.header ?? {}),
    },
    versions: {
      database: { version: stampDb.version, hash: stampDb.hash },
      rules: { version: R.version, hash: R.hash },
      taxonomy: { version: '1.0.0' },
      phrasebook: null,
      ...(spec.versions ?? {}),
    },
    profile: makeProfile(spec.profile ?? {}),
    prescription: {
      sessions: spec.sessions,
      tracks,
      overlays: spec.overlays ?? {},
      planState: { state: 'ACTIVE', lastEasyWeekEnd: null, lastVolumeChange: null, overlayHistory: [], ...(spec.planState ?? {}) },
    },
    hevy: {
      mode: 'hevy', folderId: 4242, folderTitle: 'Full Body 3x', bindings, retired: {}, customTemplates: {},
    },
    notes: { language: 'en', budgetChars: 400, phrasebookHash: null },
    runtime: {
      runCounter: 7,
      activeFrom: '2026-09-01T10:00:00Z',
      ledger: {},
      exposures: {},
      decisions: {},
      pushed: {},
      sync: {
        policy: { rangeClearedByAuto: null },
        observations: { rangedUpdated: 0, rangedKept: 0, fixedUpdated: 0, fixedKept: 0 },
        lastRunAt: null,
        lastWorkoutAt: null,
      },
      proposals: {},
      questions: {},
      snoozes: {},
      ...(spec.runtime ?? {}),
    },
    validation: {
      planSha256: HASH(4), inputsSha256: HASH(5), validatorVersion: '1.0.0', rulesVersion: R.version,
      databaseVersion: '1.0.0', passed: true, at: '2026-11-17T09:00:00Z',
    },
    changelog: [],
  };
}

/** A matched ledger entry for a workout from routine r-<session>, with its exposure keys. */
export function ledgerEntry(startTime, session, exposureKeys = [], spec = {}) {
  return {
    status: spec.status ?? 'matched',
    fingerprint: spec.fingerprint ?? 'a'.repeat(64),
    routineId: session === null ? null : `r-${session.toLowerCase()}`,
    startTime,
    matchedVersion: spec.matchedVersion ?? 1,
    exposureKeys,
    detached: {},
  };
}

// ---------------------------------------------------------------------------------------------------------------
// recalculate() inputs (DESIGN.md 4.15). The database is S3-03's toy database (test/fixtures/db/toy-base.json, read
// only) as the Database shape of DESIGN.md 4 ("entries: Map<entryId, Entry>, byTemplate: Map<templateId, entryId>"),
// with per-test patches; the resolution is [TAX 4.4]'s with every entry available by id. Rebased, Checkin, GeneratorApi
// and Candidate are named but not spelled out by the design; recalcInput() is the one place that shapes them:
// Rebased carries the rebased plan and the run's open exposures, with nothing pinned or adopted unless a test says so.

const TOY_DB = JSON.parse(readFileSync(path.join(REPO, 'test', 'fixtures', 'db', 'toy-base.json'), 'utf8'));

export function toyEntry(id, patch = {}) {
  const entry = TOY_DB.entries.find((e) => e.id === id);
  if (!entry) throw new Error(`toy database has no entry ${id}`);
  return { ...clone(entry), ...clone(patch) };
}

/** The toy database with per-entry patches (each patch replaces the named fields whole) and `extra` entries added. */
export function makeDatabase(patches = {}, extra = []) {
  const list = [...TOY_DB.entries.map((e) => toyEntry(e.id, patches[e.id] ?? {})), ...clone(extra)];
  list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    version: '1.0.0',
    hash: contentHash(list),
    taxonomyVersion: '1.0.0',
    entries: new Map(list.map((e) => [e.id, e])),
    byTemplate: new Map(list.map((e) => [e.hevy.templateId, e.id])),
    slices: ['push-horizontal', 'push-vertical', 'pull-horizontal', 'pull-vertical', 'knee', 'hip', 'arms', 'trunk-calves-neck'],
  };
}

/**
 * [TAX 4.4]'s resolution with every entry resolved by id; `status` 'available_unverified' is local-only mode ([TAX
 * T4]: no catalog, built-in ids are global), and `overrides` sets single entries' statuses.
 */
export function makeResolution(db, { status = 'available', overrides = {} } = {}) {
  const entries = {};
  const templateToEntry = {};
  for (const [id, e] of db.entries) {
    entries[id] = {
      status: overrides[id] ?? status, via: 'id', templateId: e.hevy.templateId, reason: null, titleDrift: null, candidates: [], keptBy: null,
    };
    templateToEntry[e.hevy.templateId] = id;
  }
  return { taxonomyVersion: '1.0.0', dbVersion: db.version, catalogFetchedAt: '2026-11-01T00:00:00Z', entries, templateToEntry };
}

const TOY_DB_STAMP = (() => {
  const db = makeDatabase();
  return { version: db.version, hash: db.hash };
})();

/** The taxonomy (data/taxonomy.json through the built loader, DESIGN.md 4.16): pattern kinds give rep and rest classes. */
export const TAXONOMY = loadTaxonomy({ root: REPO });

/** A generator that must not be used: any use is reported as a test failure with the member's name. */
export const UNUSED_GENERATOR = new Proxy({}, {
  get(_, name) {
    if (name === 'then' || typeof name === 'symbol') return undefined;
    return () => { throw new Error(`GeneratorApi.${String(name)} was called in a run with no restructure`); };
  },
});

/**
 * The plan-level restructure kinds whose options the generator lays out when the proposal is offered ([PRO 2.13] rows
 * 2 and 3): a plan whose 28-day window holds few plan workouts, missed outside one break, makes RESTRUCTURE_FEWER_DAYS
 * due in any run that builds a candidate, whatever else the test is about.
 */
export const WINDOW_RESTRUCTURES = Object.freeze(['RESTRUCTURE_FEWER_DAYS', 'RESTRUCTURE_SHORTER']);

const currentLayout = (args) => ({
  options: [{ id: 'GENERATED', prescription: clone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks }), validatorOk: true }],
  recommended: 'GENERATED',
});

/**
 * A GeneratorApi test double (DESIGN.md 4.15, injected into recalculate) that records every call in `calls` as
 * `{member, args}`. `restructure(args)` answers with `spec.restructure(args)` (`{options: [{id, prescription:
 * {sessions, tracks}, validatorOk, effect?}], recommended}`); without one it lays out the current plan as the one
 * option of a window restructure (WINDOW_RESTRUCTURES) and fails the test for any other kind;
 * `buildPool(args)` reports `spec.removed` (`{entryId, reason}[]`) with every other database entry in the pool;
 * `selectForSlot(args)` answers `spec.selectForSlot(args)`, or null (no pool entry left for the slot).
 */
export function recordingGenerator(spec = {}) {
  const calls = [];
  return {
    calls,
    restructure(args) {
      calls.push({ member: 'restructure', args });
      if (typeof spec.restructure === 'function') return spec.restructure(args);
      if (WINDOW_RESTRUCTURES.includes(args?.kind)) return currentLayout(args);
      throw new Error(`GeneratorApi.restructure was called (${args?.kind}) in a run that needs none`);
    },
    buildPool(args) {
      calls.push({ member: 'buildPool', args });
      const removed = clone(spec.removed ?? []);
      const gone = new Set(removed.map((r) => r.entryId));
      const pool = [...(args?.db?.entries?.values?.() ?? [])].filter((e) => !gone.has(e.id));
      return { pool, removed, restrictedSides: [], emptySides: [], excused: [] };
    },
    selectForSlot(args) {
      calls.push({ member: 'selectForSlot', args });
      return typeof spec.selectForSlot === 'function' ? spec.selectForSlot(args) : null;
    },
  };
}

/**
 * A generator double for runs whose plan-level signals may make a restructure proposal due ([PRO 2.13]): the generator
 * lays out a proposal's options when it is offered, so this one answers every restructure with the current layout as
 * its one option.
 */
export function offeringGenerator() {
  return recordingGenerator({ restructure: currentLayout });
}

/**
 * The Rebased record of DESIGN.md 4.13: `{planId, runId, plan, exposures, pinned, adopted, adoptedSlots, repairs,
 * skipped, evidenceOnly, workouts, questions, routines, policy}`. `spec.rebased` overrides any field: `plan` (the
 * rebased plan, default the head), `pinned` (track ids an adopted value pins), `adopted` (the app edits as changelog
 * sources), `adoptedSlots` (slot keys swapped in or added in the app this run), `repairs` ([SYN 2.3.9]), `skipped`
 * (`{workoutId, startTime, slots}` of this run's new plan workouts), `evidenceOnly` (exposure keys logged under an
 * older, different prescription), `workouts` (`{id, startTime, endTime, routineId}`, the time-cap signal) and
 * `routines` (one per active routine, default `resolved` with layout `current`). `questions` is always empty.
 */
export function rebasedOf(spec) {
  const plan = spec.rebased?.plan ?? spec.plan;
  const runCounter = (spec.plan.runtime?.runCounter ?? 0) + 1;
  return {
    planId: spec.plan.planId,
    runId: `run-${String(runCounter).padStart(4, '0')}`,
    pinned: [],
    adopted: [],
    adoptedSlots: [],
    repairs: [],
    skipped: [],
    evidenceOnly: [],
    workouts: [],
    routines: plan.prescription.sessions.filter((s) => s.status === 'active').map((s) => ({
      session: s.key, routineId: plan.hevy.bindings[s.key]?.routineId ?? null, status: 'resolved', layout: 'current',
    })),
    policy: clone(plan.runtime.sync.policy),
    ...(spec.rebased ?? {}),
    questions: [],
    plan,
    exposures: spec.exposures ?? [],
  };
}

/**
 * The recalculate() input of DESIGN.md 4.15. `taxonomy` is always passed (default the loaded taxonomy) and
 * `answered` (this run's answered `validator` and `injury-check` questions, see answeredQuestion) defaults to none;
 * `answers`, `freeText`, `account` (C20's `{isPro, otherRoutines}`), `catalog` and `strength` (4.6's input for new
 * tracks' starting loads) are passed only when a test gives them.
 */
export function recalcInput(spec) {
  const db = spec.db ?? makeDatabase();
  const input = {
    plan: spec.plan,
    rebased: rebasedOf(spec),
    checkin: { ...clone(CHECKIN_NEUTRAL), ...(spec.checkin ?? {}) },
    profileChanges: spec.profileChanges ?? {},
    decisions: spec.decisions ?? {},
    answered: spec.answered ?? [],
    requests: spec.requests ?? [],
    bodyWeight: spec.bodyWeight ?? null,
    runAt: spec.runAt,
    db,
    rules: spec.rules ?? R,
    taxonomy: spec.taxonomy ?? TAXONOMY,
    resolution: spec.resolution ?? makeResolution(db),
    generator: spec.generator ?? recordingGenerator(),
  };
  if (spec.answers !== undefined) input.answers = spec.answers;
  if (spec.freeText !== undefined) input.freeText = spec.freeText;
  if (spec.account !== undefined) input.account = spec.account;
  if (spec.catalog !== undefined) input.catalog = spec.catalog;
  if (spec.strength !== undefined) input.strength = spec.strength;
  return input;
}

/**
 * The option ids of the answered questions. The design names the options by label only ([SYN 2.3.10]); this reading
 * gives them these ids (`use-plan` as reconcile's other "Put plan's back" option).
 */
export const ANSWER_OPTIONS = deepFreeze({
  'use-plan': "Put plan's back", 'keep-change': 'Keep my change', drop: 'Drop it', 'keep-unmanaged': 'Keep mine unmanaged',
  'doesnt-bother': "Doesn't bother it", 'not-now': 'Not now',
});

const canonicalScope = (scope) => JSON.stringify(Object.fromEntries(Object.entries(scope).sort(([a], [b]) => (a < b ? -1 : 1))));
const shortId = (value) => `q-${contentHash(value).slice('sha256:'.length, 'sha256:'.length + 12)}`;

/**
 * One answered `validator` question for `answered` (DESIGN.md 4.15, [SYN 2.3.10]), listing the findings it was raised
 * for. For a value the user set in an earlier run, which no diff item raised, its `itemKeys` are its findings' `code +
 * ":" + canonical(scope)` strings, sorted; `itemKeys` gives the keys of the diff items of an adopted edit instead.
 * `options` (ids of ANSWER_OPTIONS, recommended first) defaults to the decision class's two: "Keep my change" first for
 * a rest or a competing or declined pair, "Put plan's back" first otherwise. `slots` gives the slots of the adopted
 * edits a finding of the whole session was raised for (`slot` too when there is one), as reconcile's question lists them.
 */
export function answeredQuestion({ session, findings, option, routineId = `r-${session.toLowerCase()}`, itemKeys, options, slots }) {
  const keys = itemKeys ?? findings.map((f) => `${f.code}:${canonicalScope(f.scope)}`).sort();
  const putFirst = findings.some((f) => f.code !== 'REST_OUTSIDE_RANGE' && f.code !== 'SUPERSET_COMPETING' && f.code !== 'SUPERSET_DECLINED');
  const ids = options ?? (putFirst ? ['use-plan', 'keep-change'] : ['keep-change', 'use-plan']);
  const listed = ids.map((id) => ({ id, label: ANSWER_OPTIONS[id] }));
  const slotFields = slots === undefined ? {} : { ...(slots.length === 1 ? { slot: slots[0] } : {}), slots: [...slots].sort() };
  return {
    question: {
      questionId: shortId({ kind: 'validator', routineId, itemKeys: keys, hash: null }),
      kind: 'validator', header: 'Plan check', routineId, session, itemKeys: keys, ...slotFields, findings: clone(findings), options: listed,
      recommended: ids[0],
    },
    option,
  };
}

/**
 * One answered `injury-check` question ([SYN 2.3.10]): one per slot outside the database, naming every reported region
 * it is not cleared for, its one item key `"INJURY_CHECK:" + canonical({regions, slot})` with the regions sorted; its
 * options "Doesn't bother it", "Put plan's back" when a plan exercise stood there, and "Drop it".
 */
export function answeredInjuryCheck({ session, slot, regions, option, routineId = `r-${session.toLowerCase()}`, putBack = false }) {
  const itemKeys = [`INJURY_CHECK:${canonicalScope({ regions: [...regions].sort(), slot })}`];
  const ids = ['doesnt-bother', ...(putBack ? ['use-plan'] : []), 'drop'];
  return {
    question: {
      questionId: shortId({ kind: 'injury-check', routineId, itemKeys, hash: null }),
      kind: 'injury-check', header: 'Injury', routineId, session, itemKeys, findings: [], options: ids.map((id) => ({ id, label: ANSWER_OPTIONS[id] })),
      recommended: ids[0],
    },
    option,
  };
}

/**
 * recalculate() on a schema-checked, validated head with frozen plain inputs; returns the Candidate. A head must pass
 * the validator under the inputs it was stamped with and carry a current stamp (its planSha256 is its prescription's),
 * as every committed head does; `headAsIs: true` skips that precondition for a test that needs another head.
 */
export function runRecalc(spec) {
  assert.deepEqual(planProblems(spec.plan), [], 'the head plan matches plan.schema.json');
  if (spec.headAsIs !== true) {
    assert.equal(spec.plan.validation.passed, true, 'the head is a validated plan');
    assert.equal(spec.plan.validation.planSha256, contentHash(spec.plan.prescription), 'the head carries its own stamp (commit() a candidate before running it again)');
  }
  for (const e of spec.exposures ?? []) assertSchema('exposure', e, `exposure ${e.workoutId}`);
  const input = recalcInput(spec);
  deepFreeze(input.plan);
  deepFreeze(input.rebased);
  const candidate = api('recalculate')(input);
  assert.ok(['prescription', 'state', 'none'].includes(candidate.kind), `candidate kind ${candidate.kind}`);
  assert.ok(Array.isArray(candidate.changelog), 'changelog is an array');
  assert.ok(Array.isArray(candidate.proposals), 'proposals is an array');
  for (const item of candidate.changelog) assertSchema('changelogItem', item, `changelog item ${item.kind}`);
  for (const p of candidate.proposals) assertSchema('proposal', p, `proposal ${p.kind}`);
  const prescriptionSchema = { $defs: PLAN_SCHEMA.$defs, ...PLAN_SCHEMA.properties.prescription };
  assert.deepEqual(validateJson(prescriptionSchema, candidate.plan.prescription), [], 'the candidate prescription matches plan.schema.json');
  return candidate;
}

/**
 * [PRO 2.17] no-silent-change: every path under /tracks/<id>/rx, /sessions and /overlays where the candidate's
 * prescription differs from the head's is covered, by prefix, by some changelog item's paths.
 */
export function uncoveredPaths(head, candidate, changelog) {
  const diffs = [];
  const walk = (a, b, at) => {
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    const objects = a !== null && b !== null && typeof a === 'object' && typeof b === 'object';
    if (!objects || Array.isArray(a) !== Array.isArray(b)) { diffs.push(at); return; }
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) walk(a[k], b[k], `${at}/${k}`);
  };
  const ids = new Set([...Object.keys(head.tracks), ...Object.keys(candidate.tracks)]);
  for (const id of ids) walk(head.tracks[id]?.rx, candidate.tracks[id]?.rx, `/tracks/${id}/rx`);
  walk(head.sessions, candidate.sessions, '/sessions');
  walk(head.overlays, candidate.overlays, '/overlays');
  const covered = (p) => changelog.some((item) => item.paths.some((q) => p === q || p.startsWith(`${q}/`)));
  return diffs.filter((p) => !covered(p));
}

// ---------------------------------------------------------------------------------------------------------------
// The superset plan of the re-fit and answer tests (DESIGN.md 6c restSource and supersetSource; [PRO 2.22] step 4;
// edge cases 76 and 78). Sessions A, B and C each start with Squat (Barbell). A pairs Seated Cable Row - V Grip
// (Cable) (first, rest 0) with Chest Press (Machine) (last, its round rest 90 s), a pair the plan formed; B pairs Lat
// Pulldown (Cable) (first, timer off) with the chest press (last, 90 s), a pair the user formed in the app in an
// earlier run (supersetSource user, both rests the user's); C holds the row and the press as straight sets at 120 s.
// Every track is a compound at the generator's intermediate effort 1-2 and every straight rest lies in compound
// rest.ranges [120, 180] ([GEN 2.7]); first applied 10 days before 2026-11-24, so a run then raises no window signal.

export const PAIR_TRACKS = Object.freeze({ SQUAT: 'tr-D04AC939-1', ROW: 'tr-0393F233-1', PRESS: 'tr-7EB3F7C3-1', PULL: 'tr-6A6C31A5-1' });

const toySlot = (key, entryId, extra = {}) => makeSlot({ key, entryId, templateId: toyEntry(entryId).hevy.templateId, ...extra });

/**
 * `a1`, `a2`, `b1`, `b2` override the members' slot fields; `planPair: false` makes A's row and press straight sets and
 * `userPair: false` B's pulldown and press; `profile`, `db` and `tracks` (by name: squat, row, press, pull) as makePlan.
 */
export function pairPlan({ a1 = {}, a2 = {}, b1 = {}, b2 = {}, planPair = true, userPair = true, profile = {}, db, tracks = {} } = {}) {
  const planFields = planPair ? { supersetGroup: 0, supersetSource: 'plan' } : {};
  const userFields = userPair ? { supersetGroup: 0, supersetSource: 'user', restSource: 'user' } : {};
  const last = '2026-11-20T17:00:00Z';
  const sessions = [
    makeSession('A', [
      toySlot('A0', 'squat_barbell'), toySlot('A1', 'cable_row_v', { ...planFields, restSeconds: planPair ? 0 : 120, ...a1 }),
      toySlot('A2', 'chest_press_machine', { ...planFields, restSeconds: planPair ? 90 : 120, ...a2 }),
    ]),
    makeSession('B', [
      toySlot('B0', 'squat_barbell'), toySlot('B1', 'lat_pulldown_cable', { ...userFields, restSeconds: userPair ? 0 : 120, ...b1 }),
      toySlot('B2', 'chest_press_machine', { ...userFields, restSeconds: userPair ? 90 : 120, ...b2 }),
    ]),
    makeSession('C', [toySlot('C0', 'squat_barbell'), toySlot('C1', 'cable_row_v'), toySlot('C2', 'chest_press_machine')]),
  ];
  const trackList = [
    makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], load: 10000, target: 7, slots: ['A0', 'B0', 'C0'], role: 'main', lastExposureAt: last, ...(tracks.squat ?? {}) }),
    makeTrack({ templateId: '0393F233', entryId: 'cable_row_v', grid: GRID.STACK, range: [8, 12], load: 5000, target: 10, slots: ['A1', 'C1'], role: 'accessory', lastExposureAt: last, ...(tracks.row ?? {}) }),
    makeTrack({ templateId: '7EB3F7C3', entryId: 'chest_press_machine', grid: GRID.STACK, range: [8, 12], load: 5000, target: 10, slots: ['A2', 'B2', 'C2'], role: 'accessory', lastExposureAt: last, ...(tracks.press ?? {}) }),
    makeTrack({ templateId: '6A6C31A5', entryId: 'lat_pulldown_cable', grid: GRID.STACK, range: [8, 12], load: 5500, target: 10, slots: ['B1'], role: 'accessory', lastExposureAt: last, ...(tracks.pull ?? {}) }),
  ];
  return makePlan({
    tracks: trackList, sessions, db, profile: { schedule: { days: 3, reliable: true }, ...profile },
    planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: '2026-11-14T10:00:00Z' },
    header: { createdAt: '2026-11-21T09:00:00Z' },
  });
}

export const slotOf = (candidate, key) => candidate.plan.prescription.sessions.flatMap((s) => s.slots).find((s) => s.key === key);
export const pairFields = (s) => ({ restSeconds: s.restSeconds, restSource: s.restSource, supersetGroup: s.supersetGroup, supersetSource: s.supersetSource });
export const straightPlan = (rest) => ({ restSeconds: rest, restSource: 'plan', supersetGroup: null, supersetSource: 'plan' });
/** Whether some changelog item that `filter` accepts covers `path` by prefix ([PRO 2.17]). */
export const pathCovered = (candidate, path, filter = () => true) =>
  candidate.changelog.some((c) => filter(c) && c.paths.some((p) => path === p || path.startsWith(`${p}/`)));
