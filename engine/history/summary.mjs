import { fail } from '../util/errors.mjs';
import { day as dayOfIso, isoDay } from '../util/time.mjs';
import { indexTaxonomy, loadClassFor } from '../db/load.mjs';
import { gridFor } from '../load/grid.mjs';
import { loggedMinutes } from '../plan/time.mjs';
import {
  accountUnit,
  apparentLevel,
  entryResolver,
  isWorkingSet,
  liveBodies,
  loggedWeights,
  readMeasurements,
  readWorkouts,
  trainingWeeks,
  voteDumbbellConvention,
  voteList,
  voteUnit,
  weekOf,
} from '../load/history.mjs';

/** @typedef {import('../rules/load.mjs').Rules} Rules */

/**
 * The history profile that pre-fills the interview (DESIGN.md 4.6, 8.13), aggregates only.
 * @typedef {object} HistorySummary
 * @property {string} asOf
 * @property {{total: number, last84Days: number, lastDate: string | null, daysSinceLast: number | null}} workouts
 * @property {{sessionsPerWeek: number | null, consistency: number | null, typicalMinutes: number | null}} schedule
 * @property {{apparent: 'beginner' | 'intermediate' | 'advanced' | null, trainingWeeks: number, returning: boolean}} experience
 * @property {{locationGuess: 'commercial_gym' | 'home_gym' | null, gymSessions: number, of: number,
 *   items: Record<string, number>}} equipment [TAX T12]
 * @property {{account: 'kg' | 'lb', perEntry: Record<string, 'kg' | 'lb'>}} units entries whose history votes another
 *   unit than the account's
 * @property {'per_dumbbell' | 'pair_total' | 'unknown'} dumbbellConvention
 * @property {{share: number | null, suggestTracking: boolean}} rpe `suggestTracking` false when `share` is at least
 *   `history.prefill.rpeLoggedShare` (R-07-180)
 * @property {{entryId: string, name: string, sessions: number}[]} favourites
 * @property {{kg: number, date: string} | null} bodyweight
 * @property {Record<string, {sessions12w: number, lastDate: string}>} byEntry the generator's familiarity input; kept in
 *   the file, never printed
 */

const RECENT_DAYS = 84;
const MIN_SCHEDULE_WEEKS = 4;
const CONSISTENCY_TOLERANCE_SESSIONS = 1;
const MIN_DAYS_PER_WEEK = 1;
const MAX_DAYS_PER_WEEK = 7;
const MIN_LOGGED_MINUTES = 10;
const MINUTES_ROUNDING = 5;
const DAYS_PER_WEEK = 7;
const GYM_GROUPS = new Set(['cable', 'smith', 'machine']);
const GYM_SIGNAL = '@machine';
const NOT_LISTED_STATUSES = new Set(['always', 'household']);
const DUMBBELL_CLASS = 'dumbbell';
const SAME_VALUE = 1e-9;

/**
 * Summarises the workout cache for the interview's pre-fill (DESIGN.md 8.13): live workouts (tombstoned ones and
 * earlier versions are not history) that started on or before `asOf`. "The last N days" are `asOf` and the N - 1 days
 * before it; weeks are UTC weeks starting on Monday. For a returning lifter (more than
 * `startingLoad.returningAfterDays` days since the last workout) the windows that describe how they trained end at the
 * last workout instead of `asOf`: `schedule.sessionsPerWeek` and `consistency`, `equipment`, `favourites`, `rpe` and
 * `byEntry.sessions12w` then describe the weeks before the break (8.14). `workouts.last84Days`, the training weeks, the
 * unit and dumbbell votes and the body weight stay counted back from `asOf`. The schedule leaves out the weeks of a
 * layoff inside its window (`scheduleOf`).
 * @param {object} cache the workout cache of DESIGN.md 6d (`{workouts: {<id>: {deleted, body: NWorkout}}}`)
 * @param {{asOf: string, user?: {weightUnit?: string} | null, catalog?: {templates?: object[]} | null,
 *   resolution?: object | null, db: object, taxonomy: object, rules: Rules, bodyWeights?: any, links?: object | null}} ctx
 *   `user` is the user cache (Hevy's `weightUnit`; missing reads as kg); `bodyWeights` the body-weight cache or its
 *   entries `[{date, weightKg}]`
 * @returns {HistorySummary}
 * @throws {import('../util/errors.mjs').EngineError} ASOF_MISSING when `ctx.asOf` is missing or not a date
 */
export function summarizeHistory(cache, ctx) {
  const asOf = ctx?.asOf;
  const asOfDay = typeof asOf === 'string' ? dayOfIso(asOf) : NaN;
  if (!Number.isFinite(asOfDay)) {
    fail('ASOF_MISSING', 'The history summary needs asOf, the date it is made for (YYYY-MM-DD); there is no hidden clock.');
  }
  const R = ctx.rules;
  const prefill = R.get('history.prefill');
  const ix = indexTaxonomy(ctx.taxonomy);
  const resolver = entryResolver({ db: ctx.db, resolution: ctx.resolution, links: ctx.links });
  const records = liveBodies(cache)
    .map((body) => ({ body, w: readWorkouts([body])[0] }))
    .filter((r) => r.w !== undefined && r.w.day <= asOfDay)
    .sort((a, b) => a.w.startMs - b.w.startMs || compareText(a.w.id, b.w.id));
  const workouts = records.map((r) => r.w);
  const lastDay = workouts.length > 0 ? workouts[workouts.length - 1].day : null;
  const daysSinceLast = lastDay === null ? null : asOfDay - lastDay;
  const layoffDays = R.get('startingLoad.returningAfterDays');
  const returning = daysSinceLast !== null && daysSinceLast > layoffDays;
  // DESIGN.md 8.13, 8.14: the windows that describe how the lifter trains (schedule, equipment, favourites, RPE
  // logging, familiarity) end at the break for a returning lifter, as each strength estimate's window does; ended at
  // asOf they would hold only the break (review finding P5-02).
  const habitDay = returning ? lastDay : asOfDay;
  const weeks = trainingWeeks(workouts, asOfDay, R);
  const account = accountUnit(ctx.user?.weightUnit);
  const entries = entryHistory(workouts, resolver, habitDay, R);
  const rpeShare = rpeShareOf(workouts, habitDay);

  return {
    asOf,
    workouts: {
      total: workouts.length,
      last84Days: workouts.filter((w) => asOfDay - w.day < RECENT_DAYS).length,
      lastDate: lastDay === null ? null : isoDay(lastDay),
      daysSinceLast,
    },
    schedule: { ...scheduleOf(workouts, habitDay, layoffDays, prefill), typicalMinutes: typicalMinutesOf(records, prefill) },
    experience: {
      apparent: apparentLevel(weeks, R),
      trainingWeeks: weeks,
      returning,
    },
    equipment: equipmentOf(workouts, habitDay, resolver, ctx.catalog, ix, prefill),
    units: { account, perEntry: unitsOf(entries, workouts, resolver, asOfDay, account, R) },
    dumbbellConvention: conventionOf(entries, workouts, resolver, asOfDay, account, ix, R),
    rpe: { share: rpeShare, suggestTracking: rpeShare === null || rpeShare < prefill.rpeLoggedShare },
    favourites: favouritesOf(entries, resolver, prefill),
    bodyweight: bodyweightOf(ctx.bodyWeights, asOfDay),
    byEntry: byEntryOf(entries),
  };
}

// Per database entry: the days of the workouts in which it has a working set, newest last; `recent` and `familiar`
// count those within RECENT_DAYS and generator.familiarityWeeks of `habitDay` (asOf, or a returning lifter's last
// workout).
function entryHistory(workouts, resolver, habitDay, R) {
  const familiarDays = R.get('generator.familiarityWeeks') * DAYS_PER_WEEK;
  const out = new Map();
  for (const w of workouts) {
    const seen = new Set();
    for (const x of w.exercises) {
      const entryId = resolver.entryIdOf(x.templateId);
      if (entryId === null || seen.has(entryId) || !x.sets.some(isWorkingSet)) continue;
      seen.add(entryId);
      if (!out.has(entryId)) out.set(entryId, { entryId, days: [], recent: 0, familiar: 0 });
      const record = out.get(entryId);
      record.days.push(w.day);
      if (habitDay - w.day < RECENT_DAYS) record.recent += 1;
      if (habitDay - w.day < familiarDays) record.familiar += 1;
    }
  }
  return [...out.values()].sort((a, b) => compareText(a.entryId, b.entryId));
}

// DESIGN.md 8.13: the median workouts per week over the last scheduleWeeks weeks up to `habitDay`'s week after the
// first workout, leaving out the weeks of a layoff: a week with no workout inside a gap of more than `layoffDays`
// (startingLoad.returningAfterDays) between two workouts. A layoff is a break, not a schedule (8.14), so a lifter who
// trained three days a week before and after a long break is not read as training once a week (review finding
// P5-02); a shorter gap's empty weeks still count as weeks of 0. Null with fewer than MIN_SCHEDULE_WEEKS weeks left.
function scheduleOf(workouts, habitDay, layoffDays, prefill) {
  const none = { sessionsPerWeek: null, consistency: null };
  if (workouts.length === 0) return none;
  const lastWeek = weekOf(habitDay);
  const fromWeek = Math.max(weekOf(workouts[0].day), lastWeek - prefill.scheduleWeeks + 1);
  const counts = new Map();
  const layoffWeeks = new Set();
  for (let i = 0; i < workouts.length; i += 1) {
    const week = weekOf(workouts[i].day);
    if (week >= fromWeek && week <= lastWeek) counts.set(week, (counts.get(week) ?? 0) + 1);
    if (i > 0 && workouts[i].day - workouts[i - 1].day > layoffDays) {
      for (let between = weekOf(workouts[i - 1].day) + 1; between < week; between += 1) layoffWeeks.add(between);
    }
  }
  const perWeek = [];
  for (let week = fromWeek; week <= lastWeek; week += 1) if (!layoffWeeks.has(week)) perWeek.push(counts.get(week) ?? 0);
  if (perWeek.length < MIN_SCHEDULE_WEEKS) return none;
  const m = median(perWeek);
  return {
    sessionsPerWeek: Math.min(MAX_DAYS_PER_WEEK, Math.max(MIN_DAYS_PER_WEEK, Math.round(m))),
    consistency: round4(perWeek.filter((n) => Math.abs(n - m) <= CONSISTENCY_TOLERANCE_SESSIONS + SAME_VALUE).length / perWeek.length),
  };
}

// DESIGN.md 8.13: the median logged length of the newest durationWorkouts workouts lasting more than 10 and at most
// maxMinutes minutes, rounded to 5.
function typicalMinutesOf(records, prefill) {
  const minutes = [];
  for (let i = records.length - 1; i >= 0 && minutes.length < prefill.durationWorkouts; i -= 1) {
    const body = records[i].body;
    const m = loggedMinutes({ startTime: body.startTime ?? body.start_time, endTime: body.endTime ?? body.end_time });
    if (m !== null && m > MIN_LOGGED_MINUTES && m <= prefill.maxMinutes) minutes.push(m);
  }
  if (minutes.length === 0) return null;
  return Math.round(median(minutes) / MINUTES_ROUNDING) * MINUTES_ROUNDING;
}

// [TAX T12]: items from the single-item clauses of database entries, else from Hevy's equipment; the location guess
// from the gym signals of the newest lastSessions workouts of the window, the windowDays days up to `habitDay`.
function equipmentOf(workouts, habitDay, resolver, catalog, ix, prefill) {
  const templates = new Map();
  for (const t of Array.isArray(catalog?.templates) ? catalog.templates : []) {
    if (t !== null && typeof t === 'object' && typeof t.id === 'string' && !templates.has(t.id)) templates.set(t.id, t);
  }
  const equipmentToItem = ix.taxonomy?.hevy?.equipmentToItem ?? {};
  const nonTraining = new Set(Array.isArray(ix.taxonomy?.hevy?.nonTrainingTemplates) ? ix.taxonomy.hevy.nonTrainingTemplates : []);
  const evidence = new Map();
  const signals = [];
  for (const w of workouts) {
    if (habitDay - w.day >= prefill.windowDays) continue;
    const items = new Set();
    for (const x of w.exercises) {
      if (x.templateId === null || nonTraining.has(x.templateId)) continue;
      const entry = resolver.entry(resolver.entryIdOf(x.templateId));
      if (entry !== null) {
        for (const clause of Array.isArray(entry.equipment?.requires) ? entry.equipment.requires : []) {
          if (Array.isArray(clause) && clause.length === 1 && typeof clause[0] === 'string') items.add(clause[0]);
        }
        continue;
      }
      const equipment = templates.get(x.templateId)?.equipment;
      const item = typeof equipment === 'string' && Object.hasOwn(equipmentToItem, equipment) ? equipmentToItem[equipment] : null;
      if (typeof item === 'string') items.add(item);
    }
    for (const item of items) evidence.set(item, (evidence.get(item) ?? 0) + 1);
    signals.push([...items].some((item) => item === GYM_SIGNAL || GYM_GROUPS.has(ix.items.get(item)?.group)));
  }
  const last = signals.slice(-prefill.lastSessions);
  const gymSessions = last.filter(Boolean).length;
  const items = {};
  for (const item of [...evidence.keys()].sort()) {
    if (!NOT_LISTED_STATUSES.has(ix.items.get(item)?.status)) items[item] = evidence.get(item);
  }
  return {
    locationGuess: last.length === 0 ? null : gymSessions >= prefill.gymShare * last.length - SAME_VALUE ? 'commercial_gym' : 'home_gym',
    gymSessions,
    of: last.length,
    items,
  };
}

// [STR 2.15]: entries whose history of the last 365 days votes a unit other than the account's.
function unitsOf(entries, workouts, resolver, asOfDay, account, R) {
  const out = {};
  for (const { entryId } of entries) {
    const vote = voteUnit(loggedWeights(workouts, new Set(resolver.templatesOf(entryId)), asOfDay), R);
    if (vote !== null && vote !== account) out[entryId] = vote;
  }
  return out;
}

// [STR 2.15]: the dumbbell vote over two-implement dumbbell entries, against the default dumbbell list in each unit.
function conventionOf(entries, workouts, resolver, asOfDay, account, ix, R) {
  const lbPerKg = R.get('startingLoad.lbPerKg');
  const values = [];
  for (const { entryId } of entries) {
    const entry = resolver.entry(entryId);
    if (entry?.implements !== 2 || loadClassFor(entry, ix) !== DUMBBELL_CLASS) continue;
    const weights = loggedWeights(workouts, new Set(resolver.templatesOf(entryId)), asOfDay);
    if (weights.length === 0) continue;
    const unit = voteUnit(weights, R) ?? account;
    const grid = gridFor(DUMBBELL_CLASS, unit, null, R);
    for (const w of weights) {
      const value = unit === 'lb' ? w * lbPerKg : w;
      values.push({ value, unit, list: voteList(grid, value) });
    }
  }
  return voteDumbbellConvention(values, R);
}

// Working sets with an RPE over working sets, in the RECENT_DAYS days up to `habitDay`.
function rpeShareOf(workouts, habitDay) {
  let total = 0;
  let withRpe = 0;
  for (const w of workouts) {
    if (habitDay - w.day >= RECENT_DAYS) continue;
    for (const x of w.exercises) {
      for (const s of x.sets) {
        if (!isWorkingSet(s)) continue;
        total += 1;
        if (s.rpe !== null) withRpe += 1;
      }
    }
  }
  return total === 0 ? null : round4(withRpe / total);
}

function favouritesOf(entries, resolver, prefill) {
  return entries
    .filter((e) => e.recent > 0)
    .sort((a, b) => b.recent - a.recent || compareText(a.entryId, b.entryId))
    .slice(0, prefill.favourites)
    .map((e) => ({ entryId: e.entryId, name: nameOf(resolver.entry(e.entryId)), sessions: e.recent }));
}

function byEntryOf(entries) {
  const out = {};
  for (const e of entries) out[e.entryId] = { sessions12w: e.familiar, lastDate: isoDay(e.days[e.days.length - 1]) };
  return out;
}

function bodyweightOf(bodyWeights, asOfDay) {
  let latest = null;
  for (const m of readMeasurements(bodyWeights)) if (m.day <= asOfDay) latest = m;
  return latest === null ? null : { kg: Math.round(latest.kg * 10) / 10, date: latest.date };
}

function nameOf(entry) {
  return typeof entry?.name === 'string' ? entry.name : (entry?.hevy?.title ?? entry?.id ?? null);
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function round4(x) {
  const r = Math.round(x * 10_000) / 10_000;
  return r === 0 ? 0 : r;
}

function compareText(a, b) {
  const x = a ?? '';
  const y = b ?? '';
  return x < y ? -1 : x > y ? 1 : 0;
}
