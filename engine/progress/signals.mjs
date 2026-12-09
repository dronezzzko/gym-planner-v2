import { loggedMinutes } from '../plan/time.mjs';
import { tolG } from '../load/grid.mjs';
import { fail } from '../util/errors.mjs';
import { parseInstant } from '../util/time.mjs';
import { compareExposures, evaluateExposure, exposureKey, harderLoad } from './decide.mjs';
import { TIMED_OVERLAY_KINDS, coversTrack } from './overlays.mjs';

/**
 * Plan-level signals of [PRO 2.13] (E13): adherence and missed sessions over the window and outside its longest
 * break, sessions over the time cap,
 * a broad performance drop, the stalled and progressing shares, and whether a planned easy week is due. Pure: `runAt`
 * is the only clock.
 *
 * @typedef {import('../rules/load.mjs').Rules} Rules
 * @typedef {object} Signals
 * @property {{start: string, end: string, days: number}} window the 28 days before `runAt`, starting no earlier than
 *   the plan's first apply
 * @property {number | null} performed plan sessions performed in the window
 * @property {number | null} expected `floor(daysPerWeek × windowDays / 7)`
 * @property {number | null} adherence performed ÷ expected; null when the window is shorter than `minAgeDays`
 * @property {number | null} missed expected − performed (at least 0)
 * @property {{start: string, end: string, days: number, sessions: number} | null} longestBreak the window's longest
 *   break: its stretch without a plan session that held the most planned sessions, when that is at least a week's
 *   (`daysPerWeek`): one block of misses, such as a holiday or an ill week; `sessions` is the planned sessions it held
 *   (see `longestBreakIn`); null without one or without a window
 * @property {number | null} adherenceOutsideBreak performed ÷ (expected − longestBreak.sessions), the adherence of the
 *   window outside its longest break (equal to `adherence` without one); null without a window or when nothing is
 *   expected outside the break
 * @property {number | null} missedOutsideBreak expected − longestBreak.sessions − performed (at least 0)
 * @property {number | null} overCap the share of the last plan sessions that ran over the cap by `overBp`; null with
 *   fewer than `minSessions` timed sessions or no durations
 * @property {{holds: boolean, eligible: number, regressing: number, workouts: number, tracks: string[]}} broadDrop
 *   `tracks` are the regressing tracks' ids, sorted
 * @property {number | null} regressingShare regressing ÷ eligible tracks
 * @property {number | null} stalledShare stalled active tracks ÷ active tracks: a track counts as stalled while its
 *   open proposal is a STALL and its latest usable exposure did not reach the top of its range; a track held by its
 *   load steps (COARSE_STEP, PROGRESS_BEYOND or AT_MINIMUM_LOAD open, or a stall at the top of its range, which a
 *   heavier load or a harder variation answers) is not fatigue, which the easy week answers (§6 Recovery; Stage 6
 *   finding P4-03)
 * @property {string[]} stalled the active tracks counted as stalled, by id
 * @property {number | null} progressShare tracks with an improved exposure in the window ÷ tracks with a usable one
 * @property {boolean} plannedEasyDue intermediate or advanced, and `plannedEveryWeeks` weeks of training since
 *   `trainingSince`
 * @property {{at: string, from: 'easy_week' | 'returning_block' | 'break' | 'plan_start', weeks: number} | null}
 *   trainingSince the start of the current stretch of training a planned easy week counts from (Stage 6 finding
 *   CR-01): the latest of the last easy week's end (else the first apply), the returning block's start while the
 *   profile is returning or its end once it has ended (`runtime.snoozes.RETURNING_BLOCK`), and the end of the latest
 *   break, the first plan session after a stretch without one that held at least a week's planned sessions (as
 *   `longestBreak` counts them, over the whole history); `weeks` the whole weeks from it to `runAt`; null without
 *   any of them
 */

const MS_PER_DAY = 86_400_000;
const DAYS_PER_WEEK = 7;
const BP_ONE = 10_000;
const TRAINED_LEVELS = new Set(['intermediate', 'advanced']);

/**
 * The plan-level signals [PRO 2.13]. The history is the plan's processed workouts (`runtime.ledger`,
 * `runtime.exposures`) together with `ctx.exposures` (the same exposures, or this run's); a workout counts as a plan
 * session when its routine belongs to the plan, an exposure of it was aligned with a session's routine, or its
 * templates overlap a session's by at least `signals.planSessionOverlap` (Jaccard). Session lengths for `overCap` come
 * from `ctx.workouts` (`{id or workoutId, startTime, endTime, routineId}`); without them `overCap` is null.
 * A track's open proposal is read from `ctx.proposals` (by id; the run's proposals, also those opened in it), else
 * from `plan.runtime.proposals`.
 * @param {object} plan
 * @param {{runAt: string, exposures?: object[], workouts?: object[], proposals?: Record<string, object>}} ctx
 * @param {Rules} R
 * @returns {Signals}
 */
export function planSignals(plan, ctx, R) {
  const runAtMs = parseInstant(ctx?.runAt);
  if (!Number.isFinite(runAtMs)) throw new TypeError('planSignals needs runAt, the run\'s instant');
  const win = R.get('signals.window');
  const activeFromMs = parseInstant(plan?.runtime?.activeFrom);
  const startMs = Math.max(runAtMs - win.days * MS_PER_DAY, Number.isFinite(activeFromMs) ? activeFromMs : -Infinity);
  const windowDays = (runAtMs - startMs) / MS_PER_DAY;
  const hasWindow = windowDays >= win.minAgeDays;
  const sessions = activeSessions(plan);
  const exposures = allExposures(plan, ctx?.exposures);
  const workouts = workoutsOf(plan, exposures, sessions, R);
  const days = plan?.profile?.schedule?.days;

  let performed = null;
  let expected = null;
  let adherence = null;
  let missed = null;
  let longestBreak = null;
  let adherenceOutsideBreak = null;
  let missedOutsideBreak = null;
  if (hasWindow && Number.isInteger(days) && days > 0) {
    const times = [...workouts.values()].filter((w) => w.planSession && w.ms >= startMs && w.ms <= runAtMs).map((w) => w.ms).sort((a, b) => a - b);
    performed = times.length;
    expected = Math.floor((days * windowDays) / DAYS_PER_WEEK);
    adherence = expected > 0 ? performed / expected : null;
    missed = Math.max(0, expected - performed);
    longestBreak = longestBreakIn(times, startMs, runAtMs, days);
    const outside = expected - (longestBreak?.sessions ?? 0);
    adherenceOutsideBreak = outside > 0 ? performed / outside : null;
    missedOutsideBreak = Math.max(0, outside - performed);
  }

  const tracks = activeTracks(plan, sessions);
  const evaluations = evaluateTracks(plan, tracks, exposures, R);
  const drop = broadDrop(evaluations, runAtMs, R);
  const stalled = stalledTracks(plan, tracks, exposures, ctx?.proposals, R);
  const since = trainingSince(plan, workouts, runAtMs, days);
  return {
    window: { start: new Date(startMs).toISOString(), end: new Date(runAtMs).toISOString(), days: windowDays },
    performed,
    expected,
    adherence,
    missed,
    longestBreak,
    adherenceOutsideBreak,
    missedOutsideBreak,
    overCap: overCap(plan, workouts, ctx?.workouts, R),
    broadDrop: drop,
    regressingShare: drop.eligible > 0 ? drop.regressing / drop.eligible : null,
    stalledShare: tracks.length > 0 ? stalled.length / tracks.length : null,
    stalled,
    progressShare: progressShare(evaluations, startMs, runAtMs),
    plannedEasyDue: plannedEasyDue(plan, since, R),
    trainingSince: since,
  };
}

/**
 * [PRO 2.13] The window's longest break. The window splits at its plan sessions into stretches without one: between
 * two plan sessions, from the window's start to the first, from the last to `runAt`, or the whole window when it holds
 * none. A stretch of L days held round(L × daysPerWeek / 7) − 1 planned sessions between two plan sessions; an edge
 * stretch counts the unseen session beyond the edge as half a spacing outside it, so round(L × daysPerWeek / 7 − 1/2),
 * and the whole window round(L × daysPerWeek / 7). The break is the stretch that held the most (ties: the longer, then
 * the earlier), when it held at least a week's planned sessions (`daysPerWeek`): a week's sessions missed in a row is a
 * break (a holiday, an ill week), while one or two missed sessions are part of the schedule's pattern.
 * @param {number[]} times the window's plan sessions, epoch milliseconds, ascending
 * @param {number} startMs
 * @param {number} endMs
 * @param {number} days the profile's days per week
 * @returns {{start: string, end: string, days: number, sessions: number} | null}
 */
function longestBreakIn(times, startMs, endMs, days) {
  const bounds = [startMs, ...times, endMs];
  const last = bounds.length - 2;
  let best = null;
  for (let i = 0; i <= last; i += 1) {
    const spanMs = bounds[i + 1] - bounds[i];
    const edges = (i === 0 ? 1 : 0) + (i === last ? 1 : 0);
    const share = (spanMs * days) / (DAYS_PER_WEEK * MS_PER_DAY);
    const sessions = Math.max(0, Math.round(share + edges / 2) - 1);
    if (best === null || sessions > best.sessions || (sessions === best.sessions && spanMs > best.spanMs)) {
      best = { from: bounds[i], spanMs, sessions };
    }
  }
  if (best === null || best.sessions < days) return null;
  return {
    start: new Date(best.from).toISOString(),
    end: new Date(best.from + best.spanMs).toISOString(),
    days: best.spanMs / MS_PER_DAY,
    sessions: best.sessions,
  };
}

/**
 * The plan sessions among workouts [PRO 2.13] `adherence`: every workout known to the plan or in `exposures`, with its
 * start and whether it counts as a plan session.
 * @param {object} plan
 * @param {object[]} exposures
 * @param {Rules} R
 * @returns {Map<string, {workoutId: string, ms: number, startTime: string, routineId: string | null,
 *   planSession: boolean}>}
 */
export function planWorkouts(plan, exposures, R) {
  return workoutsOf(plan, allExposures(plan, exposures), activeSessions(plan), R);
}

function workoutsOf(plan, exposures, sessions, R) {
  const routines = planRoutineIds(plan);
  const slotTemplate = new Map();
  for (const s of plan?.prescription?.sessions ?? []) for (const slot of s.slots ?? []) slotTemplate.set(slot.key, slot.templateId);
  const out = new Map();
  const add = (id, startTime, routineId) => {
    const ms = parseInstant(startTime);
    if (!Number.isFinite(ms)) return null;
    if (!out.has(id)) out.set(id, { workoutId: id, ms, startTime, routineId: routineId ?? null, byRoutine: false, templates: new Set(), planSession: false });
    const w = out.get(id);
    if (w.routineId === null && typeof routineId === 'string') w.routineId = routineId;
    return w;
  };
  for (const [id, entry] of Object.entries(plan?.runtime?.ledger ?? {})) {
    if (entry?.status !== 'matched') continue;
    add(id, entry.startTime, entry.routineId);
  }
  for (const x of exposures) {
    const w = add(x.workoutId, x.startTime, null);
    if (w === null) continue;
    if (x.matchedBy === 'routine') w.byRoutine = true;
    const t = slotTemplate.get(x.slotKey);
    if (t) w.templates.add(t);
  }
  const overlap = R.get('signals.planSessionOverlap');
  for (const w of out.values()) {
    if ((w.routineId !== null && routines.has(w.routineId)) || w.byRoutine) {
      w.planSession = true;
      continue;
    }
    w.planSession = sessions.some((s) => jaccard(w.templates, new Set(s.slots.map((slot) => slot.templateId))) >= overlap);
  }
  return out;
}

function overCap(plan, workouts, timed, R) {
  if (!Array.isArray(timed) || timed.length === 0) return null;
  const cap = sessionCap(plan);
  if (!Number.isFinite(cap) || cap <= 0) return null;
  const rules = R.get('signals.timeCap');
  const routines = planRoutineIds(plan);
  const list = timed
    .map((w) => ({ id: w?.workoutId ?? w?.id, startTime: w?.startTime, endTime: w?.endTime, routineId: w?.routineId ?? null }))
    .filter((w) => typeof w.id === 'string' && Number.isFinite(parseInstant(w.startTime)))
    .filter((w) => (w.routineId !== null && routines.has(w.routineId)) || workouts.get(w.id)?.planSession === true)
    .sort((a, b) => parseInstant(b.startTime) - parseInstant(a.startTime) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, rules.lastSessions)
    .map((w) => loggedMinutes(w))
    .filter((m) => m !== null && m <= cap * rules.ignoreOverFactor);
  if (list.length < rules.minSessions) return null;
  const over = list.filter((m) => m * BP_ONE > cap * rules.overBp).length;
  return over / list.length;
}

// [PRO 2.13] broadDrop: eligible tracks have a usable exposure in the last `minAgeDays` days and at least
// `previousExposures` (3) earlier usable exposures outside overlays; a track regresses when its latest exposure is BELOW
// or its e1RM is below `e1rmBp` of the median of those previous exposures; one bad day (a single workout) is not a
// trend. Every number is the rules file's (`signals.broadDrop`, `signals.window`; R-06-001).
function broadDrop(evaluations, runAtMs, R) {
  const rules = R.get('signals.broadDrop');
  const recent = R.get('signals.window').minAgeDays;
  const n = rules.previousExposures;
  if (!Number.isInteger(n) || n < 1) {
    fail('RULES_INVALID', `The rules file's signals.broadDrop.previousExposures must be a whole number of exposures, 1 or more, not ${JSON.stringify(n)}.`, { key: 'signals.broadDrop' });
  }
  let eligible = 0;
  const regressing = [];
  const tracks = [];
  for (const { track, usable } of evaluations) {
    const outside = usable.filter((e) => !e.overlay);
    if (outside.length < n + 1) continue;
    const latest = outside.at(-1);
    if (runAtMs - latest.ms > recent * MS_PER_DAY || latest.ms > runAtMs) continue;
    eligible += 1;
    const previous = outside.slice(-(n + 1), -1).map((e) => e.e1rm).filter((v) => v !== null);
    const median = previous.length === n ? medianOf(previous) : null;
    const below = latest.cls === 'BELOW';
    const fell = median !== null && latest.e1rm !== null && latest.e1rm * BP_ONE < rules.e1rmBp * median;
    if (below || fell) {
      regressing.push(latest.workoutId);
      tracks.push(track.trackId);
    }
  }
  const workouts = new Set(regressing).size;
  const holds = eligible >= rules.minEligible && regressing.length * BP_ONE >= rules.regressingShareBp * eligible
    && workouts >= rules.minWorkouts;
  return { holds, eligible, regressing: regressing.length, workouts, tracks: tracks.sort() };
}

// The median of a non-empty list of numbers: the middle value, or the mean of the two middle values of an even count.
function medianOf(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The active tracks that count as stalled for the plan-level easy week [PRO 2.13] `stalledShare` and the stall
 * ranking [PRO 2.12]: STALLED tracks whose open proposal is a STALL (NO_PROGRESS, REPEATED_REDUCTIONS,
 * LINEAR_EXHAUSTED) and whose latest complete exposure is not at the top of its range (TOP or TOP_HARD). A track that
 * waits on a load step (COARSE_STEP: the step is too coarse; PROGRESS_BEYOND: no heavier load or no assistance left;
 * AT_MINIMUM_LOAD) or that stalls at the top of its range is held by its equipment, not by fatigue, so it never calls
 * for an easy week (§6 Recovery: performance, pain or fatigue signals; Stage 6 finding P4-03). A pending id that no
 * proposal list holds counts as a STALL.
 * @param {object} plan
 * @param {object[]} tracks the active tracks
 * @param {object[]} exposures the plan's exposures (any order)
 * @param {Record<string, object> | Map<string, object> | undefined} given proposals by id, before `runtime.proposals`
 * @param {Rules} R
 * @returns {string[]} track ids, sorted
 */
export function stalledTracks(plan, tracks, exposures, given, R) {
  const stored = isObject(plan?.runtime?.proposals) ? plan.runtime.proposals : {};
  const lookup = given instanceof Map ? Object.fromEntries(given) : isObject(given) ? given : {};
  const out = [];
  for (const track of tracks) {
    if (track?.state !== 'STALLED') continue;
    const p = typeof track.pending === 'string' ? (lookup[track.pending] ?? stored[track.pending] ?? null) : null;
    if (p !== null && p.kind !== 'STALL') continue;
    const own = exposures.filter((x) => x?.trackId === track.trackId).sort(compareExposures);
    let latest = null;
    for (const x of own) {
      const e = evaluateExposure(track, x, {}, R);
      if (!e.incomplete && !e.partial) latest = e;
    }
    if (latest !== null && (latest.cls === 'TOP' || latest.cls === 'TOP_HARD')) continue;
    out.push(track.trackId);
  }
  return out.sort();
}

function progressShare(evaluations, startMs, endMs) {
  let withExposure = 0;
  let improved = 0;
  for (const { track, usable } of evaluations) {
    const inWindow = usable.filter((e) => e.ms >= startMs && e.ms <= endMs);
    if (inWindow.length === 0) continue;
    withExposure += 1;
    const tol = track.grid ? tolG(track.grid) : 0;
    let best = null;
    let any = false;
    for (const e of usable) {
      if (e.partial || e.cls === 'BELOW') continue;
      const better = best === null || harderLoad(track, e.anchor, best.load, tol)
        || (sameLoad(e.anchor, best.load, tol) && e.total > best.sum);
      if (better) {
        best = { load: e.anchor, sum: e.total };
        if (e.ms >= startMs && e.ms <= endMs) any = true;
      }
    }
    if (any) improved += 1;
  }
  return withExposure > 0 ? improved / withExposure : null;
}

// [PRO 2.13] plannedEasyDue: §6 Recovery's planned easy week "roughly every 4 to 8 weeks of training", counted in weeks
// of training (`trainingSince`), so a break or a lighter returning block that already gave the recovery restarts the
// count (Stage 6 finding CR-01).
function plannedEasyDue(plan, since, R) {
  if (!TRAINED_LEVELS.has(plan?.profile?.experience?.confirmed) || since === null) return false;
  return since.weeks >= R.get('easyWeek.plannedEveryWeeks');
}

// The start of the current stretch of training (Signals `trainingSince`): the latest of the candidates below, ties to
// the earlier-listed one; a candidate after `runAt` (a skewed clock) is not used.
function trainingSince(plan, workouts, runAtMs, days) {
  const candidates = [];
  const add = (iso, from) => {
    const ms = parseInstant(iso);
    if (Number.isFinite(ms) && ms <= runAtMs) candidates.push({ ms, from });
  };
  const easyEnd = plan?.prescription?.planState?.lastEasyWeekEnd ?? null;
  if (easyEnd !== null) add(easyEnd, 'easy_week');
  else add(plan?.runtime?.activeFrom, 'plan_start');
  const block = plan?.runtime?.snoozes?.RETURNING_BLOCK;
  if (plan?.profile?.experience?.returning === true) add(isObject(block) && !block.ended ? block.since : plan?.runtime?.activeFrom, 'returning_block');
  else if (isObject(block)) add(block.ended, 'returning_block');
  const resumed = latestBreakEnd(plan, workouts, runAtMs, days);
  if (resumed !== null) candidates.push({ ms: resumed, from: 'break' });
  if (candidates.length === 0) return null;
  const best = candidates.reduce((a, b) => (b.ms > a.ms ? b : a));
  return { at: new Date(best.ms).toISOString(), from: best.from, weeks: Math.floor((runAtMs - best.ms) / MS_PER_DAY / DAYS_PER_WEEK) };
}

// The end of the latest break in the plan's history: the plan session that ends a stretch between two plan sessions
// that held at least a week's planned sessions (`daysPerWeek`), round(L × daysPerWeek / 7) − 1 as `longestBreakIn`
// counts them. Only a break that has ended counts (the lifter trained again); null without one.
function latestBreakEnd(plan, workouts, runAtMs, days) {
  if (!Number.isInteger(days) || days <= 0) return null;
  const fromMs = parseInstant(plan?.runtime?.activeFrom);
  const times = [...workouts.values()]
    .filter((w) => w.planSession && w.ms <= runAtMs && !(w.ms < fromMs))
    .map((w) => w.ms)
    .sort((a, b) => a - b);
  let end = null;
  for (let i = 1; i < times.length; i += 1) {
    const share = ((times[i] - times[i - 1]) * days) / (DAYS_PER_WEEK * MS_PER_DAY);
    if (Math.max(0, Math.round(share) - 1) >= days) end = times[i];
  }
  return end;
}

function evaluateTracks(plan, tracks, exposures, R) {
  const active = Object.values(plan?.prescription?.overlays ?? {});
  const ended = plan?.prescription?.planState?.overlayHistory ?? [];
  return tracks.map((track) => {
    const own = exposures.filter((x) => x.trackId === track.trackId).sort(compareExposures);
    const usable = [];
    for (const x of own) {
      const e = evaluateExposure(track, x, {}, R);
      if (e.incomplete) continue;
      const ms = parseInstant(x.startTime);
      const overlay = evidenceAtDecision(plan, x) ?? underOverlay(active, ended, track.trackId, ms);
      usable.push({ ...e, ms, workoutId: x.workoutId, overlay });
    }
    return { track, usable };
  });
}

// Whether the decision that consumed an exposure took it as evidence only [PRO 2.4] step 5 (an overlay in force at its
// start, a prescription in force that differed from the head's, a pain hold or an adopted edit): the record a decision
// keeps, so an overlay that has since ended still marks exactly the exposures it covered. Null when no decision of the
// plan consumed it yet.
function evidenceAtDecision(plan, x) {
  const d = typeof x.decisionId === 'string' ? plan?.runtime?.decisions?.[x.decisionId] : undefined;
  if (d === null || typeof d !== 'object') return null;
  if (d.source === 'user-edit' || d.context?.pinned === true) return true;
  const state = d.stateBefore?.state;
  if (state === 'PAIN_HOLD' || state === 'RETIRED') return true;
  const marks = new Set(Array.isArray(d.context?.evidenceOnly) ? d.context.evidenceOnly : []);
  return marks.has(exposureKey(x)) || marks.has(x.workoutId);
}

// An exposure no decision has consumed yet: under an overlay in force now from its `appliedAt`, or under an ended timed
// overlay (an easy week, the reactive set cut) within its days. An ended pain reduction has no recorded end, so it
// covers only what its decisions marked.
function underOverlay(active, ended, trackId, ms) {
  const from = (o) => parseInstant(o.appliedAt);
  if (active.some((o) => coversTrack(o, trackId) && Number.isFinite(from(o)) && ms >= from(o))) return true;
  return ended.some((o) => coversTrack(o, trackId) && TIMED_OVERLAY_KINDS.includes(o.kind) && o.expires && Number.isFinite(from(o))
    && ms >= from(o) && ms <= from(o) + o.expires.days * MS_PER_DAY);
}

function allExposures(plan, given) {
  const byKey = new Map();
  for (const x of Object.values(plan?.runtime?.exposures ?? {})) if (isExposure(x)) byKey.set(exposureKey(x), x);
  for (const x of Array.isArray(given) ? given : []) if (isExposure(x)) byKey.set(exposureKey(x), x);
  return [...byKey.values()].sort(compareExposures);
}

function activeSessions(plan) {
  return (plan?.prescription?.sessions ?? []).filter((s) => s?.status === 'active');
}

function activeTracks(plan, sessions) {
  const referenced = new Set();
  for (const s of sessions) for (const slot of s.slots ?? []) if (slot.trackId) referenced.add(slot.trackId);
  return Object.values(plan?.prescription?.tracks ?? {})
    .filter((t) => t?.state !== 'RETIRED' && referenced.has(t.trackId))
    .sort((a, b) => (a.trackId < b.trackId ? -1 : a.trackId > b.trackId ? 1 : 0));
}

function planRoutineIds(plan) {
  const ids = new Set();
  for (const b of Object.values(plan?.hevy?.bindings ?? {})) {
    if (typeof b?.routineId === 'string') ids.add(b.routineId);
    for (const old of b?.routineIdHistory ?? []) ids.add(old);
  }
  for (const id of Object.keys(plan?.hevy?.retired ?? {})) ids.add(id);
  return ids;
}

function sessionCap(plan) {
  const override = (plan?.profile?.acceptedDecisions ?? []).find((d) => d?.code === 'CAP_OVERRIDE' && Number.isFinite(d.value));
  return override ? override.value : plan?.profile?.sessionCapMin;
}

function jaccard(a, b) {
  if (a.size === 0 && b.size === 0) return 0;
  let shared = 0;
  for (const v of a) if (b.has(v)) shared += 1;
  return shared / (a.size + b.size - shared);
}

function sameLoad(a, b, tol) {
  if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null);
  return Math.abs(a - b) <= tol;
}

function isExposure(x) {
  return x !== null && typeof x === 'object' && typeof x.workoutId === 'string' && typeof x.slotKey === 'string';
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
