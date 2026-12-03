import { EngineError, fail } from '../util/errors.mjs';
import { parseInstant } from '../util/time.mjs';

const MS_PER_MINUTE = 60_000;
const SEC_PER_MINUTE = 60;
const FLOAT_NOISE_DIGITS = 1e9;
const CARRY_PACE_KEY = 'time.carrySecPerMetre';
const ALTERNATING_PACE_KEY = 'time.alternatingSecPerMetre';
const COOLDOWN_KEY = 'time.cooldownSec';

/**
 * A rep, duration or distance range: `{start, end}` (the baseline plan, Hevy's `rep_range`) or `[lo, hi]` (a track's
 * `rx`); a plain number is a fixed value.
 * @typedef {{start: number, end: number} | [number, number] | number} Range
 */

/**
 * One set row of an exercise (generator.md 4.2 `sets`).
 * @typedef {object} TimedSet
 * @property {string} type `warmup`, `normal`, `failure` or `dropset`; every set but a warm-up is a working set
 * @property {Range | null} [repRange]
 * @property {Range | null} [durationSec] duration types
 * @property {Range | null} [distanceM] carries prescribed by distance
 */

/**
 * One exercise as the time model reads it (DESIGN.md 4.10): the baseline-plan exercise of generator.md 4.2 plus the
 * entry's `setup`, `unilateral` and `alternating` (DESIGN.md 6a). Working sets: `workingSets` sets, the first on the
 * base range (`repRange`, else `durationSec`, else `distanceM`) and the others on `backoff.repRange` when a back-off is
 * given; warm-up sets: `warmupSets`. Without `workingSets`, both come from `sets` (warm-ups are the sets typed
 * `warmup`, each other set is timed on its own range, else the base range). Ranges are the slot's base range, never a
 * widened top (DESIGN.md 8.3). Ramp sets the routine note describes instead of writing (`describedWarmupSets`) are
 * timed exactly as written warm-up sets, so the estimate holds the warm-up the lifter is told to do whether or not the
 * routine writes it (BRIEF §6 "estimate each session's duration from warm-up, sets, rest and transitions").
 * @typedef {object} TimedExercise
 * @property {'low' | 'medium' | 'high'} setup the entry's setup class, a key of `time.transitionSec`
 * @property {boolean} [unilateral]
 * @property {boolean} [alternating] absent means false; a walking lunge, never unilateral, whose sets timed by distance
 *   use `time.alternatingSecPerMetre` instead of `time.carrySecPerMetre` (generator.md 2.8)
 * @property {number} [workingSets]
 * @property {number} [warmupSets] ramp sets written into the routine (sets typed `warmup`)
 * @property {number} [describedWarmupSets] absent or null means 0; ramp sets the routine note describes before this
 *   exercise instead of writing them (`profile.warmupSets` false; DESIGN.md 8.5, D-062: as many as the note tells the
 *   lifter, at the places generator.md 2.10 step 3 would write ramp sets, which `layout.mjs` `describedRampSets` gives
 *   every caller). Each is timed at `time.warmupSetSec`, like a written warm-up set, in straight
 *   sets and in a superset group alike, and adds to `warmupSets`, so a caller describes only ramp sets the routine does
 *   not write. They are never sets of the exercise: not in `sets`, never a working set, never in the round rest, a set
 *   count or volume
 * @property {Range | null} [repRange]
 * @property {{repRange: Range} | null} [backoff]
 * @property {Range | null} [durationSec]
 * @property {Range | null} [distanceM]
 * @property {number | null} [restSeconds] rest between the exercise's own sets: the prescribed straight-set rest, or
 *   in a laid-out superset 0 on every member but the one holding the round rest (generator.md 2.10)
 * @property {number | null} [supersetGroup] members of one superset share the value
 * @property {TimedSet[]} [sets]
 */

/**
 * One session as the time model reads it (DESIGN.md 4.10).
 * @typedef {object} TimedSession
 * @property {string} [key]
 * @property {TimedExercise[]} exercises in session order
 * @property {boolean | null} [cooldown] absent, null or false: the routine note prescribes no cool-down; true: it does
 *   (`routine.cooldown`, under the profile's health flag; D-081), and the session counts it once at `time.cooldownSec`,
 *   like the general warm-up, so the estimate holds the cool-down the lifter is told to do. `layout.mjs`
 *   `routineCooldown` gives every caller the reading the routine note takes
 */

/**
 * The session budget of generator.md 2.1 step 5: the cap less its margin, `max(minMinutes, ceil(pct % x cap))`
 * minutes (`time.margin`), in seconds. A session fits when its estimate is at most this (DESIGN.md 8.3).
 * @param {number} capMin the session cap in minutes (`sessionCapMin`, or an accepted `CAP_OVERRIDE` value)
 * @param {import('../rules/load.mjs').Rules} R
 * @returns {number}
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID when the cap is not a positive finite number
 */
export function budgetSec(capMin, R) {
  if (!isFiniteNumber(capMin) || capMin <= 0) {
    invalid(`The session cap must be a positive number of minutes, not ${describe(capMin)}.`);
  }
  const { minMinutes, pct } = R.get('time.margin');
  const marginMin = Math.max(minMinutes, ceilIgnoringFloatNoise((pct * capMin) / 100));
  return (capMin - marginMin) * SEC_PER_MINUTE;
}

/**
 * Snaps a rest to Hevy's rest-picker grid (`rest.grid`; H-APP-8): the nearest grid value at or below the grid's
 * `max`, ties to the lower value, so anything above `max` becomes `max`.
 * @param {number} sec
 * @param {import('../rules/load.mjs').Rules} R
 * @returns {number}
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID when `sec` is not a finite number;
 *   RULES_INVALID when `rest.grid` has no value at or below its `max`, or one there that is not a multiple of 0.5 s
 */
export function snapRest(sec, R) {
  if (!isFiniteNumber(sec)) invalid(`A rest must be a finite number of seconds, not ${describe(sec)}.`);
  return snapOnGrid(sec, restGrid(R));
}

/**
 * The work time of one set at the exercise's base range (generator.md 2.8, DESIGN.md 8.3): `setOverheadSec + secPerRep
 * x mid(reps) x sides`, plus `unilateralSwitchSec` when unilateral; duration sets and carries by duration `mid(seconds)
 * x sides + setOverheadSec`; carries by distance `mid(metres) x pace x sides + setOverheadSec`, the pace being
 * `time.alternatingSecPerMetre` for an alternating exercise and `time.carrySecPerMetre` for every other one. `sides` is
 * 2 for a unilateral exercise, else 1. Every time constant must be a multiple of 0.5 s, so sums are exact in any order
 * (DESIGN.md 4.10).
 * @param {TimedExercise} x
 * @param {import('../rules/load.mjs').Rules} R
 * @returns {number} seconds
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID when the exercise has no rep, duration or distance
 *   range to time, a range is malformed, or `alternating` is not a boolean or is true on a unilateral exercise;
 *   RULES_INVALID (`details.key`) as `snapRest`, when a time constant (`time.*` in seconds, `superset.minRoundRestSec`)
 *   is not a number 0 or more in steps of 0.5, and, for a carry by distance, when its pace (`time.carrySecPerMetre`, or
 *   `time.alternatingSecPerMetre` when alternating; DESIGN.md 6b) is missing or not a number 0 or more in steps of 0.5
 */
export function workSec(x, R) {
  requireObject(x, 'An exercise to time');
  const gait = gaitOf(x);
  const measure = measureOf(x, 'The exercise') ?? firstWorkingMeasure(x);
  if (measure === null) invalid('The exercise has no rep range, duration or distance to time.');
  return setWork(measure, gait, timeParams(R));
}

/**
 * An exercise done as straight sets (generator.md 2.8): `transition(setup) + warmupSetSec x warm-up sets + the work
 * of every working set (each on its own range) + (sets - 1) x rest`, the warm-up sets being the written ones and the
 * described ones (`describedWarmupSets`).
 * @param {TimedExercise} x
 * @param {import('../rules/load.mjs').Rules} R
 * @returns {number} seconds
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID on an unknown setup class, a missing or malformed
 *   set count, range or rest, or an `alternating` that `workSec` refuses; RULES_INVALID as `workSec` and `snapRest`
 */
export function singleSec(x, R) {
  const p = timeParams(R);
  return straightSec(timing(x, p, false), p);
}

/**
 * Two exercises done as a superset (generator.md 2.8). The member with fewer sets goes first (ties: argument order),
 * so the last member's timer covers every round: `transition(a) + transition(b) + warmupSetSec x (warm-ups of both,
 * written and described) + sets(a) x (work(a) + changeoverSec) + sets(b) x work(b) + (sets(b) - 1) x R`, with the
 * round rest `R = snapRest(max(superset.minRoundRestSec, rest(a) - (work(b) + changeoverSec), rest(b) - (work(a) +
 * changeoverSec)))` from the members' prescribed rests. A laid-out pair, whose first member's rest is 0 and whose
 * other member holds the round rest, is timed on that round rest (snapped), so a plan read back from its slots gives
 * the same estimate as the prescription it was laid out from.
 * @param {TimedExercise} a
 * @param {TimedExercise} b
 * @param {import('../rules/load.mjs').Rules} R
 * @returns {{sec: number, roundRestSec: number}}
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID as `singleSec`, and when a member has no rest;
 *   RULES_INVALID as `singleSec`
 */
export function pairSec(a, b, R) {
  return groupSec([a, b], timeParams(R));
}

/**
 * The estimate of a whole session (generator.md 2.8, DESIGN.md 8.3): `time.generalWarmupSec` (the easy minutes of the
 * routine note's warm-up), plus `time.cooldownSec` when the routine note prescribes a cool-down (`session.cooldown`,
 * D-081), plus every exercise without a superset group as straight sets, plus every superset group, each exercise with
 * its ramp sets, written or described. A group of two is timed by `pairSec`; a group of more members by the same model
 * (each member at least its own rest, a changeover after every member but the last); a group of one as straight sets.
 * @param {TimedSession} session
 * @param {import('../rules/load.mjs').Rules} R
 * @returns {number} seconds
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID as `singleSec` and `pairSec`, when the session has
 *   no exercise list, and when its `cooldown` is given but not a boolean; RULES_INVALID as `singleSec`, and for a
 *   session with a cool-down when `time.cooldownSec` is missing or not a number 0 or more in steps of 0.5
 */
export function sessionSec(session, R) {
  requireObject(session, 'A session to time');
  if (!Array.isArray(session.exercises)) invalid('A session to time needs its list of exercises.');
  const p = timeParams(R);
  let sec = p.generalWarmupSec + cooldownOf(session, p);
  const groups = new Map();
  for (const x of session.exercises) {
    const group = x?.supersetGroup ?? null;
    if (group === null) {
      sec += straightSec(timing(x, p, false), p);
    } else {
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(x);
    }
  }
  for (const members of groups.values()) {
    sec += members.length === 1 ? straightSec(timing(members[0], p, false), p) : groupSec(members, p).sec;
  }
  return sec;
}

/**
 * The logged length of a workout in minutes, `endTime - startTime` (DESIGN.md 8.3; [PRO 2.13] `overCap`). Never reads
 * the clock.
 * @param {{startTime?: string | null, endTime?: string | null}} w an NWorkout (DESIGN.md 6d)
 * @returns {number | null} null when either time is missing or unreadable, or the end lies before the start
 */
export function loggedMinutes(w) {
  const start = parseInstant(w?.startTime);
  const end = parseInstant(w?.endTime);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  return (end - start) / MS_PER_MINUTE;
}

function timeParams(R) {
  const seconds = (key) => halfSteps(R.get(key), key);
  const transitionSec = R.get('time.transitionSec');
  for (const [setup, sec] of Object.entries(transitionSec)) halfSteps(sec, 'time.transitionSec', `time.transitionSec.${setup}`);
  return {
    generalWarmupSec: seconds('time.generalWarmupSec'),
    warmupSetSec: seconds('time.warmupSetSec'),
    transitionSec,
    setOverheadSec: seconds('time.setOverheadSec'),
    secPerRep: seconds('time.secPerRep'),
    unilateralSwitchSec: seconds('time.unilateralSwitchSec'),
    changeoverSec: seconds('time.changeoverSec'),
    minRoundRestSec: seconds('superset.minRoundRestSec'),
    grid: restGrid(R),
    // Each read only when a carry by distance at that pace is timed, so rules without it time every other exercise.
    carrySecPerMetre: () => paceOf(R, CARRY_PACE_KEY, 'A carry prescribed by distance'),
    alternatingSecPerMetre: () => paceOf(R, ALTERNATING_PACE_KEY, 'An alternating carry prescribed by distance'),
    // Read only for a session whose routine note prescribes a cool-down (D-081).
    cooldownSec: () => halfSteps(ruleOf(R, COOLDOWN_KEY, 'The cool-down the routine note prescribes', 'the seconds every session estimate counts for it'), COOLDOWN_KEY),
  };
}

function paceOf(R, key, what) {
  return halfSteps(ruleOf(R, key, what, 'the seconds per metre that time it'), key, key, 'seconds per metre');
}

function ruleOf(R, key, what, role) {
  try {
    return R.get(key);
  } catch (error) {
    if (error instanceof EngineError) throw error;
    return fail('RULES_INVALID', `${what} cannot be timed: the rules define no ${key}, ${role} (DESIGN.md 6b and 8.3).`, { key });
  }
}

// D-081: a session counts the cool-down its routine note prescribes (`session.cooldown` true), once, at
// `time.cooldownSec`; absent, null or false counts none.
function cooldownOf(session, p) {
  const { cooldown = null } = session;
  if (cooldown !== null && typeof cooldown !== 'boolean') {
    invalid(`A session's cooldown must be true or false (whether its routine note prescribes a cool-down), not ${describe(cooldown)}.`);
  }
  return cooldown === true ? p.cooldownSec() : 0;
}

function halfSteps(value, key, path = key, unit = 'seconds') {
  if (!isFiniteNumber(value) || value < 0 || !Number.isInteger(2 * value)) {
    fail(
      'RULES_INVALID',
      `The rules file's ${path} must be a number of ${unit}, 0 or more, in steps of 0.5, so the time model's sums are `
        + `exact (DESIGN.md 4.10), not ${describe(value)}.`,
      { key },
    );
  }
  return value;
}

function restGrid(R) {
  const { segments, max } = R.get('rest.grid');
  const values = new Set();
  for (const [from, to, step] of segments) {
    if (from < to && step > 0) {
      for (let value = from; value <= to; value += step) values.add(value);
    } else {
      values.add(from);
      values.add(to);
    }
  }
  const grid = [...values].filter((value) => value <= max).sort((a, b) => a - b);
  if (grid.length === 0) {
    fail('RULES_INVALID', `The rules file's rest.grid has no value at or below its max (${max} s).`, { key: 'rest.grid' });
  }
  const offStep = grid.find((value) => !Number.isInteger(2 * value));
  if (offStep !== undefined) {
    fail('RULES_INVALID', `The rules file's rest.grid holds ${offStep} s, which is not a multiple of 0.5 s (DESIGN.md 4.10).`, {
      key: 'rest.grid',
    });
  }
  return grid;
}

function snapOnGrid(sec, grid) {
  let best = grid[0];
  for (const value of grid) {
    if (Math.abs(value - sec) < Math.abs(best - sec)) best = value;
  }
  return best;
}

function timing(x, p, restRequired) {
  requireObject(x, 'An exercise to time');
  const gait = gaitOf(x);
  const { working, warmups } = setPlan(x);
  const works = working.map((measure) => setWork(measure, gait, p));
  const rest = x.restSeconds ?? null;
  if (rest !== null && !(isFiniteNumber(rest) && rest >= 0)) {
    invalid(`An exercise's rest must be a number of seconds, 0 or more, not ${describe(rest)}.`);
  }
  if (rest === null && (restRequired || works.length > 1)) {
    invalid('An exercise with more than one set, or in a superset, needs its rest in seconds to be timed.');
  }
  const base = works.length > 0 ? works[0] : baseWork(x, gait, p);
  return { transition: transitionOf(x, p), warmups, works, rest: rest ?? 0, base };
}

function straightSec(t, p) {
  return t.transition + p.warmupSetSec * t.warmups + sum(t.works) + Math.max(0, t.works.length - 1) * t.rest;
}

function groupSec(members, p) {
  const timed = members.map((x, index) => ({ ...timing(x, p, true), index }));
  const order = [...timed].sort((a, b) => a.works.length - b.works.length || a.index - b.index);
  const last = order[order.length - 1];
  const roundRestSec = roundRest(timed, p);
  let sec = 0;
  for (const member of timed) sec += member.transition + p.warmupSetSec * member.warmups;
  for (const member of order.slice(0, -1)) sec += sum(member.works) + member.works.length * p.changeoverSec;
  sec += sum(last.works) + Math.max(0, last.works.length - 1) * roundRestSec;
  return { sec, roundRestSec };
}

function roundRest(timed, p) {
  const holders = timed.filter((member) => member.rest !== 0);
  if (holders.length === 1 && timed.length > 1) return snapOnGrid(holders[0].rest, p.grid);
  const baseTotal = sum(timed.map((member) => member.base));
  const changeovers = (timed.length - 1) * p.changeoverSec;
  let needed = p.minRoundRestSec;
  for (const member of timed) needed = Math.max(needed, member.rest - (baseTotal - member.base + changeovers));
  return snapOnGrid(needed, p.grid);
}

// The working sets of an exercise and its ramp sets: those written (`warmupSets`, else the sets typed `warmup`) and
// those the routine note describes (`describedWarmupSets`), which the time model counts alike.
function setPlan(x) {
  const base = measureOf(x, 'The exercise');
  const warmupCount = optionalCount(x.warmupSets, 'warmupSets');
  const described = optionalCount(x.describedWarmupSets, 'describedWarmupSets') ?? 0;
  if (x.workingSets !== undefined && x.workingSets !== null) {
    const n = optionalCount(x.workingSets, 'workingSets');
    if (n > 0 && base === null) invalid('The exercise has no rep range, duration or distance to time.');
    const later = x.backoff?.repRange != null ? { kind: 'reps', range: rangeOf(x.backoff.repRange, 'The back-off rep range') } : base;
    const working = Array.from({ length: n }, (_, i) => (i === 0 ? base : later));
    const written = warmupCount ?? (Array.isArray(x.sets) ? x.sets.filter(isWarmup).length : 0);
    return { working, warmups: written + described };
  }
  if (Array.isArray(x.sets)) {
    const working = [];
    for (const set of x.sets) {
      if (isWarmup(set)) continue;
      const measure = (isObject(set) ? measureOf(set, 'A set') : null) ?? base;
      if (measure === null) invalid('A working set has no rep range, duration or distance to time.');
      working.push(measure);
    }
    return { working, warmups: (warmupCount ?? x.sets.filter(isWarmup).length) + described };
  }
  return invalid('An exercise to time needs workingSets or a list of sets.');
}

function firstWorkingMeasure(x) {
  if (!Array.isArray(x.sets)) return null;
  const set = x.sets.find((s) => !isWarmup(s));
  return isObject(set) ? measureOf(set, 'A set') : null;
}

function baseWork(x, gait, p) {
  const measure = measureOf(x, 'The exercise') ?? firstWorkingMeasure(x);
  return measure === null ? 0 : setWork(measure, gait, p);
}

function measureOf(holder, what) {
  if (holder.repRange != null) return { kind: 'reps', range: rangeOf(holder.repRange, `${what}'s rep range`) };
  if (holder.durationSec != null) return { kind: 'seconds', range: rangeOf(holder.durationSec, `${what}'s duration`) };
  if (holder.distanceM != null) return { kind: 'metres', range: rangeOf(holder.distanceM, `${what}'s distance`) };
  return null;
}

function gaitOf(x) {
  const unilateral = x.unilateral === true;
  const { alternating = false } = x;
  if (typeof alternating !== 'boolean') {
    invalid(`An exercise's alternating must be true or false, not ${describe(alternating)}.`);
  }
  if (alternating && unilateral) {
    invalid('An exercise cannot be both alternating and unilateral: an alternating carry covers its distance in '
      + 'strides that alternate the legs within one set (DESIGN.md 6a).');
  }
  return { unilateral, alternating };
}

function setWork(measure, { unilateral, alternating }, p) {
  const sides = unilateral ? 2 : 1;
  const [lo, hi] = measure.range;
  const mid = (lo + hi) / 2;
  if (measure.kind === 'reps') {
    return p.setOverheadSec + p.secPerRep * mid * sides + (unilateral ? p.unilateralSwitchSec : 0);
  }
  if (measure.kind === 'seconds') return mid * sides + p.setOverheadSec;
  const pace = alternating ? p.alternatingSecPerMetre() : p.carrySecPerMetre();
  return mid * pace * sides + p.setOverheadSec;
}

function transitionOf(x, p) {
  const setup = x.setup;
  if (typeof setup !== 'string' || !Object.hasOwn(p.transitionSec, setup)) {
    invalid(`The exercise's setup class must be one of ${Object.keys(p.transitionSec).join(', ')}, not ${describe(setup)}.`);
  }
  return p.transitionSec[setup];
}

function rangeOf(value, what) {
  let lo;
  let hi;
  if (Array.isArray(value)) [lo, hi] = value;
  else if (isObject(value)) ({ start: lo, end: hi } = value);
  else [lo, hi] = [value, value];
  if (!isFiniteNumber(lo) || !isFiniteNumber(hi) || lo < 0 || hi < lo) {
    invalid(`${what} must run from a number to an equal or larger one, 0 or more; got ${describe(value)}.`);
  }
  return [lo, hi];
}

function optionalCount(value, name) {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < 0) invalid(`An exercise's ${name} must be a whole number, 0 or more, not ${describe(value)}.`);
  return value;
}

function ceilIgnoringFloatNoise(x) {
  return Math.ceil(Math.round(x * FLOAT_NOISE_DIGITS) / FLOAT_NOISE_DIGITS);
}

function isWarmup(set) {
  return isObject(set) && set.type === 'warmup';
}

function sum(values) {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireObject(value, what) {
  if (!isObject(value)) invalid(`${what} must be an object, not ${describe(value)}.`);
}

function describe(value) {
  if (value === undefined) return 'nothing';
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function invalid(message) {
  return fail('INPUT_INVALID', message);
}
