import { fail } from '../util/errors.mjs';
import { day } from '../util/time.mjs';

/**
 * Steps D to G of strength-and-starting-load.md: the best set of a session, the window, the typo guard, the lower
 * median, the gap discount and the confidence. Pure: `asOf` is the only clock.
 */

/** @typedef {import('../rules/load.mjs').Rules} Rules */

/**
 * One usable working set of a session, scored by `engine/load/history.mjs` (steps A to C).
 * @typedef {object} ScoredSet
 * @property {{workoutId: string | null, exerciseIndex: number, setIndex: number}} ref the set as the user can name it
 *   in `overrides.excludeSets` and `keepSets`
 * @property {string} key `refKey(ref)`
 * @property {number} order position within the session (exercise order, then set order)
 * @property {number} day UTC day number of the session
 * @property {number} score load: `S x (1 + (reps + RIR) / epleyDivisor)`; capacity: `reps + RIR`; hold: seconds;
 *   carry: `S`
 * @property {number | null} S system load per implement in kg (load and carry paths), else null
 * @property {number | null} reps
 * @property {number | null} seconds hold length (hold path)
 * @property {number | null} weightKg the logged `weight_kg`
 * @property {number | null} distanceMeters
 * @property {number | null} durationSeconds
 * @property {number | null} rpe
 * @property {number | null} rir
 * @property {string | null} rirSource `failure`, `rpe`, `before_dropset`, `reps_held`, `reps_fell` or `assumed`
 * @property {boolean} evidence effort evidence [STR 2.4]
 */

/**
 * One workout's usable sets of one template and its aliases [STR 2.2 A2].
 * @typedef {object} Session
 * @property {string | null} workoutId
 * @property {number} day UTC day number of the workout's start
 * @property {number} startMs
 * @property {ScoredSet[]} sets
 */

/**
 * @typedef {object} EstimateContext
 * @property {string} asOf `YYYY-MM-DD`, the only clock
 * @property {'load' | 'capacity' | 'hold' | 'carry'} [path] default `load`; only load paths prefer sets of at most
 *   `reliableRepsMax` reps and leave high-rep sessions out of the median
 * @property {number | null} [lastTrainedDay] [STR 2.2 A5]; default the newest session's day
 * @property {boolean} [patternTrainedRecently]
 * @property {boolean} [olderAdult] `isOlderAdult(profile.population, R)`
 * @property {Iterable<string | {workoutId: string, exerciseIndex: number, setIndex: number}>} [keepSets]
 *   `overrides.keepSets`: sets the guard never sets aside; a session holding one is never set aside as a slip, and
 *   settles a two-session dispute in its favour
 */

/**
 * The result of steps E to G (`status: "no_history"` carries only `flags`, `gapDays` and `lastTrainedDay`).
 * @typedef {object} Estimate
 * @property {'ok' | 'no_history'} status
 * @property {'load' | 'capacity' | 'hold' | 'carry'} path
 * @property {string[]} flags sorted: `stale_history`, `possible_typo`, `all_sets_set_aside`
 * @property {number | null} valueAtLast the lower median at the last session (e1RM in kg, capacity in reps, hold in
 *   seconds, carry load in kg)
 * @property {number | null} value `valueAtLast` after the gap discount (capacity: `(D + c)(1 - d) - D`)
 * @property {number | null} d the gap discount
 * @property {number | null} gapDays
 * @property {number | null} lastTrainedDay
 * @property {{session: object, set: ScoredSet} | null} basis the best set of the most recent session with the median
 *   score
 * @property {number | null} heaviestRecent the largest S in the window (load and carry paths)
 * @property {{workoutId: string | null, day: number, score: number, heaviest: number | null, evidence: boolean,
 *   highRep: boolean, basis: ScoredSet}[]} sessions the window after the guard, newest first
 * @property {number} windowSessions sessions in the window before the guard
 * @property {ScoredSet[]} setAside sets the guard set aside, newest session first
 * @property {ScoredSet[]} disputed two reference sessions that disagree by more than `typoRatio` (both kept): the sets
 *   each would lose if the other were the real one (its best set among them), newest session first
 * @property {number} tier confidence level: 2 high, 1 medium, 0 low (before source caps)
 * @property {string[]} confidenceReasons each drop of step G, in the order of [STR 2.8]
 */

const LOAD = 'load';
const PATHS = new Set(['load', 'capacity', 'hold', 'carry']);
const TIE = 1e-9;
const HIGH_TIER = 2;
// [STR 2.8]: "a break over 3 weeks (two levels over 6 months)", engineering thresholds of the design, not rules keys.
const GAP_ONE_LEVEL_AFTER_DAYS = 21;
const GAP_TWO_LEVELS_AFTER_DAYS = 182;
const AGE_RANGE_OLDER = '65_plus';
const AGE_RANGE_FLOOR = 65;

/**
 * The gap discount [STR 2.7]: piecewise linear through `startingLoad.gapKnots` (0 up to the first knot, flat after the
 * last), times `patternActive.factor` when the movement pattern was trained recently, times `olderAdult.factor` for
 * an older adult, capped at `maxGapDiscount`. Shared with re-entry [PRO 2.15].
 * @param {number} gapDays whole days since the exercise was last trained
 * @param {boolean} patternTrainedRecently an exercise of the same movement pattern trained within
 *   `startingLoad.patternActive.days` of the date
 * @param {boolean} olderAdult `isOlderAdult(profile.population, R)`
 * @param {Rules} R
 * @returns {number | null} a fraction from 0 to `maxGapDiscount`; null above `staleAfterDays` (older history counts as
 *   none)
 * @throws {RangeError} when `gapDays` is not a finite number
 */
export function gapDiscount(gapDays, patternTrainedRecently, olderAdult, R) {
  if (typeof gapDays !== 'number' || !Number.isFinite(gapDays)) {
    throw new RangeError(`gapDiscount: gapDays must be a finite number, not ${gapDays}`);
  }
  if (gapDays > R.get('startingLoad.staleAfterDays')) return null;
  let d = knotValue(gapDays, R.get('startingLoad.gapKnots'));
  if (patternTrainedRecently === true) d *= R.get('startingLoad.patternActive').factor;
  if (olderAdult === true) d *= R.get('startingLoad.olderAdult').factor;
  const capped = Math.min(d, R.get('startingLoad.maxGapDiscount'));
  return capped === 0 ? 0 : capped;
}

/**
 * Whether the loading rules treat the user as an older adult (DESIGN.md 4.6): `ageYears` at least
 * `startingLoad.olderAdult.age`; with `ageYears` null, the range `65_plus` while that age is at most 65.
 * @param {{ageRange?: string | null, ageYears?: number | null} | null | undefined} population
 * @param {Rules} R
 * @returns {boolean}
 */
export function isOlderAdult(population, R) {
  const age = R.get('startingLoad.olderAdult').age;
  const years = population?.ageYears;
  if (typeof years === 'number' && Number.isFinite(years)) return years >= age;
  return population?.ageRange === AGE_RANGE_OLDER && age <= AGE_RANGE_FLOOR;
}

/**
 * The lower median: sort ascending and take index `floor((n - 1) / 2)` (the middle of three, the lower of two).
 * @param {number[]} values
 * @returns {number | null} null for an empty list
 */
export function lowerMedian(values) {
  if (values.length === 0) return null;
  return [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];
}

/**
 * Steps E to G [STR 2.6 to 2.8] over scored sessions: the window of the newest `startingLoad.window.sessions` within
 * `window.days` of the newest session; the cross-session typo guard against the `typoReference` sessions; the lower
 * median of the session scores, leaving out high-rep sessions on load paths while another session exists (not for two
 * sessions that disagree, where the lower one is used); the gap discount; the confidence level.
 *
 * The guard compares every window session with one reference level, the lower median of the raw bests of all
 * `typoReference` sessions (the window's included): from three reference sessions on, one low or high session cannot
 * drag it, a majority decides, and a tie goes to the lower level. A set scoring above `typoRatio` x the level is set
 * aside (upward), and a session without a kept set whose raw best lies below the level / `typoRatio` is set aside
 * whole (downward). Two reference sessions that disagree by more than `typoRatio` with no set of either in `keepSets`:
 * neither is set aside, the lower one is used (even when one of them lies outside the window), confidence is low, and
 * `disputed` lists, for each of the two, the sets that would be set aside if the other were the real one (all sets of
 * the lower session; the sets of the higher one above `typoRatio` x the lower raw best). The user settles it by
 * keeping a set of the real session (`keepSets`), whose raw best then serves as the level, or by excluding every
 * listed set of the wrong one (`excludeSets`). A single reference session: the within-session guard. Sets in
 * `keepSets` are never set aside.
 * @param {Session[]} sessions in any order
 * @param {EstimateContext} ctx
 * @param {Rules} R
 * @returns {Estimate}
 * @throws {import('../util/errors.mjs').EngineError} ASOF_MISSING when `ctx.asOf` is missing or not a date
 */
export function estimateStrength(sessions, ctx, R) {
  const asOfDay = asOfDayOf(ctx?.asOf);
  const path = PATHS.has(ctx?.path) ? ctx.path : LOAD;
  const p = params(R);
  const list = (Array.isArray(sessions) ? sessions : []).filter((z) => Array.isArray(z?.sets) && z.sets.length > 0);
  if (list.length === 0) return emptyEstimate(path, [], null, ctx?.lastTrainedDay ?? null);
  const raw = list.map((z) => best(z, () => true, path, p)).sort(newestFirst);
  const lastTrainedDay = Number.isFinite(ctx?.lastTrainedDay) ? ctx.lastTrainedDay : raw[0].day;
  const gapDays = asOfDay - lastTrainedDay;
  const d = gapDiscount(gapDays, ctx?.patternTrainedRecently === true, ctx?.olderAdult === true, R);
  if (d === null) return emptyEstimate(path, ['stale_history'], gapDays, lastTrainedDay);

  const newest = raw[0].day;
  const W0 = raw.filter((z) => newest - z.day <= p.windowDays).slice(0, p.windowSessions);
  const Ref = raw.filter((z) => newest - z.day <= p.referenceDays).slice(0, p.referenceSessions);
  const kept = keepSetOf(ctx?.keepSets);
  const isKept = (s) => kept.has(s.key);
  const confirmed = (z) => z.sets.some(isKept);
  const split = Ref.length === 2
    && Math.max(Ref[0].score, Ref[1].score) > p.typoRatio * Math.min(Ref[0].score, Ref[1].score);
  const settledBy = split ? Ref.filter(confirmed) : [];
  const ambiguous = split && settledBy.length === 0;

  const setAside = [];
  let W;
  if (ambiguous) {
    W = [...Ref];
  } else {
    const level = settledBy.length === 1 ? settledBy[0].score : lowerMedian(Ref.map((o) => o.score));
    W = [];
    for (const z of W0) {
      const guarded = Ref.length === 1 ? withinSession(z, isKept, path, p) : againstLevel(z, level, isKept, confirmed(z), path, p);
      setAside.push(...guarded.setAside);
      if (guarded.session !== null) W.push(guarded.session);
    }
  }
  if (W.length === 0) {
    const out = emptyEstimate(path, ['all_sets_set_aside', 'possible_typo'], gapDays, lastTrainedDay);
    return { ...out, setAside, windowSessions: W0.length };
  }

  const reliable = path === LOAD && !ambiguous ? W.filter((z) => !z.highRep) : W;
  const M = reliable.length > 0 ? reliable : W;
  const median = lowerMedian(M.map((z) => z.score));
  const basisSession = M.find((z) => Math.abs(z.score - median) < TIE) ?? M[0];
  const heaviest = W.map((z) => z.heaviest).filter((h) => h !== null);
  const value = path === 'capacity' ? (p.divisor + median) * (1 - d) - p.divisor : median * (1 - d);

  const reasons = [];
  if (W.length === 1) reasons.push('one_session');
  if (path === LOAD && basisSession.basis.reps > p.reliableRepsMax) reasons.push('high_rep_basis');
  if (!W.some((z) => z.evidence)) reasons.push('no_effort_evidence');
  if (setAside.length > 0 || W.length < W0.length) reasons.push('possible_typo');
  let drops = reasons.length;
  if (gapDays > GAP_TWO_LEVELS_AFTER_DAYS) {
    reasons.push('gap_over_6_months');
    drops += 2;
  } else if (gapDays > GAP_ONE_LEVEL_AFTER_DAYS) {
    reasons.push('gap_over_3_weeks');
    drops += 1;
  }
  if (ambiguous) {
    reasons.push('sessions_disagree');
    drops += 2;
  }

  const flags = setAside.length > 0 || ambiguous || W.length < W0.length ? ['possible_typo'] : [];
  return {
    status: 'ok',
    path,
    flags,
    valueAtLast: median,
    value,
    d,
    gapDays,
    lastTrainedDay,
    basis: { session: basisSession, set: basisSession.basis },
    heaviestRecent: heaviest.length > 0 ? Math.max(...heaviest) : null,
    sessions: W,
    windowSessions: W0.length,
    setAside,
    disputed: ambiguous ? disputedSets(Ref, p) : [],
    tier: Math.max(0, HIGH_TIER - drops),
    confidenceReasons: reasons,
  };
}

// [STR 2.6 E2] against the reference level: downward, the whole session when it holds no kept set and its raw best lies
// below level / typoRatio; upward, each set that is not kept and scores above typoRatio x level.
function againstLevel(z, level, isKept, confirmed, path, p) {
  if (!confirmed && z.score < level / p.typoRatio) return { session: null, setAside: [...z.sets].sort(byOrder) };
  const keep = (s) => isKept(s) || s.score <= p.typoRatio * level;
  return { session: best(z, keep, path, p), setAside: z.sets.filter((s) => !keep(s)).sort(byOrder) };
}

// [STR 2.6 E2] a single reference session: its top set while at least two sets remain and it scores above typoRatio x
// the next-best set.
function withinSession(z, isKept, path, p) {
  const order = [...z.sets].sort(byScoreThenOrder);
  const out = new Set();
  while (order.length >= 2 && !isKept(order[0]) && order[0].score > p.typoRatio * order[1].score) out.add(order.shift());
  const keep = (s) => !out.has(s);
  return { session: best(z, keep, path, p), setAside: z.sets.filter((s) => out.has(s)).sort(byOrder) };
}

// Two reference sessions in dispute, newest first: the sets each would lose if the other were the real one.
function disputedSets(pair, p) {
  const lower = pair.reduce((a, b) => (b.score < a.score ? b : a));
  const limit = p.typoRatio * lower.score;
  return pair.flatMap((z) => (z === lower ? z.sets : z.sets.filter((s) => s.score > limit)).slice().sort(byOrder));
}

// [STR 2.5]: the highest-scoring set (load paths: of at most reliableRepsMax reps when there is one), ties to the
// earlier set; heaviest is the largest S, evidence any set's effort evidence.
function best(z, keep, path, p) {
  const sets = z.sets.filter(keep).sort(byScoreThenOrder);
  if (sets.length === 0) return null;
  const pick = path === LOAD ? (sets.find((s) => s.reps !== null && s.reps <= p.reliableRepsMax) ?? sets[0]) : sets[0];
  const loads = sets.map((s) => s.S).filter((s) => typeof s === 'number');
  return {
    workoutId: z.workoutId ?? null,
    day: z.day,
    startMs: z.startMs,
    sets,
    score: pick.score,
    basis: pick,
    heaviest: loads.length > 0 ? Math.max(...loads) : null,
    evidence: sets.some((s) => s.evidence === true),
    highRep: path === LOAD && pick.reps !== null && pick.reps > p.reliableRepsMax,
  };
}

function emptyEstimate(path, flags, gapDays, lastTrainedDay) {
  return {
    status: 'no_history',
    path,
    flags: [...flags].sort(),
    valueAtLast: null,
    value: null,
    d: null,
    gapDays,
    lastTrainedDay,
    basis: null,
    heaviestRecent: null,
    sessions: [],
    windowSessions: 0,
    setAside: [],
    disputed: [],
    tier: 0,
    confidenceReasons: [],
  };
}

function knotValue(x, knots) {
  const points = [...knots].sort((a, b) => a[0] - b[0]);
  if (x <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i += 1) {
    const [x1, y1] = points[i];
    if (x <= x1) {
      const [x0, y0] = points[i - 1];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return points[points.length - 1][1];
}

function params(R) {
  const window = R.get('startingLoad.window');
  const reference = R.get('startingLoad.typoReference');
  return {
    divisor: R.get('strengthModel.epleyDivisor'),
    reliableRepsMax: R.get('startingLoad.reliableRepsMax'),
    windowDays: window.days,
    windowSessions: window.sessions,
    referenceDays: reference.days,
    referenceSessions: reference.sessions,
    typoRatio: R.get('startingLoad.typoRatio'),
  };
}

function keepSetOf(keepSets) {
  const out = new Set();
  if (keepSets === null || keepSets === undefined) return out;
  for (const item of keepSets) {
    if (typeof item === 'string') out.add(item);
    else if (item !== null && typeof item === 'object') out.add(refKey(item));
  }
  return out;
}

/**
 * The key of a set reference `{workoutId, exerciseIndex, setIndex}` in `overrides.excludeSets` and `keepSets`.
 * @param {{workoutId: any, exerciseIndex: any, setIndex: any}} ref
 * @returns {string}
 */
export function refKey(ref) {
  return JSON.stringify([ref?.workoutId ?? null, ref?.exerciseIndex ?? null, ref?.setIndex ?? null]);
}

function asOfDayOf(asOf) {
  const n = typeof asOf === 'string' ? day(asOf) : NaN;
  if (!Number.isFinite(n)) fail('ASOF_MISSING', 'The strength estimate needs asOf, the date it is made for (YYYY-MM-DD); there is no hidden clock.');
  return n;
}

function newestFirst(a, b) {
  return b.day - a.day || b.startMs - a.startMs || compareIds(a.workoutId, b.workoutId);
}

function compareIds(a, b) {
  const x = a ?? '';
  const y = b ?? '';
  return x < y ? -1 : x > y ? 1 : 0;
}

function byScoreThenOrder(a, b) {
  return b.score - a.score || a.order - b.order;
}

function byOrder(a, b) {
  return a.order - b.order;
}
