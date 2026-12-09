import { fail } from '../util/errors.mjs';
import { day as dayOfIso, isoDay } from '../util/time.mjs';
import { aboveG, belowG, ceilG, cToKg, floorG, fromC, gridFor, hevyShows } from './grid.mjs';
import { estimateStrength, gapDiscount, isOlderAdult, refKey } from './estimate.mjs';
import {
  accountUnit,
  bodyweightLookup,
  bodyweightNow,
  isWorkingSet,
  loadClassOfHevyEquipment,
  loggedWeights,
  readMeasurements,
  readSideType,
  readWorkouts,
  rirFromRpe,
  scoreSessions,
  setRef,
  voteDumbbellConvention,
  voteList,
  voteUnit,
} from './history.mjs';

/**
 * Steps H to K of strength-and-starting-load.md and its other paths (capacity, holds, carries, nominal loads): the
 * source of the estimate, the target load, the field, unit, rounding and storage, the expected reps, the fit and the
 * week-one note instruction, one result per prescription. Pure: `asOf` is the only clock.
 */

/** @typedef {import('../rules/load.mjs').Rules} Rules */

const RANK = ['beginner', 'returning', 'intermediate', 'advanced'];
const CAUTIOUS_LEVELS = new Set(['beginner', 'returning', 'unknown']);
const TIER_NAMES = ['low', 'medium', 'high'];
const LOW = 0;
const MEDIUM = 1;
const HIGH = 2;
const LOAD_KIND = Object.freeze({ weight_reps: 'external', bodyweight_weighted: 'added', bodyweight_assisted: 'assistance' });
const MACHINE_CLASSES = new Set(['machine', 'plate_loaded', 'smith']);
const BAR_CLASSES = new Set(['barbell', 'ez_bar']);
const DUMBBELL_CLASS = 'dumbbell';
const NO_LOAD_CLASS = 'none';
const ADDED_LOAD_CLASS = 'added_load';
// [STR J2, J3]: the equipment answer whose unit an added load without an answer of its own takes, by its kit.
const KIT_ANSWER_CLASS = new Map([['dumbbells', 'dumbbell'], ['kettlebells', 'kettlebell']]);
const SOURCE_ORDER = { variant: 0, related: 1, reported: 2 };
// DESIGN.md 6a: the rep classes a database row may name (`buildStrengthInput`), each with its C18 limit.
const REP_CLASSES = new Set(['compound', 'isolation', 'smallIsolation']);
// [STR J4] and [STR K1] compare against x ± 1e-9 in the display unit.
const EPSILON = 1e-9;
const EPSILON_C = EPSILON * 100;
// [STR J4]: the target lies past the highest load of a bounded grid (the heaviest dumbbell, the top of a stack).
const ABOVE_MAXIMUM = 'above_equipment_maximum';
// D-087: the start rests on a related lift whose ratio no verified claim backs (a confidence reason and a start flag).
const ESTIMATED_RATIO = 'estimated_ratio';
// R-06-103: a start one load step below the one steps I to K give, for an exercise that loads a reported region; or at
// the lightest load the equipment gives, so no step was left to take.
const LOWERED_FOR_INJURY = 'lowered_for_injury';
const INJURY_AT_LIGHTEST = 'injury_at_lightest_load';
const RPE_TOP = 10;
const KG = 'kg';
const LB = 'lb';
const SECONDS = 's';

/**
 * Experience for loading [STR 2.14]: the most conservative of the stated level, the history's apparent level and
 * `returning` when the latest workout of any kind lies more than `startingLoad.returningAfterDays` before the date,
 * ranked beginner < returning < intermediate < advanced; none present is `unknown` (treated as cautious). When the
 * stated and apparent levels differ, the note names both and the one used (§7).
 * @param {{stated?: string | null, apparent?: string | null, daysSinceLastWorkout?: number | null}} x
 * @param {Rules} R
 * @returns {{level: 'beginner' | 'returning' | 'intermediate' | 'advanced' | 'unknown', note: string | null}}
 */
export function experienceForLoading(x, R) {
  const stated = RANK.includes(x?.stated) ? x.stated : null;
  const apparent = RANK.includes(x?.apparent) ? x.apparent : null;
  const days = x?.daysSinceLastWorkout;
  const byGap = typeof days === 'number' && Number.isFinite(days) && days > R.get('startingLoad.returningAfterDays') ? 'returning' : null;
  const present = [stated, apparent, byGap].filter((level) => level !== null);
  if (present.length === 0) return { level: 'unknown', note: null };
  const level = present.reduce((a, b) => (RANK.indexOf(b) < RANK.indexOf(a) ? b : a));
  if (stated === null || apparent === null || stated === apparent) return { level, note: null };
  const why = level !== stated && level !== apparent ? ` (no workout for ${days} days)` : '';
  return {
    level,
    note: `Stated experience is ${stated} and the history reads ${apparent}; starting loads use the more conservative: ${level}${why}.`,
  };
}

/**
 * Starting loads [STR 2.9 to 2.13, 4.2]: one result per prescription, in input order, each with its `key`.
 *
 * A result is `{key, templateId, status, strength, start}`, plus `needs` (`bodyweight` or `dumbbell_convention`) and
 * `fallback` (the week-one instruction for an unanswered question: `find_working_weight`, or null on the capacity path,
 * which has no weight to find) when the status is `needs_input`; a capacity start without an estimate (`no_history`,
 * `no_load_model`) has no `noteInstruction` either (review finding P5L-02).
 * `status` is `ok`, `no_history`, `needs_input`, `no_load_model`, `not_applicable`, `excluded_type` or `unsupported`;
 * the last three have `strength` and `start` null. `strength` describes the estimate and its basis (`kind` `load`,
 * `capacity`, `hold`, `carry` or `nominal`; `source` `own_history`, `variant`, `related`, `reported` or null when
 * there is none); its `flags` are the history's (`future_session`, `possible_typo`, `no_usable_weights`,
 * `stale_history`, `all_sets_set_aside`, `logged_below_bar`). For a variant or related source, `basisSet` and
 * `sessionScores` are the source's, and `estimatedRatio` says whether the proxy's ratio is an estimate no verified
 * claim backs (D-087: handled as a related lift whatever its kind, with the related margin, confidence `low`, the
 * reason and start flag `estimated_ratio` and always a `calibrate` instruction). The typo guard also sets aside a set
 * above its load class's plausible load (`startingLoad.limits.maxPlausibleLoadKgByClass`) and, in a session with no
 * other session of its own, a set far above the template's related lifts (R-07-097, R-07-098; `estimateStrength`).
 * `setAside` (sets the typo guard set aside) and `possibleTypos` (the best sets of
 * two sessions in dispute; the user answers with `keepSets` naming the real session's set) list the exercise's own
 * sets, also when nothing could be estimated, then a variant or related source's. `needs_input` is returned when the
 * exercise's own sets, or failing any other estimate a source or reported lift, lack body weight or the dumbbell
 * convention; own sets that lack one are asked about before any source is used. `start` is the week-one prescription:
 * `weightKg` (what goes into the routine set's `weight_kg`, null when empty), `display` (`{value, unit, field,
 * routineValue}` in the exercise's unit), `target`, `rawDisplay`, `targetDisplay`, `lossPct` (percent), `margins`,
 * `expectedReps`, `fit`, `nextUp`, `experienceUsed`, `experienceNote`, `confidence` (null when there is no estimate),
 * `confidenceReasons`, `flags` (`jump_cap`, `bodyweight_exceeds_target`, `assistance_not_needed`,
 * `assistance_exceeds_equipment`, `rounded_up_to_minimum`, `below_equipment_minimum`, `above_equipment_maximum`,
 * `large_rounding_loss`, `unit_differs_from_account`, `unit_differs_from_history`, `estimated_ratio`,
 * `lowered_for_injury`, `injury_at_lightest_load`), `noteInstruction`, `hint` and `reach`. `lowered_for_injury`
 * (R-06-103): a load, added load, assistance or carry whose `database` row's `injuryStress` is 1 or more starts one
 * grid step below the rounded load (more assistance), with a `margins` entry of kind `injury` (the percent of the
 * system load the step takes off); `lossPct` and `large_rounding_loss` stay the rounded load's; at the lightest load
 * the grid gives the start stays, flagged `injury_at_lightest_load`; a start the step moves below the heaviest load is
 * no longer `above_equipment_maximum`. Capacity, holds and nominal loads have no load to lower.
 * `above_equipment_maximum`: a load, added load or carry whose target lies past the highest load of a bounded
 * grid by at least its last step starts at that highest load, with confidence `low` (reason `above_equipment_maximum`)
 * and without `large_rounding_loss`, since the equipment, not rounding, set it (review finding P4-01). `reach` is null
 * except on a load or added load held at the highest load of a bounded grid (`nextUp` null, with or without
 * `above_equipment_maximum`; D-075) whose `fit` is `above_range`: `{repsCap, repRange}`, the highest rep
 * range of the prescription's width within the entry's rep cap whose own start is that heaviest load `in_range`
 * (`repRange` null when none is), which this module reports and never applies (D-061); holds add
 * `durationSeconds`, carries `distanceMeters` and `durationSeconds`, capacity `repCapacityWeekOne`.
 * @param {object} input the StartingLoadInput of [STR 4.1] (`buildStrengthInput`); workouts may be in Hevy's shape or
 *   the cache's NWorkout shape; only `orderKnown: true` enables the RIR rules that need set order (a missing flag
 *   reads as false, the cautious reading); `profile.olderAdult` may be null, and is then derived from `profile.population`;
 *   a `database` row's `addedLoadKit` grids its added load and, without an `added_load` answer, picks the answer whose
 *   unit it takes (DESIGN.md 4.7, [STR J2, J3]; absent or null, the default step grid); its `repClass` and `repsCap`
 *   (absent or null: the compound limit, no own cap) bound `reach`; its `injuryStress` (absent: 0) lowers the start a
 *   step (R-06-103); a proxy's `estimate: true` marks a ratio no verified claim backs (D-087);
 *   `profile.unitByTemplate` holds units the user confirmed per template; the optional `wholeHistory`
 *   (`{lastWorkoutDate, patternLastTrained}`) adds the latest workout of any kind and the movement patterns trained
 *   recently when `workouts` holds only the relevant templates' workouts
 * @param {Rules} R
 * @returns {object[]}
 * @throws {import('../util/errors.mjs').EngineError} ASOF_MISSING (no hidden clock); INVALID_PRESCRIPTION (a
 *   prescription without a template, a rep range whose start is above its end or below 1, or a loaded or rep-based
 *   prescription without a rep range); GRID_INVALID (a malformed equipment answer)
 */
export function startingLoads(input, R) {
  const ctx = contextOf(input, R);
  const jobs = ctx.prescriptions.map((rx) => ({ rx, kind: kindOf(rx.templateId, ctx) }));
  for (const { rx, kind } of jobs) {
    if ((kind.path === 'load' || kind.path === 'capacity' || kind.path === 'nominal') && rx.range === null) {
      fail('INVALID_PRESCRIPTION', `Prescription ${labelOf(rx)} (template ${rx.templateId}) needs a rep range for its starting load.`, {
        key: rx.key,
      });
    }
  }
  return jobs.map(({ rx, kind }) => resultFor(rx, kind, ctx, R));
}

// ---------------------------------------------------------------------------------------------------------------
// The input

function contextOf(input, R) {
  const asOf = isObject(input) ? input.asOf : undefined;
  const asOfDay = typeof asOf === 'string' ? dayOfIso(asOf) : NaN;
  if (!Number.isFinite(asOfDay)) {
    fail('ASOF_MISSING', 'Starting loads need asOf, the date they are for (YYYY-MM-DD); there is no hidden clock.');
  }
  const prescriptions = checkedPrescriptions(input.prescriptions);
  const profile = isObject(input.profile) ? input.profile : {};
  const overrides = isObject(input.overrides) ? input.overrides : {};
  const database = isObject(input.database) ? input.database : {};
  const aliasOf = new Map();
  for (const t of Object.keys(database).sort()) {
    for (const alias of strings(database[t]?.aliases)) {
      if (!Object.hasOwn(database, alias) && !aliasOf.has(alias)) aliasOf.set(alias, t);
    }
  }
  const measurements = readMeasurements(input.bodyMeasurements);
  const bwNow = bodyweightNow(measurements, asOfDay, profile.bodyweightNowKg);
  const ctx = {
    asOf,
    asOfDay,
    prescriptions,
    templates: isObject(input.templates) ? input.templates : {},
    database,
    aliasOf,
    workouts: readWorkouts(input.workouts),
    excludeWorkouts: new Set(strings(overrides.excludeWorkoutIds)),
    excludeSets: new Set(refsOf(overrides.excludeSets).map(refKey)),
    keepSets: new Set(refsOf(overrides.keepSets).map(refKey)),
    orderKnown: input.orderKnown === true,
    accountUnit: accountUnit(input.account?.weightUnit),
    equipment: isObject(profile.equipment) ? profile.equipment : {},
    gymChanged: profile.gymChanged === true,
    unitByTemplate: isObject(profile.unitByTemplate) ? profile.unitByTemplate : {},
    olderAdult: typeof profile.olderAdult === 'boolean'
      ? profile.olderAdult
      : isOlderAdult(isObject(profile.population) ? profile.population : null, R),
    bwNow,
    bwOn: bodyweightLookup(measurements, bwNow),
    knownLifts: Array.isArray(input.knownLifts) ? input.knownLifts.filter(isObject) : [],
    wholeHistory: isObject(input.wholeHistory) ? input.wholeHistory : {},
    memo: new Map(),
  };
  ctx.experience = experienceForLoading(
    { stated: profile.experienceStated ?? null, apparent: profile.experienceApparent ?? null, daysSinceLastWorkout: daysSinceLastWorkout(ctx) },
    R,
  );
  ctx.recentPatterns = recentPatterns(ctx, R);
  ctx.convention = dumbbellConvention(profile.dumbbellConvention, ctx, R);
  return ctx;
}

function checkedPrescriptions(list) {
  if (!Array.isArray(list)) fail('INVALID_PRESCRIPTION', 'The strength input needs a list of prescriptions.');
  return list.map((rx, index) => {
    if (!isObject(rx)) fail('INVALID_PRESCRIPTION', `Prescription ${index} is not an object.`, { index });
    const out = {
      key: rx.key ?? null,
      index,
      templateId: rx.templateId,
      sets: rx.sets ?? null,
      range: rangeOf(rx.repRange, rx.reps),
      rir: pairOf(rx.rir, 'min', 'max') ?? pairOf(rx.effort, 'rirMin', 'rirMax'),
      rpe: pairOf(rx.rpe, 'min', 'max'),
      durationSeconds: positiveOrNull(rx.durationSeconds),
      distanceMeters: positiveOrNull(rx.distanceMeters),
    };
    const label = labelOf(out);
    if (typeof out.templateId !== 'string' || out.templateId === '') {
      fail('INVALID_PRESCRIPTION', `Prescription ${label} names no template.`, { key: out.key, index });
    }
    if (out.range !== null) {
      const { start, end } = out.range;
      if (!Number.isInteger(start) || !Number.isInteger(end)) {
        fail('INVALID_PRESCRIPTION', `Prescription ${label} has a rep range of ${start} to ${end}; both ends must be whole numbers.`, { key: out.key, index });
      }
      if (start < 1) fail('INVALID_PRESCRIPTION', `Prescription ${label} has a rep range starting at ${start}; it must start at 1 or more.`, { key: out.key, index });
      if (start > end) fail('INVALID_PRESCRIPTION', `Prescription ${label} has a rep range starting at ${start}, above its end ${end}.`, { key: out.key, index });
    }
    return out;
  });
}

function rangeOf(range, reps) {
  if (Array.isArray(range) && range.length === 2) return { start: range[0], end: range[1] };
  if (isObject(range)) return { start: range.start, end: range.end };
  if (typeof reps === 'number') return { start: reps, end: reps };
  return null;
}

function pairOf(value, lo, hi) {
  if (Array.isArray(value) && value.length === 2) return { min: finiteOrNull(value[0]), max: finiteOrNull(value[1]) };
  if (isObject(value)) return { min: finiteOrNull(value[lo]), max: finiteOrNull(value[hi]) };
  return null;
}

function labelOf(rx) {
  return rx.key === null || rx.key === undefined ? String(rx.index) : JSON.stringify(rx.key);
}

// [STR 2.14]: days since the latest workout of any kind, from the workouts given and `wholeHistory.lastWorkoutDate`.
function daysSinceLastWorkout(ctx) {
  let last = null;
  for (const w of ctx.workouts) {
    if (w.day <= ctx.asOfDay && !ctx.excludeWorkouts.has(w.id)) last = last === null ? w.day : Math.max(last, w.day);
  }
  const recorded = typeof ctx.wholeHistory.lastWorkoutDate === 'string' ? dayOfIso(ctx.wholeHistory.lastWorkoutDate) : NaN;
  if (Number.isFinite(recorded) && recorded <= ctx.asOfDay) last = last === null ? recorded : Math.max(last, recorded);
  return last === null ? null : ctx.asOfDay - last;
}

// [STR 2.7]: the database movement patterns trained within startingLoad.patternActive.days of the date, from the
// workouts given and `wholeHistory.patternLastTrained`.
function recentPatterns(ctx, R) {
  const days = R.get('startingLoad.patternActive').days;
  const out = new Set();
  for (const w of ctx.workouts) {
    const age = ctx.asOfDay - w.day;
    if (age < 0 || age > days || ctx.excludeWorkouts.has(w.id)) continue;
    for (const x of w.exercises) {
      if (x.templateId === null) continue;
      const row = databaseRowOf(x.templateId, ctx);
      if (row === null || row.confirmedOverride === true || typeof row.movementPattern !== 'string') continue;
      if (x.sets.some((s) => isWorkingSet(s) && !ctx.excludeSets.has(refKey(setRef(w, x, s))))) out.add(row.movementPattern);
    }
  }
  const recorded = isObject(ctx.wholeHistory.patternLastTrained) ? ctx.wholeHistory.patternLastTrained : {};
  for (const pattern of Object.keys(recorded)) {
    const age = typeof recorded[pattern] === 'string' ? ctx.asOfDay - dayOfIso(recorded[pattern]) : NaN;
    if (age >= 0 && age <= days) out.add(pattern);
  }
  return out;
}

// [STR 2.15]: the stated convention, else the vote over the two-implement dumbbell exercises of the last 365 days.
function dumbbellConvention(stated, ctx, R) {
  if (stated === 'per_dumbbell' || stated === 'pair_total') return stated;
  const lbPerKg = R.get('startingLoad.lbPerKg');
  const values = [];
  for (const t of Object.keys(ctx.database).sort()) {
    const row = rowFor(t, ctx);
    if (row.implements !== 2 || loadClassOf(readSideType(ownValue(ctx.templates, t)?.type), row) !== DUMBBELL_CLASS) continue;
    const weights = loggedWeights(ctx.workouts, templatesOf(t, ctx), ctx.asOfDay, ctx);
    if (weights.length === 0) continue;
    const unit = confirmedUnit(t, ctx) ?? voteUnit(weights, R) ?? ctx.accountUnit;
    const answer = ctx.equipment[DUMBBELL_CLASS];
    const grid = gridFor(DUMBBELL_CLASS, unit, isObject(answer) && answer.unit === unit ? { [DUMBBELL_CLASS]: answer } : null, R);
    for (const w of weights) {
      const value = unit === LB ? w * lbPerKg : w;
      values.push({ value, unit, list: voteList(grid, value) });
    }
  }
  return voteDumbbellConvention(values, R);
}

// ---------------------------------------------------------------------------------------------------------------
// Templates, rows and paths

function kindOf(t, ctx) {
  const template = ownValue(ctx.templates, t);
  const type = readSideType(template?.type);
  const row = rowFor(t, ctx);
  return { ...pathOf(type, row), type, row, loadClass: loadClassOf(type, row) };
}

// [STR 2.3]: the path of a read-side type (D-015); a nominal database entry overrides a loaded type.
function pathOf(type, row) {
  if (type === null) return { status: 'unsupported' };
  if (Object.hasOwn(LOAD_KIND, type) && row.loadModel === 'nominal') return { path: 'nominal', loadKind: LOAD_KIND[type] };
  switch (type) {
    case 'weight_reps':
      return { path: 'load', loadKind: 'external' };
    case 'bodyweight_weighted':
      return { path: 'load', loadKind: 'added', needsFraction: true };
    case 'bodyweight_assisted':
      return { path: 'load', loadKind: 'assistance', needsFraction: true };
    case 'reps_only':
      return { path: 'capacity', loadKind: null, needsFraction: true };
    case 'duration':
      return row.durationKind === 'hold' ? { path: 'hold', loadKind: null } : { status: 'not_applicable' };
    case 'short_distance_weight':
      return { path: 'carry', loadKind: 'external', proving: 'distanceMeters' };
    case 'weight_duration':
      return { path: 'carry', loadKind: 'external', proving: 'durationSeconds' };
    case 'distance_duration':
      return { status: 'not_applicable' };
    case 'floors_duration':
    case 'steps_duration':
      return { status: 'excluded_type' };
    default:
      return { status: 'unsupported' };
  }
}

// [TAX T6]: the type first, then the row's load class.
function loadClassOf(type, row) {
  if (type === 'reps_only' || type === 'duration') return NO_LOAD_CLASS;
  if (type === 'bodyweight_weighted') return 'added_load';
  if (type === 'bodyweight_assisted') return 'assistance';
  return typeof row.loadClass === 'string' ? row.loadClass : NO_LOAD_CLASS;
}

function databaseRowOf(t, ctx) {
  const canonical = ctx.aliasOf.get(t) ?? t;
  const row = ownValue(ctx.database, canonical);
  return isObject(row) ? row : null;
}

function rowFor(t, ctx) {
  const row = databaseRowOf(t, ctx);
  if (row === null) {
    return {
      loadClass: loadClassOfHevyEquipment(ownValue(ctx.templates, t)?.equipment),
      implements: 1,
      bodyweightFraction: null,
      movementPattern: null,
      loadModel: 'standard',
      durationKind: null,
      aliases: [],
      proxies: [],
      addedLoadKit: null,
      repClass: null,
      repsCap: null,
      injuryStress: 0,
      confirmedOverride: false,
    };
  }
  return {
    loadClass: typeof row.loadClass === 'string' ? row.loadClass : loadClassOfHevyEquipment(ownValue(ctx.templates, t)?.equipment),
    implements: row.implements === 2 ? 2 : 1,
    bodyweightFraction: positiveOrNull(row.bodyweightFraction),
    movementPattern: typeof row.movementPattern === 'string' ? row.movementPattern : null,
    loadModel: row.loadModel === 'nominal' ? 'nominal' : 'standard',
    durationKind: typeof row.durationKind === 'string' ? row.durationKind : null,
    aliases: strings(row.aliases),
    proxies: (Array.isArray(row.proxies) ? row.proxies : [])
      .filter((p) => isObject(p) && typeof p.templateId === 'string' && (p.kind === 'variant' || p.kind === 'related') && positiveOrNull(p.ratio) !== null)
      .map((p) => ({ templateId: p.templateId, ratio: p.ratio, kind: p.kind, estimate: p.estimate === true })),
    addedLoadKit: typeof row.addedLoadKit === 'string' ? row.addedLoadKit : null,
    repClass: REP_CLASSES.has(row.repClass) ? row.repClass : null,
    repsCap: Number.isInteger(row.repsCap) && row.repsCap >= 1 ? row.repsCap : null,
    injuryStress: Number.isInteger(row.injuryStress) && row.injuryStress > 0 ? row.injuryStress : 0,
    confirmedOverride: row.confirmedOverride === true,
  };
}

function templatesOf(t, ctx) {
  const canonical = ctx.aliasOf.get(t) ?? t;
  const row = ownValue(ctx.database, canonical);
  return new Set([t, canonical, ...strings(isObject(row) ? row.aliases : [])]);
}

function confirmedUnit(t, ctx) {
  const unit = ownValue(ctx.unitByTemplate, t);
  return unit === KG || unit === LB ? unit : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Estimates of one template (steps A to G), memoised per call

// `withReferences` (load path only): a session with no other session of its own is also checked against the template's
// closely related lifts (`referencesOf`); false for an estimate that serves as such a reference, so there is no chain.
function ownEstimate(t, mode, ctx, R, withReferences = true) {
  const checked = withReferences && mode.path === 'load';
  const key = JSON.stringify([t, mode.path, mode.loadKind ?? null, mode.proving ?? null, checked]);
  if (ctx.memo.has(key)) return ctx.memo.get(key);
  const row = rowFor(t, ctx);
  const spec = {
    templates: templatesOf(t, ctx),
    path: mode.path,
    loadKind: mode.loadKind ?? null,
    implements: row.implements,
    convention: ctx.convention,
    fraction: row.bodyweightFraction,
    bodyweightOn: ctx.bwOn,
    orderKnown: ctx.orderKnown,
    asOfDay: ctx.asOfDay,
    excludeWorkouts: ctx.excludeWorkouts,
    excludeSets: ctx.excludeSets,
    proving: mode.proving ?? null,
  };
  const collected = scoreSessions(ctx.workouts, spec, R);
  const est = estimateStrength(
    collected.sessions,
    {
      asOf: ctx.asOf,
      path: mode.path,
      lastTrainedDay: collected.lastTrainedDay,
      patternTrainedRecently: row.movementPattern !== null && ctx.recentPatterns.has(row.movementPattern),
      olderAdult: ctx.olderAdult,
      keepSets: ctx.keepSets,
      weighted: mode.loadKind === 'added',
      plausibleMaxKg: plausibleCeiling(t, mode, row, ctx, R),
      references: checked ? referencesOf(t, row, ctx, R) : [],
    },
    R,
  );
  const flags = [...est.flags];
  if (collected.future) flags.push('future_session');
  if (collected.sessions.length === 0 && collected.rejectedWeight && (mode.path === 'load' || mode.path === 'carry')) {
    flags.push('no_usable_weights');
  }
  const out = { row, collected, est, flags: uniqueSorted(flags) };
  ctx.memo.set(key, out);
  return out;
}

// R-07-097, R-07-098: the heaviest load per implement that a set of the template's load class can plausibly carry
// (`startingLoad.limits.maxPlausibleLoadKgByClass`; a class the map does not name has no such bound), compared with the
// system load per implement, or with the typed added load of a weighted template; null on a path or load kind without
// a load to check (capacity, hold, assistance, a reps_only source).
function plausibleCeiling(t, mode, row, ctx, R) {
  if (mode.path !== 'load' && mode.path !== 'carry') return null;
  if (mode.loadKind !== 'external' && mode.loadKind !== 'added') return null;
  const byClass = R.get('startingLoad.limits').maxPlausibleLoadKgByClass;
  return positiveOrNull(ownValue(byClass, loadClassOf(readSideType(ownValue(ctx.templates, t)?.type), row)));
}

// R-07-097, R-07-098: the closely related lifts that check a session with no other session of its own to compare with,
// on this template's e1RM scale. Each proxy (variant or related, [STR 2.9]) whose own estimate, made without such a
// check (no chain), could seed this template's start (status ok, confidence medium or high) gives its guarded sessions,
// each score times the proxy's ratio.
function referencesOf(t, row, ctx, R) {
  const own = templatesOf(t, ctx);
  const out = [];
  for (const proxy of row.proxies) {
    if (own.has(proxy.templateId)) continue;
    const loadKind = sourceLoadKind(proxy.templateId, ctx);
    if (loadKind === null) continue;
    const source = ownEstimate(proxy.templateId, { path: 'load', loadKind }, ctx, R, false);
    if (source.est.status !== 'ok' || source.est.tier < MEDIUM) continue;
    for (const z of source.est.sessions) out.push({ day: z.day, score: z.score * proxy.ratio });
  }
  return out;
}

// The load kind a template is scored with as a load source of step H (a reps_only template as a load set at
// f x BW(day)), or null when it cannot be one (no type, a nominal entry, body weight work without a fraction).
function sourceLoadKind(t, ctx) {
  const type = readSideType(ownValue(ctx.templates, t)?.type);
  const row = rowFor(t, ctx);
  if (type === null || row.loadModel === 'nominal') return null;
  const loadKind = type === 'reps_only' ? 'bodyweight' : (LOAD_KIND[type] ?? null);
  if (loadKind === null) return null;
  return loadKind !== 'external' && row.bodyweightFraction === null ? null : loadKind;
}

// A template's estimate as a load source of step H. The inputs its sets lacked (body weight, the dumbbell convention)
// go into `blocked`.
function sourceLoadEstimate(t, ctx, R, blocked) {
  const loadKind = sourceLoadKind(t, ctx);
  if (loadKind === null) return null;
  const own = ownEstimate(t, { path: 'load', loadKind }, ctx, R);
  if (lacksInput(own)) for (const need of own.collected.needs) blocked.add(need);
  return own.est.status === 'ok' && own.est.tier >= MEDIUM ? own : null;
}

// [STR 2.9]: the template's own sets exist but none is usable without an answer (body weight, the dumbbell convention).
function lacksInput(own) {
  return own.collected.sessions.length === 0 && own.collected.needs.length > 0;
}

function ownCandidate(own) {
  const est = own.est;
  return {
    source: 'own_history',
    from: null,
    ratio: null,
    estimate: false,
    est,
    value: est.value,
    valueAtLast: est.valueAtLast,
    heaviest: est.heaviestRecent,
    tier: est.tier,
    reasons: [...est.confidenceReasons],
    marginKind: null,
    margin: 0,
    sourceFlags: [],
    reported: null,
  };
}

// [STR 2.9] items 1, 2 and 4, as load estimates on the system scale; `toTarget` converts them for a capacity target and
// returns null when body weight is unknown. Sources rejected only for a missing input add it to `blocked`.
function sourceCandidates(t, kind, ctx, R, blocked, toTarget = (value) => value) {
  const margins = R.get('startingLoad.margins');
  const own = templatesOf(t, ctx);
  const out = [];
  // D-087: a ratio no verified claim backs (`estimate`) is handled as a related one whatever the proxy's kind (the
  // related margin, confidence low), with the reason `estimated_ratio`; the start always calibrates (`loadStart`).
  const add = (src, ratio, variantKind, estimate) => {
    if (own.has(src)) return;
    const source = sourceLoadEstimate(src, ctx, R, blocked);
    if (source === null) return;
    const value = toTarget(source.est.value * ratio);
    const valueAtLast = toTarget(source.est.valueAtLast * ratio);
    if (value === null || valueAtLast === null) {
      blocked.add('bodyweight');
      return;
    }
    const variant = variantKind && !estimate;
    const reasons = [...source.est.confidenceReasons, variantKind ? 'variant_source' : 'related_source'];
    if (estimate) reasons.push(ESTIMATED_RATIO);
    out.push({
      source: variantKind ? 'variant' : 'related',
      from: src,
      ratio,
      estimate,
      est: source.est,
      value,
      valueAtLast,
      heaviest: source.est.heaviestRecent === null ? null : source.est.heaviestRecent * ratio,
      tier: variant ? Math.min(MEDIUM, source.est.tier) : LOW,
      reasons,
      marginKind: variant ? 'variant' : 'related',
      margin: variant ? margins.variant : margins.related,
      sourceFlags: source.flags,
      reported: null,
    });
  };
  for (const proxy of kind.row.proxies) add(proxy.templateId, proxy.ratio, proxy.kind === 'variant', proxy.estimate);
  if (kind.row.movementPattern !== null) {
    for (const u of Object.keys(ctx.database).sort()) {
      const row = rowFor(u, ctx);
      if (!row.confirmedOverride || row.movementPattern !== kind.row.movementPattern) continue;
      if (loadClassOf(readSideType(ownValue(ctx.templates, u)?.type), row) !== kind.loadClass) continue;
      add(u, 1, false, false);
    }
  }
  return out;
}

// [STR 2.9] item 3: each reported lift of the template, one set dated `date ?? asOf`. A lift rejected only for a
// missing input (body weight, the dumbbell convention) adds it to `blocked`.
function reportedCandidates(t, kind, mode, ctx, R, blocked) {
  const limits = R.get('startingLoad.limits');
  const divisor = R.get('strengthModel.epleyDivisor');
  const margin = R.get('startingLoad.margins').reported;
  const own = templatesOf(t, ctx);
  const out = [];
  for (const lift of ctx.knownLifts) {
    if (typeof lift.templateId !== 'string' || !own.has(lift.templateId)) continue;
    const reps = lift.reps;
    const maxReps = mode === 'capacity' ? limits.maxRepsForCapacity : limits.maxRepsForLoad;
    if (!Number.isInteger(reps) || reps < 1 || reps > maxReps) continue;
    const liftDay = typeof lift.date === 'string' ? dayOfIso(lift.date) : ctx.asOfDay;
    if (!Number.isFinite(liftDay) || liftDay > ctx.asOfDay) continue;
    const gapDays = ctx.asOfDay - liftDay;
    const pattern = kind.row.movementPattern;
    const d = gapDiscount(gapDays, pattern !== null && ctx.recentPatterns.has(pattern), ctx.olderAdult, R);
    if (d === null) continue;
    const fromRpe = rirFromRpe(lift.rpe, R);
    const rir = fromRpe ?? R.get('startingLoad.rir').noEvidence;
    let valueAtLast;
    let value;
    let heaviest = null;
    if (mode === 'capacity') {
      valueAtLast = reps + rir;
      value = (divisor + valueAtLast) * (1 - d) - divisor;
    } else {
      const { S, need } = reportedLoad(lift.weightKg, kind, ctx.bwOn(liftDay), ctx, limits);
      if (need !== null) blocked.add(need);
      if (S === null) continue;
      valueAtLast = S * (1 + (reps + rir) / divisor);
      value = valueAtLast * (1 - d);
      heaviest = S;
    }
    out.push({
      source: 'reported',
      from: null,
      ratio: null,
      estimate: false,
      est: null,
      value,
      valueAtLast,
      heaviest,
      tier: LOW,
      reasons: ['reported_lift'],
      marginKind: 'reported',
      margin,
      sourceFlags: [],
      reported: {
        date: isoDay(liftDay),
        weightKg: finiteOrNull(lift.weightKg),
        reps,
        rpe: finiteOrNull(lift.rpe),
        rir,
        rirSource: fromRpe === null ? 'assumed' : 'rpe',
        d,
        gapDays,
        day: liftDay,
      },
    });
  }
  return out;
}

// The system load S of a reported lift [STR 2.3], or the input it lacks.
function reportedLoad(weightKg, kind, bw, ctx, limits) {
  const none = { S: null, need: null };
  const w = finiteOrNull(weightKg);
  const f = kind.row.bodyweightFraction;
  if (kind.loadKind === 'external') {
    if (w === null || w <= 0 || w > limits.maxPlausibleLoadKg) return none;
    if (kind.row.implements !== 2 || ctx.convention === 'per_dumbbell') return { S: w, need: null };
    return ctx.convention === 'pair_total' ? { S: w / 2, need: null } : { S: null, need: 'dumbbell_convention' };
  }
  if (f === null) return none;
  if (kind.loadKind === 'added') {
    const added = w ?? 0;
    if (added < 0 || added > limits.maxPlausibleLoadKg) return none;
    return bw === null ? { S: null, need: 'bodyweight' } : { S: f * bw + added, need: null };
  }
  if (w === null || w < 0 || w > limits.maxPlausibleLoadKg) return none;
  if (bw === null) return { S: null, need: 'bodyweight' };
  const S = f * bw - w;
  return S > 0 ? { S, need: null } : none;
}

function bestCandidate(candidates, measure) {
  const ranked = candidates
    .map((c) => ({ c, m: measure(c) }))
    .sort(
      (a, b) =>
        b.c.tier - a.c.tier ||
        a.m - b.m ||
        (SOURCE_ORDER[a.c.source] ?? 9) - (SOURCE_ORDER[b.c.source] ?? 9) ||
        compareText(a.c.from, b.c.from),
    );
  return ranked.length > 0 ? ranked[0].c : null;
}

// [STR 2.9]: own history when usable (a reported lift only when it gives a lower target), else the best source.
function chooseCandidate(own, candidatesWhenNone, reported, measure) {
  if (own.est.status === 'ok') {
    let chosen = ownCandidate(own);
    let best = measure(chosen);
    for (const c of reported) {
      const m = measure(c);
      if (m < best) {
        chosen = c;
        best = m;
      }
    }
    return chosen;
  }
  return bestCandidate([...candidatesWhenNone, ...reported], measure);
}

// ---------------------------------------------------------------------------------------------------------------
// Results

function resultFor(rx, kind, ctx, R) {
  const base = { key: rx.key, templateId: rx.templateId };
  if (kind.status !== undefined) return { ...base, status: kind.status, strength: null, start: null };
  const info = targetInfo(rx, R);
  if (kind.needsFraction === true && kind.row.bodyweightFraction === null) {
    return { ...base, status: 'no_load_model', strength: null, start: emptyStart(info, ctx, null, weekOneWithoutEstimate(kind.path, info), []) };
  }
  switch (kind.path) {
    case 'nominal':
      return nominalResult(base, rx, kind, info, ctx, R);
    case 'capacity':
      return capacityResult(base, rx, kind, info, ctx, R);
    case 'hold':
      return holdResult(base, rx, kind, ctx, R);
    case 'carry':
      return carryResult(base, rx, kind, info, ctx, R);
    default:
      return loadResult(base, rx, kind, info, ctx, R);
  }
}

// [STR 2.15, 2.3]: own sets that need the dumbbell convention or body weight are asked about before any other source
// is looked at, since the user's own history is the better source and the routine value depends on the answer.
function loadResult(base, rx, kind, info, ctx, R) {
  const own = ownEstimate(rx.templateId, { path: 'load', loadKind: kind.loadKind }, ctx, R);
  const unitInfo = unitFor(rx.templateId, kind, ctx, R);
  const field = fieldOf(kind);
  const display = { unit: unitInfo.unit, field };
  if (lacksInput(own)) return noEstimate(base, 'load', own, info, ctx, display, unitInfo.flags);
  const measure = (c) => loadTarget(c, info, ctx, R).T;
  const blocked = new Set();
  const reported = reportedCandidates(rx.templateId, kind, 'load', ctx, R, blocked);
  const sources = own.est.status === 'ok' ? [] : sourceCandidates(rx.templateId, kind, ctx, R, blocked);
  const chosen = chooseCandidate(own, sources, reported, measure);
  if (chosen === null) return noEstimate(base, 'load', own, info, ctx, display, unitInfo.flags, blocked);
  const strength = loadStrength(chosen, own, kind, unitInfo.unit, ctx, R);
  if (kind.loadKind !== 'external' && ctx.bwNow === null) {
    const fallback = findInstruction(info);
    return {
      ...base,
      status: 'needs_input',
      needs: 'bodyweight',
      fallback,
      strength,
      start: emptyStart(info, ctx, display, fallback, unitInfo.flags),
    };
  }
  const startFor = (rangeInfo) => {
    const c = chooseCandidate(own, sources, reported, (x) => loadTarget(x, rangeInfo, ctx, R).T);
    return loadStart(c, rangeInfo, kind, unitInfo, ctx, R);
  };
  const start = loadStart(chosen, info, kind, unitInfo, ctx, R);
  return { ...base, status: 'ok', strength, start: { ...start, reach: reachOf(start, rx, kind, repsCapOf(kind.row, R), startFor, R) } };
}

// Review finding P4-01 and D-075: a load or added load held at the heaviest load of a bounded grid (no heavier load,
// so `nextUp` is null: a target past it by at least its last step, ABOVE_MAXIMUM, or by less, which rounds down
// there) whose fit is `above_range` cannot meet the prescription's effort target there, and calibration has no
// heavier load to move to. `reach` reports the rep range that can, for the generator and the skill to choose (D-061:
// this module never changes the exercise or the rep range): the highest range of the prescription's width whose top
// lies past its end and within the entry's rep cap and whose start, steps I to K run again for that range (the same
// sources, margins and effort target), is still that heaviest load with `fit` `in_range`; so a prescription given
// that range gets exactly that start. `repRange` is null when no range within the cap does: the lift needs a harder
// variation or another prescription. Null for every other start, an assisted one included (D-075 names a heaviest
// load; no assistance left is none).
function reachOf(start, rx, kind, repsCap, startFor, R) {
  if (kind.loadKind === 'assistance' || start.weightKg === null || start.nextUp !== null || start.fit !== 'above_range') return null;
  const width = rx.range.end - rx.range.start;
  for (let hi = repsCap; hi > rx.range.end; hi -= 1) {
    const alternative = startFor(targetInfo({ ...rx, range: { start: hi - width, end: hi } }, R));
    if (alternative.weightKg === start.weightKg && alternative.fit === 'in_range') return { repsCap, repRange: [hi - width, hi] };
  }
  return { repsCap, repRange: null };
}

// The most reps a range of the entry may reach (DESIGN.md 6a, C18): its rep class's limit
// (`loadReps.smallIsolationMaxReps` for small isolation, else `loadReps.maxReps`) and progression cap
// (`progression.repsCap`), and the entry's own `repsCap`. A row without a rep class (no taxonomy, a template outside
// the database) takes `loadReps.maxReps`, the limit the generator gives such an entry.
function repsCapOf(row, R) {
  const small = row.repClass === 'smallIsolation';
  let cap = R.get(small ? 'loadReps.smallIsolationMaxReps' : 'loadReps.maxReps');
  const byClass = row.repClass === null ? undefined : R.get('progression.repsCap')?.[row.repClass];
  if (Number.isInteger(byClass) && byClass >= 1) cap = Math.min(cap, byClass);
  if (row.repsCap !== null) cap = Math.min(cap, row.repsCap);
  return cap;
}

function loadTarget(c, info, ctx, R) {
  const divisor = R.get('strengthModel.epleyDivisor');
  const raw = (c.value * divisor) / (divisor + info.start + info.rirT);
  const mCal = calibrationMargin(ctx, R);
  const beforeCap = raw * (1 - mCal) * (1 - c.margin);
  const cap = c.heaviest === null ? Infinity : R.get('startingLoad.jumpCap') * c.heaviest;
  return { raw, T: Math.min(beforeCap, cap), capped: beforeCap > cap, mCal };
}

// Steps J and K [STR 2.11, 2.12] for a load path.
function loadStart(c, info, kind, unitInfo, ctx, R) {
  const divisor = R.get('strengthModel.epleyDivisor');
  const weekOne = R.get('startingLoad.weekOne');
  const { unit } = unitInfo;
  const toUnit = unitConverter(unit, R);
  const tg = loadTarget(c, info, ctx, R);
  const flags = [...unitInfo.flags];
  if (tg.capped) flags.push('jump_cap');
  if (c.estimate === true) flags.push(ESTIMATED_RATIO);
  const grid = gridOf(kind, unit, ctx, R);
  const bodyPart = kind.loadKind === 'external' ? 0 : kind.row.bodyweightFraction * ctx.bwNow;
  let v = tg.T;
  if (kind.loadKind === 'added') {
    v = tg.T - bodyPart;
    if (v < 0) {
      v = 0;
      flags.push('bodyweight_exceeds_target');
    }
  } else if (kind.loadKind === 'assistance') {
    v = bodyPart - tg.T;
    if (v <= 0) {
      v = 0;
      flags.push('assistance_not_needed');
    }
  }
  let C = null;
  let aboveTop = false;
  if (grid !== null) {
    const x = toUnit(v) * 100;
    aboveTop = kind.loadKind !== 'assistance' && beyondHighest(grid, x);
    if (kind.loadKind === 'external') {
      C = floorG(grid, x);
      if (C === null) {
        const lowest = lowestC(grid);
        if (lowest / 100 <= toUnit(tg.raw) + EPSILON) {
          C = lowest;
          flags.push('rounded_up_to_minimum');
        } else {
          flags.push('below_equipment_minimum');
        }
      }
    } else if (kind.loadKind === 'added') {
      C = floorG(grid, x) ?? 0;
    } else {
      C = ceilG(grid, x);
      if (C === null) flags.push('assistance_exceeds_equipment');
    }
  }
  const rounded = C;
  const injury = injuryStep(C, kind, grid);
  C = injury.C;
  if (injury.flag !== null) flags.push(injury.flag);
  const field = fieldOf(kind);
  let hint = null;
  if (C !== null && ctx.gymChanged && MACHINE_CLASSES.has(kind.loadClass)) {
    const value = fromC(C);
    hint = { kind: 'previous_gym', value, unit, field, text: `about ${value} ${unit} on your previous machine` };
    C = null;
  }
  const systemAt = (cValue) => {
    const kg = cToKg(cValue, unit, R);
    if (kind.loadKind === 'external') return kg;
    return kind.loadKind === 'added' ? bodyPart + kg : bodyPart - kg;
  };
  const margins = withInjuryMargin(marginsOf(tg.mCal, c), injury, rounded, systemAt);
  // Held at the highest load only when no injury step moved the start below it.
  const capped = C !== null && aboveTop && C === rounded;
  if (capped) flags.push(ABOVE_MAXIMUM);
  const { tier, reasons } = cappedConfidence(c.tier, c.reasons, capped);
  const target = { anchorReps: info.start, rir: info.rirT };
  const rawDisplay = round4(toUnit(tg.raw));
  const targetDisplay = round4(toUnit(tg.T));
  if (C === null) {
    return {
      weightKg: null,
      display: { value: null, unit, field, routineValue: null },
      target,
      rawDisplay,
      targetDisplay,
      lossPct: null,
      margins,
      expectedReps: null,
      fit: null,
      nextUp: null,
      experienceUsed: ctx.experience.level,
      experienceNote: ctx.experience.note,
      confidence: TIER_NAMES[tier],
      confidenceReasons: reasons,
      flags: uniqueSorted(flags),
      noteInstruction: findInstruction(info),
      hint,
    };
  }
  const routineC = kind.row.implements === 2 && ctx.convention === 'pair_total' ? 2 * C : C;
  const S = systemAt(C);
  // The rounding loss is the rounded load's (before an injury step, whose own cut `margins` lists). At the top of the
  // grid the loss comes from the equipment's limit, which ABOVE_MAXIMUM names, not from rounding.
  const loss = (tg.T - systemAt(rounded)) / tg.T;
  if (!aboveTop && loss > weekOne.largeRoundingLoss + EPSILON) flags.push('large_rounding_loss');
  const expectedReps = expectedRepsAt(c.value, S, info.rirT, divisor);
  const fit = fitOf(expectedReps, info, weekOne);
  let nextUp = null;
  if (kind.loadKind !== 'assistance') {
    const next = aboveG(grid, C);
    if (next !== null) nextUp = { value: fromC(next), expectedReps: expectedRepsAt(c.value, systemAt(next), info.rirT, divisor) };
  }
  const sorted = uniqueSorted(flags);
  const calibrate = tier < HIGH || fit !== 'in_range' || c.estimate === true || sorted.includes('rounded_up_to_minimum') || sorted.includes('jump_cap');
  return {
    weightKg: cToKg(routineC, unit, R),
    display: { value: fromC(C), unit, field, routineValue: fromC(routineC) },
    target,
    rawDisplay,
    targetDisplay,
    lossPct: round2(loss * 100),
    margins,
    expectedReps,
    fit,
    nextUp,
    experienceUsed: ctx.experience.level,
    experienceNote: ctx.experience.note,
    confidence: TIER_NAMES[tier],
    confidenceReasons: reasons,
    flags: sorted,
    noteInstruction: calibrate ? calibrateInstruction(info, stepAt(grid, C), unit) : null,
    hint,
  };
}

function loadStrength(c, own, kind, unit, ctx, R) {
  const toUnit = unitConverter(unit, R);
  const flags = [...own.flags, ...c.sourceFlags];
  if (c.source === 'own_history' && BAR_CLASSES.has(kind.loadClass) && loggedBelowBar(c.est, kind.loadClass, unit, ctx, R)) {
    flags.push('logged_below_bar');
  }
  const block = { kind: 'load', source: c.source };
  if (c.from !== null) {
    block.from = c.from;
    block.ratio = round6(c.ratio);
    block.estimatedRatio = c.estimate === true;
  }
  Object.assign(block, {
    e1rmKg: round4(c.value),
    e1rmAtLastSessionKg: round4(c.valueAtLast),
    display: { unit, e1rm: round4(toUnit(c.value)) },
    ...basisFields(c),
    heaviestRecentKg: c.heaviest === null ? null : round4(c.heaviest),
    ...typoLists(own.est, c.est),
    flags: uniqueSorted(flags),
  });
  return block;
}

// [STR 2.6] "each set aside is listed": the exercise's own sets set aside or in dispute, then a variant or related
// source's, matching the flags, which carry both.
function typoLists(ownEst, otherEst = null) {
  const ests = otherEst === null || otherEst === ownEst ? [ownEst] : [ownEst, otherEst];
  return {
    setAside: ests.flatMap((est) => est.setAside).map(setOut),
    possibleTypos: ests.flatMap((est) => est.disputed).map(setOut),
  };
}

function basisFields(c) {
  if (c.reported !== null) {
    const r = c.reported;
    return {
      basisSet: {
        workoutId: null, exerciseIndex: null, setIndex: null, date: r.date, weightKg: r.weightKg, reps: r.reps, rpe: r.rpe,
        rir: r.rir, rirSource: r.rirSource,
      },
      sessionScores: [round4(c.valueAtLast)],
      sessionsUsed: 1,
      lastTrained: r.date,
      gapDays: r.gapDays,
      gapDiscount: round6(r.d),
    };
  }
  const est = c.est;
  const set = est.basis.set;
  return {
    basisSet: {
      workoutId: set.ref.workoutId,
      exerciseIndex: set.ref.exerciseIndex,
      setIndex: set.ref.setIndex,
      date: isoDay(est.basis.session.day),
      weightKg: set.weightKg,
      reps: set.reps,
      rpe: set.rpe,
      rir: set.rir,
      rirSource: set.rirSource,
    },
    sessionScores: est.sessions.map((z) => round4(z.score)),
    sessionsUsed: est.sessions.length,
    lastTrained: isoDay(est.lastTrainedDay),
    gapDays: est.gapDays,
    gapDiscount: round6(est.d),
  };
}

function loggedBelowBar(est, loadClass, unit, ctx, R) {
  const grid = gridFor(loadClass, unit, ctx.equipment, R);
  const barKg = cToKg(lowestC(grid), unit, R);
  const tolerance = R.get('startingLoad.sameLoadToleranceKg');
  return est.sessions.some((z) => z.sets.some((s) => s.S !== null && s.S < barKg - tolerance));
}

function capacityResult(base, rx, kind, info, ctx, R) {
  const divisor = R.get('strengthModel.epleyDivisor');
  const weekOne = R.get('startingLoad.weekOne');
  const own = ownEstimate(rx.templateId, { path: 'capacity' }, ctx, R);
  const mCal = calibrationMargin(ctx, R);
  const bodyLoad = ctx.bwNow === null ? null : kind.row.bodyweightFraction * ctx.bwNow;
  const toCapacity = (e1rm) => (bodyLoad === null ? null : divisor * (e1rm / bodyLoad - 1));
  const weekOneCapacity = (c) => (divisor + c.value) * (1 - mCal) * (1 - c.margin) - divisor;
  const blocked = new Set();
  const reported = reportedCandidates(rx.templateId, kind, 'capacity', ctx, R, blocked);
  const sources = own.est.status === 'ok' ? [] : sourceCandidates(rx.templateId, kind, ctx, R, blocked, toCapacity);
  const chosen = chooseCandidate(own, sources, reported, weekOneCapacity);
  if (chosen === null) return noEstimate(base, 'capacity', own, info, ctx, null, [], blocked);
  const cW1 = weekOneCapacity(chosen);
  const expectedReps = Math.max(0, Math.floor(cW1 - info.rirT + EPSILON));
  const fit = fitOf(expectedReps, info, weekOne);
  const strength = { kind: 'capacity', source: chosen.source };
  if (chosen.from !== null) {
    strength.from = chosen.from;
    strength.ratio = round6(chosen.ratio);
    strength.estimatedRatio = chosen.estimate === true;
  }
  Object.assign(strength, {
    repCapacity: round4(chosen.value),
    repCapacityAtLastSession: round4(chosen.valueAtLast),
    ...basisFields(chosen),
    ...typoLists(own.est, chosen.est),
    flags: uniqueSorted([...own.flags, ...chosen.sourceFlags]),
  });
  return {
    ...base,
    status: 'ok',
    strength,
    start: {
      weightKg: null,
      display: null,
      target: { anchorReps: info.start, rir: info.rirT },
      rawDisplay: null,
      targetDisplay: null,
      lossPct: null,
      margins: marginsOf(mCal, chosen),
      expectedReps,
      fit,
      nextUp: null,
      experienceUsed: ctx.experience.level,
      experienceNote: ctx.experience.note,
      confidence: TIER_NAMES[chosen.tier],
      confidenceReasons: chosen.reasons,
      flags: chosen.estimate === true ? [ESTIMATED_RATIO] : [],
      noteInstruction: chosen.tier < HIGH || fit !== 'in_range' || chosen.estimate === true ? calibrateInstruction(info, null, null) : null,
      hint: null,
      reach: null,
      repCapacityWeekOne: round4(cW1),
    },
  };
}

function holdResult(base, rx, kind, ctx, R) {
  const hold = R.get('startingLoad.hold');
  const own = ownEstimate(rx.templateId, { path: 'hold' }, ctx, R);
  const prescribed = rx.durationSeconds;
  const blank = {
    weightKg: null,
    durationSeconds: prescribed,
    display: null,
    target: null,
    rawDisplay: null,
    targetDisplay: null,
    lossPct: null,
    margins: [],
    expectedReps: null,
    fit: null,
    nextUp: null,
    experienceUsed: ctx.experience.level,
    experienceNote: ctx.experience.note,
  };
  if (own.est.status !== 'ok') {
    return {
      ...base,
      status: 'no_history',
      strength: emptyStrength('hold', own, ctx),
      start: {
        ...blank,
        confidence: null,
        confidenceReasons: [],
        flags: [],
        noteInstruction: { kind: 'find_working_weight', reps: null, rir: null, seconds: prescribed },
        hint: null,
        reach: null,
      },
    };
  }
  const est = own.est;
  const longest = Math.min(prescribed ?? Infinity, hold.fraction * est.value);
  const seconds = Math.max(hold.stepSec, Math.floor(longest / hold.stepSec + EPSILON) * hold.stepSec);
  const tier = Math.min(MEDIUM, est.tier);
  const reasons = tier < est.tier ? [...est.confidenceReasons, 'hold'] : [...est.confidenceReasons];
  const set = est.basis.set;
  return {
    ...base,
    status: 'ok',
    strength: {
      kind: 'hold',
      source: 'own_history',
      holdSeconds: round4(est.value),
      holdSecondsAtLastSession: round4(est.valueAtLast),
      basisSet: {
        workoutId: set.ref.workoutId, exerciseIndex: set.ref.exerciseIndex, setIndex: set.ref.setIndex,
        date: isoDay(est.basis.session.day), seconds: set.seconds,
      },
      sessionScores: est.sessions.map((z) => round4(z.score)),
      sessionsUsed: est.sessions.length,
      lastTrained: isoDay(est.lastTrainedDay),
      gapDays: est.gapDays,
      gapDiscount: round6(est.d),
      setAside: est.setAside.map(setOut),
      possibleTypos: est.disputed.map(setOut),
      flags: own.flags,
    },
    start: {
      ...blank,
      durationSeconds: seconds,
      confidence: TIER_NAMES[tier],
      confidenceReasons: reasons,
      flags: [],
      noteInstruction: { kind: 'calibrate', upIfRepsAbove: null, downIfRepsBelow: null, rir: null, step: hold.stepSec, unit: SECONDS },
      hint: null,
      reach: null,
    },
  };
}

function carryResult(base, rx, kind, info, ctx, R) {
  const provingFraction = R.get('startingLoad.hold').provingFraction;
  const prescribed = kind.proving === 'distanceMeters' ? rx.distanceMeters : rx.durationSeconds;
  const proving = prescribed === null ? null : { field: kind.proving, min: provingFraction * prescribed };
  const own = ownEstimate(rx.templateId, { path: 'carry', loadKind: 'external', proving }, ctx, R);
  const unitInfo = unitFor(rx.templateId, kind, ctx, R);
  const field = kind.row.implements === 2 ? 'per_dumbbell' : 'load';
  const extra = { distanceMeters: rx.distanceMeters, durationSeconds: rx.durationSeconds };
  if (own.est.status !== 'ok') {
    const none = { start: null, end: null, mid: null, rirT: null };
    const result = noEstimate(base, 'carry', own, none, ctx, { unit: unitInfo.unit, field }, unitInfo.flags);
    return { ...result, start: { ...result.start, ...extra } };
  }
  const est = own.est;
  const { unit } = unitInfo;
  const toUnit = unitConverter(unit, R);
  const mCal = calibrationMargin(ctx, R);
  const T = est.value * (1 - mCal);
  const flags = [...unitInfo.flags];
  const grid = gridOf(kind, unit, ctx, R);
  let C = null;
  let aboveTop = false;
  if (grid !== null) {
    aboveTop = beyondHighest(grid, toUnit(T) * 100);
    C = floorG(grid, toUnit(T) * 100);
    if (C === null) {
      const lowest = lowestC(grid);
      if (lowest / 100 <= toUnit(est.value) + EPSILON) {
        C = lowest;
        flags.push('rounded_up_to_minimum');
      } else {
        flags.push('below_equipment_minimum');
      }
    }
  }
  const rounded = C;
  const injury = injuryStep(C, kind, grid);
  C = injury.C;
  if (injury.flag !== null) flags.push(injury.flag);
  let hint = null;
  if (C !== null && ctx.gymChanged && MACHINE_CLASSES.has(kind.loadClass)) {
    const value = fromC(C);
    hint = { kind: 'previous_gym', value, unit, field, text: `about ${value} ${unit} on your previous machine` };
    C = null;
  }
  const carryTier = Math.min(MEDIUM, est.tier);
  const carryReasons = carryTier < est.tier ? [...est.confidenceReasons, 'carry'] : [...est.confidenceReasons];
  // Held at the highest load only when no injury step moved the start below it.
  const capped = C !== null && aboveTop && C === rounded;
  if (capped) flags.push(ABOVE_MAXIMUM);
  const { tier, reasons } = cappedConfidence(carryTier, carryReasons, capped);
  const routineC = C !== null && kind.row.implements === 2 && ctx.convention === 'pair_total' ? 2 * C : C;
  const set = est.basis.set;
  const strength = {
    kind: 'carry',
    source: 'own_history',
    carryKg: round4(est.value),
    carryKgAtLastSession: round4(est.valueAtLast),
    display: { unit, carry: round4(toUnit(est.value)) },
    basisSet: {
      workoutId: set.ref.workoutId, exerciseIndex: set.ref.exerciseIndex, setIndex: set.ref.setIndex,
      date: isoDay(est.basis.session.day), weightKg: set.weightKg, distanceMeters: set.distanceMeters,
      durationSeconds: set.durationSeconds,
    },
    sessionScores: est.sessions.map((z) => round4(z.score)),
    sessionsUsed: est.sessions.length,
    lastTrained: isoDay(est.lastTrainedDay),
    gapDays: est.gapDays,
    gapDiscount: round6(est.d),
    heaviestRecentKg: est.heaviestRecent === null ? null : round4(est.heaviestRecent),
    setAside: est.setAside.map(setOut),
    possibleTypos: est.disputed.map(setOut),
    flags: own.flags,
  };
  // The rounding loss is the rounded load's, before an injury step, whose own cut `margins` lists.
  const S = C === null ? null : cToKg(rounded, unit, R);
  const systemAt = (cValue) => cToKg(cValue, unit, R);
  return {
    ...base,
    status: 'ok',
    strength,
    start: {
      weightKg: routineC === null ? null : cToKg(routineC, unit, R),
      ...extra,
      display: { value: C === null ? null : fromC(C), unit, field, routineValue: routineC === null ? null : fromC(routineC) },
      target: null,
      rawDisplay: round4(toUnit(est.value)),
      targetDisplay: round4(toUnit(T)),
      lossPct: S === null ? null : round2(((T - S) / T) * 100),
      margins: withInjuryMargin(marginsOf(mCal, null), injury, rounded, systemAt),
      expectedReps: null,
      fit: null,
      nextUp: null,
      experienceUsed: ctx.experience.level,
      experienceNote: ctx.experience.note,
      confidence: TIER_NAMES[tier],
      confidenceReasons: reasons,
      flags: uniqueSorted(flags),
      noteInstruction: C === null
        ? { kind: 'find_working_weight', reps: null, rir: null }
        : { kind: 'calibrate', upIfRepsAbove: null, downIfRepsBelow: null, rir: null, step: stepAt(grid, C), unit },
      hint,
      reach: null,
    },
  };
}

// [STR 2.13] nominal loads: the newest session's easiest working value, carried forward unchanged.
function nominalResult(base, rx, kind, info, ctx, R) {
  const own = ownEstimate(rx.templateId, { path: 'capacity' }, ctx, R);
  const maxLoad = R.get('startingLoad.limits').maxPlausibleLoadKg;
  const unitInfo = unitFor(rx.templateId, kind, ctx, R);
  const field = fieldOf(kind);
  const usable = (s) => s.weightKg !== null && s.weightKg <= maxLoad && (kind.loadKind === 'external' ? s.weightKg > 0 : s.weightKg >= 0);
  const sessions = [...own.collected.sessions].sort((a, b) => b.day - a.day || b.startMs - a.startMs || compareText(a.workoutId, b.workoutId));
  const newest = sessions.find((z) => z.sets.some(usable)) ?? null;
  if (newest === null) return noEstimate(base, 'nominal', own, info, ctx, { unit: unitInfo.unit, field }, unitInfo.flags);
  const sets = newest.sets.filter(usable);
  const pick = sets.reduce((a, b) => {
    if (kind.loadKind === 'assistance') return b.weightKg > a.weightKg ? b : a;
    return b.weightKg < a.weightKg ? b : a;
  });
  const { unit } = unitInfo;
  const shown = hevyShows(pick.weightKg, unit, R);
  const lastTrainedDay = own.collected.lastTrainedDay ?? newest.day;
  const gapDays = ctx.asOfDay - lastTrainedDay;
  const freshDays = [...R.get('startingLoad.gapKnots')].sort((a, b) => a[0] - b[0])[0][0];
  const carried = gapDays <= freshDays;
  const { tier, reasons } = nominalConfidence(own.est);
  const strength = {
    kind: 'nominal',
    source: 'own_history',
    value: shown,
    valueKg: pick.weightKg,
    display: { unit, value: shown },
    basisSet: {
      workoutId: pick.ref.workoutId, exerciseIndex: pick.ref.exerciseIndex, setIndex: pick.ref.setIndex,
      date: isoDay(newest.day), weightKg: pick.weightKg, reps: pick.reps, rpe: pick.rpe, rir: null, rirSource: null,
    },
    lastTrained: isoDay(lastTrainedDay),
    gapDays,
    ...typoLists(own.est),
    flags: own.flags,
  };
  return {
    ...base,
    status: 'ok',
    strength,
    start: {
      weightKg: carried ? pick.weightKg : null,
      display: { value: carried ? shown : null, unit, field, routineValue: carried ? shown : null },
      target: { anchorReps: info.start, rir: info.rirT },
      rawDisplay: null,
      targetDisplay: null,
      lossPct: null,
      margins: [],
      expectedReps: null,
      fit: null,
      nextUp: null,
      experienceUsed: ctx.experience.level,
      experienceNote: ctx.experience.note,
      confidence: TIER_NAMES[tier],
      confidenceReasons: reasons,
      flags: uniqueSorted(unitInfo.flags),
      noteInstruction: carried ? calibrateInstruction(info, null, unit) : findInstruction(info),
      hint: carried ? null : { kind: 'last_logged', value: shown, unit, field },
      reach: null,
    },
  };
}

// [STR 2.8, 2.13]: step G on the reps of the nominal sessions, capped at medium; low when there is no estimate (stale
// history, every set set aside), its flags giving the reason.
function nominalConfidence(est) {
  if (est.status !== 'ok') return { tier: LOW, reasons: [...est.flags] };
  const tier = Math.min(MEDIUM, est.tier);
  return { tier, reasons: tier < est.tier ? [...est.confidenceReasons, 'nominal_load'] : [...est.confidenceReasons] };
}

// No usable estimate [STR 2.3, 2.9]: needs_input when own sets, a source or a reported lift exist but lack body weight
// or the dumbbell convention (`blocked` holds what the rejected sources and lifts lacked), else no_history.
function noEstimate(base, kindName, own, info, ctx, display, unitFlags, blocked = new Set()) {
  const needs = uniqueSorted([...(lacksInput(own) ? own.collected.needs : []), ...blocked]);
  const weekOne = weekOneWithoutEstimate(kindName, info);
  const strength = emptyStrength(kindName, own, ctx);
  const start = emptyStart(info, ctx, display, weekOne, unitFlags);
  if (needs.length > 0) return { ...base, status: 'needs_input', needs: needs[0], fallback: weekOne, strength, start };
  return { ...base, status: 'no_history', strength, start };
}

// [STR K3] for a start without an estimate (no history, an unanswered question, no load model). A path with a weight
// leaves it empty, so the lifter finds it: `find_working_weight` at the range's middle. The capacity path (`reps_only`)
// has no weight to find and its note never says to find one (10.1), so it gets no instruction (review finding
// p5-returning P5L-02: "find your working weight" on a body-weight back extension, in the build explanation and the
// preview but not in the note). Nor does it get a rep calibration: this module sees only the prescribed range, while a
// body-weight double track shows its reps up to the rep cap ([lo, cap], [PRO 2.2]), so "set 1 over 15 -> ask for a
// harder variation" would contradict a DO line of 12-30; the track's own rules move it either way (reps up to the cap,
// then a harder variation; reps below the range, an easier one).
function weekOneWithoutEstimate(pathName, info) {
  return pathName === 'capacity' ? null : findInstruction(info);
}

function emptyStrength(kindName, own, ctx) {
  const last = own.collected.lastTrainedDay;
  return {
    kind: kindName,
    source: null,
    lastTrained: last === null ? null : isoDay(last),
    gapDays: last === null ? null : ctx.asOfDay - last,
    ...typoLists(own.est),
    flags: own.flags,
  };
}

function emptyStart(info, ctx, display, noteInstruction, flags) {
  return {
    weightKg: null,
    display: display === null ? null : { value: null, unit: display.unit, field: display.field, routineValue: null },
    target: info.start === null ? null : { anchorReps: info.start, rir: info.rirT },
    rawDisplay: null,
    targetDisplay: null,
    lossPct: null,
    margins: [],
    expectedReps: null,
    fit: null,
    nextUp: null,
    experienceUsed: ctx.experience.level,
    experienceNote: ctx.experience.note,
    confidence: null,
    confidenceReasons: [],
    flags: uniqueSorted(flags),
    noteInstruction,
    hint: null,
    reach: null,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Step I to K helpers

function targetInfo(rx, R) {
  const weekOne = R.get('startingLoad.weekOne');
  let rirMax = weekOne.defaultTargetRir;
  if (rx.rir !== null && rx.rir.max !== null) rirMax = rx.rir.max;
  else if (rx.rpe !== null && rx.rpe.min !== null) rirMax = RPE_TOP - rx.rpe.min;
  const rirT = Math.max(weekOne.minRir, rirMax);
  const start = rx.range === null ? null : rx.range.start;
  const end = rx.range === null ? null : rx.range.end;
  return { start, end, rirT, mid: rx.range === null ? null : Math.floor((start + end) / 2) };
}

function calibrationMargin(ctx, R) {
  const margins = R.get('startingLoad.margins');
  return CAUTIOUS_LEVELS.has(ctx.experience.level) ? margins.calibrationCautious : margins.calibration;
}

function marginsOf(mCal, c) {
  const out = [{ kind: 'calibration', pct: round2(mCal * 100) }];
  if (c !== null && c.marginKind !== null) out.push({ kind: c.marginKind, pct: round2(c.margin * 100) });
  return out;
}

// R-06-103 (BRIEF §6 "lower the loads"): an exercise that loads a reported region (`injuryStress` 1 or more, whatever
// the severity) starts one step of its grid below the rounded load C: a lighter load or added load, or more
// assistance. Applied after rounding, so the start always lies below the one the same prescription gets without the
// reported region (on top of the slot's extra RIR at stress `effort.injuryExtraRir.atStress`, which the prescription
// already carries). At the lightest load the grid gives (its lowest load, no added load, the most assistance) no step
// is left: the start stays and the flag says so.
function injuryStep(C, kind, grid) {
  if (C === null || grid === null || kind.row.injuryStress < 1) return { C, flag: null };
  const next = kind.loadKind === 'assistance' ? aboveG(grid, C) : belowG(grid, C);
  return next === null ? { C, flag: INJURY_AT_LIGHTEST } : { C: next, flag: LOWERED_FOR_INJURY };
}

// The injury step's cut as a margin of kind `injury`: the percent of the rounded load's system load it takes off.
function withInjuryMargin(margins, injury, rounded, systemAt) {
  if (injury.flag !== LOWERED_FOR_INJURY) return margins;
  const before = systemAt(rounded);
  const pct = before > 0 ? round2(((before - systemAt(injury.C)) / before) * 100) : null;
  return [...margins, { kind: 'injury', pct }];
}

function expectedRepsAt(e1rm, S, rirT, divisor) {
  if (!(S > 0)) return null;
  return Math.max(0, Math.floor(divisor * (e1rm / S - 1) - rirT + EPSILON));
}

function fitOf(expectedReps, info, weekOne) {
  if (expectedReps === null) return null;
  if (expectedReps < info.start) return 'below_range';
  if (expectedReps > info.end + weekOne.fitAboveMarginReps) return 'above_range';
  return 'in_range';
}

function findInstruction(info) {
  return { kind: 'find_working_weight', reps: info.mid, rir: info.rirT };
}

function calibrateInstruction(info, step, unit) {
  return { kind: 'calibrate', upIfRepsAbove: info.end, downIfRepsBelow: info.start, rir: info.rirT, step, unit };
}

// [STR J2]: the equipment answer's unit (for an added load without an answer of its own, the answer of the class its
// kit holds), a unit the user confirmed for the exercise, the history's vote, the account's.
function unitFor(t, kind, ctx, R) {
  const kitClass = kind.loadClass === ADDED_LOAD_CLASS ? KIT_ANSWER_CLASS.get(kind.row.addedLoadKit) : undefined;
  const answer = ownValue(ctx.equipment, kind.loadClass) ?? (kitClass === undefined ? undefined : ownValue(ctx.equipment, kitClass));
  const answerUnit = isObject(answer) && (answer.unit === KG || answer.unit === LB) ? answer.unit : null;
  const historyUnit = voteUnit(loggedWeights(ctx.workouts, templatesOf(t, ctx), ctx.asOfDay, ctx), R);
  const unit = answerUnit ?? confirmedUnit(t, ctx) ?? historyUnit ?? ctx.accountUnit;
  const flags = [];
  if (unit !== ctx.accountUnit) flags.push('unit_differs_from_account');
  if (historyUnit !== null && historyUnit !== unit) flags.push('unit_differs_from_history');
  return { unit, historyUnit, flags };
}

// [STR J3]: the grid of the exercise's load class in its unit; an added load follows the entry's kit (DESIGN.md 4.7).
function gridOf(kind, unit, ctx, R) {
  if (kind.loadClass === NO_LOAD_CLASS) return null;
  if (kind.loadClass === ADDED_LOAD_CLASS && kind.row.addedLoadKit !== null) return gridFor(kind.loadClass, unit, ctx.equipment, R, kind.row.addedLoadKit);
  return gridFor(kind.loadClass, unit, ctx.equipment, R);
}

function fieldOf(kind) {
  if (kind.loadKind === 'added') return 'added';
  if (kind.loadKind === 'assistance') return 'assistance';
  return kind.row.implements === 2 ? 'per_dumbbell' : 'load';
}

function unitConverter(unit, R) {
  const lbPerKg = R.get('startingLoad.lbPerKg');
  return (kg) => (unit === LB ? kg * lbPerKg : kg);
}

function lowestC(grid) {
  return grid.kind === 'list' ? grid.loads[0] : grid.base;
}

// [STR J4]: whether a target of `xC` (whole hundredths of the unit) lies past a bounded grid's highest load by at
// least the grid's last step, so that the highest load, not the target rounded down, is the start: the grid
// continued by its last step would hold a heavier load at or below the target (a list of one load: any target above
// it). A target past the highest load by less rounds down to it on any grid, so it is no flag. A linear grid without
// `max` has no highest load. Review finding P4-01: 80 lb rows on dumbbells that stop at 50 lb.
function beyondHighest(grid, xC) {
  let top;
  let step;
  if (grid.kind === 'list') {
    const n = grid.loads.length;
    top = grid.loads[n - 1];
    step = n > 1 ? top - grid.loads[n - 2] : 0;
  } else {
    if (grid.max === null || grid.max === undefined) return false;
    top = grid.max;
    step = grid.step;
  }
  return step > 0 ? xC >= top + step - EPSILON_C : xC > top + EPSILON_C;
}

// A start held at the grid's highest load (ABOVE_MAXIMUM) is set by the equipment's limit, not by the estimate, so
// the estimate's confidence does not carry over to it: low, with that reason (review finding P4-01). The week-one
// instruction then calibrates (K3), and progression skips its typo check on a low-confidence track's first exposure,
// so a heavier load the lifter turns out to have is taken as logged.
function cappedConfidence(tier, reasons, capped) {
  if (!capped || tier === LOW) return { tier, reasons: [...reasons] };
  return { tier: LOW, reasons: [...reasons, ABOVE_MAXIMUM] };
}

// [STR K3] `step`: the grid step at the rounded value, in the display unit.
function stepAt(grid, C) {
  if (grid === null || C === null) return null;
  if (grid.kind === 'linear') return fromC(grid.step);
  const next = aboveG(grid, C);
  if (next !== null) return fromC(next - C);
  const previous = belowG(grid, C);
  return previous === null ? null : fromC(C - previous);
}

function setOut(s) {
  return {
    workoutId: s.ref.workoutId,
    exerciseIndex: s.ref.exerciseIndex,
    setIndex: s.ref.setIndex,
    date: isoDay(s.day),
    weightKg: s.weightKg,
    reps: s.reps,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Small helpers

function uniqueSorted(list) {
  return [...new Set(list)].sort();
}

function round2(x) {
  return roundTo(x, 100);
}

function round4(x) {
  return roundTo(x, 10_000);
}

function round6(x) {
  return roundTo(x, 1_000_000);
}

function roundTo(x, scale) {
  if (typeof x !== 'number' || !Number.isFinite(x)) return null;
  const r = Math.round(x * scale) / scale;
  return r === 0 ? 0 : r;
}

function strings(list) {
  return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
}

function refsOf(list) {
  return (Array.isArray(list) ? list : []).filter(isObject);
}

function ownValue(object, key) {
  return isObject(object) && typeof key === 'string' && Object.hasOwn(object, key) ? object[key] : undefined;
}

function positiveOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function compareText(a, b) {
  const x = a ?? '';
  const y = b ?? '';
  return x < y ? -1 : x > y ? 1 : 0;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
