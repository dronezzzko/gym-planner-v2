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
 *   settles a two-session dispute: the session holding it is the level the window is compared with
 * @property {boolean} [weighted] a `bodyweight_weighted` template: the guard also compares the typed added loads
 *   (`weightKg`, null read as 0) [STR 2.6 E2]
 * @property {number | null} [plausibleMaxKg] the heaviest load per implement a set of the template's load class can
 *   plausibly carry (R-07-097, R-07-098): a set whose system load per implement `S` (on a weighted template its typed
 *   added load) lies above it is set aside as a possible typo before anything else, unless it is in `keepSets`; null or
 *   absent: no such bound
 * @property {{day: number, score: number}[]} [references] the template's closely related lifts on its own scale
 *   (R-07-097, R-07-098; `startingLoads` gives its proxies' guarded sessions times their ratio): a window session that
 *   has no other reference session of its own is also compared with their lower median, each older one brought to its
 *   day by the plain gap curve, upward only; references more than `typoReference.days` from the newest session are
 *   left out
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
 * @property {{workoutId: string | null, day: number, score: number, heaviest: number | null, added: number,
 *   evidence: boolean, highRep: boolean, basis: ScoredSet}[]} sessions the window after the guard, newest first; for two sessions in
 *   dispute, both, the older scored at its value brought to the newer's day
 * @property {number} windowSessions sessions in the window before the guard
 * @property {ScoredSet[]} setAside sets the guard set aside, newest session first
 * @property {ScoredSet[]} disputed the best sets of two reference sessions in dispute (both kept), newest session first
 * @property {number} tier confidence level: 2 high, 1 medium, 0 low (before source caps)
 * @property {string[]} confidenceReasons each drop of step G, in the order of [STR 2.8]
 */

const LOAD = 'load';
const PATHS = new Set(['load', 'capacity', 'hold', 'carry']);
// [STR 2.6 E2]: the paths whose upward test uses `unitSlipRatio`; a unit slip cannot change a capacity or a hold.
const UNIT_SLIP_PATHS = new Set(['load', 'carry']);
const NO_LIMIT = Infinity;
const TIE = 1e-9;
const HIGH_TIER = 2;
// [STR 2.6 E1, 2.8]: the first gap knot's days end the window and start the one-level confidence drop, the third
// knot's days start the two-level drop.
const FREE_GAP_KNOT = 0;
const LONG_GAP_KNOT = 2;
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
 * Steps E to G [STR 2.6 to 2.8] over scored sessions: the window (E1), the typo guard (E2), the lower median of the
 * session scores, leaving out high-rep sessions on load paths while another session exists (E3), the gap discount (F)
 * and the confidence level (G).
 *
 * The window holds the newest `startingLoad.window.sessions` sessions within `window.days` of the newest and ends at
 * the first gap of more than the first gap knot's days between consecutive sessions, so sessions before a break never
 * mix with a return session. The guard compares each window session with the raw bests of the other `typoReference`
 * sessions, each older one first brought to the session's day by the plain gap curve (the `gapKnots` curve without the
 * pattern or age factor; a capacity as `(D + c)(1 - g) - D`). A set scoring above `up` x their lower median is set
 * aside (upward; `up` is `unitSlipRatio` on load and carry scores, `typoRatio` on capacities and holds), and a session
 * without a kept set whose raw best lies below the lower median / `typoRatio` is set aside whole (downward); a lower
 * median at or below 0 (a capacity brought past a long break) sets nothing aside. On a `bodyweight_weighted` template
 * (`ctx.weighted`), whose body-weight share hides a slip in the added load from the score, a set is also set aside when
 * its added load exceeds `up` x the lower median of the heaviest added loads of the other reference sessions that log
 * one above 0 (each older one brought to the session's day by the same curve) and its score exceeds `jumpCap` x the
 * level (E23). Two reference sessions whose values, the older brought to the newer's day, differ by more than `up`, or
 * on such a template whose heaviest added loads (both above 0) differ by more than `up` while their values differ by
 * more than `jumpCap`, with no set of either in `keepSets`: neither is set aside, the lower value is the estimate
 * (also when one of them lies outside the window, high-rep sessions included), `heaviestRecent` stays the window's
 * (E4: a disputed session outside the window never feeds the jump cap), confidence is low, and `disputed` lists both
 * best sets. Keeping a set of the real session (`keepSets`) settles it: that session then serves as the level of every
 * window session, for the score and the added load. A single reference session: the within-session guard, then, when
 * `ctx.references` gives a level, each remaining set scoring above `up` x that level is set aside (upward only: a
 * related lift's ratio is uncertain, and a session set aside for being light would be replaced by a heavier estimate).
 * Before all of this, a set above `ctx.plausibleMaxKg` is set aside (R-07-097, R-07-098: a 1000 kg typo with nothing to
 * compare it with). Sets in `keepSets` are never set aside. The confidence's gap drops start above the first gap knot's
 * days (one level) and above the third knot's (two levels).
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
  const weighted = ctx?.weighted === true;
  const kept = keepSetOf(ctx?.keepSets);
  const isKept = (s) => kept.has(s.key);
  const rawAll = list.map((z) => best(z, () => true, path, p, weighted)).sort(newestFirst);
  const lastTrainedDay = Number.isFinite(ctx?.lastTrainedDay) ? ctx.lastTrainedDay : rawAll[0].day;
  const gapDays = asOfDay - lastTrainedDay;
  const d = gapDiscount(gapDays, ctx?.patternTrainedRecently === true, ctx?.olderAdult === true, R);
  if (d === null) return emptyEstimate(path, ['stale_history'], gapDays, lastTrainedDay);

  // R-07-097, R-07-098: sets above the load class's plausible load are set aside first, so they neither make an
  // estimate nor serve as anyone's reference; a session left without sets drops out.
  const ceiling = typeof ctx?.plausibleMaxKg === 'number' && ctx.plausibleMaxKg > 0 ? ctx.plausibleMaxKg : null;
  const implausible = (s) => ceiling !== null && !isKept(s) && plausibleLoad(s, weighted) > ceiling + TIE;
  const rank = new Map(rawAll.flatMap((z, i) => z.sets.map((s) => [s.key, i])));
  const setAside = rawAll.flatMap((z) => z.sets.filter(implausible).sort(byOrder));
  const raw = setAside.length === 0
    ? rawAll
    : rawAll.map((z) => best(z, (s) => !implausible(s), path, p, weighted)).filter((z) => z !== null);
  if (raw.length === 0) {
    const out = emptyEstimate(path, ['all_sets_set_aside', 'possible_typo'], gapDays, lastTrainedDay);
    return { ...out, setAside };
  }

  const W0 = windowOf(raw, p);
  const Ref = raw.filter((z) => raw[0].day - z.day <= p.referenceDays).slice(0, p.referenceSessions);
  const up = UNIT_SLIP_PATHS.has(path) ? p.unitSlipRatio : p.typoRatio;
  const atDay = (o, dayNumber) => (o.day < dayNumber ? broughtForward(o.score, dayNumber - o.day, path, p) : o.score);
  const addedAt = (o, dayNumber) => (o.day < dayNumber ? broughtForward(o.added, dayNumber - o.day, LOAD, p) : o.added);
  const references = referencesNear(ctx?.references, raw[0].day, p);
  const referenceLevel = (dayNumber) => lowerMedian(references.map((o) => atDay(o, dayNumber)));
  const confirmed = (z) => z.sets.some(isKept);
  const pair = Ref.length === 2 ? [Ref[0].score, atDay(Ref[1], Ref[0].day)] : null;
  const addedPair = weighted && pair !== null && Ref.every((o) => o.added > 0) ? [Ref[0].added, addedAt(Ref[1], Ref[0].day)] : null;
  const split = pair !== null && Math.min(...pair) > 0
    && (spreadAbove(pair, up) || (addedPair !== null && spreadAbove(addedPair, up) && spreadAbove(pair, p.jumpCap)));
  const settledBy = split ? Ref.filter(confirmed) : [];
  const ambiguous = split && settledBy.length === 0;

  let W;
  if (ambiguous) {
    W = Ref.map((z, i) => ({ ...z, score: pair[i] }));
  } else {
    W = [];
    for (const z of W0) {
      const level = settledBy.length === 1
        ? atDay(settledBy[0], z.day)
        : lowerMedian(Ref.filter((o) => o !== z).map((o) => atDay(o, z.day)));
      const addedSources = weighted ? (settledBy.length === 1 ? settledBy : Ref.filter((o) => o !== z)).filter((o) => o.added > 0) : [];
      const addedLevel = lowerMedian(addedSources.map((o) => addedAt(o, z.day)));
      const guard = { up, addedLimit: addedLevel === null ? NO_LIMIT : up * addedLevel, jump: level === null ? null : p.jumpCap * level };
      let guarded;
      if (level === null) {
        const within = withinSession(z, isKept, path, p, weighted);
        const related = againstReferences(within.session, referenceLevel(z.day), up, isKept, path, p, weighted);
        guarded = { session: related.session, setAside: [...within.setAside, ...related.setAside] };
      } else {
        guarded = againstLevel(z, level, guard, isKept, confirmed(z), path, p, weighted);
      }
      setAside.push(...guarded.setAside);
      if (guarded.session !== null) W.push(guarded.session);
    }
  }
  setAside.sort((a, b) => (rank.get(a.key) ?? 0) - (rank.get(b.key) ?? 0) || a.order - b.order);
  if (W.length === 0) {
    const out = emptyEstimate(path, ['all_sets_set_aside', 'possible_typo'], gapDays, lastTrainedDay);
    return { ...out, setAside, windowSessions: W0.length };
  }

  const reliable = path === LOAD && !ambiguous ? W.filter((z) => !z.highRep) : W;
  const M = reliable.length > 0 ? reliable : W;
  const median = lowerMedian(M.map((z) => z.score));
  const basisSession = M.find((z) => Math.abs(z.score - median) < TIE) ?? M[0];
  const windowed = ambiguous ? Ref.filter((z) => W0.includes(z)) : W;
  const heaviest = windowed.map((z) => z.heaviest).filter((h) => h !== null);
  const value = path === 'capacity' ? (p.divisor + median) * (1 - d) - p.divisor : median * (1 - d);

  const reasons = [];
  if (W.length === 1) reasons.push('one_session');
  if (path === LOAD && basisSession.basis.reps > p.reliableRepsMax) reasons.push('high_rep_basis');
  if (!W.some((z) => z.evidence)) reasons.push('no_effort_evidence');
  if (setAside.length > 0 || W.length < W0.length) reasons.push('possible_typo');
  let drops = reasons.length;
  if (gapDays > p.longGapDays) {
    reasons.push('long_gap');
    drops += 2;
  } else if (gapDays > p.freeGapDays) {
    reasons.push('gap');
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
    disputed: ambiguous ? Ref.map((z) => z.basis) : [],
    tier: Math.max(0, HIGH_TIER - drops),
    confidenceReasons: reasons,
  };
}

// [STR 2.6 E1]: newest first, ended by the session count, the window's days or the first break longer than the first
// gap knot's days.
function windowOf(raw, p) {
  const out = [];
  for (const z of raw) {
    if (out.length === p.windowSessions || raw[0].day - z.day > p.windowDays) break;
    if (out.length > 0 && out[out.length - 1].day - z.day > p.freeGapDays) break;
    out.push(z);
  }
  return out;
}

// [STR 2.6 E2]: a raw best brought `days` later by the plain gap curve, without the pattern or age factor.
function broughtForward(score, days, path, p) {
  const g = knotValue(days, p.knots);
  return path === 'capacity' ? (p.divisor + score) * (1 - g) - p.divisor : score * (1 - g);
}

// [STR 2.6 E2] against the reference level: downward, the whole session when it holds no kept set and its raw best lies
// below level / typoRatio; upward, each set that is not kept and scores above up x level, or (a weighted template)
// whose added load is above the added-load limit while it scores above the jump line. A level at or below 0 has
// nothing to compare with.
function againstLevel(z, level, guard, isKept, confirmed, path, p, weighted) {
  if (!(level > 0)) return { session: best(z, () => true, path, p, weighted), setAside: [] };
  if (!confirmed && z.score < level / p.typoRatio) return { session: null, setAside: [...z.sets].sort(byOrder) };
  const keep = (s) => isKept(s) || (s.score <= guard.up * level && (addedOf(s, weighted) <= guard.addedLimit || s.score <= guard.jump));
  return { session: best(z, keep, path, p, weighted), setAside: z.sets.filter((s) => !keep(s)).sort(byOrder) };
}

// [STR 2.6 E2] a single reference session: its top set while at least two sets remain and it scores above typoRatio x
// the next-best set.
function withinSession(z, isKept, path, p, weighted) {
  const order = [...z.sets].sort(byScoreThenOrder);
  const out = new Set();
  while (order.length >= 2 && !isKept(order[0]) && order[0].score > p.typoRatio * order[1].score) out.add(order.shift());
  const keep = (s) => !out.has(s);
  return { session: best(z, keep, path, p, weighted), setAside: z.sets.filter((s) => out.has(s)).sort(byOrder) };
}

// R-07-097, R-07-098: a lone session (no other reference session of its own) against the lower median of the related
// lifts' sessions on its day: each set that is not kept and scores above `up` x that level is set aside. Upward only,
// since a related lift's ratio is uncertain and a session set aside for being light would give way to a heavier
// estimate. No level (no reference, or one at or below 0): nothing is compared.
function againstReferences(session, level, up, isKept, path, p, weighted) {
  if (session === null || level === null || !(level > 0)) return { session, setAside: [] };
  const keep = (s) => isKept(s) || s.score <= up * level;
  return { session: best(session, keep, path, p, weighted), setAside: session.sets.filter((s) => !keep(s)).sort(byOrder) };
}

// The usable related-lift references of `ctx.references`: positive scores on days within `typoReference.days` of the
// template's newest session.
function referencesNear(references, newestDay, p) {
  if (!Array.isArray(references)) return [];
  return references.filter(
    (o) => Number.isFinite(o?.day) && Number.isFinite(o?.score) && o.score > 0 && Math.abs(newestDay - o.day) <= p.referenceDays,
  );
}

// R-07-097, R-07-098: the load a set puts on one implement, compared with the plausible maximum: its system load per
// implement, or on a weighted template its typed added load (the body-weight share is not typed).
function plausibleLoad(s, weighted) {
  if (weighted) return addedOf(s, true);
  return typeof s.S === 'number' ? s.S : 0;
}

// [STR 2.5]: the highest-scoring set (load paths: of at most reliableRepsMax reps when there is one), ties to the
// earlier set; heaviest is the largest S, added the largest added load of a weighted template, evidence any set's
// effort evidence.
function best(z, keep, path, p, weighted) {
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
    added: Math.max(0, ...sets.map((s) => addedOf(s, weighted))),
    evidence: sets.some((s) => s.evidence === true),
    highRep: path === LOAD && pick.reps !== null && pick.reps > p.reliableRepsMax,
  };
}

// [STR 2.6 E2]: the typed added load of a weighted template's set (weight_kg, null as 0); 0 on every other template.
function addedOf(s, weighted) {
  return weighted && typeof s.weightKg === 'number' && s.weightKg > 0 ? s.weightKg : 0;
}

function spreadAbove(values, ratio) {
  return Math.max(...values) > ratio * Math.min(...values);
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
  const knots = [...R.get('startingLoad.gapKnots')].sort((a, b) => a[0] - b[0]);
  return {
    divisor: R.get('strengthModel.epleyDivisor'),
    reliableRepsMax: R.get('startingLoad.reliableRepsMax'),
    windowDays: window.days,
    windowSessions: window.sessions,
    referenceDays: reference.days,
    referenceSessions: reference.sessions,
    typoRatio: R.get('startingLoad.typoRatio'),
    unitSlipRatio: R.get('startingLoad.unitSlipRatio'),
    jumpCap: R.get('startingLoad.jumpCap'),
    knots,
    freeGapDays: knots[FREE_GAP_KNOT][0],
    longGapDays: knots[LONG_GAP_KNOT][0],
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
