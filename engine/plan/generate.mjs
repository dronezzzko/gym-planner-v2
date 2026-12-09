import { fail } from '../util/errors.mjs';
import { canonicalJson, contentHash } from '../util/canonical.mjs';
import { indexTaxonomy, normType, repClassOf } from '../db/load.mjs';
import { budgetSec, sessionSec, workSec } from './time.mjs';
import { countWeek, fullBodyCheck } from './volume.mjs';
import { analysePool, compareKeys, creditedPrimaries, creditedSecondaries, deriveProfileFlags, groupHolds, hardSetsOf, isMedical, plannedMuscleIds, slotTemplateId, stressAt } from './select.mjs';
import { allows, buildStructure, chooseSplit, finding, medicalRange, mustIncludeAlternatives, prescribeSlot } from './structure.mjs';
import { allocate, countCaps, stateHalf } from './allocate.mjs';
import { competing, describedRampSets, heavyPair, layoutSession, outOfOrderPairs, rampSets, rampsInOrder, sharedJointStress, snapOn, timeParams, timedOf } from './layout.mjs';
import { decisionCovers } from './validate.mjs';
import { buildOptions } from './options.mjs';

/**
 * The plan generator's entry points (DESIGN.md 4.11; docs/design/generator.md 2.1, 2.11 to 2.14, 4.1 to 4.3): the
 * generator input built from a confirmed profile, the pure pipeline from targets to options (G0 to G9), the shared
 * metrics and typed findings, the self-check, the evaluation of a skill-edited plan and the route-2 edits. Pure: no
 * clock, no randomness, no I/O; the same input gives the same bytes.
 *
 * @typedef {import('../rules/load.mjs').Rules} Rules
 */

export const GENERATOR_VERSION = '1.0.0';

const LEVELS = new Set(['beginner', 'intermediate', 'advanced']);
const GOALS = new Set(['lean', 'strength', 'mass']);
const SUPERSET_PREFS = new Set(['no', 'if_needed', 'preferred']);
const CARDIO_LOWER = new Set(['quads', 'hamstrings', 'glutes', 'calves']);
const ISOLATION_REST_KINDS = new Set(['isolation', 'trunk', 'carry']);
// DESIGN.md C5: at a build no accepted decision relaxes CAP_TOO_SHORT (a generated session over its budget is
// infeasible, and only an accepted CAP_OVERRIDE's value raises the cap); the validator's `decisionCovers` relaxes it
// only for a recorded estimate within the cap itself, which an app edit at recalculation gives (D-066).
const NEVER_ACCEPTED = new Set(['CAP_TOO_SHORT']);
const SEVERITY_RANK = { block: 0, decision: 1, tradeoff: 2, info: 3 };
const SCOPE_ORDER = ['session', 'slot', 'slots', 'pair', 'muscle', 'group', 'anchor', 'check', 'entryId'];
const FIXED_BEFORE_ALLOCATION = new Set([
  'SPLIT_DOES_NOT_FIT', 'PATTERN_WAIVED', 'MUST_INCLUDE_UNAVAILABLE', 'MUST_INCLUDE_NO_SLOT', 'MUST_INCLUDE_OVER_COUNT',
  'FOCUS_UNAVAILABLE', 'FOCUS_LIMITED', 'MUSCLE_NOT_SCHEDULED', 'COUNT_TOO_SMALL',
]);
const CARRY_TYPES = new Set(['short_distance_weight', 'weight_duration']);
// Decisions no time mode can change when their cause is `no_exercise` (the pool holds nothing for them), left out of a
// mode's score (generator.md 2.9 step 5).
const NO_EXERCISE_CODES = new Set(['BALANCE_OUT_OF_TOLERANCE', 'NEGLECTED_MISSING']);
const INJURY_REASONS = new Set(['injury_pattern', 'injury_stress']);
// generator.md 2.0 and section 3 (`taxonomy.major`, priority order): the fill and tie order of the twelve major
// muscles, never a coaching weight. The rules file holds no ordered list, and the key order of a rules value is not
// part of the rules hash, so it may not decide (generator.md 2.0, R-07-077).
const MAJOR_PRIORITY = ['quads', 'hamstrings', 'glutes', 'chest', 'upper_back', 'lats', 'rear_delts', 'calves', 'abs', 'side_delts', 'triceps', 'biceps'];
const SLOT_OF_ANCHOR = { knee: 'knee_dominant', hip: 'hip_dominant', push: 'upper_push', pull: 'upper_pull' };
const ALTERNATIONS = [
  [true, true],
  [true, false],
  [false, true],
  [false, false],
];
const REQUIRED_RULES = [
  'volume.bands', 'volume.returningBandLevel', 'volume.bandFloorMultiplier', 'volume.credit', 'volume.setWeight', 'volume.goalAnchor',
  'volume.focusPosition', 'volume.maintenancePosition', 'volume.perfPositions', 'volume.conservative', 'volume.cardioLowerBodyPosition',
  'volume.sessionDirectCap', 'volume.trainedMin', 'volume.neglectedDirectMin', 'volume.neglectedGroups', 'frequency.minSessions',
  'split.table', 'split.maxSessions', 'split.kinds', 'fullBody.anchorAccepts', 'fullBody.minExercises', 'strength.mainLiftsPerWeek',
  'focus.performanceExposuresPerWeek', 'sets.min', 'sets.max', 'sets.main', 'sets.perfVolumeStart', 'loadReps.maxReps',
  'loadReps.smallIsolationMaxReps', 'loadReps.strengthReps', 'rx.linear', 'rx.topBackoff', 'rx.doubleCompound', 'rx.doubleIsolation',
  'rx.doubleSmall', 'rx.trunk', 'effort.rirCap', 'effort.heavyCompoundMinRir', 'effort.conservativeRirAdd', 'effort.injuryExtraRir',
  'effort.healthMinRir', 'rest.grid', 'rest.ranges', 'superset.minRoundRestSec', 'superset.maxFatigue', 'superset.excludedMainClasses',
  'superset.beginnerCompoundPairs', 'superset.maxSharedJointStress', 'order.classes', 'warmup.ramp', 'time.generalWarmupSec', 'time.warmupSetSec', 'time.transitionSec',
  'time.setOverheadSec', 'time.secPerRep', 'time.unilateralSwitchSec', 'time.changeoverSec', 'time.margin', 'balance.slack',
  'balance.ratios', 'balance.waiver', 'injury.maxStress', 'injury.defaultSeverity', 'injury.severityFactor', 'beginner.maxSkill',
  'beginner.variantsPerSlot', 'health.exclude', 'generator.patternCaps', 'generator.musclePreference', 'generator.familiarityWeeks',
  'generator.countAutoMax', 'generator.options', 'generator.loadStepRank', 'progression.carry',
];

/**
 * The generator input of generator.md 4.1 from a confirmed profile (DESIGN.md 4.11): the profile as given, its derived
 * conservative reasons, health flag and clearance (DESIGN.md 8.12), the user's catalog resolution, the history
 * summary's per-entry familiarity and the data versions. A profile whose stored derived fields differ from the derived
 * ones is refused, so the skill cannot loosen the health limits (C27).
 * @param {{profile: object, asOf: string, resolution: object, history: object | null, versions: object,
 *   restructure?: {holdVolume?: boolean, pace?: number}, reach?: {entryId: string, repsCap: number, repRange: [number,
 *   number] | null}[]}} x `restructure`: the modes of a recalculation's layout (`restructureMode`), absent at a build;
 *   `reach`: the starts held at the heaviest load of a bounded grid that the previous run's starting loads reported
 *   (`start.reach`, D-075; `reachHints`), absent on a first run
 * @returns {object} GeneratorInput
 * @throws {import('../util/errors.mjs').EngineError} CONSERVATIVE_MISMATCH; CUSTOM_SESSIONS_EXCEED_DAYS; INPUT_INVALID
 *   without a profile, a date or a resolution
 */
export function buildGeneratorInput(x) {
  const profile = x?.profile;
  if (!isObject(profile)) fail('INPUT_INVALID', 'The generator input needs the confirmed profile.', { field: 'profile' });
  if (typeof x.asOf !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x.asOf)) fail('INPUT_INVALID', 'The generator input needs asOf as YYYY-MM-DD.', { field: 'asOf' });
  if (!isObject(x.resolution) || !isObject(x.resolution.entries)) fail('INPUT_INVALID', 'The generator input needs the catalog resolution of the database entries.', { field: 'resolution' });
  const derived = deriveProfileFlags(profile);
  const stored = isObject(profile.conservative) ? profile.conservative : {};
  const sameReasons = canonicalJson([...listOf(stored.reasons)].sort()) === canonicalJson([...derived.conservative.reasons].sort());
  const mismatch = [];
  if (stored.value !== derived.conservative.value || !sameReasons) mismatch.push('conservative');
  if (profile.health?.flag !== derived.health.flag) mismatch.push('health.flag');
  if (profile.health?.clearance !== derived.health.clearance) mismatch.push('health.clearance');
  if (mismatch.length > 0) {
    fail('CONSERVATIVE_MISMATCH', `The profile's stored ${mismatch.join(', ')} differ from what its answers give (DESIGN.md 8.12); derived fields are set by the engine.`, {
      fields: mismatch,
      derived,
    });
  }
  if (profile.planType === 'custom' && listOf(profile.customSessions).length > (profile.schedule?.days ?? 0)) {
    fail('CUSTOM_SESSIONS_EXCEED_DAYS', `The custom layout has ${listOf(profile.customSessions).length} sessions but the schedule has ${profile.schedule?.days} training days.`, {
      sessions: listOf(profile.customSessions).length,
      days: profile.schedule?.days ?? null,
    });
  }
  const byEntry = isObject(x.history?.byEntry) ? x.history.byEntry : null;
  return {
    schema: 'generator-input/1',
    asOf: x.asOf,
    versions: isObject(x.versions) ? structuredClone(x.versions) : {},
    profile: structuredClone(profile),
    derived,
    resolution: {
      taxonomyVersion: x.resolution.taxonomyVersion ?? null,
      dbVersion: x.resolution.dbVersion ?? null,
      catalogFetchedAt: x.resolution.catalogFetchedAt ?? null,
      entries: structuredClone(x.resolution.entries),
      templateToEntry: structuredClone(x.resolution.templateToEntry ?? {}),
    },
    history: byEntry === null ? null : { byEntry: structuredClone(byEntry) },
    ...(x.restructure === undefined || x.restructure === null ? {} : { restructure: structuredClone(x.restructure) }),
    ...(x.reach === undefined || x.reach === null || (Array.isArray(x.reach) && x.reach.length === 0) ? {} : { reach: structuredClone(x.reach) }),
  };
}

/**
 * The baseline plan of generator.md 2.13 and 4.2: targets (G0), the safe pool (G1), the split (G2), the structure
 * for the four alternation choices, the smallest kept (G3), the exercise count (G4), allocation by time mode with the
 * relax pass (G5, G6), order and layout (G7), the metrics and findings of the final plan (G8) and, when the status is
 * not `ok`, options priced by re-runs (G9). Status `ok`, `needsDecision`, `infeasible` (with `CAP_TOO_SHORT`) or an
 * INPUT_INVALID error before any work.
 * @param {object} input GeneratorInput
 * @param {object} db Database
 * @param {Rules} rules
 * @param {object} taxonomy
 * @returns {object} BaselinePlan
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID (a NaN or too short cap, days outside 1 to 7, an
 *   unknown muscle, item or region, a missing rules key, a pin or a forced pair outside the pool);
 *   CUSTOM_SESSIONS_EXCEED_DAYS; GENERATOR_SELF_CHECK when the shared checks disagree with the generator's own output
 *   (a bug)
 */
export function generatePlan(input, db, rules, taxonomy) {
  const { plan, G } = generateCore(input, db, rules, taxonomy);
  if (plan.status !== 'ok') {
    const { options, minimumCapMin } = buildOptions(G, plan, (patch) => rerun(input, db, rules, taxonomy, patch));
    plan.options = options;
    if (minimumCapMin !== null) {
      for (const f of plan.findings) if (f.code === 'CAP_TOO_SHORT') f.params.minimumCapMin = minimumCapMin;
    }
  }
  return plan;
}

function rerun(input, db, rules, taxonomy, patch) {
  const changed = { ...input, profile: { ...structuredClone(input.profile), ...structuredClone(patch) } };
  const { plan, count } = generateCore(changed, db, rules, taxonomy);
  return { status: plan.status, validation: plan.validation, sessions: plan.sessions, weekly: plan.weekly, zeroGuard: count.zeroGuard ?? [] };
}

function generateCore(input, db, rules, taxonomy) {
  const G = normalize(input, db, rules, taxonomy);
  const split = chooseSplit(G);
  G.fullBody = split.fullBody;
  G.sessionsInfo = split.sessions;
  let base = null;
  for (const [push, pull] of ALTERNATIONS) {
    const structure = buildStructure(G, G.pool, split, { push, pull });
    if (base === null || compareKeys(structure.key, base.key) < 0) base = structure;
  }
  const count = countCaps(G, base);
  // A state's structure findings: the base structure's, or those of the practice level allocation chose for a
  // performance focus (allocate.mjs `structureFindings`, R-06-047).
  const structuralOf = (st) => [...split.findings, ...(st.structureFindings ?? base.findings), ...count.findings];
  const judge = (st) => {
    const draft = planOf(G, input, split, base, count, st, structuralOf(st));
    const decisions = draft.findings.filter((f) => (f.severity === 'decision' || f.severity === 'block') && !f.accepted && !FIXED_BEFORE_ALLOCATION.has(f.code) && !(NO_EXERCISE_CODES.has(f.code) && f.params.cause === 'no_exercise')).length;
    let floor = 0;
    let target = 0;
    let focus = 0;
    for (const m of G.checked) {
      const half = stateHalf(st, m);
      const band = G.bands.get(m);
      floor += Math.max(0, band.floor - half);
      target += Math.max(0, band.target - half);
      if (band.cls === 'focus' || band.cls === 'assist') focus += Math.max(0, band.target - half);
    }
    return { decisions, floor, focus, target };
  };
  const st = allocate(G, base, count, judge);
  const plan = planOf(G, input, split, base, count, st, structuralOf(st));
  selfCheck(G, plan);
  return { plan, G, count };
}

// Allocation records `COUNT_REDUCED` when fit-the-minimum drops an exercise or the top-up cannot fill a session
// (allocate.mjs `fitMinimum`, `topUp`), but later steps (the fill, `openBeyondCount`, the top-up) may add exercises back.
// So each is read again against the session's final count: a session that ends at its count cap (`st.caps`) carries
// none, unless a pinned exercise was dropped (`params.pinned`, still the user's decision); one still short carries its
// final count; and a session carries at most one (independent review, 2026-12-09: 171 stale findings, 74 plans whose
// session held the agreed count).
function finalCounts(st) {
  const seen = new Set();
  const out = [];
  for (const f of st.findings) {
    if (f.code !== 'COUNT_REDUCED') {
      out.push(f);
      continue;
    }
    const i = st.sessions.findIndex((s) => s.key === f.scope?.session);
    if (i < 0 || seen.has(f.scope.session)) continue;
    const n = st.sessions[i].slots.length;
    const cap = Array.isArray(st.caps) ? st.caps[st.sessions[i].index ?? i] : undefined;
    const pinned = Array.isArray(f.params?.pinned) && f.params.pinned.length > 0;
    if (Number.isInteger(cap) && n >= cap && !pinned) continue;
    seen.add(f.scope.session);
    out.push({ ...f, scope: { ...f.scope }, params: { ...f.params, count: n } });
  }
  return out;
}

function planOf(G, input, split, base, count, st, structural) {
  const sessions = st.sessions.map((s, i) => layoutSession(G, s, st.pairs[i], G.P));
  const { weekly, report } = metricsOf(G, sessions);
  const shortened = new Set(st.sessions.filter((s) => s.slots.some((x) => x.rest < x.rx.restDefault)).map((s) => s.key));
  const outOfOrder = new Map(st.sessions.map((s, i) => [s.key, outOfOrderPairs(G, s, st.pairs[i])]));
  // The smallest count: the structure's, raised where allocation gave a floor an exercise beyond the engine-chosen
  // count (allocate.mjs `openBeyondCount`, `smallestCount`), so `AUTO_COUNT_RAISED` reports the count the plan holds.
  const smallest = Number.isInteger(st.smallestCount) ? st.smallestCount : count.smallest;
  const autoMax = G.R.get('generator.countAutoMax')[G.bandLevel];
  const counted = structural.filter((f) => f.code !== 'AUTO_COUNT_RAISED');
  if (count.mode === 'auto' && smallest > autoMax) counted.push(finding('AUTO_COUNT_RAISED', 'info', {}, { autoMax, smallestCount: smallest }));
  const findings = deriveFindings(G, {
    mode: 'generate',
    sessions,
    weekly,
    report,
    structural: [...counted, ...finalCounts(st)],
    causes: st.causes,
    infeasible: !st.ok,
    shortened,
    outOfOrder,
  });
  const status = statusOf(findings);
  const perSession = Object.fromEntries(sessions.map((s) => [s.key, s.exercises.length]));
  const exerciseCount = { mode: count.mode, smallestCount: smallest, perSession };
  if (count.requested !== null) exerciseCount.requested = count.requested;
  const templates = {};
  for (const s of sessions) for (const x of s.exercises) templates[x.entryId] = { status: G.resolutionEntries[x.entryId]?.status ?? 'available', templateId: x.templateId };
  return {
    schema: 'baseline-plan/1',
    status,
    generator: { version: GENERATOR_VERSION, inputSha256: contentHash(input), rulesVersion: G.R.version ?? null, databaseVersion: G.db.version ?? null },
    split: { planType: split.planType, kinds: [...split.kinds], alternation: { ...base.alternation } },
    exerciseCount,
    budget: { capMin: G.capMin, marginMin: G.marginMin, budgetSec: G.budgetSec, timeMode: st.mode },
    sessions,
    weekly,
    findings,
    options: [],
    removed: G.pool.removed.map((r) => ({ ...r })),
    templates,
    validation: validationOf(findings),
  };
}

/**
 * The evaluation of a (skill-edited) baseline plan, generator.md 4.3: the same metrics, session times, findings and
 * verdict, recomputed from the plan's exercises with the shared modules; the plan's own numbers are ignored. Session
 * times count the ramp sets the routine note describes when the routine writes none (`describedRampSets` on each
 * session's order at the plan's cap, less any an exercise writes itself, D-062 and D-074) and time a `reps_only`
 * entry's `double` sets at their shown range (`timedOf`, Stage 6 P8-F01). The checks a baseline plan carries are applied (pool safety, time, count, zero, bands,
 * frequency, neglected areas, balance, the full-body rule, 150 sets, the rest grid, supersets, rep schemes, effort,
 * must-includes, training days); a passing draft is stamped by the shared validator at assembly.
 * @param {object} input GeneratorInput
 * @param {object} plan BaselinePlan
 * @param {object} db
 * @param {Rules} rules
 * @param {object} taxonomy
 * @returns {{metrics: object, sessions: {key: string, estimatedSec: number}[], findings: object[], validation:
 *   {passed: boolean, blocking: string[]}}}
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID for an exercise naming an entry the database lacks
 *   and for an input the generator refuses (a forced pair outside the pool)
 */
export function evaluatePlan(input, plan, db, rules, taxonomy) {
  const G = normalize(input, db, rules, taxonomy);
  const split = chooseSplit(G);
  G.fullBody = listOf(plan?.sessions).length > 0 && plan.sessions.every((s) => s.kind === 'FB');
  G.sessionsInfo = split.sessions;
  const sessions = listOf(plan?.sessions).map((s) => {
    const exercises = listOf(s.exercises).map((x) => {
      const entry = db.entries.get(x.entryId);
      if (!entry) fail('INPUT_INVALID', `The plan's exercise ${x.key} names the entry ${JSON.stringify(x.entryId)}, which is not in the database.`, { slot: x.key ?? null, entryId: x.entryId ?? null });
      return x;
    });
    const normalised = exercises.map(normalisedExercise);
    const described = describedRampSets(G, exercises.map((x) => db.entries.get(x.entryId)), normalised.map((x) => x.warmupSets));
    const timed = sessionSec({ key: s.key, exercises: normalised.map((x, i) => timedOf(x, db.entries.get(x.entryId), described[i], G)) }, rules);
    return { ...s, exercises, estimatedSec: timed };
  });
  const { weekly, report } = metricsOf(G, sessions);
  const findings = deriveFindings(G, { mode: 'evaluate', sessions, weekly, report, structural: [...split.findings], causes: new Map(), infeasible: false, shortened: null, plan });
  return { metrics: weekly, sessions: sessions.map((s) => ({ key: s.key, estimatedSec: s.estimatedSec })), findings, validation: validationOf(findings) };
}

/**
 * Applies route-2 edits (DESIGN.md 5.4 `edits/1`) to a baseline plan: swap an exercise for a pool entry (one of its
 * alternatives or a shortlist hit) in place, change its working sets, move it within its session, pair two exercises
 * or unpair one. A pair is laid out as generator.md 2.10 lays out the generator's: adjacent at the earlier member's
 * position, the member with fewer sets first (ties: the earlier one) with rest 0, the other with the round rest of 2.8
 * from the members' straight-set rests. Every pair that splits (unpair, a moved member, a member paired anew) gives
 * each member the plan's straight-set rest by the split rule (DESIGN.md 6c). A swapped-in exercise keeps a locked
 * slot's lock only within the lock's lift family; otherwise the slot becomes an unlocked anchor (DESIGN.md 4.11); an
 * anchor slot is prescribed for the anchor it fills, so a beginner's compound swapped into it stays linear (D-091). In
 * every session a swap, move, pair or unpair changes, the ramp sets are placed again by generator.md 2.10 step 3 on
 * the edited session order (DESIGN.md 8.5); a set change leaves them. Keys never change; the edited plan is
 * re-evaluated (times, metrics, findings, status; a session over its budget is `CAP_TOO_SHORT`, so the status is
 * `infeasible`). An entry outside the pool is refused with its safety reason.
 * @param {object} plan BaselinePlan (not changed)
 * @param {{schema?: string, edits: object[]}} edits
 * @param {{input?: object, profile: object, db: object, rules: Rules, taxonomy: object, resolution?: object, asOf?:
 *   string}} ctx
 * @returns {object} the edited BaselinePlan
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID for an unknown slot or operation, an entry outside
 *   the pool or already in the session, a set count outside 1 to `sets.max`, or a pair across sessions
 */
export function applyEdits(plan, edits, ctx) {
  const input = ctx?.input ?? buildGeneratorInput({ profile: ctx?.profile, asOf: ctx?.asOf, resolution: ctx?.resolution, history: null, versions: {} });
  const G = normalize(input, ctx.db, ctx.rules, ctx.taxonomy);
  const out = structuredClone(plan);
  const ops = listOf(edits?.edits);
  if (!Array.isArray(edits?.edits)) fail('INPUT_INVALID', 'The edits document needs its list of edits.', { field: 'edits' });
  const changed = new Set();
  for (const op of ops) {
    const session = applyOne(G, out, op);
    if (session !== null) changed.add(session);
  }
  for (const s of out.sessions) renumberGroups(s);
  for (const s of changed) placeRamps(G, s);
  const report = evaluatePlan(input, out, ctx.db, ctx.rules, ctx.taxonomy);
  out.sessions.forEach((s, i) => {
    s.estimatedSec = report.sessions[i].estimatedSec;
  });
  out.weekly = report.metrics;
  out.findings = report.findings;
  out.validation = report.validation;
  out.status = statusOf(report.findings);
  out.exerciseCount = { ...out.exerciseCount, perSession: Object.fromEntries(out.sessions.map((s) => [s.key, s.exercises.length])) };
  out.options = [];
  return out;
}

/**
 * One route-2 edit, in place.
 * @returns {object | null} the session whose order, pairs or exercises it changed; null when it changed none of them
 *   (a set change, an unpair of a straight-set exercise, a move of one to its own place)
 */
function applyOne(G, plan, op) {
  const locate = (key) => {
    for (const s of plan.sessions) {
      const i = s.exercises.findIndex((x) => x.key === key);
      if (i >= 0) return { session: s, index: i, x: s.exercises[i] };
    }
    return fail('INPUT_INVALID', `The edit names the slot ${JSON.stringify(key)}, which the plan does not have.`, { slot: key ?? null });
  };
  if (op?.op === 'swap') {
    const { session, x } = locate(op.slot);
    const entry = G.db.entries.get(op.entryId);
    if (!entry) fail('INPUT_INVALID', `The swap names ${JSON.stringify(op.entryId)}, which is not in the database.`, { entryId: op.entryId ?? null });
    if (!G.pool.byId.has(entry.id)) {
      const reason = G.removedById.get(entry.id) ?? 'not_in_pool';
      fail('INPUT_INVALID', `The swap to ${entry.id} is refused: the candidate pool removed it (${reason}).`, { entryId: entry.id, reason });
    }
    if (session.exercises.some((y) => y !== x && y.entryId === entry.id)) fail('INPUT_INVALID', `Session ${session.key} already holds ${entry.id}.`, { entryId: entry.id, session: session.key });
    const lock = x.slot?.lock && G.db.entries.get(x.entryId)?.liftFamily && entry.liftFamily === G.db.entries.get(x.entryId).liftFamily ? { kind: x.slot.lock, entryId: entry.id, family: entry.liftFamily } : null;
    // The swap keeps the slot, so an anchor slot stays the session's knee, hip, push or pull anchor: a beginner's
    // loaded compound swapped into it is a main lift on a linear track (D-091), as the build prescribes it.
    const rx = prescribeSlot(G, entry, { lock, anchor: x.slot?.type === 'anchor' ? (x.slot.anchor ?? null) : null });
    const sets = Math.min(x.workingSets, G.setsMax);
    const mod = G.pool.mods.get(entry.id);
    const range = (r) => (r ? { start: r[0], end: r[1] } : null);
    Object.assign(x, {
      entryId: entry.id,
      templateId: G.templateOf(entry),
      templateType: normType(entry.hevy?.type, G.ix),
      role: entry.role === 'main' ? 'main' : 'accessory',
      scheme: rx.scheme,
      workingSets: sets,
      warmupSets: 0,
      repRange: range(rx.repRange),
      rir: rx.rir ? { min: rx.rir[0], max: rx.rir[1] } : null,
      backoff: rx.backoff ? { repRange: range(rx.backoff.repRange), rir: { min: rx.backoff.rir[0], max: rx.backoff.rir[1] } } : null,
      durationSec: range(rx.durationSec),
      distanceM: range(rx.distanceM),
      restDefault: rx.restDefault,
      restLow: rx.restLow,
      restSeconds: x.supersetGroup === null ? rx.restDefault : x.restSeconds,
      modifications: [...(mod?.modifications ?? [])],
      extraRir: mod?.extraRir ?? 0,
      alternatives: listOf(x.alternatives).filter((id) => id !== entry.id),
      because: 'edited',
    });
    if (lock === null && x.slot?.lock !== undefined) {
      x.slot = { ...x.slot };
      delete x.slot.lock;
    }
    x.sets = workingSetsFor(x, sets);
    return session;
  }
  if (op?.op === 'sets') {
    const { x } = locate(op.slot);
    if (!Number.isInteger(op.sets) || op.sets < 1 || op.sets > G.setsMax) fail('INPUT_INVALID', `A set count must be a whole number from 1 to ${G.setsMax}, not ${JSON.stringify(op.sets)}.`, { slot: op.slot });
    const warm = listOf(x.sets).filter((s) => s.type === 'warmup');
    x.workingSets = op.sets;
    x.sets = [...warm, ...workingSetsFor(x, op.sets)];
    return null;
  }
  if (op?.op === 'move') {
    const { session, index, x } = locate(op.slot);
    if (!Number.isInteger(op.toIndex) || op.toIndex < 0 || op.toIndex >= session.exercises.length) fail('INPUT_INVALID', `The move of ${op.slot} names the position ${JSON.stringify(op.toIndex)}, outside its session.`, { slot: op.slot });
    if (index === op.toIndex && x.supersetGroup === null) return null;
    if (x.supersetGroup !== null) unpairGroup(G, session, x.supersetGroup);
    session.exercises.splice(index, 1);
    session.exercises.splice(op.toIndex, 0, x);
    return session;
  }
  if (op?.op === 'unpair') {
    const { session, x } = locate(op.slot);
    if (x.supersetGroup === null) return null;
    unpairGroup(G, session, x.supersetGroup);
    return session;
  }
  if (op?.op === 'pair') {
    const keys = listOf(op.slots);
    if (keys.length !== 2) fail('INPUT_INVALID', 'A pair edit names exactly two slots.', { slots: keys });
    const a = locate(keys[0]);
    const b = locate(keys[1]);
    if (a.session !== b.session || a.x === b.x) fail('INPUT_INVALID', 'A pair edit names two different slots of one session.', { slots: keys });
    const session = a.session;
    for (const y of [a.x, b.x]) if (y.supersetGroup !== null) unpairGroup(G, session, y.supersetGroup);
    const ia = session.exercises.indexOf(a.x);
    const ib = session.exercises.indexOf(b.x);
    const bFirst = b.x.workingSets < a.x.workingSets || (b.x.workingSets === a.x.workingSets && ib < ia);
    const [first, last] = bFirst ? [b.x, a.x] : [a.x, b.x];
    const at = Math.min(ia, ib);
    session.exercises = session.exercises.filter((y) => y !== first && y !== last);
    session.exercises.splice(at, 0, first, last);
    const ea = G.db.entries.get(first.entryId);
    const eb = G.db.entries.get(last.entryId);
    const workA = workSec(timedOf(first, ea, 0, G), G.R);
    const workB = workSec(timedOf(last, eb, 0, G), G.R);
    const roundRest = snapOn(Math.max(G.P.minRoundRestSec, first.restSeconds - (workB + G.P.changeoverSec), last.restSeconds - (workA + G.P.changeoverSec)), G.P);
    const fresh = 1 + Math.max(-1, ...session.exercises.map((y) => (Number.isInteger(y.supersetGroup) ? y.supersetGroup : -1)));
    first.supersetGroup = fresh;
    last.supersetGroup = fresh;
    first.restSeconds = 0;
    last.restSeconds = roundRest;
    return session;
  }
  return fail('INPUT_INVALID', `The edit operation ${JSON.stringify(op?.op)} is not one of swap, sets, move, pair or unpair.`, { op: op?.op ?? null });
}

/**
 * The ramp sets of an edited session (generator.md 2.10 step 3, DESIGN.md 8.5) on its session order, which the edit
 * set: the first compound of each region takes the ramp its prescription calls for, every other exercise none.
 * @param {object} G
 * @param {object} session
 */
function placeRamps(G, session) {
  const ramps = rampsInOrder(G, session.exercises.map((x) => ({ entry: G.db.entries.get(x.entryId), strengthMain: strengthMainOf(G, x) })));
  session.exercises.forEach((x, i) => {
    const working = Array.isArray(x.sets) ? x.sets.filter((s) => s?.type !== 'warmup') : workingSetsFor(x, Number.isInteger(x.workingSets) ? x.workingSets : 0);
    x.warmupSets = ramps[i].length;
    x.sets = [...rampSets(ramps[i]), ...working];
  });
}

/**
 * Whether a baseline exercise is of the `strengthMain` category (generator.md 2.7), read from what the plan file holds
 * as C16 reads a rest class: a strength main or heavy focus lock (never for a medical profile, whose locked slots are
 * prescribed as compounds, DESIGN.md 8.12), a `top_backoff` track, or `linear` at R = `rx.linear.repsStrength`.
 * @param {object} G
 * @param {object} x
 * @returns {boolean}
 */
function strengthMainOf(G, x) {
  if (!G.medical && (x.slot?.lock === 'strengthMain' || x.slot?.lock === 'perfHeavy')) return true;
  if (x.scheme === 'top_backoff') return true;
  const reps = G.R.get('rx.linear').repsStrength;
  return x.scheme === 'linear' && x.repRange?.start === reps && x.repRange?.end === reps;
}

/**
 * Splits a pair by the split rule (DESIGN.md 6c): a member's rest served the pair (0 s for the first, the round rest
 * for the last), so each member takes the plan's straight-set rest, that rest snapped into its rest class's
 * `rest.ranges` on Hevy's grid (`restClassOf`, C16's rule), so a split never raises C16's range question.
 * @param {object} G
 * @param {object} session
 * @param {number} group
 */
function unpairGroup(G, session, group) {
  for (const y of session.exercises) {
    if (y.supersetGroup === group) {
      y.supersetGroup = null;
      y.restSeconds = straightSetRest(G, y);
    }
  }
}

/**
 * The rest class of a straight-set exercise by C16's one rule, read from what the plan file holds (DESIGN.md section
 * 9 C16, generator.md 2.7): `heavyStrength` for `top_backoff` and for `linear` at `[R, R]` with R =
 * `rx.linear.repsStrength`; `isolation` for a carry or duration and for a pattern of kind isolation, trunk or carry;
 * `compound` otherwise, a strength main lift on a `double` track included, since the plan file records no lock.
 * @param {object} G
 * @param {object} x a baseline exercise
 * @param {object} entry its database entry
 * @returns {'heavyStrength' | 'compound' | 'isolation'}
 */
function restClassOf(G, x, entry) {
  const reps = x.repRange;
  const strengthReps = G.R.get('rx.linear').repsStrength;
  if (x.scheme === 'top_backoff' || (x.scheme === 'linear' && reps?.start === reps?.end && reps?.start === strengthReps)) return 'heavyStrength';
  if (x.scheme === 'carry' || x.scheme === 'duration') return 'isolation';
  return ISOLATION_REST_KINDS.has(G.ix.patterns.get(entry?.movementPattern)?.kind) ? 'isolation' : 'compound';
}

function straightSetRest(G, x) {
  const cls = restClassOf(G, x, G.db.entries.get(x.entryId));
  const range = G.R.get('rest.ranges')[cls];
  if (!Array.isArray(range)) fail('RULES_INVALID', `The rules file's rest.ranges has no range for the ${cls} rest class.`, { key: 'rest.ranges' });
  const [lo, hi] = range;
  const clamped = Math.min(Math.max(x.restSeconds, lo), hi);
  const inside = G.P.grid.filter((v) => v >= lo && v <= hi);
  if (inside.length === 0) return snapOn(clamped, G.P);
  let best = inside[0];
  for (const v of inside) if (Math.abs(v - clamped) < Math.abs(best - clamped)) best = v;
  return best;
}

function renumberGroups(session) {
  const map = new Map();
  for (const x of session.exercises) {
    if (x.supersetGroup === null) continue;
    if (!map.has(x.supersetGroup)) map.set(x.supersetGroup, map.size);
    x.supersetGroup = map.get(x.supersetGroup);
  }
}

function workingSetsFor(x, n) {
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const set = { type: 'normal' };
    const r = i > 0 && x.backoff ? x.backoff.repRange : x.repRange;
    if (r) set.repRange = { ...r };
    else if (x.durationSec) set.durationSec = { ...x.durationSec };
    else if (x.distanceM) set.distanceM = { ...x.distanceM };
    out.push(set);
  }
  return out;
}

function normalisedExercise(x) {
  const working = typeof x.workingSets === 'number' ? x.workingSets : listOf(x.sets).filter((s) => s.type !== 'warmup').length;
  const warm = typeof x.warmupSets === 'number' ? x.warmupSets : listOf(x.sets).filter((s) => s.type === 'warmup').length;
  return { ...x, workingSets: working, warmupSets: warm, supersetGroup: x.supersetGroup ?? null };
}

// ---------------------------------------------------------------------------------------------------------------
// G0: the generator context

function normalize(input, db, R, taxonomy) {
  if (!isObject(input) || !isObject(input.profile)) fail('INPUT_INVALID', 'generatePlan needs a generator input with its profile.', { field: 'profile' });
  if (!(db?.entries instanceof Map)) fail('INPUT_INVALID', 'generatePlan needs the exercise database.', { field: 'db' });
  for (const key of REQUIRED_RULES) {
    let value;
    try {
      value = R.get(key);
    } catch {
      value = undefined;
    }
    if (value === undefined || value === null) fail('INPUT_INVALID', `The rules file has no value for ${key}; the generator fills in no default.`, { key });
  }
  const ix = indexTaxonomy(taxonomy);
  const profile = input.profile;
  checkProfile(profile, ix, R);
  const flags = deriveProfileFlags(profile);
  const reasons = flags.conservative.reasons;
  const level = profile.experience.confirmed;
  const returning = profile.experience.returning === true;
  const conservative = reasons.length > 0;
  const medical = isMedical(reasons);
  const cons = R.get('volume.conservative');
  let bandLevel = returning ? R.get('volume.returningBandLevel') : level;
  if (medical) bandLevel = cons.medicalBandLevel;
  const goals = [...profile.goals];
  const resolution = isObject(input.resolution) ? input.resolution : { entries: {} };
  const pool = analysePool({ profile, db, rules: R, taxonomy, resolution });
  const P = timeParams(R);

  const accepted = listOf(profile.acceptedDecisions);
  // Section 9: an accepted decision relaxes a finding of its code and scope only while it covers the finding's amount
  // (`decisionCovers`: C8's shortfall or excess no deeper than the recorded value), as the validator reads it, so a
  // layout that deepens an accepted shortfall counts it as an open decision here too (Stage 6 finding P5-06).
  const isAccepted = (f) => accepted.some((d) => decisionCovers(d, f));
  const override = accepted.find((d) => d?.code === 'CAP_OVERRIDE' && canonicalJson(d.scope ?? {}) === canonicalJson({}) && Number.isFinite(d.value) && d.value > 0);
  const capMin = override ? override.value : profile.sessionCapMin;
  const budget = budgetSec(capMin, R);
  if (!(budget > 0)) fail('INPUT_INVALID', `A session cap of ${capMin} minutes leaves no time once the margin is kept.`, { field: 'sessionCapMin' });
  const restructure = restructureMode(input.restructure);
  const reach = reachHints(input.reach, db);

  const perfEntry = profile.focus?.kind === 'performance' ? db.entries.get(profile.focus.entryId) ?? null : null;
  const G = {
    input,
    asOf: input.asOf,
    profile,
    db,
    R,
    taxonomy,
    ix,
    P,
    flags,
    reasons,
    level,
    beginner: level === 'beginner',
    returning,
    conservative,
    medical,
    healthLimited: flags.health.flag || reasons.includes('minor'),
    bandLevel,
    goals,
    strengthGoal: goals.includes('strength'),
    perf: perfEntry ? { entry: perfEntry, family: perfEntry.liftFamily ?? null, pattern: perfEntry.movementPattern } : null,
    pool,
    removedById: new Map(pool.removed.map((r) => [r.entryId, r.reason])),
    resolutionEntries: isObject(resolution.entries) ? resolution.entries : {},
    restrictedSides: new Set(pool.restrictedSides),
    emptySides: new Set(pool.emptySides),
    loved: new Set(listOf(profile.preferences?.loved)),
    disliked: new Set(listOf(profile.preferences?.disliked)),
    history: new Map(Object.entries(isObject(input.history?.byEntry) ? input.history.byEntry : {}).map(([id, v]) => [id, Number.isFinite(v?.sessions12w) ? v.sessions12w : 0])),
    capMin,
    budgetSec: budget,
    marginMin: capMin - budget / 60,
    holdVolume: restructure.holdVolume,
    pace: restructure.pace,
    fitSec: budget / restructure.pace,
    reach,
    supersets: profile.supersets,
    warmupSets: profile.warmupSets === true,
    setsMin: R.get('sets.min'),
    setsMax: R.get('sets.max')[level === 'beginner' ? 'beginner' : 'other'],
    sessionDirectCap: R.get('volume.sessionDirectCap')[bandLevel],
    agreedCount: Number.isInteger(profile.exercisesPerSession) ? profile.exercisesPerSession : null,
    keepCount: accepted.some((d) => d?.code === 'COUNT_TOO_SMALL' && canonicalJson(d.scope ?? {}) === canonicalJson({}) && d.choice === 'keep'),
    isAccepted,
    forcedPairs: listOf(profile.overrides?.forcePair).filter((p) => Array.isArray(p) && p.length === 2),
    fullBody: false,
  };
  const mainBase = R.get('sets.main')[level === 'beginner' ? 'beginner' : 'other'];
  const lowersMain = reasons.some((r) => r !== 'returning');
  G.setsMain = Math.max(G.setsMin, mainBase + (lowersMain ? cons.mainSetsDelta : 0));
  G.excludedMainClasses = [...R.get('superset.excludedMainClasses')];
  const forbid = listOf(profile.overrides?.forbidPair).filter((p) => Array.isArray(p) && p.length === 2);
  G.forbidden = (a, b) => forbid.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
  G.snap = (sec) => snapOn(sec, P);
  G.templateOf = (entry) => slotTemplateId(entry, pool, G.resolutionEntries);
  refuseForcedOutsidePool(G);

  const preference = R.get('generator.musclePreference');
  const planned = plannedMuscleIds(profile, ix);
  const priority = [...MAJOR_PRIORITY.filter((m) => planned.includes(m)), ...planned.filter((m) => !MAJOR_PRIORITY.includes(m))];
  G.priority = priority;
  G.priorityIndex = (m) => {
    const i = priority.indexOf(m);
    return i < 0 ? priority.length : i;
  };
  G.preferenceFor = (m) => {
    if (Array.isArray(preference[m])) return preference[m];
    const compounds = [...ix.patterns.values()].filter((p) => p.kind === 'compound' && listOf(p.allowedPrimary).includes(m)).map((p) => p.id);
    return ['isolation', ...compounds];
  };
  G.keyContext = (usage) => ({
    rules: R,
    ix,
    injuries: pool.injuries,
    loved: G.loved,
    disliked: G.disliked,
    fit: G.beginner || conservative,
    conservative,
    history: G.history,
    usage,
    beginner: G.beginner,
    banded: new Set(G.checked),
  });

  bandsOf(G);
  G.profileFindings = profileFindings(G);
  return G;
}

/**
 * The restructure modes of a generator input (DESIGN.md 4.15 GeneratorApi; Stage 6 p3 N8), which recalculation asks
 * for when it lays a plan out again because sessions run over the cap (RESTRUCTURE_SHORTER): `holdVolume` true adds no
 * set and no exercise beyond the structure and the pinned set counts (`overrides.setsDelta`), keeps every superset the
 * time mode made and leaves the time they free as margin; `pace`, the lifter's logged minutes over the estimate (at
 * least 1), fits every session within the cap's budget divided by it, so the layout fits the cap at the pace the
 * lifter trains at (`PACE_NOT_MET` for a session whose minimum still does not, which then keeps the cap's budget).
 * Absent: neither (a build).
 * @param {object | null | undefined} x `input.restructure`
 * @returns {{holdVolume: boolean, pace: number}}
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID for a mode that is not an object, a `holdVolume`
 *   that is not a boolean or a `pace` that is not a finite number of at least 1
 */
function restructureMode(x) {
  if (x === undefined || x === null) return { holdVolume: false, pace: 1 };
  if (!isObject(x)) fail('INPUT_INVALID', 'The generator input\'s restructure must be an object of modes.', { field: 'restructure' });
  if (x.holdVolume !== undefined && typeof x.holdVolume !== 'boolean') fail('INPUT_INVALID', `restructure.holdVolume must be true or false, not ${JSON.stringify(x.holdVolume)}.`, { field: 'restructure.holdVolume' });
  if (x.pace !== undefined && !(typeof x.pace === 'number' && Number.isFinite(x.pace) && x.pace >= 1)) fail('INPUT_INVALID', `restructure.pace must be a number of at least 1, not ${JSON.stringify(x.pace)}.`, { field: 'restructure.pace' });
  return { holdVolume: x.holdVolume === true, pace: x.pace ?? 1 };
}

/**
 * The starts held at the heaviest load of a bounded grid (D-075; Stage 6 P4-01), by entry: each `{entryId, repsCap,
 * repRange}` as the starting-load module reports `start.reach` for a load whose fit is `above_range` there (`repRange`
 * the highest range of the prescription's width within the entry's rep cap whose start is that load, in range; null when
 * none is). The generator then prefers, in order: that range as the base range of a `double` track (`prescribeSlot`),
 * a harder same-stimulus variation the pool and the session allow (`structure.mjs` `harderFor`), then keeping the
 * exercise with the trade-off disclosed (`START_HELD_AT_MAXIMUM`). The caller runs the generator again with the hints
 * whenever a run's starting loads report a reach for an entry the hints lack (`reachOf`), so the hints only grow and the
 * runs end.
 * @param {unknown} list `input.reach`
 * @param {object} db
 * @returns {Map<string, {repsCap: number | null, repRange: [number, number] | null}>}
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID for a hint that is not `{entryId, repRange}` with an
 *   entry of the database and a range of two whole numbers, the first at least 1 and below the second, or null
 */
function reachHints(list, db) {
  const out = new Map();
  if (list === undefined || list === null) return out;
  if (!Array.isArray(list)) fail('INPUT_INVALID', 'The generator input\'s reach must be a list of held starts.', { field: 'reach' });
  list.forEach((h, i) => {
    const range = h?.repRange;
    const okRange = range === null || (Array.isArray(range) && range.length === 2 && range.every(Number.isInteger) && range[0] >= 1 && range[0] < range[1]);
    if (!isObject(h) || typeof h.entryId !== 'string' || !db.entries.has(h.entryId) || !okRange) {
      fail('INPUT_INVALID', `The generator input's reach[${i}] must name a database entry and a rep range of two whole numbers (or null).`, { field: `reach[${i}]` });
    }
    out.set(h.entryId, { repsCap: Number.isInteger(h.repsCap) ? h.repsCap : null, repRange: range === null ? null : [range[0], range[1]] });
  });
  return out;
}

/**
 * The held starts a run's starting loads report (D-075), as the generator input's `reach` takes them: one per entry
 * whose start reports `start.reach`, by the slot key the result carries, in the baseline's slot order; the hints given
 * before are kept first, so a caller passes `reachOf(baseline, loads, input.reach)` to the next run when it holds an
 * entry the given hints lack.
 * @param {object} baseline the BaselinePlan the loads were computed for
 * @param {object[]} loads StartingLoadResult[] keyed by slot (`key`)
 * @param {object[] | null} [given] the hints the baseline was generated with
 * @returns {{reach: object[], added: string[]}} the hints for the next run and the entry ids they add
 */
export function reachOf(baseline, loads, given = null) {
  const reach = listOf(given).map((h) => structuredClone(h));
  const known = new Set(reach.map((h) => h?.entryId));
  const added = [];
  const byKey = new Map(listOf(loads).map((l) => [l?.key, l]));
  for (const s of listOf(baseline?.sessions)) {
    for (const x of listOf(s.exercises)) {
      const r = byKey.get(x.key)?.start?.reach;
      if (!isObject(r) || known.has(x.entryId)) continue;
      const range = Array.isArray(r.repRange) ? [r.repRange[0], r.repRange[1]] : isObject(r.repRange) ? [r.repRange.start, r.repRange.end] : null;
      reach.push({ entryId: x.entryId, repsCap: Number.isInteger(r.repsCap) ? r.repsCap : null, repRange: range });
      known.add(x.entryId);
      added.push(x.entryId);
    }
  }
  return { reach, added };
}

/**
 * generator.md 2.14 route 1: a forced pair that names an entry outside the pool is refused with its safety reason, as
 * a pin is (2.4), so no override re-admits an entry the pool removed. Members are checked in code-unit order, so the
 * refusal does not depend on the order of the overrides.
 * @param {object} G
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID `{entryId, pair, reason}`
 */
function refuseForcedOutsidePool(G) {
  for (const id of [...new Set(G.forcedPairs.flat())].sort(cmp)) {
    if (G.pool.byId.has(id)) continue;
    const reason = G.removedById.get(id) ?? 'not_in_database';
    const pair = G.forcedPairs.filter((p) => p.includes(id)).map((p) => [...p]).sort((p, q) => cmp(p[0], q[0]) || cmp(p[1], q[1]))[0];
    const why = reason === 'not_in_database' ? `${JSON.stringify(id)} is not in the exercise database` : `the candidate pool removed ${id} (${reason}), and nothing may re-admit it`;
    fail('INPUT_INVALID', `The forced pair of ${pair[0]} and ${pair[1]} is refused: ${why}.`, { entryId: id, pair, reason });
  }
}

function checkProfile(p, ix, R) {
  const invalid = (field, message) => fail('INPUT_INVALID', message, { field });
  if (typeof p.sessionCapMin !== 'number' || !Number.isFinite(p.sessionCapMin) || p.sessionCapMin < 1) invalid('sessionCapMin', `The session cap must be a number of minutes, not ${JSON.stringify(p.sessionCapMin)}.`);
  const days = p.schedule?.days;
  if (!Number.isInteger(days) || days < 1 || days > 7) invalid('schedule.days', `Training days must be a whole number from 1 to 7, not ${JSON.stringify(days)}.`);
  if (!LEVELS.has(p.experience?.confirmed)) invalid('experience.confirmed', 'The confirmed experience must be beginner, intermediate or advanced.');
  if (!Array.isArray(p.goals) || p.goals.length === 0 || !p.goals.every((g) => GOALS.has(g))) invalid('goals', 'The goals must be one to three of lean, strength and mass.');
  if (!SUPERSET_PREFS.has(p.supersets)) invalid('supersets', 'The superset preference must be no, if_needed or preferred.');
  if (!(p.exercisesPerSession === 'auto' || (Number.isInteger(p.exercisesPerSession) && p.exercisesPerSession >= 1))) invalid('exercisesPerSession', 'The exercise count must be "auto" or a whole number.');
  const table = R.get('split.table');
  if (p.planType !== 'custom' && !Object.hasOwn(table, p.planType)) invalid('planType', `The plan type ${JSON.stringify(p.planType)} is not one the generator knows.`);
  if (p.focus !== null && p.focus !== undefined) {
    if (p.focus.kind === 'muscle') {
      const muscles = listOf(p.focus.muscles);
      if (muscles.length === 0) invalid('focus.muscles', 'A muscle focus names at least one muscle.');
      for (const m of muscles) if (!ix.muscles.has(m)) invalid('focus.muscles', `The focus muscle ${JSON.stringify(m)} is not a muscle of the taxonomy.`);
    } else if (p.focus.kind === 'performance') {
      if (typeof p.focus.entryId !== 'string') invalid('focus.entryId', 'A performance focus names a database entry.');
    } else {
      invalid('focus', 'The focus must be a muscle focus or a performance focus.');
    }
  }
  for (const m of listOf(p.excludedMuscles)) if (!ix.muscles.has(m)) invalid('excludedMuscles', `The excluded muscle ${JSON.stringify(m)} is not a muscle of the taxonomy.`);
  const groups = new Set(listOf(ix.taxonomy.neglectedGroups).map((g) => g.id));
  for (const g of listOf(p.optOuts)) if (!groups.has(g)) invalid('optOuts', `The opt-out ${JSON.stringify(g)} is not a neglected group of the taxonomy.`);
}

function bandsOf(G) {
  const R = G.R;
  const p = G.profile;
  const [lo, hi] = R.get('volume.bands')[G.bandLevel];
  const multiplier = R.get('volume.bandFloorMultiplier');
  const cons = R.get('volume.conservative');
  const anchors = R.get('volume.goalAnchor');
  const goals = new Set(G.goals);
  let A = goals.has('lean') ? anchors.lean : goals.has('mass') ? anchors.mass : anchors.strength;
  const focusPos = R.get('volume.focusPosition');
  let F = goals.has('lean') ? focusPos.withLean : focusPos.default;
  const perfPos = R.get('volume.perfPositions');
  let prime = perfPos.prime;
  let assist = perfPos.assist;
  if (G.conservative) {
    A = cons.anchor;
    F = Math.min(F, cons.maxFocusPosition);
    prime = Math.min(prime, cons.maxFocusPosition);
    assist = Math.min(assist, cons.maxFocusPosition);
  }
  const maintenance = R.get('volume.maintenancePosition');
  const floorFactor = G.medical ? cons.medicalFloorFactor : 1;
  const cardio = p.lifestyle?.cardio === 'high_lower_body';
  const cardioPos = R.get('volume.cardioLowerBodyPosition');
  const optedOut = new Set(listOf(p.optOuts));
  const excluded = new Set(listOf(p.excludedMuscles));
  for (const g of listOf(G.ix.taxonomy.neglectedGroups)) if (optedOut.has(g.id)) for (const m of listOf(g.muscles)) excluded.add(m);
  const excused = new Set(G.pool.excused);
  const muscleFocus = p.focus?.kind === 'muscle' ? new Set(p.focus.muscles) : null;
  const L = G.perf?.entry ?? null;
  const bands = new Map();
  G.cardioLimited = [];
  for (const m of plannedMuscleIds(p, G.ix)) {
    if (excluded.has(m)) {
      bands.set(m, { floor: null, target: null, ceiling: null, cls: 'excluded' });
      continue;
    }
    if (excused.has(m)) {
      bands.set(m, { floor: 0, target: 0, ceiling: null, cls: 'excused' });
      continue;
    }
    let position = A;
    let cls = 'normal';
    if (muscleFocus) {
      if (muscleFocus.has(m)) {
        position = F;
        cls = 'focus';
      } else {
        position = maintenance;
        cls = 'maintenance';
      }
    } else if (L) {
      if (listOf(L.muscles?.primary).includes(m)) {
        position = Math.max(A, prime);
        cls = 'focus';
      } else if (listOf(L.assistance).includes(m)) {
        position = Math.max(A, assist);
        cls = 'assist';
      }
    }
    if (cardio && CARDIO_LOWER.has(m) && cls === 'normal' && cardioPos < position) {
      position = cardioPos;
      G.cardioLimited.push(m);
    }
    const tier = G.ix.muscles.get(m)?.volumeTier ?? 'large';
    const floor = lo * (multiplier[tier] ?? 1) * floorFactor;
    const target = floor + position * (hi - floor);
    bands.set(m, { floor: Math.round(2 * floor), target: Math.round(2 * target), ceiling: Math.round(2 * hi), cls });
  }
  G.bands = bands;
  G.checked = G.priority.filter((m) => bands.has(m) && bands.get(m).ceiling !== null);
  G.checkedMajors = G.checked;
  G.focusMuscles = G.checked.filter((m) => bands.get(m).cls === 'focus');
  // A performance focus's assistance muscles (the lift entry's `assistance`, class `assist`) are §6's "targeted
  // assistance": they fill right after the focus muscles at every level and join them in L1, before any other target
  // (Stage 6 P2-02: the bench's triceps were left below their floor while trunk work took the upper day's time).
  G.assistMuscles = G.checked.filter((m) => bands.get(m).cls === 'assist');
  G.fillOrder = [...G.focusMuscles, ...G.assistMuscles, ...G.checked.filter((m) => !G.focusMuscles.includes(m) && !G.assistMuscles.includes(m))];
  const neglectedIds = new Set(listOf(R.get('volume.neglectedGroups')));
  G.neglectedGroups = listOf(G.ix.taxonomy.neglectedGroups).filter((g) => neglectedIds.has(g.id) && !optedOut.has(g.id));
  G.neglectedMuscles = new Set(G.neglectedGroups.flatMap((g) => listOf(g.muscles)).filter((m) => G.checked.includes(m)));
  // A muscle the pool excuses (no pool entry lists it as primary) because of the injury handling is a trade-off safety
  // makes (generator.md 5: "Injury removes every direct option for a muscle"); one excused for any other reason (the
  // catalog, the equipment, the user's exclusions) leaves a neglected area at zero direct work by circumstance, which
  // the user decides: opt out, or change what is missing (Stage 6 P4-09). An excuse is the injury's when an entry the
  // injury handling removed lists the muscle as primary: it passed the type, catalog, exclusion and equipment tests,
  // so only the injury took it away (the reading `restrictedSides` uses, 2.2).
  const injuryRemoved = G.pool.removed.filter((r) => INJURY_REASONS.has(r.reason)).map((r) => G.db.entries.get(r.entryId)).filter(Boolean);
  G.excusedByCircumstance = new Set([...excused].filter((m) => bands.get(m)?.cls === 'excused' && !injuryRemoved.some((e) => creditedPrimaries(e).includes(m))));
}

function profileFindings(G) {
  const out = [];
  const p = G.profile;
  for (const m of G.pool.excused) {
    const band = G.bands.get(m);
    if (band && band.cls === 'excused') out.push(finding('MUSCLE_EXCUSED', 'tradeoff', { muscle: m }, {}));
  }
  if (p.focus?.kind === 'muscle') {
    for (const m of [...p.focus.muscles].sort()) {
      if (G.bands.get(m)?.cls === 'excused') out.push(finding('FOCUS_UNAVAILABLE', 'decision', { muscle: m }, { reason: 'no_exercise' }));
    }
  }
  if (p.focus?.kind === 'performance') {
    const L = G.perf?.entry ?? null;
    if (L === null || !G.pool.byId.has(L.id)) {
      const reason = L === null ? 'not_in_database' : G.removedById.get(L.id) ?? 'not_in_pool';
      const variants = L === null ? [] : G.pool.pool.filter((e) => e.id !== L.id && L.liftFamily !== null && e.liftFamily === L.liftFamily).map((e) => e.id);
      const swaps = L === null ? [] : listOf(L.swaps).map((s) => s.entryId).filter((id) => G.pool.byId.has(id) && !variants.includes(id));
      out.push(finding('FOCUS_UNAVAILABLE', 'decision', { entryId: p.focus.entryId }, { reason, alternatives: [...variants, ...swaps].slice(0, 3) }));
    }
  }
  for (const id of G.pool.highSkillKept) out.push(finding('HIGH_SKILL_KEPT', 'info', { entryId: id }, {}));
  for (const m of G.cardioLimited) out.push(finding('CARDIO_LIMITED', 'tradeoff', { muscle: m }, { target: G.bands.get(m).target / 2 }));
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// G8: metrics and findings from the final plan

/**
 * The database entries that could give an excused muscle direct work if the user let the plan create their custom
 * template (DESIGN.md 4.11 `buildPool`, building.md section 7): entries the pool removed only because no template of
 * their custom title exists (`template_unavailable`; resolution `unavailable`, reason `not_found`, database status
 * `unresolved`) that list one of the muscles as primary and pass every other pool test once consented, which the pool
 * itself decides. Empty in local-only mode, where nothing is created.
 * @param {object} G
 * @param {string[]} muscles
 * @returns {string[]} entry ids in code-unit order
 */
function customCandidates(G, muscles) {
  const ids = G.pool.removed
    .filter((r) => r.reason === 'template_unavailable')
    .map((r) => G.db.entries.get(r.entryId))
    .filter((e) => e && e.hevy?.status === 'unresolved' && G.resolutionEntries[e.id]?.status === 'unavailable' && G.resolutionEntries[e.id]?.reason === 'not_found')
    .filter((e) => creditedPrimaries(e).some((m) => muscles.includes(m)))
    .map((e) => e.id);
  if (ids.length === 0) return [];
  const consents = { ...(isObject(G.profile.consents) ? G.profile.consents : {}), customExercises: [...listOf(G.profile.consents?.customExercises), ...ids] };
  const trial = analysePool({ profile: { ...G.profile, consents }, db: G.db, rules: G.R, taxonomy: G.taxonomy, resolution: G.input.resolution ?? { entries: {} } });
  return ids.filter((id) => trial.byId.has(id)).sort(cmp);
}

function setsOfExercise(x) {
  if (Array.isArray(x.sets)) return x.sets.map((s) => ({ type: typeof s?.type === 'string' ? s.type : 'normal' }));
  const n = typeof x.workingSets === 'number' ? x.workingSets : 0;
  return Array.from({ length: n }, () => ({ type: 'normal' }));
}

function workingCount(x) {
  return setsOfExercise(x).filter((s) => s.type !== 'warmup').length;
}

function metricsOf(G, sessions) {
  const count = sessions.map((s) => ({ id: s.key, exercises: s.exercises.map((x) => ({ entryId: x.entryId, templateId: x.templateId ?? G.db.entries.get(x.entryId)?.hevy?.templateId ?? '', sets: setsOfExercise(x) })) }));
  const report = countWeek(count, 'plan', { db: G.db, taxonomy: G.taxonomy, rules: G.R, restrictedSides: [...G.restrictedSides] });
  const trainedMin = G.R.get('volume.trainedMin');
  const muscles = {};
  for (const m of G.ix.muscles.keys()) {
    let indirect = 0;
    for (const s of sessions) {
      for (const x of s.exercises) {
        const e = G.db.entries.get(x.entryId);
        if (!creditedPrimaries(e).includes(m) && creditedSecondaries(e).includes(m)) indirect += workingCount(x);
      }
    }
    const band = G.bands.get(m);
    const half = (v) => (v === null || v === undefined ? null : v / 2);
    muscles[m] = {
      direct: report.muscles[m].direct,
      indirect,
      sets: report.muscles[m].weekly,
      floor: half(band?.floor),
      target: half(band?.target),
      ceiling: half(band?.ceiling),
      class: band?.cls ?? 'minor',
      trainedIn: report.sessions.filter((r) => r.muscles[m] >= trainedMin - 1e-9).map((r) => r.id),
    };
  }
  const coverageGaps = [];
  if (G.fullBody && sessions.length > 0) {
    const check = fullBodyCheck(report, null, { rules: G.R, taxonomy: G.taxonomy, checked: G.checked, db: G.db });
    for (const f of check.pairFailures) for (const m of f.missing) coverageGaps.push({ muscle: m, pair: [...f.pair] });
  }
  const minDirect = G.R.get('volume.neglectedDirectMin');
  const neglectedMissing = G.neglectedGroups
    .filter((g) => listOf(g.muscles).some((m) => G.checked.includes(m) || G.excusedByCircumstance.has(m)))
    .filter((g) => (report.directByGroup[g.id] ?? 0) < minDirect)
    .map((g) => g.id);
  return {
    report,
    weekly: { muscles, sides: { ...report.sides }, balance: { ...report.balance }, coverageGaps, neglectedMissing },
  };
}

function deriveFindings(G, c) {
  const out = [...G.profileFindings, ...c.structural].map((f) => ({ ...f, scope: { ...f.scope }, params: { ...f.params } }));
  const evaluate = c.mode === 'evaluate';
  const sessions = c.sessions;
  const report = c.report;
  const R = G.R;
  const used = new Set(sessions.flatMap((s) => s.exercises.map((x) => x.entryId)));

  if (evaluate) out.push(...evaluateStructure(G, c));

  for (const m of G.checked) {
    const band = G.bands.get(m);
    const half = 2 * report.muscles[m].scaled;
    const sets = half / 2;
    const cause = evaluate ? undefined : c.causes.get(m) ?? (c.infeasible ? 'time' : 'limits');
    // A focus or assistance muscle names its link to the focus, so the decision can say what the shortfall costs the
    // user's focus (Stage 6 P2-02): `class` focus or assist and, for a performance focus, the lift's entry id.
    const link = band.cls === 'focus' || band.cls === 'assist' ? { class: band.cls, ...(G.perf ? { focusEntryId: G.perf.entry.id } : {}) } : {};
    const withCause = (params) => (cause === undefined ? { ...params, ...link } : { ...params, ...link, cause });
    if (half < band.floor) out.push(finding('VOLUME_BELOW_FLOOR', 'decision', { muscle: m }, withCause({ sets, floor: band.floor / 2 })));
    else if (band.target - half >= 2) out.push(finding('VOLUME_BELOW_TARGET', 'tradeoff', { muscle: m }, withCause({ sets, target: band.target / 2 })));
    if (half > band.ceiling) out.push(finding('VOLUME_ABOVE_CEILING', 'decision', { muscle: m }, { sets, ceiling: band.ceiling / 2, cause: 'structure' }));
    if (half === 0) out.push(finding('MUSCLE_ZERO', 'block', { muscle: m }, {}));
  }

  const minSessions = R.get('frequency.minSessions');
  if (sessions.length === 1) {
    out.push(finding('FREQUENCY_SCHEDULE_ONCE', 'info', {}, { sessions: 1 }));
  } else if (sessions.length >= 2) {
    for (const m of G.checked) {
      const trained = c.weekly.muscles[m].trainedIn.length;
      if (trained >= minSessions) continue;
      const may = G.sessionsInfo.filter((s) => (s.allowed === null || s.allowed.has(m)) && G.pool.pool.some((e) => creditedPrimaries(e).includes(m) && allows(s, e))).length;
      out.push(finding('FREQUENCY_ONCE', may < minSessions ? 'tradeoff' : 'decision', { muscle: m }, { sessions: trained, maySessions: may }));
    }
  }
  for (const gap of c.weekly.coverageGaps) out.push(finding('COVERAGE_GAP', 'decision', { muscle: gap.muscle, pair: [...gap.pair] }, {}));
  for (const g of c.weekly.neglectedMissing) {
    const params = { direct: report.directByGroup[g] ?? 0, min: R.get('volume.neglectedDirectMin') };
    const group = G.neglectedGroups.find((x) => x.id === g);
    const excusedHere = listOf(group?.muscles).filter((m) => G.excusedByCircumstance.has(m));
    if (excusedHere.length > 0 && !listOf(group?.muscles).some((m) => G.checked.includes(m))) {
      params.cause = 'no_exercise';
      params.customCandidates = customCandidates(G, excusedHere);
    }
    out.push(finding('NEGLECTED_MISSING', 'decision', { group: g }, params));
  }
  for (const check of ['pushPull', 'kneeHip']) {
    const verdict = c.weekly.balance[check];
    const [a, b] = check === 'pushPull' ? ['push', 'pull'] : ['knee', 'hip'];
    const deficient = c.weekly.sides[a] < c.weekly.sides[b] ? a : b;
    const sideSets = { [a]: c.weekly.sides[a], [b]: c.weekly.sides[b] };
    if (verdict === 'fail') out.push(finding('BALANCE_OUT_OF_TOLERANCE', 'decision', { check }, { cause: G.emptySides.has(deficient) ? 'no_exercise' : 'limits', deficient, sides: sideSets }));
    if (verdict === 'waived') out.push(finding('BALANCE_WAIVED', 'tradeoff', { check }, { reason: 'injury', deficient, sides: sideSets }));
  }

  for (const s of sessions) {
    if (s.exercises.some((x) => x.supersetGroup !== null && x.supersetGroup !== undefined)) out.push(finding('SUPERSETS_USED', 'tradeoff', { session: s.key }, {}));
    for (const p of evaluate ? carriedOutOfOrder(c.plan, s) : listOf(c.outOfOrder?.get(s.key))) {
      out.push(finding('SUPERSET_OUT_OF_ORDER', 'tradeoff', { session: s.key, slots: [...p.slots] }, { slot: p.slot, entryId: p.entryId, ahead: [...p.ahead] }));
    }
    const short = c.shortened ? c.shortened.has(s.key) : s.exercises.some((x) => (x.supersetGroup ?? null) === null && x.restSeconds < x.restDefault);
    if (short) out.push(finding('REST_SHORTENED', 'tradeoff', { session: s.key }, {}));
    if (s.exercises.some((x) => (x.slot?.lock === 'strengthMain' || x.slot?.lock === 'perfHeavy') && workingCount(x) < G.setsMain)) out.push(finding('MAIN_SETS_REDUCED', 'tradeoff', { session: s.key }, {}));
  }
  const modified = [...new Set(sessions.flatMap((s) => s.exercises.filter((x) => listOf(x.modifications).length > 0).map((x) => x.entryId)))].sort();
  for (const id of modified) out.push(finding('INJURY_MODIFIED', 'info', { entryId: id }, {}));
  for (const id of [...G.disliked].sort()) if (used.has(id)) out.push(finding('DISLIKED_USED', 'info', { entryId: id }, {}));
  for (const id of [...G.loved].sort()) {
    if (used.has(id)) continue;
    const entry = G.db.entries.get(id);
    let reason = G.removedById.get(id) ?? null;
    if (reason === null) reason = entry && G.pool.injuries.some((i) => stressAt(entry, i.region) > 1) ? 'injury' : 'outranked';
    out.push(finding('LOVED_NOT_USED', 'info', { entryId: id }, { reason }));
  }

  out.push(...heldStarts(G, sessions));
  out.push(...planChecks(G, sessions));
  for (const f of out) f.accepted = f.severity === 'decision' && !NEVER_ACCEPTED.has(f.code) && G.isAccepted(f);
  return dedupe(out).sort(compareFindings);
}

// D-092 (R-06-031) in a skill-edited plan (`evaluatePlan`, route-2 edits): the `SUPERSET_OUT_OF_ORDER` trade-offs the
// generator reported for this session (`layout.mjs` `outOfOrderPairs`, from the time mode's own pairs) that still
// stand: the two slots still one superset, next to each other, and the moved member still ahead of at least one of
// the exercises it was reported ahead of (those still after the pair). An edit that unpairs, moves or splits the pair,
// or moves those exercises ahead of it, ends the trade-off; a pair the edits make is the user's own and is not reported.
// Keys never change in a route-2 edit (DESIGN.md 6c), so the finding's keys still name the same slots.
function carriedOutOfOrder(plan, s) {
  const out = [];
  const at = (key) => s.exercises.findIndex((x) => x.key === key);
  for (const f of listOf(plan?.findings)) {
    if (f?.code !== 'SUPERSET_OUT_OF_ORDER' || f.scope?.session !== s.key) continue;
    const [i, j] = listOf(f.scope.slots).map(at).sort((a, b) => a - b);
    if (!(i >= 0 && j === i + 1)) continue;
    const group = s.exercises[i].supersetGroup;
    if (group === null || group === undefined || s.exercises[j].supersetGroup !== group) continue;
    const moved = s.exercises[at(f.params?.slot)];
    if (moved !== s.exercises[i] && moved !== s.exercises[j]) continue;
    const ahead = listOf(f.params.ahead).filter((key) => at(key) > j).sort((a, b) => at(a) - at(b));
    if (ahead.length > 0) out.push({ slots: [s.exercises[i].key, s.exercises[j].key], slot: moved.key, entryId: moved.entryId, ahead });
  }
  return out;
}

// D-075 step 3 (Stage 6 P4-01): an exercise whose start is held at the heaviest load of a bounded grid and that keeps a
// prescription the reach does not meet (no reach range, a method other than `double`, or a range the user or a lock
// kept) stays in the plan with the trade-off disclosed: `START_HELD_AT_MAXIMUM` (trade-off, `{session, slot}`), with the
// entry, its rep cap and the reach range (null when none within the cap meets the effort target), so the skill can say
// the sets fall short of the effort target at the heaviest weight the equipment holds.
function heldStarts(G, sessions) {
  const out = [];
  if (!(G.reach instanceof Map) || G.reach.size === 0) return out;
  for (const s of sessions) {
    for (const x of s.exercises) {
      const hint = G.reach.get(x.entryId);
      if (hint === undefined) continue;
      const range = x.repRange ? [x.repRange.start, x.repRange.end] : null;
      if (x.scheme === 'double' && hint.repRange !== null && range !== null && range[0] === hint.repRange[0] && range[1] === hint.repRange[1]) continue;
      out.push(finding('START_HELD_AT_MAXIMUM', 'tradeoff', { session: s.key, slot: x.key }, { entryId: x.entryId, repsCap: hint.repsCap, repRange: hint.repRange === null ? null : [...hint.repRange] }));
    }
  }
  return out;
}

function evaluateStructure(G, c) {
  const out = [];
  const sessions = c.sessions;
  const plan = c.plan;
  const used = new Set(sessions.flatMap((s) => s.exercises.map((x) => x.entryId)));
  for (const id of [...new Set(listOf(G.profile.preferences?.mustInclude))].sort()) {
    if (used.has(id)) continue;
    if (!G.pool.byId.has(id)) {
      const alternatives = mustIncludeAlternatives(G, G.pool, G.db.entries.get(id));
      out.push(finding('MUST_INCLUDE_UNAVAILABLE', 'decision', { entryId: id }, { reason: G.removedById.get(id) ?? 'not_in_database', alternatives }));
    } else {
      out.push(finding('MUST_INCLUDE_NO_SLOT', 'decision', { entryId: id }, {}));
    }
  }
  sessions.forEach((s, i) => {
    const info = G.sessionsInfo[i];
    if (!info) return;
    for (const anchor of info.anchors) {
      const slot = SLOT_OF_ANCHOR[anchor];
      const has = s.exercises.some((x) => G.ix.patterns.get(G.db.entries.get(x.entryId)?.movementPattern)?.slot === slot);
      if (has) continue;
      const patterns = listOf(G.ix.taxonomy.fullBodySlots?.[slot]);
      const injury = patterns.length > 0 && patterns.every((p) => G.pool.restrictedPatterns.has(p) && !G.pool.pool.some((e) => e.movementPattern === p));
      out.push(finding('PATTERN_WAIVED', injury || !G.fullBody ? 'tradeoff' : 'decision', { session: s.key, anchor }, { reason: injury ? 'injury' : 'no_exercise' }));
    }
  });
  for (const m of G.checked) {
    const scheduled = G.sessionsInfo.some((s) => (s.allowed === null || s.allowed.has(m)) && G.pool.pool.some((e) => hardSetsOf(e) && listOf(e.muscles?.primary).includes(m) && allows(s, e) && G.preferenceFor(m).some((g) => groupHolds(g, e.movementPattern, G.ix))));
    if (!scheduled && c.weekly.muscles[m].trainedIn.length === 0) out.push(finding('MUSCLE_NOT_SCHEDULED', 'decision', { muscle: m }, {}));
  }
  const smallest = Number.isInteger(plan?.exerciseCount?.smallestCount) ? plan.exerciseCount.smallestCount : null;
  const N = G.agreedCount;
  const perSession = isObject(plan?.exerciseCount?.perSession) ? plan.exerciseCount.perSession : {};
  const structural = structuralCount(sessions, smallest);
  const tooSmall = N !== null && smallest !== null && N < smallest && N < structural;
  if (tooSmall) {
    const params = { requested: N, smallestCount: smallest };
    if (G.fullBody) params.minimumForPatterns = G.R.get('fullBody.minExercises');
    out.push(finding('COUNT_TOO_SMALL', 'decision', {}, params));
  }
  const autoMax = G.R.get('generator.countAutoMax')[G.bandLevel];
  for (const s of sessions) {
    const n = s.exercises.length;
    const agreed = Number.isInteger(perSession[s.key]) ? perSession[s.key] : null;
    if (N !== null) {
      const target = tooSmall && !G.keepCount ? smallest : N;
      if (n < target) out.push(finding('COUNT_REDUCED', 'decision', { session: s.key }, { count: n, agreed: target }));
      else if (n > N && N >= structural) out.push(finding('MUST_INCLUDE_OVER_COUNT', 'decision', { session: s.key }, { count: n, agreed: N }));
      else if (n > target && !(G.keepCount && agreed === n)) out.push(finding('COUNT_REDUCED', 'decision', { session: s.key }, { count: n, agreed: target }));
    } else {
      if (agreed !== null && n < agreed) out.push(finding('COUNT_REDUCED', 'decision', { session: s.key }, { count: n, agreed }));
      if (n > Math.max(autoMax, smallest ?? 0)) out.push(finding('COUNT_REDUCED', 'decision', { session: s.key }, { count: n, agreed: Math.max(autoMax, smallest ?? 0) }));
    }
    if (s.estimatedSec > G.budgetSec) out.push(finding('CAP_TOO_SHORT', 'decision', { session: s.key }, { estimatedSec: s.estimatedSec, budgetSec: G.budgetSec, capMin: G.capMin }));
  }
  if (N === null && smallest !== null && smallest > autoMax) out.push(finding('AUTO_COUNT_RAISED', 'info', {}, { autoMax, smallestCount: smallest }));
  return out;
}

/**
 * C6's structural number (DESIGN.md section 9, generator.md 2.6): the largest number of exercises with slot type
 * anchor or rotation in a session. An agreed count at least this large leaves only extra must-include slots above it
 * (`MUST_INCLUDE_OVER_COUNT`, also under a kept N), as allocation reads the final slots at build; below it the count
 * is too small. A plan whose exercises carry no slot types gives the smallest count.
 * @param {object[]} sessions
 * @param {number | null} smallest
 * @returns {number}
 */
function structuralCount(sessions, smallest) {
  const typed = sessions.some((s) => s.exercises.some((x) => typeof x.slot?.type === 'string'));
  if (!typed) return smallest ?? 0;
  return Math.max(0, ...sessions.map((s) => s.exercises.filter((x) => x.slot?.type === 'anchor' || x.slot?.type === 'rotation').length));
}

function planChecks(G, sessions) {
  const out = [];
  const R = G.R;
  const rirCap = R.get('effort.rirCap');
  const heavyMin = R.get('effort.heavyCompoundMinRir');
  const minRound = R.get('superset.minRoundRestSec');
  const strengthReps = R.get('loadReps.strengthReps');
  const onGrid = (s) => Number.isInteger(s) && G.P.grid.includes(s);
  if (sessions.length > G.profile.schedule.days) out.push(finding('SESSIONS_EXCEED_DAYS', 'block', {}, { sessions: sessions.length, days: G.profile.schedule.days }));
  for (const s of sessions) {
    let total = 0;
    s.exercises.forEach((x, i) => {
      const entry = G.db.entries.get(x.entryId);
      const where = { session: s.key, slot: x.key };
      total += setsOfExercise(x).length;
      if (!G.pool.byId.has(x.entryId)) out.push(finding('EXERCISE_UNSAFE', 'block', where, { entryId: x.entryId, reason: G.removedById.get(x.entryId) ?? 'not_in_pool' }));
      if (!onGrid(x.restSeconds) || x.restSeconds > 300) out.push(finding('REST_OFF_GRID', 'block', where, { restSeconds: x.restSeconds }));
      if (!repSchemeOk(G, x, entry, strengthReps)) out.push(finding('REP_SCHEME', 'block', where, {}));
      if (!effortOk(G, x, entry, rirCap, heavyMin)) out.push(finding('EFFORT', 'block', where, { rir: x.rir ?? null }));
      void i;
    });
    if (total > 150) out.push(finding('ROUTINE_OVER_150_SETS', 'block', { session: s.key }, { sets: total }));
    const groups = s.exercises.map((x) => x.supersetGroup ?? null);
    const seen = [...new Set(groups.filter((g) => g !== null))];
    let layoutOk = seen.every((g, i) => g === i);
    for (const g of seen) {
      const idx = groups.flatMap((v, i) => (v === g ? [i] : []));
      if (idx.length !== 2 || idx[1] !== idx[0] + 1) {
        layoutOk = false;
        continue;
      }
      const [a, b] = idx.map((i) => s.exercises[i]);
      if (a.restSeconds !== 0 || b.restSeconds < minRound) layoutOk = false;
      const ea = G.db.entries.get(a.entryId);
      const eb = G.db.entries.get(b.entryId);
      const slots = [a.key, b.key];
      if (competing(ea, eb) || sharedJointStress(ea, eb, R.get('superset.maxSharedJointStress'))) out.push(finding('SUPERSET_COMPETING', 'decision', { session: s.key, slots }, {}));
      const heavy = heavyPair(G, ea, eb);
      if (heavy !== null) out.push(finding('SUPERSET_HEAVY', 'decision', { session: s.key, slots }, { reason: heavy }));
      if (G.supersets === 'no') out.push(finding('SUPERSET_DECLINED', 'decision', { session: s.key, slots }, {}));
    }
    if (!layoutOk) out.push(finding('SUPERSET_LAYOUT', 'block', { session: s.key }, {}));
  }
  return out;
}

/**
 * C18 on a baseline exercise (DESIGN.md section 9): a duration type is prescribed `duration` and a loaded carry
 * (`short_distance_weight`, `weight_duration`) `carry`, every set a working set with seconds, or metres for a carry by
 * distance, and no reps (progression design 2.23); every other set has a whole rep range from 1 up to its rep class's
 * limit, warm-ups fixed, top sets and back-off sets within the strength range.
 */
function repSchemeOk(G, x, entry, strengthReps) {
  const type = normType(entry?.hevy?.type, G.ix);
  const limit = repClassOf(entry, G.ix) === 'smallIsolation' ? G.R.get('loadReps.smallIsolationMaxReps') : G.R.get('loadReps.maxReps');
  const sets = listOf(x.sets);
  const working = sets.filter((s) => s.type !== 'warmup');
  if (x.scheme === 'duration' || type === 'duration' || x.scheme === 'carry' || CARRY_TYPES.has(type)) {
    const method = type === 'duration' ? 'duration' : CARRY_TYPES.has(type) ? 'carry' : null;
    const field = type === 'short_distance_weight' ? 'distanceM' : 'durationSec';
    const amount = (r) => r && Number.isInteger(r.start) && Number.isInteger(r.end) && r.start >= 1 && r.start <= r.end;
    return method !== null && x.scheme === method && working.length === sets.length && working.every((s) => (s.repRange === undefined || s.repRange === null) && amount(s[field]));
  }
  const ok = (r) => r && Number.isInteger(r.start) && Number.isInteger(r.end) && r.start >= 1 && r.start <= r.end && r.end <= limit;
  if (!listOf(x.sets).every((s) => (s.type === 'warmup' ? s.repRange && s.repRange.start === s.repRange.end : ok(s.repRange)))) return false;
  const strength = (r) => r && r.start >= strengthReps[0] && r.end <= strengthReps[1];
  if (x.scheme === 'top_backoff' && !(strength(x.repRange) && (x.backoff === null || x.backoff === undefined || strength(x.backoff.repRange)))) return false;
  if (x.scheme === 'linear' && x.repRange && x.repRange.start === G.R.get('rx.linear').repsStrength && !strength(x.repRange)) return false;
  if (G.medical && !medicalRepsOk(G, x, entry, limit)) return false;
  return true;
}

// DESIGN.md 8.12 `medicalPrescription` (Stage 6 P6-01): a medical profile gets no top set, no strength-range linear
// reps and no working range below the floor that `medicalRange` sets for the entry.
function medicalRepsOk(G, x, entry, limit) {
  if (x.scheme === 'top_backoff') return false;
  const linear = G.R.get('rx.linear');
  if (x.scheme === 'linear' && x.repRange?.start === linear.repsStrength && linear.repsStrength < G.R.get('rx.doubleCompound').beginner[0]) return false;
  const floor = G.R.get('rx.doubleCompound').beginner[0];
  const cap = Number.isInteger(entry?.repsCap) && entry.repsCap >= 1 ? Math.min(entry.repsCap, limit) : limit;
  return listOf(x.sets).filter((s) => s.type !== 'warmup' && s.repRange).every((s) => {
    const want = medicalRange([s.repRange.start, s.repRange.end], floor, cap, x.scheme === 'linear');
    return want[0] === s.repRange.start && want[1] === s.repRange.end;
  });
}

// C19 on a baseline exercise; a carry has no effort target (generator.md 2.7), so C19 passes it over.
function effortOk(G, x, entry, rirCap, heavyMin) {
  if (x.scheme === 'carry') return true;
  if (!x.rir) return normType(entry?.hevy?.type, G.ix) === 'duration';
  const { min, max } = x.rir;
  if (!(Number.isInteger(min) && Number.isInteger(max) && min >= 0 && min <= max && max <= rirCap)) return false;
  const zeroAllowed = entry?.failure?.lowRisk === true && !G.beginner && !G.healthLimited && !G.medical;
  if (min === 0 && !zeroAllowed) return false;
  const heavy = x.scheme === 'top_backoff' || x.scheme === 'linear' || entry?.role === 'main';
  if (heavy && min < heavyMin) return false;
  if ((G.healthLimited || G.medical) && min < G.R.get('effort.healthMinRir')) return false;
  if (listOf(x.sets).some((s) => s.type === 'failure') && (!zeroAllowed || heavy)) return false;
  return true;
}

function selfCheck(G, plan) {
  const unscheduled = new Set(plan.findings.filter((f) => f.code === 'MUSCLE_NOT_SCHEDULED').map((f) => f.scope.muscle));
  const blocks = plan.findings.filter((f) => f.severity === 'block' && !(f.code === 'MUSCLE_ZERO' && unscheduled.has(f.scope.muscle)));
  if (blocks.length > 0) {
    fail('GENERATOR_SELF_CHECK', `The generator's own checks reject its plan: ${blocks.map((f) => blockingKey(f)).join(', ')}.`, { blocking: blocks.map((f) => blockingKey(f)) });
  }
  if (plan.status !== 'infeasible') {
    const over = plan.sessions.filter((s) => s.estimatedSec > plan.budget.budgetSec);
    if (over.length > 0) fail('GENERATOR_SELF_CHECK', `Sessions ${over.map((s) => s.key).join(', ')} exceed the budget in a feasible plan.`, { sessions: over.map((s) => s.key) });
  }
}

function statusOf(findings) {
  if (findings.some((f) => f.code === 'CAP_TOO_SHORT')) return 'infeasible';
  if (findings.some((f) => f.severity === 'block' || (f.severity === 'decision' && !f.accepted))) return 'needsDecision';
  return 'ok';
}

function validationOf(findings) {
  const blocking = findings.filter((f) => f.severity === 'block' || (f.severity === 'decision' && !f.accepted)).map(blockingKey);
  return { passed: blocking.length === 0, blocking };
}

function blockingKey(f) {
  const parts = SCOPE_ORDER.filter((k) => f.scope[k] !== undefined).map((k) => (Array.isArray(f.scope[k]) ? f.scope[k].join('+') : String(f.scope[k])));
  return parts.length > 0 ? `${f.code}:${parts.join(':')}` : f.code;
}

function compareFindings(a, b) {
  return (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9) || cmp(a.code, b.code) || cmp(canonicalJson(a.scope), canonicalJson(b.scope));
}

function dedupe(list) {
  const seen = new Set();
  const out = [];
  for (const f of list) {
    const id = `${f.code}|${canonicalJson(f.scope)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(f);
  }
  return out;
}

function cmp(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}
