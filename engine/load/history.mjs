import { fail } from '../util/errors.mjs';
import { day as dayOfIso, isoDay, parseInstant } from '../util/time.mjs';
import { addedLoadKit, indexTaxonomy, inventoryOf, loadClassFor, repClassOf } from '../db/load.mjs';
import { isOlderAdult, refKey } from './estimate.mjs';

/**
 * Steps A to C of strength-and-starting-load.md (sources, sessions and working sets, the load model per read-side
 * type, reps in reserve per set), the profile-level votes of its 2.15, and the readers the history summary shares.
 * Pure: no clock, no I/O.
 */

/** @typedef {import('../rules/load.mjs').Rules} Rules */
/** @typedef {import('./estimate.mjs').Session} Session */

/**
 * A workout read from Hevy's snake_case shape or from the cache's NWorkout (DESIGN.md 6d), exercises sorted by
 * `index` and sets by `index` (array position breaks ties and stands in for a missing index).
 * @typedef {object} LoggedWorkout
 * @property {string | null} id
 * @property {number} startMs
 * @property {number} day UTC day number of the start
 * @property {{index: number | null, position: number, templateId: string | null, sets: LoggedSet[]}[]} exercises
 */

/**
 * @typedef {object} LoggedSet
 * @property {number | null} index
 * @property {number} position
 * @property {string | null} type
 * @property {number | null} weightKg
 * @property {number | null} reps
 * @property {number | null} rpe
 * @property {number | null} durationSeconds
 * @property {number | null} distanceMeters
 */

const MS_PER_DAY = 86_400_000;
const TYPE_ALIASES = Object.freeze({ bodyweight_reps: 'bodyweight_weighted', bodyweight_assisted_reps: 'bodyweight_assisted' });
const RPE_MIN = 6;
const RPE_MAX = 10;
const FLOOR_EPSILON = 1e-9;
const COMPARE_EPSILON = 1e-9;
const RIR_REPS_FELL = 0;
const WARMUP = 'warmup';
const DROPSET = 'dropset';
const NORMAL = 'normal';
const FAILURE = 'failure';
const OTHER_TYPE = 'other';
const UNIT_VOTE_DAYS = 365;
const AVAILABLE = new Set(['available', 'available_unverified']);
const PROXY_KINDS = new Set(['variant', 'related']);
const LB = 'lb';
const KG = 'kg';
const HEVY_LBS = 'lbs';
// DESIGN.md 8.11: a template outside the database takes its grid from Hevy's equipment value; any other value has none.
const HEVY_EQUIPMENT_LOAD_CLASS = Object.freeze({
  barbell: 'barbell',
  dumbbell: 'dumbbell',
  kettlebell: 'kettlebell',
  machine: 'machine',
  plate: 'plate_held',
});
const NO_LOAD_CLASS = 'none';
const ADDED_LOAD_CLASS = 'added_load';

/**
 * A template type in its read-side form (D-015): `bodyweight_reps` reads as `bodyweight_weighted`,
 * `bodyweight_assisted_reps` as `bodyweight_assisted`; other values are returned unchanged.
 * @param {any} type
 * @returns {string | null}
 */
export function readSideType(type) {
  if (typeof type !== 'string') return null;
  return Object.hasOwn(TYPE_ALIASES, type) ? TYPE_ALIASES[type] : type;
}

/**
 * The load class Hevy's equipment value gives a template outside the database (DESIGN.md 8.11): barbell, dumbbell,
 * kettlebell, machine (a stack) and plate (a held plate); any other value is `none` (no weight).
 * @param {any} equipment
 * @returns {string}
 */
export function loadClassOfHevyEquipment(equipment) {
  return typeof equipment === 'string' && Object.hasOwn(HEVY_EQUIPMENT_LOAD_CLASS, equipment)
    ? HEVY_EQUIPMENT_LOAD_CLASS[equipment]
    : NO_LOAD_CLASS;
}

/**
 * Reps in reserve of a logged RPE [STR 2.4 rule 2]: the rules file's `effort.rpeToRir` for Hevy's values, else
 * `min(effort.rirCap, floor(10 - RPE))`, the low end of each of Hevy's bands.
 * @param {any} rpe
 * @param {Rules} R
 * @returns {number | null} null when the RPE is missing, not a number, or outside 6 to 10 (not logged)
 */
export function rirFromRpe(rpe, R) {
  if (typeof rpe !== 'number' || !Number.isFinite(rpe) || rpe < RPE_MIN || rpe > RPE_MAX) return null;
  const table = R.get('effort.rpeToRir');
  const key = String(rpe);
  if (isObject(table) && Object.hasOwn(table, key) && Number.isFinite(table[key])) return table[key];
  return Math.min(R.get('effort.rirCap'), Math.floor(RPE_MAX - rpe + FLOOR_EPSILON));
}

/**
 * Reps in reserve of one working set [STR 2.4], first match wins: a `failure` set; a logged RPE of 6 to 10; with the
 * order known, the set before a drop set; with the order known and a later kept set of the same entry at the same
 * load, `rir.repsHeld` when any of them reached the set's reps, else 0 (`reps_fell`); otherwise `rir.noEvidence`.
 * @param {{type?: string | null, rpe?: number | null, reps?: number | null, beforeDropset?: boolean}} set
 * @param {{reps?: number | null}[]} laterSameLoad later kept sets of the same entry at the same system load
 * @param {boolean} orderKnown false for history read from `GET /v1/exercise_history` (H-RD-5)
 * @param {Rules} R
 * @returns {[number, 'failure' | 'rpe' | 'before_dropset' | 'reps_held' | 'reps_fell' | 'assumed']}
 */
export function rirOfSet(set, laterSameLoad, orderKnown, R) {
  const rir = R.get('startingLoad.rir');
  if (set?.type === FAILURE) return [rir.failureSet, 'failure'];
  const fromRpe = rirFromRpe(set?.rpe, R);
  if (fromRpe !== null) return [fromRpe, 'rpe'];
  if (orderKnown === true && set?.beforeDropset === true) return [rir.beforeDropset, 'before_dropset'];
  const later = Array.isArray(laterSameLoad) ? laterSameLoad : [];
  if (orderKnown === true && later.length > 0) {
    const reps = set?.reps;
    const held = later.some((s) => typeof s?.reps === 'number' && typeof reps === 'number' && s.reps >= reps);
    return held ? [rir.repsHeld, 'reps_held'] : [RIR_REPS_FELL, 'reps_fell'];
  }
  return [rir.noEvidence, 'assumed'];
}

/**
 * Whether a set's RIR reading is evidence of effort [STR 2.4]: a failure set, the set before a drop set, falling reps
 * at one load, or a logged RPE of at least `startingLoad.rir.evidenceMinRpe`.
 * @param {string | null} source the second element of `rirOfSet`
 * @param {number | null} rpe
 * @param {Rules} R
 * @returns {boolean}
 */
export function isEffortEvidence(source, rpe, R) {
  if (source === 'failure' || source === 'before_dropset' || source === 'reps_fell') return true;
  return source === 'rpe' && typeof rpe === 'number' && rpe >= R.get('startingLoad.rir').evidenceMinRpe;
}

/**
 * The unit an exercise is logged in [STR 2.15]: each positive `weight_kg` is kg-round when within `unitVote.kgTol` of
 * a multiple of `kgGrid`, lb-round when `weight_kg x lbPerKg` is within `lbTol` of a multiple of `lbGrid`; a value
 * that is only one of them votes for it. The vote needs at least `minVotes` votes and a `minShare` share of the votes.
 * @param {number[]} weightsKg the logged values of the exercise's working sets of the last 365 days
 * @param {Rules} R
 * @returns {'kg' | 'lb' | null} null when there is no clear vote
 */
export function voteUnit(weightsKg, R) {
  const v = R.get('startingLoad.unitVote');
  const lbPerKg = R.get('startingLoad.lbPerKg');
  let kg = 0;
  let lb = 0;
  for (const w of Array.isArray(weightsKg) ? weightsKg : []) {
    if (typeof w !== 'number' || !Number.isFinite(w) || w <= 0) continue;
    const kgRound = nearStep(w, v.kgGrid, v.kgTol);
    const lbRound = nearStep(w * lbPerKg, v.lbGrid, v.lbTol);
    if (kgRound && !lbRound) kg += 1;
    else if (lbRound && !kgRound) lb += 1;
  }
  const total = kg + lb;
  if (lb >= v.minVotes && lb >= v.minShare * total - COMPARE_EPSILON) return LB;
  if (kg >= v.minVotes && kg >= v.minShare * total - COMPARE_EPSILON) return KG;
  return null;
}

/**
 * The user's dumbbell logging convention [STR 2.15]: a logged value on the user's dumbbell list whose half is not
 * votes `per_dumbbell`, one off the list whose half is on it votes `pair_total`, any other value abstains; the
 * majority wins. Values are compared within `unitVote.kgTol` or `lbTol` of a list value.
 * @param {{value: number, unit: 'kg' | 'lb', list: number[]}[]} values each logged value of a two-implement exercise
 *   in the exercise's unit, with the dumbbell list in that unit
 * @param {Rules} R
 * @returns {'per_dumbbell' | 'pair_total' | 'unknown'} `unknown` with no votes or a tie
 */
export function voteDumbbellConvention(values, R) {
  const v = R.get('startingLoad.unitVote');
  let perDumbbell = 0;
  let pairTotal = 0;
  for (const item of Array.isArray(values) ? values : []) {
    if (!isObject(item) || typeof item.value !== 'number' || !Number.isFinite(item.value) || item.value <= 0) continue;
    const list = Array.isArray(item.list) ? item.list : [];
    const tolerance = item.unit === LB ? v.lbTol : v.kgTol;
    const onList = (x) => list.some((load) => Math.abs(load - x) <= tolerance + COMPARE_EPSILON);
    const whole = onList(item.value);
    const half = onList(item.value / 2);
    if (whole && !half) perDumbbell += 1;
    else if (half && !whole) pairTotal += 1;
  }
  if (perDumbbell > pairTotal) return 'per_dumbbell';
  if (pairTotal > perDumbbell) return 'pair_total';
  return 'unknown';
}

/**
 * Reads workouts in Hevy's shape (`start_time`, `exercise_template_id`, `weight_kg`, ...) or the cache's NWorkout
 * shape (`startTime`, `templateId`, `weightKg`, ...). Workouts without a readable start are left out; numbers that
 * are not finite read as null. Sorted by start, then id.
 * @param {any[]} list
 * @returns {LoggedWorkout[]}
 */
export function readWorkouts(list) {
  const out = [];
  for (const w of Array.isArray(list) ? list : []) {
    if (!isObject(w)) continue;
    const startMs = parseInstant(field(w, 'start_time', 'startTime'));
    if (!Number.isFinite(startMs)) continue;
    const exercises = (Array.isArray(w.exercises) ? w.exercises : [])
      .map((x, position) => readExercise(x, position))
      .filter((x) => x !== null)
      .sort(byIndexThenPosition);
    out.push({ id: idOf(w.id), startMs, day: Math.floor(startMs / MS_PER_DAY), exercises });
  }
  return out.sort((a, b) => a.startMs - b.startMs || compareText(a.id, b.id));
}

/**
 * A working set: not a warm-up, and performed (reps of at least 1, or a duration or distance above 0).
 * @param {LoggedSet} set
 * @returns {boolean}
 */
export function isWorkingSet(set) {
  return set?.type !== WARMUP && isPerformed(set);
}

/**
 * The UTC week (Monday start) of a day number: equal for the days of one Monday-to-Sunday week.
 * @param {number} dayNumber
 * @returns {number}
 */
export function weekOf(dayNumber) {
  return Math.floor((dayNumber + 3) / 7);
}

/**
 * Distinct weeks within `history.apparent.windowDays` before the date that hold a workout of at least
 * `minWorkingSets` working sets (DESIGN.md 8.13).
 * @param {LoggedWorkout[]} workouts
 * @param {number} asOfDay
 * @param {Rules} R
 * @returns {number}
 */
export function trainingWeeks(workouts, asOfDay, R) {
  const a = R.get('history.apparent');
  const weeks = new Set();
  for (const w of workouts) {
    const age = asOfDay - w.day;
    if (age < 0 || age >= a.windowDays) continue;
    let working = 0;
    for (const x of w.exercises) for (const s of x.sets) if (isWorkingSet(s)) working += 1;
    if (working >= a.minWorkingSets) weeks.add(weekOf(w.day));
  }
  return weeks.size;
}

/**
 * Apparent training age from training weeks (DESIGN.md 8.13, `history.apparent`): null below `minWeeks`, beginner
 * below `beginnerMaxWeeks`, intermediate below `advancedMinWeeks`, advanced from there.
 * @param {number} weeks
 * @param {Rules} R
 * @returns {'beginner' | 'intermediate' | 'advanced' | null}
 */
export function apparentLevel(weeks, R) {
  const a = R.get('history.apparent');
  if (weeks < a.minWeeks) return null;
  if (weeks < a.beginnerMaxWeeks) return 'beginner';
  if (weeks < a.advancedMinWeeks) return 'intermediate';
  return 'advanced';
}

/**
 * Template-to-entry resolution in the volume module's order (DESIGN.md 4.9, [TAX T4]): a resolution's
 * `templateToEntry` alone decides when it is given; without one, an entry's own template, a template the user linked
 * to an entry, an entry's archived-id alias, then a user alias, earlier sources winning.
 * @param {{db?: any, resolution?: any, links?: any}} x
 * @returns {{entry: (id: string) => object | null, entryIdOf: (templateId: any) => string | null,
 *   templateOf: (entryId: any) => string | null, templatesOf: (entryId: string) => string[]}}
 */
export function entryResolver(x) {
  const entries = entryMap(x?.db);
  const templateToEntry = isObject(x?.resolution?.templateToEntry) ? x.resolution.templateToEntry : null;
  const resolvedEntries = isObject(x?.resolution?.entries) ? x.resolution.entries : null;
  const linkEntries = isObject(x?.links?.entries) ? x.links.entries : {};
  const linkAliases = isObject(x?.links?.aliases) ? x.links.aliases : {};
  let stored = null;
  const storedMap = () => {
    if (stored !== null) return stored;
    stored = new Map();
    const add = (t, id) => {
      if (typeof t === 'string' && t !== '' && entries.has(id) && !stored.has(t)) stored.set(t, id);
    };
    const sorted = [...entries.values()].sort(byId);
    if (x?.db?.byTemplate instanceof Map) {
      for (const [t, id] of [...x.db.byTemplate].sort((a, b) => compareText(a[0], b[0]))) add(t, id);
    } else {
      for (const e of sorted) if (e.hevy?.status === 'resolved') add(e.hevy.templateId, e.id);
    }
    for (const id of Object.keys(linkEntries).sort()) add(linkEntries[id], id);
    for (const e of sorted) for (const alias of Array.isArray(e.hevy?.aliases) ? e.hevy.aliases : []) add(alias, e.id);
    for (const t of Object.keys(linkAliases).sort()) add(t, linkAliases[t]);
    return stored;
  };
  const entryIdOf = (templateId) => {
    if (typeof templateId !== 'string') return null;
    if (templateToEntry !== null) {
      const id = Object.hasOwn(templateToEntry, templateId) ? templateToEntry[templateId] : null;
      return typeof id === 'string' && entries.has(id) ? id : null;
    }
    return storedMap().get(templateId) ?? null;
  };
  const templateOf = (entryId) => {
    const e = typeof entryId === 'string' ? entries.get(entryId) : undefined;
    if (e === undefined) return null;
    const r = resolvedEntries !== null && Object.hasOwn(resolvedEntries, entryId) ? resolvedEntries[entryId] : null;
    if (isObject(r)) return AVAILABLE.has(r.status) && typeof r.templateId === 'string' ? r.templateId : null;
    if (typeof linkEntries[entryId] === 'string') return linkEntries[entryId];
    return e.hevy?.status === 'resolved' && typeof e.hevy.templateId === 'string' ? e.hevy.templateId : null;
  };
  return {
    entry: (id) => (typeof id === 'string' ? (entries.get(id) ?? null) : null),
    entryIdOf,
    templateOf,
    templatesOf(entryId) {
      const out = new Set();
      const own = templateOf(entryId);
      if (own !== null) out.add(own);
      if (templateToEntry !== null) {
        for (const t of Object.keys(templateToEntry)) if (templateToEntry[t] === entryId) out.add(t);
      } else {
        for (const [t, id] of storedMap()) if (id === entryId) out.add(t);
      }
      return [...out].sort(compareText);
    },
  };
}

/**
 * Body-weight measurements `[{date, weightKg}]` (the body-weight cache, its `entries`, or Hevy's `weight_kg`), with
 * absent, null or non-positive weights and unreadable dates left out, sorted by date.
 * @param {any} x an array, or an object holding `entries`
 * @returns {{date: string, day: number, kg: number}[]}
 */
export function readMeasurements(x) {
  const list = Array.isArray(x) ? x : Array.isArray(x?.entries) ? x.entries : [];
  const out = [];
  for (const m of list) {
    if (!isObject(m) || typeof m.date !== 'string') continue;
    const d = dayOfIso(m.date);
    const kg = num(field(m, 'weightKg', 'weight_kg'));
    if (!Number.isFinite(d) || kg === null || kg <= 0) continue;
    out.push({ date: isoDay(d), day: d, kg });
  }
  return out.sort((a, b) => a.day - b.day || a.kg - b.kg);
}

/**
 * `BW(day)` [STR 2.3]: the latest measurement on or before the day, else the earliest after it, else `fallbackKg`
 * (`BWnow`).
 * @param {{day: number, kg: number}[]} measurements sorted by `readMeasurements`
 * @param {number | null} fallbackKg
 * @returns {(dayNumber: number) => number | null}
 */
export function bodyweightLookup(measurements, fallbackKg) {
  const fallback = positiveOrNull(fallbackKg);
  return (dayNumber) => {
    let before = null;
    for (const m of measurements) {
      if (m.day <= dayNumber) before = m;
      else break;
    }
    if (before !== null) return before.kg;
    if (measurements.length > 0) return measurements[0].kg;
    return fallback;
  };
}

/**
 * `BWnow` [STR 2.3]: the body weight confirmed in the interview, else the latest measurement on or before the date.
 * @param {{day: number, kg: number}[]} measurements
 * @param {number} asOfDay
 * @param {number | null} confirmedKg
 * @returns {number | null}
 */
export function bodyweightNow(measurements, asOfDay, confirmedKg) {
  const confirmed = positiveOrNull(confirmedKg);
  if (confirmed !== null) return confirmed;
  let latest = null;
  for (const m of measurements) if (m.day <= asOfDay) latest = m;
  return latest === null ? null : latest.kg;
}

/**
 * The positive `weight_kg` values of the working sets of some templates within the 365 days before the date, the
 * input of `voteUnit` [STR 2.15].
 * @param {LoggedWorkout[]} workouts
 * @param {Set<string>} templates
 * @param {number} asOfDay
 * @param {{excludeWorkouts?: Set<string>, excludeSets?: Set<string>}} [skip]
 * @returns {number[]}
 */
export function loggedWeights(workouts, templates, asOfDay, skip = {}) {
  const out = [];
  for (const w of workouts) {
    const age = asOfDay - w.day;
    if (age < 0 || age >= UNIT_VOTE_DAYS || skip.excludeWorkouts?.has(w.id)) continue;
    for (const x of w.exercises) {
      if (x.templateId === null || !templates.has(x.templateId)) continue;
      for (const s of x.sets) {
        if (skip.excludeSets?.has(refKey(setRef(w, x, s)))) continue;
        if (isWorkingSet(s) && s.weightKg !== null && s.weightKg > 0) out.push(s.weightKg);
      }
    }
  }
  return out;
}

/**
 * The dumbbell list `voteDumbbellConvention` needs for one logged value, in the grid's display unit: every load of a
 * list grid, or the loads of a linear grid next to the value and to half of it.
 * @param {{kind: 'linear', base: number, step: number, max?: number | null} | {kind: 'list', loads: number[]}} grid
 *   a grid of `engine/load/grid.mjs` (loads in C)
 * @param {number} value
 * @returns {number[]}
 */
export function voteList(grid, value) {
  if (grid.kind === 'list') return grid.loads.map((c) => c / 100);
  const out = new Set();
  for (const x of [value, value / 2]) {
    const k = Math.floor((x * 100 - grid.base) / grid.step);
    for (const i of [k, k + 1]) {
      const c = grid.base + i * grid.step;
      if (i >= 0 && (grid.max === null || grid.max === undefined || c <= grid.max)) out.add(c / 100);
    }
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * The reference `{workoutId, exerciseIndex, setIndex}` of a logged set (indexes fall back to array positions).
 * @param {LoggedWorkout} w
 * @param {{index: number | null, position: number}} x
 * @param {{index: number | null, position: number}} s
 * @returns {{workoutId: string | null, exerciseIndex: number, setIndex: number}}
 */
export function setRef(w, x, s) {
  return { workoutId: w.id, exerciseIndex: x.index ?? x.position, setIndex: s.index ?? s.position };
}

/**
 * @typedef {object} SessionSpec
 * @property {Set<string>} templates the template and its aliases [STR 2.2 A2]
 * @property {'load' | 'capacity' | 'hold' | 'carry'} path
 * @property {'external' | 'added' | 'assistance' | 'bodyweight' | null} loadKind the system load S of a load path
 *   [STR 2.3]: `weight_kg` per implement, `f x BW(day) +` added load, `f x BW(day) -` assistance, or `f x BW(day)`
 *   (a `reps_only` source scored as a load set, step H)
 * @property {number} implements 1 or 2
 * @property {'per_dumbbell' | 'pair_total' | 'unknown'} convention for two-implement entries
 * @property {number | null} fraction `bodyweightFraction`
 * @property {(dayNumber: number) => number | null} bodyweightOn `BW(day)`
 * @property {boolean} orderKnown
 * @property {number} asOfDay
 * @property {Set<string>} excludeWorkouts `overrides.excludeWorkoutIds`
 * @property {Set<string>} excludeSets `refKey` of each of `overrides.excludeSets`
 * @property {{field: 'distanceMeters' | 'durationSeconds', min: number} | null} proving carries: the distance or
 *   duration a set needs to count
 */

/**
 * Steps A to C [STR 2.2 to 2.4]: one session per workout dated on or before the date that logged the templates (all
 * of its entries merged, in exercise then set order); warm-ups and drop sets left out, with the nearest earlier kept
 * set of the entry marked as before a drop set, and an entry of drop sets only read as normal sets; other set types
 * left out; the validity bounds of the path; the system load per [STR 2.3]; RIR and effort evidence per set, and the
 * set's score [STR 2.5].
 * @param {LoggedWorkout[]} workouts
 * @param {SessionSpec} spec
 * @param {Rules} R
 * @returns {{sessions: Session[], lastTrainedDay: number | null, future: boolean, rejectedWeight: boolean,
 *   needs: ('bodyweight' | 'dumbbell_convention')[]}} `lastTrainedDay` [STR 2.2 A5]; `future` when a workout after the
 *   date logged the templates; `rejectedWeight` when a set was unusable for its weight; `needs` what unusable sets
 *   lacked
 */
export function scoreSessions(workouts, spec, R) {
  const p = {
    limits: R.get('startingLoad.limits'),
    divisor: R.get('strengthModel.epleyDivisor'),
    tolerance: R.get('startingLoad.sameLoadToleranceKg'),
    maxHoldSec: R.get('startingLoad.hold').maxSec,
  };
  const sessions = [];
  const needs = new Set();
  let lastTrainedDay = null;
  let future = false;
  let rejectedWeight = false;
  for (const w of workouts) {
    if (spec.excludeWorkouts.has(w.id)) continue;
    const entries = w.exercises.filter((x) => x.templateId !== null && spec.templates.has(x.templateId));
    if (entries.length === 0) continue;
    if (w.day > spec.asOfDay) {
      future = true;
      continue;
    }
    const sets = [];
    for (const x of entries) {
      const logged = x.sets
        .map((s) => ({ s, ref: setRef(w, x, s) }))
        .filter(({ ref }) => !spec.excludeSets.has(refKey(ref)));
      if (logged.some(({ s }) => isWorkingSet(s))) lastTrainedDay = lastTrainedDay === null ? w.day : Math.max(lastTrainedDay, w.day);
      const nonWarmup = logged.filter(({ s }) => s.type !== WARMUP);
      const dropsAsNormal = nonWarmup.length > 0 && nonWarmup.every(({ s }) => s.type === DROPSET);
      const kept = [];
      const drops = [];
      logged.forEach(({ s, ref }, i) => {
        const type = effectiveType(s.type, dropsAsNormal);
        if (type === DROPSET) {
          drops.push(i);
          return;
        }
        if (type !== NORMAL && type !== FAILURE) return;
        const usable = usableSet(s, w.day, spec, p);
        if (usable.rejectedWeight) rejectedWeight = true;
        if (usable.need !== null) needs.add(usable.need);
        if (usable.ok) kept.push({ i, s, ref, type, S: usable.S, seconds: usable.seconds, beforeDropset: false });
      });
      for (const d of drops) {
        const before = kept.filter((k) => k.i < d);
        if (before.length > 0) before[before.length - 1].beforeDropset = true;
      }
      kept.forEach((k, j) => sets.push(scoredSet(k, kept.slice(j + 1), spec, p, R, sets.length, w.day)));
    }
    if (sets.length > 0) sessions.push({ workoutId: w.id, day: w.day, startMs: w.startMs, sets });
  }
  return { sessions, lastTrainedDay, future, rejectedWeight, needs: [...needs].sort() };
}

/**
 * The engine input of [STR 4.1] from the cache and the profile (DESIGN.md 4.6). `workouts` holds the live cached
 * workouts that log a relevant template (a prescribed template, its aliases, its proxies and theirs, and templates
 * with a confirmed anatomy override of a prescribed movement pattern, [STR 2.9] item 4), each with only those
 * exercises, in Hevy's shape; `templates` describes the relevant templates; `database` holds a row, keyed by the user's
 * template, for each prescribed entry and each of its proxies (aliases and proxies named by template) and for each
 * template with a confirmed override (`confirmedOverride: true`). Each row of a `bodyweight_weighted` entry carries
 * `addedLoadKit`, what this user can add to it from the profile's closed inventory (DESIGN.md 4.16; null on every other
 * row), which `startingLoads` grids its added load by [STR J3]; every row carries the entry's rep class (DESIGN.md 6a,
 * null without the taxonomy) and own `repsCap` (null when it states none), which bound `reach` [STR K2]; and
 * `injuryStress`, the highest joint stress the entry puts on a region the profile reports (`profile.injuries`, 0 when
 * none), by which `startingLoads` lowers the start one load step (BRIEF §6 "lower the loads", R-06-103). Each proxy of a
 * row carries `estimate: true` when its ratio is not backed by a verified claim (D-087): the proxy says so
 * (`provenance: "estimate"`), or a related proxy cites no source at all.
 * `wholeHistory` keeps what the filtered workouts cannot show: the date of the latest workout of any kind ([STR 2.14]
 * returning) and the last day each database movement pattern was trained ([STR 2.7]). `orderKnown` is true (the cache
 * keeps set order).
 * @param {{asOf: string, account?: {weightUnit?: string} | null, profile?: object | null, cache?: any,
 *   bodyWeights?: any, catalog?: {templates?: object[]} | null, resolution?: object | null, db: object,
 *   prescriptions?: object[], taxonomy?: object, rules?: Rules, history?: {experience?: {apparent?: string | null}} | null,
 *   links?: object | null, overrides?: {excludeWorkoutIds?: string[], excludeSets?: object[], keepSets?: object[]} | null}} ctx
 *   a prescription is [STR 4.1]'s (`repRange` as `{start, end}` or `[lo, hi]`, or `reps`; `rir` as `{min, max}` or
 *   `[min, max]`, or `effort: {rirMin, rirMax}`), naming its template by `templateId` or `entryId`; `taxonomy` gives
 *   the load class of entries that do not state one [TAX T6] (without it, `startingLoads` takes the class their Hevy
 *   equipment gives, DESIGN.md 8.11) and the inventory the added-load kits come from; `rules` gives `olderAdult` (else
 *   null, and `startingLoads` derives it from the profile's `population`) and, without `history`, the apparent
 *   experience; `history` is the HistorySummary whose `experience.apparent` is used; `links` gives user aliases, linked
 *   templates and confirmed overrides; `overrides`
 *   are the workouts and sets the user called wrong or confirmed as real in a preview, by default the profile's
 *   `strengthOverrides` (DESIGN.md 6c)
 * @returns {object} the StartingLoadInput of [STR 4.1], plus `profile.population`, `profile.unitByTemplate` (units the
 *   user confirmed per template) and `wholeHistory: {lastWorkoutDate, patternLastTrained}`
 * @throws {import('../util/errors.mjs').EngineError} ASOF_MISSING; INPUT_INVALID for a prescribed `bodyweight_weighted`
 *   entry without `taxonomy` (no inventory, so no added load is gridded on plates the user may not own), or an
 *   equipment item of the profile that the taxonomy lacks (`inventoryOf`)
 */
export function buildStrengthInput(ctx) {
  const asOf = ctx?.asOf;
  const asOfDay = typeof asOf === 'string' ? dayOfIso(asOf) : NaN;
  if (!Number.isFinite(asOfDay)) {
    fail('ASOF_MISSING', 'Building the strength input needs asOf, the date it is made for (YYYY-MM-DD); there is no hidden clock.');
  }
  const hasTaxonomy = isObject(ctx.taxonomy);
  const ix = indexTaxonomy(hasTaxonomy ? ctx.taxonomy : {});
  const resolver = entryResolver({ db: ctx.db, resolution: ctx.resolution, links: ctx.links });
  const catalog = catalogIndex(ctx.catalog);
  const overridesOf = isObject(ctx.links?.overrides) ? ctx.links.overrides : {};
  const profile = isObject(ctx.profile) ? ctx.profile : {};
  const overrides = overridesInput(ctx.overrides ?? profile.strengthOverrides);
  const bodies = liveBodies(ctx.cache);
  const prescriptions = (Array.isArray(ctx.prescriptions) ? ctx.prescriptions : []).map((rx) => prescriptionInput(rx, resolver));

  const relevant = new Set();
  const prescribedEntries = new Set();
  for (const rx of prescriptions) {
    if (!isObject(rx)) continue;
    if (typeof rx.templateId === 'string') relevant.add(rx.templateId);
    const id = resolver.entryIdOf(rx.templateId) ?? (resolver.entry(rx.entryId) === null ? null : rx.entryId);
    if (id !== null) prescribedEntries.add(id);
  }
  if (!hasTaxonomy) {
    const weighted = [...prescribedEntries].sort().find((id) => loadClassFor(resolver.entry(id), ix) === ADDED_LOAD_CLASS);
    if (weighted !== undefined) {
      fail('INPUT_INVALID', `The prescription of ${weighted} adds load to body weight; its strength input needs the taxonomy, which gives the inventory its added-load grid follows [STR 4.1, J3].`, { entryId: weighted });
    }
  }
  let inventory = null;
  const kitOf = (entry) => {
    if (!hasTaxonomy || loadClassFor(entry, ix) !== ADDED_LOAD_CLASS) return null;
    inventory ??= inventoryOf(profile, ix);
    return addedLoadKit(entry, inventory, ix);
  };
  const entryIds = new Set(prescribedEntries);
  for (const id of prescribedEntries) {
    for (const proxy of Array.isArray(resolver.entry(id).proxies) ? resolver.entry(id).proxies : []) {
      if (resolver.entry(proxy?.entryId) !== null) entryIds.add(proxy.entryId);
    }
  }
  const database = {};
  const patterns = new Set();
  const injuredRegions = reportedRegions(profile.injuries);
  for (const id of [...entryIds].sort()) {
    const t = resolver.templateOf(id);
    if (t === null) continue;
    const row = databaseRow(resolver.entry(id), t, resolver, ix, kitOf(resolver.entry(id)), injuredRegions);
    database[t] = row;
    relevant.add(t);
    for (const alias of row.aliases) relevant.add(alias);
    for (const proxy of row.proxies) relevant.add(proxy.templateId);
    if (prescribedEntries.has(id) && row.movementPattern !== null) patterns.add(row.movementPattern);
  }
  const logged = new Set();
  for (const body of bodies) for (const x of Array.isArray(body.exercises) ? body.exercises : []) if (typeof x?.templateId === 'string') logged.add(x.templateId);
  for (const t of [...new Set([...relevant, ...logged])].sort()) {
    if (Object.hasOwn(database, t) || resolver.entryIdOf(t) !== null) continue;
    const override = Object.hasOwn(overridesOf, t) ? overridesOf[t] : null;
    if (!isObject(override) || typeof override.pattern !== 'string') continue;
    if (!relevant.has(t) && !patterns.has(override.pattern)) continue;
    database[t] = overrideRow(catalog.get(t), override);
    relevant.add(t);
  }

  const workouts = [];
  for (const body of bodies) {
    const exercises = (Array.isArray(body.exercises) ? body.exercises : []).filter((x) => isObject(x) && relevant.has(x.templateId));
    if (exercises.length > 0) workouts.push(hevyWorkout({ ...body, exercises }));
  }
  workouts.sort((a, b) => parseInstant(a.start_time) - parseInstant(b.start_time) || compareText(a.id, b.id));

  const templates = {};
  for (const t of [...relevant].sort()) {
    const described = templateRow(t, catalog, resolver);
    if (described !== null) templates[t] = described;
  }

  const rules = isRules(ctx.rules) ? ctx.rules : null;
  const population = isObject(profile.population) ? { ...profile.population } : null;
  const all = readWorkouts(bodies);
  const apparentFromHistory = ctx.history?.experience?.apparent;
  let apparent = null;
  if (typeof apparentFromHistory === 'string') apparent = apparentFromHistory;
  else if (apparentFromHistory === undefined && rules !== null) apparent = apparentLevel(trainingWeeks(all, asOfDay, rules), rules);
  const unitByTemplate = {};
  const perEntry = isObject(profile.units?.perEntry) ? profile.units.perEntry : {};
  for (const id of Object.keys(perEntry).sort()) {
    const t = resolver.templateOf(id);
    if (t !== null && (perEntry[id] === KG || perEntry[id] === LB)) unitByTemplate[t] = perEntry[id];
  }

  return {
    asOf,
    account: { weightUnit: typeof ctx.account?.weightUnit === 'string' ? ctx.account.weightUnit : KG },
    profile: {
      experienceStated: typeof profile.experience?.stated === 'string' ? profile.experience.stated : null,
      experienceApparent: apparent,
      olderAdult: rules !== null ? isOlderAdult(population, rules) : null,
      population,
      bodyweightNowKg: positiveOrNull(profile.bodyweight?.kg),
      dumbbellConvention: typeof profile.equipment?.dumbbellConvention === 'string' ? profile.equipment.dumbbellConvention : 'unknown',
      gymChanged: profile.equipment?.gymChanged === true,
      equipment: isObject(profile.equipment?.grids) ? structuredClone(profile.equipment.grids) : {},
      unitByTemplate,
    },
    bodyMeasurements: readMeasurements(ctx.bodyWeights).map((m) => ({ date: m.date, weightKg: m.kg })),
    orderKnown: true,
    workouts,
    templates,
    database,
    knownLifts: knownLiftsOf(profile.knownLifts, resolver),
    overrides,
    prescriptions,
    wholeHistory: wholeHistoryOf(all, asOfDay, resolver, overrides),
  };
}

// The facts of the whole history that the filtered workouts cannot show: the latest workout of any kind and the last
// day each database movement pattern was trained, both on or before the date and without the workouts and sets the
// user called wrong.
function wholeHistoryOf(all, asOfDay, resolver, overrides) {
  const excludeWorkouts = new Set(overrides.excludeWorkoutIds);
  const excludeSets = new Set(overrides.excludeSets.map(refKey));
  let last = null;
  const patternDays = new Map();
  for (const w of all) {
    if (w.day > asOfDay || excludeWorkouts.has(w.id)) continue;
    last = last === null ? w.day : Math.max(last, w.day);
    for (const x of w.exercises) {
      const pattern = resolver.entry(resolver.entryIdOf(x.templateId))?.movementPattern;
      if (typeof pattern !== 'string') continue;
      if (!x.sets.some((s) => isWorkingSet(s) && !excludeSets.has(refKey(setRef(w, x, s))))) continue;
      patternDays.set(pattern, Math.max(patternDays.get(pattern) ?? w.day, w.day));
    }
  }
  const patternLastTrained = {};
  for (const pattern of [...patternDays.keys()].sort()) patternLastTrained[pattern] = isoDay(patternDays.get(pattern));
  return { lastWorkoutDate: last === null ? null : isoDay(last), patternLastTrained };
}

function scoredSet(k, laterKept, spec, p, R, order, dayNumber) {
  let rir = null;
  let source = null;
  let evidence = false;
  if (spec.path === 'load' || spec.path === 'capacity') {
    const later = laterKept.filter((o) => spec.path === 'capacity' || Math.abs(o.S - k.S) <= p.tolerance + COMPARE_EPSILON);
    [rir, source] = rirOfSet(
      { type: k.type, rpe: k.s.rpe, reps: k.s.reps, beforeDropset: k.beforeDropset },
      later.map((o) => ({ reps: o.s.reps })),
      spec.orderKnown,
      R,
    );
    evidence = isEffortEvidence(source, k.s.rpe, R);
  }
  let score;
  if (spec.path === 'load') score = k.S * (1 + (k.s.reps + rir) / p.divisor);
  else if (spec.path === 'capacity') score = k.s.reps + rir;
  else if (spec.path === 'hold') score = k.seconds;
  else score = k.S;
  return {
    ref: k.ref,
    key: refKey(k.ref),
    order,
    day: dayNumber,
    score,
    S: spec.path === 'load' || spec.path === 'carry' ? k.S : null,
    reps: k.s.reps,
    seconds: k.seconds,
    weightKg: k.s.weightKg,
    distanceMeters: k.s.distanceMeters,
    durationSeconds: k.s.durationSeconds,
    rpe: k.s.rpe,
    rir,
    rirSource: source,
    evidence,
  };
}

// [STR 2.2 A4] and [STR 2.3] for one set of type normal or failure.
function usableSet(s, dayNumber, spec, p) {
  const no = { ok: false, S: null, seconds: null, rejectedWeight: false, need: null };
  const maxLoad = p.limits.maxPlausibleLoadKg;
  if (spec.path === 'capacity') {
    return isRepCount(s.reps, p.limits.maxRepsForCapacity) ? { ...no, ok: true } : no;
  }
  if (spec.path === 'hold') {
    const sec = s.durationSeconds;
    return sec !== null && sec >= 1 && sec <= p.maxHoldSec ? { ...no, ok: true, seconds: sec } : no;
  }
  if (spec.path === 'carry') {
    const w = s.weightKg;
    if (w === null || w <= 0 || w > maxLoad) return { ...no, rejectedWeight: true };
    if (!((s.distanceMeters ?? 0) > 0 || (s.durationSeconds ?? 0) > 0)) return no;
    if (spec.proving !== null) {
      const done = s[spec.proving.field];
      if (done === null || done < spec.proving.min - COMPARE_EPSILON) return no;
    }
    return perImplement(w, spec, no);
  }
  if (!isRepCount(s.reps, p.limits.maxRepsForLoad)) return no;
  if (spec.loadKind === 'external') {
    const w = s.weightKg;
    if (w === null || w <= 0 || w > maxLoad) return { ...no, rejectedWeight: true };
    return perImplement(w, spec, no);
  }
  const bw = spec.bodyweightOn(dayNumber);
  if (spec.loadKind === 'added') {
    const w = s.weightKg ?? 0;
    if (w < 0 || w > maxLoad) return { ...no, rejectedWeight: true };
    if (bw === null) return { ...no, need: 'bodyweight' };
    return { ...no, ok: true, S: spec.fraction * bw + w };
  }
  if (spec.loadKind === 'assistance') {
    const w = s.weightKg;
    if (w === null || w < 0 || w > maxLoad) return { ...no, rejectedWeight: true };
    if (bw === null) return { ...no, need: 'bodyweight' };
    const S = spec.fraction * bw - w;
    return S > 0 ? { ...no, ok: true, S } : { ...no, rejectedWeight: true };
  }
  if (spec.loadKind === 'bodyweight') {
    if (bw === null) return { ...no, need: 'bodyweight' };
    return { ...no, ok: true, S: spec.fraction * bw };
  }
  return no;
}

function perImplement(w, spec, no) {
  if (spec.implements !== 2) return { ...no, ok: true, S: w };
  if (spec.convention === 'per_dumbbell') return { ...no, ok: true, S: w };
  if (spec.convention === 'pair_total') return { ...no, ok: true, S: w / 2 };
  return { ...no, need: 'dumbbell_convention' };
}

function effectiveType(type, dropsAsNormal) {
  if (type === null || type === NORMAL) return NORMAL;
  if (type === FAILURE || type === WARMUP) return type;
  if (type === DROPSET) return dropsAsNormal ? NORMAL : DROPSET;
  return OTHER_TYPE;
}

function isRepCount(reps, max) {
  return Number.isInteger(reps) && reps >= 1 && reps <= max;
}

function isPerformed(set) {
  return (set?.reps ?? 0) >= 1 || (set?.durationSeconds ?? 0) > 0 || (set?.distanceMeters ?? 0) > 0;
}

function readExercise(x, position) {
  if (!isObject(x)) return null;
  const templateId = field(x, 'exercise_template_id', 'templateId');
  const sets = (Array.isArray(x.sets) ? x.sets : [])
    .map((s, i) => readSet(s, i))
    .filter((s) => s !== null)
    .sort(byIndexThenPosition);
  return { index: wholeOrNull(x.index), position, templateId: typeof templateId === 'string' ? templateId : null, sets };
}

function readSet(s, position) {
  if (!isObject(s)) return null;
  return {
    index: wholeOrNull(s.index),
    position,
    type: typeof s.type === 'string' ? s.type : null,
    weightKg: num(field(s, 'weight_kg', 'weightKg')),
    reps: num(s.reps),
    rpe: num(s.rpe),
    durationSeconds: num(field(s, 'duration_seconds', 'durationSeconds')),
    distanceMeters: num(field(s, 'distance_meters', 'distanceMeters')),
  };
}

function hevyWorkout(body) {
  return {
    id: idOf(body.id),
    start_time: typeof body.startTime === 'string' ? body.startTime : null,
    end_time: typeof body.endTime === 'string' ? body.endTime : null,
    exercises: (Array.isArray(body.exercises) ? body.exercises : []).filter(isObject).map((x) => ({
      index: wholeOrNull(x.index),
      exercise_template_id: typeof x.templateId === 'string' ? x.templateId : null,
      superset_id: x.supersetId ?? null,
      sets: (Array.isArray(x.sets) ? x.sets : []).filter(isObject).map((s) => ({
        index: wholeOrNull(s.index),
        type: typeof s.type === 'string' ? s.type : null,
        weight_kg: num(s.weightKg),
        reps: num(s.reps),
        rpe: num(s.rpe),
        duration_seconds: num(s.durationSeconds),
        distance_meters: num(s.distanceMeters),
      })),
    })),
  };
}

/**
 * The live workouts of a workout cache (DESIGN.md 6d): the bodies of records that are not tombstoned (earlier
 * versions are not history). An array is read as a list of workouts.
 * @param {any} cache
 * @returns {object[]}
 */
export function liveBodies(cache) {
  if (Array.isArray(cache)) return cache.filter(isObject);
  const records = isObject(cache?.workouts) ? Object.values(cache.workouts) : Array.isArray(cache?.workouts) ? cache.workouts : [];
  const out = [];
  for (const record of records) {
    if (!isObject(record)) continue;
    if (Object.hasOwn(record, 'body')) {
      if ((record.deleted === null || record.deleted === undefined) && isObject(record.body)) out.push(record.body);
    } else {
      out.push(record);
    }
  }
  return out;
}

function databaseRow(entry, templateId, resolver, ix, kit, injuredRegions) {
  const proxies = [];
  for (const proxy of Array.isArray(entry.proxies) ? entry.proxies : []) {
    const t = resolver.templateOf(proxy?.entryId);
    if (t === null || t === templateId || !PROXY_KINDS.has(proxy.kind)) continue;
    if (typeof proxy.ratio !== 'number' || !Number.isFinite(proxy.ratio) || proxy.ratio <= 0) continue;
    proxies.push({ templateId: t, ratio: proxy.ratio, kind: proxy.kind, estimate: estimatedRatio(proxy) });
  }
  return {
    entryId: entry.id,
    loadClass: loadClassFor(entry, ix),
    implements: entry.implements === 2 ? 2 : 1,
    unilateral: entry.unilateral === true,
    bodyweightFraction: positiveOrNull(entry.bodyweightFraction),
    movementPattern: typeof entry.movementPattern === 'string' ? entry.movementPattern : null,
    loadModel: entry.loadModel === 'nominal' ? 'nominal' : 'standard',
    durationKind: typeof entry.durationKind === 'string' ? entry.durationKind : null,
    aliases: resolver.templatesOf(entry.id).filter((t) => t !== templateId),
    proxies,
    addedLoadKit: kit,
    repClass: repClassOf(entry, ix),
    repsCap: Number.isInteger(entry.repsCap) && entry.repsCap >= 1 ? entry.repsCap : null,
    injuryStress: injuryStressOf(entry, injuredRegions),
  };
}

// D-087: a proxy whose ratio no verified claim backs is an estimate. The database labels it (`provenance: "estimate"`);
// a related proxy that cites no source at all is one by definition, since only a variant's ratio is fixed without a
// source (D-028).
function estimatedRatio(proxy) {
  if (proxy.provenance === 'estimate') return true;
  return proxy.kind === 'related' && Array.isArray(proxy.sources) && proxy.sources.length === 0;
}

// The joint regions the profile reports (`profile.injuries[].region`), each once.
function reportedRegions(injuries) {
  const out = new Set();
  for (const injury of Array.isArray(injuries) ? injuries : []) if (typeof injury?.region === 'string') out.add(injury.region);
  return [...out].sort();
}

// R-06-103: the highest stress (0 to 3) the entry's `joints` put on a reported region; 0 when it loads none of them.
function injuryStressOf(entry, regions) {
  let stress = 0;
  for (const region of regions) {
    const v = entry?.joints?.[region];
    if (Number.isInteger(v) && v > stress) stress = v;
  }
  return stress;
}

function overrideRow(template, override) {
  return {
    entryId: null,
    loadClass: loadClassOfHevyEquipment(template?.equipment),
    implements: 1,
    unilateral: false,
    bodyweightFraction: null,
    movementPattern: override.pattern,
    loadModel: 'standard',
    durationKind: null,
    aliases: [],
    proxies: [],
    addedLoadKit: null,
    repClass: null,
    repsCap: null,
    injuryStress: 0,
    confirmedOverride: true,
  };
}

function templateRow(t, catalog, resolver) {
  const tm = catalog.get(t);
  if (tm !== undefined) {
    return { type: readSideType(tm.type), equipment: typeof tm.equipment === 'string' ? tm.equipment : null, is_custom: tm.is_custom === true };
  }
  const entry = resolver.entry(resolver.entryIdOf(t));
  if (entry === null) return null;
  return {
    type: readSideType(entry.hevy?.type),
    equipment: typeof entry.hevy?.snapshot?.equipment === 'string' ? entry.hevy.snapshot.equipment : null,
    is_custom: false,
  };
}

function prescriptionInput(rx, resolver) {
  if (!isObject(rx)) return rx;
  const templateId = typeof rx.templateId === 'string' ? rx.templateId : resolver.templateOf(rx.entryId);
  return {
    key: rx.key ?? null,
    entryId: typeof rx.entryId === 'string' ? rx.entryId : null,
    templateId: templateId ?? null,
    sets: rx.sets ?? null,
    repRange: rangeOf(rx.repRange, rx.reps),
    rir: rirRangeOf(rx),
    durationSeconds: num(rx.durationSeconds),
    distanceMeters: num(rx.distanceMeters),
  };
}

function rangeOf(range, reps) {
  if (Array.isArray(range) && range.length === 2) return { start: range[0], end: range[1] };
  if (isObject(range)) return { start: range.start ?? null, end: range.end ?? null };
  if (typeof reps === 'number') return { start: reps, end: reps };
  return null;
}

function rirRangeOf(rx) {
  if (Array.isArray(rx.rir) && rx.rir.length === 2) return { min: rx.rir[0], max: rx.rir[1] };
  if (isObject(rx.rir)) return { min: rx.rir.min ?? null, max: rx.rir.max ?? null };
  if (isObject(rx.effort)) return { min: rx.effort.rirMin ?? null, max: rx.effort.rirMax ?? null };
  return null;
}

function knownLiftsOf(lifts, resolver) {
  const out = [];
  for (const lift of Array.isArray(lifts) ? lifts : []) {
    if (!isObject(lift)) continue;
    const templateId = typeof lift.templateId === 'string' ? lift.templateId : resolver.templateOf(lift.entryId);
    if (templateId === null) continue;
    out.push({
      templateId,
      weightKg: num(lift.weightKg),
      reps: num(lift.reps),
      rpe: num(lift.rpe),
      date: typeof lift.date === 'string' ? lift.date : null,
    });
  }
  return out;
}

function overridesInput(x) {
  const refs = (list) => (Array.isArray(list) ? list : [])
    .filter(isObject)
    .map((r) => ({ workoutId: r.workoutId ?? null, exerciseIndex: r.exerciseIndex ?? null, setIndex: r.setIndex ?? null }));
  return {
    excludeWorkoutIds: (Array.isArray(x?.excludeWorkoutIds) ? x.excludeWorkoutIds : []).filter((id) => typeof id === 'string'),
    excludeSets: refs(x?.excludeSets),
    keepSets: refs(x?.keepSets),
  };
}

function catalogIndex(catalog) {
  const map = new Map();
  for (const t of Array.isArray(catalog?.templates) ? catalog.templates : []) {
    if (isObject(t) && typeof t.id === 'string' && !map.has(t.id)) map.set(t.id, t);
  }
  return map;
}

function entryMap(db) {
  if (db?.entries instanceof Map) return db.entries;
  const list = Array.isArray(db?.entries) ? db.entries : [];
  return new Map(list.filter((e) => isObject(e) && typeof e.id === 'string').map((e) => [e.id, e]));
}

function nearStep(x, step, tolerance) {
  return Math.abs(x - Math.round(x / step) * step) <= tolerance + COMPARE_EPSILON;
}

function isRules(R) {
  return R !== null && typeof R === 'object' && typeof R.get === 'function';
}

function byIndexThenPosition(a, b) {
  return (a.index ?? a.position) - (b.index ?? b.position) || a.position - b.position;
}

function byId(a, b) {
  return compareText(a.id, b.id);
}

function compareText(a, b) {
  const x = a ?? '';
  const y = b ?? '';
  return x < y ? -1 : x > y ? 1 : 0;
}

function field(object, snake, camel) {
  if (Object.hasOwn(object, snake) && object[snake] !== undefined) return object[snake];
  return object[camel];
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function wholeOrNull(value) {
  return Number.isInteger(value) ? value : null;
}

function positiveOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function idOf(id) {
  if (typeof id === 'string') return id;
  if (typeof id === 'number' && Number.isFinite(id)) return String(id);
  return null;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The Hevy account unit as a load unit: `lbs` (Hevy) or `lb` is `lb`; anything else, a missing value included, is
 * `kg` (H-RD-1).
 * @param {any} weightUnit
 * @returns {'kg' | 'lb'}
 */
export function accountUnit(weightUnit) {
  return weightUnit === HEVY_LBS || weightUnit === LB ? LB : KG;
}
